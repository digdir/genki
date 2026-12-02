/**
 * Extends the frozen sample with other years of the test documents' own series (same first owner and
 * type), the near-duplicates that make Kudos hard, up to `target` documents. The first sample's
 * documents are kept as they are; each series gives at most `perSeries` new documents, seeded.
 *
 *   npx tsx --conditions=source benchmarks/chunking/extend.ts <docling root> <sample.json> <out.json> [target] [per series]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kudosClient, kudosProd, type KudosDocument } from '../../packages/ingest/src/kudos.ts';

const [root, sampleFile, out, targetArg] = process.argv.slice(2);
if (!root || !sampleFile || !out)
  throw new Error('usage: extend.ts <root> <sample.json> <out.json> [target]');
const target = Number(targetArg ?? 600);
const perSeries = Number(process.argv[6] ?? 10);
const seed = 20261202;

let state = seed;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const shuffle = <T>(items: T[]) => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
};
const doclingPath = (sha: string) => join(root, 'docling', sha.slice(0, 2), sha, 'docling.json');

interface Picked {
  uuid: string;
  role: string;
  title: string;
  type: string;
  owner: string;
  year: number | null;
  file: { uuid: string; url: string; sha256: string; size: number | null; pages: number | null };
}
const sample = JSON.parse(readFileSync(sampleFile, 'utf8')) as {
  seed: number;
  documents: Picked[];
};
const taken = new Set(sample.documents.map((d) => d.uuid));
const client = kudosClient({ profile: kudosProd });
const unwrap = (d: KudosDocument) => ((d as { data?: KudosDocument }).data ?? d) as KudosDocument;

const series = [
  ...new Map(
    sample.documents
      .filter((d) => d.role === 'test' && d.owner && d.type)
      .map((d) => [`${d.owner}|${d.type}`, d]),
  ).values(),
];
const added: Picked[] = [];
for (const s of shuffle(series)) {
  if (sample.documents.length + added.length >= target) break;
  const listed: KudosDocument[] = [];
  for (let page = 1; page <= 3; page++) {
    const result = await client.page(page, { type: s.type, actorName: s.owner });
    listed.push(...result.data.map(unwrap));
    if (result.meta.last_page <= page) break;
  }
  let got = 0;
  for (const candidate of shuffle(listed)) {
    if (got >= perSeries || sample.documents.length + added.length >= target) break;
    if (!candidate.uuid || taken.has(candidate.uuid)) continue;
    const doc = unwrap(await client.document(candidate.uuid));
    // Same series: the same first owner, not only a document that names it as recipient.
    if ((doc.owners?.[0] as { name?: string } | undefined)?.name !== s.owner) continue;
    const file = (doc.files ?? [])
      .filter((f) => f.sha256 && f.url && existsSync(doclingPath(f.sha256)))
      .sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0];
    if (!file?.sha256 || !file.url || !doc.uuid) continue;
    taken.add(doc.uuid);
    got += 1;
    added.push({
      uuid: doc.uuid,
      role: 'series-wide',
      title: String(doc.title ?? ''),
      type: String(doc.type ?? ''),
      owner: s.owner,
      year:
        (doc.concerned_year_to as number | undefined) ??
        (doc.concerned_year_from as number | undefined) ??
        null,
      file: {
        uuid: String(file.uuid ?? ''),
        url: file.url,
        sha256: file.sha256,
        size: file.size ?? null,
        pages: file.pages ?? null,
      },
    });
  }
  console.log(`${s.owner} / ${s.type}: ${got} added (${listed.length} listed)`);
}
const documents = [...sample.documents, ...added];
writeFileSync(
  out,
  `${JSON.stringify({ seed: sample.seed, extendSeed: seed, made: new Date().toISOString(), documents }, null, 2)}\n`,
);
console.log(
  `sample: ${documents.length} documents (${added.length} added), ${documents.reduce((n, d) => n + (d.file.pages ?? 0), 0)} pages`,
);
