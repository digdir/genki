import { describe, expect, it } from 'vitest';
import { evaluateGates, publishGate } from './gates.js';
import { gate, type EvalRun, type Gate } from './schema.js';
import { InMemoryEvalRunStore } from './store.js';

const metric = 'judge.claim-support';

const runOf = (values: number[], id = 'r'): EvalRun => ({
  id,
  testSet: { tenant: '991825827', id: 'gullsett', version: 1 },
  capability: 'ka',
  splits: ['train', 'validation'],
  repeats: 1,
  startedAt: '2026-12-01T10:00:00Z',
  endedAt: '2026-12-01T10:05:00Z',
  provenance: {
    commit: 'a',
    data: 'kudos@1',
    servedModels: ['foundry/claude'],
    judges: ['judge:claim-support@1+azure/gpt-small'],
    services: ['ka@1#x'],
  },
  results: values.map((value, i) => ({
    case: `c${i}`,
    split: 'validation',
    repeat: 0,
    task: `t${i}`,
    tags: [],
    scores: [
      {
        evaluator: 'judge:claim-support',
        version: '1+azure/gpt-small',
        metric,
        value,
        applicable: true,
        state: 'scored',
      },
    ],
  })),
  metrics: {},
  byTag: {},
  incomplete: [],
});

const noDecrease = (mode?: 'block' | 'report'): Gate =>
  gate.parse({
    id: 'claim-support-no-decrease',
    metric,
    kind: 'no-decrease',
    ...(mode ? { mode } : {}),
  });

const outcomeOf = (g: Gate, baseline: number[], candidate: number[]) =>
  evaluateGates({
    evaluation: { testSets: ['gullsett'], gates: [g.id] },
    registry: new Map([[g.id, g]]),
    baseline: new Map([['gullsett', runOf(baseline)]]),
    candidate: new Map([['gullsett', runOf(candidate)]]),
    judgeAgreement: new Map([['judge:claim-support', 0.8]]),
  });

describe('a no-decrease gate', () => {
  it('fails a candidate whose mean is lower than the baseline, even inside the confidence interval', () => {
    const outcome = outcomeOf(noDecrease(), [0.9, 0.8, 0.7, 0.9], [0.9, 0.8, 0.6, 0.9]);

    expect(outcome.results[0]).toMatchObject({ pass: false, blocking: true });
    expect(outcome.results[0]?.reason).toContain('decreased');
  });

  it('passes a candidate that keeps or raises the mean', () => {
    expect(outcomeOf(noDecrease(), [0.8, 0.8], [0.8, 0.9]).results[0]).toMatchObject({
      pass: true,
      reason: `no ${metric} decrease`,
    });
  });
});

describe('a gate in report mode', () => {
  it('still fails a candidate that lowers the metric, but never blocks', () => {
    const outcome = outcomeOf(noDecrease('report'), [0.9, 0.8], [0.5, 0.4]);

    expect(outcome.results[0]).toMatchObject({ pass: false, blocking: false });
    expect(outcome.results[0]?.reason).toMatch(/report only\)$/);
    expect(outcome.pass).toBe(true);
  });

  it('lets a service publish while it has no run of the test set yet', async () => {
    const g = noDecrease('report');
    const decision = await publishGate({
      tenant: '991825827',
      service: 'ka',
      candidate: 'subject-b',
      baseline: 'subject-a',
      evaluation: { testSets: ['gullsett'], gates: [g.id] },
      runs: new InMemoryEvalRunStore(),
      registry: new Map([[g.id, g]]),
    });

    expect(decision.allow).toBe(true);
    expect(decision.advisory).toEqual([
      'claim-support-no-decrease on gullsett: no eval run for test set gullsett (report only)',
    ]);
  });
});

describe('the runs a publish gate counts', () => {
  it('counts neither a run of one split nor a run of one variant, only a run of the whole test set', async () => {
    const g = noDecrease('report');
    const runs = new InMemoryEvalRunStore();
    const saved = (id: string, tested?: EvalRun['tested']) =>
      runs.save({
        tenant: '991825827',
        task: id,
        service: 'ka',
        subject: 'subject-b',
        run: { ...runOf([0.9], id), ...(tested ? { tested } : {}) },
      });
    const decide = () =>
      publishGate({
        tenant: '991825827',
        service: 'ka',
        candidate: 'subject-b',
        evaluation: { testSets: ['gullsett'], gates: [g.id] },
        runs,
        registry: new Map([[g.id, g]]),
      });
    await saved('split', { version: 1, split: 'open' });
    await saved('variant', { version: 1, variant: 'kort' });
    const partial = await decide();
    await saved('whole');
    const whole = await decide();

    expect(partial.runs).toEqual([]);
    expect(whole.runs).toEqual([{ testSet: 'gullsett', run: 'whole' }]);
  });
});
