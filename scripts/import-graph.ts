import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface ImportEdge {
  specifier: string;
  typeOnly: boolean;
}

export interface ImportProblems {
  cycles: string[][];
  unresolved: string[];
}

const codeExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const tryExtensions = [...codeExtensions, '.d.ts', '.json'];
const jsToTs: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};
const conditions = ['source', 'import', 'types', 'default'];
const builtins = new Set(builtinModules);

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

const scriptKind = (file: string) =>
  file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(file)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

const literalText = (node: ts.Node | undefined) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;

export const importsOf = (file: string, text: string): ImportEdge[] => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const edges: ImportEdge[] = [];
  const add = (specifier: string | undefined, typeOnly: boolean) => {
    if (specifier !== undefined) edges.push({ specifier, typeOnly });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node))
      add(literalText(node.moduleSpecifier), node.importClause?.isTypeOnly ?? false);
    else if (ts.isExportDeclaration(node)) add(literalText(node.moduleSpecifier), node.isTypeOnly);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(literalText(node.moduleReference.expression), node.isTypeOnly);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(literalText(node.argument.literal), true);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      add(literalText(node.arguments[0]), false);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const reference of source.typeReferenceDirectives) add(reference.fileName, true);
  for (const reference of source.referencedFiles) add(`./${reference.fileName}`, true);
  return edges;
};

const resolveFile = (base: string): string | undefined => {
  if (isFile(base)) return base;
  for (const swap of jsToTs[extname(base)] ?? []) {
    const candidate = base.slice(0, -extname(base).length) + swap;
    if (isFile(candidate)) return candidate;
  }
  for (const extension of tryExtensions) if (isFile(base + extension)) return base + extension;
  for (const extension of tryExtensions)
    if (isFile(join(base, `index${extension}`))) return join(base, `index${extension}`);
  return undefined;
};

const pickTarget = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) {
    for (const entry of target) {
      const picked = pickTarget(entry);
      if (picked) return picked;
    }
    return undefined;
  }
  if (target && typeof target === 'object') {
    const map = target as Record<string, unknown>;
    for (const condition of Object.keys(map))
      if (conditions.includes(condition)) {
        const picked = pickTarget(map[condition]);
        if (picked) return picked;
      }
  }
  return undefined;
};

const exportTarget = (exports: unknown, subpath: string): string | undefined => {
  const map =
    typeof exports === 'string' ||
    Array.isArray(exports) ||
    (exports && typeof exports === 'object' && !Object.keys(exports).some((k) => k.startsWith('.')))
      ? { '.': exports }
      : (exports as Record<string, unknown>);
  if (subpath in map) return pickTarget(map[subpath]);
  for (const key of Object.keys(map)) {
    const star = key.indexOf('*');
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix) &&
      subpath.length >= key.length - 1
    ) {
      const target = pickTarget(map[key]);
      const middle = subpath.slice(prefix.length, subpath.length - suffix.length);
      if (target) return target.replaceAll('*', middle);
    }
  }
  return undefined;
};

const findPackage = (fromDir: string, name: string): string | undefined => {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
};

const resolvePackage = (fromDir: string, specifier: string, typeOnly: boolean) => {
  const parts = specifier.split('/');
  const nameLength = specifier.startsWith('@') ? 2 : 1;
  const name = parts.slice(0, nameLength).join('/');
  const subpath = ['.', ...parts.slice(nameLength)].join('/');
  const typesName = `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;
  const dir =
    findPackage(fromDir, name) ?? (typeOnly ? findPackage(fromDir, typesName) : undefined);
  if (!dir) return undefined;
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    exports?: unknown;
    main?: string;
    types?: string;
    typings?: string;
  };
  if (manifest.exports !== undefined) {
    const target = exportTarget(manifest.exports, subpath);
    return target ? resolveFile(join(dir, target)) : undefined;
  }
  if (subpath !== '.') return resolveFile(join(dir, subpath));
  for (const entry of [manifest.main, manifest.types, manifest.typings, 'index'])
    if (entry) {
      const file = resolveFile(join(dir, entry));
      if (file) return file;
    }
  return undefined;
};

export const resolveImport = (
  fromFile: string,
  edge: ImportEdge,
): string | 'builtin' | undefined => {
  const { specifier } = edge;
  if (specifier.startsWith('node:') || builtins.has(specifier)) return 'builtin';
  if (specifier.startsWith('.') || specifier.startsWith('/'))
    return resolveFile(resolve(dirname(fromFile), specifier.replace(/\?[^/]*$/, '')));
  return resolvePackage(dirname(fromFile), specifier, edge.typeOnly);
};

export const findCycles = (graph: ReadonlyMap<string, readonly string[]>): string[][] => {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  let next = 0;
  const connect = (node: string) => {
    index.set(node, next);
    low.set(node, next);
    next += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of graph.get(node) ?? []) {
      if (!index.has(target)) {
        connect(target);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(target) ?? 0));
      } else if (onStack.has(target))
        low.set(node, Math.min(low.get(node) ?? 0, index.get(target) ?? 0));
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      onStack.delete(member);
      component.push(member);
      if (member === node) break;
    }
    if (component.length > 1 || (graph.get(node) ?? []).includes(node))
      cycles.push(component.sort());
  };
  for (const node of [...graph.keys()].sort()) if (!index.has(node)) connect(node);
  return cycles.sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sourceFiles(path);
    return codeExtensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });

const workspaceDirs = (root: string, folder: string) =>
  existsSync(join(root, folder))
    ? readdirSync(join(root, folder), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, folder, entry.name))
    : [];

export const checkImports = (repository: string): ImportProblems => {
  const root = realpathSync(repository);
  const queue = [...workspaceDirs(root, 'packages'), ...workspaceDirs(root, 'apps')].flatMap(
    (dir) => sourceFiles(dir).filter((file) => !relative(dir, file).startsWith(`dist${sep}`)),
  );
  const graph = new Map<string, string[]>();
  const unresolved: string[] = [];
  const name = (file: string) => relative(root, file).split(sep).join('/');
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (graph.has(name(file))) continue;
    const targets: string[] = [];
    graph.set(name(file), targets);
    for (const edge of importsOf(file, readFileSync(file, 'utf8'))) {
      const target = resolveImport(file, edge);
      if (target === undefined) {
        if (!edge.specifier.endsWith('?inline'))
          unresolved.push(`${name(file)} -> ${edge.specifier}`);
        continue;
      }
      if (target === 'builtin' || target.split(sep).includes('node_modules')) continue;
      if (!edge.typeOnly) targets.push(name(target));
      if (codeExtensions.some((extension) => target.endsWith(extension))) queue.push(target);
    }
  }
  return { cycles: findCycles(graph), unresolved: unresolved.sort() };
};

const main = () => {
  const root = join(import.meta.dirname, '..');
  const { cycles, unresolved } = checkImports(root);
  for (const cycle of cycles) console.error(`no-cycles: ${cycle.join(' -> ')}`);
  for (const line of unresolved) console.error(`not-unresolvable: ${line}`);
  if (cycles.length > 0 || unresolved.length > 0) process.exit(1);
  console.log('imports: no runtime cycles, every import resolves');
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
