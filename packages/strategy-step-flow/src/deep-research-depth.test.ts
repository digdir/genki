import {
  figuresOf,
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
import {
  chunk,
  fakeModels,
  loadFlow,
  notices,
  run,
  stubRetrieval,
  textOf,
} from './harness.test-utils.js';
import type { FlowChunk, FlowRetrieval } from './services.js';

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

const measures = 'Hvilke tiltak er evaluert?';
const advice = 'Hvilke anbefalinger gis?';

const corpus: { id: string; title: string; text: string }[] = [
  { id: 'nav', title: 'Evaluering av NAV-chat', text: 'Tiltakene som er evaluert er chat.' },
  { id: 'skatt', title: 'Evaluering av Skatt', text: 'Tiltak som ble evaluert: veiviser.' },
  { id: 'difi', title: 'Råd om selvbetjening', text: 'Anbefalinger som gis: mer selvbetjening.' },
  { id: 'bio', title: 'Bioteknologiloven', text: 'Tiltak evaluert i bioteknologiloven.' },
];

const hitOf = (d: (typeof corpus)[number]): FlowChunk =>
  chunk(`${d.id}-hit`, { document: d.id, title: d.title, content: d.text });

const research = (options: { reworded?: string; offTopic?: boolean; empty?: boolean } = {}) => {
  const base = stubRetrieval([]);
  const searched: string[][] = [];
  const planned: string[] = [];
  const read: string[] = [];
  const pool = options.empty
    ? []
    : options.offTopic
      ? corpus
      : corpus.filter((d) => d.id !== 'bio');
  const found = (query: string) =>
    pool.filter((d) =>
      query.includes('tiltak')
        ? d.text.startsWith('Tiltak')
        : query.includes('selvbetjening') && d.text.startsWith('Anbefalinger'),
    );
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    plan: async (query) => {
      planned.push(query);
      return { queries: [options.reworded ?? 'ingen treff her'], userIntent: query };
    },
    retrieve: async (queries) => {
      searched.push(queries);
      return { chunks: queries.flatMap((q) => found(q.toLowerCase())).map(hitOf) };
    },
    documents: async (query) =>
      corpus
        .filter((d) => query.ids?.includes(d.id) ?? true)
        .map(({ id, title }) => ({ id, title }))
        .slice(0, query.limit),
    readDocument: async (id) => {
      read.push(id);
      const d = corpus.find((c) => c.id === id);
      return d ? [chunk(`${id}-read`, { document: id, title: d.title, content: d.text })] : [];
    },
  };
  return { ...base, searched, planned, read, factory: () => backend };
};

const scoped = (format: ResearchScope['format']) => ({
  plan: scopePlan(
    scopeOf({
      question: 'Hva sier evalueringene?',
      brief: 'Hva evalueringene sier.',
      include: [],
      exclude: [],
      subQuestions: [measures, advice],
      filters: {},
      format,
      estimate: { kr: 0, seconds: 0 },
    }) as ResearchScope,
    'thorough',
  ) as ResearchPlan,
});

const lastPrompt = (request: ChatRequest) => request.messages.at(-1)?.content ?? '';

const candidates = (prompt: string) =>
  [...prompt.matchAll(/kind="candidate (\d+)">\n([^\n]*)/g)].map((m) => ({
    n: Number(m[1]),
    title: m[2] ?? '',
  }));

const model = (request: ChatRequest): string => {
  const prompt = lastPrompt(request);
  if (request.jsonSchema?.name === 'columns')
    return JSON.stringify({ columns: [{ nb: 'Funn', en: 'Finding' }] });
  if (request.jsonSchema?.name === 'row')
    return JSON.stringify({ values: [{ value: 'Et funn', sources: [1] }] });
  if (request.jsonSchema?.name === 'screening')
    return JSON.stringify({
      verdicts: candidates(prompt).map(({ n, title }) => {
        const off = title.includes('Bioteknologi');
        return { n, keep: !off, relevance: off ? 0.1 : 0.9, reason: off ? 'Annet tema.' : 'Ok.' };
      }),
    });
  if (request.jsonSchema?.name === 'answer_verdict') {
    const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"/g)].map((x) => x[1] as string);
    return JSON.stringify({
      supported: [...prompt.matchAll(/⟨(\d+)⟩/g)].map((m) => ({ id: Number(m[1]), sources })),
      unsupported: [],
      notClaims: [],
      gaps: [],
    });
  }
  return 'Evalueringene peker mot chat [1].';
};

const models = () => fakeModels({ primary: [model], cheap: [model] });

const ask = () => ({ parts: [textPart('Hva sier evalueringene?')] });

const coverageNotices = (events: Parameters<typeof notices>[0]) =>
  notices(events).filter((n) => n.kind === 'coverage');

describe('deep research goes deep, not wide', () => {
  it('searches each sub-question of the plan on its own', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });

    await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    const alone = (q: string) => retrieval.searched.filter((s) => s.length === 1 && s[0] === q);
    expect(alone(measures).length).toBeGreaterThanOrEqual(2);
    expect(alone(advice).length).toBeGreaterThanOrEqual(2);
  });

  it('searches again only for sub-questions without a supported source, with reworded queries', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });

    await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    expect(retrieval.planned).toEqual([advice]);
    expect(retrieval.searched).toContainEqual(['råd om selvbetjening']);
  });

  it('shows the coverage of each sub-question after every round: covered, thin or missing', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    expect(coverageNotices(out.events).map((n) => [n.round, n.coverage])).toEqual([
      [
        1,
        [
          { question: measures, status: 'covered', documents: 2 },
          { question: advice, status: 'missing', documents: 0 },
        ],
      ],
      [
        2,
        [
          { question: measures, status: 'covered', documents: 2 },
          { question: advice, status: 'thin', documents: 1 },
        ],
      ],
    ]);
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows.map((r) => r.document)).toEqual([
      'Evaluering av NAV-chat',
      'Evaluering av Skatt',
      'Råd om selvbetjening',
    ]);
  });

  it('names the sub-questions still without a source in the answer after the last round', async () => {
    const retrieval = research();

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    const text = textOf(out.result as Part[]);
    expect(text).toContain('Kildene dekket ikke disse delspørsmålene i planen:');
    expect(text).toContain(`- ${advice}`);
    expect(text).not.toContain(`- ${measures}`);
  });

  it('never searches more rounds than the preset allows', async () => {
    const retrieval = research();

    await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    const standard = technique.spec.technique?.presets.find((p) => p.default);
    expect(retrieval.planned).toHaveLength((standard?.rounds ?? 1) - 1);
  });

  it('reads and tabulates only the documents the screening kept', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening', offTopic: true });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('answer-table'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    expect(retrieval.read).not.toContain('bio');
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows.map((r) => r.document)).not.toContain('Bioteknologiloven');
    const screened = notices(out.events).find((n) => n.kind === 'screened');
    expect(screened?.dropped).toEqual([
      { id: 'bio', title: 'Bioteknologiloven', reason: 'Annet tema.', judged: ['bio-hit'] },
    ]);
  });

  it('reads the most relevant documents instead of none when the screening rejects them all', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });
    const rejecting = (request: ChatRequest) =>
      request.jsonSchema?.name === 'screening'
        ? JSON.stringify({
            verdicts: candidates(lastPrompt(request)).map(({ n }) => ({
              n,
              keep: false,
              relevance: 0.2 + n / 10,
              reason: 'Usikker.',
            })),
          })
        : model(request);

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('report'),
        models: fakeModels({ primary: [rejecting], cheap: [rejecting] }),
        retrieval,
      },
      ask(),
    );

    expect(retrieval.read).toHaveLength(3);
    expect(notices(out.events).find((n) => n.kind === 'screened')?.kept).toBe(3);
    expect(textOf(out.result as Part[])).toContain('Evalueringene peker mot chat');
  });

  it('says plainly that the sources do not cover the question when no document is left, and never asks for excerpts', async () => {
    const retrieval = research({ empty: true });
    const uncovered = (request: ChatRequest) =>
      lastPrompt(request).includes('No document in the sources is about the question')
        ? 'Kildene dekker ikke dette.'
        : model(request);
    const models = fakeModels({ primary: [uncovered], cheap: [uncovered] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('report'),
        models,
        retrieval,
      },
      ask(),
    );

    const parts = out.result as Part[];
    expect(textOf(parts)).toContain('Kildene dekker ikke dette.');
    expect(parts[0]?.meta?.noAnswer).toBe(true);
    expect(retrieval.read).toEqual([]);
    expect(models.seen.some((s) => lastPrompt(s.request).includes('Write a report'))).toBe(false);
  });

  it('tells the report writer that the excerpts come from the search, never from the user', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });
    const models = fakeModels({ primary: [model], cheap: [model] });

    await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('report'),
        models,
        retrieval,
      },
      ask(),
    );

    const written = models.seen.find((s) => lastPrompt(s.request).includes('Write a report'));
    expect(lastPrompt(written?.request as ChatRequest)).toContain(
      'never ask the user to send them',
    );
  });

  it('the used count equals the documents the answer cites from', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('report'),
        models: models(),
        retrieval,
      },
      ask(),
    );

    const parts = out.result as Part[];
    const cited = (parts[0]?.meta?.citations as { chunkId: string }[]).map((c) => c.chunkId);
    const sources = parts.flatMap((p) => {
      const json = p.body.kind === 'json' ? (p.body.json as { sources?: unknown }) : {};
      return Array.isArray(json.sources)
        ? (json.sources as { chunkId: string; document?: string }[])
        : [];
    });
    expect(retrieval.read).toHaveLength(3);
    expect(sources.map((s) => s.chunkId)).toEqual(cited);
    expect(new Set(sources.map((s) => s.document)).size).toBe(1);
  });

  it('says in the answer that the report was cut when it reached the length limit', async () => {
    const retrieval = research({ reworded: 'råd om selvbetjening' });
    const cut = (request: ChatRequest) =>
      request.jsonSchema ? model(request) : { truncated: 'Evalueringene peker mot [1] og' };

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: scoped('report'),
        models: fakeModels({ primary: [cut], cheap: [model] }),
        retrieval,
      },
      ask(),
    );

    expect(textOf(out.result as Part[])).toContain('Svaret ble kuttet');
    expect(notices(out.events).some((n) => n.stage === 'answer-truncated')).toBe(true);
  });

  it('gives the report room for a long answer', () => {
    const json = JSON.stringify(shipped.spec.steps);
    expect(json).toContain('"maxTokens":12000');
  });

  it('caps the shipped presets at 8, 20 and 12 kroner', () => {
    const presets = shipped.spec.technique?.presets ?? [];
    expect(presets.map((p) => [p.id, p.budget?.kr])).toEqual([
      ['standard', 8],
      ['bred', 20],
      ['per-entity', 12],
    ]);
  });
});
