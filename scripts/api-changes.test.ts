import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assembleChanges, changesFolder, readChangeEntries } from './api-changes.ts';
import { announcedOperations, withChangeEntries } from './openapi-compat.ts';

const entry = (file: string, title: string, line = '- text.') => ({
  file,
  text: `### ${file.slice(0, 10)}: ${title}\n\n${line}\n`,
});

describe('api changes', () => {
  it('two entries on the same day in separate files both appear, newest day first', () => {
    const text = assembleChanges([
      entry('2026-12-01-old.md', 'old'),
      entry('2026-12-02-b.md', 'b'),
      entry('2026-12-02-a.md', 'a'),
    ]);
    expect([...text.matchAll(/^### (.*)$/gm)].map((m) => m[1])).toEqual([
      '2026-12-02: a',
      '2026-12-02: b',
      '2026-12-01: old',
    ]);
  });

  it('reads every dated file in the folder and ignores others', () => {
    const root = mkdtempSync(join(tmpdir(), 'api-changes-'));
    try {
      mkdirSync(join(root, changesFolder), { recursive: true });
      writeFileSync(join(root, changesFolder, '2026-12-02-x.md'), '### 2026-12-02: x\n');
      writeFileSync(join(root, changesFolder, 'notes.md'), 'not an entry\n');
      expect(readChangeEntries(root).map((e) => e.file)).toEqual(['2026-12-02-x.md']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('an operation named in a new entry file counts as announced, one in an old file does not', () => {
    const readme = '# Platform HTTP API\n\n## API changes\n\nIntro.\n\n## Areas\n';
    const old = entry('2026-12-01-old.md', 'old', '- `GET /v1/models` changed.');
    const added = entry('2026-12-02-new.md', 'new', '- `POST /v1/chat/completions` requires x.');
    expect([
      ...announcedOperations(
        withChangeEntries(readme, [old]),
        withChangeEntries(readme, [old, added]),
      ),
    ]).toEqual(['POST /v1/chat/completions']);
  });

  it('every entry file starts with a dated heading that matches its file name', () => {
    const root = join(import.meta.dirname, '..');
    for (const { file, text } of readChangeEntries(root))
      expect(text.split('\n')[0], file).toMatch(new RegExp(`^### ${file.slice(0, 10)}: .+`));
    expect(readFileSync(join(root, 'docs/api/README.md'), 'utf8')).not.toMatch(/^### \d{4}-/m);
  });
});
