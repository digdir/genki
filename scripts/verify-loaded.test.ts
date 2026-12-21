import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './setup.ts';
import {
  type LoadRecord,
  loadedDirVariable,
  readRuns,
  recordRun,
  repoFiles,
  skippedTests,
  skipVariable,
  testsToSkip,
} from './verify-loaded.ts';

const app = 'apps/portal/src/App.tsx';
const card = 'apps/portal/src/Card.tsx';
const other = 'apps/portal/src/Other.tsx';
const cardTest = 'apps/portal/src/card.test.tsx';
const otherTest = 'apps/portal/src/other.test.tsx';

const hashes: Record<string, string> = {
  [app]: 'app1',
  [card]: 'card1',
  [other]: 'other1',
  [cardTest]: 'cardtest1',
  [otherTest]: 'othertest1',
};
const hashOf = (path: string) => hashes[path] ?? 'missing';

const record = recordRun(
  undefined,
  [
    { test: cardTest, loads: [cardTest, app, card] },
    { test: otherTest, loads: [otherTest, app, other] },
  ],
  new Set(),
  hashOf,
);

const skip = (
  changed: string[],
  options: { from?: LoadRecord; keep?: string[]; hash?: (path: string) => string } = {},
) =>
  testsToSkip(
    options.from ?? record,
    { changed, keep: options.keep ?? [] },
    options.hash ?? hashOf,
  );

const withTemp = (run: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'genki-loaded-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('picking tests by the files they loaded', () => {
  it('leaves out a test whose record shows it loaded none of the changed files', () => {
    expect(skip([card])).toEqual([otherTest]);
  });

  it('runs every test that loaded a changed file', () => {
    expect(skip([app])).toEqual([]);
  });

  it('runs a test whose own file changed', () => {
    expect(skip([otherTest])).toEqual([cardTest]);
  });

  it('runs a test that loaded a deleted file', () => {
    const deleted = (path: string) => (path === other ? 'missing' : hashOf(path));
    expect(skip([other], { hash: deleted })).toEqual([cardTest]);
  });

  it('runs a test when a file it loaded changed since the record, even outside the change', () => {
    const later = (path: string) => (path === other ? 'other2' : hashOf(path));
    expect(skip([card], { hash: later })).toEqual([]);
  });

  it('never leaves out a test verify keeps, such as one that reads files from disk', () => {
    expect(skip([card], { keep: [otherTest] })).toEqual([]);
  });

  it('leaves out nothing without a record', () => {
    expect(testsToSkip(undefined, { changed: [card], keep: [] }, hashOf)).toEqual([]);
  });

  it('keeps the entries of test files this run did not run', () => {
    const next = recordRun(
      record,
      [{ test: cardTest, loads: [cardTest, card] }],
      new Set(),
      hashOf,
    );
    expect(Object.keys(next.tests).sort()).toEqual([cardTest, otherTest]);
    expect(skip([app], { from: next })).toEqual([cardTest]);
  });

  it('drops the entry of a test file that failed, so it runs until it passes', () => {
    const next = recordRun(
      record,
      [{ test: otherTest, loads: [otherTest] }],
      new Set([otherTest]),
      hashOf,
    );
    expect(Object.keys(next.tests)).toEqual([cardTest]);
  });

  it('records nothing for a run that loaded no file but the test itself', () => {
    withTemp((dir) => {
      writeFileSync(
        join(dir, 'a.json'),
        JSON.stringify({ test: '/repo/a.test.ts', loads: ['/repo/a.test.ts', '/elsewhere/x.ts'] }),
      );
      expect(readRuns(dir, '/repo')).toEqual([]);
    });
  });

  it('keeps only repository files, relative to the root, without node_modules or query strings', () => {
    expect(
      repoFiles('/repo', [
        '/repo/apps/portal/src/Card.tsx',
        '/repo/apps/portal/src/Card.css?inline',
        '/repo/node_modules/react/index.js',
        '/elsewhere/x.ts',
        'node:fs',
        '\0virtual:x',
      ]),
    ).toEqual(['apps/portal/src/Card.tsx', 'apps/portal/src/Card.css']);
  });

  it('reads what each test file wrote that it loaded, relative to the root', () => {
    withTemp((dir) => {
      writeFileSync(
        join(dir, 'a.json'),
        JSON.stringify({ test: '/repo/a.test.ts', loads: ['/repo/a.test.ts', '/repo/a.ts'] }),
      );
      writeFileSync(join(dir, 'broken.json'), '{');
      expect(readRuns(dir, '/repo')).toEqual([{ test: 'a.test.ts', loads: ['a.test.ts', 'a.ts'] }]);
    });
  });

  it('reads the test files to leave out as globs that match only their own path, and none when unset', () => {
    expect(skippedTests(undefined)).toEqual([]);
    withTemp((dir) => {
      const list = join(dir, 'skip.txt');
      const paths = ['a.test.ts', 'b[1].test.ts', 'c\\d.test.ts'];
      writeFileSync(list, `${paths.join('\n')}\n`);
      expect(skippedTests(list)).toEqual(['a.test.ts', 'b\\[1\\].test.ts', 'c\\\\d.test.ts']);
    });
  });
});

describe('the record in a real vitest run', () => {
  it('records every file a test file loads, lazy imports included, and leaves out the files it is told to', () => {
    withTemp((dir) => {
      const list = join(dir, 'skip.txt');
      writeFileSync(list, 'scripts/comment-check.test.ts\n');
      const run = spawnSync(
        process.execPath,
        [
          'node_modules/vitest/vitest.mjs',
          'run',
          'scripts/verify-sequencer.test.ts',
          'scripts/comment-check.test.ts',
          '--testNamePattern',
          'is the sequencer vitest.config.ts gives vitest',
        ],
        {
          cwd: repoRoot,
          env: { ...process.env, [loadedDirVariable]: dir, [skipVariable]: list },
          encoding: 'utf8',
        },
      );
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const runs = readRuns(dir, repoRoot);
      expect(runs.map(({ test }) => test)).toEqual(['scripts/verify-sequencer.test.ts']);
      expect(runs[0]?.loads).toContain('scripts/verify-sequencer.ts');
      expect(runs[0]?.loads).toContain('vitest.config.ts');
    });
  }, 120_000);
});
