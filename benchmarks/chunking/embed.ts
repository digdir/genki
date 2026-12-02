/**
 * Embeds the texts of the named chunkings and the test set's questions with one model, into a SQLite
 * cache keyed by the text's sha256, so a text shared by two chunkings is embedded once. Token counts
 * come from the API's usage, shared over a request's texts by their length.
 *
 *   npx tsx --conditions=source benchmarks/chunking/embed.ts <data dir> <model deployment> <chunking>...
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashOf, inputOf, openCache } from './embed-cache.ts';
import { parse } from 'yaml';

const envFile = join(import.meta.dirname, '..', '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const [dataDir, model, ...names] = process.argv.slice(2);
// `<deployment>@<dimensions>` asks the API for shortened vectors; the cache is named by the whole label.
const [deployment, dimensions] = (model ?? '').split('@') as [string, string | undefined];
if (!dataDir || !model) throw new Error('usage: embed.ts <data dir> <model> <chunking>...');
const base = process.env.FOUNDRY_OPENAI_BASE_URL?.replace(/\/$/, '');
const key = process.env.FOUNDRY_OPENAI_KEY;
if (!base || !key) throw new Error('set FOUNDRY_OPENAI_BASE_URL and FOUNDRY_OPENAI_KEY');

const db = openCache(dataDir, model);
const has = db.prepare('select 1 from v where h = ?');
const put = db.prepare('insert or replace into v (h, tokens, vec) values (?, ?, ?)');

const texts = new Map<string, string>();
for (const name of names)
  for (const line of readFileSync(join(dataDir, 'chunks', `${name}.jsonl`), 'utf8').split('\n')) {
    if (!line) continue;
    const c = JSON.parse(line) as { text: string; embed?: string };
    const t = inputOf(c.embed ?? c.text);
    texts.set(hashOf(t), t);
  }
const testSet = parse(
  readFileSync(process.env.TESTSET ?? 'packages/eval/testsets/ka-kudos-draft.yaml', 'utf8'),
) as {
  spec: { cases: { input: string }[] };
};
for (const c of testSet.spec.cases) texts.set(hashOf(c.input), c.input);

const encoder = new TextEncoder();
const todo = [...texts].filter(([h]) => !has.get(h));
console.log(`${texts.size} texts, ${todo.length} to embed with ${model}`);

const batches: [string, string][][] = [];
for (let at = 0; at < todo.length;) {
  const batch: [string, string][] = [];
  let bytes = 0;
  while (at < todo.length && batch.length < 64) {
    const size = encoder.encode((todo[at] as [string, string])[1]).length;
    if (batch.length && bytes + size > 200_000) break;
    batch.push(todo[at] as [string, string]);
    bytes += size;
    at += 1;
  }
  batches.push(batch);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let done = 0;
let tokens = 0;
const work = async () => {
  for (;;) {
    const batch = batches.shift();
    if (!batch) return;
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${base}/embeddings`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: deployment,
          input: batch.map(([, t]) => t),
          encoding_format: 'float',
          ...(dimensions ? { dimensions: Number(dimensions) } : {}),
        }),
      });
      if (response.status === 429 || response.status >= 500) {
        const wait = Number(response.headers.get('retry-after') ?? 0) * 1000 || 2000 * 2 ** attempt;
        await response.body?.cancel();
        if (attempt > 20) throw new Error(`gave up after ${attempt} retries: ${response.status}`);
        await sleep(Math.min(wait, 60_000));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      const body = (await response.json()) as {
        data: { index: number; embedding: number[] }[];
        usage: { prompt_tokens: number };
      };
      const chars = batch.reduce((n, [, t]) => n + t.length, 0) || 1;
      for (const item of body.data) {
        const [h, t] = batch[item.index] as [string, string];
        const share = (body.usage.prompt_tokens * t.length) / chars;
        put.run(h, share, Buffer.from(new Float32Array(item.embedding).buffer));
      }
      tokens += body.usage.prompt_tokens;
      done += batch.length;
      break;
    }
    if (done % 5000 < 64) console.log(`${done} of ${todo.length}, ${tokens} tokens`);
  }
};
await Promise.all(Array.from({ length: Number(process.env.EMBED_CONCURRENCY ?? 6) }, work));
console.log(`embedded ${done} texts, ${tokens} tokens`);
