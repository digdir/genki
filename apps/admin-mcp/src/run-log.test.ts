import type { Event, Task } from '@genai/contracts';
import type { Kernel } from '@genai/kernel';
import { describe, expect, it } from 'vitest';
import { kernelTaskReader, toTimeline, type TaskTimeline } from '../../api/src/timeline.js';
import type { GenkiClient } from './client.js';
import { adminTools, runTool } from './tools.js';

const startedAt = '2026-12-09T10:00:00.000Z';

const recording = () => {
  let seq = 0;
  const event = (ms: number, type: string, data: unknown, audience?: 'audit'): Event =>
    ({
      type,
      v: 1,
      task: 'run-1',
      seq: seq++,
      ts: new Date(Date.parse(startedAt) + ms).toISOString(),
      data,
      actor: 'strategy',
      ...(audience ? { audience } : {}),
    }) as Event;
  const notice = (ms: number, data: unknown, audience?: 'audit') =>
    event(ms, 'kernel.notice', data, audience);
  const usage = (ms: number, model: string) =>
    event(
      ms,
      'kernel.usage',
      {
        usage: { inputTokens: 1000, outputTokens: 100, costMicroNok: 50_000 },
        port: 'model',
        model: { kind: 'model', id: model },
      },
      'audit',
    );
  return { event, notice, usage };
};

const sources = (entries: { chunkId: string; document: string; title: string }[]) => ({
  mime: 'application/vnd.genai.sources+json',
  body: { kind: 'json', json: { sources: entries } },
});

const answer = (text: string, meta: Record<string, unknown> = {}) => ({
  mime: 'text/plain',
  body: { kind: 'text', text },
  meta,
});

const completedRun = () => {
  const { event, notice, usage } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(5, 'kernel.task.input', { input: { data: { query: 'Hva er fristen?' } } }, 'audit'),
    event(
      8,
      'x.settings.applied',
      { effective: { 'agent.maxIterations': { value: 6, source: 'service' } } },
      'audit',
    ),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(20, {
      kind: 'technique',
      technique: 'ka-agent@4',
      name: { nb: 'Ny KA', en: 'New KA' },
      preset: 'grundig',
    }),
    notice(30, {
      kind: 'step',
      step: 'research',
      path: 'research',
      block: 'agent@2',
      status: 'started',
    }),
    notice(40, { event: 'agent/iteration-started', iteration: 0 }),
    usage(900, 'opus'),
    notice(910, { stage: 'tool', tool: 'search', iteration: 0 }),
    notice(1500, {
      kind: 'retrieval',
      queries: ['frist'],
      hits: [{ id: 'c1', document: 'd1', title: 'Rundskriv' }],
      unmatched: ['NAVs'],
    }),
    notice(1510, {
      event: 'agent/turn-completed',
      iteration: 0,
      'tool-calls': [{ tool: 'search', args: { queries: ['frist'] }, 'ok?': true }],
    }),
    notice(1520, {
      stage: 'context-cleared',
      iteration: 0,
      results: 2,
      'tokens-before': 40_000,
      'tokens-after': 12_000,
    }),
    notice(1530, { event: 'agent/iteration-started', iteration: 1 }),
    usage(2400, 'opus'),
    notice(2410, { stage: 'tool', tool: 'read_chunks', iteration: 1 }),
    notice(2420, {
      event: 'agent/turn-completed',
      iteration: 1,
      'tool-calls': [
        {
          tool: 'read_chunks',
          args: { chunk_ids: ['c9'] },
          'ok?': true,
          'result-summary': 'There is nothing to read around chunk "c9".',
        },
      ],
    }),
    notice(2430, { event: 'agent/iteration-started', iteration: 2 }),
    notice(2440, { stage: 'tool', tool: 'read_chunks', iteration: 2 }),
    notice(2900, {
      kind: 'read',
      chunks: [
        { id: 'c1', document: 'd1', title: 'Rundskriv' },
        { id: 'c2', document: 'd1', title: 'Rundskriv' },
        { id: 'c3', document: 'd2', title: 'Forskrift' },
      ],
    }),
    notice(2910, {
      event: 'agent/turn-completed',
      iteration: 2,
      'tool-calls': [{ tool: 'read_chunks', args: { chunk_ids: ['c1', 'c2', 'c3'] }, 'ok?': true }],
    }),
    notice(2920, { event: 'agent/iteration-started', iteration: 3 }),
    usage(4000, 'opus'),
    notice(4100, {
      stage: 'verifier',
      outcome: 'partial',
      called: true,
      claims: 4,
      checked: 4,
      removed: 1,
      gaps: [],
      removedClaims: ['Fristen er alltid 30 dager.'],
    }),
    notice(4200, { stage: 'plan-coverage', questions: 2, uncovered: ['Gjelder det kommunene?'] }),
    notice(4300, { kind: 'step', step: 'research', path: 'research', status: 'done' }),
    usage(5000, 'mini'),
    notice(5010, { stage: 'follow-ups', model: 'mini', questions: 3, 'duration-ms': 700 }, 'audit'),
    event(5100, 'kernel.result', [
      answer('Fristen er 14 dager [1][2][3].', {
        citations: [{ chunkId: 'c1' }, { chunkId: 'c2' }, { chunkId: 'c3' }],
      }),
      sources([
        { chunkId: 'c1', document: 'd1', title: 'Rundskriv' },
        { chunkId: 'c2', document: 'd1', title: 'Rundskriv' },
        { chunkId: 'c3', document: 'd2', title: 'Forskrift' },
      ]),
    ]),
    event(5110, 'kernel.task.status', { status: 'completed' }),
  ];
};

const failedRun = () => {
  const { event, notice, usage } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(40, { event: 'agent/iteration-started', iteration: 0 }),
    usage(900, 'opus'),
    notice(910, { stage: 'tool', tool: 'search', iteration: 0 }),
    notice(950, { event: 'agent/iteration-started', iteration: 1 }),
    event(
      3000,
      'kernel.error',
      { code: 'model_error', message: 'provider returned 529 overloaded' },
      'audit',
    ),
    event(3010, 'kernel.task.status', { status: 'failed' }),
  ];
};

const cancelledRun = () => {
  const { event, notice } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(30, {
      kind: 'step',
      step: 'research',
      path: 'research',
      block: 'agent@2',
      status: 'started',
    }),
    notice(40, { event: 'agent/iteration-started', iteration: 0 }),
    event(8000, 'kernel.task.status', { status: 'cancelled' }),
  ];
};

const refusedRun = () => {
  const { event, notice, usage } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(40, { event: 'agent/iteration-started', iteration: 0 }),
    usage(900, 'opus'),
    notice(950, {
      kind: 'guarantee',
      guarantee: 'citations@1',
      status: 'refused',
      reason: 'uncited',
    }),
    event(1000, 'kernel.result', [answer('Jeg fant ikke kilder.'), sources([])]),
    event(1010, 'kernel.task.status', { status: 'completed' }),
  ];
};

const narrowedRun = () => {
  const { event, notice } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(20, {
      kind: 'technique',
      technique: 'deep-research@6',
      preset: 'standard',
      default: true,
    }),
    notice(30, {
      kind: 'step',
      step: 'by-scope',
      path: 'by-scope',
      block: 'scope@1',
      status: 'started',
    }),
    notice(400, { kind: 'documents', step: 'by-scope', count: 3, unmatched: ['Ukjentetaten'] }),
    notice(410, {
      kind: 'coverage',
      round: 1,
      coverage: [
        { question: 'Hva sier NAV?', status: 'covered', documents: 2 },
        { question: 'Hva sier KI-rådet?', status: 'missing', documents: 0 },
      ],
    }),
    notice(420, { kind: 'step', step: 'by-scope', path: 'by-scope', status: 'done' }),
    event(500, 'kernel.result', [
      answer('Svar [1].'),
      sources([{ chunkId: 'c1', document: 'd1', title: 'Rapport' }]),
    ]),
    event(510, 'kernel.task.status', { status: 'completed' }),
  ];
};

const followUpsFailedRun = () => {
  const { event, notice } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    notice(
      400,
      {
        stage: 'follow-ups',
        model: 'mini',
        questions: 0,
        failed: [
          { model: 'mini', error: 'overloaded' },
          { model: 'opus', error: 'overloaded' },
        ],
      },
      'audit',
    ),
    event(500, 'kernel.result', [
      answer('Svar [1].', { citations: [{ chunkId: 'c1' }] }),
      sources([{ chunkId: 'c1', document: 'd1', title: 'Rapport' }]),
    ]),
    event(510, 'kernel.task.status', { status: 'completed' }),
  ];
};

const declinedRun = () => {
  const { event } = recording();
  return [
    event(0, 'kernel.task.status', { status: 'queued' }),
    event(10, 'kernel.task.status', { status: 'running' }),
    event(500, 'kernel.result', [
      answer('Kildene dekker ikke dette.', { noAnswer: true }),
      sources([]),
    ]),
    event(510, 'kernel.task.status', { status: 'completed' }),
  ];
};

const runs = {
  completed: { status: 'completed', events: completedRun },
  failed: { status: 'failed', events: failedRun },
  cancelled: { status: 'cancelled', events: cancelledRun },
  refused: { status: 'completed', events: refusedRun },
  narrowed: { status: 'completed', events: narrowedRun },
  declined: { status: 'completed', events: declinedRun },
  followUpsFailed: { status: 'completed', events: followUpsFailedRun },
} as const;

const timelineOf = async (name: keyof typeof runs): Promise<TaskTimeline> => {
  const { status, events } = runs[name];
  const recorded = events();
  const task = {
    id: 'run-1',
    tenant: '991825827',
    service: { capability: { id: '991825827/ka-agent-test', version: '19' } },
    status,
    principal: { kind: 'employee', issuer: 'test', subject: 'kari' },
    createdAt: startedAt,
    endedAt: recorded.at(-1)?.ts,
    usage: {},
  } as unknown as Task;
  const kernel = {
    task: async () => task,
    events: async () =>
      (async function* () {
        yield* recorded;
      })(),
  } as unknown as Kernel;
  const reader = kernelTaskReader(kernel, { kind: 'operator', issuer: 'platform', subject: 'r' });
  const read = (await reader.task('run-1')) as Task;
  return toTimeline(read, await reader.events('run-1'), new Date(startedAt), 'Ny KA', {
    details: true,
  });
};

const explained = async (timeline: TaskTimeline) => {
  const client: GenkiClient = {
    tenant: '991825827',
    request: async <T>(_method: string, path: string) => {
      if (path.endsWith('/attribution')) throw new Error('not shown');
      return JSON.parse(JSON.stringify(timeline)) as T;
    },
  };
  const result = await runTool(
    adminTools,
    'explain_run',
    { id: 'run-1' },
    { client, spend: { budgetNok: 5, spentNok: 0 } },
  );
  return result.text;
};

describe('a recorded run log read through the timeline and explain_run', () => {
  const names = Object.keys(runs) as (keyof typeof runs)[];

  it.each(names)('the %s run has no unknown event in its log', async (name) => {
    const timeline = await timelineOf(name);

    expect(timeline.steps.filter((s) => s.title === 'Ukjent hendelse')).toEqual([]);
  });

  it.each(names)('the %s run has no step still running after the run ended', async (name) => {
    const timeline = await timelineOf(name);

    expect(timeline.steps.filter((s) => s.state === 'running')).toEqual([]);
    expect(timeline.steps.filter((s) => ['Pågår', 'Tenker'].includes(s.summary))).toEqual([]);
  });

  it.each(names)('the %s run counts one warning for each step that warns', async (name) => {
    const timeline = await timelineOf(name);

    expect(timeline.stats.warnings).toHaveLength(timeline.steps.filter((s) => s.warning).length);
  });

  it('names the reason a failed run failed and marks the round in flight failed', async () => {
    const timeline = await timelineOf('failed');
    const text = await explained(timeline);

    expect(text).toContain('Failed at step "Kjøringen feilet": Vi fikk ikke svar fra modellen.');
    expect(timeline.steps.find((s) => s.iteration === 1)).toMatchObject({
      state: 'failed',
      summary: 'Stoppet da kjøringen feilet',
    });
  });

  it('explains a cancelled run as cancelled, with a stop step, not as nothing standing out', async () => {
    const timeline = await timelineOf('cancelled');
    const text = await explained(timeline);

    expect(text).toContain('Cancelled after 8 s');
    expect(text).not.toContain('Nothing stands out');
    expect(timeline.steps.at(-1)).toMatchObject({ title: 'Stoppet', state: 'skipped' });
  });

  it('flags a citations refusal as a warning and a loop that never searched', async () => {
    const timeline = await timelineOf('refused');
    const text = await explained(timeline);

    expect(text).toContain('Warning at "Garanti citations@1" (partial)');
    expect(text).toContain('No search: the agent answered without searching or reading');
  });

  it('explains a completed run whose follow-up models all failed as completed, with one warning', async () => {
    const timeline = await timelineOf('followUpsFailed');
    const text = await explained(timeline);

    expect(text).not.toContain('Failed');
    expect(text).toContain('Ny KA, completed');
    expect(timeline.stats.warnings).toEqual(['En modell for oppfølgingsspørsmålene feilet.']);
    expect(text).toContain('Warning at "Foreslo oppfølgingsspørsmål" (partial)');
  });

  it('keeps the follow-up step and lets it carry its own model call', async () => {
    const timeline = await timelineOf('completed');
    const followUps = timeline.steps.find((s) => s.title === 'Foreslo oppfølgingsspørsmål');

    expect(followUps).toMatchObject({ summary: '3 spørsmål', model: 'mini', tokens: 1100 });
    expect(timeline.steps.filter((s) => s.title === 'Modellkall')).toEqual([]);
  });

  it('shows the preset, the applied settings and the removed claims', async () => {
    const timeline = await timelineOf('completed');

    expect(timeline.steps.find((s) => s.type === 'technique')?.summary).toBe(
      'Forhåndsvalg: grundig',
    );
    expect(timeline.steps.find((s) => s.title === 'Innstillinger')?.blocks).toEqual([
      { kind: 'kv', rows: [['agent.maxIterations', '6 (fra tjenesten)']] },
    ]);
    expect(
      timeline.steps.find((s) => s.title === 'Kontrollerte svaret mot kildene')?.blocks,
    ).toContainEqual({
      kind: 'list',
      label: 'Tatt ut av svaret',
      items: ['Fristen er alltid 30 dager.'],
    });
  });

  it('keeps every agent round under the flow step it ran in, named by its block', async () => {
    const timeline = await timelineOf('completed');
    const rounds = timeline.steps.filter((s) => s.iteration !== undefined && s.type === 'model');

    expect(rounds.map((s) => s.phaseTitle)).toEqual([
      'Søk, les og svar',
      'Søk, les og svar',
      'Søk, les og svar',
      'Søk, les og svar',
    ]);
  });

  it('says how many documents and excerpts the answer cites, and when it declined', async () => {
    const completed = await timelineOf('completed');
    const declined = await timelineOf('declined');

    expect(completed.steps.at(-1)?.summary).toBe('Svar med 2 dokumenter (3 utdrag)');
    expect(declined.steps.at(-1)?.summary).toBe('Svarte at kildene ikke dekker spørsmålet');
  });

  it('warns when a read returned nothing and when a filter value matched nothing', async () => {
    const completed = await timelineOf('completed');
    const narrowed = await timelineOf('narrowed');

    expect(completed.steps.find((s) => s.iteration === 1 && s.type === 'read')).toMatchObject({
      state: 'partial',
      warning: true,
      summary: 'Fant ingenting å lese',
    });
    expect(narrowed.steps.find((s) => s.title === 'Fant dokumenter')).toMatchObject({
      warning: true,
      blocks: [
        {
          kind: 'note',
          text: 'Fant ikke Ukjentetaten i datasettet, så det ble søkt uten filter for dem.',
        },
      ],
    });
  });
});
