import type { Event, Task } from '@genai/contracts';
import type { Kernel } from '@genai/kernel';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { localeMiddleware } from './i18n/index.js';
import { kernelTaskReader, toTimeline, warningText, withoutFeedback } from './timeline.js';

const task = {
  id: 'tp1',
  service: { capability: { id: 'testetaten/rapportassistenten', version: '4' } },
  status: 'completed',
  principal: { kind: 'employee', issuer: 'test', subject: 'kari' },
  createdAt: '2026-10-07T12:32:00.000Z',
  endedAt: '2026-10-07T12:32:03.400Z',
  usage: {},
} as unknown as Task;

const retrievalResult = (attribution: unknown) =>
  ({
    seq: 4,
    ts: '2026-10-07T12:32:00.500Z',
    type: 'kernel.result',
    data: [
      {
        mime: 'application/vnd.genai.retrieval+json',
        body: { kind: 'json', json: { queries: ['digital veiledning'], attribution } },
      },
    ],
  }) as unknown as Event;

describe('run timeline search notes', () => {
  it('skipped documents become one Søkemerknad step of type searchnote', () => {
    const timeline = toTimeline(
      task,
      [
        retrievalResult({
          content: 14,
          skipped: [
            { document: 'Evaluering av veiledningstjenesten (2019).pdf', reason: 'no_text' },
            { document: 'Brukerundersøkelse 2021 – vedlegg.xlsx', reason: 'unsupported_type' },
            { document: 'Notat om chatbot (2022)', reason: 'outside_access' },
            { document: 'Notat om chatbot (2022)', reason: 'outside_access' },
            { document: 'Skadet rapport.docx', reason: 'conversion_failed' },
          ],
        }),
      ],
      new Date('2026-10-07T12:32:04.000Z'),
    );

    const notes = timeline.steps.filter((s) => s.type === 'searchnote');
    expect(notes).toEqual([
      expect.objectContaining({
        title: 'Søkemerknad',
        summary: '4 dokumenter hoppet over',
        blocks: [
          {
            kind: 'list',
            label: 'Søkemotoren hoppet over',
            items: [
              ['Evaluering av veiledningstjenesten (2019).pdf', 'Skannet PDF uten tekst'],
              ['Brukerundersøkelse 2021 – vedlegg.xlsx', 'Filtypen kan ikke søkes i'],
              ['Notat om chatbot (2022)', 'Utenfor tilgangen til tjenesten'],
              ['Skadet rapport.docx', 'Kunne ikke lese dokumentet'],
            ],
          },
        ],
      }),
    ]);
    expect(timeline.steps.map((s) => s.type)).toEqual(['searchnote', 'search', 'result']);
  });

  it('keeps string warnings as notices next to the search note', () => {
    const timeline = toTimeline(
      task,
      [
        retrievalResult({
          warnings: ['skipped phrase search: dataset lacks profile phrase'],
          skipped: [{ document: 'tom.md', reason: 'no_text' }],
        }),
      ],
      new Date('2026-10-07T12:32:04.000Z'),
    );

    expect(timeline.steps.map((s) => [s.type, s.summary])).toEqual([
      ['searchnote', '1 dokument hoppet over'],
      [
        'note',
        'Søket «phrase» ble hoppet over fordi dokumentsamlingen mangler søkeprofilen phrase.',
      ],
      ['search', '1 søk: «digital veiledning»'],
      ['result', 'Svaret ble levert'],
    ]);
    expect(timeline.steps[0]?.blocks[0]?.items).toEqual([['tom.md', 'Dokumentet har ingen tekst']]);
  });
});

describe('search notes in Norwegian', () => {
  it('translates the retrieval warnings people see in the log', () => {
    expect(
      warningText('skipped org auto-filter on orgs_long: dataset lacks a multiselect field'),
    ).toBe('Filteret på virksomhet ble ikke brukt fordi feltet orgs_long ikke har flere verdier.');
    expect(warningText('skipped org auto-filter: engine lacks facets')).toMatch(/^Filteret på/);
    expect(warningText('skipped doc-title fan-out: engine lacks range')).toMatch(/dokumenttitler/);
    expect(warningText('something new')).toBeUndefined();
  });

  it('keeps an unknown warning as a quote under a Norwegian summary', () => {
    const timeline = toTimeline(
      task,
      [retrievalResult({ content: 1, warnings: ['something new'] })],
      new Date('2026-10-07T12:32:04.000Z'),
    );
    expect(timeline.steps.find((s) => s.type === 'note')).toEqual(
      expect.objectContaining({
        summary: 'Søket ble justert underveis.',
        blocks: [{ kind: 'quote', text: 'something new' }],
      }),
    );
  });
});

describe('audit events the timeline reads', () => {
  it("keeps a search's engine message and leaves other audit events out", async () => {
    const audit = (type: string) =>
      ({ seq: 1, ts: '', type, data: {}, audience: 'audit' }) as unknown as Event;
    const kernel = {
      events: async () =>
        (async function* () {
          yield audit('x.search.error');
          yield audit('x.guardrails.rule');
        })(),
    } as unknown as Kernel;

    const events = await kernelTaskReader(kernel, {
      kind: 'operator',
      issuer: 'platform',
      subject: 'task-reader',
    }).events('t1');

    expect(events.map((e) => e.type)).toEqual(['x.search.error']);
  });

  it('keeps the follow-up notice and the applied settings, and leaves other audit notices out', async () => {
    const audit = (type: string, data: unknown) =>
      ({ seq: 1, ts: '', type, data, audience: 'audit' }) as unknown as Event;
    const kernel = {
      events: async () =>
        (async function* () {
          yield audit('kernel.notice', { stage: 'follow-ups', questions: 3 });
          yield audit('kernel.notice', { stage: 'private-check' });
          yield audit('x.settings.applied', { effective: {} });
        })(),
    } as unknown as Kernel;

    const events = await kernelTaskReader(kernel, {
      kind: 'operator',
      issuer: 'platform',
      subject: 'task-reader',
    }).events('t1');

    expect(events.map((e) => [e.type, (e.data as { stage?: string }).stage])).toEqual([
      ['kernel.notice', 'follow-ups'],
      ['x.settings.applied', undefined],
    ]);
  });
});

describe('a failed run in the timeline', () => {
  const failed = { ...task, status: 'failed' } as Task;
  const at = (seq: number, type: string, data: unknown, audience?: string) =>
    ({
      seq,
      ts: `2026-10-07T12:32:0${seq}.000Z`,
      type,
      data,
      ...(audience ? { audience } : {}),
    }) as unknown as Event;
  const events = [
    at(1, 'kernel.notice', { kind: 'step', step: 'finn', block: 'documents@1', status: 'started' }),
    at(2, 'kernel.notice', { kind: 'step', step: 'finn', block: 'documents@1', status: 'done' }),
    at(
      3,
      'kernel.error',
      { code: 'strategy_error', message: 'step les failed: document 42 has no text' },
      'audit',
    ),
    at(3, 'kernel.error', { code: 'strategy_error', message: 'the service failed' }),
  ];

  it('names the step that failed and shows why to people who manage services', () => {
    const timeline = toTimeline(failed, events, new Date('2026-10-07T12:32:04.000Z'), undefined, {
      details: true,
    });

    expect(timeline.steps.map((s) => [s.type, s.title, s.summary])).toEqual([
      ['step', 'Steg «finn» (documents@1)', 'Ferdig'],
      ['error', 'Steget «les» feilet', 'Steget «les» feilet. Tjenesten feilet underveis.'],
    ]);
    expect(timeline.steps.at(-1)?.blocks).toEqual([
      { kind: 'quote', text: 'step les failed: document 42 has no text' },
    ]);
  });

  it("shows the provider's status as a note when its error body was empty", () => {
    const provided = [
      ...events.slice(0, 2),
      at(
        3,
        'kernel.error',
        {
          code: 'strategy_error',
          message: 'step les failed: the model is unavailable',
          provider: { status: 502 },
        },
        'audit',
      ),
      at(3, 'kernel.error', { code: 'strategy_error', message: 'the service failed' }),
    ];
    const timeline = toTimeline(failed, provided, new Date('2026-10-07T12:32:04.000Z'), undefined, {
      details: true,
    });

    expect(timeline.steps.at(-1)?.blocks).toEqual([
      { kind: 'quote', text: 'step les failed: the model is unavailable' },
      { kind: 'note', text: 'Leverandøren svarte 502' },
    ]);
  });

  it('gives others the reason without the error text', () => {
    const timeline = toTimeline(failed, events, new Date('2026-10-07T12:32:04.000Z'));

    expect(timeline.steps.at(-1)).toMatchObject({ type: 'error', blocks: [] });
    expect(JSON.stringify(timeline)).not.toContain('document 42');
  });
});

describe('failed and skipped steps in the timeline', () => {
  const at = (seq: number, data: unknown) =>
    ({
      seq,
      ts: `2026-10-07T12:32:0${seq}.000Z`,
      type: 'kernel.notice',
      data,
    }) as unknown as Event;
  const events = [
    at(1, { kind: 'step', step: 'les', path: 'hver#0/les', status: 'done' }),
    at(2, {
      kind: 'step',
      step: 'hver',
      path: 'hver#1',
      item: 1,
      status: 'failed',
      error: 'scanned pdf without text',
    }),
    at(3, { kind: 'step', step: 'hver', path: 'hver', status: 'done' }),
    at(4, { kind: 'step', step: 'tabell', path: 'tabell', status: 'failed', error: 'no column' }),
    at(5, { kind: 'step', step: 'tabell', path: 'tabell', status: 'skipped' }),
  ];

  it('marks a skipped loop item, the partial loop and the failed step with state and depth', () => {
    const timeline = toTimeline(task, events, new Date('2026-10-07T12:32:06.000Z'));

    expect(timeline.steps.map((s) => [s.title, s.state, s.depth])).toEqual([
      ['Steg «les»', undefined, 1],
      ['Element 2 i «hver»', 'skipped', 1],
      ['Steg «hver»', 'partial', undefined],
      ['Steget «tabell» feilet', 'failed', undefined],
      ['Steg «tabell»', 'skipped', undefined],
    ]);
    expect(timeline.steps[2]?.summary).toBe('Ferdig, 1 element hoppet over');
    expect(JSON.stringify(timeline)).not.toContain('scanned pdf');
  });

  it('shows the item error to people who manage services', () => {
    const timeline = toTimeline(task, events, new Date('2026-10-07T12:32:06.000Z'), undefined, {
      details: true,
    });

    expect(timeline.steps[1]?.blocks).toEqual([
      { kind: 'quote', text: 'scanned pdf without text' },
    ]);
  });
});

const usageEvent = (seq: number, model: string, usage: Record<string, number>) =>
  ({
    seq,
    ts: '2026-10-07T12:32:01.000Z',
    type: 'kernel.usage',
    data: { usage, model: { kind: 'model', id: model } },
  }) as unknown as Event;

describe('run timeline cost', () => {
  const at = new Date('2026-10-07T12:32:04.000Z');
  const used = (usage: Record<string, number | Record<string, number>>) =>
    ({ ...task, usage }) as Task;

  it('adds up what each call cost, below one øre too', () => {
    const timeline = toTimeline(
      used({ inputTokens: 7234, outputTokens: 930, costMicroNok: 257_905 }),
      [
        usageEvent(1, 'foundry-openai/gpt-4o', {
          inputTokens: 7134,
          outputTokens: 920,
          costMicroNok: 257_373,
        }),
        usageEvent(2, 'foundry-openai/gpt-4.1-mini', {
          inputTokens: 100,
          outputTokens: 10,
          costMicroNok: 532,
        }),
      ],
      at,
    );

    expect(timeline).toMatchObject({ costMicroNok: 257_905, costOre: 26, priced: true });
    expect(timeline.stats).toMatchObject({
      unpricedTokens: 0,
      byModel: [
        expect.objectContaining({ model: 'foundry-openai/gpt-4o', costMicroNok: 257_373 }),
        expect.objectContaining({ model: 'foundry-openai/gpt-4.1-mini', costMicroNok: 532 }),
      ],
    });
  });

  it('marks a run on an unpriced model as unpriced instead of free', () => {
    const timeline = toTimeline(
      used({ inputTokens: 37_758, outputTokens: 1346 }),
      [usageEvent(1, 'foundry-openai/gpt-5.6-sol', { inputTokens: 37_758, outputTokens: 1346 })],
      at,
    );

    expect(timeline).toMatchObject({ costMicroNok: null, priced: false });
    expect(timeline.stats).toMatchObject({ unpricedTokens: 39_104 });
  });

  it('shows open units of a run, and marks a unit without a price as not priced', () => {
    const timeline = toTimeline(
      used({ units: { page: 4 }, audioSeconds: 12 }),
      [usageEvent(1, 'lab/ocr', { units: { page: 4 }, audioSeconds: 12 } as never)],
      at,
    );

    expect(timeline).toMatchObject({
      priced: false,
      units: { page: 4, 'audio-second': 12 },
      unpricedUnits: { page: 4, 'audio-second': 12 },
    });
    expect(timeline.stats).toMatchObject({ units: { page: 4 }, unpricedUnits: { page: 4 } });
  });

  it('shows open units that all have a price as priced', () => {
    const timeline = toTimeline(
      used({ units: { page: 4 }, costMicroNok: 40_000 }),
      [usageEvent(1, 'lab/ocr', { units: { page: 4 }, costMicroNok: 40_000 } as never)],
      at,
    );

    expect(timeline).toMatchObject({ priced: true, units: { page: 4 } });
    expect(timeline).not.toHaveProperty('unpricedUnits');
  });

  it('keeps the priced part of a run that also used an unpriced model', () => {
    const timeline = toTimeline(
      used({ inputTokens: 1500, outputTokens: 150, costMicroNok: 5320 }),
      [
        usageEvent(1, 'foundry-openai/gpt-4.1-mini', {
          inputTokens: 1000,
          outputTokens: 100,
          costMicroNok: 5320,
        }),
        usageEvent(2, 'foundry-openai/gpt-5.6-sol', { inputTokens: 500, outputTokens: 50 }),
      ],
      at,
    );

    expect(timeline).toMatchObject({ costMicroNok: 5320, priced: false });
  });

  it('shows the cost to a reader who cannot see the calls', () => {
    const timeline = toTimeline(
      used({ inputTokens: 10, outputTokens: 5, costMicroNok: 714 }),
      [],
      at,
    );

    expect(timeline).toMatchObject({ costMicroNok: 714, priced: true });
  });
});

describe('decisions in the timeline', () => {
  const at = (seq: number, data: unknown) =>
    ({ seq, ts: `2026-10-07T12:32:0${seq}.000Z`, type: 'kernel.notice', data }) as unknown as Event;
  const decision = {
    kind: 'decision',
    rule: 'purpose-check',
    operation: 'decide',
    model: 'foundry-openai/gpt-6-luna',
    question: 'within_purpose',
    threshold: 0.8,
    decidedBy: 'model',
  };

  it('the decision shows in the run timeline', () => {
    const timeline = toTimeline(
      task,
      [
        at(1, {
          ...decision,
          answer: 'uncertain',
          probability: 0.62,
          refusal: false,
          outcome: 'person',
        }),
        at(2, { ...decision, answer: 'refused', refusal: true, outcome: 'person' }),
        at(3, {
          ...decision,
          answer: 'within',
          refusal: false,
          outcome: 'continue',
          decidedBy: 'person',
        }),
      ],
      new Date('2026-10-07T12:32:04.000Z'),
    );
    const steps = timeline.steps.filter((s) => s.type === 'decision');
    expect(steps.map((s) => [s.title, s.summary])).toEqual([
      ['Beslutning om formålet', 'Usikkert'],
      ['Beslutning om formålet', 'Modellen ville ikke svare'],
      ['En person avgjorde formålet', 'Innenfor formålet'],
    ]);
    expect(steps[0]?.model).toBe('foundry-openai/gpt-6-luna');
    expect(steps[0]?.blocks).toEqual([
      {
        kind: 'kv',
        rows: [
          ['Operasjon', 'decide'],
          ['Spørsmål', 'within_purpose'],
          ['Svar', 'Usikkert'],
          ['Sannsynlighet', '0,62'],
          ['Modellen ville ikke svare', 'Nei'],
          ['Utfall', 'Sendt til en person'],
        ],
      },
    ]);
    expect(steps[1]?.blocks[0]?.rows).toContainEqual(['Modellen ville ikke svare', 'Ja']);
    expect(steps[1]?.blocks[0]?.rows?.map((r) => r[0])).not.toContain('Sannsynlighet');
  });
});

describe('feedback on a run', () => {
  const given = {
    seq: 5,
    ts: '2026-10-07T12:40:00.000Z',
    task: 'tp1',
    type: 'kernel.feedback',
    data: { rating: 'down', comment: 'Feil', by: { kind: 'employee', id: 'test:kari' } },
  } as unknown as Event;
  const input = {
    seq: 1,
    ts: '2026-10-07T12:32:00.000Z',
    task: 'tp1',
    type: 'kernel.task.input',
    audience: 'audit',
    data: {},
  } as unknown as Event;

  it("a run's timeline does not show the feedback given on it", async () => {
    const kernel = {
      task: async () => task,
      events: async function* () {
        yield input;
        yield given;
      },
    } as unknown as Kernel;
    const reader = kernelTaskReader(kernel, { kind: 'employee' } as never);

    const events = await reader.events('tp1');
    const timeline = toTimeline(task, events, new Date('2026-10-07T12:41:00.000Z'), undefined, {
      details: true,
    });
    const shown: Event[] = [];
    for await (const e of withoutFeedback(
      (async function* () {
        yield input;
        yield given;
      })(),
    ))
      shown.push(e);

    expect(events.map((e) => e.type)).toEqual(['kernel.task.input']);
    expect(shown.map((e) => e.type)).toEqual(['kernel.task.input']);
    expect(JSON.stringify(timeline)).not.toContain('Feil');
    expect(JSON.stringify(timeline)).not.toContain('test:kari');
  });
});

describe('run timeline for techniques', () => {
  const notice = (seq: number, data: Record<string, unknown>) =>
    ({
      seq,
      ts: `2026-10-07T12:32:0${seq}.000Z`,
      type: 'kernel.notice',
      data,
    }) as unknown as Event;
  const at = new Date('2026-10-07T12:32:09.000Z');

  it('a step the preset switched off shows as skipped with the preset as the reason', () => {
    const timeline = toTimeline(
      task,
      [
        notice(1, {
          kind: 'step',
          step: 'plan',
          path: 'plan',
          status: 'skipped',
          reason: 'preset',
        }),
      ],
      at,
    );
    expect(timeline.steps).toEqual([
      expect.objectContaining({
        type: 'step',
        title: 'Steg «plan»',
        summary: 'Slått av i forhåndsvalget',
        state: 'skipped',
      }),
    ]);
  });

  it('evidence notices make the ledger and a step each', () => {
    const timeline = toTimeline(
      task,
      [
        notice(1, {
          stage: 'evidence',
          step: 'research',
          read: ['c1', 'c2'],
          cited: ['c1'],
          claims: { checked: 3, supported: 2 },
        }),
        notice(2, { stage: 'evidence', step: 'check', read: ['c1'], cited: [] }),
      ],
      at,
    );
    expect(timeline.evidence).toEqual([
      { step: 'research', read: ['c1', 'c2'], cited: ['c1'], claims: { checked: 3, supported: 2 } },
      { step: 'check', read: ['c1'], cited: [] },
    ]);
    expect(timeline.steps.map((s) => s.summary)).toEqual([
      'Leste 2, siterte 1, 2 av 3 påstander har støtte',
      'Leste 1, siterte 0',
    ]);
  });

  it('an evidence step says how many claims a cut check covered, never 0 of 0', () => {
    const timeline = toTimeline(
      task,
      [
        notice(1, {
          stage: 'evidence',
          step: 'research',
          read: ['c1'],
          cited: ['c1'],
          claims: { checked: 0, supported: 0, total: 34 },
        }),
      ],
      at,
    );
    expect(timeline.steps.map((s) => s.summary)).toEqual([
      'Leste 1, siterte 1, 0 av 34 påstander kontrollert, 0 har støtte',
    ]);
  });

  it('a run without evidence notices has no ledger', () => {
    expect(toTimeline(task, [], at)).not.toHaveProperty('evidence');
  });

  it('a guarantee that held back an answer shows in the timeline', () => {
    const timeline = toTimeline(
      task,
      [notice(1, { kind: 'guarantee', guarantee: 'citations@1', status: 'refused' })],
      at,
    );
    expect(timeline.steps).toEqual([
      expect.objectContaining({
        type: 'guard',
        title: 'Garanti citations@1',
        summary: 'Svaret ble holdt tilbake fordi det ikke viser til kildene',
      }),
    ]);
  });
});

describe('model call roles', () => {
  it('a model call inside a planning step is the planner, and the call that writes has no role', () => {
    const at = (seq: number, data: unknown) =>
      ({
        seq,
        ts: `2026-10-07T12:32:0${seq}.000Z`,
        type: 'kernel.notice',
        data,
      }) as unknown as Event;
    const timeline = toTimeline(
      task,
      [
        at(1, { kind: 'step', step: 'route', path: 'route', block: 'plan@1', status: 'started' }),
        usageEvent(2, 'foundry-openai/gpt-5.4-mini', { inputTokens: 310, outputTokens: 118 }),
        at(3, { kind: 'step', step: 'route', path: 'route', block: 'plan@1', status: 'done' }),
        at(4, { kind: 'step', step: 'write', path: 'write', block: 'model@1', status: 'started' }),
        usageEvent(5, 'foundry-openai/gpt-5.4', { inputTokens: 900, outputTokens: 300 }),
        at(6, { kind: 'step', step: 'write', path: 'write', block: 'model@1', status: 'done' }),
      ],
      new Date('2026-10-07T12:32:07.000Z'),
    );

    expect(timeline.steps.filter((s) => s.type === 'model').map((s) => [s.model, s.role])).toEqual([
      ['foundry-openai/gpt-5.4-mini', 'planner'],
      ['foundry-openai/gpt-5.4', undefined],
    ]);
  });
  it('a model call inside a source check is the checker', () => {
    const at = (seq: number, data: unknown) =>
      ({
        seq,
        ts: `2026-10-07T12:32:0${seq}.000Z`,
        type: 'kernel.notice',
        data,
      }) as unknown as Event;
    const timeline = toTimeline(
      task,
      [
        at(1, {
          kind: 'step',
          step: 'check',
          path: 'check',
          block: 'source-check@1',
          status: 'started',
        }),
        usageEvent(2, 'foundry-openai/gpt-5.4-mini', { inputTokens: 400, outputTokens: 80 }),
        at(3, {
          kind: 'step',
          step: 'check',
          path: 'check',
          block: 'source-check@1',
          status: 'done',
        }),
      ],
      new Date('2026-10-07T12:32:04.000Z'),
    );

    expect(timeline.steps.filter((s) => s.type === 'model').map((s) => s.role)).toEqual([
      'checker',
    ]);
  });
});

describe('the reading step in Logg (#1316)', () => {
  it("Logg's run list keeps the run's own time", () => {
    const events = [
      {
        seq: 0,
        ts: '2026-10-07T12:32:00.000Z',
        type: 'kernel.task.status',
        data: { status: 'queued' },
      },
      {
        seq: 1,
        ts: '2026-10-07T12:32:00.010Z',
        type: 'kernel.task.input',
        audience: 'audit',
        data: {
          input: { data: { query: 'Hva står i rapporten?' } },
          reading: { waitedMs: 79_000, files: [{ name: 'rapport.pdf', by: 'docling' }] },
        },
      },
    ] as unknown as Event[];

    const timeline = toTimeline(task, events, new Date('2026-10-07T12:32:04.000Z'));

    // The run's own start and length, as the list shows them; only its steps count from the question.
    expect(timeline).toMatchObject({ startedAt: task.createdAt, durationSeconds: 3.4 });
    expect(timeline.steps.map((s) => [s.type, s.at])).toEqual([
      ['reading', 0],
      ['trigger', 79],
    ]);
  });
});

describe('run timeline of a technique', () => {
  const researchTask = {
    ...task,
    service: { capability: { id: '991825827/ka-agent-test/default.research@12', version: '12' } },
  } as unknown as Task;
  const notice = (seq: number, data: unknown) =>
    ({ seq, ts: '2026-10-07T12:32:01.000Z', type: 'kernel.notice', data }) as unknown as Event;
  const techniqueRun = (name: unknown) => [
    notice(1, {
      kind: 'technique',
      technique: 'deep-research@1',
      name: 'Dyp research',
      preset: 'standard',
    }),
    notice(2, {
      kind: 'step',
      step: 'search',
      name,
      path: 'search',
      block: 'retrieve@1',
      status: 'started',
    }),
    notice(3, {
      kind: 'step',
      step: 'search',
      name,
      path: 'search',
      block: 'retrieve@1',
      status: 'done',
      ms: 400,
    }),
    notice(4, { kind: 'step', step: 'each', path: 'each', status: 'started' }),
    notice(5, { kind: 'step', step: 'each', path: 'each', status: 'done', ms: 900 }),
  ];
  const at = new Date('2026-10-07T12:32:04.000Z');

  it('names a step by the name its technique gives it', () => {
    const timeline = toTimeline(researchTask, techniqueRun('Søk etter dokumentene'), at);

    expect(timeline.steps.filter((s) => s.type === 'step').map((s) => s.title)).toEqual([
      'Søk etter dokumentene (retrieve@1)',
      'Steg «each»',
    ]);
  });

  it('names a step in the language of the request when its technique names it in both', async () => {
    const app = new Hono();
    app.use(localeMiddleware);
    app.get('/', (c) =>
      c.json(
        toTimeline(
          researchTask,
          techniqueRun({ nb: 'Søk etter dokumentene', en: 'Search for the documents' }),
          at,
        ),
      ),
    );

    const english = (await (
      await app.request('/', { headers: { 'accept-language': 'en' } })
    ).json()) as ReturnType<typeof toTimeline>;
    const bokmal = toTimeline(
      researchTask,
      techniqueRun({ nb: 'Søk etter dokumentene', en: 'Search for the documents' }),
      at,
    );

    expect(english.steps.find((s) => s.type === 'step')?.title).toBe(
      'Search for the documents (retrieve@1)',
    );
    expect(english.steps.find((s) => s.type === 'step')?.phaseTitle).toBe(
      'Search for the documents',
    );
    expect(bokmal.steps.find((s) => s.type === 'step')?.title).toBe(
      'Søk etter dokumentene (retrieve@1)',
    );
  });

  it('says which technique ran and that the chat started it as research', () => {
    const timeline = toTimeline(researchTask, techniqueRun('Søk etter dokumentene'), at);

    expect(timeline.steps[0]).toMatchObject({
      type: 'technique',
      title: 'Teknikk: Dyp research (deep-research@1)',
      summary: 'Startet som «Dyp research» fra chatten. Forhåndsvalg: standard',
    });
  });

  it('says which mode of the chat started a technique run', () => {
    const modeTask = {
      ...task,
      service: {
        capability: { id: '991825827/ka-agent-test/default.mode.sammendrag@12', version: '12' },
      },
    } as unknown as Task;
    const timeline = toTimeline(modeTask, techniqueRun('Lag et sammendrag'), at);

    expect(timeline.steps[0]).toMatchObject({
      type: 'technique',
      summary: 'Startet som «sammendrag» fra chatten. Forhåndsvalg: standard',
    });
  });

  it('names the preset only when it is not the technique default', () => {
    const run = (preset: Record<string, unknown>) =>
      toTimeline(
        task,
        [
          {
            seq: 1,
            ts: '2026-10-07T12:32:01.000Z',
            type: 'kernel.notice',
            data: { kind: 'technique', technique: 'deep-research@1', ...preset },
          } as unknown as Event,
        ],
        at,
      ).steps[0]?.summary;

    expect(run({ preset: 'grundig' })).toBe('Forhåndsvalg: grundig');
    expect(run({ preset: 'standard', default: true })).toBe('');
  });

  it('says which technique ran without calling it research when the chat did not ask for it', () => {
    const timeline = toTimeline(task, techniqueRun('Søk etter dokumentene'), at);

    expect(timeline.steps[0]).toMatchObject({
      type: 'technique',
      title: 'Teknikk: Dyp research (deep-research@1)',
      summary: 'Forhåndsvalg: standard',
    });
  });
});
