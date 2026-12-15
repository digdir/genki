import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortEntries, type ChangeEntry } from './api-changes.ts';

export const componentChangesFolder = 'docs/components/changes';
export const componentChangelogFile = 'docs/components/changelog.html';
export const componentLandingPage = 'docs/components/index.html';

const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const dateHeading = (file: string): string => {
  const [year, month, day] = file.slice(0, 10).split('-').map(Number);
  return `<strong>${day} ${months[month - 1]} ${year}:</strong>`;
};

export const readComponentChanges = (root: string): ChangeEntry[] =>
  readdirSync(join(root, componentChangesFolder))
    .filter((file) => /^\d{4}-\d{2}-\d{2}-.+\.html$/.test(file))
    .map((file) => ({
      file,
      text: readFileSync(join(root, componentChangesFolder, file), 'utf8'),
    }));

const indent = (text: string, spaces: number) =>
  text
    .trim()
    .split('\n')
    .map((line) => (line ? ' '.repeat(spaces) + line : line))
    .join('\n');

export const renderChangelog = (entries: ChangeEntry[]): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Change log · Components</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="page">
      <nav aria-label="Breadcrumbs">
        <p class="crumbs">
          <a href="index.html">Components</a> / <span aria-current="page">Change log</span>
        </p>
      </nav>
      <section class="section" aria-labelledby="changelog">
        <h1 id="changelog">Change log</h1>
        <ul class="changelog">
${sortEntries(entries)
  .map((entry) => `          <li>\n${indent(entry.text, 12)}\n          </li>`)
  .join('\n')}
        </ul>
      </section>
    </main>
  </body>
</html>
`;

export const entryProblems = (entries: ChangeEntry[]): string[] =>
  entries
    .filter((entry) => !entry.text.trimStart().startsWith(dateHeading(entry.file)))
    .map((entry) => `${entry.file} does not start with ${dateHeading(entry.file)}`);

export const datedEntriesOnLandingPage = (html: string): string[] =>
  [...html.matchAll(/<strong>\d{1,2} [A-Z][a-z]+ \d{4}:<\/strong>/g)].map((m) => m[0]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..');
  const entries = readComponentChanges(root);
  if (process.argv.includes('--check')) {
    const problems = [
      ...entryProblems(entries),
      ...datedEntriesOnLandingPage(readFileSync(join(root, componentLandingPage), 'utf8')).map(
        (heading) =>
          `${componentLandingPage} holds the change log entry ${heading}; move it to ${componentChangesFolder}/<yyyy-mm-dd>-<slug>.html`,
      ),
    ];
    for (const problem of problems) console.error(problem);
    if (problems.length) process.exit(1);
    console.log(`${entries.length} component change entries, each in its own file.`);
  } else {
    writeFileSync(join(root, componentChangelogFile), renderChangelog(entries));
    console.log(`Wrote ${componentChangelogFile} from ${entries.length} entries.`);
  }
}
