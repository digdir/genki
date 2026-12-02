import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const changesFolder = 'docs/api/changes';

export interface ChangeEntry {
  file: string;
  text: string;
}

const dayOf = (file: string) => file.slice(0, 10);

export const sortEntries = (entries: ChangeEntry[]): ChangeEntry[] =>
  [...entries].sort((a, b) =>
    dayOf(a.file) === dayOf(b.file)
      ? a.file.localeCompare(b.file)
      : dayOf(b.file).localeCompare(dayOf(a.file)),
  );

export const assembleChanges = (entries: ChangeEntry[]): string =>
  sortEntries(entries)
    .map((entry) => entry.text.trim())
    .join('\n\n');

export const readChangeEntries = (root: string): ChangeEntry[] =>
  readdirSync(join(root, changesFolder))
    .filter((file) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(file))
    .map((file) => ({ file, text: readFileSync(join(root, changesFolder, file), 'utf8') }));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(assembleChanges(readChangeEntries(join(import.meta.dirname, '..'))));
}
