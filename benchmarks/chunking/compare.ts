/**
 * The paired difference of each entry to a baseline in a scores file, per case, with a 95 % bootstrap
 * interval (10,000 resamples of the cases, fixed seed), and the full-Kudos embedding estimate.
 *
 *   npx tsx benchmarks/chunking/compare.ts <scores.json> <baseline entry> [full-Kudos page chunks]
 *
 * The estimate scales an entry's tokens on the sample by (full-Kudos page chunks / the baseline's
 * chunks on the sample): the sample stands for that share of Kudos.
 */
import { readFileSync } from 'node:fs';

const [file, baseline, fullArg] = process.argv.slice(2);
if (!file || !baseline) throw new Error('usage: compare.ts <scores.json> <baseline> [full chunks]');
const full = Number(fullArg ?? 3_500_000);
/** text-embedding-3-small in apps/api/config/local/prices.yaml: kroner per input token. */
const krPerToken = 0.0000002;

interface Entry {
  chunks: number;
  medianChars: number;
  tokens: number;
  'pagesPerHit@10': number;
  perCase: Record<string, Record<string, number | null>>;
}
const scores = JSON.parse(readFileSync(file, 'utf8')) as { result: Record<string, Entry> };
const base = scores.result[baseline];
if (!base) throw new Error(`no entry ${baseline}`);
const scale = full / base.chunks;

let state = 20261201;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const interval = (diffs: number[]) => {
  const means: number[] = [];
  for (let r = 0; r < 10_000; r++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++)
      sum += diffs[Math.floor(random() * diffs.length)] as number;
    means.push(sum / diffs.length);
  }
  means.sort((a, b) => a - b);
  return [means[249] as number, means[9749] as number];
};

const pct = (v: number) => `${(v * 100).toFixed(1)}`;
const metrics = (
  process.env.METRICS ?? 'recall@1,recall@3,recall@10,document-hit@1,document-recall@10'
).split(',');
const ids = Object.keys(base.perCase);
const n = ids.length;
console.log(
  `${n} cases; full-Kudos scale ${scale.toFixed(1)} (${full} / ${base.chunks} page chunks on the sample)\n`,
);

console.log(
  '| Chunking | Chunks | Median chars | Pages per hit (top 10) | Tokens on sample | Full Kudos: tokens, kr |',
);
console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const [name, e] of Object.entries(scores.result)) {
  const fullTokens = e.tokens * scale;
  console.log(
    `| ${name} | ${e.chunks} | ${e.medianChars} | ${e['pagesPerHit@10'].toFixed(2)} | ${(e.tokens / 1e6).toFixed(1)} M | ${(fullTokens / 1e9).toFixed(2)} B, ${Math.round(fullTokens * krPerToken)} kr |`,
  );
}
for (const m of metrics) {
  console.log(
    `\n${m} (percent; difference to ${baseline} per case, 95 % bootstrap interval; MDE: the smallest true difference this many cases finds 80 % of the time, from the observed spread)\n`,
  );
  console.log(`| Chunking | ${m} | Difference | Interval | MDE |`);
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const [name, e] of Object.entries(scores.result)) {
    const values = ids.map((id) => e.perCase[id]?.[m] ?? 0);
    const mean = values.reduce((a, b) => a + b, 0) / n;
    if (name === baseline) {
      console.log(`| ${name} | ${pct(mean)} | | | |`);
      continue;
    }
    const diffs = ids.map((id) => (e.perCase[id]?.[m] ?? 0) - (base.perCase[id]?.[m] ?? 0));
    const d = diffs.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(diffs.reduce((a, b) => a + (b - d) ** 2, 0) / (n - 1));
    const [lo, hi] = interval(diffs);
    console.log(
      `| ${name} | ${pct(mean)} | ${d >= 0 ? '+' : ''}${pct(d)} | [${pct(lo)}, ${pct(hi)}] | ${sd === 0 ? 'n/a (no case differs)' : pct((2.8 * sd) / Math.sqrt(n))} |`,
    );
  }
}
