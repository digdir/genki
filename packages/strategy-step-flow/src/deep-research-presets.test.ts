import {
  figuresOf,
  planFrom,
  scopeOf,
  scopePlan,
  textPart,
  type Part,
  type ResearchPlan,
  type ResearchScope,
} from '@genai/contracts';
import type { ChatRequest } from '@genai/port-model';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chunk, fakeModels, loadFlow, run, stubRetrieval } from './harness.test-utils.js';
import type { FlowChunk, FlowDocument, FlowRetrieval } from './services.js';

const shipped = loadFlow(
  join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'apps',
    'api',
    'config',
    'local',
    'techniques',
    'deep-research.yaml',
  ),
);

const technique = structuredClone(shipped);
for (const preset of technique.spec.technique?.presets ?? [])
  if (preset.models?.verifier) preset.models.verifier = 'cheap';

const presets = shipped.spec.technique?.presets ?? [];

const settingOf = (preset: (typeof presets)[number], key: string) =>
  (preset.settings?.[key] as number | undefined) ??
  (shipped.spec.settings?.properties[key] as { default?: number } | undefined)?.default ??
  0;

const recordedMs = {
  research_scope: 8000,
  screening: 8700,
  columns: 6700,
  row: 5000,
  answer_verdict: 6500,
  writing: 10800,
  retrieve: 3000,
  rerank: 2000,
  documents: 4750,
  readDocument: 5500,
};

const virtualClock = () => {
  let now = Date.parse('2026-12-09T10:00:00Z');
  const started = now;
  const timers: { at: number; resolve: () => void }[] = [];
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => timers.push({ at: now + ms, resolve }));
  const idle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const drive = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    void work.finally(() => {
      done = true;
    });
    while (!done) {
      await idle();
      if (done) break;
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      if (!next) continue;
      now = Math.max(now, next.at);
      next.resolve();
    }
    return work;
  };
  return { now: () => new Date(now), elapsedSeconds: () => (now - started) / 1000, sleep, drive };
};

const subQuestions = ['Hva er målet?', 'Hva er resultatet?'];

const library = (count: number, sleep: (ms: number) => Promise<void>) => {
  const documents: FlowDocument[] = Array.from({ length: count }, (_, i) => ({
    id: `d${i}`,
    title: `Årsrapport for etat ${i}`,
  }));
  const textOf = (id: string): FlowChunk[] => [
    chunk(`${id}-goal`, { document: id, content: `Målet til ${id} er mer deling.` }),
    chunk(`${id}-result`, {
      document: id,
      position: 1,
      content: `Resultatet til ${id} er 90.`,
    }),
  ];
  const base = stubRetrieval([]);
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    retrieve: async () => {
      await sleep(recordedMs.retrieve);
      return { chunks: documents.flatMap((d) => textOf(d.id)) };
    },
    rerank: async (_query, input) => {
      await sleep(recordedMs.rerank);
      return input;
    },
    documents: async (query) => {
      await sleep(recordedMs.documents);
      return documents.filter((d) => query.ids?.includes(d.id) ?? true).slice(0, query.limit);
    },
    readDocument: async (id) => {
      await sleep(recordedMs.readDocument);
      return textOf(id);
    },
  };
  return { ...base, factory: () => backend };
};

const lastPrompt = (request: ChatRequest) => request.messages.at(-1)?.content ?? '';

const recorded =
  (sleep: (ms: number) => Promise<void>) =>
  async (request: ChatRequest): Promise<string> => {
    const kind = request.jsonSchema?.name;
    await sleep(recordedMs[(kind ?? 'writing') as keyof typeof recordedMs] ?? recordedMs.writing);
    const prompt = lastPrompt(request);
    if (kind === 'screening')
      return JSON.stringify({
        verdicts: [...prompt.matchAll(/kind="candidate (\d+)"/g)].map((m) => ({
          n: Number(m[1]),
          keep: true,
          relevance: 0.9,
          reason: 'Om spørsmålet.',
        })),
      });
    if (kind === 'columns')
      return JSON.stringify({
        columns: [
          { nb: 'Mål', en: 'Goal' },
          { nb: 'Resultat', en: 'Result' },
        ],
      });
    if (kind === 'row')
      return JSON.stringify({
        values: [
          { value: 'Mer deling', sources: [1] },
          { value: '90', sources: [2] },
        ],
      });
    if (kind === 'answer_verdict') {
      const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"/g)].map((m) => m[1]);
      return JSON.stringify({
        supported: [...prompt.matchAll(/⟨(\d+)⟩/g)].map((m) => ({ id: Number(m[1]), sources })),
        unsupported: [],
        notClaims: [],
        gaps: [],
      });
    }
    if (kind === 'research_scope')
      return JSON.stringify({
        brief: 'Hva årsrapportene sier om mål og resultater.',
        term: '',
        include: [],
        exclude: [],
        subQuestions,
        types: [],
        yearFrom: null,
        yearTo: null,
        orgs: [],
        format: 'answer-table',
        formatNamed: false,
        ambiguous: false,
        question: '',
        options: [],
      });
    return 'Årsrapportene peker mot mer deling [1] (figur 1).';
  };

const startedTable = {
  plan: scopePlan(
    scopeOf({
      brief: 'Hva årsrapportene sier om mål og resultater.',
      include: [],
      exclude: [],
      subQuestions: [],
      filters: {},
      format: 'answer-table',
      estimate: { kr: 0, seconds: 0 },
    }) as ResearchScope,
    'thorough',
  ) as ResearchPlan,
};

const ask = { parts: [textPart('Hva sier årsrapportene om mål og resultater?')] };

describe('the deep research presets at their most documents, on recorded call times', () => {
  it('has presets to check', () => {
    expect(presets.map((p) => p.id)).toEqual(['standard', 'bred', 'per-entity']);
  });

  for (const preset of presets)
    it(`${preset.id} finishes within its own deadline and keeps the rows it read`, async () => {
      const clock = virtualClock();
      const reply = recorded(clock.sleep);
      const most = settingOf(preset, 'maxDocuments');

      const out = await clock.drive(
        run(
          {
            flows: [technique],
            entry: 'deep-research@1',
            steering: startedTable,
            models: fakeModels({ primary: [reply], cheap: [reply] }),
            retrieval: library(most, clock.sleep),
            now: clock.now,
            strategy: { preset: preset.id },
          },
          ask,
        ),
      );

      expect(out.task.status).toBe('completed');
      expect(clock.elapsedSeconds()).toBeLessThanOrEqual(preset.budget?.seconds ?? 300);
      expect(preset.budget?.seconds ?? 300).toBeLessThan(300);
      const rows = figuresOf(out.result as Part[])[0]?.table.rows ?? [];
      expect(rows.length).toBeGreaterThan(0);
      if (preset.default) expect(rows).toHaveLength(most);
    });

  for (const preset of presets)
    for (const format of ['answer-table', 'report', 'answer'] as const)
      it(`${preset.id} estimates a ${format} at its most documents within its kroner cap`, async () => {
        const draft = (request: ChatRequest) =>
          request.jsonSchema?.name === 'research_scope'
            ? recorded(async () => undefined)(request).then((text) =>
                text.replace('"answer-table"', `"${format}"`),
              )
            : 'ok';

        const out = await run({
          flows: [technique],
          entry: 'deep-research@1',
          models: fakeModels({ primary: [draft], cheap: [draft] }),
          retrieval: library(1, async () => undefined),
          strategy: { preset: preset.id },
        });

        const estimate = planFrom(out.result as Part[])?.research?.estimate;
        expect(estimate?.kr).toBeGreaterThan(0);
        expect(estimate?.kr).toBeLessThanOrEqual(preset.budget?.kr ?? 0);
      });
});
