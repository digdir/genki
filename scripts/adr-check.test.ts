import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  adrLinks,
  baselinePath,
  checkAdrs,
  checkRepo,
  hasTitle,
  leftAlone,
  leftAloneInRepo,
  minLines,
  testTitles,
  verifiedBy,
  type Files,
} from './adr-check.ts';
import { indexEnd, indexPath, indexStart, renderIndex } from './adr-index.ts';

const adr = (number: string, status: string, ...sections: string[]) =>
  [`# ${number} A decision`, '', `Status: ${status}, 2026-12-06`, '', ...sections, ''].join('\n');

const verified = (...lines: string[]) => ['## Verified by', '', ...lines].join('\n');

const testFile = [
  "describe('rules', () => {",
  "  it('refuses a stranger', () => {});",
  '  test(`counts ${3} documents`, () => {});',
  "  it.each([1, 2])('reads page %s', () => {});",
  "  it.skip('is skipped', () => {});",
  '  it(name, () => {});',
  '});',
].join('\n');

const repoFiles = (files: Record<string, string>): Files => ({
  read: (path) => files[path],
  markdown: Object.keys(files).filter((path) => path.endsWith('.md')),
});

const check = (files: Record<string, string>, changed: string[] = [], baseBaseline?: string[]) =>
  checkAdrs(
    Object.keys(files)
      .filter((path) => /^docs\/adr\/\d/.test(path) && path.endsWith('.md'))
      .map((path) => path.slice('docs/adr/'.length))
      .sort(),
    repoFiles({ 'a/rules.test.ts': testFile, ...files }),
    { changed: new Set(changed), ...(baseBaseline ? { baseBaseline } : {}) },
  );

describe('the ADR check', () => {
  it('passes an ADR whose Verified by names tests that exist', () => {
    const source = adr(
      '0001',
      'accepted',
      verified(
        '- Strangers are refused: `a/rules.test.ts` "refuses a stranger"',
        '- Counting: `a/rules.test.ts` "counts 3 documents"',
        '- Pages: `a/rules.test.ts` "reads page 2"',
        '- The group: `a/rules.test.ts` "rules"',
      ),
    );
    expect(check({ 'docs/adr/0001-a.md': source })).toEqual([]);
  });

  it('an ADR naming a test that does not exist fails the check', () => {
    const source = adr(
      '0001',
      'proposed',
      verified(
        '- Strangers: `a/rules.test.ts` "lets a stranger in"',
        '- Other: `a/gone.test.ts` "x"',
      ),
    );
    expect(check({ 'docs/adr/0001-a.md': source })).toEqual([
      'docs/adr/0001-a.md:7: a/rules.test.ts has no test named "lets a stranger in" (1 of its titles are not literal text, which the check cannot read)',
      'docs/adr/0001-a.md:8: a/gone.test.ts does not exist',
    ]);
  });

  it('a skipped test does not verify a claim', () => {
    const source = adr('0001', 'proposed', verified('- Skipped: `a/rules.test.ts` "is skipped"'));
    expect(check({ 'docs/adr/0001-a.md': source })).toHaveLength(1);
  });

  it('a test inside describe.skip does not verify a claim', () => {
    const tests = [
      "describe.skip('skipped group', () => {",
      "  it('runs inside a skipped group', () => {});",
      '});',
      "describe.todo('todo group', () => {",
      "  it('runs inside a todo group', () => {});",
      '});',
    ].join('\n');
    const titles = testTitles('a.test.ts', tests);
    for (const name of [
      'skipped group',
      'runs inside a skipped group',
      'todo group',
      'runs inside a todo group',
    ])
      expect(hasTitle(titles, name), name).toBe(false);
  });

  it('a conditional test does not verify a claim', () => {
    const tests = [
      "it.skipIf(process.env.CI)('skips in CI', () => {});",
      "it.runIf(process.env.LIVE)('runs when live', () => {});",
      "describe.skipIf(false)('a conditional group', () => {",
      "  it('runs inside a conditional group', () => {});",
      '});',
      "it('always runs', () => {});",
    ].join('\n');
    const titles = testTitles('a.test.ts', tests);
    for (const name of [
      'skips in CI',
      'runs when live',
      'a conditional group',
      'runs inside a conditional group',
    ])
      expect(hasTitle(titles, name), name).toBe(false);
    expect(hasTitle(titles, 'always runs')).toBe(true);
  });

  it('a Verified by line in another shape fails the check', () => {
    const source = adr('0001', 'proposed', verified('- refuses a stranger in a/rules.test.ts'));
    expect(check({ 'docs/adr/0001-a.md': source })[0]).toMatch(/:7: write a Verified by line as/);
  });

  it('two ADRs with the same number fail the check', () => {
    expect(
      check({
        'docs/adr/0065-one.md': adr('0065', 'proposed'),
        'docs/adr/0065-two.md': adr('0065', 'proposed'),
      }),
    ).toEqual(['ADR 0065 is used by 2 records: 0065-one.md, 0065-two.md']);
  });

  it('a gap in the numbers passes', () => {
    expect(
      check({
        'docs/adr/0001-a.md': adr('0001', 'proposed'),
        'docs/adr/0003-c.md': adr('0003', 'proposed'),
      }),
    ).toEqual([]);
  });

  it('a status outside the allowed values fails the check', () => {
    expect(check({ 'docs/adr/0001-a.md': adr('0001', 'done') })).toEqual([
      'docs/adr/0001-a.md: Status "done" is not one of proposed, accepted, superseded, withdrawn',
    ]);
  });

  it('a link to a missing ADR fails the check', () => {
    const source = adr(
      '0001',
      'proposed',
      'See [ADR 0002](0002-b.md) and [0003](./0003-c.md#why).',
    );
    expect(
      check({
        'docs/adr/0001-a.md': source,
        'docs/adr/0003-c.md': adr('0003', 'proposed'),
        'AGENTS.md': 'Read [ADR 0004](docs/adr/0004-d.md).',
      }),
    ).toEqual([
      'docs/adr/0001-a.md: links to docs/adr/0002-b.md, which does not exist',
      'AGENTS.md: links to docs/adr/0004-d.md, which does not exist',
    ]);
  });

  it('an accepted ADR changed in the diff without Verified by fails the check', () => {
    const files = {
      'docs/adr/0001-a.md': adr('0001', 'accepted'),
      [baselinePath]: '0001-a.md\n',
    };
    expect(check(files)).toEqual([]);
    expect(check(files, ['docs/adr/0001-a.md'])).toEqual([
      'docs/adr/0001-a.md: accepted and changed here, so it needs ## Verified by',
    ]);
  });

  it('a proposed ADR changed in the diff needs no Verified by', () => {
    expect(
      check({ 'docs/adr/0001-a.md': adr('0001', 'proposed') }, ['docs/adr/0001-a.md']),
    ).toEqual([]);
  });

  it('an accepted ADR without Verified by outside the baseline fails the check', () => {
    expect(check({ 'docs/adr/0001-a.md': adr('0001', 'accepted') })).toEqual([
      `docs/adr/0001-a.md: accepted without ## Verified by and not in ${baselinePath}`,
    ]);
  });

  it('the baseline may only shrink', () => {
    const files = {
      'docs/adr/0001-a.md': adr('0001', 'accepted'),
      'docs/adr/0002-b.md': adr('0002', 'accepted'),
      [baselinePath]: '0001-a.md\n0002-b.md\n',
    };
    expect(check(files, [], ['0001-a.md', '0002-b.md', '0003-c.md'])).toEqual([]);
    expect(check(files, [], ['0001-a.md'])).toEqual([
      `${baselinePath}: the baseline may only shrink, and 0002-b.md was added`,
    ]);
  });

  it('fails the check when the index is stale', () => {
    const records = { 'docs/adr/0001-a.md': adr('0001', 'proposed') };
    const readme = ['# Architecture decisions', '', indexStart, indexEnd, ''].join('\n');
    const current = renderIndex(
      readme,
      Object.entries(records).map(([path, source]) => ({
        name: path.slice('docs/adr/'.length),
        source,
      })),
    );
    expect(check({ ...records, [indexPath]: current })).toEqual([]);
    expect(check({ ...records, [indexPath]: readme })).toEqual([
      `${indexPath}: the index is not what the ADRs give; run npm run adr:index and commit the result`,
    ]);
    expect(check({ ...records, [indexPath]: '# Architecture decisions\n' })).toEqual([
      `${indexPath}: has no ${indexStart} line to put the index under`,
    ]);
    const probe = { 'docs/adr/0099-Probe.md': adr('0099', 'proposed') };
    expect(check({ ...records, ...probe, [indexPath]: current })).toEqual([
      'docs/adr/0099-Probe.md: the file name is not NNNN-short-title.md',
    ]);
  });

  it('a baseline entry that has Verified by, is gone or is not accepted fails the check', () => {
    expect(
      check({
        'docs/adr/0001-a.md': adr('0001', 'accepted', verified('- x: `a/rules.test.ts` "rules"')),
        'docs/adr/0002-b.md': adr('0002', 'proposed'),
        [baselinePath]: '0001-a.md\n0002-b.md\n0003-c.md\n',
      }),
    ).toEqual([
      `${baselinePath}: 0001-a.md has ## Verified by now; take it out of the baseline`,
      `${baselinePath}: 0002-b.md is not accepted, so it needs no baseline entry`,
      `${baselinePath}: 0003-c.md no longer exists; take it out of the baseline`,
    ]);
  });
});

describe('reading test titles', () => {
  it('matches literal, template and table titles, and counts the ones it cannot read', () => {
    const titles = testTitles('a.test.ts', testFile);
    expect(hasTitle(titles, 'refuses a stranger')).toBe(true);
    expect(hasTitle(titles, 'counts 12 documents')).toBe(true);
    expect(hasTitle(titles, 'reads page 7')).toBe(true);
    expect(hasTitle(titles, 'is skipped')).toBe(false);
    expect(titles.unreadable).toBe(1);
  });

  it('reads a claim, its file and a name with quotes inside', () => {
    expect(
      verifiedBy(verified('- A claim: `a.test.ts` "says "no" twice"', '', '## Next'))?.claims,
    ).toEqual([{ line: 3, claim: 'A claim', path: 'a.test.ts', name: 'says "no" twice' }]);
  });

  it('finds only links that resolve to an ADR file', () => {
    expect(
      adrLinks(
        'docs/api/x.md',
        '[a](../adr/0001-a.md) [b](https://x/0002-b.md) [c](../adr/README.md)',
      ),
    ).toEqual(['docs/adr/0001-a.md']);
  });
});

describe('ADRs a change leaves alone', () => {
  const file = 'packages/ingest/src/pipeline-sources.ts';
  const report = (body: string, changed: Record<string, number>, status = 'accepted') =>
    leftAlone({ '0001-a.md': adr('0001', status, body) }, new Map(Object.entries(changed)));

  it('reports an ADR that names a changed file and is not itself changed', () => {
    expect(report(`Sources are read in \`${file}\`.`, { [file]: minLines })).toEqual([
      `docs/adr/0001-a.md names ${file}, changed here; update the ADR, or say in the PR why it still holds`,
    ]);
  });

  it('stays silent when the ADR is changed too', () => {
    expect(report(`\`${file}\``, { [file]: 500, 'docs/adr/0001-a.md': 1 })).toEqual([]);
  });

  it('stays silent on a common file in the ignore list', () => {
    const common = 'apps/api/src/composition.ts';
    expect(report(`\`${common}\``, { [common]: 500 })).toEqual([]);
  });

  it('stays silent on a change smaller than the minimum', () => {
    expect(report(`\`${file}\``, { [file]: minLines - 1 })).toEqual([]);
  });

  it('reads the Status line, a line number after a path and the Verified by tests', () => {
    const test = 'packages/ingest/src/a.test.ts';
    expect(report('', { [file]: 50 }, `accepted (built in \`${file}:12\`)`)[0]).toContain(file);
    expect(report(verified(`- Reads: \`${test}\` "reads"`), { [test]: 50 })[0]).toContain(test);
  });

  it('matches files under a folder written with a slash at the end, and no other part of a path', () => {
    expect(report('`packages/ingest/`', { [file]: 50 })[0]).toContain(file);
    expect(report('`packages/ingest`', { [file]: 50 })).toEqual([]);
    expect(report('`pipeline-sources.ts`', { [file]: 50 })).toEqual([]);
    expect(report('`scripts/`', { 'scripts/a.ts': 50 })).toEqual([]);
  });

  it('reports YAML and JSON an ADR names, as it does code', () => {
    for (const path of ['apps/parity/scope.json', 'packages/eval/testsets/a.yaml'])
      expect(report(`\`${path}\``, { [path]: 50 })[0]).toContain(path);
  });

  it('stays silent on docs and on records that no longer hold', () => {
    expect(
      report('`docs/runbook.md` `infra/README.md`', {
        'docs/runbook.md': 50,
        'infra/README.md': 50,
      }),
    ).toEqual([]);
    expect(report(`\`${file}\``, { [file]: 50 }, 'superseded')).toEqual([]);
    expect(report(`\`${file}\``, { [file]: 50 }, 'withdrawn')).toEqual([]);
  });

  it('names the first three files and counts the rest', () => {
    const paths = ['a', 'b', 'c', 'd', 'e'].map((name) => `apps/x/${name}.ts`);
    const body = paths.map((path) => `\`${path}\``).join(' ');
    expect(report(body, Object.fromEntries(paths.map((path) => [path, 50])))[0]).toContain(
      'names apps/x/a.ts, apps/x/b.ts, apps/x/c.ts and 2 more, changed here',
    );
  });
});

describe('the check on a repository', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('takes the ADRs changed since the base and the base baseline from git', () => {
    dir = mkdtempSync(join(tmpdir(), 'genki-adr-'));
    const root = dir;
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    write('docs/adr/0001-a.md', adr('0001', 'accepted'));
    write('docs/adr/0002-b.md', adr('0002', 'accepted'));
    write(baselinePath, '0001-a.md\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    write('docs/adr/0001-a.md', `${adr('0001', 'accepted')}More.\n`);
    write(baselinePath, '0001-a.md\n0002-b.md\n');
    expect(checkRepo(root, base)).toEqual([
      'docs/adr/0001-a.md: accepted and changed here, so it needs ## Verified by',
      `${baselinePath}: the baseline may only shrink, and 0002-b.md was added`,
    ]);
  });

  const repoWith = (body: string, files: Record<string, string>) => {
    dir = mkdtempSync(join(tmpdir(), 'genki-adr-'));
    const root = dir;
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    write('docs/adr/0001-a.md', adr('0001', 'proposed', body));
    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    return { root, git, write, base: git('rev-parse', 'HEAD') };
  };

  it('reports a moved file under its old path however short it is, committed or not', () => {
    const { root, git, base } = repoWith('`apps/x/old.ts`', { 'apps/x/old.ts': 'one line\n' });
    git('mv', 'apps/x/old.ts', 'apps/x/new.ts');
    const expected = [expect.stringContaining('0001-a.md names apps/x/old.ts, changed here')];
    expect(leftAloneInRepo(root, base)).toEqual(expected);
    git('commit', '-q', '-m', 'move');
    expect(leftAloneInRepo(root, base, 'HEAD')).toEqual(expected);
  });

  it('counts a new file git does not track yet, as it does once committed', () => {
    const { root, git, write, base } = repoWith('`apps/x/`', { 'apps/x/a.ts': 'a\n' });
    write('apps/x/new.ts', 'line\n\n'.repeat(minLines / 2));
    const expected = [expect.stringContaining('0001-a.md names apps/x/new.ts, changed here')];
    expect(leftAloneInRepo(root, base)).toEqual(expected);
    git('add', '.');
    git('commit', '-q', '-m', 'add');
    expect(leftAloneInRepo(root, base, 'HEAD')).toEqual(expected);
  });

  it('passes over untracked links, nested repositories and binary files', () => {
    const { root, git, write, base } = repoWith('`apps/x/`', { 'apps/x/a.ts': 'a\n' });
    symlinkSync('nowhere', join(root, 'apps/x/dangling.ts'));
    write('apps/x/binary.ts', `\0${'line\n'.repeat(minLines)}`);
    git('init', '-q', 'apps/x/nested');
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'n',
      ],
      { cwd: join(root, 'apps/x/nested') },
    );
    expect(leftAloneInRepo(root, base)).toEqual([]);
  });

  it('prints an ADR left alone as a note and still passes', () => {
    const { root, git, base } = repoWith('`apps/x/old.ts`', { 'apps/x/old.ts': 'one line\n' });
    git('rm', '-q', 'apps/x/old.ts');
    const script = join(import.meta.dirname, 'adr-check.ts');
    const run = spawnSync(process.execPath, [script, base], { cwd: root, encoding: 'utf8' });
    expect(run.stdout).toContain('note: docs/adr/0001-a.md names apps/x/old.ts, changed here');
    expect(run.status).toBe(0);
  });
});
