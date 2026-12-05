/**
 * Writes test questions from Kudos pages and keeps only those that pass five checks:
 *   1. quote:     the drafter's quote of the answer is on the page, word for word (whitespace and
 *                 table pipes aside);
 *   2. agree:     a second model from another family, given only the page and the question, gives an
 *                 answer a judge finds the same as the drafter's;
 *   3. no leak:   the question shares no run of 6 or more words with the page (the document's title and
 *                 owner aside), and does not contain the answer;
 *   4. named:     the question names the report's owner or title, and its year when the report has one;
 *   5. all pages: every page of the document holding the quote is an expected page.
 * One question per document: a seeded random page with at least 500 characters of text, up to 3 pages
 * tried. Drafts from the page text (docling-pages 1), the text the `pages` side indexes.
 *
 *   npx tsx --conditions=source benchmarks/chunking/gen.ts <sources.json> <docling root> <out.json>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doclingPages } from '../../packages/ingest/src/docling-pages.ts';
import { readDoclingOutput } from '../../packages/ingest/src/docling-output.ts';

const envFile = join(import.meta.dirname, '..', '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const [sourcesFile, root, out] = process.argv.slice(2);
if (!sourcesFile || !root || !out)
  throw new Error('usage: gen.ts <sources.json> <root> <out.json>');
const openai = {
  base: process.env.FOUNDRY_OPENAI_BASE_URL?.replace(/\/$/, ''),
  key: process.env.FOUNDRY_OPENAI_KEY,
};
const claude = {
  base: process.env.FOUNDRY_CLAUDE_BASE_URL?.replace(/\/$/, ''),
  key: process.env.FOUNDRY_CLAUDE_KEY,
};
const drafter = 'gpt-5.5';
const checker = 'claude-sonnet-5-5';
const judge = 'gpt-5.4-mini';

let state = 20261204;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const usage: Record<string, { input: number; output: number }> = {};
const count = (model: string, input: number, output: number) => {
  const u = (usage[model] ??= { input: 0, output: 0 });
  u.input += input;
  u.output += output;
};

const retrying = async (call: () => Promise<Response>) => {
  for (let attempt = 0; ; attempt++) {
    const response = await call();
    if ((response.status === 429 || response.status >= 500) && attempt < 8) {
      await response.body?.cancel();
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    return response.json();
  }
};

const chat = async (model: string, system: string, user: string, effort?: string) => {
  const json = (await retrying(() =>
    fetch(`${openai.base}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${openai.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        ...(effort ? { reasoning_effort: effort } : {}),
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
  count(model, json.usage.prompt_tokens, json.usage.completion_tokens);
  return JSON.parse(json.choices[0]?.message.content ?? '{}') as Record<string, unknown>;
};

const messages = async (model: string, system: string, user: string) => {
  const json = (await retrying(() =>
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
  )) as {
    content: { type: string; text?: string }[];
    usage: { input_tokens: number; output_tokens: number };
  };
  count(model, json.usage.input_tokens, json.usage.output_tokens);
  const text = json.content.map((c) => c.text ?? '').join('');
  const match = /\{[\s\S]*\}/.exec(text);
  return (match ? JSON.parse(match[0]) : {}) as Record<string, unknown>;
};

/** Lower case, table pipes and Markdown marks out, whitespace collapsed. */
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
  const grams = new Set<string>();
  let best = 0;
  for (let k = 1; k <= Math.min(a.length, 12); k++) {
    grams.clear();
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
const tocLike = (page: string) => {
  const lines = page.split('\n').filter((l) => l.trim());
  return lines.filter((l) => /\.{4,}|…{2,}/.test(l)).length > lines.length * 0.2;
};

const draftSystem = `Du lager testspørsmål for et søk i Kudos, et arkiv med rapporter og dokumenter fra norsk forvaltning.
Du får metadata om ett dokument og teksten på én side fra det. Skriv ett spørsmål på bokmål som en saksbehandler eller utreder kunne stilt, og som siden svarer på.
Regler:
- Spørsmålet må kunne besvares fra denne siden alene, med ett konkret faktum (tall, dato, navn, mål, tiltak, begrunnelse).
- Spørsmålet må nevne hvem dokumentet gjelder eller er fra (virksomheten eller dokumentets navn) og året hvis dokumentet har et år, slik at det kan søkes opp blant alle dokumentene i Kudos.
- Ikke kopier formuleringer fra siden; bruk egne ord. Ikke ta med svaret i spørsmålet.
- "quote" er setningen eller tabellraden som inneholder svaret, kopiert ordrett fra siden.
- Hvis siden ikke har noe godt faktum (innholdsfortegnelse, litteraturliste, bare tall uten forklaring), svar {"skip": "<grunn>"}.
Svar bare med JSON: {"question": "...", "answer": "<kort svar>", "quote": "<ordrett utdrag>"}`;

const checkSystem = `Du får en side fra et dokument i Kudos og et spørsmål. Svar på spørsmålet bare ut fra siden. Hvis siden ikke svarer, si det.
Svar bare med JSON: {"answer": "<kort svar eller 'ikke på siden'>"}`;

const judgeSystem = `Du sammenligner to korte svar på samme spørsmål. Svar "yes" hvis de sier det samme om saken (samme tall, dato, navn eller innhold; ulik ordlyd er greit), ellers "no".
Svar bare med JSON: {"same": "yes" | "no"}`;

interface Source {
  uuid: string;
  title: string;
  type: string;
  owner: string;
  year: number | null;
  stratum: string;
  file: { sha256: string };
}
const sources = (JSON.parse(readFileSync(sourcesFile, 'utf8')) as { documents: Source[] })
  .documents;
const done = (
  existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { cases: [], rejected: [] }
) as {
  cases: unknown[];
  rejected: { uuid: string; page: number; why: string; question?: string }[];
};
const seen = new Set([
  ...(done.cases as { source: { uuid: string } }[]).map((c) => c.source.uuid),
  ...done.rejected.filter((r) => r.why === 'gave up').map((r) => r.uuid),
]);

const ownerTokens = (owner: string, title: string) => {
  const abbr = [...owner.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]?.toLowerCase() ?? '');
  const long = words(owner.replace(/\([^)]*\)/g, '')).filter((w) => w.length >= 5);
  const fromTitle = words(title).filter(
    (w) =>
      w.length >= 6 && !/^(årsrapport|tildelingsbrev|statusrapport|evaluering|rapport)$/.test(w),
  );
  return [...abbr, ...long, ...fromTitle];
};

const one = async (src: Source) => {
  const doc = readDoclingOutput(
    readFileSync(
      join(root, 'docling', src.file.sha256.slice(0, 2), src.file.sha256, 'docling.json'),
    ),
  );
  const pages = doclingPages(doc);
  const usable = pages.map((p, i) => ({ p, i })).filter(({ p }) => p.length >= 500 && !tocLike(p));
  const order = usable.sort(() => random() - 0.5).slice(0, 3);
  for (const { p: page, i } of order) {
    const meta = `Dokument: ${src.title}\nType: ${src.type}\nFra: ${src.owner}\nÅr: ${src.year ?? 'ukjent'}\nSide ${i + 1}:\n\n${page.slice(0, 12000)}`;
    const draft = await chat(drafter, draftSystem, meta, 'low');
    const reject = (why: string) =>
      done.rejected.push({
        uuid: src.uuid,
        page: i + 1,
        why,
        ...(typeof draft.question === 'string' ? { question: draft.question } : {}),
      });
    if (
      typeof draft.skip === 'string' ||
      typeof draft.question !== 'string' ||
      typeof draft.quote !== 'string' ||
      typeof draft.answer !== 'string'
    ) {
      reject(`drafter skipped: ${String(draft.skip ?? 'no question')}`);
      continue;
    }
    const question = draft.question;
    // 1. The quote is on the page.
    if (norm(draft.quote).length < 8 || !norm(page).includes(norm(draft.quote))) {
      reject('quote not on the page');
      continue;
    }
    // 3. No leak: no run of 6 or more words shared with the page, title and owner words left out; no answer.
    const nameWords = new Set(words(`${src.title} ${src.owner}`));
    const qWords = words(question).filter((w) => !nameWords.has(w));
    const shared = longestShared(
      qWords,
      words(page).filter((w) => !nameWords.has(w)),
    );
    if (shared >= 6) {
      reject(`question copies ${shared} words from the page`);
      continue;
    }
    if (norm(draft.answer).length >= 4 && norm(question).includes(norm(draft.answer))) {
      reject('question holds the answer');
      continue;
    }
    // 4. Named: the owner or title, and the year.
    const q = norm(question);
    const named = ownerTokens(src.owner, src.title).some((t) => t && q.includes(t));
    const yearNamed =
      src.year === null ||
      q.includes(String(src.year)) ||
      norm(src.title)
        .match(/\d{4}/g)
        ?.some((y) => q.includes(y));
    if (!named || !yearNamed) {
      reject(`question does not name ${named ? 'the year' : 'the owner or report'}`);
      continue;
    }
    // 2. A second model, from the page alone, agrees.
    const second = await messages(
      checker,
      checkSystem,
      `Side:\n\n${page.slice(0, 12000)}\n\nSpørsmål: ${question}`,
    );
    const verdict = await chat(
      judge,
      judgeSystem,
      `Spørsmål: ${question}\nSvar A: ${draft.answer}\nSvar B: ${String(second.answer ?? '')}`,
      'low',
    );
    if (verdict.same !== 'yes') {
      reject(`second model disagrees: "${String(second.answer ?? '')}"`);
      continue;
    }
    // 5. Every page holding the quote.
    const expectedPages = pages.flatMap((p, k) =>
      norm(p).includes(norm(draft.quote as string)) ? [k + 1] : [],
    );
    done.cases.push({
      source: {
        uuid: src.uuid,
        title: src.title,
        type: src.type,
        owner: src.owner,
        year: src.year,
        stratum: src.stratum,
      },
      document: `kudos:${src.uuid}`,
      pages: expectedPages,
      draftedFrom: i + 1,
      question,
      answer: draft.answer,
      quote: draft.quote,
      checkerAnswer: second.answer,
      table: /^\|.*\|\s*$/m.test(page) && draft.quote.includes('|'),
    });
    return;
  }
  done.rejected.push({ uuid: src.uuid, page: 0, why: 'gave up' });
};

const queue = sources.filter((s) => !seen.has(s.uuid));
const work = async () => {
  for (;;) {
    const src = queue.shift();
    if (!src) return;
    try {
      await one(src);
    } catch (error) {
      done.rejected.push({
        uuid: src.uuid,
        page: 0,
        why: `error: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
      });
    }
    writeFileSync(out, JSON.stringify({ drafter, checker, judge, ...done, usage }, null, 1));
  }
};
await Promise.all(Array.from({ length: 6 }, work));
const reasons = new Map<string, number>();
for (const r of done.rejected) {
  const key = r.why.replace(/".*"/, '"…"').replace(/\d+ words/, 'N words');
  reasons.set(key, (reasons.get(key) ?? 0) + 1);
}
console.log(`${done.cases.length} questions kept from ${sources.length} documents`);
console.log('rejected drafts:', Object.fromEntries(reasons));
console.log('tokens:', usage);
