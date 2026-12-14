import type { Event } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { mapRun, RunMapper, type RunChange, type TimelineStep } from './run-steps.js';

let seq = 0;
const at = (ms: number, type: string, data: unknown, audience?: 'audit'): Event => ({
  type,
  v: 1,
  task: 't1',
  seq: seq++,
  ts: new Date(Date.UTC(2026, 9, 9, 10, 0, 0, ms)).toISOString(),
  data,
  actor: 'strategy',
  ...(audience ? { audience } : {}),
});
const notice = (ms: number, data: unknown) => at(ms, 'kernel.notice', data);
const usage = (ms: number, input: number, output: number, model = 'gpt-test') =>
  at(
    ms,
    'kernel.usage',
    {
      usage: { inputTokens: input, outputTokens: output },
      port: 'model',
      model: { kind: 'model', id: model },
    },
    'audit',
  );

const answerParts = [
  {
    mime: 'text/plain',
    body: { kind: 'text', text: 'Svaret [1].' },
    meta: { citations: [{ index: 1, chunkId: 'c1' }] },
  },
  {
    mime: 'application/vnd.genai.sources+json',
    body: {
      kind: 'json',
      json: { sources: [{ chunkId: 'c1', title: '## Rapport om veiledning' }] },
    },
  },
  {
    mime: 'application/vnd.genai.retrieval+json',
    body: { kind: 'json', json: { queries: ['veiledning'] } },
  },
];

const ragRun = () => {
  seq = 0;
  return [
    at(0, 'kernel.task.status', { status: 'queued' }),
    at(
      5,
      'kernel.task.input',
      { input: { data: { query: 'Hva sier rapportene?', history: [] } } },
      'audit',
    ),
    at(10, 'kernel.task.status', { status: 'running' }),
    usage(400, 120, 30, 'planner'),
    notice(410, {
      kind: 'plan',
      queries: ['veiledning', 'ventetid'],
      userIntent: 'Funn om veiledning',
      ms: 400,
    }),
    notice(700, {
      kind: 'retrieval',
      queries: ['veiledning', 'ventetid'],
      hits: [
        { id: 'c1', document: 'd1', position: 3, score: 0.91, title: 'Rapport om veiledning' },
        { id: 'c2', document: 'd2', position: 0, score: 0.5 },
      ],
    }),
    notice(900, { kind: 'rerank', ms: 200, fallback: true, count: 2 }),
    notice(905, {
      kind: 'read',
      chunks: [
        { id: 'c1', document: 'd1' },
        { id: 'c2', document: 'd2' },
      ],
    }),
    at(1200, 'kernel.part.delta', { text: 'Svaret ' }),
    at(1500, 'kernel.part.delta', { text: '[1].' }),
    usage(1510, 900, 40),
    at(1520, 'kernel.result', answerParts),
    at(1530, 'kernel.task.status', { status: 'completed' }),
  ];
};

describe('the run mapper', () => {
  it('a read step names the document, position and page of each chunk it read', () => {
    seq = 0;
    const events = [
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(10, {
        kind: 'read',
        chunks: [
          { id: 'c7', document: 'd1', position: 0, page: 1, score: 0.4, title: 'Rapport' },
          { id: 'c8', document: 'd1', position: 1, page: 2, title: 'Rapport' },
        ],
        request: { document: 'd1', chunkRange: { from: 0, to: 1 } },
      }),
    ];

    const [manager] = mapRun(events, { details: true }).steps.filter((s) => s.type === 'read');
    seq = 0;
    const [starter] = mapRun(events).steps.filter((s) => s.type === 'read');

    expect(manager?.reads).toEqual([
      {
        chunks: [
          { id: 'c7', document: 'd1', position: 0, page: 1, title: 'Rapport' },
          { id: 'c8', document: 'd1', position: 1, page: 2, title: 'Rapport' },
        ],
        request: { document: 'd1', chunkRange: { from: 0, to: 1 } },
      },
    ]);
    expect(manager?.blocks.at(-1)?.items).toEqual([
      ['Rapport', '2 tekstbiter · deler 1, 2 · sider 1, 2'],
    ]);
    expect(starter?.reads?.[0]?.chunks.map((c) => c.id)).toEqual(['c7', 'c8']);
    expect(starter?.reads?.[0]?.request).toBeUndefined();
  });

  it('shows each sub-question of a deep research run as covered, thin or missing', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, {
        kind: 'coverage',
        step: 'deeper',
        round: 1,
        coverage: [
          { question: 'Hvilke tiltak er evaluert?', status: 'covered', documents: 3 },
          { question: 'Hva var effekten?', status: 'thin', documents: 1 },
          { question: 'Hvilke anbefalinger gis?', status: 'missing', documents: 0 },
        ],
      }),
      notice(900, {
        kind: 'coverage',
        step: 'deeper',
        round: 2,
        coverage: [{ question: 'Hvilke anbefalinger gis?', status: 'thin', documents: 1 }],
      }),
    ]).steps;

    const [first, again] = steps.filter((s) => s.title.startsWith('Dekning'));
    expect(first).toMatchObject({
      title: 'Dekning av delspørsmålene',
      summary: '1 dekket, 1 tynt, 1 mangler',
      warning: true,
      blocks: [
        {
          kind: 'kv',
          rows: [
            ['Hvilke tiltak er evaluert?', 'Dekket · 3 dokumenter'],
            ['Hva var effekten?', 'Tynt · 1 dokument'],
            ['Hvilke anbefalinger gis?', 'Mangler kilde'],
          ],
        },
      ],
    });
    expect(again?.title).toBe('Dekning etter nytt søk');
    expect(again?.warning).toBeUndefined();
  });

  it('says how many documents the screening kept and names the ones it set aside', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, {
        kind: 'screened',
        step: 'screened',
        count: 20,
        kept: 15,
        dropped: [{ id: 'bio', title: 'Bioteknologiloven', reason: 'Annet tema.' }],
      }),
    ]).steps;

    expect(steps.find((s) => s.title === 'Silte dokumentene')).toMatchObject({
      summary: 'Beholdt 15 av 20',
      blocks: [
        { kind: 'list', label: 'Valgt bort', items: [['Bioteknologiloven', 'Annet tema.']] },
      ],
    });
  });

  it('shows what a search detected in the query and how it was used', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, {
        kind: 'retrieval',
        queries: ['Hva sier DFØ om Datatilsynet?'],
        hits: [{ id: 'c1', document: 'd1' }],
        detections: [
          {
            kind: 'organisation',
            field: 'orgs_long',
            values: ['Datatilsynet'],
            queries: ['Hva sier DFØ om Datatilsynet?'],
            use: 'hint',
          },
          { kind: 'year', field: 'title', values: ['2023'], queries: ['x'], use: 'boost' },
          { kind: 'rule', field: 'type', values: ['Evaluering'], queries: ['x'], use: 'filter' },
        ],
      }),
    ]).steps;

    const search = steps.find((s) => s.type === 'search');
    expect(search?.blocks).toContainEqual({
      kind: 'tags',
      label: 'Gjenkjent i søket',
      items: [
        'orgs_long: Datatilsynet, foreslått for agenten',
        'title: 2023, løftet i rangeringen',
        'type: Evaluering, brukt som filter',
      ],
    });
  });

  it('says on the search step which asked filter values the dataset did not know', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, { kind: 'retrieval', queries: ['a'], hits: [], unmatched: ['Ukjent etat'] }),
    ]).steps;

    const notes = steps
      .filter((s) => s.type === 'search')
      .flatMap((s) => s.blocks)
      .filter((b) => b.kind === 'note');
    expect(notes).toEqual([
      {
        kind: 'note',
        text: 'Fant ikke Ukjent etat i datasettet, så det ble søkt uten filter for dem.',
      },
    ]);
    expect(steps.find((s) => s.type === 'search')?.warning).toBe(true);
  });

  it('a failed search strategy shows as a warning on the search step in the timeline', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(16_000, {
        kind: 'retrieval',
        queries: ['ventetid'],
        hits: [{ id: 'c1', document: 'd1' }],
        failed: [
          { strategy: 'content', reason: 'timeout' },
          { strategy: 'metadata', reason: 'error' },
        ],
      }),
      notice(16_100, { kind: 'read', auto: true, chunks: [{ id: 'c1', document: 'd1' }] }),
      notice(16_200, {
        event: 'agent/turn-completed',
        iteration: 0,
        'tool-calls': [
          { tool: 'search', args: { queries: ['ventetid'] }, 'ok?': true, 'duration-ms': 15_600 },
        ],
      }),
    ]);

    const search = run.steps.find((s) => s.type === 'search');
    const failed = 'innholdssøket tok for lang tid, metadatasøket feilet';
    expect(search).toMatchObject({ warning: true, state: 'partial', durationSeconds: 15.6 });
    expect(search?.summary).toBe(
      `${failed} · «ventetid» · 1 treff · leste 1 tekstbit fra 1 dokument`,
    );
    expect(search?.blocks).toContainEqual({
      kind: 'note',
      text: 'Innholdssøket tok for lang tid, metadatasøket feilet. Treffene kommer bare fra søkene som virket.',
    });
    expect(run.stats().warnings).toEqual(['Innholdssøket tok for lang tid, metadatasøket feilet.']);
  });

  it('names every failed strategy and why, an unknown strategy by its own name', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, {
        kind: 'retrieval',
        queries: ['ventetid'],
        hits: [],
        failed: [
          { strategy: 'doc-title', reason: 'query-too-long' },
          { strategy: 'phrase', reason: 'text-unavailable' },
          { strategy: 'metadata', reason: 'vector-unavailable' },
          { strategy: '__proto__', reason: 'timeout' },
          { strategy: 'toString', reason: 'error' },
          { strategy: 'all', reason: 'error' },
        ],
      }),
    ]);

    const search = run.steps.find((s) => s.type === 'search');
    expect(search).toMatchObject({ warning: true, state: 'partial' });
    expect(run.stats().warnings).toEqual([
      'Tittelsøket fikk en for lang spørring, frasesøket fikk ikke søkt på ord, bare på betydning, metadatasøket fikk ikke søkt på betydning, søket «__proto__» tok for lang tid, søket «toString» feilet, søket «all» feilet.',
    ]);
  });

  it('a search that fails completely shows as a failed search step', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(16_000, {
        kind: 'retrieval',
        queries: ['ventetid'],
        hits: [],
        failedCompletely: 'timeout',
      }),
      notice(16_200, {
        event: 'agent/turn-completed',
        iteration: 0,
        'tool-calls': [
          { tool: 'search', args: { queries: ['ventetid'] }, 'ok?': true, 'duration-ms': 15_600 },
        ],
      }),
    ]);

    const search = run.steps.find((s) => s.type === 'search');
    expect(search).toMatchObject({ warning: true, state: 'failed', durationSeconds: 15.6 });
    expect(search?.summary).toBe('alle søkene tok for lang tid · «ventetid» · 0 treff');
    expect(search?.blocks).toContainEqual({ kind: 'note', text: 'Alle søkene tok for lang tid.' });
    expect(run.stats().warnings).toEqual(['Alle søkene tok for lang tid.']);
  });

  it("shows a whole search failure's engine message only to people with details rights", () => {
    const events = () => {
      seq = 0;
      return [
        at(0, 'kernel.task.status', { status: 'running' }),
        notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
        notice(900, {
          kind: 'retrieval',
          queries: ['ventetid'],
          hits: [],
          failedCompletely: 'error',
        }),
        at(900, 'x.search.error', { error: 'connect ECONNREFUSED 10.0.0.4:5432' }, 'audit'),
      ];
    };

    const shown = mapRun(events(), { details: true }).steps.find((s) => s.type === 'search');
    expect(shown?.raw).toMatchObject({ searchError: 'connect ECONNREFUSED 10.0.0.4:5432' });
    const hidden = mapRun(events()).steps;
    expect(JSON.stringify(hidden)).not.toContain('ECONNREFUSED');
  });

  it('an agent search step shows it was reranked and how long the rerank took', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(2_000, {
        kind: 'retrieval',
        queries: ['ventetid'],
        hits: [{ id: 'c1', document: 'd1' }],
        reranked: { ms: 1_400 },
      }),
    ]);

    const search = run.steps.find((s) => s.type === 'search');
    expect(search?.summary).toBe('«ventetid» · 1 treff · rangert på nytt på 1,4 s');
    expect(search?.warning).toBeUndefined();
    expect(run.stats().warnings).toEqual([]);
  });

  it('a reranker that fails leaves the hybrid order and the search step warns', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(11_000, {
        kind: 'retrieval',
        queries: ['ventetid'],
        hits: [{ id: 'c1', document: 'd1' }],
        rerankFailed: true,
      }),
      notice(11_200, {
        event: 'agent/turn-completed',
        iteration: 0,
        'tool-calls': [
          { tool: 'search', args: { queries: ['ventetid'] }, 'ok?': true, 'duration-ms': 10_600 },
        ],
      }),
    ]);

    const search = run.steps.find((s) => s.type === 'search');
    expect(search).toMatchObject({ warning: true, state: 'partial' });
    expect(search?.blocks).toContainEqual({
      kind: 'note',
      text: 'Rerangeringen feilet, så rekkefølgen fra søket ble brukt.',
    });
    expect(run.stats().warnings).toEqual([
      'Rerangeringen feilet, så rekkefølgen fra søket ble brukt.',
    ]);
  });

  it('a service with no reranker shows no rerank on its search steps', () => {
    seq = 0;
    const search = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(700, { kind: 'retrieval', queries: ['ventetid'], hits: [{ id: 'c1' }] }),
    ]).steps.find((s) => s.type === 'search');

    expect(search?.summary).toBe('«ventetid» · 1 treff');
    expect(JSON.stringify(search?.blocks)).not.toMatch(/rangert|rerang/i);
  });

  it('the rerank_results tool warns on the timeline when the reranker fails', () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'rerank_results', iteration: 0 }),
      notice(900, { stage: 'rerank-failed' }),
    ]);

    expect(run.stats().warnings).toEqual([
      'Rerangeringen feilet, så rekkefølgen fra søket ble brukt.',
    ]);
    expect(run.steps.some((s) => s.title === 'Rerangering feilet' && s.warning)).toBe(true);
  });

  it("a step flow's failed rerank warns on the timeline", () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(900, { kind: 'step', step: 'ranger', stage: 'rerank-failed' }),
    ]);

    expect(run.stats().warnings).toEqual([
      'Rerangeringen feilet, så rekkefølgen fra søket ble brukt.',
    ]);
    expect(run.steps.some((s) => s.title === 'Rerangering feilet' && s.warning)).toBe(true);
  });

  it('a search with no failed strategy is not marked as a warning', () => {
    seq = 0;
    const search = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(700, { kind: 'retrieval', queries: ['ventetid'], hits: [{ id: 'c1' }] }),
    ]).steps.find((s) => s.type === 'search');

    expect(search?.warning).toBeUndefined();
    expect(search?.blocks.some((b) => b.kind === 'note')).toBe(false);
  });

  it('shows steps whose content was erased as one card that says so, not as unknown steps', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(200, { erased: true }),
      notice(2200, { erased: true }),
      notice(5900, { erased: true }),
      at(6000, 'kernel.result', answerParts),
      at(6010, 'kernel.task.status', { status: 'completed' }),
    ]).steps;

    const unreadable = steps.filter((s) => s.title === 'Innholdet er ikke tilgjengelig');
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]).toMatchObject({ type: 'note', at: 0.2, durationSeconds: 5.7 });
    expect(unreadable[0]?.summary).toContain('3 steg');
    expect(steps.some((s) => s.title === 'Ukjent hendelse')).toBe(false);
  });

  const erasedRun = () => {
    seq = 0;
    return [
      at(0, 'kernel.task.status', { status: 'queued' }),
      at(5, 'kernel.task.input', { erased: true }, 'audit'),
      at(10, 'kernel.task.status', { status: 'running' }),
      notice(200, { erased: true }),
      notice(2200, { erased: true }),
      usage(5800, 900, 40),
      at(6000, 'kernel.result', { erased: true }),
      at(6010, 'kernel.task.status', { status: 'completed' }),
    ];
  };

  it('an erased run shows no unreadable steps and says the answer was erased', () => {
    const mapper = mapRun(erasedRun(), { erased: true });

    expect(mapper.steps.map((s) => [s.type, s.title, s.summary])).toEqual([
      ['trigger', 'Startet', 'Oppgaven ble mottatt'],
      ['model', 'Modellkall', 'gpt-test · 900 inn, 40 ut'],
      ['result', 'Svar', 'Svaret er slettet'],
    ]);
    expect(mapper.steps.at(-1)?.blocks).toEqual([]);
    expect(mapper.stats()).toMatchObject({ inputTokens: 900, outputTokens: 40 });
  });

  it('a run with unreadable content that was not erased still shows as unreadable', () => {
    const steps = mapRun(erasedRun()).steps;

    expect(
      steps.filter((s) => s.title === 'Innholdet er ikke tilgjengelig').length,
    ).toBeGreaterThan(0);
    expect(steps.some((s) => s.summary === 'Svaret ble levert')).toBe(false);
    expect(steps.some((s) => s.summary === 'Svaret er slettet')).toBe(false);
  });

  it('fills the answer block with the answer text and source titles, not raw JSON', () => {
    const result = mapRun(ragRun()).steps.at(-1);

    expect(result).toMatchObject({ type: 'result', summary: 'Svar med 1 dokument' });
    expect(result?.blocks).toEqual([
      { kind: 'answer', text: 'Svaret [1].', sources: ['Rapport om veiledning'] },
    ]);
  });

  it('turns a RAG run into plan, search, rerank, read, model and result steps with real durations', () => {
    const mapper = mapRun(ragRun());

    expect(mapper.steps.map((s) => [s.type, s.summary])).toEqual([
      ['trigger', 'Spørsmålet ble mottatt'],
      ['plan', 'Genererte 2 søk: «veiledning», «ventetid»'],
      ['search', '2 søk: «veiledning», «ventetid» · 2 treff'],
      ['search', 'Feilet, brukte rekkefølgen fra søket'],
      ['read', '2 tekstbiter fra 2 dokumenter'],
      ['model', 'gpt-test · 900 inn, 40 ut'],
      ['result', 'Svar med 1 dokument'],
    ]);
    const [, plan, search, rerank, , model] = mapper.steps;
    expect(plan).toMatchObject({ at: 0.01, durationSeconds: 0.4, tokens: 150, model: 'planner' });
    expect(search).toMatchObject({ at: 0.41, durationSeconds: 0.29 });
    expect(search?.blocks).toContainEqual({
      kind: 'list',
      label: 'Beste treff',
      items: [
        ['Rapport om veiledning', 'relevans 0,91 · del 4'],
        ['d2', 'relevans 0,5 · del 1'],
      ],
    });
    expect(rerank).toMatchObject({ durationSeconds: 0.2, state: 'partial', warning: true });
    expect(model).toMatchObject({ at: 0.91, durationSeconds: 0.61, tokens: 940 });
    expect(mapper.steps[0]?.blocks[0]).toEqual({ kind: 'quote', text: 'Hva sier rapportene?' });
  });

  it('counts chunks, documents, warnings and tokens per model', () => {
    const stats = mapRun(ragRun()).stats();

    expect(stats).toMatchObject({
      chunksRead: 2,
      documents: 2,
      inputTokens: 1020,
      outputTokens: 70,
      warnings: ['Rerangeringen feilet, så rekkefølgen fra søket ble brukt.'],
      byModel: [
        { model: 'planner', inputTokens: 120, outputTokens: 30, calls: 1 },
        { model: 'gpt-test', inputTokens: 900, outputTokens: 40, calls: 1 },
      ],
    });
    expect(mapRun(ragRun()).hits.get('c1')).toMatchObject({ score: 0.91 });
  });

  it("keeps a model call's tokens and cost out of its raw data when usage is hidden", () => {
    seq = 0;
    const steps = mapRun([usage(10, 12, 3)], { details: true, usage: false }).steps;

    expect(JSON.stringify(steps)).not.toMatch(/inputTokens|outputTokens/);
    expect(mapRun([usage(10, 12, 3)], { details: true }).steps[0]?.raw).toBeDefined();
  });

  it('leaves token counts out of the steps when usage is hidden, but keeps the model', () => {
    const steps = mapRun(ragRun(), { usage: false }).steps;
    const model = steps.find((s) => s.type === 'model');

    expect(steps.some((s) => s.tokens !== undefined)).toBe(false);
    expect(JSON.stringify(steps)).not.toMatch(/1[\s\u00a0]?020|900/);
    expect(model?.model).toBe('gpt-test');
  });

  it('keeps raw data out unless the caller may see details', () => {
    expect(JSON.stringify(mapRun(ragRun()).steps)).not.toContain('"raw"');
    expect(
      mapRun(ragRun(), { details: true }).steps.find((s) => s.type === 'plan')?.raw,
    ).toMatchObject({
      kind: 'plan',
    });
  });

  describe('an agent loop', () => {
    const agentRun = () => {
      seq = 0;
      return [
        at(0, 'kernel.task.status', { status: 'queued' }),
        notice(100, { event: 'agent/iteration-started', iteration: 0, 'max-iterations': 4 }),
        at(300, 'kernel.part.delta', { text: 'Jeg søker først.' }),
        usage(400, 500, 20),
        notice(410, { event: 'agent/thinking', iteration: 0, reasoning: 'Jeg søker først.' }),
        notice(420, { stage: 'tool', tool: 'search', iteration: 0 }),
        notice(700, {
          kind: 'retrieval',
          queries: ['ventetid'],
          filters: [{ field: 'year', selectedOptions: ['2024'] }],
          hits: [{ id: 'c1', document: 'd1', score: 2 }],
        }),
        notice(710, { kind: 'read', auto: true, chunks: [{ id: 'c1', document: 'd1' }] }),
        notice(720, {
          event: 'agent/turn-completed',
          iteration: 0,
          'tool-calls': [
            {
              tool: 'search',
              args: { queries: ['ventetid'] },
              'ok?': true,
              'duration-ms': 290,
              'result-summary': 'Found 1',
            },
          ],
        }),
        usage(900, 300, 10),
        notice(910, { stage: 'read-signal', status: 'support-found', degraded: false }),
        notice(920, { event: 'agent/iteration-started', iteration: 1, 'max-iterations': 4 }),
        usage(1000, 600, 30),
        notice(1010, { stage: 'tool', tool: 'generate_response', iteration: 1 }),
        at(1100, 'kernel.part.delta', { text: 'Utkast' }),
        usage(1300, 700, 50),
        notice(1310, {
          event: 'agent/turn-completed',
          iteration: 1,
          'tool-calls': [{ tool: 'generate_response', args: {}, 'ok?': true, 'duration-ms': 300 }],
        }),
        notice(1320, {
          stage: 'gate',
          source: 'llm-sufficiency-gate',
          status: 'insufficient',
          strategy: 're-search',
        }),
        notice(1330, { stage: 'answer-discarded', iteration: 1 }),
      ];
    };

    it('shows rounds with reasoning, tool calls, searches and gates, and retracts a discarded answer', () => {
      const mapper = new RunMapper({ details: true });
      const changes: RunChange[] = agentRun().flatMap((e) => mapper.push(e));

      expect(mapper.steps.map((s) => [s.type, s.title])).toEqual([
        ['trigger', 'Startet'],
        ['model', 'Modellkall · runde 1'],
        ['search', 'Søk'],
        ['guard', 'Vurderte det som ble lest'],
        ['model', 'Modellkall · runde 2'],
        ['model', 'Skrev svaret'],
        ['guard', 'Kontrollerte kildene'],
        ['note', 'Svarutkast forkastet'],
      ]);
      const [, round, search, readSignal, , generate, gate] = mapper.steps;
      expect(round?.blocks).toContainEqual({
        kind: 'reasoning',
        label: 'Resonnering',
        text: 'Jeg søker først.',
      });
      expect(round?.blocks).toContainEqual({
        kind: 'list',
        label: 'Verktøykall (1)',
        items: [['Søk', '«ventetid»']],
        calls: true,
      });
      expect(round).toMatchObject({ tokens: 520, durationSeconds: 0.3, iteration: 0 });
      expect(search).toMatchObject({
        durationSeconds: 0.29,
        summary: '«ventetid» · 1 treff · leste 1 tekstbit fra 1 dokument',
      });
      expect(search?.blocks).toContainEqual({
        kind: 'tags',
        label: 'Filter',
        items: ['year: 2024'],
      });
      expect(search?.raw).toMatchObject({ call: { 'result-summary': 'Found 1' } });
      expect(readSignal).toMatchObject({ summary: 'Fant støtte i kildene', tokens: 310 });
      expect(generate).toMatchObject({ tokens: 750, durationSeconds: 0.3 });
      expect(gate?.summary).toBe('Kildene holder ikke · neste: søker på nytt');
      expect(changes.filter((c) => c.kind === 'delta')).toEqual([
        { kind: 'delta', text: 'Jeg søker først.', channel: 'reasoning' },
        { kind: 'delta', text: 'Utkast', channel: 'answer' },
      ]);
      expect(changes).toContainEqual({ kind: 'retract', reason: 'discarded' });
      expect(mapper.stats()).toMatchObject({
        iterations: 2,
        toolCalls: 2,
        chunksRead: 1,
        documents: 1,
      });
    });

    it('shows the finish reason on a model step', () => {
      seq = 0;
      const mapper = new RunMapper();
      [
        notice(100, { event: 'agent/iteration-started', iteration: 0, 'max-iterations': 4 }),
        at(
          400,
          'kernel.usage',
          {
            usage: { inputTokens: 500, outputTokens: 20 },
            port: 'model',
            model: { kind: 'model', id: 'gpt-test' },
            finishReason: 'length',
          },
          'audit',
        ),
      ].forEach((e) => mapper.push(e));

      const [round] = mapper.steps;
      expect(round).toMatchObject({ type: 'model', finishReason: 'length' });
      expect(round?.refusalCategory).toBeUndefined();
      expect(round?.blocks.find((b) => b.kind === 'kv')?.rows).toContainEqual([
        'Stopp',
        'kuttet ved maks lengde',
      ]);
    });

    it('shows a model refusal with its category', () => {
      seq = 0;
      const mapper = new RunMapper();
      [
        notice(100, { event: 'agent/iteration-started', iteration: 0, 'max-iterations': 4 }),
        at(
          400,
          'kernel.usage',
          {
            usage: { inputTokens: 4923, outputTokens: 0 },
            port: 'model',
            model: { kind: 'model', id: 'claude-opus-5-5' },
            finishReason: 'content_filter',
            refusalCategory: 'reasoning_extraction',
          },
          'audit',
        ),
        notice(410, { stage: 'model-refused', iteration: 0, category: 'reasoning_extraction' }),
      ].forEach((e) => mapper.push(e));

      const [round, refused] = mapper.steps;
      expect(round).toMatchObject({
        finishReason: 'content_filter',
        refusalCategory: 'reasoning_extraction',
      });
      expect(round?.blocks.find((b) => b.kind === 'kv')?.rows).toContainEqual([
        'Stopp',
        'avvist (reasoning_extraction)',
      ]);
      expect(refused).toMatchObject({
        title: 'Modellen avviste',
        summary: 'Modellen avviste forespørselen (reasoning_extraction)',
        warning: true,
      });
      expect(mapper.steps.map((s) => s.title)).not.toContain('Tomt svar');
    });

    it('shows a model refusal without a category', () => {
      seq = 0;
      const mapper = new RunMapper();
      mapper.push(notice(100, { stage: 'model-refused', iteration: 0 }));

      expect(mapper.steps[0]).toMatchObject({
        title: 'Modellen avviste',
        summary: 'Modellen avviste forespørselen',
      });
    });

    it("takes the finish reason and category from the model step's latest call", () => {
      seq = 0;
      const mapper = new RunMapper();
      const usageEnded = (ms: number, end: Record<string, string>) =>
        at(
          ms,
          'kernel.usage',
          {
            usage: { inputTokens: 10, outputTokens: 0 },
            port: 'model',
            model: { kind: 'model', id: 'claude-opus-5-5' },
            ...end,
          },
          'audit',
        );
      [
        notice(100, { stage: 'tool', tool: 'generate_response', iteration: 0 }),
        usageEnded(200, { finishReason: 'content_filter', refusalCategory: 'cyber' }),
        usageEnded(300, { finishReason: 'stop' }),
      ].forEach((e) => mapper.push(e));

      const step = mapper.steps.find((s) => s.title === 'Skrev svaret');
      expect(step?.finishReason).toBe('stop');
      expect(step?.refusalCategory).toBeUndefined();
    });

    it('upserts the same step id while it runs and when it finishes', () => {
      const mapper = new RunMapper();
      const changes = agentRun()
        .slice(0, 4)
        .flatMap((e) => mapper.push(e));
      const round = changes.filter(
        (c): c is Extract<RunChange, { kind: 'step' }> =>
          c.kind === 'step' && c.step.type === 'model',
      );

      expect(new Set(round.map((c) => c.step.id)).size).toBe(1);
      expect(round.at(-1)?.step.state).toBeUndefined();
      expect(round.at(-1)?.step.summary).toBe('gpt-test · 500 inn, 20 ut');
    });
  });

  it('names who decided at a gate and the read status it overrode', () => {
    const mapper = new RunMapper();
    [
      notice(0, {
        stage: 'gate',
        source: 'llm-sufficiency-gate',
        status: 'sufficient',
        strategy: 'finalize',
        overriddenReadStatus: 'gap-remaining',
      }),
      notice(1, {
        stage: 'gate',
        source: 'shadow-read-signals',
        status: 'insufficient',
        strategy: 'read-more',
      }),
    ].forEach((e) => mapper.push(e));

    const [overrode, plain] = mapper.steps.filter((s) => s.type === 'guard');
    expect(overrode?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['Avgjort av', 'Modellen som vurderer kildene'],
          ['Overstyrte lesesjekken', 'Mangler fortsatt noe'],
        ],
      },
    ]);
    expect(plain?.blocks).toEqual([{ kind: 'kv', rows: [['Avgjort av', 'Lesesjekken']] }]);
  });

  it('replaces a renumbered answer without a warning step', () => {
    const mapper = new RunMapper({ details: true });
    const changes = [
      notice(0, { stage: 'answer-discarded', reason: 'renumbered' }),
      at(1, 'kernel.part.delta', { text: 'Svar [1].' }),
    ].flatMap((e) => mapper.push(e));

    expect(changes).toContainEqual({ kind: 'retract', reason: 'discarded' });
    expect(mapper.steps.filter((s) => s.type === 'note')).toEqual([]);
  });

  it('replaces an answer that got markers on its uncited blocks without a warning step', () => {
    const mapper = new RunMapper({ details: true });
    const changes = [
      notice(0, { stage: 'answer-discarded', reason: 'uncited-blocks' }),
      at(1, 'kernel.part.delta', { text: 'Svar [1].\n\nMer [2].' }),
    ].flatMap((e) => mapper.push(e));

    expect(changes).toContainEqual({ kind: 'retract', reason: 'discarded' });
    expect(mapper.steps.filter((s) => s.type === 'note')).toEqual([]);
  });

  it('shows the sentence check with the share of located citations and the sentences without a citation', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, { stage: 'gate', status: 'sufficient' }),
      usage(4000, 900, 120),
      notice(4100, {
        stage: 'sentence-citations',
        located: 28,
        missed: 0,
        cited: 32,
        uncited: 1,
        claims: 40,
        uncitedClaims: 3,
      }),
    ].flatMap((e) => mapper.push(e));

    const step = mapper.steps.find((s) => s.type === 'guard' && s.title !== 'Kontrollerte kildene');
    expect(step).toMatchObject({
      title: 'Kontrollerte kildehenvisningene per setning',
      summary: '28 av 32 peker på setninger i kilden · 3 av 40 setninger uten kildehenvisning',
      tokens: 1020,
    });
    expect(mapper.steps.some((s) => s.title === 'Ukjent hendelse')).toBe(false);
  });

  it('leaves out the located share when no sentence carried a quote, so an answer the agent wrote does not read as a failed check', () => {
    seq = 0;
    const steps = mapRun([
      notice(0, {
        stage: 'sentence-citations',
        located: 0,
        missed: 0,
        cited: 5,
        uncited: 1,
        filled: 3,
        claims: 20,
        uncitedClaims: 5,
      }),
    ]).steps;

    expect(steps[0]?.summary).toBe(
      'La til kildehenvisninger i 3 avsnitt · 5 av 20 setninger uten kildehenvisning',
    );
  });

  it('shows the paragraphs without a citation when a run from before the sentence count has only those', () => {
    seq = 0;
    const steps = mapRun([
      notice(0, { stage: 'sentence-citations', located: 0, missed: 0, cited: 0, uncited: 2 }),
    ]).steps;

    expect(steps[0]).toMatchObject({ summary: '2 avsnitt uten kildehenvisning' });
  });

  it('gives the call that wrote the answer a step of its own, so the citation check shows only its own time and tokens', () => {
    seq = 0;
    const steps = mapRun([
      notice(0, { stage: 'gate', status: 'sufficient', strategy: 'finalize' }),
      usage(25_000, 19_678, 2_893),
      notice(25_010, { stage: 'answer-written', iteration: 1 }),
      usage(30_000, 14_000, 2_500),
      notice(30_010, { stage: 'citations', action: 'backfill', adopted: true }),
    ]).steps;

    expect(steps.map((s) => [s.title, s.tokens, s.durationSeconds])).toEqual([
      ['Kontrollerte kildene', undefined, 0],
      ['Skrev svaret', 22_571, 25],
      ['Kontrollerte kildehenvisningene', 16_500, 5],
    ]);
  });

  it('warns that an answer was cut at the output cap and names the cap', () => {
    seq = 0;
    const run = mapRun([notice(0, { stage: 'answer-truncated', maxTokens: 4000 })]);

    expect(run.steps[0]).toMatchObject({
      type: 'note',
      title: 'Svaret ble kuttet',
      summary: 'Svaret nådde lengdegrensen på 4\u00a0000 tokens og ble kuttet.',
      warning: true,
    });
  });

  it('says why a run stopped on its time budget, and what it skipped at the end', () => {
    seq = 0;
    const run = mapRun([
      notice(0, { stage: 'time-budget', reason: 'loop', seconds: 150, answerSeconds: 30 }),
      notice(1, {
        stage: 'time-budget',
        reason: 'finalize',
        seconds: 150,
        skipped: ['citations', 'citation-gaps', 'verifier'],
      }),
    ]);

    expect(run.steps.map((s) => [s.title, s.summary, s.warning])).toEqual([
      [
        'Tiden var brukt opp',
        'Agenten sluttet å søke og lese for å holde tidsgrensen på 150 sekunder.',
        true,
      ],
      [
        'Tiden var brukt opp',
        'Tidsgrensen på 150 sekunder var nådd, så dette ble ikke gjort: fotnotene, kontrollen av svaret.',
        true,
      ],
    ]);
  });

  it('a model round stopped when the time ran out says so instead of thinking', () => {
    seq = 0;
    const run = mapRun([
      notice(0, { event: 'agent/iteration-started', iteration: 4 }),
      notice(206, {
        stage: 'time-budget',
        reason: 'loop',
        seconds: 200,
        iteration: 4,
        stopped: 'model-call',
      }),
    ]);

    expect(run.steps.map((s) => [s.title, s.summary])).toEqual([
      ['Modellkall · runde 5', 'Stoppet da tiden var brukt opp'],
      [
        'Tiden var brukt opp',
        'Agenten sluttet å søke og lese for å holde tidsgrensen på 200 sekunder.',
      ],
    ]);
  });

  it.each([
    ['chunk-ids', {}, 'Gjorde tekstbit-id-er i svaret om til kildehenvisninger.'],
    ['unknown-markers', {}, 'Fjernet kildehenvisninger som ikke pekte på noen kilde.'],
    ['dead-markers', { count: 3 }, 'Fjernet 3 fotnotetegn som ikke pekte på noen kilde.'],
    ['no-answer', {}, 'Svarte med tjenestens egen tekst for spørsmål kildene ikke dekker.'],
  ])(
    'names an answer changed for %s as an adjustment, never as sources that did not hold',
    (reason, extra, summary) => {
      const mapper = new RunMapper({ details: true });
      const changes = [notice(0, { stage: 'answer-discarded', reason, ...extra })].flatMap((e) =>
        mapper.push(e),
      );

      expect(changes).toContainEqual({ kind: 'retract', reason: 'discarded' });
      expect(mapper.steps).toEqual([
        expect.objectContaining({ title: 'Justerte svaret', summary }),
      ]);
      expect(mapper.steps[0]?.warning).toBeUndefined();
    },
  );

  it('keeps the warning that the sources did not hold for a draft the gate discarded', () => {
    seq = 0;
    const steps = mapRun([notice(0, { stage: 'answer-discarded', iteration: 2 })]).steps;

    expect(steps[0]).toMatchObject({
      summary: 'Et svarutkast ble forkastet fordi kildene ikke holdt.',
      warning: true,
    });
  });

  it('calls a draft discarded for a reason it does not know discarded, without blaming the sources', () => {
    seq = 0;
    const steps = mapRun([notice(0, { stage: 'answer-discarded', reason: 'x-new' })]).steps;

    expect(steps[0]).toMatchObject({ summary: 'Et svarutkast ble forkastet.', warning: true });
  });

  it('shows a decline cut to its decline and offer as a cut, not as a rewrite for citations', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, { stage: 'citations', action: 'decline' }),
      notice(1, { stage: 'answer-discarded', reason: 'beyond-decline' }),
      at(2, 'kernel.part.delta', { text: 'Kudos har ingen oppskrift på brunost.' }),
    ].flatMap((e) => mapper.push(e));

    expect(mapper.steps.map((s) => [s.title, s.summary])).toEqual([
      ['Kontrollerte kildehenvisningene', 'Beholdt avslaget uten det som ble lagt til etter det'],
      ['Svarutkast forkastet', 'Svaret ble kortet ned til avslaget.'],
    ]);
  });

  it('shows refusal in the raw details of the citations step on the run timeline', () => {
    const mapper = new RunMapper({ details: true });
    mapper.push(
      notice(0, { stage: 'citations', action: 'backfill', adopted: true, refusal: false }),
    );

    expect(mapper.steps[0]).toMatchObject({
      title: 'Kontrollerte kildehenvisningene',
      summary: 'La til kildehenvisninger i svaret',
      raw: { refusal: false },
    });
  });

  it('shows the final verifier with its claims, what it removed and what is missing', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, {
        stage: 'verifier',
        outcome: 'partial',
        verdict: 'partial',
        called: true,
        claims: 4,
        removed: 1,
        gaps: ['budsjettet for 2025'],
      }),
      notice(1, { stage: 'answer-discarded', reason: 'unsupported-claims' }),
    ].flatMap((e) => mapper.push(e));

    expect(mapper.steps.map((s) => [s.title, s.summary, s.warning])).toEqual([
      ['Kontrollerte svaret mot kildene', 'Delvis svar: noe mangler eller ble tatt ut', true],
      [
        'Påstander tatt ut',
        'Påstander uten støtte i kildene ble tatt ut. Resten av svaret ble levert.',
        true,
      ],
    ]);
    expect(mapper.steps[0]?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['Påstander', '4'],
          ['Tatt ut', '1'],
        ],
      },
      { kind: 'list', label: 'Dette mangler', items: ['budsjettet for 2025'] },
    ]);
  });

  it('shows a verifier that could not check the answer as unchecked', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, {
        stage: 'verifier',
        outcome: 'partial',
        called: true,
        claims: 0,
        removed: 0,
        gaps: [],
        degraded: true,
      }),
    ].flatMap((e) => mapper.push(e));

    expect(mapper.steps.map((s) => [s.summary, s.warning])).toEqual([
      ['Svaret kunne ikke kontrolleres', true],
    ]);
  });

  it('calls claims the verifier trimmed removed with the rest delivered, not a discarded draft', () => {
    const mapper = new RunMapper({ details: true });
    mapper.push(notice(0, { stage: 'answer-discarded', reason: 'unsupported-claims' }));

    expect(mapper.steps[0]?.title).toBe('Påstander tatt ut');
    expect(mapper.steps[0]?.summary).toContain('levert');
  });

  it('shows why a verifier could not check the answer to those who see the details', () => {
    const failed = notice(0, {
      stage: 'verifier',
      outcome: 'partial',
      called: true,
      claims: 0,
      removed: 0,
      gaps: [],
      degraded: true,
      errors: ['model ai-gateway/x is not granted to this service'],
    });
    const detailed = new RunMapper({ details: true });
    detailed.push(failed);
    const plain = new RunMapper({ details: false });
    plain.push(failed);

    expect(detailed.steps[0]?.blocks).toContainEqual({
      kind: 'list',
      label: 'Feil',
      items: ['model ai-gateway/x is not granted to this service'],
    });
    expect(plain.steps[0]?.blocks).toEqual([]);
  });

  it('shows every model call a guard step adds its tokens up from', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, { stage: 'gate', status: 'sufficient' }),
      usage(1000, 11477, 135),
      usage(1100, 15000, 730),
      notice(1200, {
        stage: 'verifier',
        outcome: 'answer',
        called: true,
        claims: 3,
        removed: 0,
        gaps: [],
      }),
    ].flatMap((e) => mapper.push(e));

    const step = mapper.steps.find((s) => s.title === 'Kontrollerte svaret mot kildene');
    expect(step?.tokens).toBe(11477 + 135 + 15000 + 730);
    expect(step?.blocks.filter((b) => b.usage)).toHaveLength(2);
  });

  it('shows a verifier cut short with how many claims it checked', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, {
        stage: 'verifier',
        outcome: 'partial',
        called: true,
        claims: 34,
        checked: 30,
        removed: 0,
        gaps: [],
      }),
    ].flatMap((e) => mapper.push(e));

    expect(mapper.steps.map((s) => [s.summary, s.warning])).toEqual([
      ['30 av 34 påstander kontrollert', true],
    ]);
    expect(mapper.steps[0]?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['Påstander', '34'],
          ['Kontrollert', '30'],
          ['Tatt ut', '0'],
        ],
      },
    ]);
  });

  it('shows a not covered verdict reached without a model call', () => {
    const mapper = new RunMapper({ details: true });
    [
      notice(0, { stage: 'verifier', outcome: 'not-covered', called: false, claims: 0, gaps: [] }),
    ].flatMap((e) => mapper.push(e));

    expect(mapper.steps.map((s) => [s.title, s.summary])).toEqual([
      ['Kontrollerte svaret mot kildene', 'Kildene dekker ikke spørsmålet (uten modellkall)'],
    ]);
  });

  it('shows a clarification as the result', () => {
    seq = 0;
    const steps = mapRun([
      at(0, 'kernel.result', [
        { mime: 'text/plain', body: { kind: 'text', text: 'Hvilket år?' } },
        {
          mime: 'application/vnd.genai.sources+json',
          body: {
            kind: 'json',
            json: {
              sources: [],
              clarification: { question: 'Hvilket år?', options: ['2024', '2025'] },
            },
          },
        },
      ]),
    ]).steps;

    expect(steps.at(-1)).toMatchObject({
      title: 'Ba om en avklaring',
      blocks: [
        { kind: 'quote', label: 'Spørsmål til brukeren', text: 'Hvilket år?' },
        { kind: 'tags', label: 'Valg', items: ['2024', '2025'] },
      ],
    });
  });

  it('shows an event it does not know by its name, with raw data only for details', () => {
    seq = 0;
    const events = [notice(0, { event: 'x/new-thing', value: 1 })];

    expect(mapRun(events).steps[0]).toMatchObject({
      type: 'x/new-thing',
      title: 'Ukjent hendelse',
    });
    expect(mapRun(events).steps[0]?.raw).toBeUndefined();
    expect(mapRun(events, { details: true }).steps[0]?.raw).toEqual({
      event: 'x/new-thing',
      value: 1,
    });
  });

  it('shows failed follow-up models as a partial warning step, never a failed one, with the error only for people with details', () => {
    seq = 0;
    const events = [
      notice(0, {
        stage: 'follow-ups',
        model: 'billig',
        questions: 0,
        failed: [{ model: 'billig', error: 'model billig does not support reasoning' }],
      }),
    ];
    const run = mapRun(events, { details: true });

    expect(mapRun(events).steps[0]?.blocks).toEqual([]);

    expect(run.steps[0]).toMatchObject({
      title: 'Foreslo oppfølgingsspørsmål',
      summary: 'Modellen feilet',
      state: 'partial',
      warning: true,
      blocks: [{ kind: 'error', items: [['billig', 'model billig does not support reasoning']] }],
    });
    expect(run.stats().warnings).toContain('En modell for oppfølgingsspørsmålene feilet.');
  });

  it('shows the follow-up questions as «Foreslo oppfølgingsspørsmål» with how many, not as an unknown event', () => {
    seq = 0;
    const steps = mapRun([
      notice(0, { stage: 'follow-ups', model: 'billig', questions: 3, 'duration-ms': 800 }),
      notice(1, { stage: 'follow-ups', model: 'billig', questions: 0, timedOut: true }),
    ]).steps;

    expect(steps[0]).toMatchObject({
      title: 'Foreslo oppfølgingsspørsmål',
      summary: '3 spørsmål',
    });
    expect(steps[1]).toMatchObject({
      title: 'Foreslo oppfølgingsspørsmål',
      summary: 'Ingen forslag',
    });
  });

  it('names a cleared context and the plan coverage instead of showing them as unknown events', () => {
    seq = 0;
    const steps = mapRun([
      notice(0, {
        stage: 'context-cleared',
        iteration: 1,
        results: 3,
        'tokens-before': 40000,
        'tokens-after': 9000,
      }),
      notice(1, { stage: 'plan-coverage', questions: 3, uncovered: [] }),
    ]).steps;

    expect(steps.map((s) => [s.title, s.summary])).toEqual([
      ['Ryddet i konteksten', 'Tok ut 3 verktøysvar, 40\u00a0000 til 9\u00a0000 tokens'],
      ['Dekning av planen', 'Alle 3 delspørsmål har kilde'],
    ]);
  });

  it('counts a partial verifier outcome, a missing sub-question and an unmatched filter value as warnings', () => {
    seq = 0;
    const run = mapRun([
      notice(0, { stage: 'verifier', outcome: 'partial', claims: 2, removed: 1, gaps: [] }),
      notice(1, {
        kind: 'coverage',
        coverage: [{ question: 'Hva sier KI-rådet?', status: 'missing', documents: 0 }],
      }),
      notice(2, { kind: 'retrieval', queries: ['frist'], hits: [], unmatched: ['NAVs'] }),
    ]);

    expect(run.stats().warnings).toEqual([
      'Delvis svar: noe mangler eller ble tatt ut',
      '1 delspørsmål mangler kilde.',
      'Fant ikke NAVs i datasettet, så det ble søkt uten filter for dem.',
    ]);
  });

  it('shows the applied settings only to people with details', () => {
    seq = 0;
    const events = [
      at(
        0,
        'x.settings.applied',
        { effective: { 'retrieval.retrieveTopK': { value: 30, source: 'call' } } },
        'audit',
      ),
    ];

    expect(mapRun(events, { details: true }).steps[0]).toMatchObject({
      title: 'Innstillinger',
      summary: '1 innstilling satt',
      blocks: [{ kind: 'kv', rows: [['retrieval.retrieveTopK', '30 (fra kallet)']] }],
    });
    expect(mapRun(events).steps).toEqual([]);
  });

  it('shows removed claims only to people with details', () => {
    seq = 0;
    const events = [
      notice(0, {
        stage: 'verifier',
        outcome: 'partial',
        claims: 2,
        removed: 1,
        gaps: [],
        removedClaims: ['Fristen er alltid 30 dager.'],
      }),
    ];
    const label = (details: boolean) =>
      mapRun(events, { details }).steps[0]?.blocks.some((b) => b.label === 'Tatt ut av svaret');

    expect(label(true)).toBe(true);
    expect(label(false)).toBe(false);
  });

  it('shows a verifier notice without removed claims as before', () => {
    seq = 0;
    const step = mapRun(
      [notice(0, { stage: 'verifier', outcome: 'partial', claims: 2, removed: 1, gaps: [] })],
      { details: true },
    ).steps[0];

    expect(step?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['Påstander', '2'],
          ['Tatt ut', '1'],
        ],
      },
    ]);
  });

  it('shows a checked row as «Rad sjekket» with its document and place, not as an unknown event', () => {
    seq = 0;
    const events = [
      notice(0, {
        kind: 'row',
        step: 'sjekk',
        document: 'Årsrapport 2024',
        columns: [{ nb: 'Svar', en: 'Answer' }],
        values: ['Ja'],
        item: 1,
        items: 3,
      }),
      notice(100, { kind: 'row', step: 'sjekk', values: ['Nei'] }),
    ];

    expect(mapRun(events).steps.map((s) => [s.title, s.summary])).toEqual([
      ['Rad sjekket', 'Årsrapport 2024 · Rad 2 av 3'],
      ['Rad sjekket', ''],
    ]);
  });

  it('shows a tool call and the steps of a remote agent as steps of their own, without argument values', () => {
    seq = 0;
    const events = [
      notice(0, {
        kind: 'external-step',
        origin: 'tool',
        step: 'sok',
        tool: 'saker.sok',
        ok: true,
        ms: 400,
        arguments: ['q', 'limit'],
      }),
      notice(500, {
        kind: 'external-step',
        origin: 'remote-agent',
        title: 'Slo opp fristen',
        summary: 'fant 2 treff',
        ok: true,
      }),
      notice(600, {
        kind: 'external-step',
        origin: 'remote-agent',
        host: 'agent.example.no',
        ok: false,
        ms: 100,
      }),
    ];

    const { steps } = mapRun(events);

    expect(steps.map((s) => [s.type, s.title, s.summary, s.state])).toEqual([
      ['tool', 'Verktøy «saker.sok»', 'Ferdig', undefined],
      ['tool', 'Slo opp fristen', 'fant 2 treff', undefined],
      ['error', 'Egen motor «agent.example.no»', 'Kallet feilet', 'failed'],
    ]);
    expect(steps[0]?.blocks).toEqual([
      { kind: 'tags', label: 'Sendte felt', items: ['q', 'limit'] },
    ]);
    expect(steps[0]?.durationSeconds).toBe(0.4);
    expect(mapRun(events).stats().toolCalls).toBe(1);
  });
});

describe('the reading step of a question that waited on its files (#1316)', () => {
  const readRun = (reading: unknown) => {
    seq = 0;
    return [
      at(0, 'kernel.task.status', { status: 'queued' }),
      at(
        5,
        'kernel.task.input',
        { input: { data: { query: 'Hva står i rapporten?', history: [] } }, reading },
        'audit',
      ),
      at(10, 'kernel.task.status', { status: 'running' }),
      usage(2010, 900, 40),
      at(2020, 'kernel.result', answerParts),
      at(2030, 'kernel.task.status', { status: 'completed' }),
    ];
  };
  const byDocling = {
    waitedMs: 79_000,
    files: [{ name: 'rapport.pdf', by: 'docling', queuedMs: 400, readMs: 78_000, busyWaits: 1 }],
  };

  it('a run whose question brought a file read now starts with a reading step: the file, by whom, its seconds and busy waits, the name only in its block', () => {
    const [first] = mapRun(readRun(byDocling)).steps;

    expect(first).toMatchObject({
      type: 'reading',
      title: 'Leste 1 fil',
      at: 0,
      durationSeconds: 79,
    });
    expect(first?.blocks).toEqual([
      { kind: 'kv', rows: [['rapport.pdf', 'Docling · 78 s · i kø 0,4 s · 1 gang opptatt']] },
    ]);
  });

  it('the timeline of such a run counts from the question: the reading at 0 s, «Startet» at its seconds', () => {
    const steps = mapRun(readRun(byDocling)).steps;

    expect(steps.slice(0, 2).map((s) => [s.type, s.at])).toEqual([
      ['reading', 0],
      ['trigger', 79],
    ]);
    // Every step of the run itself comes after the reading, at its time from the question.
    expect(steps.find((s) => s.type === 'model')?.at).toBe(79.01);
    expect(steps.find((s) => s.type === 'result')?.at).toBe(81.02);
  });

  it('without took.json (an old worker) the reading step shows the API’s own wait', () => {
    const [first] = mapRun(readRun({ waitedMs: 12_000, files: [{ name: 'brev.pdf' }] })).steps;

    expect(first).toMatchObject({ type: 'reading', title: 'Leste 1 fil', durationSeconds: 12 });
    expect(first?.summary).toBe('Spørsmålet ventet 12 s på filen');
    expect(first?.blocks).toEqual([{ kind: 'kv', rows: [['brev.pdf', 'Lest av arbeideren']] }]);
  });

  it('several files make one reading step that names each', () => {
    const [first] = mapRun(
      readRun({
        waitedMs: 20_000,
        files: [
          { name: 'a.pdf', by: 'text-layer', queuedMs: 0, readMs: 2_000, busyWaits: 0 },
          { name: 'b.docx', by: 'mammoth', queuedMs: 0, readMs: 1_000, busyWaits: 0 },
        ],
      }),
    ).steps;

    expect(first?.title).toBe('Leste 2 filer');
    expect(first?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['a.pdf', 'Tekstlaget i PDF-en · 2 s · i kø 0 s'],
          ['b.docx', 'Word-leseren · 1 s · i kø 0 s'],
        ],
      },
    ]);
  });

  it('an HTML file’s reading step names the HTML reader (#1527)', () => {
    const [first] = mapRun(
      readRun({
        waitedMs: 3_000,
        files: [{ name: 'side.html', by: 'html', queuedMs: 0, readMs: 1_000, busyWaits: 0 }],
      }),
    ).steps;

    expect(first?.blocks).toEqual([
      { kind: 'kv', rows: [['side.html', 'HTML-leseren · 1 s · i kø 0 s']] },
    ]);
  });

  it('an erased run’s reading step leaves the file name out', () => {
    const live = mapRun(readRun(byDocling), { erased: true }).steps;
    seq = 0;
    const gone = mapRun(
      [
        at(0, 'kernel.task.status', { status: 'queued' }),
        at(5, 'kernel.task.input', { erased: true }, 'audit'),
        at(10, 'kernel.task.status', { status: 'running' }),
      ],
      { erased: true },
    ).steps;

    expect(live[0]).toMatchObject({ type: 'reading', title: 'Leste 1 fil', blocks: [] });
    expect(JSON.stringify([...live, ...gone])).not.toContain('rapport.pdf');
  });

  it('while the run streams, the reading step comes before «Startet», as when the run is loaded', () => {
    // A live view adds an unknown id at the end and keeps a known one where it is.
    const mapper = new RunMapper();
    let shown: TimelineStep[] = [];
    for (const change of readRun(byDocling)
      .slice(0, 3)
      .flatMap((e) => mapper.push(e))) {
      if (change.kind === 'remove') shown = shown.filter((s) => s.id !== change.id);
      if (change.kind !== 'step') continue;
      const known = shown.findIndex((s) => s.id === change.step.id);
      if (known >= 0) shown[known] = change.step;
      else shown.push(change.step);
    }

    expect(shown.slice(0, 2).map((s) => [s.type, s.at])).toEqual([
      ['reading', 0],
      ['trigger', 79],
    ]);
  });

  it('a run with no reading has no reading step and starts at 0 s', () => {
    const steps = mapRun(ragRun()).steps;
    expect(steps.some((s) => s.type === 'reading')).toBe(false);
    expect(steps[0]).toMatchObject({ type: 'trigger', at: 0 });
  });
});

describe('a step of a tool with its own data (#758)', () => {
  it("names a data tool's step by its label in the run view", () => {
    seq = 0;
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(420, { stage: 'tool', tool: 'state-accounts', iteration: 0 }),
      notice(900, {
        event: 'tool/looked-up',
        tool: 'state-accounts',
        iteration: 0,
        label: 'Slo opp i Statsregnskapet (DFØ)',
      }),
      notice(1000, {
        event: 'agent/turn-completed',
        iteration: 0,
        'tool-calls': [{ tool: 'state-accounts', args: {}, 'ok?': true, 'duration-ms': 480 }],
      }),
    ]);

    const titles = run.steps.map((s) => s.title);
    expect(titles).toContain('Slo opp i Statsregnskapet (DFØ)');
    expect(titles.filter((t) => t.includes('state-accounts'))).toEqual([]);
  });

  it('names each call of one data tool in a turn by its own label, also after a call with none', () => {
    seq = 0;
    const started = (ts: number) =>
      notice(ts, { stage: 'tool', tool: 'state-accounts', iteration: 1 });
    const looked = (ts: number, label: string) =>
      notice(ts, { event: 'tool/looked-up', tool: 'state-accounts', iteration: 1, label });
    const run = mapRun([
      at(0, 'kernel.task.status', { status: 'running' }),
      notice(100, { stage: 'tool', tool: 'state-accounts', iteration: 0 }),
      started(300),
      looked(310, 'Slo opp i 2022'),
      started(400),
      started(500),
      looked(510, 'Slo opp i 2024'),
    ]);

    expect(run.steps.filter((s) => s.iteration === 1).map((s) => s.title)).toEqual([
      'Slo opp i 2022',
      'Verktøy «state-accounts»',
      'Slo opp i 2024',
    ]);
  });
});

describe('what the model got', () => {
  it('leaves what the model was given out of the timeline, not as an unknown event', () => {
    seq = 0;
    const steps = mapRun(
      [notice(0, { kind: 'model-context', items: [{ type: 'dataset', chars: 3, text: 'abc' }] })],
      { details: true },
    ).steps;

    expect(steps).toEqual([]);
    expect(JSON.stringify(steps)).not.toContain('abc');
  });
});
