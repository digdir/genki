import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Builds the table in docs/adr/README.md from each record's heading and Status line.

export interface Adr {
  name: string;
  source: string;
}

export const indexPath = 'docs/adr/README.md';
export const indexStart = '<!-- adr-index -->';
const ignoreStart = '<!-- prettier-ignore-start -->';
export const indexEnd = '<!-- prettier-ignore-end -->';

export const isAdr = (name: string) => /^\d{4}-[a-z0-9-]+\.md$/.test(name);

export const titleOf = (source: string) => /^# \d{4}\s+(.+?)\s*$/m.exec(source)?.[1] ?? '';

const date = /^, \d{4}-\d{2}-\d{2}/;

// The bracket's first clause: up to `;`, `: `, `, <date>` or `)`, outside code, links and brackets.
const firstClause = (text: string) => {
  let depth = 0;
  let code = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '`') code = !code;
    if (code) continue;
    if (char === '(' || char === '[') depth++;
    else if (char === ']') depth--;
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
  const open = line.search(/(?<!\])\(/);
  const clause = open < 0 ? '' : firstClause(line.slice(open + 1)).trim();
  return clause ? `${status}, ${clause}` : status;
};

const cell = (text: string) => text.replaceAll('|', '\\|');

export const renderIndex = (readme: string, adrs: Adr[]) => {
  const start = readme.indexOf(indexStart);
  if (start < 0) throw new Error(`${indexPath}: has no ${indexStart} line to put the index under`);
  const end = readme.indexOf(indexEnd, start);
  const after = end < 0 ? '' : readme.slice(readme.indexOf('\n', end) + 1 || readme.length);
  const rows = [...adrs]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      ({ name, source }) =>
        `| [${name.slice(0, 4)}](${name}) | ${cell(titleOf(source))} | ${cell(shortStatus(source))} |`,
    );
  return [
    readme.slice(0, start) + indexStart,
    ignoreStart,
    '| ADR | Title | Status |',
    '| --- | --- | --- |',
    ...rows,
    indexEnd,
    after,
  ].join('\n');
};

export const readAdrs = (root: string) =>
  readdirSync(join(root, 'docs/adr'))
    .filter(isAdr)
    .map((name) => ({ name, source: readFileSync(join(root, 'docs/adr', name), 'utf8') }));

export const runIndex = (root: string, args: string[]) => {
  const unknown = args.find((arg) => arg !== '--check');
  if (unknown)
    return {
      code: 1,
      message: `unknown argument ${unknown}; npm run adr:index takes only --check`,
    };
  const path = join(root, indexPath);
  const readme = readFileSync(path, 'utf8');
  const next = renderIndex(readme, readAdrs(root));
  if (next === readme) return { code: 0, message: `${indexPath} is up to date` };
  if (args.includes('--check'))
    return {
      code: 1,
      message: `${indexPath} is not what the ADRs give; run npm run adr:index and commit the result`,
    };
  writeFileSync(path, next);
  return { code: 0, message: `${indexPath} written from the ADRs` };
};

const main = () => {
  let result: { code: number; message: string };
  try {
    result = runIndex(process.cwd(), process.argv.slice(2));
  } catch (error) {
    result = { code: 1, message: error instanceof Error ? error.message : String(error) };
  }
  if (result.code) {
    console.error(result.message);
    process.exit(result.code);
  }
  console.log(result.message);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
