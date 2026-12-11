/**
 * Builds the frozen chunking sample: every document of the Kudos test set, plus distractors to 200,
 * half from the same series (same owner and type, another year) and the rest random, with a fixed
 * seed. Only documents whose PDF has a Docling output in the local export are kept.
 *
 *   npx tsx --conditions=source benchmarks/chunking/sample.ts <docling export root> <out sample.json>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { kudosClient, kudosProd, type KudosDocument } from '../../packages/ingest/src/kudos.ts';

const [root, out] = process.argv.slice(2);
if (!root || !out) throw new Error('usage: sample.ts <docling export root> <out sample.json>');

const seed = 20261201;
const target = 200;

// mulberry32
let state = seed;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)] as T;

const doclingPath = (sha: string) => join(root, 'docling', sha.slice(0, 2), sha, 'docling.json');

interface Picked {
  uuid: string;
  role: 'test' | 'series' | 'random';
  title: string;
  type: string;
  owner: string;
  year: number | null;
  file: { uuid: string; url: string; sha256: string; size: number | null; pages: number | null };
}

const client = kudosClient({ profile: kudosProd });
const unwrap = (d: KudosDocument) => ((d as { data?: KudosDocument }).data ?? d) as KudosDocument;

/** The PDF file of a document that has a Docling output, the largest when several have one. */
const pdfWithDocling = (doc: KudosDocument) =>
  (doc.files ?? [])
    .filter((f) => f.sha256 && f.url && existsSync(doclingPath(f.sha256)))
    .sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0];

const toPicked = (doc: KudosDocument, role: Picked['role'], sha?: string): Picked | undefined => {
  const file = sha
    ? (doc.files ?? []).find((f) => f.sha256 === sha && existsSync(doclingPath(sha)))
    : pdfWithDocling(doc);
  if (!file?.sha256 || !file.url || !doc.uuid) return undefined;
  return {
    uuid: doc.uuid,
    role,
    title: String(doc.title ?? ''),
    type: String(doc.type ?? ''),
    owner: String((doc.owners?.[0] as { name?: string } | undefined)?.name ?? ''),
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
  };
};

const testSet = parse(readFileSync('packages/eval/testsets/ka-kudos-draft.yaml', 'utf8')) as {
  spec: { cases: { expected: { sources: { document: string }[] } }[] };
};
const testUuids = [
  ...new Set(
    testSet.spec.cases.flatMap((c) =>
      c.expected.sources.flatMap((s) =>
        s.document.startsWith('kudos:') ? [s.document.slice('kudos:'.length)] : [],
      ),
    ),
  ),
];

const picked: Picked[] = [];
const missing: string[] = [];
const testDocs: KudosDocument[] = [];
for (const uuid of testUuids) {
  const doc = unwrap(await client.document(uuid));
  testDocs.push(doc);
  const p = toPicked(doc, 'test');
  if (p) picked.push(p);
  else missing.push(uuid);
}
console.log(`test documents: ${picked.length} with a Docling output, ${missing.length} without`);

const taken = new Set(picked.map((p) => p.uuid));
const seriesWanted = Math.floor((target - picked.length) / 2);
// One same-series distractor per test document, in a seeded order, until half the distractors.
const order = [...testDocs].sort(() => random() - 0.5);
for (const doc of order) {
  if (picked.filter((p) => p.role === 'series').length >= seriesWanted) break;
  const owner = (doc.owners?.[0] as { name?: string } | undefined)?.name;
  if (!owner || !doc.type) continue;
  const page = await client.page(1, { type: String(doc.type), actorName: owner });
  const candidates = page.data
    .map(unwrap)
    .filter((d) => d.uuid && !taken.has(d.uuid))
    .sort(() => random() - 0.5);
  for (const candidate of candidates) {
    const full = unwrap(await client.document(String(candidate.uuid)));
    const p = toPicked(full, 'series');
    if (p) {
      picked.push(p);
      taken.add(p.uuid);
      break;
    }
  }
}

// Random distractors: a seeded page of the whole listing, a seeded document on it.
const first = await client.page(1);
const lastPage = first.meta.last_page;
let tries = 0;
while (picked.length < target && tries < 1000) {
  tries += 1;
  const page = await client.page(1 + Math.floor(random() * lastPage));
  const candidate = unwrap(pick(page.data));
  if (!candidate.uuid || taken.has(candidate.uuid)) continue;
  const full = unwrap(await client.document(String(candidate.uuid)));
  const p = toPicked(full, 'random');
  if (p) {
    picked.push(p);
    taken.add(p.uuid);
  }
}

writeFileSync(
  out,
  `${JSON.stringify({ seed, made: new Date().toISOString(), missingTestDocuments: missing, documents: picked }, null, 2)}\n`,
);
const by = (role: string) => picked.filter((p) => p.role === role).length;
console.log(
  `sample: ${picked.length} documents (${by('test')} test, ${by('series')} series, ${by('random')} random), ${picked.reduce((n, p) => n + (p.file.pages ?? 0), 0)} pages`,
);
