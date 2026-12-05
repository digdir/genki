/**
 * Writes a natural version of each checked question: the same fact and answer, in everyday words, as a
 * user who does not know which report holds it would ask. It must pass:
 *   agree:     a second model (another family), from the page alone, gives the same answer (a judge decides);
 *   no leak:   no run of 6 or more words shared with the page (title and owner words aside), no answer;
 *   natural:   no report title, no reference numbers (case, proposition or report numbers), and no
 *              "<report type> for <year>" phrase.
 * Up to 2 tries per question; a question with no natural version that passes keeps only its specific form.
 *
 *   npx tsx --conditions=source benchmarks/chunking/natural.ts <questions.json> <docling root> <out.json>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doclingPages } from '../../packages/ingest/src/docling-pages.ts';
import { readDoclingOutput } from '../../packages/ingest/src/docling-output.ts';

const envFile = join(import.meta.dirname, '..', '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const [inFile, root, out] = process.argv.slice(2);
if (!inFile || !root || !out)
  throw new Error('usage: natural.ts <questions.json> <root> <out.json>');
const openai = {
  base: process.env.FOUNDRY_OPENAI_BASE_URL?.replace(/\/$/, ''),
  key: process.env.FOUNDRY_OPENAI_KEY,
};
const claude = {
  base: process.env.FOUNDRY_CLAUDE_BASE_URL?.replace(/\/$/, ''),
  key: process.env.FOUNDRY_CLAUDE_KEY,
};
const usage: Record<string, { input: number; output: number }> = {};
const count = (m: string, i: number, o: number) => {
  const u = (usage[m] ??= { input: 0, output: 0 });
  u.input += i;
  u.output += o;
};
const retrying = async (call: () => Promise<Response>) => {
  for (let attempt = 0; ; attempt++) {
    const r = await call();
    if ((r.status === 429 || r.status >= 500) && attempt < 8) {
      await r.body?.cancel();
      await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
      continue;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }
};
const chat = async (model: string, system: string, user: string) => {
  const j = (await retrying(() =>
    fetch(`${openai.base}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${openai.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    }),
  )) as {
    choices: { message: { content: string } }[];
    usage: { prompt_tokens: number; completion_tokens: number };
  };
  count(model, j.usage.prompt_tokens, j.usage.completion_tokens);
  return JSON.parse(j.choices[0]?.message.content ?? '{}') as Record<string, unknown>;
};
const messages = async (model: string, system: string, user: string) => {
  const j = (await retrying(() =>
    fetch(`${claude.base}/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': claude.key ?? '',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: 600,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    }),
  )) as { content: { text?: string }[]; usage: { input_tokens: number; output_tokens: number } };
  count(model, j.usage.input_tokens, j.usage.output_tokens);
  const m = /\{[\s\S]*\}/.exec(j.content.map((c) => c.text ?? '').join(''));
  return (m ? JSON.parse(m[0]) : {}) as Record<string, unknown>;
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[|#*_`>]/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const words = (s: string) =>
  norm(s)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(' ')
    .filter(Boolean);
const longestShared = (a: string[], b: string[]) => {
  let best = 0;
  for (let k = 1; k <= Math.min(a.length, 12); k++) {
    const grams = new Set<string>();
    for (let i = 0; i + k <= b.length; i++) grams.add(b.slice(i, i + k).join(' '));
    if (
      [...Array(Math.max(0, a.length - k + 1)).keys()].some((i) =>
        grams.has(a.slice(i, i + k).join(' ')),
      )
    )
      best = k;
    else break;
  }
  return best;
};

const rewriteSystem = `Du skriver om et testspørsmål til et naturlig spørsmål, slik en saksbehandler som ikke vet hvilket dokument som har svaret, ville stilt det til en assistent som søker i Kudos (rapporter fra norsk forvaltning).
Regler:
- Samme faktum og samme svar som det opprinnelige spørsmålet.
- Hverdagslige ord. Nevn virksomheten eller temaet slik folk flest ville sagt det.
- Ikke nevn dokumentets tittel eller type med år ("årsrapporten for 2016", "tildelingsbrevet for 2025"), ikke saksnummer, proposisjonsnummer eller rapportnummer, ikke sidetall.
- Ta med et år bare hvis svaret avhenger av året (et tall for et bestemt år, en frist), og da som "i 2016", ikke som dokumentnavn.
- Ikke kopier formuleringer fra siden, og ikke ta med svaret.
Svar bare med JSON: {"question": "..."}`;
const checkSystem = `Du får en side fra et dokument i Kudos og et spørsmål. Svar på spørsmålet bare ut fra siden. Hvis siden ikke svarer, si det.
Svar bare med JSON: {"answer": "<kort svar eller 'ikke på siden'>"}`;
const judgeSystem = `Du sammenligner to korte svar på samme spørsmål. Svar "yes" hvis de sier det samme om saken (samme tall, dato, navn eller innhold; ulik ordlyd er greit), ellers "no".
Svar bare med JSON: {"same": "yes" | "no"}`;

interface Q {
  source: {
    uuid: string;
    title: string;
    type: string;
    owner: string;
    year: number | null;
    stratum: string;
  };
  draftedFrom: number;
  question: string;
  answer: string;
  quote: string;
  natural?: string;
  naturalRejected?: string[];
}
const data = JSON.parse(readFileSync(inFile, 'utf8')) as { cases: Q[] };
const prior = existsSync(out)
  ? (JSON.parse(readFileSync(out, 'utf8')) as { cases: Q[] })
  : undefined;
if (prior)
  for (const c of data.cases)
    Object.assign(
      c,
      prior.cases.find((p) => p.source.uuid === c.source.uuid && p.question === c.question) ?? {},
    );

const pagesOf = new Map<string, string[]>();
const pageOf = (c: Q) => {
  const sha =
    (
      JSON.parse(readFileSync('benchmarks/chunking/questions-sources.json', 'utf8')) as {
        documents: { uuid: string; file: { sha256: string } }[];
      }
    ).documents.find((d) => d.uuid === c.source.uuid)?.file.sha256 ?? '';
  if (!pagesOf.has(sha))
    pagesOf.set(
      sha,
      doclingPages(
        readDoclingOutput(
          readFileSync(join(root, 'docling', sha.slice(0, 2), sha, 'docling.json')),
        ),
      ),
    );
  return pagesOf.get(sha)?.[c.draftedFrom - 1] ?? '';
};

const titleWords = (t: string) => words(t).filter((w) => w.length >= 4);
const one = async (c: Q) => {
  if (c.natural || (c.naturalRejected?.length ?? 0) >= 2) return;
  const page = pageOf(c);
  for (let attempt = c.naturalRejected?.length ?? 0; attempt < 2; attempt++) {
    const r = await chat(
      'gpt-5.5',
      rewriteSystem,
      `Dokument: ${c.source.title} (${c.source.type}, ${c.source.owner}, ${c.source.year ?? 'uten år'})\nOpprinnelig spørsmål: ${c.question}\nSvar: ${c.answer}\nUtdrag fra siden: ${c.quote}${attempt ? '\n\nForrige forsøk ble avvist; skriv det enda mer naturlig og uten detaljer fra dokumentets tittel.' : ''}`,
    );
    const q = typeof r.question === 'string' ? r.question : '';
    const reject = (why: string) => (c.naturalRejected ??= []).push(`${why}: ${q}`);
    const nq = norm(q);
    const tw = titleWords(c.source.title);
    const titleRun = longestShared(words(q), words(c.source.title));
    if (!q) {
      reject('no question');
      continue;
    }
    if (/\b\d+\s*\/\s*\d+\b|prop\.\s*\d|meld\.\s*st|nou\s*\d{4}|rapport\s*(nr|nummer)/i.test(q)) {
      reject('reference number');
      continue;
    }
    if (tw.length >= 3 && titleRun >= Math.min(5, tw.length)) {
      reject('report title');
      continue;
    }
    if (
      /(årsrapport|tildelingsbrev|statusrapport|evaluering|proposisjon|melding|instruks|rapport)\w*\s+(for|fra)\s+\d{4}/i.test(
        q,
      )
    ) {
      reject('report type with year');
      continue;
    }
    const nameWords = new Set(words(`${c.source.title} ${c.source.owner}`));
    if (
      longestShared(
        words(q).filter((w) => !nameWords.has(w)),
        words(page).filter((w) => !nameWords.has(w)),
      ) >= 6
    ) {
      reject('copies the page');
      continue;
    }
    if (norm(c.answer).length >= 4 && nq.includes(norm(c.answer))) {
      reject('holds the answer');
      continue;
    }
    const second = await messages(
      'claude-sonnet-5-5',
      checkSystem,
      `Side:\n\n${page.slice(0, 12000)}\n\nSpørsmål: ${q}`,
    );
    const verdict = await chat(
      'gpt-5.4-mini',
      judgeSystem,
      `Spørsmål: ${q}\nSvar A: ${c.answer}\nSvar B: ${String(second.answer ?? '')}`,
    );
    if (verdict.same !== 'yes') {
      reject(`second model disagrees ("${String(second.answer ?? '').slice(0, 80)}")`);
      continue;
    }
    c.natural = q;
    return;
  }
};
const queue = [...data.cases];
const work = async () => {
  for (;;) {
    const c = queue.shift();
    if (!c) return;
    try {
      await one(c);
    } catch (e) {
      (c.naturalRejected ??= []).push(
        `error: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`,
      );
    }
    writeFileSync(out, JSON.stringify({ ...data, usage }, null, 1));
  }
};
await Promise.all(Array.from({ length: 6 }, work));
const kept = data.cases.filter((c) => c.natural).length;
console.log(`natural versions: ${kept} of ${data.cases.length}`);
const reasons = new Map<string, number>();
for (const c of data.cases)
  for (const r of c.naturalRejected ?? [])
    reasons.set(r.split(':')[0] ?? '', (reasons.get(r.split(':')[0] ?? '') ?? 0) + 1);
console.log('rejected tries:', Object.fromEntries(reasons), 'tokens:', usage);
