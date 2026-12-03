import type { Part } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { claimCoverageMetric, type EvalContext } from './evaluators.js';
import { defaultObserve, type Observation } from './observe.js';
import type { TestCase } from './schema.js';

const caseOf = (overrides: Partial<TestCase> = {}): TestCase => ({
  id: 'c1',
  split: 'train',
  input: 'spørsmål',
  expected: { sources: [] },
  grounding: 'sources-and-answer',
  tags: [],
  needsReview: false,
  ...overrides,
});

const ctx: EvalContext = { servedModels: [], modelFamily: () => undefined };

const answered = (text: string, citations: { index: number; chunkId: string }[]): Part[] => [
  { mime: 'text/plain', body: { kind: 'text', text }, meta: { citations } },
];

const score = async (o: Observation, c = caseOf()) =>
  (await claimCoverageMetric().evaluate(c, o, ctx))[0];

describe('the claim-coverage metric', () => {
  it('scores the share of sentences that carry a marker the run mapped to a source', async () => {
    const o = defaultObserve(
      answered('Juss er hindringen [1]. Mange er usikre. Begge må ha hjemmel [2]. Se [7].', [
        { index: 1, chunkId: 'a' },
        { index: 2, chunkId: 'b' },
      ]),
      [],
    );

    expect(await score(o)).toMatchObject({
      evaluator: 'claim-coverage',
      metric: 'claims-cited',
      value: 0.5,
      details: { claims: 4, cited: 2 },
    });
  });

  it('counts every sentence as uncited when the run cited nothing', async () => {
    const o = defaultObserve(answered('Juss er hindringen [1]. Mange er usikre.', []), []);

    expect(await score(o)).toMatchObject({ value: 0, details: { claims: 2, cited: 0 } });
  });

  it('skips a case that expects a refusal', async () => {
    const o = defaultObserve(answered('Kildene dekker ikke dette.', []), []);

    expect(await score(o, caseOf({ grounding: 'refusal-expected' }))).toMatchObject({
      value: null,
      applicable: false,
    });
  });

  it('skips an answer that states nothing', async () => {
    expect(await score(defaultObserve(answered('# Tittel', []), []))).toMatchObject({
      value: null,
      applicable: false,
    });
  });

  it('skips an answer the run marks as no answer, so an honest abstention is not scored as uncited', async () => {
    const o = defaultObserve(
      [
        {
          mime: 'text/plain',
          body: { kind: 'text', text: 'Kildene dekker ikke dette spørsmålet.' },
          meta: { citations: [], noAnswer: true },
        },
      ],
      [],
    );

    expect(await score(o)).toMatchObject({ metric: 'claims-cited', value: null });
  });
});
