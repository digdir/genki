import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNameStatus, scopeOf, type Change, type Scope } from './ci-scope.ts';
import { npmCommand, pinnedNode, repoRoot } from './setup.ts';

export interface Step {
  name: string;
  command: string;
  args: string[];
  display: string;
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

export const rerunsEverything = /(^|\/)(package\.json|(vitest|vite)\.config\.[cm]?[jt]s)$/;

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

// A path built from an imported name (not the root) reads a place the source does not name.
const readsImportedPath = (source: string) =>
  importedNames(source)
    .filter((name) => name !== 'repoRoot')
    .some((name) => new RegExp(`${pathCall}\\([^;\\n]*?\\b${name}\\b`).test(source));

const placeBicep = (path: string, source: string): DiskTest => {
  if (listsDirectories.test(source)) return { path };
  const named = [...source.matchAll(namedDirectory)].map((match) => match[1] ?? '');
  const own = path.split('/')[0] ?? '';
  return { path, reads: [...new Set(['infra', '.github', own, ...named])].sort() };
};

// A test reads its own app, package or example (or its top-level directory) and the folders it names.
export const placeTest = (
  path: string,
  source: string,
  topLevel: string[],
  rootFiles: string[] = [],
): DiskTest => {
  if (startsBicep.test(source)) return placeBicep(path, source);
  if (readsImportedPath(source)) return { path };
  const top = new Set(topLevel);
  const files = new Set(rootFiles);
  const named = [...source.matchAll(quoted)].map((match) =>
    namedFolder(path, match[2] ?? '', top, files),
  );
  if (named.includes(unplaced)) return { path };
  const own = folderOf(path.split('/'), new Set([...top, path.split('/')[0] ?? '']));
  const reads = named.filter((folder): folder is string => typeof folder === 'string');
  return { path, reads: [...new Set([own ?? '', ...reads])].filter(Boolean).sort() };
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
  return git(root, ['ls-files', '-z', '--', '*.test.ts', '*.test.tsx'])
    .split('\0')
    .filter((path) => testRoots.test(path) && existsSync(join(root, path)))
    .flatMap((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      return readsFromDisk.test(source) || startsBicep.test(source)
        ? [placeTest(path, source, topLevel, rootFiles)]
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
}

export const touchesAdrs = (paths: string[]) =>
  paths.some(
    (path) =>
      path.startsWith('docs/adr/') ||
      path.endsWith('.md') ||
      path === 'scripts/adr-check.ts' ||
      path === 'scripts/adr-index.ts' ||
      /\.test\.tsx?$/.test(path),
  );

// Fewer workers under load, so overlapping verify runs time out less.
export const vitestWorkers = (load: number, cores: number) =>
  Math.max(1, Math.min(cores - 1, Math.floor(cores - load)));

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
  npmStep('lint type-aware', [
    'exec',
    '--',
    'eslint',
    ...ignoring(typeAwareLint.ignores),
    ...typeAwareLint.files,
  ]),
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
    npmStep('format', ['run', 'format:check', '--', '--cache', '--cache-strategy', 'content']),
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
  files: { file: string; errors: string[] }[];
  unhandled: string[];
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

export const runTests = (report: string, step: Step, spawn: Spawn): Settled => {
  rmSync(report, { force: true });
  if (spawn(step, { ...process.env, GENKI_VERIFY_REPORT: report })) return { passedOnRerun: [] };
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

const rerunHint = (step: Step) =>
  step.display.length > 200
    ? `Rerun the command printed after "> ${step.name}:" above.`
    : `Rerun it with: ${step.display}`;

const spawnStep = (root: string, step: Step, env = process.env) => {
  console.log(`\n> ${step.name}: ${step.display}`);
  return spawnSync(step.command, step.args, { cwd: root, stdio: 'inherit', env }).status === 0;
};

const run = (root: string, step: Step) => {
  if (!spawnStep(root, step)) fail(`${step.name}. ${rerunHint(step)}`);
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

const main = () => {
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
  };
  const passedOnRerun: string[] = [];
  for (const planned of verifySteps(plan)) {
    if (planned.name !== 'tests') {
      run(root, planned);
      continue;
    }
    // The load right before the tests, after the static steps, is what they run under.
    const load = testLoad(process.platform, cores, loadavg()[0] ?? 0);
    const loadName = process.platform === 'win32' ? 'assumed load' : 'load';
    const workers = testWorkers(process.env[workersVariable], load, cores, loadName);
    const step =
      verifySteps({ ...plan, maxWorkers: workers.count }).find((s) => s.name === 'tests') ??
      planned;
    console.log(`\n${[workers.note, workers.line].filter(Boolean).join('\n')}`);
    const settled = runTests(reportPath(root), step, (s, env) => spawnStep(root, s, env));
    if ('fail' in settled) fail(`tests. ${settled.fail}. ${rerunHint(step)}`);
    else passedOnRerun.push(...settled.passedOnRerun);
  }

  if (staticOnly) return;

  if (hasCommand('gitleaks')) run(root, gitleaksStep(`${base}..HEAD`));
  else console.warn(`\n${gitleaksMissing}`);

  const untracked = untrackedFiles(root);
  if (untracked.length)
    console.log(
      `\nUntracked files, check that each belongs in the change:\n  ${untracked.join('\n  ')}`,
    );

  if (workingTree(root) !== tree) fail('the working tree changed while verify ran; run it again.');
  writeStamp(root, tree, stampBase(options, base));
  const note = rerunNote(passedOnRerun);
  if (note) console.log(`\n${note}`);
  console.log(`\nverify green ${tree}`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
