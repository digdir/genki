/**
 * Reranks each case's 50 candidates with Cohere Rerank on Foundry (the account in .env.local, its
 * `providers/cohere/v2/rerank` route), one call per case with all 50 texts as embedded. Counts the
 * search units Cohere bills.
 *
 *   npx tsx benchmarks/chunking/rerank_cohere.ts <data dir> <candidates.json> <out.json> <deployment> <entry>...
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const envFile = join(import.meta.dirname, '..', '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const [dataDir, candFile, outFile, deployment, ...entries] = process.argv.slice(2);
if (!dataDir || !candFile || !outFile || !deployment)
  throw new Error('usage: rerank_cohere.ts <data> <candidates> <out> <deployment> <entry>...');
const account = new URL(process.env.FOUNDRY_OPENAI_BASE_URL ?? '').hostname.split('.')[0];
const url = `https://${account}.services.ai.azure.com/providers/cohere/v2/rerank`;
const key = process.env.FOUNDRY_OPENAI_KEY ?? '';

const cases = new Map(
  (
    parse(
      readFileSync(process.env.TESTSET ?? 'packages/eval/testsets/ka-kudos-draft.yaml', 'utf8'),
    ) as { spec: { cases: { id: string; input: string }[] } }
  ).spec.cases.map((c) => [c.id, c.input]),
);
const candidates = JSON.parse(readFileSync(candFile, 'utf8')) as Record<
  string,
  Record<string, number[]>
>;
const result = (existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : {}) as Record<
  string,
  Record<string, number[]>
>;
let units = 0;
let ms = 0;
let calls = 0;

for (const entry of entries) {
  const lines = readFileSync(join(dataDir, 'chunks', `${entry}.jsonl`), 'utf8').split('\n');
  result[entry] ??= {};
  for (const [caseId, cand] of Object.entries(candidates[entry] ?? {})) {
    if (result[entry][caseId]) continue;
    const documents = cand.map((k) => {
      const c = JSON.parse(lines[k] as string) as { text: string; embed?: string };
      return c.embed ?? c.text;
    });
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: deployment,
          query: cases.get(caseId),
          documents,
          top_n: documents.length,
        }),
      });
      if ((response.status === 429 || response.status >= 500) && attempt < 8) {
        await response.body?.cancel();
        await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      const body = (await response.json()) as {
        results: { index: number; relevance_score: number }[];
        meta?: { billed_units?: { search_units?: number } };
      };
      ms += Date.now() - started;
      calls += 1;
      units += body.meta?.billed_units?.search_units ?? 0;
      result[entry][caseId] = body.results.map((r) => cand[r.index] as number);
      break;
    }
    writeFileSync(outFile, JSON.stringify(result));
  }
  console.log(
    `${deployment} ${entry}: done; ${units} search units so far; ${calls ? Math.round(ms / calls) : 0} ms per call`,
  );
}
