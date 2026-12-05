/**
 * Draws the documents new test questions are written from: `n` documents from the whole Kudos listing,
 * spread over document type and era in proportion to the listing's document counts (largest
 * remainder), seeded. A document is taken only if one of its PDFs has a Docling output in the local
 * export and it is not in the given sample, so its questions never come from the documents the
 * earlier rounds were chosen on.
 *
 *   npx tsx benchmarks/chunking/draw.ts <kudos-listing.jsonl> <docling root> <sample.json> <out.json> [n]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [listingFile, root, sampleFile, out, nArg] = process.argv.slice(2);
if (!listingFile || !root || !sampleFile || !out)
  throw new Error('usage: draw.ts <listing> <root> <sample> <out> [n]');
const n = Number(nArg ?? 150);
const seed = 20261203;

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

interface Listed {
  uuid: string;
  type?: string;
  title?: string;
  publish_date?: string;
  concerned_year_from?: number;
  concerned_year_to?: number;
  owners?: { name?: string }[];
  files?: {
    uuid?: string;
    url?: string;
    sha256?: string;
    size?: number;
    pages?: number;
    mimetype?: string;
  }[];
}
const doclingPath = (sha: string) => join(root, 'docling', sha.slice(0, 2), sha, 'docling.json');
const yearOf = (d: Listed) =>
  d.concerned_year_to ??
  d.concerned_year_from ??
  (d.publish_date ? Number(d.publish_date.slice(0, 4)) : undefined);
const eraOf = (y: number | undefined) =>
  y === undefined
    ? 'unknown'
    : y < 2000
      ? 'before 2000'
      : y < 2010
        ? '2000-2009'
        : y < 2020
          ? '2010-2019'
          : '2020 on';

const listing = readFileSync(listingFile, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Listed);
const sample = JSON.parse(readFileSync(sampleFile, 'utf8')) as { documents: { uuid: string }[] };
const taken = new Set(sample.documents.map((d) => d.uuid));

// Strata over the whole listing; quotas by largest remainder.
const strata = new Map<string, Listed[]>();
for (const d of listing) {
  const key = `${d.type ?? 'unknown'} | ${eraOf(yearOf(d))}`;
  strata.set(key, [...(strata.get(key) ?? []), d]);
}
const exact = [...strata].map(([key, docs]) => ({
  key,
  docs,
  quota: (n * docs.length) / listing.length,
}));
for (const s of exact) (s as { take?: number }).take = Math.floor(s.quota);
let left = n - exact.reduce((sum, s) => sum + ((s as { take?: number }).take ?? 0), 0);
for (const s of [...exact].sort((a, b) => (b.quota % 1) - (a.quota % 1))) {
  if (left <= 0) break;
  (s as { take?: number }).take = ((s as { take?: number }).take ?? 0) + 1;
  left -= 1;
}

const drawn: unknown[] = [];
const short: string[] = [];
for (const s of exact.sort((a, b) => a.key.localeCompare(b.key))) {
  const take = (s as { take?: number }).take ?? 0;
  let got = 0;
  for (const d of shuffle(s.docs)) {
    if (got >= take) break;
    if (taken.has(d.uuid)) continue;
    const file = (d.files ?? [])
      .filter((f) => f.sha256 && f.url && (f.pages ?? 0) >= 2 && existsSync(doclingPath(f.sha256)))
      .sort((a, b) => Number(b.size ?? 0) - Number(a.size ?? 0))[0];
    if (!file?.sha256 || !file.url) continue;
    taken.add(d.uuid);
    got += 1;
    drawn.push({
      uuid: d.uuid,
      role: 'question-source',
      stratum: s.key,
      title: d.title ?? '',
      type: d.type ?? '',
      owner: d.owners?.[0]?.name ?? '',
      year: yearOf(d) ?? null,
      file: {
        uuid: file.uuid ?? '',
        url: file.url,
        sha256: file.sha256,
        size: file.size ?? null,
        pages: file.pages ?? null,
      },
    });
  }
  if (got < take) short.push(`${s.key}: ${got} of ${take}`);
}
writeFileSync(
  out,
  `${JSON.stringify({ seed, listing: `${listing.length} documents`, made: new Date().toISOString(), short, documents: drawn }, null, 2)}\n`,
);
console.log(
  `drew ${drawn.length} of ${n} from ${listing.length} listed documents in ${strata.size} strata; short: ${short.join('; ') || 'none'}`,
);
const byEra = new Map<string, number>();
for (const d of drawn as { stratum: string }[])
  byEra.set(d.stratum.split(' | ')[1] ?? '', (byEra.get(d.stratum.split(' | ')[1] ?? '') ?? 0) + 1);
console.log('by era:', Object.fromEntries(byEra));
