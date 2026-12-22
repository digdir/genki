import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, posix } from 'node:path';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import { scopeOf } from './ci-scope.ts';
import {
  cachedLintIgnores,
  changesSince,
  diskTests,
  diskTestsToRun,
  failureSummary,
  fileReadingTests,
  git,
  gitleaksStep,
  hasOwnChanges,
  mergeBase,
  nodeMismatch,
  parseOptions,
  phases,
  placeTest,
  readStamp,
  repoImports,
  repoLocalGitVars,
  rerunCommand,
  rerunNote,
  rerunStep,
  rerunsEverything,
  runSideBySide,
  runTests,
  running,
  settleTests,
  stampBase,
  stampFresh,
  startStep,
  staticBudget,
  testLoad,
  testReporter,
  testsLeftOut,
  testWorkers,
  typeAwareLint,
  verifySteps,
  vitestCli,
  vitestWorkers,
  withoutRepoGitVars,
  workingTree,
  writeStamp,
  type Plan,
  type Resolve,
  type StartStep,
  type Step,
  type TestReport,
} from './verify.ts';
import { recordRun } from './verify-loaded.ts';
import { repoRoot } from './setup.ts';

const dirs: string[] = [];
// The repositories here are the tests' own, never the one a git hook running the tests points at.
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutRepoGitVars(process.env) }).trim();

const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), 'genki-verify-test-'));
  dirs.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  sh(dir, 'config', 'user.name', 'test');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(dir, 'a.ts'), 'export const a = 1;\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('git variables from a hook', () => {
  it('runs the tests without the repository-local git variables of whoever started them', () => {
    expect(repoLocalGitVars.filter((name) => name in process.env)).toEqual([]);
  });

  it('leaves out every variable that ties git to one repository and keeps the rest', () => {
    const env = withoutRepoGitVars({
      GIT_DIR: '/repo/.git',
      GIT_WORK_TREE: '/repo',
      GIT_INDEX_FILE: '/repo/.git/index',
      GIT_COMMON_DIR: '/repo/.git',
      GIT_OBJECT_DIRECTORY: '/repo/.git/objects',
      GIT_AUTHOR_NAME: 'kept',
      PATH: '/usr/bin',
    });
    expect(env).toEqual({ GIT_AUTHOR_NAME: 'kept', PATH: '/usr/bin' });
  });

  it('lists what git itself calls repository-local', () => {
    const listed = sh(tmpdir(), 'rev-parse', '--local-env-vars').split('\n');
    const dropped = Object.keys(
      withoutRepoGitVars(Object.fromEntries(listed.map((n) => [n, 'x']))),
    );
    expect(dropped).toEqual([]);
  });

  it('builds a test repository of its own while GIT_DIR points at another one', () => {
    const outer = repo();
    const before = sh(outer, 'rev-parse', 'HEAD');
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(outer, '.git');
    try {
      const inner = repo();
      expect(sh(inner, 'rev-list', '--count', 'HEAD')).toBe('1');
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
    expect(sh(outer, 'rev-parse', 'HEAD')).toBe(before);
    expect(sh(outer, 'rev-list', '--count', 'HEAD')).toBe('1');
  });
});

describe('the verify stamp', () => {
  it('changes when a tracked file changes and when an untracked file appears', () => {
    const dir = repo();
    const clean = workingTree(dir);
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
    const edited = workingTree(dir);
    writeFileSync(join(dir, 'b.ts'), 'export const b = 1;\n');
    const added = workingTree(dir);
    expect(new Set([clean, edited, added]).size).toBe(3);
  });

  it('ignores files git ignores', () => {
    const dir = repo();
    const before = workingTree(dir);
    writeFileSync(join(dir, 'ignored.txt'), 'local');
    expect(workingTree(dir)).toBe(before);
  });

  it('stays fresh when the verified working tree is committed as it is', () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'b.ts'), 'export const b = 1;\n');
    writeStamp(dir, workingTree(dir));
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'second');
    expect(stampFresh(readStamp(dir), sh(dir, 'rev-parse', 'HEAD^{tree}'))).toBe(true);
    expect(stampFresh(readStamp(dir), workingTree(dir))).toBe(true);
  });

  it('sees a same-size edit made in the same second the index was written', () => {
    const dir = repo();
    sh(dir, 'config', 'core.trustCtime', 'false');
    sh(dir, 'config', 'core.checkStat', 'minimal');
    const edited = Date.parse('2026-01-01T00:00:00.500Z') / 1000;
    const indexWritten = Date.parse('2026-01-01T00:00:00.999Z') / 1000 + 0.0007;
    utimesSync(join(dir, 'a.ts'), edited, edited);
    sh(dir, 'update-index', '--refresh');
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
    utimesSync(join(dir, 'a.ts'), edited, edited);
    utimesSync(join(dir, '.git', 'index'), indexWritten, indexWritten);
    const stamp = workingTree(dir);
    sh(dir, 'add', '-A');
    expect(stamp).toBe(sh(dir, 'write-tree'));
  });

  it('goes stale after any later edit', () => {
    const dir = repo();
    writeStamp(dir, workingTree(dir));
    writeFileSync(join(dir, 'a.ts'), 'export const a = 3;\n');
    expect(stampFresh(readStamp(dir), workingTree(dir))).toBe(false);
  });

  it('is missing until verify has passed once', () => {
    expect(stampFresh(readStamp(repo()), 'anything')).toBe(false);
  });

  it('writes the stamp with the tree and the base it was verified against', () => {
    const dir = repo();
    const base = sh(dir, 'rev-parse', 'HEAD');
    writeStamp(dir, workingTree(dir), stampBase({}, base));
    expect(readStamp(dir)).toBe(`${workingTree(dir)} ${base}`);
    expect(stampFresh(readStamp(dir), workingTree(dir))).toBe(true);
  });

  it('writes only the tree when verify ran against a --base given by hand', () => {
    expect(stampBase({ base: 'abc123' }, 'abc123')).toBeUndefined();
  });

  it('lives in the git directory, not in the working tree', () => {
    const dir = repo();
    writeStamp(dir, workingTree(dir));
    expect(readFileSync(join(dir, '.git', 'genki-verify-ok'), 'utf8').trim()).toBe(
      workingTree(dir),
    );
    expect(sh(dir, 'status', '--porcelain')).toBe('');
  });

  it('leaves the real index alone', () => {
    const dir = repo();
    writeFileSync(join(dir, 'b.ts'), 'export const b = 1;\n');
    workingTree(dir);
    expect(sh(dir, 'status', '--porcelain')).toBe('?? b.ts');
  });
});

describe('the change verify checks', () => {
  it('counts uncommitted and untracked files, as the pushed commit will hold them', () => {
    const dir = repo();
    const base = sh(dir, 'rev-parse', 'HEAD');
    expect(hasOwnChanges(dir, base)).toBe(false);
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'b.ts'), 'export const b = 1;\n');
    expect(hasOwnChanges(dir, base)).toBe(true);
    expect(changesSince(dir, base)).toEqual([
      { status: 'M', path: 'a.ts' },
      { status: 'A', path: 'b.ts' },
    ]);
  });

  it("verifies only the lane's own change while a merge of main is in progress", () => {
    const dir = repo();
    const fork = sh(dir, 'rev-parse', 'HEAD');
    sh(dir, 'checkout', '-q', '-b', 'lane');
    writeFileSync(join(dir, 'lane.ts'), 'export const lane = 1;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'lane');
    sh(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'main.ts'), 'export const main = 1;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'main');
    sh(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
    sh(dir, 'checkout', '-q', 'lane');
    expect(mergeBase(dir)).toBe(fork);
    sh(dir, 'merge', '--no-commit', '--no-ff', 'origin/main');
    expect(mergeBase(dir)).toBe(sh(dir, 'rev-parse', 'origin/main'));
    expect(changesSince(dir, mergeBase(dir) as string)).toEqual([{ status: 'A', path: 'lane.ts' }]);
  });

  it('keeps the merge base of HEAD while merging a branch that main does not hold', () => {
    const dir = repo();
    const fork = sh(dir, 'rev-parse', 'HEAD');
    sh(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
    sh(dir, 'checkout', '-q', '-b', 'lane');
    writeFileSync(join(dir, 'lane.ts'), 'export const lane = 1;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'lane');
    sh(dir, 'checkout', '-q', '-b', 'other', fork);
    writeFileSync(join(dir, 'other.ts'), 'export const other = 1;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'other');
    sh(dir, 'checkout', '-q', 'lane');
    sh(dir, 'merge', '--no-commit', '--no-ff', 'other');
    expect(mergeBase(dir)).toBe(fork);
  });

  it('picks the same scope as PR CI, through scopeOf', () => {
    const dir = repo();
    const base = sh(dir, 'rev-parse', 'HEAD');
    writeFileSync(join(dir, 'README.md'), '# docs\n');
    expect(scopeOf(changesSince(dir, base))).toEqual({
      static: false,
      tests: 'none',
      size: false,
      image: false,
    });
  });
});

const plan = (overrides: Partial<Plan> = {}): Plan => ({
  scope: { static: true, tests: 'changed', size: true, image: true },
  base: 'abc123',
  staticOnly: false,
  changedFiles: ['apps/api/src/a.ts', 'package.json'],
  fileReadingTests: ['scripts/flags.test.ts'],
  maxWorkers: 7,
  ...overrides,
});
const names = (p: Plan) => verifySteps(p).map((step) => step.name);

describe('the steps verify runs', () => {
  it('runs the static checks, size and the related tests for a code change', () => {
    expect(names(plan())).toEqual([
      'format',
      'api changes',
      'component changes',
      'comments',
      'lint',
      'lint type-aware',
      'typecheck',
      'imports',
      'definitions compat',
      'api compat',
      'atlas',
      'size',
      'tests',
    ]);
  });

  it("checks the format with a content-keyed cache in prettier's default place under node_modules/.cache", () => {
    const step = verifySteps(plan()).find((s) => s.name === 'format');
    expect(step?.display).toBe('npm run format:check -- --cache --cache-strategy content');
  });

  it('checks the format of only the files the change holds, since CI keeps the rest formatted', () => {
    const format = verifySteps(
      plan({ changedFiles: ['apps/portal/src/a.tsx', 'docs/x.md'], changedPaths: undefined }),
    ).find((s) => s.name === 'format');
    expect(format?.display).toBe(
      'npm exec -- prettier --check --cache --cache-strategy content --ignore-unknown apps/portal/src/a.tsx docs/x.md',
    );
    expect(format?.args).not.toContain('.');
    expect(format?.args).not.toContain('format:check');
    expect(format && rerunCommand(format)).toBe(
      'npx prettier --check --cache --cache-strategy content --ignore-unknown apps/portal/src/a.tsx docs/x.md',
    );
  });

  it('checks the format of every file when a prettier setting, package.json or the lockfile changes, with --all, with no file or with over 100, which also keeps cmd.exe under its line limit', () => {
    const whole = 'npm run format:check -- --cache --cache-strategy content';
    const format = (overrides: Partial<Plan>) =>
      verifySteps(plan(overrides)).find((s) => s.name === 'format')?.display;
    for (const path of [
      '.prettierrc.json',
      '.prettierignore',
      '.editorconfig',
      'package.json',
      'apps/api/package.json',
      'package-lock.json',
    ])
      expect(format({ changedFiles: ['apps/api/src/a.ts', path] }), path).toBe(whole);
    expect(format({ changedFiles: [], changedPaths: ['apps/api/src/gone.ts'] })).toBe(whole);
    expect(format({ changedFiles: ['apps/api/src/a.ts'], all: true })).toBe(whole);
    const many = Array.from({ length: 101 }, (_, i) => `apps/api/src/f${i}.ts`);
    expect(format({ changedFiles: many })).toBe(whole);
  });

  it('lints with a content-keyed cache under node_modules/.cache, but never caches the type-aware lint', () => {
    const steps = verifySteps(plan());
    const lint = steps.find((s) => s.name === 'lint');
    const typeAware = steps.find((s) => s.name === 'lint type-aware');
    expect(lint?.args).toEqual(
      expect.arrayContaining([
        '--cache',
        '--cache-strategy',
        'content',
        '--cache-location',
        'node_modules/.cache/eslint/',
      ]),
    );
    expect(typeAware?.args.some((arg) => arg.startsWith('--cache'))).toBe(false);
  });

  it('lints every file once, with the cache unless eslint.config.js gives it type-aware rules', async () => {
    const lintable = /\.[cm]?[jt]sx?$/;
    const paths = git(
      repoRoot,
      ['ls-files', '--', 'apps', 'packages/kernel', 'scripts'],
      withoutRepoGitVars(process.env),
    )
      .split('\n')
      .filter((path) => lintable.test(path));
    const config = new ESLint({ cwd: repoRoot });
    const cached = new ESLint({ cwd: repoRoot, ignorePatterns: cachedLintIgnores });
    const uncached = new ESLint({ cwd: repoRoot, ignorePatterns: typeAwareLint.ignores });
    const runs = await Promise.all(
      paths.map(async (path) => {
        const resolved = await config.calculateConfigForFile(path);
        return {
          path,
          typeAware: !!resolved?.languageOptions?.parserOptions?.projectService,
          cached: !(await cached.isPathIgnored(path)),
          uncached:
            typeAwareLint.files.some((glob) => matchesGlob(path, glob)) &&
            !(await uncached.isPathIgnored(path)),
        };
      }),
    );
    expect(runs.filter((run) => run.typeAware).length).toBeGreaterThan(100);
    for (const run of runs)
      expect(run).toEqual({ ...run, cached: !run.typeAware, uncached: run.typeAware });
  });

  it('runs the type check that covers test files, never tsc -b alone', () => {
    const step = verifySteps(plan()).find((s) => s.name === 'typecheck');
    expect(step?.display).toBe('npm run typecheck');
  });

  it('checks the comments the change adds against the merge base', () => {
    const step = verifySteps(plan()).find((s) => s.name === 'comments');
    expect(step?.display).toBe('npm run comments:check -- abc123');
  });

  it('compares the API with the merge base and checks the atlas without writing it', () => {
    const displays = verifySteps(plan()).map((s) => s.display);
    expect(displays).toContain('npm run api:compat -- abc123');
    expect(displays).toContain('npm run atlas:build -- --check');
  });

  it('runs the tests related to the change plus every test that reads files from disk, never the whole suite', () => {
    const step = verifySteps(plan()).find((s) => s.name === 'tests');
    expect(step?.display).toBe(
      'npx vitest related --run --passWithNoTests --bail=1 --maxWorkers=7 --reporter=default --reporter=./scripts/verify-reporter.ts apps/api/src/a.ts scripts/flags.test.ts',
    );
  });

  it('starts vitest through node without a shell, so every file-reading test fits on the Windows command line', () => {
    const all = diskTestsToRun(diskTests(repoRoot), [], true);
    const step = verifySteps(plan({ changedFiles: [], fileReadingTests: all })).find(
      (s) => s.name === 'tests',
    );
    expect(step?.command).toBe(process.execPath);
    expect(step?.args[0]).toBe(vitestCli);
    expect(existsSync(join(repoRoot, vitestCli))).toBe(true);
    expect(rerunStep('scripts/a.test.ts').command).toBe(process.execPath);
    const commandLine = [step?.command ?? '', ...(step?.args ?? [])].join(' ');
    expect(commandLine.length).toBeLessThan(32_767);
  }, 60_000);

  it('leaves out the files that make vitest run the whole suite', () => {
    for (const path of [
      'package.json',
      'apps/api/package.json',
      'vitest.config.ts',
      'apps/portal/vite.config.ts',
    ])
      expect(rerunsEverything.test(path), path).toBe(true);
    expect(rerunsEverything.test('apps/api/src/package-json.ts')).toBe(false);
    expect(rerunsEverything.test('package-lock.json')).toBe(true);
    expect(rerunsEverything.test('scripts/verify-sequencer.ts')).toBe(true);
  });

  it('runs only format, the API and component change checks and the comment check for a docs-only change, as CI does', () => {
    expect(names(plan({ scope: scopeOf([{ status: 'M', path: 'README.md' }]) }))).toEqual([
      'format',
      'api changes',
      'component changes',
      'comments',
    ]);
  });

  it('checks the ADRs against the merge base when the change touches Markdown, a test file or the check, deleted ones included', () => {
    const adr = (changedPaths: string[]) =>
      verifySteps(plan({ changedFiles: [], changedPaths })).find((s) => s.name === 'adr')?.display;
    expect(adr(['docs/adr/0091-deep-research-per-question.md'])).toBe(
      'npm run adr:check -- abc123',
    );
    expect(adr(['apps/api/src/gone.test.ts'])).toBe('npm run adr:check -- abc123');
    expect(adr(['README.md'])).toBe('npm run adr:check -- abc123');
    expect(adr(['scripts/adr-check.ts'])).toBe('npm run adr:check -- abc123');
    expect(adr(['docs/adr/verified-by-baseline.txt'])).toBe('npm run adr:check -- abc123');
    expect(adr(['apps/api/src/a.ts', 'scripts/comment-check.ts'])).toBeUndefined();
  });

  it('runs the ADR check when the index script changes', () => {
    const adr = verifySteps(
      plan({ changedFiles: [], changedPaths: ['scripts/adr-index.ts'] }),
    ).find((s) => s.name === 'adr')?.display;
    expect(adr).toBe('npm run adr:check -- abc123');
  });

  it('runs only the static steps with --static', () => {
    expect(names(plan({ staticOnly: true }))).not.toContain('tests');
    expect(names(plan({ staticOnly: true }))).not.toContain('size');
    expect(names(plan({ staticOnly: true }))).toContain('atlas');
  });

  it('skips the size budget when the change does not ship to a frontend', () => {
    expect(
      names(plan({ scope: scopeOf([{ status: 'M', path: 'apps/api/src/x.ts' }]) })),
    ).not.toContain('size');
  });
});

// A fake step runner: each step ends when the test settles it, and records when it was stopped.
const fakeRunner = () => {
  const running = new Map<string, (ok: boolean, output?: string) => void>();
  const started: string[] = [];
  const stopped: string[] = [];
  let most = 0;
  const start: StartStep = (step) => {
    started.push(step.name);
    most = Math.max(most, running.size + 1);
    const done = new Promise<{ ok: boolean; output: string }>((resolve) => {
      running.set(step.name, (ok, output = '') => {
        running.delete(step.name);
        resolve({ ok, output });
      });
    });
    return {
      done,
      stop: () => {
        stopped.push(step.name);
        running.get(step.name)?.(false, 'stopped');
      },
    };
  };
  const settle = async (name: string, ok = true, output = '') => {
    running.get(name)?.(ok, output);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { start, settle, started, stopped, running, most: () => most };
};

const step = (name: string): Step => ({
  name,
  command: 'node',
  args: [],
  display: `run ${name}`,
});

describe('the static steps side by side', () => {
  it('runs every static step before the tests and starts the type check first, as the slowest', () => {
    const { sideBySide, tests } = phases(verifySteps(plan()));
    expect(sideBySide[0]?.name).toBe('typecheck');
    expect(sideBySide.map((s) => s.name)).not.toContain('tests');
    expect(sideBySide.map((s) => s.name).sort()).toEqual(
      names(plan())
        .filter((name) => name !== 'tests')
        .sort(),
    );
    expect(tests?.name).toBe('tests');
    expect(phases(verifySteps(plan({ staticOnly: true }))).tests).toBeUndefined();
  });

  it('runs the secret scan with the static steps, so a leaked secret fails before the tests', () => {
    const { sideBySide } = phases(verifySteps(plan()), gitleaksStep('abc123..HEAD'));
    expect(sideBySide.map((s) => s.name)).toContain('secrets');
  });

  it('never runs more static steps at once than the budget', async () => {
    const runner = fakeRunner();
    const steps = ['typecheck', 'format', 'comments', 'lint', 'atlas'].map(step);
    const outcome = runSideBySide(steps, 2, runner.start);
    for (const name of ['format', 'typecheck', 'comments', 'lint', 'atlas'])
      await runner.settle(name);
    expect((await outcome).failed).toBeUndefined();
    expect(runner.started).toEqual(['typecheck', 'format', 'comments', 'lint', 'atlas']);
    expect(runner.most()).toBe(2);
  });

  it('stops the steps still running and starts no more on the first failure', async () => {
    const runner = fakeRunner();
    const steps = ['typecheck', 'format', 'comments', 'lint'].map(step);
    const outcome = runSideBySide(steps, 3, runner.start);
    await runner.settle('format', false, '[warn] apps/portal/src/x.tsx');
    const { failed, stopped } = await outcome;
    expect(failed?.step.name).toBe('format');
    expect(failed?.output).toBe('[warn] apps/portal/src/x.tsx');
    expect(runner.started).toEqual(['typecheck', 'format', 'comments']);
    expect(runner.stopped.sort()).toEqual(['comments', 'typecheck']);
    expect(stopped.map((s) => s.name).sort()).toEqual(['comments', 'lint', 'typecheck']);
  });

  it('gives the static steps one slot per core but one on an idle machine, and at least half the cores under load', () => {
    expect(staticBudget(0.5, 11)).toBe(10);
    expect(staticBudget(3, 11)).toBe(8);
    expect(staticBudget(6, 11)).toBe(6);
    expect(staticBudget(20, 11)).toBe(6);
    expect(staticBudget(20, 4)).toBe(2);
  });
});

describe('the summary of a failed run', () => {
  it('names a failed static step, its error lines and the one command that reruns it', () => {
    const summary = failureSummary({
      step: verifySteps(plan()).find((s) => s.name === 'typecheck') ?? step('typecheck'),
      seconds: 12.34,
      output:
        '> genki@ typecheck\n> tsc -b\n\npackages/kernel/src/x.ts(3,7): error TS2322: Type "string" is not assignable to type "number".\n',
    });
    expect(summary).toBe(
      [
        'verify failed at typecheck after 12.3 s',
        '  packages/kernel/src/x.ts(3,7): error TS2322: Type "string" is not assignable to type "number".',
        'Rerun only this step: npm run typecheck',
      ].join('\n'),
    );
  });

  it('names the failed tests with their first assertion line and reruns only their files', () => {
    const summary = failureSummary({
      step: testsStep(),
      seconds: 41,
      report: {
        files: [
          {
            file: 'apps/portal/src/a.test.tsx',
            errors: ['expected 1 to be 2\n- Expected\n+ Received'],
            tests: [{ name: 'the list shows names', error: 'expected 1 to be 2\n- Expected' }],
          },
          { file: 'scripts/b.test.ts', errors: ['Cannot find module "./gone.ts"'] },
        ],
        unhandled: [],
      },
    });
    expect(summary).toBe(
      [
        'verify failed at tests after 41.0 s',
        '  apps/portal/src/a.test.tsx > the list shows names: expected 1 to be 2',
        '  scripts/b.test.ts: Cannot find module "./gone.ts"',
        'Rerun only this step: npx vitest run apps/portal/src/a.test.tsx scripts/b.test.ts',
      ].join('\n'),
    );
  });

  it('reruns the lint without the long list of ignore patterns, and quotes the type-aware globs', () => {
    const rerun = (name: string) =>
      rerunCommand(verifySteps(plan()).find((s) => s.name === name) ?? step(name));
    expect(rerun('lint')).toBe('npm run lint');
    expect(rerun('lint type-aware')).toContain("'apps/api/src/**/*.ts'");
    expect(rerun('format')).toBe('npm run format:check -- --cache --cache-strategy content');
  });

  it('names the file above each eslint error and the leak gitleaks found', () => {
    const lint = failureSummary({
      step: step('lint'),
      seconds: 3,
      output:
        "/repo/scripts/x.ts\n  3:7  error  'y' is assigned a value but never used  no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)\n",
    });
    expect(lint.split('\n').slice(1, 3)).toEqual([
      '  /repo/scripts/x.ts',
      "  3:7  error  'y' is assigned a value but never used  no-unused-vars",
    ]);
    const leak = failureSummary({
      step: step('secrets'),
      seconds: 3,
      output:
        'Finding:     token=REDACTED\nSecret:      REDACTED\nFile:        scripts/x.ts\n9:41AM WRN leaks found: 1\n',
    });
    expect(leak).toContain('  File:        scripts/x.ts');
    expect(leak).toContain('leaks found: 1');
  });

  it('names unhandled errors in the test summary', () => {
    const summary = failureSummary({
      step: testsStep(),
      seconds: 9,
      report: { files: [], unhandled: ['leaked\n at x'] },
    });
    expect(summary).toContain('  unhandled: leaked');
  });

  it('points at the printed command instead of repeating one longer than 200 characters', () => {
    const long = { ...step('tests'), display: `npx vitest related ${'x.ts '.repeat(60)}` };
    expect(rerunCommand(long)).toBe('the command printed after "> tests:" above');
  });

  it('keeps at most five error lines and drops the colour codes', () => {
    const output = Array.from(
      { length: 8 },
      (_, i) => `\u001b[33m[warn]\u001b[39m apps/x${i}.ts`,
    ).join('\n');
    const lines = failureSummary({ step: step('format'), seconds: 1, output }).split('\n');
    expect(lines.slice(1, -1)).toEqual([
      '  [warn] apps/x0.ts',
      '  [warn] apps/x1.ts',
      '  [warn] apps/x2.ts',
      '  [warn] apps/x3.ts',
      '  [warn] apps/x4.ts',
      '  (3 more above)',
    ]);
  });
});

describe('the options', () => {
  it('takes a base to compare with and can force the whole scope', () => {
    expect(parseOptions(['--static', '--base', 'abc'])).toEqual({
      staticOnly: true,
      all: false,
      base: 'abc',
    });
    expect(parseOptions(['--all'])).toEqual({ staticOnly: false, all: true });
  });
});

describe('the other checks', () => {
  it('scans only the commits of the change for secrets, verbosely and redacted', () => {
    expect(gitleaksStep('abc..HEAD').args).toEqual(
      expect.arrayContaining(['git', '--log-opts=abc..HEAD', '--redact', '--verbose']),
    );
  });

  it('refuses a Node major other than the one mise.toml pins', () => {
    expect(nodeMismatch('26.5.0', '24.22.2')).toMatch(/mise exec/);
    expect(nodeMismatch('24.1.0', '24.22.2')).toBeUndefined();
  });

  it('finds the tests that read source from disk, which vitest --changed misses', () => {
    const found = fileReadingTests(repoRoot);
    expect(found).toContain('scripts/size-budget.test.ts');
    expect(found).not.toContain('scripts/demo-pointer.test.ts');
    expect(found.length).toBeGreaterThan(150);
  });
});

describe('the tests that read files from disk', () => {
  const topLevel = [
    '.github',
    'apps',
    'docker',
    'docs',
    'examples',
    'infra',
    'packages',
    'scripts',
    'test',
  ];
  const bicepTest = placeTest(
    'scripts/worker-infra.test.ts',
    "const root = join(import.meta.dirname, '..');\nexecFileSync('az', ['bicep', 'build', '--file', join(root, 'infra/main.bicep')]);\nreadFileSync(join(root, 'docker/worker/Dockerfile'));\n",
    topLevel,
  );
  const otherTest = placeTest(
    'apps/portal/src/app-css.test.ts',
    "readFileSync(join(import.meta.dirname, 'app.css'), 'utf8');",
    topLevel,
  );
  const run = (changed: string[], all = false) =>
    diskTestsToRun([bicepTest, otherTest], changed, all);

  it('a change outside infra does not run the Bicep tests', () => {
    expect(run(['apps/portal/src/screens/services/ServicesScreen.tsx'])).toEqual([
      'apps/portal/src/app-css.test.ts',
    ]);
  });

  it('a change under infra runs them', () => {
    expect(run(['infra/main.bicep'])).toContain('scripts/worker-infra.test.ts');
  });

  it('a change to .github, to its own directory or to any directory it names runs them', () => {
    for (const path of ['.github/CODEOWNERS', 'scripts/infra-state.sh', 'docker/worker/Dockerfile'])
      expect(run([path]), path).toContain('scripts/worker-infra.test.ts');
  });

  it('runs a file-reading test only when the change touches its own app or package or a folder it names', () => {
    const readsAdrs = placeTest(
      'apps/api/src/adr-links.test.ts',
      "const root = join(import.meta.dirname, '../../..');\nreadFileSync(join(root, 'docs/adr/README.md'), 'utf8');\nreadFileSync(new URL('../../../packages/i18n/src/nb.json', import.meta.url));",
      topLevel,
    );
    const runs = (path: string) => diskTestsToRun([readsAdrs], [path], false).length === 1;
    for (const path of ['apps/api/src/x.ts', 'docs/adr/0001-x.md', 'packages/i18n/src/nb.json'])
      expect(runs(path), path).toBe(true);
    for (const path of ['apps/portal/src/x.tsx', 'packages/kernel/src/x.ts', 'infra/main.bicep'])
      expect(runs(path), path).toBe(false);
    expect(diskTestsToRun([otherTest], ['apps/portal/src/app.css'], false)).toHaveLength(1);
    expect(diskTestsToRun([otherTest], ['apps/api/src/x.ts'], false)).toHaveLength(0);
  });

  it('groups file-reading tests by their own app or package, not by all of apps/ or packages/', () => {
    expect(otherTest.reads).toEqual(['apps/portal']);
    expect(placeTest('packages/kernel/src/x.test.ts', "readFileSync('x')", topLevel).reads).toEqual(
      ['packages/kernel'],
    );
    expect(placeTest('scripts/x.test.ts', "readFileSync('x')", topLevel).reads).toEqual([
      'scripts',
    ]);
    expect(
      placeTest('examples/kudos/definition.test.ts', "readFileSync('x')", topLevel).reads,
    ).toEqual(['examples/kudos']);
  });

  it('a file-reading test it cannot place still runs', () => {
    const listsInfra = placeTest(
      'scripts/all-infra.test.ts',
      "execFileSync('az', ['bicep', 'build']);\nreaddirSync(join(root, 'infra'));",
      topLevel,
    );
    const readsElsewhere = placeTest(
      'apps/api/src/portal-copy.test.ts',
      "readFileSync(join(import.meta.dirname, '../../../../outside/x.json'));",
      topLevel,
    );
    for (const test of [listsInfra, readsElsewhere]) expect(test.reads, test.path).toBeUndefined();
    expect(diskTestsToRun([listsInfra, readsElsewhere], ['apps/portal/src/x.ts'], false)).toEqual([
      'scripts/all-infra.test.ts',
      'apps/api/src/portal-copy.test.ts',
    ]);
  });

  it('reads a path built from import.meta.dirname as one relative to the test', () => {
    const keepSpec = placeTest(
      'apps/api/src/openapi/keep-spec.test.ts',
      'readFileSync(`${import.meta.dirname}/../../../../docs/api/openapi-v1.json`);',
      topLevel,
    );
    expect(keepSpec.reads).toEqual(['apps/api', 'docs']);
    expect(diskTestsToRun([keepSpec], ['docs/api/openapi-v1.json'], false)).toHaveLength(1);
    const blockSpec = placeTest(
      'packages/definitions/src/block-spec.test.ts',
      'readdirSync(`${import.meta.dirname}/../../../apps/api/config/local/blocks`);',
      topLevel,
    );
    expect(
      diskTestsToRun([blockSpec], ['apps/api/config/local/blocks/x.yaml'], false),
    ).toHaveLength(1);
  });

  it('runs a test that climbs out of a directory built from a variable on every change', () => {
    const looks = placeTest(
      'packages/ui-blocks/src/looks/looks.test.ts',
      'readFileSync(`${src}/../../../node_modules/@digdir/designsystemet-css/dist/src/base.css`);',
      topLevel,
    );
    expect(looks.reads).toBeUndefined();
    const url = placeTest(
      'apps/api/src/x.test.ts',
      'readFileSync(join(import.meta.dirname, "x.json"));\nfetch(`${base}/api/services`);',
      topLevel,
    );
    expect(url.reads).toEqual(['apps/api']);
  });

  it('runs a test that reads through a path it imports on every change', () => {
    const readsImported = placeTest(
      'packages/providers-openai/src/discovered-kinds.test.ts',
      "import { join } from 'node:path';\nimport {\n  bundledDescriptorDir,\n  type Kind,\n} from '@genai/operations';\nreadFileSync(join(bundledDescriptorDir, 'compatible/rerank@1.yaml'), 'utf8');",
      topLevel,
    );
    expect(readsImported.reads).toBeUndefined();
    const readsOwn = placeTest(
      'apps/api/src/x.test.ts',
      "import { join } from 'node:path';\nimport { parse } from './parse.ts';\nparse(readFileSync(join(import.meta.dirname, 'x.json'), 'utf8'));",
      topLevel,
    );
    expect(readsOwn.reads).toEqual(['apps/api']);
  });

  const modules: Record<string, string> = {
    'packages/operations/src/index.ts':
      "export * from './contract.js';\nexport { bundledDescriptorDir } from './registry.js';\n",
    'packages/operations/src/registry.ts':
      "export const bundledDescriptorDir = join(import.meta.dirname, '..', 'descriptors');\n",
    'scripts/setup.ts': "export const hooksPathArgs = ['config', 'core.hooksPath', '.githooks'];\n",
    'scripts/climb.ts': "export const outside = join(import.meta.dirname, '../../elsewhere/x');\n",
    'scripts/star.ts': "export * from './paths.ts';\n",
    'scripts/paths.ts': "export const docsDir = join(repoRoot, 'docs/api');\n",
    'scripts/loop-a.ts': "export * from './loop-b.ts';\n",
    'scripts/loop-b.ts': "export * from './loop-a.ts';\n",
    'scripts/self.ts':
      "import { selfDir } from './self.ts';\nexport const selfDir = join(selfDir, 'x');\nreadFileSync(join(selfDir, 'y'));\n",
  };
  const resolver: Resolve = (from, specifier) => {
    if (specifier === '@genai/operations') return 'packages/operations/src/index.ts';
    if (!specifier.startsWith('.')) return 'library';
    const path = posix
      .normalize(posix.join(posix.dirname(from), specifier))
      .replace(/\.js$/, '.ts');
    return path in modules ? path : 'missing';
  };
  const read = (path: string) => modules[path];
  const placed = (path: string, source: string) =>
    placeTest(path, source, [...topLevel, '.githooks'], [], { resolve: resolver, read }).reads;

  it('follows a path it imports to the module that defines it, through re-exports', () => {
    expect(
      placed(
        'packages/providers-openai/src/discovered-kinds.test.ts',
        "import { bundledDescriptorDir } from '@genai/operations';\nreadFileSync(join(bundledDescriptorDir, 'compatible/rerank@1.yaml'), 'utf8');",
      ),
    ).toEqual(['packages/operations', 'packages/providers-openai']);
    expect(
      placed(
        'scripts/agent-hook.test.ts',
        "import { hooksPathArgs } from './setup.ts';\nopenSync(join(repoRoot, hooksPathArgs[2] ?? '', 'pre-push'));\nreadFileSync(join(repoRoot, hooksPathArgs[2], 'x'));",
      ),
    ).toEqual(['.githooks', 'scripts']);
  });

  it('follows an imported path through export * to the module that defines it', () => {
    expect(
      placed(
        'scripts/x.test.ts',
        "import { docsDir } from './star.ts';\nreadFileSync(join(docsDir, 'x'));",
      ),
    ).toEqual(['docs', 'scripts']);
  });

  it('still runs a test on every change when following an imported path goes round in a loop', () => {
    expect(
      placed(
        'scripts/x.test.ts',
        "import { loopDir } from './loop-a.ts';\nreadFileSync(join(loopDir, 'x'));",
      ),
    ).toBeUndefined();
    expect(
      placed(
        'scripts/x.test.ts',
        "import { selfDir } from './self.ts';\nreadFileSync(join(selfDir, 'x'));",
      ),
    ).toBeUndefined();
  });

  it('takes a name imported from an outside library as no path, since a library cannot name a place in this repository', () => {
    expect(
      placed(
        'apps/api/src/schemas.test.ts',
        "import { dir } from 'some-lib';\nreadFileSync(join(dir, 'x.yaml'), 'utf8');\nreadFileSync(join(import.meta.dirname, 'x.yaml'));",
      ),
    ).toEqual(['apps/api']);
  });

  it('still runs a test on every change when the module behind an imported path cannot be found or reaches outside', () => {
    expect(
      placed(
        'scripts/x.test.ts',
        "import { gone } from './gone.ts';\nreadFileSync(join(gone, 'x'));",
      ),
    ).toBeUndefined();
    expect(
      placed(
        'scripts/x.test.ts',
        "import { outside } from './climb.ts';\nreadFileSync(join(outside, 'x'));",
      ),
    ).toBeUndefined();
    expect(
      placed(
        'packages/x/src/x.test.ts',
        "import { missing } from '@genai/operations';\nreadFileSync(join(missing, 'x'));",
      ),
    ).toBeUndefined();
  });

  it('runs a Bicep test when a root file it names changes', () => {
    const readsDockerfile = placeTest(
      'scripts/hostname-binder-infra.test.ts',
      "execFileSync('az', ['bicep', 'build', '--file', join(root, 'infra/main.bicep')]);\nread('Dockerfile');",
      topLevel,
      ['Dockerfile', 'package.json'],
    );
    expect(diskTestsToRun([readsDockerfile], ['Dockerfile'], false)).toHaveLength(1);
    expect(diskTestsToRun([readsDockerfile], ['README.md'], false)).toHaveLength(0);
  });

  it('places a Bicep test that lists only a directory it names', () => {
    const listsEnv = placeTest(
      'scripts/demo-recorder-infra.test.ts',
      "execFileSync('az', ['bicep', 'build', '--file', join(root, 'infra/main.bicep')]);\nreaddirSync(join(root, 'infra/env')).filter((f) => f.endsWith('.bicepparam'));",
      topLevel,
    );
    expect(listsEnv.reads).toEqual(['.github', 'infra', 'scripts']);
  });

  it('runs a test that names a root file when that file changes', () => {
    const readsDockerfile = placeTest(
      'scripts/docs-bundle.test.ts',
      "readFileSync(join(root, 'Dockerfile'), 'utf8');\nreadFileSync(join(root, 'compose.yaml'));",
      topLevel,
      ['Dockerfile', 'compose.yaml', 'package.json'],
    );
    for (const path of ['Dockerfile', 'compose.yaml'])
      expect(diskTestsToRun([readsDockerfile], [path], false), path).toHaveLength(1);
    expect(diskTestsToRun([readsDockerfile], ['README.md'], false)).toHaveLength(0);
    const fromRoot = placeTest(
      'scripts/x.test.ts',
      'readFileSync(`${root}/Dockerfile`);',
      topLevel,
      ['Dockerfile'],
    );
    expect(diskTestsToRun([fromRoot], ['Dockerfile'], false)).toHaveLength(1);
  });

  it('runs every file-reading test after a package.json, vitest config or workflow change, and with --all', () => {
    expect(run(['docs/x.md'], true)).toHaveLength(2);
    for (const path of [
      '.github/workflows/ci.yml',
      'apps/api/package.json',
      'package.json',
      'vitest.config.ts',
      'apps/api/vite.config.ts',
    ])
      expect(run([path]), path).toHaveLength(2);
  });

  it('keeps the --all tests to the related ones and the file-reading ones (never the whole suite)', () => {
    const everything = { static: true, tests: 'all' as const, size: true, image: true };
    const step = verifySteps(
      plan({
        scope: everything,
        changedFiles: ['apps/api/src/x.ts'],
        fileReadingTests: ['scripts/a.test.ts'],
      }),
    ).find((s) => s.name === 'tests');
    expect(step?.args).toContain('related');
    expect(step?.args.slice(-2)).toEqual(['apps/api/src/x.ts', 'scripts/a.test.ts']);
    expect(parseOptions(['--all']).all).toBe(true);
  });

  it('resolves workspace packages through their source export and relative .js imports to .ts files', () => {
    const imports = repoImports(repoRoot);
    expect(imports.resolve('packages/x/src/a.test.ts', '@genai/operations')).toBe(
      'packages/operations/src/index.ts',
    );
    expect(imports.resolve('packages/operations/src/index.ts', './registry.js')).toBe(
      'packages/operations/src/registry.ts',
    );
    expect(imports.resolve('scripts/a.ts', 'yaml')).toBe('library');
    expect(imports.resolve('scripts/a.ts', './gone.js')).toBe('missing');
  });

  it('places a test that reads a descriptor directory it imports from another package in that package', () => {
    const found = diskTests(repoRoot);
    const kinds = found.find(
      ({ path }) => path === 'packages/providers-openai/src/discovered-kinds.test.ts',
    );
    expect(kinds?.reads).toContain('packages/operations');
    expect(diskTestsToRun(found, ['packages/operations/descriptors/x.yaml'], false)).toContain(
      'packages/providers-openai/src/discovered-kinds.test.ts',
    );
  });

  it('places every test in the repository that starts Bicep, and those that read nothing else skip a portal change', () => {
    const found = diskTests(repoRoot);
    const bicep = found.filter(({ reads }) => reads?.includes('infra'));
    expect(bicep.map(({ path }) => path)).toContain('scripts/worker-resources.test.ts');
    expect(bicep.map(({ path }) => path)).toContain('scripts/hostname-move-infra.test.ts');
    expect(bicep.length).toBeGreaterThan(15);
    const portal = diskTestsToRun(found, ['apps/portal/src/screens/x.tsx'], false);
    expect(portal).not.toContain('scripts/worker-resources.test.ts');
    expect(portal).toContain('apps/portal/src/app-css.test.ts');
  });

  it('places most file-reading tests in the repository, so a one-package change runs a few of them', () => {
    const found = diskTests(repoRoot);
    const kernel = diskTestsToRun(found, ['packages/kernel/src/index.ts'], false);
    expect(kernel.length).toBeLessThan(found.length / 2);
  });
});

describe('the tests left out by the files they loaded', () => {
  const hashOf = (path: string) => `${path}@1`;
  const record = recordRun(
    undefined,
    [
      { test: 'apps/portal/src/card.test.tsx', loads: ['apps/portal/src/Card.tsx'] },
      { test: 'apps/portal/src/other.test.tsx', loads: ['apps/portal/src/Other.tsx'] },
    ],
    new Set(),
    hashOf,
  );
  const leftOut = (
    changedPaths: string[],
    options: { all?: boolean; fileReadingTests?: string[] } = {},
  ) =>
    testsLeftOut(
      record,
      {
        changedPaths,
        addedPaths: [],
        fileReadingTests: options.fileReadingTests ?? [],
        all: options.all ?? false,
      },
      hashOf,
      () => false,
    );

  it('leaves out the tests that loaded none of the changed files when they last passed', () => {
    expect(leftOut(['apps/portal/src/Card.tsx'])).toEqual(['apps/portal/src/other.test.tsx']);
  });

  it('leaves out nothing with --all, or after a package.json, lockfile, vitest config or workflow change', () => {
    expect(leftOut(['apps/portal/src/Card.tsx'], { all: true })).toEqual([]);
    for (const path of [
      'apps/portal/package.json',
      'package-lock.json',
      'vitest.config.ts',
      '.github/workflows/ci.yml',
    ])
      expect(leftOut(['apps/portal/src/Card.tsx', path])).toEqual([]);
  });

  it('runs a test that loaded a file globbing for files when the change adds one', () => {
    const globbing = (path: string) => path === 'apps/portal/src/Other.tsx';
    expect(
      testsLeftOut(
        record,
        {
          changedPaths: ['apps/portal/src/Card.tsx', 'apps/portal/src/New.tsx'],
          addedPaths: ['apps/portal/src/New.tsx'],
          fileReadingTests: [],
          all: false,
        },
        hashOf,
        globbing,
      ),
    ).toEqual([]);
    expect(
      testsLeftOut(
        record,
        {
          changedPaths: ['apps/portal/src/Card.tsx'],
          addedPaths: [],
          fileReadingTests: [],
          all: false,
        },
        hashOf,
        globbing,
      ),
    ).toEqual(['apps/portal/src/other.test.tsx']);
  });

  it('never leaves out a test that reads files from disk and was picked for the change', () => {
    expect(
      leftOut(['apps/portal/src/Card.tsx'], {
        fileReadingTests: ['apps/portal/src/other.test.tsx'],
      }),
    ).toEqual([]);
  });
});

describe('the vitest workers', () => {
  it('gives the tests one worker per core but one on an idle machine, as vitest does by default', () => {
    expect(vitestWorkers(0.4, 10)).toBe(9);
    expect(vitestWorkers(0, 1)).toBe(1);
  });

  it('gives the tests fewer workers as the load rises, and never fewer than a quarter of the cores', () => {
    expect(vitestWorkers(3.5, 10)).toBe(6);
    expect(vitestWorkers(9.2, 10)).toBe(3);
    expect(vitestWorkers(40, 10)).toBe(3);
    expect(vitestWorkers(40, 11)).toBe(3);
    expect(vitestWorkers(40, 2)).toBe(1);
  });

  it('takes three quarters of the cores as busy on Windows, where the load average is always 0, and the measured load elsewhere', () => {
    expect(vitestWorkers(testLoad('win32', 20, 0), 20)).toBe(5);
    expect(vitestWorkers(testLoad('win32', 2, 0), 2)).toBe(1);
    expect(testLoad('darwin', 20, 3.5)).toBe(3.5);
    expect(testLoad('linux', 20, 0)).toBe(0);
  });
});

describe('the vitest workers set with GENKI_VERIFY_WORKERS', () => {
  it('overrides the load assumed on Windows, and says the load there is assumed', () => {
    const load = testLoad('win32', 20, 0);
    expect(testWorkers(undefined, load, 20, 'assumed load')).toEqual({
      count: 5,
      line: 'assumed load 15.0 on 20 cores: 5 vitest worker(s)',
    });
    expect(testWorkers('10', load, 20, 'assumed load').count).toBe(10);
  });

  it('leaves the count to the load when the variable is unset or empty', () => {
    for (const value of [undefined, '', '  ']) {
      const workers = testWorkers(value, 13.1, 16);
      expect(workers).toEqual({ count: 4, line: 'load 13.1 on 16 cores: 4 vitest worker(s)' });
    }
  });

  it('uses a positive integer instead of the load, and says so in the line', () => {
    expect(testWorkers('8', 19.1, 16)).toEqual({
      count: 8,
      line: 'load 19.1 on 16 cores: 8 vitest worker(s) from GENKI_VERIFY_WORKERS=8',
    });
    expect(testWorkers(' 4 ', 0, 16).count).toBe(4);
  });

  it('holds the count to one per core but one', () => {
    expect(testWorkers('40', 19.1, 16)).toEqual({
      count: 15,
      line: 'load 19.1 on 16 cores: 15 vitest worker(s) from GENKI_VERIFY_WORKERS=40 (at most one per core but one)',
    });
    expect(testWorkers('15', 0, 16).count).toBe(15);
  });

  it('holds the count to at least one, even on one core', () => {
    expect(testWorkers('1', 19.1, 16).count).toBe(1);
    expect(testWorkers('3', 0, 1)).toEqual({
      count: 1,
      line: 'load 0.0 on 1 cores: 1 vitest worker(s) from GENKI_VERIFY_WORKERS=3 (at most one per core but one)',
    });
  });

  it('falls back to the load with a note when the value is not a positive integer', () => {
    for (const value of ['0', '-2', '2.5', 'four', '8x', '1e3']) {
      const workers = testWorkers(value, 3.5, 10);
      expect(workers.count).toBe(6);
      expect(workers.line).toBe('load 3.5 on 10 cores: 6 vitest worker(s)');
      expect(workers.note).toBe(
        `GENKI_VERIFY_WORKERS=${JSON.stringify(value)} is not a positive integer, so the load sets the count.`,
      );
    }
  });
});

const testTimeout =
  'Test timed out in 15000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".';
const hookTimeout =
  'Hook timed out in 10000ms.\nIf this is a long-running hook, pass a timeout value as the last argument or configure it globally with "hookTimeout".';
const testsStep = () => {
  const step = verifySteps(plan()).find((s) => s.name === 'tests');
  if (!step) throw new Error('no tests step');
  return step;
};
const settle = (report: TestReport | undefined, passesAlone: string[] = []) => {
  const reruns: string[] = [];
  const settled = settleTests(report, (file) => {
    reruns.push(file);
    return passesAlone.includes(file);
  });
  return { settled, reruns };
};

describe('a failed test run', () => {
  it('fails at once on a failed assertion, without rerunning any file', () => {
    const { settled, reruns } = settle({
      files: [
        { file: 'scripts/a.test.ts', errors: [testTimeout] },
        { file: 'scripts/b.test.ts', errors: [testTimeout, 'expected 1 to be 2'] },
      ],
      unhandled: [],
    });
    expect(settled).toEqual({ fail: 'scripts/b.test.ts: expected 1 to be 2' });
    expect(reruns).toEqual([]);
  });

  it('reruns each file whose only errors are test or hook timeouts once on its own, and passes when they pass alone', () => {
    const { settled, reruns } = settle(
      {
        files: [
          { file: 'scripts/a.test.ts', errors: [testTimeout, testTimeout] },
          { file: 'scripts/b.test.ts', errors: [hookTimeout] },
        ],
        unhandled: [],
      },
      ['scripts/a.test.ts', 'scripts/b.test.ts'],
    );
    expect(settled).toEqual({ passedOnRerun: ['scripts/a.test.ts', 'scripts/b.test.ts'] });
    expect(reruns).toEqual(['scripts/a.test.ts', 'scripts/b.test.ts']);
  });

  it('fails when a file that timed out fails again on its own', () => {
    const { settled } = settle(
      {
        files: [
          { file: 'scripts/a.test.ts', errors: [testTimeout] },
          { file: 'scripts/b.test.ts', errors: [testTimeout] },
        ],
        unhandled: [],
      },
      ['scripts/a.test.ts'],
    );
    expect(settled).toEqual({ fail: 'failed again when run on its own: scripts/b.test.ts' });
  });

  it('fails without a rerun when it cannot read why the run failed', () => {
    for (const report of [
      undefined,
      { files: [], unhandled: [] },
      { files: [{ file: 'scripts/a.test.ts', errors: [] }], unhandled: [] },
      { files: [{ file: 'scripts/a.test.ts', errors: [testTimeout] }], unhandled: ['boom'] },
    ]) {
      const { settled, reruns } = settle(report, ['scripts/a.test.ts']);
      expect(settled).toHaveProperty('fail');
      expect(reruns).toEqual([]);
    }
  });

  it('reads only the report of this run, never one an earlier run left behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-report-'));
    dirs.push(dir);
    const report = join(dir, 'genki-verify-report.json');
    const stale: TestReport = {
      files: [{ file: 'scripts/a.test.ts', errors: [testTimeout] }],
      unhandled: [],
    };
    writeFileSync(report, JSON.stringify(stale));
    const reruns: string[] = [];
    const settled = runTests(report, testsStep(), (step) => {
      if (step.name === 'rerun') reruns.push(step.display);
      return step.name === 'rerun';
    });
    expect(settled).toHaveProperty('fail');
    expect(reruns).toEqual([]);
  });

  it('tells vitest where to write the report and reruns the files it names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-report-'));
    dirs.push(dir);
    const report = join(dir, 'genki-verify-report.json');
    const settled = runTests(report, testsStep(), (step, env) => {
      if (step.name === 'rerun') return true;
      const written: TestReport = {
        files: [{ file: 'scripts/a.test.ts', errors: [hookTimeout] }],
        unhandled: [],
      };
      writeFileSync(env?.GENKI_VERIFY_REPORT ?? join(dir, 'nowhere.json'), JSON.stringify(written));
      return false;
    });
    expect(settled).toEqual({ passedOnRerun: ['scripts/a.test.ts'] });
  });

  it('stops the tests at the first failed test, so a real failure ends verify early', () => {
    expect(testsStep().args).toContain('--bail=1');
  });

  it('runs the tests again without --bail when the first failures were only timeouts, since the bail may have skipped files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-report-'));
    dirs.push(dir);
    const report = join(dir, 'genki-verify-report.json');
    const runs: string[][] = [];
    const displays: string[] = [];
    const settled = runTests(report, testsStep(), (step, env) => {
      if (step.name === 'rerun') return true;
      runs.push(step.args);
      displays.push(step.display);
      const written: TestReport = {
        files: [{ file: 'scripts/a.test.ts', errors: [testTimeout] }],
        unhandled: [],
      };
      writeFileSync(env?.GENKI_VERIFY_REPORT ?? join(dir, 'nowhere.json'), JSON.stringify(written));
      return false;
    });
    expect(runs.map((args) => args.includes('--bail=1'))).toEqual([true, false]);
    expect(settled).toEqual({ passedOnRerun: ['scripts/a.test.ts'] });
    expect(displays[1]).not.toContain('--bail');
  });

  it('names the files that timed out when the run without --bail then passes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-report-'));
    dirs.push(dir);
    const report = join(dir, 'genki-verify-report.json');
    let runs = 0;
    const settled = runTests(report, testsStep(), (_step, env) => {
      runs += 1;
      if (runs > 1) return true;
      const written: TestReport = {
        files: [{ file: 'scripts/a.test.ts', errors: [testTimeout] }],
        unhandled: [],
      };
      writeFileSync(env?.GENKI_VERIFY_REPORT ?? join(dir, 'nowhere.json'), JSON.stringify(written));
      return false;
    });
    expect(settled).toEqual({ passedOnRerun: ['scripts/a.test.ts'] });
  });

  it('fails at the first real failure without running the tests a second time', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-report-'));
    dirs.push(dir);
    const report = join(dir, 'genki-verify-report.json');
    let runs = 0;
    const settled = runTests(report, testsStep(), (step, env) => {
      runs += 1;
      const written: TestReport = {
        files: [{ file: 'scripts/a.test.ts', errors: ['expected 1 to be 2'] }],
        unhandled: [],
      };
      writeFileSync(env?.GENKI_VERIFY_REPORT ?? join(dir, 'nowhere.json'), JSON.stringify(written));
      return false;
    });
    expect(runs).toBe(1);
    expect(settled).toEqual({ fail: 'scripts/a.test.ts: expected 1 to be 2' });
  });

  it('names the files that passed only on a rerun, and says nothing when none did', () => {
    expect(rerunNote(['scripts/a.test.ts'])).toMatch(
      /passed only on a rerun[\s\S]*scripts\/a\.test\.ts/,
    );
    expect(rerunNote([])).toBeUndefined();
  });

  it('reruns a file with vitest run on that file alone', () => {
    expect(rerunStep('scripts/a.test.ts').display).toBe('npx vitest run scripts/a.test.ts');
  });

  it('never edits test/quarantine.json, because a quarantined test is skipped in CI too', () => {
    for (const file of ['scripts/verify.ts', 'scripts/verify-reporter.ts'])
      expect(readFileSync(join(repoRoot, file), 'utf8')).not.toMatch(/quarantine/);
  });
});

describe('the verify reporter', () => {
  it('reports test timeouts, hook timeouts inside a describe, failed assertions and unhandled errors from a real vitest run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-reporter-'));
    dirs.push(dir);
    writeFileSync(
      join(dir, 'vitest.config.mjs'),
      'export default { test: { include: ["*.test.mjs"] } };\n',
    );
    const wait = 'await new Promise((done) => setTimeout(done, 300))';
    writeFileSync(
      join(dir, 'slow.test.mjs'),
      `import { it } from 'vitest';\nit('is slow', async () => { ${wait}; }, 50);\n`,
    );
    writeFileSync(
      join(dir, 'hook.test.mjs'),
      `import { beforeAll, describe, it } from 'vitest';\ndescribe('a suite', () => {\n  beforeAll(async () => { ${wait}; }, 50);\n  it('waits for the hook', () => {});\n});\n`,
    );
    writeFileSync(
      join(dir, 'wrong.test.mjs'),
      `import { expect, it } from 'vitest';\nit('is wrong', () => { expect(1).toBe(2); });\n`,
    );
    writeFileSync(
      join(dir, 'leak.test.mjs'),
      `import { it } from 'vitest';\nit('leaks a rejection', () => { Promise.reject(new Error('leaked')); });\n`,
    );
    writeFileSync(
      join(dir, 'fine.test.mjs'),
      `import { it } from 'vitest';\nit('passes', () => {});\n`,
    );
    const report = join(dir, 'report.json');
    const run = spawnSync(
      process.execPath,
      [
        join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--root',
        dir,
        `--reporter=${join(repoRoot, testReporter)}`,
      ],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, GENKI_VERIFY_REPORT: report } },
    );
    expect(run.status).toBe(1);
    const written = JSON.parse(readFileSync(report, 'utf8')) as TestReport;
    const byFile = Object.fromEntries(written.files.map(({ file, errors }) => [file, errors]));
    expect(Object.keys(byFile).sort()).toEqual([
      'hook.test.mjs',
      'slow.test.mjs',
      'wrong.test.mjs',
    ]);
    expect(byFile['slow.test.mjs']).toEqual([expect.stringMatching(/^Test timed out in 50ms/)]);
    expect(byFile['hook.test.mjs']).toEqual([expect.stringMatching(/^Hook timed out in 50ms/)]);
    expect(byFile['wrong.test.mjs']).toEqual([expect.stringMatching(/expected 1 to be 2/)]);
    expect(written.unhandled).toEqual([expect.stringMatching(/leaked/)]);
  }, 60_000);

  it('lists the test files that skipped a test, so verify keeps no record of what they load', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-reporter-'));
    dirs.push(dir);
    writeFileSync(
      join(dir, 'vitest.config.mjs'),
      'export default { test: { include: ["*.test.mjs"] } };\n',
    );
    writeFileSync(
      join(dir, 'some.test.mjs'),
      `import { it } from 'vitest';\nit.skip('is skipped', () => {});\nit('passes', () => {});\n`,
    );
    writeFileSync(
      join(dir, 'fine.test.mjs'),
      `import { it } from 'vitest';\nit('passes', () => {});\n`,
    );
    const report = join(dir, 'report.json');
    const run = spawnSync(
      process.execPath,
      [
        join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--root',
        dir,
        `--reporter=${join(repoRoot, testReporter)}`,
      ],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, GENKI_VERIFY_REPORT: report } },
    );
    expect(run.status).toBe(0);
    const written = JSON.parse(readFileSync(report, 'utf8')) as TestReport;
    expect(written.skipped).toEqual(['some.test.mjs']);
  }, 60_000);

  it('names each failed test with its first error, and none for a hook that failed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-verify-reporter-'));
    dirs.push(dir);
    writeFileSync(
      join(dir, 'vitest.config.mjs'),
      'export default { test: { include: ["*.test.mjs"] } };\n',
    );
    writeFileSync(
      join(dir, 'hook.test.mjs'),
      `import { beforeAll, describe, it } from 'vitest';\ndescribe('a suite', () => {\n  beforeAll(() => { throw new Error('setup broke'); });\n  it('waits for the hook', () => {});\n});\n`,
    );
    writeFileSync(
      join(dir, 'wrong.test.mjs'),
      `import { expect, it } from 'vitest';\nit('is wrong', () => { expect(1).toBe(2); });\nit('is right', () => {});\n`,
    );
    const report = join(dir, 'report.json');
    spawnSync(
      process.execPath,
      [
        join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--root',
        dir,
        `--reporter=${join(repoRoot, testReporter)}`,
      ],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, GENKI_VERIFY_REPORT: report } },
    );
    const written = JSON.parse(readFileSync(report, 'utf8')) as TestReport;
    const of = (name: string) => written.files.find(({ file }) => file === name);
    expect(of('wrong.test.mjs')?.tests).toEqual([
      { name: 'is wrong', error: expect.stringMatching(/expected 1 to be 2/) },
    ]);
    expect(of('hook.test.mjs')?.tests).toBeUndefined();
    expect(of('hook.test.mjs')?.errors).toEqual([expect.stringMatching(/setup broke/)]);
  }, 60_000);
});

describe('a static step that is stopped', () => {
  it.skipIf(process.platform === 'win32')(
    'ends the whole process group of the step, and the step leaves the running list when it ends',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'genki-verify-stop-'));
      dirs.push(dir);
      const marker = join(dir, 'still-running.txt');
      // A shell that starts a grandchild, as npm does, which writes the marker unless it is stopped.
      const started = startStep(dir)({
        name: 'slow',
        command: '/bin/sh',
        args: ['-c', `(sleep 2; echo late > ${marker}) & wait`],
        display: 'slow',
      });
      expect(running.size).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 200));
      started.stop();
      expect((await started.done).ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(existsSync(marker)).toBe(false);
      expect([...running]).not.toContain(started.stop);
    },
    20_000,
  );
});
