/**
 * Reranks each case's 50 candidates with a chat model on Foundry (pointwise grading in one call): the
 * model grades every passage 0 to 3 for how well it answers the question, and the passages are ordered
 * by grade, ties kept in the first search's order. Each passage is its embedded text cut at 2,000 characters.
 *
 *   npx tsx benchmarks/chunking/rerank_llm.ts <data dir> <candidates.json> <out.json> <deployment> <entry>...
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const envFile = join(import.meta.dirname, '..', '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const [dataDir, candFile, outFile, deployment, ...entries] = process.argv.slice(2);
if (!dataDir || !candFile || !outFile || !deployment)
  throw new Error('usage: rerank_llm.ts <data> <candidates> <out> <deployment> <entry>...');
const base = process.env.FOUNDRY_OPENAI_BASE_URL?.replace(/\/$/, '');
const key = process.env.FOUNDRY_OPENAI_KEY;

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
const usage = { input: 0, output: 0 };

const instructions = `Du vurderer søketreff fra offentlige rapporter (Kudos). For hvert avsnitt: gi en karakter for hvor godt det svarer på spørsmålet.
3 = avsnittet inneholder svaret. 2 = avsnittet handler om akkurat dette, men svaret står ikke helt. 1 = samme tema eller dokument, men ikke svaret. 0 = ikke relevant.
Svar bare med JSON: {"grades": [{"id": <nummer>, "grade": <0-3>}, ...]} med én karakter for hvert avsnitt.`;

const grade = async (question: string, passages: string[]) => {
  const body = passages.map((p, i) => `[${i + 1}]\n${p.slice(0, 2000)}`).join('\n\n');
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: deployment,
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: `Spørsmål: ${question}\n\nAvsnitt:\n\n${body}` },
        ],
      }),
    });
    if ((response.status === 429 || response.status >= 500) && attempt < 8) {
      await response.body?.cancel();
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const json = (await response.json()) as {
      choices: { message: { content: string } }[];
      usage: { prompt_tokens: number; completion_tokens: number };
    };
    usage.input += json.usage.prompt_tokens;
    usage.output += json.usage.completion_tokens;
    const grades = new Map<number, number>();
    try {
      for (const g of (
        JSON.parse(json.choices[0]?.message.content ?? '{}') as {
          grades?: { id: number; grade: number }[];
        }
      ).grades ?? [])
        grades.set(Number(g.id), Number(g.grade));
    } catch {
      // A reply that is not JSON grades nothing: the first search's order is kept.
    }
    return passages.map((_, i) => grades.get(i + 1) ?? 0);
  }
};

let missing = 0;
for (const entry of entries) {
  const lines = readFileSync(join(dataDir, 'chunks', `${entry}.jsonl`), 'utf8').split('\n');
  result[entry] ??= {};
  for (const [caseId, cand] of Object.entries(candidates[entry] ?? {})) {
    if (result[entry][caseId]) continue;
    const texts = cand.map((k) => {
      const c = JSON.parse(lines[k] as string) as { text: string; embed?: string };
      return c.embed ?? c.text;
    });
    const grades = await grade(cases.get(caseId) ?? '', texts);
    missing += grades.filter((g) => g === 0).length === grades.length ? 1 : 0;
    // Stable sort: equal grades keep the first search's order.
    result[entry][caseId] = cand
      .map((k, i) => ({ k, g: grades[i] ?? 0, i }))
      .sort((a, b) => b.g - a.g || a.i - b.i)
      .map((x) => x.k);
    writeFileSync(outFile, JSON.stringify(result));
  }
  console.log(
    `${entry}: done; tokens so far ${usage.input} in, ${usage.output} out; cases graded all 0: ${missing}`,
  );
}
