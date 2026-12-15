import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  componentChangesFolder,
  componentLandingPage,
  datedEntriesOnLandingPage,
  dateHeading,
  entryProblems,
  readComponentChanges,
  renderChangelog,
} from './component-changes.ts';

const root = join(import.meta.dirname, '..');
const entry = (file: string, line: string) => ({
  file,
  text: `${dateHeading(file)} ${line}\n`,
});

describe('component change log', () => {
  it('builds the change log newest first from one file per entry', () => {
    const html = renderChangelog([
      entry('2026-12-01-old.html', 'old'),
      entry('2026-12-02-02-b.html', 'b'),
      entry('2026-12-02-01-a.html', 'a'),
    ]);
    expect([...html.matchAll(/<strong>([^<]+):<\/strong> (\w+)/g)].map((m) => m[2])).toEqual([
      'a',
      'b',
      'old',
    ]);
    expect(html).toContain('<ul class="changelog">');
  });

  it('reads every dated file in the folder and ignores others', () => {
    const dir = mkdtempSync(join(tmpdir(), 'component-changes-'));
    try {
      mkdirSync(join(dir, componentChangesFolder), { recursive: true });
      writeFileSync(join(dir, componentChangesFolder, '2026-12-02-x.html'), 'x\n');
      writeFileSync(join(dir, componentChangesFolder, 'notes.md'), 'not an entry\n');
      expect(readComponentChanges(dir).map((e) => e.file)).toEqual(['2026-12-02-x.html']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses an entry that does not start with the date of its file name', () => {
    expect(dateHeading('2026-11-05-x.html')).toBe('<strong>5 November 2026:</strong>');
    expect(
      entryProblems([
        entry('2026-11-05-ok.html', 'fine'),
        { file: '2026-11-06-wrong.html', text: '<strong>5 November 2026:</strong> x\n' },
      ]),
    ).toEqual(['2026-11-06-wrong.html does not start with <strong>6 November 2026:</strong>']);
  });

  it('refuses a change log entry written on the landing page', () => {
    expect(
      datedEntriesOnLandingPage('<ul><li><strong>5 December 2026:</strong> x</li></ul>'),
    ).toEqual(['<strong>5 December 2026:</strong>']);
    expect(datedEntriesOnLandingPage('<p><strong>Phase:</strong> draft</p>')).toEqual([]);
  });

  it('every component change entry starts with the date of its file name', () => {
    expect(entryProblems(readComponentChanges(root))).toEqual([]);
  });

  it('the landing page holds no change log entry', () => {
    expect(
      datedEntriesOnLandingPage(readFileSync(join(root, componentLandingPage), 'utf8')),
    ).toEqual([]);
  });
});
