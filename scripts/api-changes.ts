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

export const readmeFile = 'docs/api/README.md';

export const datedEntriesIn = (readme: string): string[] =>
  [...readme.matchAll(/^### \d{4}-\d{2}-\d{2}:.*$/gm)].map((m) => m[0]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..');
  if (process.argv.includes('--check')) {
    const found = datedEntriesIn(readFileSync(join(root, readmeFile), 'utf8'));
    if (found.length) {
      console.error(`${readmeFile} holds API change entries:`);
      for (const heading of found) console.error(`  ${heading}`);
      console.error(
        `Move each into its own file ${changesFolder}/<yyyy-mm-dd>-<slug>.md, starting with the same heading.`,
      );
      process.exit(1);
    }
    console.log(`No API change entries in ${readmeFile}.`);
  } else console.log(assembleChanges(readChangeEntries(root)));
}
