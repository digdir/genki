import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

/** A folder where each test file writes the files it loaded; unset, nothing is written. */
export const loadedDirVariable = 'GENKI_VERIFY_LOADED';

/** A file listing the test files vitest leaves out, one path per line. */
export const skipVariable = 'GENKI_VERIFY_SKIP';

/** Where verify keeps the record: a cache, never committed, safe to delete. */
export const recordPath = (root: string) =>
  join(root, 'node_modules', '.cache', 'genki-verify', 'loaded.json');

/** For each test file that passed: the files it loaded, and a digest of their content then. */
export interface LoadRecord {
  files: string[];
  tests: Record<string, { loads: number[]; digest: string }>;
}

export interface Run {
  test: string;
  loads: string[];
}

export type HashOf = (path: string) => string;

export const contentHash =
  (root: string): HashOf =>
  (path) => {
    const file = join(root, path);
    return existsSync(file)
      ? createHash('sha1').update(readFileSync(file)).digest('hex')
      : 'missing';
  };

const digestOf = (paths: string[], hashOf: HashOf) =>
  createHash('sha1')
    .update(
      [...paths]
        .sort()
        .map((path) => `${path}\0${hashOf(path)}`)
        .join('\n'),
    )
    .digest('hex');

export const loadsOf = (record: LoadRecord, test: string) =>
  (record.tests[test]?.loads ?? []).flatMap((index) => record.files[index] ?? []);

/** The repository files among the module ids a test loaded, relative to the root. */
export const repoFiles = (root: string, ids: string[]): string[] => [
  ...new Set(
    ids.flatMap((id) => {
      const path = id.split('?')[0] ?? '';
      if (!isAbsolute(path)) return [];
      const inRepo = relative(root, path).replaceAll('\\', '/');
      return inRepo.startsWith('..') || inRepo.includes('node_modules/') ? [] : [inRepo];
    }),
  ),
];

/** What the test files of one run wrote, relative to the root; a file it cannot read is left out. */
export const readRuns = (dir: string, root: string): Run[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((name) => {
      try {
        const run = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Run;
        const [test] = repoFiles(root, [run.test]);
        const loads = repoFiles(root, run.loads);
        // A real run loads vitest.setup.ts at least; nothing else means the paths did not match the root.
        return test && loads.some((path) => path !== test) ? [{ test, loads }] : [];
      } catch {
        return [];
      }
    });

/** The record with this run's test files renewed; one that failed or skipped a test is dropped, so it runs. */
export const recordRun = (
  record: LoadRecord | undefined,
  runs: Run[],
  dropped: Set<string>,
  hashOf: HashOf,
): LoadRecord => {
  const entries = new Map<string, string[]>();
  for (const test of Object.keys(record?.tests ?? {}))
    if (record) entries.set(test, loadsOf(record, test));
  for (const run of runs) {
    if (dropped.has(run.test)) entries.delete(run.test);
    else entries.set(run.test, run.loads.includes(run.test) ? run.loads : [run.test, ...run.loads]);
  }
  for (const test of dropped) entries.delete(test);
  const files = [...new Set([...entries.values()].flat())].sort();
  const index = new Map(files.map((path, at) => [path, at]));
  const tests: LoadRecord['tests'] = {};
  for (const [test, loads] of [...entries].sort(([a], [b]) => a.localeCompare(b)))
    tests[test] = {
      loads: loads.map((path) => index.get(path) ?? -1),
      digest: digestOf(loads, hashOf),
    };
  return { files, tests };
};

/** Test files to leave out: those whose files are as recorded and include none of the change. */
export const testsToSkip = (
  record: LoadRecord | undefined,
  { changed, keep }: { changed: string[]; keep: string[] },
  hashOf: HashOf,
): string[] => {
  if (!record) return [];
  const touched = new Set(changed);
  const kept = new Set(keep);
  return Object.keys(record.tests).filter((test) => {
    if (kept.has(test)) return false;
    const loads = loadsOf(record, test);
    return (
      !loads.some((path) => touched.has(path)) &&
      digestOf(loads, hashOf) === record.tests[test]?.digest
    );
  });
};

const globSpecial = /[\\[\](){}*?!+@]/g;

/** The test files in the list at `path`, as globs that match only their own path. */
export const skippedTests = (path: string | undefined): string[] =>
  path
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((test) => test.replace(globSpecial, '\\$&'))
    : [];
