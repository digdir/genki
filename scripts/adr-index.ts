import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The table in docs/adr/README.md, built from each record's heading and Status line,
// so a record's status has one source and changing it changes one row.

export interface Adr {
  name: string;
  source: string;
}

export const indexPath = 'docs/adr/README.md';
export const indexStart = '<!-- prettier-ignore-start -->';
export const indexEnd = '<!-- prettier-ignore-end -->';

const isAdr = (name: string) => /^\d{4}-[a-z0-9-]+\.md$/.test(name);

export const titleOf = (source: string) => /^# \d{4}\s+(.+?)\s*$/m.exec(source)?.[1] ?? '';

const date = /^, \d{4}-\d{2}-\d{2}/;

// The first clause inside the brackets after the status word: it ends at a `;`,
// a `: `, a `, <date>` or the closing bracket, outside code spans and links.
const firstClause = (text: string) => {
  let depth = 0;
  let code = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '`') code = !code;
    if (code) continue;
    if (char === '(') depth++;
    else if (char === ')' && depth-- === 0) return text.slice(0, i);
    else if (depth === 0 && (char === ';' || text.startsWith(': ', i) || date.test(text.slice(i))))
      return text.slice(0, i);
  }
  return text;
};

export const shortStatus = (source: string) => {
  const line = /^Status:\s*(.*)$/m.exec(source)?.[1] ?? '';
  const word = /^[A-Za-z]+/.exec(line)?.[0]?.toLowerCase() ?? '';
  const status = word.charAt(0).toUpperCase() + word.slice(1);
  const open = line.indexOf('(');
  const clause = open < 0 ? '' : firstClause(line.slice(open + 1)).trim();
  return clause ? `${status}, ${clause}` : status;
};

const cell = (text: string) => text.replaceAll('|', '\\|');

export const renderIndex = (readme: string, adrs: Adr[]) => {
  const start = readme.indexOf(indexStart);
  if (start < 0) throw new Error(`${indexPath} has no ${indexStart} line to put the index under`);
  const rows = [...adrs]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      ({ name, source }) =>
        `| [${name.slice(0, 4)}](${name}) | ${cell(titleOf(source))} | ${cell(shortStatus(source))} |`,
    );
  return [
    readme.slice(0, start) + indexStart,
    '| ADR | Title | Status |',
    '| --- | --- | --- |',
    ...rows,
    indexEnd,
    '',
  ].join('\n');
};

export const readAdrs = (root: string) =>
  readdirSync(join(root, 'docs/adr'))
    .filter(isAdr)
    .map((name) => ({ name, source: readFileSync(join(root, 'docs/adr', name), 'utf8') }));

const main = () => {
  const root = process.cwd();
  const path = join(root, indexPath);
  const readme = readFileSync(path, 'utf8');
  const next = renderIndex(readme, readAdrs(root));
  if (next === readme) console.log(`${indexPath} is up to date`);
  else {
    writeFileSync(path, next);
    console.log(`${indexPath} written from the ADRs`);
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
