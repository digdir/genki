import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, constants, loadavg, tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNameStatus, scopeOf, type Change, type Scope } from './ci-scope.ts';
import { npmCommand, pinnedNode, repoRoot } from './setup.ts';
import { firstVariable, ownTests } from './verify-first.ts';
import {
  contentHash,
  type HashOf,
  loadedDirVariable,
  loadsOf,
  type LoadRecord,
  readRuns,
  recordPath,
  recordRun,
  skipVariable,
  testsToSkip,
} from './verify-loaded.ts';

export interface Step {
  name: string;
  command: string;
  args: string[];
  display: string;
  /** A shorter command that reruns the step on its own, when the display is long or unquoted. */
  rerun?: string;
}

// What `git rev-parse --local-env-vars` lists; git sets some of them for a hook.
export const repoLocalGitVars = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
] as const;

/** The environment without the variables that point git at the repository the caller is in. */
export const withoutRepoGitVars = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const local = new Set<string>(repoLocalGitVars);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !local.has(name)));
};

export const git = (root: string, args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', env: env ?? process.env }).trim();

export const workingTree = (root: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'genki-verify-'));
  try {
    const index = join(dir, 'index');
    const realIndex = resolve(root, git(root, ['rev-parse', '--git-path', 'index']));
    if (existsSync(realIndex)) {
      const written = Math.floor(statSync(realIndex).mtimeMs / 1000);
      copyFileSync(realIndex, index);
      utimesSync(index, written, written);
    }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(root, ['add', '--all', '--', ':/'], env);
    return git(root, ['write-tree'], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const inGitDir = (root: string, name: string) =>
  resolve(root, git(root, ['rev-parse', '--git-dir']), name);

export const stampPath = (root: string) => inGitDir(root, 'genki-verify-ok');

export const reportPath = (root: string) => inGitDir(root, 'genki-verify-report.json');

export const readStamp = (root: string): string | undefined => {
  const path = stampPath(root);
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
};

// `<tree> <base>`: the working tree verify passed on and the merge base it ran against.
export const writeStamp = (root: string, tree: string, base?: string) =>
  writeFileSync(stampPath(root), `${base ? `${tree} ${base}` : tree}\n`);

// A base given with --base need not be the merge base, so a rebase cannot be replayed from it.
export const stampBase = (options: { base?: string }, base: string): string | undefined =>
  options.base ? undefined : base;

// Fresh for the stamped tree, or for the stamped change replayed cleanly on a later base.
export const stampFresh = (
  stamp: string | undefined,
  tree: string,
  replay?: (tree: string, base: string) => string | undefined,
) => {
  if (!stamp) return false;
  const [stamped, base] = stamp.split(' ');
  if (stamped === tree) return true;
  return !!stamped && !!base && !!replay && replay(stamped, base) === tree;
};

const isAncestor = (root: string, ancestor: string, descendant: string) =>
  spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
    cwd: root,
    env: withoutRepoGitVars(process.env),
  }).status === 0;

// The verified change replayed on a later origin/main, when that merge has no conflict.
export const replayOnto =
  (root: string, newBase: string | undefined) =>
  (tree: string, base: string): string | undefined => {
    if (!newBase || newBase === base || !isAncestor(root, base, newBase)) return undefined;
    const merged = spawnSync(
      'git',
      ['merge-tree', '--write-tree', `--merge-base=${base}`, newBase, tree],
      { cwd: root, encoding: 'utf8', env: withoutRepoGitVars(process.env) },
    );
    return merged.status === 0 ? merged.stdout.split('\n')[0]?.trim() : undefined;
  };

export const mergeBaseOf = (root: string, commit: string): string | undefined => {
  try {
    return git(root, ['merge-base', 'origin/main', commit]);
  } catch {
    return undefined;
  }
};

export const mergeBase = (root: string): string | undefined => {
  try {
    const fromHead = git(root, ['merge-base', 'origin/main', 'HEAD']);
    const merging = spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], {
      cwd: root,
      encoding: 'utf8',
      env: withoutRepoGitVars(process.env),
    });
    if (merging.status !== 0) return fromHead;
    const fromMerge = git(root, ['merge-base', 'origin/main', merging.stdout.trim()]);
    return isAncestor(root, fromHead, fromMerge) ? fromMerge : fromHead;
  } catch {
    return undefined;
  }
};

export const hasOwnChanges = (root: string, base: string, tree = workingTree(root)) =>
  git(root, ['rev-parse', `${base}^{tree}`]) !== tree;

export const untrackedFiles = (root: string) =>
  git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ':/'])
    .split('\0')
    .filter(Boolean);

const codeFolders = /^(apps|packages|scripts|infra|\.github|examples|docker|test)\//;

// What the stop hook counts: tracked changes, and untracked files only in the code folders.
export const codeChangesSince = (root: string, base: string): Change[] => [
  ...parseNameStatus(git(root, ['diff', '--name-status', base, '--', ':/'])),
  ...untrackedFiles(root)
    .filter((path) => codeFolders.test(path))
    .map((path) => ({ status: 'A', path })),
];

export const hasCodeChanges = (changes: Change[]) => scopeOf(changes).tests !== 'none';

export const changesSince = (root: string, base: string): Change[] => [
  ...parseNameStatus(git(root, ['diff', '--name-status', base, '--', ':/'])),
  ...untrackedFiles(root).map((path) => ({ status: 'A', path })),
];

const testRoots = /^(packages\/[^/]+\/src\/|apps\/[^/]+\/src\/|scripts\/|examples\/[^/]+\/[^/]+$)/;
const readsFromDisk = /\b(readFileSync|readFile|readdirSync|readdir|globSync)\(/;

export const fileReadingTests = (root: string): string[] =>
  git(root, ['ls-files', '-z', '--', '*.test.ts', '*.test.tsx'])
    .split('\0')
    .filter((path) => testRoots.test(path) && existsSync(join(root, path)))
    .filter((path) => readsFromDisk.test(readFileSync(join(root, path), 'utf8')));

// The lockfile changes what node_modules holds, and vitest.config.ts loads the sequencer.
export const rerunsEverything =
  /(^|\/)(package\.json|package-lock\.json|(vitest|vite)\.config\.[cm]?[jt]s)$|^scripts\/verify-sequencer\.ts$/;

const startsBicep = /\[\s*['"]bicep['"]/;
const listsDirectories = /\b(readdirSync|readdir|globSync)\(/;
const namedDirectory = /['"`](?:\.\.\/)*(\.?[\w-]+)\//g;

/** `reads` holds the directories a test reads; a test without it always runs. */
export interface DiskTest {
  path: string;
  reads?: string[];
}

const grouped = new Set(['apps', 'packages', 'examples']);
const quoted = /(['"`])((?:(?!\1)[^\\\n])*)\1/g;

// `apps/<name>`, `packages/<name>` and `examples/<name>`; any other top-level directory whole.
const folderOf = (segments: string[], topLevel: Set<string>): string | undefined => {
  const [top = '', second = ''] = segments;
  if (!topLevel.has(top)) return undefined;
  return grouped.has(top) && /^[\w.-]+$/.test(second) ? `${top}/${second}` : top;
};

const unplaced = Symbol('unplaced');

const fromDirname = /^\$\{import\.meta\.dirname\}\//;
const fromVariable = /^\$\{[^}]*\}\//;

// The directory (or root file) a quoted path names; `unplaced` when it reaches a place no directory stands for.
const namedFolder = (
  testPath: string,
  literal: string,
  topLevel: Set<string>,
  rootFiles: Set<string>,
): string | typeof unplaced | undefined => {
  if (/\s/.test(literal)) return undefined;
  if (fromDirname.test(literal))
    return namedFolder(testPath, literal.replace(fromDirname, './'), topLevel, rootFiles);
  if (fromVariable.test(literal)) {
    const rest = literal.replace(fromVariable, '');
    if (rest.split('/').includes('..')) return unplaced;
    if (rootFiles.has(rest)) return rest;
    return folderOf(rest.split('/'), topLevel);
  }
  if (literal.startsWith('$')) return undefined;
  if (/^\.\.?\//.test(literal)) {
    const resolved = posix.normalize(posix.join(posix.dirname(testPath), literal));
    if (resolved === '.' || /^(\.\.\/)*\.\.$/.test(resolved)) return undefined;
    const inRepo = folderOf(resolved.split('/'), topLevel);
    if (inRepo) return inRepo;
    const fromRoot = folderOf(literal.replace(/^(\.\.?\/)+/, '').split('/'), topLevel);
    return fromRoot ?? unplaced;
  }
  if (!literal.includes('/'))
    return rootFiles.has(literal) ? literal : folderOf([literal], topLevel);
  return folderOf(literal.split('/'), topLevel);
};

const namedImports = /import\s*\{([^}]*)\}\s*from\s*['"](?!node:)[^'"]+['"]/g;

// The values a test imports from another module, such as a directory constant.
const importedNames = (source: string) =>
  [...source.matchAll(namedImports)].flatMap((match) =>
    (match[1] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name && !name.startsWith('type '))
      .map((name) => name.split(/\s+as\s+/).pop() ?? ''),
  );

const pathCall =
  '(?<![.\\w])(?:join|resolve|readFileSync|readFile|readdirSync|readdir|globSync|existsSync)';

// The imported names (not the root) a path is built from: each reads a place the source does not name.
const importedPathNames = (source: string) =>
  importedNames(source)
    .filter((name) => name !== 'repoRoot')
    .filter((name) => new RegExp(`${pathCall}\\([^;\\n]*?\\b${name}\\b`).test(source));

/** The module an import leads to from a file, `library` for an outside package, or `missing`. */
export type Resolve = (from: string, specifier: string) => string | 'library' | 'missing';

/** Follows imported path names to the module that defines them; without it such a test always runs. */
export interface Imports {
  resolve: Resolve;
  read: (path: string) => string | undefined;
}

const escaped = (name: string) => name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

const importSpecifier = (source: string, name: string): string | undefined => {
  for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const names = (match[1] ?? '').split(',').map((part) =>
      part
        .trim()
        .split(/\s+as\s+/)
        .pop(),
    );
    if (names.includes(name)) return match[2];
  }
  return undefined;
};

// The module that defines an exported name, through `export { name } from` and `export * from`.
const definingModule = (
  path: string,
  name: string,
  imports: Imports,
  depth = 0,
): string | undefined => {
  const source = imports.read(path);
  if (source === undefined || depth > 5) return undefined;
  const local = new RegExp(`export\\s+(?:const|let|function|class)\\s+${escaped(name)}\\b`);
  if (local.test(source)) return path;
  for (const match of source.matchAll(/export\s*(\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g)) {
    const list = match[1] ?? '';
    const named =
      list === '*' ||
      list
        .slice(1, -1)
        .split(',')
        .some(
          (part) =>
            part
              .trim()
              .split(/\s+as\s+/)
              .pop() === name,
        );
    if (!named) continue;
    const next = imports.resolve(path, match[2] ?? '');
    if (next === 'library' || next === 'missing') continue;
    const found = definingModule(next, name, imports, depth + 1);
    if (found) return found;
  }
  return undefined;
};

// Every directory listing names the directory it lists, as `readdirSync(join(root, 'infra/env'))`.
const listsOnlyNamedDirectories = (source: string) =>
  [...source.matchAll(new RegExp(`${listsDirectories.source}([^;\\n]*)`, 'g'))].every((match) =>
    new RegExp(namedDirectory.source).test(match[2] ?? ''),
  );

const placeBicep = (path: string, source: string, rootFiles: string[]): DiskTest => {
  if (listsDirectories.test(source) && !listsOnlyNamedDirectories(source)) return { path };
  const named = [...source.matchAll(namedDirectory)].map((match) => match[1] ?? '');
  const files = new Set(rootFiles);
  const namedFiles = [...source.matchAll(quoted)]
    .map((match) => match[2] ?? '')
    .filter((literal) => files.has(literal));
  const own = path.split('/')[0] ?? '';
  return { path, reads: [...new Set(['infra', '.github', own, ...named, ...namedFiles])].sort() };
};

// A path imported from another module reads what that module names; a library names no place here.
const importedReads = (
  path: string,
  source: string,
  topLevel: string[],
  rootFiles: string[],
  imports: Imports | undefined,
  depth: number,
): string[] | undefined => {
  const reads: string[] = [];
  for (const name of importedPathNames(source)) {
    const specifier = importSpecifier(source, name);
    if (!imports || !specifier) return undefined;
    const module = imports.resolve(path, specifier);
    if (module === 'library') continue;
    if (module === 'missing' || depth > 2) return undefined;
    const defining = definingModule(module, name, imports);
    const definition = defining === undefined ? undefined : imports.read(defining);
    if (defining === undefined || definition === undefined) return undefined;
    const placed = placeTest(defining, definition, topLevel, rootFiles, imports, depth + 1);
    if (!placed.reads) return undefined;
    reads.push(...placed.reads);
  }
  return reads;
};

// A test reads its own app, package or example (or its top-level directory) and the folders it names.
export const placeTest = (
  path: string,
  source: string,
  topLevel: string[],
  rootFiles: string[] = [],
  imports?: Imports,
  depth = 0,
): DiskTest => {
  if (startsBicep.test(source)) return placeBicep(path, source, rootFiles);
  const imported = importedReads(path, source, topLevel, rootFiles, imports, depth);
  if (!imported) return { path };
  const top = new Set(topLevel);
  const files = new Set(rootFiles);
  const named = [...source.matchAll(quoted)].map((match) =>
    namedFolder(path, match[2] ?? '', top, files),
  );
  if (named.includes(unplaced)) return { path };
  const own = folderOf(path.split('/'), new Set([...top, path.split('/')[0] ?? '']));
  const reads = named.filter((folder): folder is string => typeof folder === 'string');
  return { path, reads: [...new Set([own ?? '', ...reads, ...imported])].filter(Boolean).sort() };
};

const sourceExtensions = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

// The repository's own modules: relative paths and the workspace packages, through their `source` export.
export const repoImports = (root: string): Imports => {
  const packages = new Map<string, { dir: string; exports: Record<string, unknown> }>();
  for (const manifest of git(root, [
    'ls-files',
    '--',
    'packages/*/package.json',
    'apps/*/package.json',
  ]).split('\n')) {
    if (!manifest) continue;
    const parsed = JSON.parse(readFileSync(join(root, manifest), 'utf8')) as {
      name?: string;
      exports?: Record<string, unknown>;
    };
    if (parsed.name)
      packages.set(parsed.name, { dir: posix.dirname(manifest), exports: parsed.exports ?? {} });
  }
  const existing = (path: string) => {
    const bare = path.replace(/\.js$/, '');
    for (const candidate of [path, ...sourceExtensions.map((ext) => `${bare}${ext}`)])
      if (existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile())
        return candidate;
    return undefined;
  };
  const resolveImport: Resolve = (from, specifier) => {
    if (specifier.startsWith('.'))
      return existing(posix.normalize(posix.join(posix.dirname(from), specifier))) ?? 'missing';
    const name = specifier
      .split('/')
      .slice(0, specifier.startsWith('@') ? 2 : 1)
      .join('/');
    const found = packages.get(name);
    if (!found) return 'library';
    const entry = found.exports[`.${specifier.slice(name.length)}`];
    const source =
      typeof entry === 'object' && entry !== null && 'source' in entry ? entry.source : undefined;
    if (typeof source !== 'string') return 'missing';
    return existing(posix.join(found.dir, source)) ?? 'missing';
  };
  return {
    resolve: resolveImport,
    read: (path) =>
      existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined,
  };
};

const topLevelDirectories = (root: string) =>
  git(root, ['ls-tree', '-d', '--name-only', 'HEAD']).split('\n').filter(Boolean);

const topLevelFiles = (root: string) => {
  const directories = new Set(topLevelDirectories(root));
  return git(root, ['ls-tree', '--name-only', 'HEAD'])
    .split('\n')
    .filter((name) => name && !directories.has(name));
};

export const diskTests = (root: string): DiskTest[] => {
  const topLevel = topLevelDirectories(root);
  const rootFiles = topLevelFiles(root);
  const imports = repoImports(root);
  return git(root, ['ls-files', '-z', '--', '*.test.ts', '*.test.tsx'])
    .split('\0')
    .filter((path) => testRoots.test(path) && existsSync(join(root, path)))
    .flatMap((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      return readsFromDisk.test(source) || startsBicep.test(source)
        ? [placeTest(path, source, topLevel, rootFiles, imports)]
        : [];
    });
};

export const runsEveryDiskTest = (changed: string[]) =>
  changed.some((path) => path.startsWith('.github/workflows/') || rerunsEverything.test(path));

export const diskTestsToRun = (tests: DiskTest[], changed: string[], all: boolean): string[] =>
  tests
    .filter(
      ({ reads }) =>
        all ||
        !reads ||
        runsEveryDiskTest(changed) ||
        changed.some((path) => reads.some((dir) => path === dir || path.startsWith(`${dir}/`))),
    )
    .map(({ path }) => path);

// A new file can match a test's import.meta.glob though no file it loaded changed.
export const testsLeftOut = (
  record: LoadRecord | undefined,
  plan: { changedPaths: string[]; addedPaths: string[]; fileReadingTests: string[]; all: boolean },
  hashOf: HashOf,
  globs: (path: string) => boolean,
): string[] => {
  if (!record || plan.all || runsEveryDiskTest(plan.changedPaths)) return [];
  const globbing = plan.addedPaths.length
    ? Object.keys(record.tests).filter((test) => loadsOf(record, test).some(globs))
    : [];
  return testsToSkip(
    record,
    { changed: plan.changedPaths, keep: [...plan.fileReadingTests, ...globbing] },
    hashOf,
  );
};

const globsFiles = (root: string) => (path: string) => {
  try {
    return readFileSync(join(root, path), 'utf8').includes('import.meta.glob');
  } catch {
    return false;
  }
};

const readRecord = (path: string): LoadRecord | undefined => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as LoadRecord;
  } catch {
    return undefined;
  }
};

const writeRecord = (path: string, record: LoadRecord) => {
  mkdirSync(join(path, '..'), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(record));
  renameSync(temporary, path);
};

const memo = (hashOf: HashOf): HashOf => {
  const known = new Map<string, string>();
  return (path) => known.get(path) ?? known.set(path, hashOf(path)).get(path) ?? '';
};

const withRerun = (rerun: string, step: Step): Step => ({ ...step, rerun });

const npmStep = (name: string, args: string[]): Step => {
  const npm = npmCommand(args);
  return { name, ...npm, display: `npm ${args.join(' ')}` };
};

export const vitestCli = 'node_modules/vitest/vitest.mjs';

// Straight through node, not `npm exec`, which runs it in cmd.exe on Windows with its 8191-character limit.
const vitestStep = (name: string, args: string[]): Step => ({
  name,
  command: process.execPath,
  args: [vitestCli, ...args],
  display: `npx vitest ${args.join(' ')}`,
});

export interface Plan {
  scope: Scope;
  base: string;
  staticOnly: boolean;
  changedFiles: string[];
  changedPaths?: string[];
  fileReadingTests: string[];
  maxWorkers: number;
  /** With `--all`: every check over the whole repository. */
  all?: boolean;
}

// A change to these can reformat files the change does not hold.
const formatsEverything =
  /(^|\/)(package\.json|package-lock\.json|\.prettierrc[^/]*|\.prettierignore|\.editorconfig)$/;
const formatFileLimit = 100;

// CI checks every file, so main is formatted; a change can only break the format of the files it holds.
export const formatStep = (changedFiles: string[], all = false): Step => {
  const whole = ['run', 'format:check', '--', '--cache', '--cache-strategy', 'content'];
  const everything =
    all ||
    changedFiles.length === 0 ||
    changedFiles.length > formatFileLimit ||
    changedFiles.some((path) => formatsEverything.test(path));
  if (everything) return npmStep('format', whole);
  const own = ['--check', '--cache', '--cache-strategy', 'content', '--ignore-unknown'];
  // Straight to prettier: the format:check script names `.`, which would check every file as well.
  return withRerun(
    `npx prettier ${[...own, ...changedFiles].join(' ')}`,
    npmStep('format', ['exec', '--', 'prettier', ...own, ...changedFiles]),
  );
};

export const touchesAdrs = (paths: string[]) =>
  paths.some(
    (path) =>
      path.startsWith('docs/adr/') ||
      path.endsWith('.md') ||
      path === 'scripts/adr-check.ts' ||
      path === 'scripts/adr-index.ts' ||
      /\.test\.tsx?$/.test(path),
  );

// Fewer workers under load, so overlapping verify runs time out less; a quarter of the cores at least.
export const vitestWorkers = (load: number, cores: number) =>
  Math.max(1, Math.min(cores - 1, Math.max(Math.ceil(cores / 4), Math.floor(cores - load))));

// Windows always reports a load average of 0, so take three quarters of the cores as busy there.
export const testLoad = (platform: NodeJS.Platform, cores: number, measured: number) =>
  platform === 'win32' ? (cores * 3) / 4 : measured;

export const workersVariable = 'GENKI_VERIFY_WORKERS';

export type Workers = { count: number; line: string; note?: string };

// A positive integer in GENKI_VERIFY_WORKERS replaces the load-based count, held to 1..cores-1.
export const testWorkers = (
  value: string | undefined,
  load: number,
  cores: number,
  loadName = 'load',
): Workers => {
  const onLoad = `${loadName} ${load.toFixed(1)} on ${cores} cores`;
  const asked = value?.trim() ?? '';
  if (/^\d+$/.test(asked) && Number(asked) >= 1) {
    const count = Math.max(1, Math.min(cores - 1, Number(asked)));
    const held = count === Number(asked) ? '' : ' (at most one per core but one)';
    return {
      count,
      line: `${onLoad}: ${count} vitest worker(s) from ${workersVariable}=${asked}${held}`,
    };
  }
  const count = vitestWorkers(load, cores);
  const line = `${onLoad}: ${count} vitest worker(s)`;
  if (!asked) return { count, line };
  return {
    count,
    line,
    note: `${workersVariable}=${JSON.stringify(value)} is not a positive integer, so the load sets the count.`,
  };
};

export const testReporter = './scripts/verify-reporter.ts';

// Type-aware rules read other files, so a cached pass can hide a new error; these files lint without the cache.
export const typeAwareLint = {
  files: ['apps/api/src/**/*.ts', 'apps/worker/src/**/*.ts'],
  ignores: ['**/*.test.ts', '**/*.test-utils.ts', 'apps/api/src/testkit.ts'],
};

export const cachedLintIgnores = [
  ...typeAwareLint.files,
  ...typeAwareLint.ignores.map((pattern) => `!${pattern}`),
];

const ignoring = (patterns: string[]) =>
  patterns.flatMap((pattern) => ['--ignore-pattern', pattern]);

export const lintSteps = (): Step[] => [
  withRerun(
    'npm run lint',
    npmStep('lint', [
      'exec',
      '--',
      'eslint',
      '--cache',
      '--cache-strategy',
      'content',
      '--cache-location',
      'node_modules/.cache/eslint/',
      ...ignoring(cachedLintIgnores),
      '.',
    ]),
  ),
  withRerun(
    ['npx eslint', ...ignoring(typeAwareLint.ignores), ...typeAwareLint.files]
      .map((arg) => (arg.includes('*') ? `'${arg}'` : arg))
      .join(' '),
    npmStep('lint type-aware', [
      'exec',
      '--',
      'eslint',
      ...ignoring(typeAwareLint.ignores),
      ...typeAwareLint.files,
    ]),
  ),
];

export const verifySteps = ({
  scope,
  base,
  staticOnly,
  changedFiles,
  changedPaths,
  ...rest
}: Plan): Step[] => {
  const steps: Step[] = [
    formatStep(changedFiles, rest.all),
    npmStep('api changes', ['run', 'api:changes:check']),
    npmStep('component changes', ['run', 'components:changes:check']),
    npmStep('comments', ['run', 'comments:check', '--', base]),
  ];
  if (touchesAdrs(changedPaths ?? changedFiles))
    steps.push(npmStep('adr', ['run', 'adr:check', '--', base]));
  if (scope.static)
    steps.push(
      ...lintSteps(),
      npmStep('typecheck', ['run', 'typecheck']),
      npmStep('imports', ['run', 'imports:check']),
      npmStep('definitions compat', ['run', 'definitions:compat']),
      npmStep('api compat', ['run', 'api:compat', '--', base]),
      npmStep('atlas', ['run', 'atlas:build', '--', '--check']),
    );
  if (staticOnly) return steps;
  if (scope.size) steps.push(npmStep('size', ['run', 'size']));
  if (scope.tests !== 'none')
    steps.push(
      vitestStep('tests', [
        'related',
        '--run',
        '--passWithNoTests',
        '--bail=1',
        `--maxWorkers=${rest.maxWorkers}`,
        '--reporter=default',
        `--reporter=${testReporter}`,
        ...new Set([
          ...changedFiles.filter((path) => !rerunsEverything.test(path)),
          ...rest.fileReadingTests,
        ]),
      ]),
    );
  return steps;
};

export interface TestReport {
  files: { file: string; errors: string[]; tests?: { name: string; error: string }[] }[];
  unhandled: string[];
  /** Test files that skipped a test: what they load is only part of what they can load. */
  skipped?: string[];
}

const timedOut = /^(Test|Hook) timed out in \d+ms/;
const firstLine = (message: string) => message.split('\n')[0];

export type Verdict = { rerun: string[] } | { fail: string };

// Rerun only files whose every error is a timeout; anything else fails at once.
export const timedOutFiles = (report: TestReport | undefined): Verdict => {
  if (!report)
    return { fail: 'vitest wrote no report, so verify cannot tell a timeout from a failure' };
  if (report.unhandled.length)
    return {
      fail: `${report.unhandled.length} unhandled error(s), the first: ${firstLine(report.unhandled[0] ?? '')}`,
    };
  if (!report.files.length) return { fail: 'vitest failed, but no test file did' };
  const other = report.files.find(
    ({ errors }) => !errors.length || !errors.every((error) => timedOut.test(error)),
  );
  if (other)
    return {
      fail: `${other.file}: ${firstLine(other.errors.find((error) => !timedOut.test(error)) ?? 'failed without an error')}`,
    };
  return { rerun: report.files.map(({ file }) => file) };
};

export type Settled = { passedOnRerun: string[] } | { fail: string };

// Rerun alone, not with vitest's retry, which retries inside the same loaded run.
export const settleTests = (
  report: TestReport | undefined,
  rerun: (file: string) => boolean,
): Settled => {
  const verdict = timedOutFiles(report);
  if ('fail' in verdict) return verdict;
  const failedAgain = verdict.rerun.filter((file) => !rerun(file));
  return failedAgain.length
    ? { fail: `failed again when run on its own: ${failedAgain.join(', ')}` }
    : { passedOnRerun: verdict.rerun };
};

export const rerunStep = (file: string): Step => vitestStep('rerun', ['run', file]);

const readReport = (path: string): TestReport | undefined => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as TestReport;
  } catch {
    return undefined;
  }
};

export type Spawn = (step: Step, env?: NodeJS.ProcessEnv) => boolean;

const withoutBail = (step: Step): Step => ({
  ...step,
  args: step.args.filter((arg) => arg !== '--bail=1'),
  display: step.display.replace(' --bail=1', ''),
});

// The run bails at the first failed test; when that was only a timeout, the files it skipped still need a run.
export const runTests = (report: string, step: Step, spawn: Spawn): Settled => {
  const once = (run: Step) => {
    rmSync(report, { force: true });
    return spawn(run, { ...process.env, GENKI_VERIFY_REPORT: report });
  };
  if (once(step)) return { passedOnRerun: [] };
  const first = readReport(report);
  const verdict = timedOutFiles(first);
  if ('fail' in verdict || !step.args.includes('--bail=1'))
    return settleTests(first, (file) => spawn(rerunStep(file)));
  if (once(withoutBail(step))) return { passedOnRerun: verdict.rerun };
  return settleTests(readReport(report), (file) => spawn(rerunStep(file)));
};

export const rerunNote = (files: string[]) =>
  files.length
    ? `These test files timed out in the full run and passed only on a rerun on their own:\n  ${files.join('\n  ')}`
    : undefined;

const majorOf = (version: string) => version.replace(/^v/, '').split('.')[0];

export const nodeMismatch = (running: string, pinned: string | undefined) =>
  pinned && majorOf(running) !== majorOf(pinned)
    ? `Node ${running} runs, mise.toml pins ${pinned}. Run through mise: \`mise exec -- npm run verify\`.`
    : undefined;

export const lockfileStale = (root: string): boolean | 'npm failed' => {
  const path = join(root, 'package-lock.json');
  const before = readFileSync(path, 'utf8');
  try {
    const npm = npmCommand([
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ]);
    const result = spawnSync(npm.command, npm.args, { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) return 'npm failed';
    return readFileSync(path, 'utf8') !== before;
  } finally {
    writeFileSync(path, before);
  }
};

export const hasCommand = (command: string) =>
  spawnSync(command, ['version'], { stdio: 'ignore' }).status === 0;

export const gitleaksStep = (range: string): Step => {
  const args = [
    'git',
    `--log-opts=${range}`,
    '--redact',
    '--verbose',
    '--no-banner',
    '--exit-code',
    '1',
    '.',
  ];
  return { name: 'secrets', command: 'gitleaks', args, display: `gitleaks ${args.join(' ')}` };
};

export const gitleaksMissing =
  'gitleaks is not installed, so the secret scan did not run here (CI runs it on every pull request). Install it with `brew install gitleaks` or from https://github.com/gitleaks/gitleaks.';

const fail = (message: string): never => {
  console.error(`\nverify failed: ${message}`);
  process.exit(1);
};

const spawnStep = (root: string, step: Step, env = process.env) => {
  console.log(`\n> ${step.name}: ${step.display}`);
  return spawnSync(step.command, step.args, { cwd: root, stdio: 'inherit', env }).status === 0;
};

/** The static steps run side by side, the type check first as the slowest; the tests only after them. */
export const phases = (steps: Step[], secrets?: Step) => {
  const sideBySide = steps.filter((step) => step.name !== 'tests');
  const typecheck = sideBySide.filter((step) => step.name === 'typecheck');
  return {
    sideBySide: [
      ...typecheck,
      ...sideBySide.filter((step) => step.name !== 'typecheck'),
      ...(secrets ? [secrets] : []),
    ],
    tests: steps.find((step) => step.name === 'tests'),
  };
};

// Most static steps are one short node process each: one per core but one, at least half the cores under load.
export const staticBudget = (load: number, cores: number) =>
  Math.max(Math.ceil(cores / 2), vitestWorkers(load, cores));

export type StartStep = (step: Step) => {
  done: Promise<{ ok: boolean; output: string }>;
  stop: () => void;
};

export interface StepResult {
  step: Step;
  ok: boolean;
  seconds: number;
  output: string;
}

export interface SideBySide {
  results: StepResult[];
  failed?: StepResult;
  /** The steps stopped or never started because another one failed. */
  stopped: Step[];
}

// Runs at most `budget` steps at once, in order; the first failure stops the rest.
export const runSideBySide = (
  steps: Step[],
  budget: number,
  start: StartStep,
  onDone: (result: StepResult) => void = () => {},
  now: () => number = () => performance.now(),
): Promise<SideBySide> =>
  new Promise((resolve) => {
    const queue = [...steps];
    const running = new Map<Step, () => void>();
    const results: StepResult[] = [];
    let failed: StepResult | undefined;
    const next = () => {
      while (!failed && running.size < budget && queue.length) {
        const step = queue.shift() as Step;
        const began = now();
        const started = start(step);
        running.set(step, started.stop);
        void started.done.then(({ ok, output }) => {
          if (!running.delete(step) || failed) return;
          const result = { step, ok, seconds: (now() - began) / 1000, output };
          results.push(result);
          onDone(result);
          if (!ok) {
            failed = result;
            const stopped = [...running.keys(), ...queue];
            for (const stop of running.values()) stop();
            running.clear();
            resolve({ results, failed, stopped });
            return;
          }
          next();
          if (!running.size && !queue.length) resolve({ results, stopped: [] });
        });
      }
    };
    if (!steps.length) resolve({ results, stopped: [] });
    next();
  });

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const errorLine = /error|\[warn\]|✖|✗|\bfail|leaks found|^(File|Finding):/i;
const shownLines = 5;

export const rerunCommand = (step: Step, report?: TestReport) => {
  if (step.name === 'tests' && report?.files.length)
    return `npx vitest run ${report.files.map(({ file }) => file).join(' ')}`;
  const command = step.rerun ?? step.display;
  return command.length > 200 ? `the command printed after "> ${step.name}:" above` : command;
};

const firstOf = (message: string) => (message.split('\n')[0] ?? '').trim();

// What failed: each failed test with its first assertion line, or the step's error lines.
const failedLines = (output: string, report?: TestReport): string[] => {
  if (report)
    return [
      ...report.files.flatMap(({ file, errors, tests }) =>
        tests?.length
          ? tests.map(({ name, error }) => `${file} > ${name}: ${firstOf(error)}`)
          : [`${file}: ${firstOf(errors[0] ?? 'failed without an error')}`],
      ),
      ...report.unhandled.map((error) => `unhandled: ${firstOf(error)}`),
    ];
  const lines: string[] = [];
  let heading = '';
  for (const raw of output.replace(ansi, '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    // eslint names the file once, on an unindented line above its indented errors.
    if (!/^\s/.test(raw) && !errorLine.test(line)) heading = line;
    if (!errorLine.test(line) || line.startsWith('>')) continue;
    if (/^\s/.test(raw) && heading && !lines.includes(heading)) lines.push(heading);
    lines.push(line);
  }
  return lines;
};

export const failureSummary = ({
  step,
  seconds,
  output = '',
  report,
}: {
  step: Step;
  seconds: number;
  output?: string;
  report?: TestReport;
}) => {
  const lines = failedLines(output, report);
  const more = lines.length - shownLines;
  return [
    `verify failed at ${step.name} after ${seconds.toFixed(1)} s`,
    ...lines.slice(0, shownLines).map((line) => `  ${line}`),
    ...(more > 0 ? [`  (${more} more above)`] : []),
    `Rerun only this step: ${rerunCommand(step, report)}`,
  ].join('\n');
};

/** The stop of every step still running, so a signal to verify stops them too. */
export const running = new Set<() => void>();

// Each step's output is held and printed whole when it ends, so steps side by side do not interleave.

export const startStep =
  (root: string): StartStep =>
  (step) => {
    const child = spawn(step.command, step.args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: process.stdout.isTTY ? { ...process.env, FORCE_COLOR: '1' } : process.env,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<{ ok: boolean; output: string }>((resolve) => {
      child.on('error', (error) =>
        resolve({ ok: false, output: `${Buffer.concat(chunks).toString()}${error.message}` }),
      );
      child.on('close', (code) =>
        resolve({ ok: code === 0, output: Buffer.concat(chunks).toString() }),
      );
    });
    // The whole process group, since npm starts the real command as a child of its own.
    const stop = () => {
      if (child.exitCode !== null || child.pid === undefined) return;
      if (process.platform === 'win32')
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill('SIGTERM');
        }
    };
    running.add(stop);
    void done.then(() => running.delete(stop));
    return { done, stop };
  };

// Steps run in their own process group, so Ctrl-C reaches verify alone; it stops them before it exits.
export const stopOnSignals = () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      for (const stop of running) stop();
      process.exit(128 + (constants.signals[signal] ?? 0));
    });
};

const printResult = ({ step, ok, seconds, output }: StepResult) => {
  console.log(`\n> ${step.name}: ${step.display}`);
  if (output.trim()) process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  console.log(`${ok ? 'passed' : 'FAILED'}: ${step.name} in ${seconds.toFixed(1)} s`);
};

export interface Options {
  staticOnly: boolean;
  all: boolean;
  base?: string;
}

export const parseOptions = (argv: string[]): Options => {
  const at = argv.indexOf('--base');
  const base = at >= 0 ? argv[at + 1] : undefined;
  return {
    staticOnly: argv.includes('--static'),
    all: argv.includes('--all'),
    ...(base ? { base } : {}),
  };
};

const everything: Scope = { static: true, tests: 'all', size: true, image: true };

const failWith = (summary: string): never => {
  console.error(`\n${summary}`);
  process.exit(1);
};

const main = async () => {
  const began = performance.now();
  const elapsed = () => (performance.now() - began) / 1000;
  const root = repoRoot;
  const { staticOnly, all, ...options } = parseOptions(process.argv.slice(2));
  const base =
    options.base ??
    mergeBase(root) ??
    fail('no merge base with origin/main; run git fetch origin main');

  const mismatch = nodeMismatch(process.versions.node, pinnedNode(root));
  if (mismatch) fail(mismatch);

  const changes = changesSince(root, base);
  const scope = all ? everything : scopeOf(changes);
  console.log(`verify against ${base.slice(0, 12)}: ${JSON.stringify(scope)}`);

  const tree = workingTree(root);

  console.log('\n> lockfile: npm install --package-lock-only --ignore-scripts');
  const lockfile = lockfileStale(root);
  if (lockfile === 'npm failed')
    fail('lockfile. npm install --package-lock-only failed; see the output above.');
  if (lockfile)
    fail('package-lock.json does not match package.json. Run npm install and keep the lockfile.');

  const changedFiles = changes
    .map((change) => change.path)
    .filter((path) => existsSync(join(root, path)));
  const changedPaths = changes.map((change) => change.path);
  const placed = staticOnly ? [] : diskTests(root);
  const diskTestsRun = diskTestsToRun(placed, changedPaths, all);
  const skipped = placed.length - diskTestsRun.length;
  if (skipped)
    console.log(
      `\n${skipped} test file(s) that read files left out: the change touches nothing they read (CI runs them).`,
    );
  const cores = availableParallelism();
  const plan: Plan = {
    scope,
    base,
    staticOnly,
    changedFiles,
    changedPaths,
    fileReadingTests: diskTestsRun,
    maxWorkers: vitestWorkers(0, cores),
    all,
  };
  let secrets: Step | undefined;
  if (!staticOnly && hasCommand('gitleaks')) secrets = gitleaksStep(`${base}..HEAD`);
  else if (!staticOnly) console.warn(`\n${gitleaksMissing}`);
  const { sideBySide, tests } = phases(verifySteps(plan), secrets);
  const loadName = process.platform === 'win32' ? 'assumed load' : 'load';
  // Read before verify adds its own: the 1-minute average after the static steps still counts them.
  const load = testLoad(process.platform, cores, loadavg()[0] ?? 0);
  const budget = staticBudget(load, cores);
  console.log(
    `\n${sideBySide.length} static step(s), at most ${budget} at once (${loadName} ${load.toFixed(1)} on ${cores} cores); the first failure stops the rest.`,
  );
  stopOnSignals();
  const outcome = await runSideBySide(sideBySide, budget, startStep(root), printResult);
  if (outcome.failed) {
    if (outcome.stopped.length)
      console.log(
        `\nStopped after the first failure: ${outcome.stopped.map((s) => s.name).join(', ')}`,
      );
    failWith(
      failureSummary({
        step: outcome.failed.step,
        seconds: elapsed(),
        output: outcome.failed.output,
      }),
    );
  }
  console.log(`\nstatic steps passed at ${elapsed().toFixed(1)} s`);

  const passedOnRerun: string[] = [];
  if (tests) {
    const workers = testWorkers(process.env[workersVariable], load, cores, loadName);
    const step =
      verifySteps({ ...plan, maxWorkers: workers.count }).find((s) => s.name === 'tests') ?? tests;
    console.log(`\n${[workers.note, workers.line].filter(Boolean).join('\n')}`);
    const report = reportPath(root);
    process.env[firstVariable] = ownTests(changedFiles)
      .filter((path) => existsSync(join(root, path)))
      .join('\n');
    const record = recordPath(root);
    const hashOf = memo(contentHash(root));
    const before = readRecord(record);
    const addedPaths = changes
      .filter(({ status }) => status === 'A' || status === 'R' || status === 'C')
      .map(({ path }) => path);
    const leftOut = testsLeftOut(
      before,
      { ...plan, changedPaths, addedPaths, all: Boolean(all) },
      hashOf,
      globsFiles(root),
    );
    const runDir = mkdtempSync(join(tmpdir(), 'genki-verify-loaded-'));
    writeFileSync(join(runDir, 'skip.txt'), leftOut.join('\n'));
    process.env[skipVariable] = join(runDir, 'skip.txt');
    process.env[loadedDirVariable] = runDir;
    if (leftOut.length)
      console.log(
        `\n${leftOut.length} test file(s) left out: when they last passed, they loaded none of the changed files (CI runs them; delete node_modules/.cache/genki-verify to run them).`,
      );
    const settled = runTests(report, step, (s, env) => spawnStep(root, s, env));
    // A run that bailed may have stopped a file part way, so only a passed run renews the record.
    if ('fail' in settled) {
      const failed = (readReport(report)?.files ?? []).map(({ file }) => file);
      writeRecord(record, recordRun(before, [], new Set(failed), hashOf));
    } else {
      const partial = new Set(readReport(report)?.skipped ?? []);
      writeRecord(record, recordRun(before, readRuns(runDir, root), partial, hashOf));
    }
    rmSync(runDir, { recursive: true, force: true });
    if ('fail' in settled) {
      console.error(`\ntests: ${settled.fail}`);
      failWith(failureSummary({ step, seconds: elapsed(), report: readReport(report) }));
    } else passedOnRerun.push(...settled.passedOnRerun);
    console.log(`\ntests passed at ${elapsed().toFixed(1)} s`);
  }

  if (staticOnly) return;

  const untracked = untrackedFiles(root);
  if (untracked.length)
    console.log(
      `\nUntracked files, check that each belongs in the change:\n  ${untracked.join('\n  ')}`,
    );

  if (workingTree(root) !== tree) fail('the working tree changed while verify ran; run it again.');
  writeStamp(root, tree, stampBase(options, base));
  const note = rerunNote(passedOnRerun);
  if (note) console.log(`\n${note}`);
  console.log(`\nverify green ${tree} in ${elapsed().toFixed(1)} s`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
