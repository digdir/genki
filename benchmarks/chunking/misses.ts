/**
 * Tags the misses of an entry in a scores file (no expected page in the top 10): whether the right
 * document was in the top 10 at all, which document came first instead (same series or not), and
 * what the expected page looks like (length, a table, few words, long document).
 *
 *   npx tsx benchmarks/chunking/misses.ts <scores.json> <entry> <chunks dir>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const [file, entry, chunksDir] = process.argv.slice(2);
if (!file || !entry || !chunksDir)
  throw new Error('usage: misses.ts <scores.json> <entry> <chunks dir>');

const scores = JSON.parse(readFileSync(file, 'utf8')) as {
  result: Record<
    string,
    { perCase: Record<string, Record<string, number | null>>; top10: Record<string, string[]> }
  >;
};
const sample = JSON.parse(readFileSync(join(chunksDir, '..', '..', 'sample.json'), 'utf8')) as {
  documents: {
    uuid: string;
    title: string;
    type: string;
    owner: string;
    year: number | null;
    file: { pages: number };
  }[];
};
const docs = new Map(sample.documents.map((d) => [`kudos:${d.uuid}`, d]));
const testSet = parse(readFileSync('packages/eval/testsets/ka-kudos-draft.yaml', 'utf8')) as {
  spec: {
    cases: {
      id: string;
      input: string;
      tags?: string[];
      expected: { sources: { document: string; page?: number }[] };
    }[];
  };
};
const pages = readFileSync(join(chunksDir, 'pages.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { doc: string; pageFrom: number; text: string });
const pageText = (doc: string, page: number) =>
  pages
    .filter((p) => p.doc === doc && p.pageFrom === page)
    .map((p) => p.text)
    .join('\n\n');

const rows = scores.result[entry]?.perCase ?? {};
const out: string[] = [];
for (const [id, row] of Object.entries(rows)) {
  if ((row['recall@10'] ?? 0) >= 1) continue;
  const c = testSet.spec.cases.find((x) => x.id === id);
  const src = c?.expected.sources[0];
  if (!c || !src) continue;
  const d = docs.get(src.document);
  const text = src.page ? pageText(src.document, src.page) : '';
  const table = /^\|.*\|\s*$/m.test(text);
  const tags = [
    row['document-recall@10']
      ? `document in top 10 (rank ${row['docRank']})`
      : 'document not in top 10',
    `page ${src.page} of ${d?.file.pages}`,
    `${text.length} chars on page`,
    table ? 'table on page' : 'no table',
  ];
  const first = scores.result[entry]?.top10[id]?.[0]?.split('#')[0] ?? '';
  const f = docs.get(first);
  const firstIs =
    first === src.document
      ? 'first hit: the right document, another page'
      : f && d && f.owner === d.owner && f.type === d.type
        ? `first hit: same series (${f.year})`
        : `first hit: other document (${f?.type}, ${f?.owner})`;
  tags.push(firstIs);
  out.push(`- ${id}: ${c.input}\n  ${d?.type}, ${d?.owner}, ${d?.year}: ${tags.join('; ')}`);
}
console.log(
  `${entry}: ${out.length} of ${Object.keys(rows).length} cases miss the page in the top 10\n`,
);
console.log(out.join('\n'));
