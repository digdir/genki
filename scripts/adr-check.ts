import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { indexPath, isAdr, renderIndex } from './adr-index.ts';

export const adrDir = 'docs/adr';
export const baselinePath = `${adrDir}/verified-by-baseline.txt`;
export const statuses = ['proposed', 'accepted', 'superseded', 'withdrawn'];

const adrFile = /^(\d{4})-[a-z0-9-]+\.md$/;

export interface Claim {
  line: number;
  claim: string;
  path: string;
  name: string;
}

export interface VerifiedBy {
  claims: Claim[];
  malformed: number[];
}

export interface Titles {
  exact: Set<string>;
  patterns: RegExp[];
  unreadable: number;
}

export interface Files {
  read: (path: string) => string | undefined;
  markdown: string[];
}

export interface Change {
  changed: Set<string>;
  baseBaseline?: string[];
}

export const statusOf = (source: string) =>
  /^Status:\s*([A-Za-z]+)/m.exec(source)?.[1]?.toLowerCase();

const claimLine = /^- (.+?): `([^`]+)`,? "(.*)"\s*$/;

export const verifiedBy = (source: string): VerifiedBy | undefined => {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => /^## Verified by\s*$/.test(line));
  if (start < 0) return undefined;
  const claims: Claim[] = [];
  const malformed: number[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const text = (lines[i] ?? '').trimEnd();
    if (/^#{1,2} /.test(text)) break;
    if (!text) continue;
    const match = claimLine.exec(text);
    if (match)
      claims.push({
        line: i + 1,
        claim: match[1] ?? '',
        path: match[2] ?? '',
        name: match[3] ?? '',
      });
    else malformed.push(i + 1);
  }
  return { claims, malformed };
};

const testFunctions = new Set(['it', 'test', 'describe', 'suite']);
const skipped = new Set(['skip', 'todo', 'skipIf', 'runIf']);
const tables = new Set(['each', 'for']);

const calleeOf = (expression: ts.Expression) => {
  const modifiers: string[] = [];
  let node: ts.Node = expression;
  for (;;) {
    if (ts.isPropertyAccessExpression(node)) {
      modifiers.push(node.name.text);
      node = node.expression;
    } else if (ts.isCallExpression(node)) node = node.expression;
    else if (ts.isTaggedTemplateExpression(node)) node = node.tag;
    else break;
  }
  return ts.isIdentifier(node) && testFunctions.has(node.text)
    ? { base: node.text, modifiers }
    : undefined;
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wildcard = '[\\s\\S]+?';

type Part = { text: string } | { any: true };

const titleParts = (node: ts.Expression): Part[] => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return [{ text: node.text }];
  if (ts.isTemplateExpression(node))
    return [
      { text: node.head.text },
      ...node.templateSpans.flatMap((span): Part[] => [{ any: true }, { text: span.literal.text }]),
    ];
  if (ts.isParenthesizedExpression(node)) return titleParts(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return [...titleParts(node.left), ...titleParts(node.right)];
  return [{ any: true }];
};

const tablePlaceholder = /%[sdifjoO#$]|\$[\w.]+/g;

const partPattern = (part: Part, table: boolean) => {
  if ('any' in part) return wildcard;
  if (!table) return escape(part.text);
  return part.text
    .split('%%')
    .map((piece) => piece.split(tablePlaceholder).map(escape).join(wildcard))
    .join('%');
};

export const testTitles = (path: string, source: string): Titles => {
  const titles: Titles = { exact: new Set(), patterns: [], unreadable: 0 };
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.arguments[0]) {
      const callee = calleeOf(node.expression);
      const outer = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (callee && !outer && callee.modifiers.some((m) => skipped.has(m))) return;
      if (callee && !outer) {
        const table = callee.modifiers.some((m) => tables.has(m));
        const parts = titleParts(node.arguments[0]);
        if (parts.every((part) => 'any' in part || !part.text)) titles.unreadable++;
        else if (!table && parts.every((part) => 'text' in part))
          titles.exact.add(parts.map((part) => ('text' in part ? part.text : '')).join(''));
        else
          titles.patterns.push(
            new RegExp(`^${parts.map((part) => partPattern(part, table)).join('')}$`),
          );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return titles;
};

export const hasTitle = (titles: Titles, name: string) =>
  titles.exact.has(name) || titles.patterns.some((pattern) => pattern.test(name));

const linkTarget = /\]\(([^)\s]+)\)/g;

export const adrLinks = (path: string, source: string) =>
  [...source.matchAll(linkTarget)].flatMap((match) => {
    const target = (match[1] ?? '').split('#')[0] ?? '';
    if (!target || /^[a-z]+:/i.test(target) || target.startsWith('/')) return [];
    const resolved = posix.normalize(posix.join(posix.dirname(path), target));
    const name = resolved.slice(adrDir.length + 1);
    return resolved.startsWith(`${adrDir}/`) && adrFile.test(name) ? [resolved] : [];
  });

export const parseBaseline = (text: string | undefined) =>
  (text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export const checkAdrs = (adrs: string[], files: Files, change: Change): string[] => {
  const errors: string[] = [];
  const at = (name: string) => `${adrDir}/${name}`;
  const byNumber = new Map<string, string[]>();
  for (const name of adrs) {
    const number = adrFile.exec(name)?.[1];
    if (!number) {
      errors.push(`${at(name)}: the file name is not NNNN-short-title.md`);
      continue;
    }
    byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
  }
  for (const [number, names] of byNumber)
    if (names.length > 1)
      errors.push(`ADR ${number} is used by ${names.length} records: ${names.join(', ')}`);

  const baseline = parseBaseline(files.read(baselinePath));
  const inBaseline = new Set(baseline);
  const titleCache = new Map<string, Titles | undefined>();
  const titlesOf = (path: string) => {
    if (!titleCache.has(path)) {
      const source = files.read(path);
      titleCache.set(path, source === undefined ? undefined : testTitles(path, source));
    }
    return titleCache.get(path);
  };

  for (const name of adrs) {
    const source = files.read(at(name)) ?? '';
    const status = statusOf(source);
    if (!status)
      errors.push(`${at(name)}: no Status line; start it with one of ${statuses.join(', ')}`);
    else if (!statuses.includes(status))
      errors.push(`${at(name)}: Status "${status}" is not one of ${statuses.join(', ')}`);
    const section = verifiedBy(source);
    if (section) {
      if (!section.claims.length && !section.malformed.length)
        errors.push(`${at(name)}: ## Verified by names no test`);
      for (const line of section.malformed)
        errors.push(
          `${at(name)}:${line}: write a Verified by line as - claim: \`path/to/file.test.ts\` "test name"`,
        );
      for (const { line, path, name: test } of section.claims) {
        const titles = path.split('/').includes('..') ? undefined : titlesOf(path);
        if (!titles) errors.push(`${at(name)}:${line}: ${path} does not exist`);
        else if (!hasTitle(titles, test))
          errors.push(
            `${at(name)}:${line}: ${path} has no test named "${test}"${titles.unreadable ? ` (${titles.unreadable} of its titles are not literal text, which the check cannot read)` : ''}`,
          );
      }
    }
    const accepted = status === 'accepted';
    if (accepted && !section && change.changed.has(at(name)))
      errors.push(`${at(name)}: accepted and changed here, so it needs ## Verified by`);
    else if (accepted && !section && !inBaseline.has(name))
      errors.push(`${at(name)}: accepted without ## Verified by and not in ${baselinePath}`);
  }

  const present = new Set(adrs);
  for (const name of baseline) {
    if (!present.has(name))
      errors.push(`${baselinePath}: ${name} no longer exists; take it out of the baseline`);
    else if (verifiedBy(files.read(at(name)) ?? ''))
      errors.push(`${baselinePath}: ${name} has ## Verified by now; take it out of the baseline`);
    else if (statusOf(files.read(at(name)) ?? '') !== 'accepted')
      errors.push(`${baselinePath}: ${name} is not accepted, so it needs no baseline entry`);
  }
  if (change.baseBaseline) {
    const before = new Set(change.baseBaseline);
    for (const name of baseline)
      if (!before.has(name))
        errors.push(`${baselinePath}: the baseline may only shrink, and ${name} was added`);
  }

  for (const path of files.markdown)
    for (const target of new Set(adrLinks(path, files.read(path) ?? '')))
      if (!present.has(target.slice(adrDir.length + 1)))
        errors.push(`${path}: links to ${target}, which does not exist`);
  const index = files.read(indexPath);
  const records = adrs.filter(isAdr).map((name) => ({ name, source: files.read(at(name)) ?? '' }));
  try {
    if (index !== undefined && index !== renderIndex(index, records))
      errors.push(
        `${indexPath}: the index is not what the ADRs give; run npm run adr:index and commit the result`,
      );
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return errors;
};

const git = (root: string, args: string[]) =>
  execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

const lines = (text: string) => text.split('\n').filter(Boolean);

export const checkRepo = (root: string, base: string, head?: string): string[] => {
  const read = (path: string) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
  };
  const tracked = lines(git(root, ['ls-files', '--cached', '--others', '--exclude-standard']));
  const live = tracked.filter((path) => existsSync(join(root, path)));
  const adrs = live
    .filter((path) => posix.dirname(path) === adrDir && /^\d/.test(posix.basename(path)))
    .map((path) => posix.basename(path))
    .sort();
  const changed = new Set([
    ...lines(git(root, ['diff', '--name-only', base, ...(head ? [head] : []), '--', adrDir])),
    ...(head ? [] : lines(git(root, ['ls-files', '--others', '--exclude-standard', '--', adrDir]))),
  ]);
  let baseBaseline: string[] | undefined;
  try {
    baseBaseline = parseBaseline(git(root, ['show', `${base}:${baselinePath}`]));
  } catch {
    baseBaseline = undefined;
  }
  return checkAdrs(
    adrs,
    { read, markdown: live.filter((path) => path.endsWith('.md')) },
    { changed, ...(baseBaseline ? { baseBaseline } : {}) },
  );
};

const main = () => {
  const args = process.argv.slice(2);
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const base = args[0] ?? git(root, ['merge-base', 'origin/main', 'HEAD']).trim();
  const errors = checkRepo(root, base, args[1]);
  for (const error of errors) console.error(error);
  if (errors.length) process.exit(1);
  console.log(
    'adr: numbers unique, statuses valid, links and Verified by tests found, index up to date',
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
