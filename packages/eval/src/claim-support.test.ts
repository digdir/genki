import { describe, expect, it } from 'vitest';
import type { Part } from '@genai/contracts';
import {
  calibrateClaimJudge,
  citedExcerpts,
  claimSupportJudge,
  claimUnits,
  tallyClaims,
} from './claim-support.js';
import type { JudgeMessage, JudgeModel } from './evaluators.js';
import { judgeAgreement } from './calibration.js';
import { bundledClaimCalibration } from './judges.js';
import { defaultObserve } from './observe.js';
import { testCase, type TestCase } from './schema.js';

const context = { servedModels: ['writer'], modelFamily: () => 'anthropic' };

const question: TestCase = testCase.parse({
  id: 'dsb',
  split: 'validation',
  input: 'Hvordan har DSBs samlede tildeling utviklet seg fra 2019 til 2024?',
  type: 'criteria',
  expected: { criteria: { criteria: 'Oppgir tildelingen per år' } },
});

const answer = [
  '## Kort svar',
  'Tildelingen økte fra 1,7 mrd. kroner i 2019 [1] til 2,93 mrd. kroner i 2024 [2].',
  'Toppen kom i 2021, med 4,4 mrd. kroner. Den skyldtes karantenehotellene [3].',
  'Kilden sier ikke noe om 2025.',
].join('\n');

const excerpts = [
  { chunkId: 'c1', text: 'Samlet tildeling 2019 er på kr 1,7 mrd. på utgiftssiden.' },
  { chunkId: 'c2', text: 'Samlet tildeling for 2024 var på 2,93 mrd. kroner.' },
];

const parts = (citations: unknown[]): Part[] => [
  {
    mime: 'text/plain',
    body: { kind: 'text', text: answer },
    meta: { citations },
  },
  {
    mime: 'application/vnd.genai.sources+json',
    body: { kind: 'json', json: { sources: excerpts } },
  },
];

const observed = (citations: unknown[] = []) => {
  const p = parts(
    citations.length
      ? citations
      : [
          {
            index: 1,
            chunkId: 'c1',
            quote: { type: 'TextQuoteSelector', exact: 'kr 1,7 mrd.', prefix: '', suffix: '' },
          },
          { index: 2, chunkId: 'c2' },
        ],
  );
  return { ...defaultObserve(p, []), parts: p };
};

const scripted = (reply: string, family = 'openai') => {
  const calls: JudgeMessage[][] = [];
  const judge: JudgeModel = {
    id: 'cheap-judge',
    family,
    complete: async (messages) => {
      calls.push(messages);
      return reply;
    },
  };
  return { judge, calls };
};

const verdicts = JSON.stringify({
  units: [
    { id: 1, claim: true, verdict: 'supported', markers: { '1': true, '2': true } },
    { id: 2, claim: true },
    { id: 3, claim: true, verdict: 'not-supported', markers: { '3': false } },
    { id: 4, claim: false },
  ],
});

const byMetric = (scores: { metric: string }[], metric: string) =>
  scores.find((s) => s.metric === metric);

describe('claim units', () => {
  it('splits an answer into sentences, each with the markers it carries, and skips headings', () => {
    expect(claimUnits(answer)).toEqual([
      {
        id: 1,
        text: 'Tildelingen økte fra 1,7 mrd. kroner i 2019 til 2,93 mrd. kroner i 2024.',
        markers: [1, 2],
      },
      { id: 2, text: 'Toppen kom i 2021, med 4,4 mrd. kroner.', markers: [] },
      { id: 3, text: 'Den skyldtes karantenehotellene.', markers: [3] },
      { id: 4, text: 'Kilden sier ikke noe om 2025.', markers: [] },
    ]);
  });

  it('keeps a marker written after the full stop with the sentence before it', () => {
    expect(claimUnits('Fristen er 1. mai.[4] Søknaden sendes digitalt.[5]')).toEqual([
      { id: 1, text: 'Fristen er 1. mai.', markers: [4] },
      { id: 2, text: 'Søknaden sendes digitalt.', markers: [5] },
    ]);
  });

  it('does not split after an abbreviation followed by a lowercase word', () => {
    expect(claimUnits('Det gjelder f.eks. tilskudd og lån [1].').map((u) => u.text)).toEqual([
      'Det gjelder f.eks. tilskudd og lån.',
    ]);
  });

  it('treats a table row as one unit and skips the rule under the header and lead-ins', () => {
    expect(
      claimUnits(
        ['Tallene er:', '| År | Tildeling |', '|---|---|', '| 2019 | 1,7 mrd. [1] |'].join('\n'),
      ).map((u) => [u.text, u.markers]),
    ).toEqual([
      ['År Tildeling', []],
      ['2019 1,7 mrd.', [1]],
    ]);
  });

  it('splits a long adversarial line in linear time', () => {
    const started = performance.now();
    claimUnits(`${'a. [1]'.repeat(20_000)}${'| - '.repeat(20_000)}${' '.repeat(50_000)}x`);
    claimUnits(`${'[1'.repeat(30_000)}.${' '.repeat(30_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('the excerpt each marker cites', () => {
  it("reads the marker's chunk and quoted sentences from the answer meta and the text from the sources", () => {
    expect([...citedExcerpts(observed()).values()]).toEqual([
      { marker: 1, chunkId: 'c1', quote: 'kr 1,7 mrd.', text: excerpts[0]?.text },
      { marker: 2, chunkId: 'c2', text: excerpts[1]?.text },
    ]);
  });

  it('numbers citations in their order when the meta gives no index', () => {
    const plain = defaultObserve(parts([{ chunkId: 'c2' }, { chunkId: 'c1' }]), []);

    expect([...citedExcerpts(plain).values()].map((e) => [e.marker, e.chunkId])).toEqual([
      [1, 'c2'],
      [2, 'c1'],
    ]);
  });
});

describe('claim tally', () => {
  it('counts a claim whose markers lead to no excerpt as uncited, and the markers as dead', () => {
    const tally = tallyClaims(
      [{ id: 1, text: 'Fristen er 1. mai.', markers: [9] }],
      [{ id: 1, claim: true, verdict: 'supported' }],
      new Map([[1, {}]]),
    );

    expect(tally).toMatchObject({ claims: 1, cited: 0, uncited: 1, deadMarkers: 1, supported: 0 });
  });
});

describe('the claim support judge', () => {
  it('scores claim support, citation precision and coverage from the verdicts per claim and per marker', async () => {
    const { judge } = scripted(verdicts);
    const evaluator = claimSupportJudge(async () => judge);

    const scores = await evaluator.evaluate(question, observed(), context);

    expect(byMetric(scores, 'judge.claim-support')).toMatchObject({
      state: 'scored',
      value: 1 / 3,
    });
    expect(byMetric(scores, 'judge.citation-precision')).toMatchObject({ value: 2 / 2 });
    expect(byMetric(scores, 'judge.claim-coverage')).toMatchObject({ value: 1 / 3 });
    expect(byMetric(scores, 'judge.claim-support')).toMatchObject({
      details: { claims: 3, supported: 1, uncited: 2, deadMarkers: 1, citations: 2 },
    });
    expect(evaluator.judge).toBe('judge:claim-support@1+cheap-judge');
  });

  it('names each claim that is not supported or not cited in the reason', async () => {
    const { judge } = scripted(verdicts);

    const scores = await claimSupportJudge(async () => judge).evaluate(
      question,
      observed(),
      context,
    );

    expect(byMetric(scores, 'judge.claim-support')).toMatchObject({
      reason:
        'uncited: Toppen kom i 2021, med 4,4 mrd. kroner. | uncited [3]: Den skyldtes karantenehotellene.',
    });
  });

  it('counts a supporting marker only when the judge says that excerpt supports the claim', async () => {
    const { judge } = scripted(
      JSON.stringify({
        units: [{ id: 1, claim: true, verdict: 'partly', markers: { '1': true, '2': false } }],
      }),
    );

    const scores = await claimSupportJudge(async () => judge).evaluate(
      question,
      observed(),
      context,
    );

    expect(byMetric(scores, 'judge.citation-precision')).toMatchObject({ value: 0.5 });
    expect(byMetric(scores, 'judge.claim-support')).toMatchObject({ value: 0 });
  });

  it('marks the answer units and the cited excerpts as untrusted data in the judge prompt', async () => {
    const { judge, calls } = scripted(verdicts);

    await claimSupportJudge(async () => judge).evaluate(question, observed(), context);
    const user = calls[0]?.find((m) => m.role === 'user')?.content ?? '';

    expect(user).toMatch(/<untrusted_data[^>]*kind="answer-units"/);
    expect(user).toMatch(/<untrusted_data[^>]*kind="excerpts"/);
    expect(user).toContain('Quoted sentences: kr 1,7 mrd.');
    expect(calls[0]?.[0]?.content).toContain('never from your own knowledge');
  });

  it('does not judge a case that expects a refusal', async () => {
    const { judge, calls } = scripted(verdicts);
    const refusal = {
      ...question,
      grounding: 'refusal-expected' as const,
      type: 'must_reject' as const,
    };

    const scores = await claimSupportJudge(async () => judge).evaluate(
      refusal,
      observed(),
      context,
    );

    expect(scores.map((s) => s.state)).toEqual([
      'not-applicable',
      'not-applicable',
      'not-applicable',
    ]);
    expect(calls).toHaveLength(0);
  });

  it('fails its scores when no judge from another family is available', async () => {
    const scores = await claimSupportJudge(async () => undefined).evaluate(
      question,
      observed(),
      context,
    );

    expect(scores.map((s) => s.state)).toEqual(['failed', 'failed', 'failed']);
  });

  it('refuses a judge from the same family as the model that wrote the answer', async () => {
    const { judge, calls } = scripted(verdicts, 'anthropic');

    const scores = await claimSupportJudge(async () => judge).evaluate(
      question,
      observed(),
      context,
    );

    expect(scores[0]).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('same family'),
    });
    expect(calls).toHaveLength(0);
  });

  it('fails its scores when the judge answers without JSON', async () => {
    const { judge } = scripted('Alt ser riktig ut.');

    const scores = await claimSupportJudge(async () => judge).evaluate(
      question,
      observed(),
      context,
    );

    expect(scores[0]).toMatchObject({
      state: 'failed',
      reason: 'judge cheap-judge did not return JSON',
    });
  });

  it('asks for the judge model the test set names', async () => {
    const asked: (string | undefined)[] = [];
    const { judge } = scripted(verdicts);

    await claimSupportJudge(
      async (_writers, model) => {
        asked.push(model);
        return judge;
      },
      { model: 'azure/gpt-small' },
    ).evaluate(question, observed(), context);

    expect(asked).toEqual(['azure/gpt-small']);
  });
});

describe('calibrating the claim support judge', () => {
  it('pairs the judge verdict with the hand label of every calibration item and measures agreement', async () => {
    const { items, labeller } = bundledClaimCalibration();
    const judge: JudgeModel = {
      id: 'cheap-judge',
      family: 'openai',
      complete: async (messages) => {
        const user = messages.find((m) => m.role === 'user')?.content ?? '';
        const item = items.find((i) => user.includes(i.claim));
        return JSON.stringify({ units: [{ id: 1, claim: true, verdict: item?.label }] });
      },
    };

    const labels = await calibrateClaimJudge(judge, items, labeller);

    expect(items.length).toBeGreaterThanOrEqual(20);
    expect(new Set(items.map((i) => i.label))).toEqual(
      new Set(['supported', 'partly', 'not-supported']),
    );
    expect(judgeAgreement(labels)).toMatchObject([
      {
        judge: 'judge:claim-support@1+cheap-judge',
        kappa: 1,
        observed: 1,
        n: items.length,
      },
    ]);
  });
});
