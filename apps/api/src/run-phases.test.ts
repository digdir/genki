import type { Event, Task } from '@genai/contracts';
import { call, result, run } from '@genai/strategy-agent-loop/harness.test-utils';
import { describe, expect, it } from 'vitest';
import { mapRun, type RunStats } from './run-steps.js';
import { toTimeline } from './timeline.js';

let seq = 0;
const at = (ms: number, type: string, data: unknown, audience?: 'audit'): Event => ({
  type,
  v: 1,
  task: 't1',
  seq: seq++,
  ts: new Date(Date.UTC(2026, 11, 2, 10, 0, 0, ms)).toISOString(),
  data,
  actor: 'strategy',
  ...(audience ? { audience } : {}),
});
const notice = (ms: number, data: unknown) => at(ms, 'kernel.notice', data);
const usage = (ms: number, costMicroNok: number | undefined, port = 'model') =>
  at(
    ms,
    'kernel.usage',
    {
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        ...(costMicroNok === undefined ? {} : { costMicroNok }),
      },
      port,
      model: { kind: 'model', id: 'gpt-test' },
    },
    'audit',
  );
const answer = (chunkIds: string[]) =>
  at(2000, 'kernel.result', [
    {
      mime: 'text/plain',
      body: { kind: 'text', text: 'Svar.' },
      meta: { citations: chunkIds.map((chunkId, i) => ({ index: i + 1, chunkId })) },
    },
  ]);

const agentRun = () => {
  seq = 0;
  return [
    at(0, 'kernel.task.status', { status: 'queued' }),
    notice(10, { event: 'agent/iteration-started', iteration: 0 }),
    usage(100, 1_500),
    notice(110, { stage: 'tool', tool: 'search', iteration: 0 }),
    usage(150, 40, 'embedding'),
    notice(200, { kind: 'retrieval', queries: ['frist'], hits: [{ id: 'c1', document: 'd1' }] }),
    notice(210, {
      event: 'agent/turn-completed',
      iteration: 0,
      'tool-calls': [{ tool: 'search' }],
    }),
    usage(300, 700),
    notice(310, { stage: 'gate', status: 'sufficient', strategy: 'finalize' }),
    notice(400, { event: 'agent/iteration-started', iteration: 1 }),
    usage(500, 2_300),
    notice(510, { stage: 'answer-written', iteration: 1 }),
    answer(['c1', 'c2', 'c1']),
    at(2100, 'kernel.task.status', { status: 'completed' }),
  ];
};

const task = (costMicroNok: number) =>
  ({
    id: 't1',
    tenant: '991825827',
    status: 'completed',
    createdAt: '2026-12-02T10:00:00.000Z',
    endedAt: '2026-12-02T10:00:02.100Z',
    service: { capability: { id: '991825827/svar/default', version: '1' } },
    principal: { kind: 'employee' },
    usage: { inputTokens: 400, outputTokens: 80, costMicroNok },
  }) as unknown as Task;

describe('run phases', () => {
  it('gives every agent-loop step after the question its phase, from a real agent loop', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['tildelingsbrev'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
            () => result('', [call('generate_response', { query: 'tildelingsbrev' })]),
          ],
          synth: [() => 'Svar [1].'],
        },
      },
    });
    const steps = mapRun(out.audit).steps;

    const phased = steps.filter((s) => s.type !== 'trigger');
    expect(phased.length).toBeGreaterThan(3);
    for (const step of phased)
      expect(['plan', 'search', 'assess', 'answer'], `${step.type} ${step.title}`).toContain(
        step.phase,
      );
    expect(steps.find((s) => s.type === 'search')?.phase).toBe('search');
    expect(steps.find((s) => s.type === 'read')?.phase).toBe('search');
    expect(steps.find((s) => s.type === 'result')?.phase).toBe('answer');
    expect(steps.find((s) => s.type === 'result')?.phaseTitle).toBe('Svar');
    expect(steps.find((s) => s.type === 'trigger')?.phase).toBeUndefined();
  });

  it('puts a model round that calls no tool in the answer phase', () => {
    seq = 0;
    const steps = mapRun([
      notice(10, { event: 'agent/iteration-started', iteration: 0 }),
      usage(100, 1_000),
      notice(110, { stage: 'tool', tool: 'search', iteration: 0 }),
      notice(210, { event: 'agent/turn-completed', iteration: 0, 'tool-calls': [{}] }),
      notice(300, { event: 'agent/iteration-started', iteration: 1 }),
      usage(400, 1_000),
      answer(['c1']),
    ]).steps;

    const rounds = steps.filter((s) => s.type === 'model');
    expect(rounds.map((s) => s.phase)).toEqual(['search', 'answer']);
  });

  it('gives the steps of a step flow the id of their top-level step', () => {
    seq = 0;
    const steps = mapRun([
      notice(10, { kind: 'step', step: 'hent', path: 'hent', status: 'started' }),
      notice(20, { kind: 'step', step: 'les', path: 'hent#0/les', status: 'started' }),
      notice(30, { kind: 'step', step: 'les', path: 'hent#0/les', status: 'done' }),
      notice(40, { kind: 'step', step: 'hent', path: 'hent', status: 'done' }),
      notice(50, { kind: 'step', step: 'skriv', path: 'skriv', status: 'started' }),
      usage(60, 900),
      notice(70, { kind: 'step', step: 'skriv', path: 'skriv', status: 'done' }),
    ]).steps;

    expect(steps.map((s) => [s.type, s.phase])).toEqual([
      ['step', 'hent'],
      ['step', 'hent'],
      ['step', 'skriv'],
      ['model', 'skriv'],
    ]);
  });
});

describe('step cost', () => {
  it("adds up over the steps to the run's cost, embedding calls included", () => {
    const timeline = toTimeline(task(4_540), agentRun(), new Date('2026-12-02T10:01:00Z'));

    const costs = timeline.steps.flatMap((s) => (s.costNok == null ? [] : [s.costNok]));
    const sum = Math.round(costs.reduce((a, b) => a + b, 0) * 1_000_000);
    expect(sum).toBe(4_540);
    expect(sum).toBe((timeline.stats as RunStats).costMicroNok);
    expect(sum).toBe(timeline.costMicroNok);
  });

  it('is null on a step with a model call that has no price', () => {
    seq = 0;
    const steps = mapRun([
      notice(10, { event: 'agent/iteration-started', iteration: 0 }),
      usage(100, undefined),
    ]).steps;

    expect(steps.find((s) => s.type === 'model')?.costNok).toBeNull();
  });

  it('is left out for a caller who may not see usage', () => {
    const timeline = toTimeline(task(4_540), agentRun(), new Date('2026-12-02T10:01:00Z'), '', {
      usage: false,
    });

    expect(timeline.steps.some((s) => 'costNok' in s)).toBe(false);
  });
});

describe('cited sources', () => {
  it('counts the distinct chunks the answer cites', () => {
    const stats = mapRun(agentRun()).stats();

    expect(stats.citedSources).toBe(2);
  });
});
