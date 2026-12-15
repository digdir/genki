import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  indexEnd,
  indexPath,
  indexStart,
  renderIndex,
  runIndex,
  shortStatus,
  type Adr,
} from './adr-index.ts';

const adr = (name: string, title: string, status: string): Adr => ({
  name,
  source: [`# ${name.slice(0, 4)} ${title}`, '', `Status: ${status}`, '', 'Context.', ''].join(
    '\n',
  ),
});

const readme = [
  '# Architecture decisions',
  '',
  'Change the `Status:` line of a record and run `npm run adr:index`.',
  '',
  '## Records',
  '',
  indexStart,
  'old rows',
  indexEnd,
  '',
].join('\n');

const adrs = [
  adr(
    '0001-foundations.md',
    'Foundations',
    'accepted, 2026-10-12 (partly built; one environment, 2026-11-19). Proposed 2026-10-06',
  ),
  adr(
    '0002-a-kernel.md',
    'A paradigm-neutral kernel',
    'proposed, 2026-10-12 (built, 2026-11-03: the kernel)',
  ),
];

const rowsOf = (text: string) =>
  text
    .slice(text.indexOf(indexStart), text.indexOf(indexEnd, text.indexOf(indexStart)))
    .split('\n')
    .filter((line) => line.startsWith('| ['));

describe('the ADR index', () => {
  it('builds one row per ADR from its heading and status', () => {
    expect(rowsOf(renderIndex(readme, adrs))).toEqual([
      '| [0001](0001-foundations.md) | Foundations | Accepted, partly built |',
      '| [0002](0002-a-kernel.md) | A paradigm-neutral kernel | Proposed, built |',
    ]);
    const piped = adr('0003-pipes.md', 'A | B', 'accepted, 2026-12-01 (built for `a | b`)');
    expect(rowsOf(renderIndex(readme, [piped]))).toEqual([
      '| [0003](0003-pipes.md) | A \\| B | Accepted, built for `a \\| b` |',
    ]);
  });

  it('shortens a status to its word and first clause', () => {
    const status = (line: string) => shortStatus(`# 0001 A\n\nStatus: ${line}\n`);
    expect(status('accepted, 2026-10-12 (partly built; hosting region left, 2026-10-30)')).toBe(
      'Accepted, partly built',
    );
    expect(status('proposed, 2026-10-16 (partly built, 2026-11-03: `a|b` pairs)')).toBe(
      'Proposed, partly built',
    );
    expect(status('accepted, 2026-12-06 (partly built: everything except the proof)')).toBe(
      'Accepted, partly built',
    );
    expect(
      status('accepted, 2026-12-06 (built behind `verification: final`; the cascade stays)'),
    ).toBe('Accepted, built behind `verification: final`');
    expect(status('accepted, 2026-12-01 (built in [ADR 0084](0084-x.md) and more)')).toBe(
      'Accepted, built in [ADR 0084](0084-x.md) and more',
    );
    expect(status('accepted, 2026-12-01 (built in [a; b](x.md) then)')).toBe(
      'Accepted, built in [a; b](x.md) then',
    );
    expect(status('accepted, 2026-12-01 (built). Proposed 2026-11-30')).toBe('Accepted, built');
    expect(status('proposed, 2026-11-19')).toBe('Proposed');
    expect(status('superseded by [ADR 0084](0084-x.md), 2026-12-06 (partly built; more)')).toBe(
      'Superseded, partly built',
    );
    expect(status('accepted, 2026-12-01 (built for `a | b`)')).toBe('Accepted, built for `a | b`');
  });

  it("changing one ADR's status changes one line of the index", () => {
    const before = renderIndex(readme, adrs).split('\n');
    const changed = [
      adrs[0] as Adr,
      adr(
        '0002-a-kernel.md',
        'A paradigm-neutral kernel',
        'accepted, 2026-12-08 (built for a much longer first clause than any other row has; then more)',
      ),
    ];
    const after = renderIndex(readme, changed).split('\n');
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, i) => line !== before[i])).toEqual([
      '| [0002](0002-a-kernel.md) | A paradigm-neutral kernel | Accepted, built for a much longer first clause than any other row has |',
    ]);
  });

  it('keeps the hand-written text above and below the generated table', () => {
    const above = [
      '# Architecture decisions',
      '',
      '<!-- prettier-ignore-start -->',
      'kept',
      '<!-- prettier-ignore-end -->',
      '',
      '',
    ].join('\n');
    const below = '\n## After the records\n\nStays.\n';
    const text = renderIndex(`${above}${readme.slice(readme.indexOf(indexStart))}${below}`, adrs);
    expect(text.startsWith(`${above}${indexStart}\n`)).toBe(true);
    expect(text).not.toContain('old rows');
    expect(text.endsWith(`${indexEnd}\n${below}`)).toBe(true);
    expect(rowsOf(text)).toHaveLength(2);
  });

  it('refuses a README without the index marker', () => {
    expect(() => renderIndex('# Architecture decisions\n', adrs)).toThrow(
      `${indexPath}: has no ${indexStart} line to put the index under`,
    );
  });
});

describe('npm run adr:index', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const repo = () => {
    const root = mkdtempSync(join(tmpdir(), 'adr-index-'));
    roots.push(root);
    mkdirSync(join(root, 'docs/adr'), { recursive: true });
    for (const { name, source } of adrs) writeFileSync(join(root, 'docs/adr', name), source);
    writeFileSync(join(root, indexPath), readme);
    return root;
  };

  it('--check fails on a stale index and leaves it unchanged', () => {
    const root = repo();
    expect(runIndex(root, ['--check'])).toEqual({
      code: 1,
      message: `${indexPath} is not what the ADRs give; run npm run adr:index and commit the result`,
    });
    expect(readFileSync(join(root, indexPath), 'utf8')).toBe(readme);
    expect(runIndex(root, [])).toEqual({ code: 0, message: `${indexPath} written from the ADRs` });
    expect(runIndex(root, ['--check'])).toEqual({ code: 0, message: `${indexPath} is up to date` });
  });

  it('refuses an argument it does not know', () => {
    const root = repo();
    expect(runIndex(root, ['--chek'])).toEqual({
      code: 1,
      message: 'unknown argument --chek; npm run adr:index takes only --check',
    });
    expect(readFileSync(join(root, indexPath), 'utf8')).toBe(readme);
  });
});
