import { evaluateGates, type EvalRun, type Gate } from '@genai/eval';
import { describe, expect, it } from 'vitest';
import { defaultGates } from './composition.js';

const scored = (metric: string, value: number) => ({
  evaluator: `judge:${metric}`,
  version: '1+azure/gpt-small',
  metric: `judge.${metric}`,
  value,
  applicable: true,
  state: 'scored' as const,
});

const runOf = (
  preset: 'thorough' | 'fast',
  claimSupport: number[],
  precision: number[],
): EvalRun => ({
  id: preset,
  testSet: { tenant: '991825827', id: 'ka-agentevner', version: 1 },
  capability: 'ka-agentevner',
  splits: ['validation'],
  repeats: 1,
  startedAt: '2026-12-04T10:00:00Z',
  endedAt: '2026-12-04T10:05:00Z',
  provenance: {
    commit: 'a',
    data: 'kudos@1',
    servedModels: [
      preset === 'fast' ? 'foundry-openai/gpt-5.4-mini' : 'foundry-openai/gpt-5.6-terra',
    ],
    judges: ['judge:claim-support@1+azure/gpt-small'],
    services: [`ka-agentevner@1#${preset}`],
  },
  results: claimSupport.map((value, i) => ({
    case: `c${i}`,
    split: 'validation',
    repeat: 0,
    task: `${preset}-${i}`,
    tags: [],
    scores: [scored('claim-support', value), scored('citation-precision', precision[i] ?? 1)],
  })),
  metrics: {},
  byTag: {},
  incomplete: [],
});

const blocking = (id: string): Gate => ({ ...(defaultGates.get(id) as Gate), mode: 'block' });

const fastAgainstThorough = (fast: EvalRun) => {
  const gates = ['claim-support-no-decrease', 'citation-precision-no-decrease'];
  return evaluateGates({
    evaluation: { testSets: ['ka-agentevner'], gates },
    registry: new Map(gates.map((id) => [id, blocking(id)])),
    baseline: new Map([
      ['ka-agentevner', runOf('thorough', [1, 1, 0.8, 1, 0.9], [1, 1, 1, 0.9, 1])],
    ]),
    candidate: new Map([['ka-agentevner', fast]]),
    judgeAgreement: new Map([
      ['judge:claim-support', 0.8],
      ['judge:citation-precision', 0.8],
    ]),
  });
};

describe('the fast sparring preset against thorough', () => {
  it('the fast preset is refused at publish when claim support drops', () => {
    const outcome = fastAgainstThorough(runOf('fast', [1, 0.9, 0.8, 1, 0.9], [1, 1, 1, 0.9, 1]));

    expect(outcome.pass).toBe(false);
    expect(outcome.results.find((r) => r.gate === 'claim-support-no-decrease')).toMatchObject({
      pass: false,
      blocking: true,
    });
  });

  it('the fast preset is refused at publish when citation precision drops', () => {
    const outcome = fastAgainstThorough(runOf('fast', [1, 1, 0.8, 1, 0.9], [1, 0.8, 1, 0.9, 1]));

    expect(outcome.pass).toBe(false);
  });

  it('the fast preset may publish when neither drops', () => {
    expect(fastAgainstThorough(runOf('fast', [1, 1, 0.9, 1, 0.9], [1, 1, 1, 0.9, 1])).pass).toBe(
      true,
    );
  });
});
