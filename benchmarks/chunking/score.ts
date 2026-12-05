/**
 * Scores chunkings by vector search over the whole sample with the test set's questions, using the
 * platform's own `retrievalRecall` evaluator (recall@k by page, a hit covering pages pageFrom to
 * pageTo; document-recall@10). A `name>parent` entry searches the small chunks of `name` and returns,
 * for each, the chunk of `parent` holding its first part (small-to-big), each parent once.
 *
 *   npx tsx --conditions=source benchmarks/chunking/score.ts <data dir> <model> <split,split> <entry>...
 *
 * Writes <data dir>/scores-<splits>.json: per entry its summary, and per case its scores and first hit rank.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { retrievalRecall } from '../../packages/eval/src/evaluators.ts';
import { sameSource } from '../../packages/eval/src/observe.ts';
import pg from 'pg';
import { hashOf, inputOf, openCache } from './embed-cache.ts';

/**
 * HYBRID=1 adds the platform's text half (packages/providers-pgvector/src/read-functions.ts): the
 * chunk text's `norwegian` tsvector, `websearch_to_tsquery` (every word required), at most 5,000
 * matches read and ranked by `ts_rank_cd`, 50 candidates a half, fused by RRF with k 60.
 */
const hybrid = process.env.HYBRID === '1';
// TEXT_OR=1: words joined by OR, as the first runs did; else every word required, as the platform's hybrid search.
const orTerms = process.env.TEXT_OR === '1';
// HYBRID_CTX=1: the text half reads the context line too. TEXT_CAP: matches read (5,000 as `textRankCap`; 0 reads all).
const textWithContext = process.env.HYBRID_CTX === '1';
const client = hybrid
  ? new pg.Client({
      // The local Postgres the full-text half runs in, for example postgres://postgres:<password>@127.0.0.1:55499/research.
      connectionString:
        process.env.CHUNKING_PG_URL ??
        (() => {
          throw new Error(
            'HYBRID=1 needs CHUNKING_PG_URL, the local Postgres for the full-text half',
          );
        })(),
    })
  : undefined;
if (client) {
  await client.connect();
  await client.query(`create table if not exists chunks (chunking text, i integer, text text,
    tsv tsvector generated always as (to_tsvector('norwegian', text)) stored, primary key (chunking, i))`);
  await client.query('create index if not exists chunks_tsv on chunks using gin (tsv)');
}
const loadText = async (name: string, chunks: { text: string; embed?: string }[]) => {
  if (!client) return;
  const { rows } = await client.query('select count(*)::int as n from chunks where chunking = $1', [
    name,
  ]);
  if (rows[0].n === chunks.length) return;
  await client.query('delete from chunks where chunking = $1', [name]);
  for (let at = 0; at < chunks.length; at += 1000) {
    const slice = chunks.slice(at, at + 1000);
    await client.query(
      'insert into chunks (chunking, i, text) select $1, i, t from unnest($2::int[], $3::text[]) as u(i, t)',
      [
        name,
        slice.map((_, k) => at + k),
        slice.map((c) => (textWithContext ? (c.embed ?? c.text) : c.text).replaceAll('\u0000', '')),
      ],
    );
  }
  await client.query('analyze chunks');
};
const textHalf = async (name: string, question: string, candidates: number): Promise<number[]> => {
  if (!client) return [];
  const { rows } = await client.query(
    `with q as (select ${orTerms ? "nullif(replace(plainto_tsquery('norwegian', $2)::text, ' & ', ' | '), '')::tsquery" : "websearch_to_tsquery('norwegian', $2)"} as q),
     m as materialized (select i, tsv from chunks, q where chunking = $1 and tsv @@ q.q)
     select i, ts_rank_cd(m.tsv, q.q)::float8 as s from (select i, tsv from m limit ${Number(process.env.TEXT_CAP ?? 5000) || 'all'}) m, q
     order by s desc, i limit $3`,
    [name, question, candidates],
  );
  return rows.map((r: { i: number }) => r.i);
};
// Equal RRF scores break by a hash of the chunk number, as the platform breaks them by chunk id (findings.md, round 3).
const tieKey = (id: number) => Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
const rrf = (lists: number[][], k = 60) => {
  const score = new Map<number, number>();
  for (const list of lists)
    list.forEach((id, r) => score.set(id, (score.get(id) ?? 0) + 1 / (k + r + 1)));
  return [...score].sort((a, b) => b[1] - a[1] || tieKey(a[0]) - tieKey(b[0])).map(([id]) => id);
};

const [dataDir, model, splitArg, ...entries] = process.argv.slice(2);
if (!dataDir || !model || !splitArg)
  throw new Error('usage: score.ts <data> <model> <splits> <entry>...');
const splits = new Set(splitArg.split(','));

interface Chunk {
  doc: string;
  i: number;
  pageFrom: number;
  pageTo: number;
  text: string;
  embed?: string;
  seqFrom?: number;
  seqTo?: number;
}
interface Case {
  id: string;
  split: string;
  input: string;
  grounding: string;
  expected: { sources: { document: string; page?: number; position?: number; chunkId?: string }[] };
}

const db = openCache(dataDir, model, true);
const get = db.prepare('select tokens, vec from v where h = ?');
const vectorOf = (text: string) => {
  const row = get.get(hashOf(inputOf(text))) as { tokens: number; vec: Uint8Array } | undefined;
  if (!row) throw new Error(`not embedded: ${text.slice(0, 60)}`);
  return {
    tokens: row.tokens,
    vec: new Float32Array(row.vec.buffer, row.vec.byteOffset, row.vec.byteLength / 4),
  };
};

const readChunks = (name: string): Chunk[] =>
  readFileSync(join(dataDir, 'chunks', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Chunk);

const sample = JSON.parse(
  readFileSync(
    existsSync(join(dataDir, 'sample.json'))
      ? join(dataDir, 'sample.json')
      : join(dataDir, '..', 'sample.json'),
    'utf8',
  ),
) as {
  documents: { uuid: string }[];
};
const inSample = new Set(sample.documents.map((d) => `kudos:${d.uuid}`));
const testSet = parse(
  readFileSync(process.env.TESTSET ?? 'packages/eval/testsets/ka-kudos-draft.yaml', 'utf8'),
) as {
  spec: { cases: Case[] };
};
const listed = testSet.spec.cases.filter(
  (c) =>
    splits.has(c.split) &&
    c.expected.sources.length > 0 &&
    c.expected.sources.every((s) => inSample.has(s.document)),
);
// A case whose answer stands on several pages (`expected.anyPages`) is scored once per page, and its
// best row is kept: a hit on any of its pages counts.
const cases = listed.flatMap((c) =>
  (c.expected as { anyPages?: boolean }).anyPages && c.expected.sources.length > 1
    ? c.expected.sources.map((s, k) => ({
        ...c,
        id: `${c.id}#${k}`,
        expected: { ...c.expected, sources: [s] },
      }))
    : [c],
);
const baseId = (id: string) => id.replace(/#\d+$/, '');
const left = testSet.spec.cases.filter((c) => splits.has(c.split) && !listed.includes(c));
console.log(
  `${listed.length} cases scored; ${left.length} left out (expected document not in the sample: ${left.map((c) => c.id).join(', ')})`,
);

const evaluator = retrievalRecall();
const depth = 50;
/** DUMP=<file>: writes each entry's first 50 candidates per case; RERANKED=<file>: uses a reranker's order of them. */
const dump: Record<string, Record<string, number[]>> | undefined = process.env.DUMP
  ? {}
  : undefined;
const reranked = process.env.RERANKED
  ? (JSON.parse(readFileSync(process.env.RERANKED, 'utf8')) as Record<
      string,
      Record<string, number[]>
    >)
  : undefined;
const result: Record<string, unknown> = {};
for (const entry of entries) {
  const [name, parentName] = entry.split('>') as [string, string | undefined];
  const chunks = readChunks(name);
  const textKey = `${dataDir}|${name}${textWithContext ? '|ctx' : ''}`;
  await loadText(textKey, chunks);
  const vectors = chunks.map((c) => vectorOf(c.embed ?? c.text));
  const dim = vectors[0]?.vec.length ?? 0;
  const matrix = new Float32Array(chunks.length * dim);
  vectors.forEach((v, k) => matrix.set(v.vec, k * dim));
  const tokens = [
    ...new Map(chunks.map((c, k) => [c.embed ?? c.text, vectors[k]?.tokens ?? 0])).values(),
  ].reduce((a, b) => a + b, 0);

  let parents: Chunk[] | undefined;
  let parentOf: ((c: Chunk) => number) | undefined;
  if (parentName) {
    const ps = readChunks(parentName);
    parents = ps;
    const byDoc = new Map<string, number[]>();
    ps.forEach((p, k) => byDoc.set(p.doc, [...(byDoc.get(p.doc) ?? []), k]));
    parentOf = (c) => {
      const own = byDoc.get(c.doc) ?? [];
      const holding = own.filter((k) => {
        const p = ps[k] as Chunk;
        return (p.seqFrom ?? -1) <= (c.seqFrom ?? -2) && (c.seqFrom ?? -2) <= (p.seqTo ?? -1);
      });
      // A section cut into pieces gives several with the same parts: the piece holding the text.
      const probe = c.text.slice(0, 60);
      return holding.find((k) => (ps[k] as Chunk).text.includes(probe)) ?? holding[0] ?? -1;
    };
  }

  const perCase: Record<string, Record<string, number | null>> = {};
  const top10: Record<string, string[]> = {};
  for (const c of cases) {
    const q = vectorOf(c.input).vec;
    const scores = new Float32Array(chunks.length);
    for (let k = 0; k < chunks.length; k++) {
      let s = 0;
      const o = k * dim;
      for (let j = 0; j < dim; j++) s += (matrix[o + j] as number) * (q[j] as number);
      scores[k] = s;
    }
    let order = [...scores.keys()].sort((a, b) => (scores[b] as number) - (scores[a] as number));
    // A hybrid search takes 50 candidates a half; small-to-big maps the fused small chunks to parents.
    if (hybrid) order = rrf([order.slice(0, 50), await textHalf(textKey, c.input, 50)]);
    // The first 50 candidates, for a reranker (DUMP), or a reranker's order of them (RERANKED).
    if (dump) (dump[entry] ??= {})[baseId(c.id)] = order.slice(0, 50);
    const reorder = reranked?.[entry]?.[baseId(c.id)];
    if (reorder) order = [...reorder, ...order.filter((k) => !reorder.includes(k))];
    let hits: Chunk[];
    if (parents && parentOf) {
      const seen = new Set<number>();
      hits = [];
      for (const k of order) {
        if (hits.length >= depth) break;
        const p = parentOf(chunks[k] as Chunk);
        const key = p < 0 ? -1 - k : p;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(p < 0 ? (chunks[k] as Chunk) : (parents[p] as Chunk));
      }
    } else hits = order.slice(0, depth).map((k) => chunks[k] as Chunk);
    const retrieved = hits.map((h) => ({ document: h.doc, page: h.pageFrom, pageEnd: h.pageTo }));
    const scored = await evaluator.evaluate(
      c as never,
      { answer: '', retrieved, citations: [] },
      {} as never,
    );
    const row: Record<string, number | null> = {};
    for (const s of scored)
      if (
        ['recall@1', 'recall@5', 'recall@10', 'recall@20', 'document-recall@10', 'mrr@10'].includes(
          s.metric,
        )
      )
        row[s.metric] = (s as { value?: number }).value ?? null;
    // recall@3 as the evaluator counts recall@k: the share of expected sources in the top k.
    row['recall@3'] =
      c.expected.sources.filter((e) => retrieved.slice(0, 3).some((r) => sameSource(e as never, r)))
        .length / c.expected.sources.length;
    // A page budget: the hits' pages in rank order, cut at k pages, so a hit spanning many pages has
    // no edge over one page; the hit that crosses the budget keeps its first pages only.
    for (const k of [3, 10]) {
      const covered: { document: string; page: number }[] = [];
      for (const r of retrieved) {
        for (let p = r.page; p <= r.pageEnd && covered.length < k; p++)
          covered.push({ document: r.document, page: p });
        if (covered.length >= k) break;
      }
      row[`recall@${k}pages`] =
        c.expected.sources.filter((e) =>
          covered.some(
            (v) => v.document === e.document && (e.page === undefined || v.page === e.page),
          ),
        ).length / c.expected.sources.length;
    }
    // Tolerant of the draft labels: a hit counts when it covers the marked page or a neighbour.
    for (const k of [3, 10])
      row[`recall@${k}±1`] =
        c.expected.sources.filter((e) =>
          retrieved
            .slice(0, k)
            .some(
              (r) =>
                r.document === e.document &&
                (e.page === undefined || (r.page <= e.page + 1 && r.pageEnd >= e.page - 1)),
            ),
        ).length / c.expected.sources.length;
    const expected = c.expected.sources[0];
    const docRank = hits.findIndex((h) => h.doc === expected?.document);
    row['docRank'] = docRank < 0 ? null : docRank + 1;
    // The first expected document among the first k distinct documents.
    const distinct = [...new Set(hits.map((h) => h.doc))];
    const at = distinct.indexOf(expected?.document ?? '');
    row['document-hit@1'] = at === 0 ? 1 : 0;
    row['document-hit@3'] = at >= 0 && at < 3 ? 1 : 0;
    row['pagesPerHit@10'] =
      hits.slice(0, 10).reduce((n, h) => n + h.pageTo - h.pageFrom + 1, 0) /
      Math.min(10, hits.length);
    // Variants of an any-page case keep their best value per metric (the lowest rank for docRank).
    const id = baseId(c.id);
    const earlier = perCase[id];
    perCase[id] = earlier
      ? Object.fromEntries(
          Object.entries(row).map(([k, v]) => {
            const e = earlier[k];
            if (v === null || v === undefined) return [k, e ?? null];
            if (e === null || e === undefined) return [k, v];
            return [k, k === 'docRank' ? Math.min(e, v) : Math.max(e, v)];
          }),
        )
      : row;
    if (!earlier || (row['recall@10'] ?? 0) > (earlier['recall@10'] ?? 0))
      top10[id] = hits.slice(0, 10).map((h) => `${h.doc}#${h.pageFrom}-${h.pageTo}`);
  }
  const mean = (metric: string) => {
    const values = Object.values(perCase)
      .map((r) => r[metric])
      .filter((v): v is number => v !== null && v !== undefined);
    return values.reduce((a, b) => a + b, 0) / values.length;
  };
  const lengths = chunks.map((c) => c.text.length).sort((a, b) => a - b);
  result[entry] = {
    chunks: chunks.length,
    medianChars: lengths[Math.floor(lengths.length / 2)],
    tokens: Math.round(tokens),
    'recall@10': mean('recall@10'),
    'recall@1': mean('recall@1'),
    'recall@3': mean('recall@3'),
    'recall@5': mean('recall@5'),
    'recall@3pages': mean('recall@3pages'),
    'recall@10pages': mean('recall@10pages'),
    'recall@3±1': mean('recall@3±1'),
    'recall@10±1': mean('recall@10±1'),
    'document-hit@1': mean('document-hit@1'),
    'document-hit@3': mean('document-hit@3'),
    'document-recall@10': mean('document-recall@10'),
    'mrr@10': mean('mrr@10'),
    'pagesPerHit@10': mean('pagesPerHit@10'),
    perCase,
    top10,
  };
  console.log(
    `${entry}: recall@1 ${mean('recall@1').toFixed(3)}, recall@3 ${mean('recall@3').toFixed(3)}, recall@10 ${mean('recall@10').toFixed(3)}, recall@10pages ${mean('recall@10pages').toFixed(3)}, recall@10±1 ${mean('recall@10±1').toFixed(3)}, document-hit@1 ${mean('document-hit@1').toFixed(3)}, document-recall@10 ${mean('document-recall@10').toFixed(3)}, mrr@10 ${mean('mrr@10').toFixed(3)}, pages/hit ${mean('pagesPerHit@10').toFixed(2)}, ${chunks.length} chunks, ${Math.round(tokens)} tokens`,
  );
}
writeFileSync(
  join(
    dataDir,
    `scores-${[...splits].join('+')}${hybrid ? (textWithContext ? '-hybrid-ctx' : '-hybrid') : ''}${process.env.SUFFIX ?? ''}.json`,
  ),
  `${JSON.stringify({ model, hybrid, cases: listed.map((c) => c.id), left: left.map((c) => c.id), result }, null, 1)}\n`,
);

if (dump && process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(dump));
await client?.end();
