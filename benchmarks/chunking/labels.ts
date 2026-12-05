/**
 * Checks the test set's marked pages with each case's answerPattern: does the marked page match, and
 * does any top-10 hit of an entry on another page match. A miss where only another page matches is a
 * likely label error, not a chunking error.
 *
 *   npx tsx benchmarks/chunking/labels.ts <scores.json> <entry> <chunks dir>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const [file, entry, chunksDir] = process.argv.slice(2);
if (!file || !entry || !chunksDir)
  throw new Error('usage: labels.ts <scores.json> <entry> <chunks dir>');
const scores = JSON.parse(readFileSync(file, 'utf8')) as {
  result: Record<
    string,
    { perCase: Record<string, Record<string, number | null>>; top10: Record<string, string[]> }
  >;
};
const testSet = parse(readFileSync('packages/eval/testsets/ka-kudos-draft.yaml', 'utf8')) as {
  spec: {
    cases: {
      id: string;
      expected: { answerPattern?: string; sources: { document: string; page?: number }[] };
    }[];
  };
};
const pages = new Map<string, string>();
for (const l of readFileSync(join(chunksDir, 'pages.jsonl'), 'utf8').split('\n').filter(Boolean)) {
  const c = JSON.parse(l) as { doc: string; pageFrom: number; text: string };
  const key = `${c.doc}#${c.pageFrom}`;
  pages.set(key, `${pages.get(key) ?? ''}\n\n${c.text}`);
}
const regex = (p: string) =>
  new RegExp(p.replace(/^\(\?i\)/, ''), p.startsWith('(?i)') ? 'iu' : 'u');
const tally: Record<string, number> = {};
const lines: string[] = [];
const e = scores.result[entry];
for (const [id, row] of Object.entries(e?.perCase ?? {})) {
  const c = testSet.spec.cases.find((x) => x.id === id);
  const src = c?.expected.sources[0];
  if (!c?.expected.answerPattern || !src?.page) continue;
  const re = regex(c.expected.answerPattern);
  const marked = re.test(pages.get(`${src.document}#${src.page}`) ?? '');
  const hit = (row['recall@10'] ?? 0) >= 1;
  // Every page a top-10 hit covers, other than the marked one, in the expected document.
  const others = (e?.top10[id] ?? [])
    .flatMap((h) => {
      const [doc, range] = h.split('#') as [string, string];
      const [from, to] = range.split('-').map(Number) as [number, number];
      return Array.from({ length: to - from + 1 }, (_, k) => `${doc}#${from + k}`);
    })
    .filter((k) => k.startsWith(`${src.document}#`) && k !== `${src.document}#${src.page}`);
  const otherMatch = [...new Set(others)].filter((k) => re.test(pages.get(k) ?? ''));
  const kind = `${hit ? 'hit' : 'miss'}: marked page ${marked ? 'matches' : 'does not match'}${!hit ? `, another page of the document in the top 10 ${otherMatch.length ? 'matches' : 'does not'}` : ''}`;
  tally[kind] = (tally[kind] ?? 0) + 1;
  if (!hit)
    lines.push(
      `- ${id} (marked page ${src.page}): ${kind}${otherMatch.length ? ` (${otherMatch.map((k) => k.split('#')[1]).join(', ')})` : ''}`,
    );
}
console.log(`${entry}:`);
for (const [k, n] of Object.entries(tally).sort()) console.log(`  ${n}  ${k}`);
console.log(lines.join('\n'));
