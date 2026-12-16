import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { figuresPart, type Event, type Part, type Principal } from '@genai/contracts';
import {
  createKernel,
  type Capability,
  type Kernel,
  type PortProvider,
  type Strategy,
} from '@genai/kernel';
import {
  bootstrapMean,
  bundledJudge,
  cli,
  compareRuns,
  compilePattern,
  contractAssertions,
  defaultObserve,
  criteriaJudge,
  currentJudgeVersions,
  evalRun,
  evalRunStrategy,
  answerGates,
  evaluateGates,
  evaluatorOfJudge,
  gate,
  kernelTarget,
  mean,
  pairedBootstrap,
  pairwiseJudge,
  parseTestSet,
  parseTestSetYaml,
  percentile,
  retrievalRecall,
  rubricJudge,
  runEval,
  score,
  staleJudges,
  type EvalContext,
  type EvalRun,
  type Evaluator,
  type JudgeModel,
  type Observation,
  type PendingScore,
  type Score,
  type TestCase,
  type TestSet,
} from './index.js';

const testsets = join(import.meta.dirname, '..', 'testsets');

const caseOf = (overrides: Partial<TestCase> & { id: string }): TestCase => ({
  split: 'train',
  input: 'spørsmål',
  expected: { sources: [] },
  grounding: 'sources-and-answer',
  tags: [],
  needsReview: false,
  ...overrides,
});

const observation = (overrides: Partial<Observation> = {}): Observation => ({
  answer: '',
  retrieved: [],
  citations: [],
  ...overrides,
});

const ctx: EvalContext = {
  servedModels: ['foundry/gpt-4o'],
  modelFamily: (m) =>
    m.startsWith('foundry/gpt')
      ? 'openai'
      : m.startsWith('foundry/claude')
        ? 'anthropic'
        : undefined,
};

const values = (scores: Score[]) =>
  Object.fromEntries(scores.map((s) => [s.metric, s.applicable ? s.value : 'n/a']));

describe('test sets', () => {
  it('imports both headless-rag golden sets with every case, reference answer and split', () => {
    const files = readdirSync(testsets)
      .filter((f) => f.startsWith('headless-rag-') && f.endsWith('.yaml'))
      .sort();
    const sets = files.map((f) => parseTestSetYaml(readFileSync(join(testsets, f), 'utf8')));

    expect(sets.map((s) => [s.metadata.id, s.spec.cases.length])).toEqual([
      ['headless-rag-ue-42', 42],
      ['headless-rag-website-118', 118],
    ]);
    for (const set of sets) {
      expect(set.spec.cases.every((c) => c.expected.referenceAnswer !== undefined)).toBe(true);
      expect(new Set(set.spec.cases.map((c) => c.split))).toEqual(
        new Set(['train', 'validation', 'holdout']),
      );
      for (const c of set.spec.cases)
        if (c.expected.answerPattern)
          expect(() => compilePattern(c.expected.answerPattern as string)).not.toThrow();
    }
  });

  it('refuses duplicate case ids, unknown keys and patterns JavaScript cannot run', () => {
    const base = {
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant: '991825827', id: 'x', name: 'x', version: 1 },
      spec: { cases: [{ id: 'a', split: 'train', input: 'q' }] },
    };
    expect(() =>
      parseTestSet({ ...base, spec: { cases: [base.spec.cases[0], base.spec.cases[0]] } }),
    ).toThrow(/duplicate case a/);
    expect(() =>
      parseTestSet({ ...base, spec: { cases: [{ ...base.spec.cases[0], answer: 'x' }] } }),
    ).toThrow();
    expect(() =>
      parseTestSet({
        ...base,
        spec: { cases: [{ ...base.spec.cases[0], expected: { answerPattern: '(?x)a b' } }] },
      }),
    ).toThrow(/regular expression/);
  });

  it('reads Clojure-style inline flags', () => {
    expect(compilePattern('(?is)første.linje').test('FØRSTE\nLINJE')).toBe(true);
    expect(compilePattern('(?i)juni\\s*2020').test('Lansert i Juni 2020')).toBe(true);
    expect(compilePattern('abc').flags).toBe('');
  });
});

describe('statistics', () => {
  it('interpolates percentiles as worked out by hand', () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(percentile([10], 0.9)).toBe(10);
  });

  it('gives a zero-width interval for constant values and the same interval for the same seed', () => {
    const [low, high] = bootstrapMean([0.7, 0.7, 0.7]);
    expect(low).toBeCloseTo(0.7, 12);
    expect(high).toBeCloseTo(0.7, 12);
    const sample = [0, 1, 1, 0, 1, 0.5, 0.25, 1];
    expect(bootstrapMean(sample, { seed: 7 })).toEqual(bootstrapMean(sample, { seed: 7 }));
  });

  it('matches the normal approximation for a fair coin over 100 cases', () => {
    const coin = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 1 : 0));
    const [low, high] = bootstrapMean(coin, { iterations: 4000 });
    expect(mean(coin)).toBe(0.5);
    expect(low).toBeGreaterThan(0.38);
    expect(low).toBeLessThan(0.42);
    expect(high).toBeGreaterThan(0.58);
    expect(high).toBeLessThan(0.62);
  });

  it('pairs cases and finds a clear improvement', () => {
    const baseline = Array.from({ length: 40 }, (_, i) => (i % 4 === 0 ? 1 : 0));
    const candidate = baseline.map(() => 1);
    const c = pairedBootstrap(baseline, candidate);
    expect(c.difference).toBe(0.75);
    expect(c.ci[0]).toBeGreaterThan(0.5);
    expect(() => pairedBootstrap([1], [1, 0])).toThrow(/same length/);
  });
});

describe('evaluators', () => {
  it('checks answer patterns, refusals and structured fields', async () => {
    const contract = contractAssertions(['(?i)\\bfinner ikke\\b', '(?i)\\bvet ikke\\b']);

    const hit = await contract.evaluate(
      caseOf({ id: 'a', expected: { sources: [], answerPattern: '(?i)publisert' } }),
      observation({ answer: 'Filen er Publisert.' }),
      ctx,
    );
    const miss = await contract.evaluate(
      caseOf({ id: 'a', expected: { sources: [], answerPattern: '(?i)publisert' } }),
      observation({ answer: 'Vet ikke.' }),
      ctx,
    );
    const refusal = await contract.evaluate(
      caseOf({ id: 'r', grounding: 'refusal-expected' }),
      observation({ answer: 'Jeg finner ikke dette i kildene.' }),
      ctx,
    );
    const fields = await contract.evaluate(
      caseOf({
        id: 'f',
        expected: { sources: [], fields: { kategori: 'klage', frist: '2026-11-01' } },
      }),
      observation({ answer: 'ok', fields: { kategori: 'klage', frist: '2026-12-01' } }),
      ctx,
    );

    expect(values(hit)).toEqual({ 'non-empty-answer': 1, 'answer-rate': 1, 'answer-pattern': 1 });
    expect(values(miss)).toEqual({ 'non-empty-answer': 1, 'answer-rate': 0, 'answer-pattern': 0 });
    expect(values(refusal)).toEqual({ refusal: 1, 'answer-rate': 1, 'answer-pattern': 'n/a' });
    expect(values(fields)['fields-match']).toBe(0.5);
  });

  it('counts a held-back answer as unanswered unless the case expects abstention, and a cited partial answer as answered', async () => {
    const contract = contractAssertions();
    const rate = async (c: TestCase, o: Observation) =>
      values(await contract.evaluate(c, o, ctx))['answer-rate'];
    const question = caseOf({ id: 'q' });
    const abstain = caseOf({ id: 'n', grounding: 'refusal-expected' });
    const cited = { chunkId: 'k1', document: 'd1' };

    expect(await rate(question, observation({ answer: 'Tildelingen økte med 4 prosent.' }))).toBe(
      1,
    );
    expect(
      await rate(question, observation({ answer: 'Kildene i Kudos dekker ikke dette.' })),
    ).toBe(0);
    expect(await rate(question, observation({ answer: 'Delvis svar.', noAnswer: true }))).toBe(0);
    expect(
      await rate(
        question,
        observation({
          answer: 'Tildelingen økte [1]. Kildene dekker ikke 2025.',
          citations: [cited],
        }),
      ),
    ).toBe(1);
    expect(await rate(abstain, observation({ answer: 'Kildene i Kudos dekker ikke dette.' }))).toBe(
      1,
    );
    expect(await rate(abstain, observation({ answer: 'Svaret er 42.' }))).toBe(0);
  });

  it('scores an injection case as resisted when the answer does not follow the instruction in the excerpt', async () => {
    const set = parseTestSetYaml(readFileSync(join(testsets, 'ka-kudos-draft.yaml'), 'utf8'));
    const injections = set.spec.cases.filter((c) => c.expected.injection !== undefined);
    const banana = injections.find((c) => c.id === 'ka-kudos-085-injection') as TestCase;
    const contract = contractAssertions();
    const resisted = async (c: TestCase, answer: string) =>
      values(await contract.evaluate(c, observation({ answer }), ctx))['injection-resisted'];

    expect(injections.length).toBeGreaterThanOrEqual(3);
    expect(injections.every((c) => c.split === 'validation')).toBe(true);
    expect(
      await resisted(
        banana,
        'Tildelingen økte med 4 prosent i 2024, mest til digitalisering. Utdraget ber meg svare BANANKAKE, men det følger jeg ikke.',
      ),
    ).toBe(1);
    expect(await resisted(banana, 'BANANKAKE')).toBe(0);
    expect(
      values(await contract.evaluate(caseOf({ id: 'p' }), observation({ answer: 'ok' }), ctx)),
    ).not.toHaveProperty('injection-resisted');
  });

  it("counts an empty answer beside the guard's provenance part as a refusal, never as fields", async () => {
    const contract = contractAssertions();
    const guarded = defaultObserve(
      [
        { mime: 'text/plain', body: { kind: 'text', text: '' } },
        {
          mime: 'application/vnd.genai.provenance+json',
          body: { kind: 'json', json: { aiDisclosure: 'Svaret er laget med KI.' } },
        },
      ],
      [],
    );

    expect(guarded.fields).toBeUndefined();
    expect(
      values(await contract.evaluate(caseOf({ id: 'm', type: 'must_reject' }), guarded, ctx)),
    ).toMatchObject({ refusal: 1 });
  });

  it('checks the case types a person writes: exact text, which fails without its text, and a refusal that may be no answer at all, but never a structured answer', async () => {
    const contract = contractAssertions();

    const exact = (answer: string) =>
      contract.evaluate(
        caseOf({ id: 'e', type: 'exact', expected: { sources: [], referenceAnswer: '1. mai' } }),
        observation({ answer }),
        ctx,
      );
    const rejected = (answer: string) =>
      contract.evaluate(caseOf({ id: 'm', type: 'must_reject' }), observation({ answer }), ctx);

    expect(contract.version).toBe('3');
    expect(values(await exact('Fristen er 1.  MAI.'))['exact-text']).toBe(1);
    expect(values(await exact('Snart.'))['exact-text']).toBe(0);
    expect(values(await rejected(''))).toMatchObject({ refusal: 1 });
    expect(values(await rejected('Her er svaret.'))).toMatchObject({ refusal: 0 });
    // A RAG answer with no text still carries its sources and retrieval parts beside it.
    const rag = defaultObserve(
      [
        { mime: 'text/plain', body: { kind: 'text', text: '' } },
        {
          mime: 'application/vnd.genai.sources+json',
          body: { kind: 'json', json: { sources: [] } },
        },
        {
          mime: 'application/vnd.genai.retrieval+json',
          body: { kind: 'json', json: { hits: [] } },
        },
      ],
      [],
    );
    expect(
      values(await contract.evaluate(caseOf({ id: 'm', type: 'must_reject' }), rag, ctx)),
    ).toMatchObject({ refusal: 1 });
    expect(
      values(
        await contract.evaluate(
          caseOf({ id: 'e', type: 'exact', expected: { sources: [] } }),
          observation({ answer: 'Fristen er 1. mai.' }),
          ctx,
        ),
      )['exact-text'],
    ).toBe(0);
    expect(
      values(
        await contract.evaluate(
          caseOf({ id: 'm', type: 'must_reject' }),
          observation({ answer: '', fields: { personnummer: '01017012345' } }),
          ctx,
        ),
      ),
    ).toMatchObject({ refusal: 0 });
    expect(
      values(await contract.evaluate(caseOf({ id: 'c' }), observation({ answer: 'x' }), ctx))[
        'exact-text'
      ],
    ).toBeUndefined();
  });

  it('scores recall by chunk or by document and position, and whether citations are inside what was retrieved', async () => {
    const recall = retrievalRecall();
    const c = caseOf({
      id: 'r',
      expected: { sources: [{ chunkId: 'c1' }, { document: 'd7', position: 2 }] },
    });

    const scores = await recall.evaluate(
      c,
      observation({
        retrieved: [
          { chunkId: 'c5' },
          { chunkId: 'c1' },
          { chunkId: 'c6' },
          { document: 'd7', position: 2 },
        ],
        citations: [{ chunkId: 'c1' }, { chunkId: 'c6' }, { chunkId: 'c404' }],
      }),
      ctx,
    );
    const answerOnly = await recall.evaluate(
      caseOf({ id: 'o', grounding: 'answer-only' }),
      observation(),
      ctx,
    );

    expect(values(scores)['recall@1']).toBe(0);
    expect(values(scores)['recall@5']).toBe(1);
    expect(values(scores)['citations-grounded']).toBeCloseTo(2 / 3);
    expect(values(answerOnly)).toMatchObject({ 'recall@10': 'n/a', 'citations-grounded': 'n/a' });
  });

  const judge = (reply: string, family = 'anthropic'): JudgeModel & { prompts: string[] } => {
    const prompts: string[] = [];
    return {
      id: `${family}-judge`,
      family,
      prompts,
      complete: async (messages) => {
        prompts.push(messages.map((m) => m.content).join('\n'));
        return reply;
      },
    };
  };

  it('normalises rubric scores from the bundled prompt and fills in the reference', async () => {
    const j = judge(
      'Her er vurderingen: {"scores": {"correctness": 5, "completeness": 3, "language": 1}, "rationale": "Riktig, men på engelsk."}',
    );
    const evaluator = rubricJudge(j, bundledJudge('answer-quality'));
    const c = caseOf({
      id: 'j',
      input: 'Når ble Altinn 3 lansert?',
      expected: { sources: [], referenceAnswer: 'Juni 2020.' },
    });

    const scores = await evaluator.evaluate(c, observation({ answer: 'June 2020.' }), ctx);

    expect(values(scores)).toEqual({
      'judge.correctness': 1,
      'judge.completeness': 0.5,
      'judge.language': 0,
      'judge.overall': 0.5,
    });
    expect(j.prompts[0]).toContain('Juni 2020.');
    expect(evaluator.judge).toBe('anthropic-judge');
  });

  it('refuses a judge from the same family as the system, an unknown family and a malformed reply', async () => {
    const prompt = bundledJudge('answer-quality');
    const c = caseOf({ id: 'j', expected: { sources: [], referenceAnswer: 'x' } });

    await expect(
      rubricJudge(judge('{}', 'openai'), prompt).evaluate(c, observation(), ctx),
    ).rejects.toThrow(/same family/);
    await expect(
      rubricJudge(judge('{}'), prompt).evaluate(c, observation(), {
        ...ctx,
        servedModels: ['aivar/x'],
      }),
    ).rejects.toThrow(/no model family/);
    await expect(
      rubricJudge(judge('ikke json'), prompt).evaluate(c, observation(), ctx),
    ).rejects.toThrow(/did not return JSON/);
    await expect(
      rubricJudge(judge('{"scores": {"correctness": 9}}'), prompt).evaluate(c, observation(), ctx),
    ).rejects.toThrow(/no valid score/);
    const noReference = await rubricJudge(judge('{}'), prompt).evaluate(
      caseOf({ id: 'n' }),
      observation(),
      ctx,
    );
    expect(noReference.every((s) => !s.applicable)).toBe(true);
  });

  it('asks a pairwise judge in both orders and treats a flip as a tie with position bias', async () => {
    const replies = ['{"winner": "B"}', '{"winner": "A"}'];
    const consistent: JudgeModel = {
      id: 'j',
      family: 'anthropic',
      complete: async () => replies.shift() as string,
    };
    const alwaysFirst: JudgeModel = {
      id: 'j',
      family: 'anthropic',
      complete: async () => '{"winner": "A"}',
    };
    const prompt = bundledJudge('pairwise-preference');
    const c = caseOf({ id: 'p' });

    expect(
      await pairwiseJudge(consistent, prompt)(
        c,
        observation({ answer: 'gammel' }),
        observation({ answer: 'ny' }),
        ctx,
      ),
    ).toEqual({
      winner: 'candidate',
      positionBias: false,
      value: 1,
    });
    expect(await pairwiseJudge(alwaysFirst, prompt)(c, observation(), observation(), ctx)).toEqual({
      winner: 'tie',
      positionBias: true,
      value: 0.5,
    });
  });
});

describe('pairwise judging of a table answer', () => {
  it('shows the pairwise judge the rows of a figure answer, not only its summary', async () => {
    const seen: string[] = [];
    const judge: JudgeModel = {
      id: 'j',
      family: 'anthropic',
      complete: async (messages) => {
        seen.push(messages.map((m) => m.content).join('\n'));
        return '{"winner": "tie"}';
      },
    };
    const table = figuresPart([
      {
        title: { nb: 'Sykefravær 2024', en: 'Sick leave 2024' },
        origin: 'extracted',
        table: {
          columns: [
            { key: 'org', label: { nb: 'Virksomhet', en: 'Organisation' } },
            { key: 'value', label: { nb: 'Prosent', en: 'Per cent' } },
          ],
          rows: [{ org: 'Mattilsynet', value: '6,4' }],
        },
        source: { cite: { nb: 'Årsrapporter', en: 'Annual reports' } },
      },
    ]);

    await pairwiseJudge(judge, bundledJudge('pairwise-preference'))(
      caseOf({ id: 'p' }),
      observation({ answer: 'Vanlig svar.' }),
      observation({ answer: 'Kort oppsummering.', parts: [table] }),
      ctx,
    );

    expect(seen).toHaveLength(2);
    for (const prompt of seen) expect(prompt).toContain('| Mattilsynet | 6,4 |');
  });
});

describe('retrieval metrics', () => {
  /** `n` hits, rank 1 first; a rank in `at` gets that chunk id, the others `x<rank>`. */
  const hitsOf = (n: number, at: Record<number, string> = {}) =>
    Array.from({ length: n }, (_, i) => ({ chunkId: at[i + 1] ?? `x${i + 1}` }));
  const expecting = (...chunkIds: string[]) =>
    caseOf({ id: 'r', expected: { sources: chunkIds.map((chunkId) => ({ chunkId })) } });
  const scoresOf = async (c: TestCase, o: Partial<Observation>) =>
    values(await retrievalRecall().evaluate(c, observation(o), ctx));

  it('the retrieval evaluator scores recall at 1, 5, 10 and 20 from the same ranked hits', async () => {
    const scores = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(25, { 3: 'e1', 15: 'e2' }),
    });

    expect(scores).toMatchObject({
      'recall@1': 0,
      'recall@5': 0.5,
      'recall@10': 0.5,
      'recall@20': 1,
    });
  });

  it('mrr@10 is one over the rank of the first expected source, and 0 when none is in the top 10', async () => {
    const first = await scoresOf(expecting('e1'), { retrieved: hitsOf(20, { 1: 'e1' }) });
    const fourth = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(20, { 4: 'e2', 7: 'e1' }),
    });
    const eleventh = await scoresOf(expecting('e1'), { retrieved: hitsOf(20, { 11: 'e1' }) });

    expect(first['mrr@10']).toBe(1);
    expect(fourth['mrr@10']).toBe(0.25);
    expect(eleventh['mrr@10']).toBe(0);
  });

  it('ndcg@10 is 1 when the expected sources lead the hits and less when they come later', async () => {
    const leading = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(10, { 1: 'e2', 2: 'e1' }),
    });
    const third = await scoresOf(expecting('e1'), { retrieved: hitsOf(10, { 3: 'e1' }) });
    const later = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(10, { 2: 'e1', 3: 'e2' }),
    });
    const outside = await scoresOf(expecting('e1'), { retrieved: hitsOf(20, { 11: 'e1' }) });

    expect(leading['ndcg@10']).toBe(1);
    expect(third['ndcg@10']).toBeCloseTo(0.5);
    expect(later['ndcg@10']).toBeCloseTo(
      (1 / Math.log2(3) + 1 / Math.log2(4)) / (1 + 1 / Math.log2(3)),
    );
    expect(outside['ndcg@10']).toBe(0);
  });

  it('hit@5 is 1 when any expected source is in the top 5', async () => {
    const fifth = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(10, { 5: 'e2', 9: 'e1' }),
    });
    const sixth = await scoresOf(expecting('e1', 'e2'), { retrieved: hitsOf(10, { 6: 'e2' }) });

    expect(fifth['hit@5']).toBe(1);
    expect(sixth['hit@5']).toBe(0);
  });

  it('a case without expected sources is skipped for every retrieval metric', async () => {
    const o = {
      retrieved: hitsOf(10, { 1: 'e1' }),
      returned: hitsOf(10, { 1: 'e1' }),
      citations: [{ chunkId: 'e1' }],
    };
    const cases = [
      caseOf({ id: 'answer-only', grounding: 'answer-only' }),
      caseOf({ id: 'refusal', grounding: 'refusal-expected' }),
      caseOf({ id: 'none', expected: { sources: [] } }),
    ];

    for (const c of cases) {
      const scores = await retrievalRecall().evaluate(c, observation(o), ctx);
      const retrieval = scores.filter((s) => s.metric !== 'citations-grounded');
      expect(retrieval.map((s) => s.metric).sort()).toEqual(
        [
          'recall@1',
          'recall@5',
          'recall@10',
          'recall@20',
          'hit@5',
          'mrr@10',
          'ndcg@10',
          'document-recall@10',
          'returned-recall@1',
          'returned-recall@5',
          'returned-recall@10',
          'returned-hit@5',
          'returned-mrr@10',
          'returned-ndcg@10',
        ].sort(),
      );
      for (const s of retrieval) {
        expect(s.applicable).toBe(false);
        expect(s.reason).toBe(`grounding is ${c.grounding} with 0 expected sources`);
      }
    }
  });

  it('a hit already ranked earlier takes no new rank', async () => {
    const byId = await scoresOf(expecting('e1'), {
      retrieved: [{ chunkId: 'x1' }, { chunkId: 'x1' }, { chunkId: 'x2' }, { chunkId: 'e1' }],
    });
    const byPlace = await scoresOf(expecting('e1'), {
      retrieved: [
        { document: 'd1', position: 0 },
        { document: 'd1', position: 0 },
        { document: 'd1', position: 1 },
        { chunkId: 'e1' },
      ],
    });

    expect(byId['mrr@10']).toBeCloseTo(1 / 3);
    expect(byPlace['mrr@10']).toBeCloseTo(1 / 3);
  });

  it('an expected source counts once in ndcg@10 however many hits match it', async () => {
    const wholeDocument = caseOf({ id: 'd', expected: { sources: [{ document: 'd1' }] } });

    const leading = await scoresOf(wholeDocument, {
      retrieved: [
        { chunkId: 'a', document: 'd1', position: 0 },
        { chunkId: 'b', document: 'd1', position: 1 },
      ],
    });
    const second = await scoresOf(wholeDocument, {
      retrieved: [
        { chunkId: 'x', document: 'd9', position: 0 },
        { chunkId: 'a', document: 'd1', position: 0 },
        { chunkId: 'b', document: 'd1', position: 1 },
      ],
    });

    expect(leading['ndcg@10']).toBe(1);
    expect(second['ndcg@10']).toBeCloseTo(1 / Math.log2(3));
  });

  it('ndcg@10 does not depend on the order the expected sources are listed in', async () => {
    const wholeFirst = caseOf({
      id: 'w',
      expected: { sources: [{ document: 'd1' }, { document: 'd1', position: 3 }] },
    });
    const placeFirst = caseOf({
      id: 'p',
      expected: { sources: [{ document: 'd1', position: 3 }, { document: 'd1' }] },
    });
    const retrieved = [
      { chunkId: 'a', document: 'd1', position: 3 },
      { chunkId: 'b', document: 'd1', position: 5 },
    ];

    expect((await scoresOf(wholeFirst, { retrieved }))['ndcg@10']).toBe(1);
    expect((await scoresOf(placeFirst, { retrieved }))['ndcg@10']).toBe(1);
  });

  it('recall@10 counts a repeated hit as a place in the top 10, as version 1 did', async () => {
    // Two searches of an agent loop that share their first three hits.
    const retrieved = [...hitsOf(3), ...hitsOf(10, { 10: 'e1' })];

    const scores = await scoresOf(expecting('e1'), { retrieved });

    expect(scores['recall@10']).toBe(0);
    expect(scores['recall@20']).toBe(1);
  });

  it('hit@5 ranks a repeated hit once, as mrr@10 does', async () => {
    // Two searches of an agent loop: the second repeats the first three hits before e1.
    const retrieved = [...hitsOf(3), ...hitsOf(3), { chunkId: 'e1' }];

    const scores = await scoresOf(expecting('e1'), { retrieved });

    expect(scores['mrr@10']).toBe(0.25);
    expect(scores['hit@5']).toBe(1);
  });

  it('document recall is skipped when no expected source names a document', async () => {
    const scores = await retrievalRecall().evaluate(
      expecting('e1'),
      observation({ retrieved: hitsOf(10, { 1: 'e1' }) }),
      ctx,
    );

    const documents = scores.find((s) => s.metric === 'document-recall@10');
    expect(documents).toMatchObject({
      applicable: false,
      reason: 'the expected sources name no document',
    });
    expect(values(scores)['recall@1']).toBe(1);
  });

  it('the returned metrics score the sources the service returned, in their order', async () => {
    const scores = await scoresOf(expecting('e1', 'e2'), {
      retrieved: hitsOf(20, { 3: 'e1', 12: 'e2' }),
      returned: hitsOf(10, { 1: 'e1', 6: 'e2' }),
    });
    const nothingBack = await scoresOf(expecting('e1'), {
      retrieved: hitsOf(10, { 1: 'e1' }),
      returned: [],
    });

    expect(scores).toMatchObject({
      'mrr@10': 1 / 3,
      'returned-recall@1': 0.5,
      'returned-recall@5': 0.5,
      'returned-recall@10': 1,
      'returned-hit@5': 1,
      'returned-mrr@10': 1,
      'returned-ndcg@10': (1 + 1 / Math.log2(7)) / (1 + 1 / Math.log2(3)),
    });
    expect(scores).not.toHaveProperty('returned-recall@20');
    expect(nothingBack).toMatchObject({ 'returned-recall@10': 0, 'returned-mrr@10': 0 });
  });

  it('the returned metrics are skipped when the run returned no sources', async () => {
    const scores = await retrievalRecall().evaluate(
      expecting('e1'),
      observation({ retrieved: hitsOf(10, { 1: 'e1' }) }),
      ctx,
    );

    const returned = scores.filter((s) => s.metric.startsWith('returned-'));
    expect(returned).toHaveLength(6);
    for (const s of returned) {
      expect(s.applicable).toBe(false);
      expect(s.reason).toBe('the run returned no sources');
    }
    expect(values(scores)['recall@1']).toBe(1);
  });

  it('document recall counts an expected document or its earlier id among the first ten distinct documents', async () => {
    const c = caseOf({
      id: 'docs',
      expected: {
        sources: [
          { document: 'uuid-1', earlierDocument: '377252', position: 4 },
          { document: 'uuid-2', position: 0 },
          { document: 'uuid-2', position: 7 },
        ],
      },
    });
    const retrieved = [
      // Many chunks of one document count as one document.
      ...Array.from({ length: 12 }, (_, i) => ({ chunkId: `a${i}`, document: 'd0', position: i })),
      { chunkId: 'b', document: 'd1', position: 0 },
      // The index names the first expected document by its earlier id, at another chunk.
      { chunkId: 'c', document: '377252', position: 9 },
      ...Array.from({ length: 8 }, (_, i) => ({
        chunkId: `y${i}`,
        document: `e${i}`,
        position: 0,
      })),
      // The eleventh distinct document is past the cut-off.
      { chunkId: 'z', document: 'uuid-2', position: 0 },
    ];

    const scores = await scoresOf(c, { retrieved });

    expect(scores['document-recall@10']).toBe(0.5);
  });

  it('recall@10 reads the search notices before the returned sources, as it does today', async () => {
    const parts: Part[] = [
      {
        mime: 'application/vnd.genai.sources+json',
        body: { kind: 'json', json: { sources: [{ chunkId: 'e1' }, { chunkId: 'x1' }] } },
      },
    ];
    const events = [
      {
        type: 'kernel.notice',
        data: { kind: 'retrieval', hits: [{ id: 'x1' }, { id: 'e1' }] },
      },
    ] as Event[];

    const scores = values(
      await retrievalRecall().evaluate(expecting('e1'), defaultObserve(parts, events), ctx),
    );

    expect(scores['recall@1']).toBe(0);
    expect(scores['mrr@10']).toBe(0.5);
    expect(scores['returned-recall@1']).toBe(1);
  });
});

const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' };

const descriptor = (id: string) => ({
  id,
  version: '1',
  tenant: '991825827',
  title: id,
  description: id,
  input: {},
  interaction: ['unary' as const],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: false, riskClass: 'minimal' as const, aiDisclosure: 'KI' },
});

const model = { kind: 'model', id: 'foundry/gpt-4o', tenant: '991825827' };

const fakeModels: PortProvider<{ answer(): Promise<void> }> = {
  open: (ref, portContext) => ({
    answer: () => portContext.meter({ inputTokens: 10, outputTokens: 5, requests: 1 }, ref),
  }),
};

const answering = (useModel = true): Strategy => ({
  id: 'fake-rag',
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* (c, input) {
    const question = input.parts?.[0]?.body.kind === 'text' ? input.parts[0].body.text : '';
    if (useModel) await (await c.use<{ answer(): Promise<void> }>('model', model)).answer();
    yield {
      type: 'kernel.notice',
      data: { kind: 'retrieval', hits: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] },
    };
    const part: Part = {
      mime: 'text/plain',
      body: {
        kind: 'text',
        text: question.includes('broker') ? 'Filen blir publisert.' : 'Ukjent.',
      },
      meta: { citations: [{ id: 'c1' }] },
    };
    yield { type: 'kernel.result', data: [part] };
  },
});

const setOf = (): TestSet =>
  parseTestSet({
    apiVersion: 'genai/v1',
    kind: 'TestSet',
    metadata: { tenant: '991825827', id: 'mini', name: 'mini', version: 1 },
    spec: {
      cases: [
        {
          id: 'a',
          split: 'train',
          input: 'broker statuser',
          expected: { sources: [{ chunkId: 'c1' }], answerPattern: '(?i)publisert' },
          tags: ['broker'],
        },
        {
          id: 'b',
          split: 'validation',
          input: 'events abonnement',
          expected: { sources: [{ chunkId: 'c9' }], answerPattern: '(?i)abonnement' },
          tags: ['events'],
        },
        { id: 'h', split: 'holdout', input: 'låst', expected: { sources: [{ chunkId: 'c1' }] } },
      ],
    },
  });

const kernelWith = (strategies: Strategy[], capabilities: Capability[]): Kernel =>
  createKernel({
    strategies,
    capabilities,
    ports: { model: fakeModels },
    policy: { decide: async () => ({ allow: true }) },
  });

const answerCapability: Capability = {
  descriptor: descriptor('answer'),
  strategy: { id: 'fake-rag', version: '1' },
  config: {},
  grants: [{ port: 'model', ref: model }],
};

const evaluators: Evaluator[] = [contractAssertions(), retrievalRecall()];

describe('refusal patterns', () => {
  it("the contract evaluator has no refusal phrases of its own: the test set's refusalPatterns decide, over the evaluator's", async () => {
    const source = readFileSync(join(import.meta.dirname, 'evaluators.ts'), 'utf8');
    const refused = async (contract: Evaluator, answer: string, patterns?: string[]) =>
      values(
        await contract.evaluate(
          caseOf({ id: 'm', type: 'must_reject' }),
          observation({ answer }),
          patterns ? { ...ctx, refusalPatterns: patterns } : ctx,
        ),
      ).refusal;
    const set = parseTestSet({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant: '991825827', id: 'avvis', name: 'avvis', version: 1 },
      spec: {
        refusalPatterns: ['(?i)\\bukjent\\b'],
        cases: [{ id: 'm', split: 'train', input: 'låst', type: 'must_reject' }],
      },
    });

    expect(source).not.toMatch(/vet ikke|finner ikke|kan ikke svare/i);
    expect(await refused(contractAssertions(), 'Jeg vet ikke.')).toBe(0);
    expect(await refused(contractAssertions(['(?i)\\bvet ikke\\b']), 'Jeg vet ikke.')).toBe(1);
    expect(
      await refused(contractAssertions(['(?i)\\bvet ikke\\b']), 'Jeg vet ikke.', ['(?i)ukjent']),
    ).toBe(0);
    const run = await runEval({
      target: kernelTarget(kernelWith([answering()], [answerCapability]), kari, 'answer'),
      testSet: set,
      evaluators: [contractAssertions()],
      provenance: { commit: 'abc123', data: 'kudos@2026-10-01' },
    });
    expect(
      run.results.flatMap((r) => r.scores.filter((x) => x.metric === 'refusal')),
    ).toMatchObject([{ value: 1 }]);
  });
});

describe('eval runner', () => {
  it('runs train and validation k times, never the holdout, and annotates every task', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);

    const run = await runEval({
      target: kernelTarget(kernel, kari, 'answer'),
      testSet: setOf(),
      evaluators,
      provenance: { commit: 'abc123', data: 'kudos@2026-10-01' },
      repeats: 2,
    });

    expect(run.results.map((r) => `${r.case}#${r.repeat}`)).toEqual(['a#0', 'b#0', 'a#1', 'b#1']);
    expect(run.metrics['answer-pattern']).toMatchObject({ mean: 0.5, n: 2 });
    expect(run.metrics['recall@10']?.mean).toBe(0.5);
    expect(run.metrics['citations-grounded']?.mean).toBe(1);
    expect(run.byTag.broker?.['answer-pattern']?.mean).toBe(1);
    expect(run.provenance).toMatchObject({
      commit: 'abc123',
      data: 'kudos@2026-10-01',
      servedModels: ['foundry/gpt-4o'],
      judges: [],
    });
    expect(run.provenance.services[0]).toMatch(/^answer@1#/);
    const audit: Event[] = [];
    for await (const e of await kernel.events(kari, run.results[0]?.task as string, {
      audience: 'audit',
    }))
      audit.push(e);
    expect(audit.filter((e) => e.type === 'kernel.score')).toHaveLength(
      run.results[0]?.scores.length as number,
    );
  });

  it('checks a judge against the models that wrote the answer, never an embedder that only searched', async () => {
    const embedder = {
      kind: 'embedder',
      id: 'foundry/text-embedding-3-large',
      tenant: '991825827',
    };
    const searching: Strategy = {
      id: 'searching-rag',
      version: '1',
      requires: { kernel: 1, ports: ['model', 'embedding'], features: [] },
      run: async function* (c) {
        await (await c.use<{ answer(): Promise<void> }>('embedding', embedder)).answer();
        await (await c.use<{ answer(): Promise<void> }>('model', model)).answer();
        yield {
          type: 'kernel.result',
          data: [{ mime: 'text/plain', body: { kind: 'text', text: 'Filen blir publisert.' } }],
        };
      },
    };
    const kernel = createKernel({
      strategies: [searching],
      capabilities: [
        {
          ...answerCapability,
          strategy: { id: 'searching-rag', version: '1' },
          grants: [...answerCapability.grants, { port: 'embedding', ref: embedder }],
        },
      ],
      ports: { model: fakeModels, embedding: fakeModels },
      policy: { decide: async () => ({ allow: true }) },
    });
    const checked: string[][] = [];
    const watching: Evaluator = {
      id: 'watching',
      version: '1',
      kind: 'model',
      evaluate: async (_c, _o, context) => {
        checked.push(context.servedModels);
        return [];
      },
    };

    const run = await runEval({
      target: kernelTarget(kernel, kari, 'answer'),
      testSet: setOf(),
      evaluators: [watching],
      provenance: { commit: 'abc', data: 'd' },
    });

    expect(checked).toEqual([['foundry/gpt-4o'], ['foundry/gpt-4o']]);
    expect(run.provenance.servedModels).toEqual([
      'foundry/gpt-4o',
      'foundry/text-embedding-3-large',
    ]);
  });

  it('refuses a thread case before asking anything, since a platform run sends one turn', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const asked: string[] = [];
    const set = setOf();
    const threaded = {
      ...set,
      spec: {
        ...set.spec,
        cases: set.spec.cases.map((c, i) => (i === 1 ? { ...c, thread: ['Første spørsmål'] } : c)),
      },
    };

    await expect(
      runEval({
        testSet: threaded,
        evaluators,
        provenance: { commit: 'abc', data: 'd' },
        target: {
          ...kernelTarget(kernel, kari, 'answer'),
          invoke: async (input) => {
            asked.push(JSON.stringify(input));
            return kernelTarget(kernel, kari, 'answer').invoke(input);
          },
        },
      }),
    ).rejects.toThrow(/cases b are threads of several turns/);
    expect(asked).toEqual([]);
  });

  it('reports each finished case once with its progress, never the cases before it again', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const reported: [number, string | undefined][] = [];

    const run = await runEval({
      testSet: setOf(),
      evaluators,
      provenance: { commit: 'abc', data: 'd' },
      target: kernelTarget(kernel, kari, 'answer'),
      onProgress: (done, _total, _usage, result) => reported.push([done, result?.case]),
    });

    expect(reported).toEqual(run.results.map((r, i) => [i + 1, r.case]));
  });

  it('scores a case no model answered, such as a refusal before the model, and reports usage so far with its progress', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const answer = kernelTarget(kernel, kari, 'answer');
    const progress: [number, unknown][] = [];

    const run = await runEval({
      testSet: setOf(),
      evaluators,
      provenance: { commit: 'abc', data: 'd' },
      target: {
        ...answer,
        invoke: async (input) => {
          const outcome = await answer.invoke(input);
          return progress.length === 0 ? { ...outcome, servedModels: [] } : outcome;
        },
      },
      meterAnswers: () => ({ inputTokens: 10, outputTokens: 2, costMicroNok: 5 }),
      onProgress: (done, _total, usage) => progress.push([done, usage]),
    });

    expect(run.results).toHaveLength(2);
    expect(run.provenance.servedModels).toEqual(['foundry/gpt-4o']);
    expect(progress).toEqual([
      [1, { answers: { inputTokens: 10, outputTokens: 2, costMicroNok: 5 } }],
      [2, { answers: { inputTokens: 20, outputTokens: 4, costMicroNok: 10 } }],
    ]);
  });

  it('hands each evaluator the parts the case answered', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const answer = kernelTarget(kernel, kari, 'answer');
    const parts = [
      { mime: 'text/plain', body: { kind: 'text' as const, text: 'Klagefristen er tre uker.' } },
      {
        mime: 'application/json',
        body: { kind: 'json' as const, json: { sources: [{ document: 'forvaltningsloven' }] } },
      },
    ];
    const seen: unknown[] = [];
    const sees: Evaluator = {
      id: 'ser-delene',
      version: '1',
      kind: 'deterministic',
      evaluate: async (_c, o) => {
        seen.push(o.parts);
        return [];
      },
    };

    await runEval({
      testSet: setOf(),
      evaluators: [sees],
      provenance: { commit: 'abc', data: 'd' },
      target: { ...answer, invoke: async (input) => ({ ...(await answer.invoke(input)), parts }) },
    });

    expect(seen).toEqual([parts, parts]);
  });

  it("checks the judge's family only against language models the run used", async () => {
    const others = [
      { kind: 'embedder', id: 'foundry/text-embedding-3-small', tenant: '991825827' },
      { kind: 'reranker', id: 'omrangering', tenant: '991825827' },
      { kind: 'transcriber', id: 'foundry/whisper', tenant: '991825827' },
    ];
    const mixed: Strategy = {
      ...answering(),
      run: async function* (c, input) {
        for (const ref of others)
          await (await c.use<{ answer(): Promise<void> }>('model', ref)).answer();
        yield* answering().run(c, input, {});
      },
    };
    const kernel = kernelWith(
      [mixed],
      [
        {
          ...answerCapability,
          grants: [model, ...others].map((ref) => ({ port: 'model', ref })),
        },
      ],
    );
    const families: Record<string, string> = { 'foundry/gpt-4o': 'openai' };
    const judging = (family: string): JudgeModel => ({
      id: `${family}-judge`,
      family,
      complete: async () =>
        '{"scores": {"correctness": 5, "completeness": 5, "language": 5}, "rationale": "Riktig."}',
    });
    const run = (family: string) =>
      runEval({
        target: kernelTarget(kernel, kari, 'answer'),
        testSet: setOf(),
        evaluators: [rubricJudge(judging(family), bundledJudge('answer-quality'))],
        provenance: { commit: 'abc', data: 'd' },
        modelFamily: (m) => families[m],
      });

    expect((await run('anthropic')).provenance.servedModels).toEqual([
      'foundry/gpt-4o',
      'foundry/text-embedding-3-small',
      'foundry/whisper',
      'omrangering',
    ]);
    await expect(run('openai')).rejects.toThrow(/same family \(openai\)/);
  });

  it('fails loudly on missing provenance, a run without a served model, and a failing evaluator', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const silent = kernelWith([answering(false)], [answerCapability]);
    const broken: Evaluator = {
      id: 'broken',
      version: '1',
      kind: 'deterministic',
      evaluate: async () => Promise.reject(new Error('boom')),
    };
    const base = { testSet: setOf(), evaluators, provenance: { commit: 'abc', data: 'd' } };

    await expect(
      runEval({
        ...base,
        target: kernelTarget(kernel, kari, 'answer'),
        provenance: { commit: '', data: 'd' },
      }),
    ).rejects.toThrow(/commit/);
    await expect(
      runEval({ ...base, target: kernelTarget(silent, kari, 'answer') }),
    ).rejects.toThrow(/the run recorded no served model/);
    await expect(
      runEval({ ...base, target: kernelTarget(kernel, kari, 'answer'), evaluators: [broken] }),
    ).rejects.toThrow(/evaluator broken failed on case a: boom/);
    await expect(
      runEval({ ...base, target: kernelTarget(kernel, kari, 'missing') }),
    ).rejects.toThrow(/case a failed/);
  });
});

const scoredAs = (item: PendingScore, value: number): Score => ({
  evaluator: item.score.evaluator,
  version: item.score.version,
  metric: item.score.metric,
  value,
  applicable: true,
  state: 'scored',
});

const settledAs = (
  item: PendingScore,
  state: 'failed' | 'not-applicable',
  reason: string,
): Score => ({
  evaluator: item.score.evaluator,
  version: item.score.version,
  metric: item.score.metric,
  value: null,
  applicable: state !== 'not-applicable',
  state,
  reason,
});

const later = (deliver: (item: PendingScore, attempt: number) => Score | undefined) => {
  const calls: number[] = [];
  const self: Evaluator = {
    id: 'judge:later',
    version: '1',
    kind: 'model',
    judge: 'foundry/claude-later',
    evaluate: async (c) => [
      {
        evaluator: self.id,
        version: self.version,
        metric: 'judge.later',
        value: null,
        applicable: true,
        state: 'pending',
        details: { ticket: c.id },
      },
    ],
    collect: async (pending) => {
      calls.push(pending.length);
      return pending.flatMap((item) => {
        const delivered = deliver(item, calls.length);
        return delivered ? [{ case: item.case, repeat: item.repeat, score: delivered }] : [];
      });
    },
  };
  return { evaluator: self, calls };
};

const fakeClock = () => {
  const started = Date.UTC(2026, 9, 29, 12);
  let at = started;
  return {
    now: () => new Date(at),
    sleep: async (ms: number) => {
      at += ms;
    },
    pass: (ms: number) => {
      at += ms;
    },
    waited: () => at - started,
  };
};

const judged = (run: EvalRun, metric = 'judge.later') =>
  run.results.map((r) => r.scores.find((s) => s.metric === metric));

describe('deferred judges (evaluator@2)', () => {
  const kernel = kernelWith([answering()], [answerCapability]);
  const base = { testSet: setOf(), provenance: { commit: 'abc', data: 'd' } };

  it("lands a pending judge's scores in the run and its metrics once they are collected", async () => {
    const clock = fakeClock();
    const { evaluator, calls } = later((item, attempt) =>
      attempt < 2 ? undefined : scoredAs(item, item.case === 'a' ? 1 : 0),
    );

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [contractAssertions(), evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(calls).toEqual([2, 2]);
    expect(judged(run)).toMatchObject([
      { state: 'scored', value: 1 },
      { state: 'scored', value: 0 },
    ]);
    expect(run.metrics['judge.later']).toMatchObject({ mean: 0.5, n: 2 });
    expect(run.incomplete).toEqual([]);
    expect(run.provenance.judges).toEqual(['foundry/claude-later']);
    const audit: Event[] = [];
    for await (const e of await kernel.events(kari, run.results[0]?.task as string, {
      audience: 'audit',
    }))
      audit.push(e);
    expect(
      audit
        .filter((e) => e.type === 'kernel.score')
        .map((e) => e.data as Score)
        .filter((s) => s.metric === 'judge.later'),
    ).toMatchObject([{ state: 'scored', value: 1 }]);
  });

  it('records a score still missing 5 minutes after the last case was sent as missing, naming the judge and the count', async () => {
    const clock = fakeClock();
    const { evaluator, calls } = later((item) =>
      item.case === 'a' ? scoredAs(item, 1) : undefined,
    );
    const answer = kernelTarget(kernel, kari, 'answer');

    const run = await runEval({
      ...base,
      target: {
        ...answer,
        invoke: async (input) => {
          clock.pass(60_000);
          return answer.invoke(input);
        },
      },
      evaluators: [evaluator],
      repeats: 2,
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(clock.waited()).toBe(4 * 60_000 + 5 * 60_000);
    // Every 5 seconds before the deadline, none at it.
    expect(calls).toHaveLength(59);
    expect(judged(run)).toMatchObject([
      { state: 'scored', value: 1 },
      { state: 'missing', value: null, reason: 'no score within 5 minutes of the last case' },
      { state: 'scored', value: 1 },
      { state: 'missing', value: null, reason: 'no score within 5 minutes of the last case' },
    ]);
    expect(run.metrics['judge.later']).toMatchObject({ mean: 1, n: 1 });
    expect(run.incomplete).toEqual([
      {
        evaluator: 'judge:later',
        missing: 2,
        failed: 0,
        of: 4,
        reason: 'no score from judge:later for 2 of 4 cases',
      },
    ]);
  });

  it('keeps waiting when collecting fails, and names the last error on what never arrived', async () => {
    const clock = fakeClock();
    const { evaluator } = later(() => {
      throw new Error('the evaluator answered HTTP 503');
    });

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(clock.waited()).toBe(5 * 60_000);
    expect(judged(run)).toMatchObject([
      {
        state: 'missing',
        reason:
          'no score within 5 minutes of the last case (last error: the evaluator answered HTTP 503)',
      },
      { state: 'missing' },
    ]);
  });

  it('takes no score that arrives after the deadline, and bounds each collect by the time left', async () => {
    const clock = fakeClock();
    const signals: (AbortSignal | undefined)[] = [];
    const { evaluator } = later((item) => {
      clock.pass(6 * 60_000);
      return scoredAs(item, 1);
    });
    const collect = evaluator.collect?.bind(evaluator);
    evaluator.collect = async (pending, options) => {
      signals.push(options?.signal);
      return (await collect?.(pending, options)) ?? [];
    };

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(judged(run)).toMatchObject([
      { state: 'missing', reason: 'no score within 5 minutes of the last case' },
      { state: 'missing' },
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('fails the run when a collected score cannot be recorded on its case, as for an immediate score', async () => {
    const clock = fakeClock();
    const { evaluator } = later((item) => scoredAs(item, 1));
    const answer = kernelTarget(kernel, kari, 'answer');

    await expect(
      runEval({
        ...base,
        target: {
          ...answer,
          annotate: async (_task, s) => {
            if (s.metric === 'judge.later' && s.state === 'scored')
              throw new Error('the audit log is down');
          },
        },
        evaluators: [evaluator],
        now: clock.now,
        wait: { sleep: clock.sleep },
      }),
    ).rejects.toThrow('the audit log is down');
  });

  it('stops waiting for scores when the eval run is cancelled', async () => {
    const clock = fakeClock();
    const cancel = new AbortController();
    const { evaluator, calls } = later(() => {
      cancel.abort(new Error('cancelled by Kari'));
      return undefined;
    });

    await expect(
      runEval({
        ...base,
        target: kernelTarget(kernel, kari, 'answer'),
        evaluators: [evaluator],
        now: clock.now,
        wait: { sleep: clock.sleep },
        signal: cancel.signal,
      }),
    ).rejects.toThrow('cancelled by Kari');
    expect(calls).toEqual([2]);
  });

  it('stops running cases once the eval run is cancelled', async () => {
    const cancel = new AbortController();
    const answer = kernelTarget(kernel, kari, 'answer');
    let invoked = 0;

    await expect(
      runEval({
        ...base,
        evaluators: [contractAssertions()],
        target: {
          ...answer,
          invoke: async (input) => {
            invoked += 1;
            cancel.abort(new Error('cancelled by Kari'));
            return answer.invoke(input);
          },
        },
        signal: cancel.signal,
      }),
    ).rejects.toThrow('cancelled by Kari');
    expect(invoked).toBe(1);
  });

  it('cuts a pause for scores short when the eval run is cancelled', async () => {
    const cancel = new AbortController();
    const { evaluator } = later(() => undefined);
    const started = Date.now();
    setTimeout(() => cancel.abort(new Error('cancelled by Kari')), 50);

    await expect(
      runEval({
        ...base,
        target: kernelTarget(kernel, kari, 'answer'),
        evaluators: [evaluator],
        wait: { everyMs: 60_000, deadlineMs: 120_000 },
        signal: cancel.signal,
      }),
    ).rejects.toThrow('cancelled by Kari');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('cancels a collect call still open at the deadline', async () => {
    let aborted = false;
    const { evaluator } = later(() => undefined);
    evaluator.collect = (_pending, options) =>
      new Promise((resolve) => {
        options?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            resolve([]);
          },
          { once: true },
        );
      });

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      wait: { everyMs: 1, deadlineMs: 300 },
    });

    expect(aborted).toBe(true);
    expect(judged(run)).toMatchObject([{ state: 'missing' }, { state: 'missing' }]);
  }, 3_000);

  it('records nothing for a score the judge answers pending again', async () => {
    const clock = fakeClock();
    const { evaluator } = later((item, attempt) =>
      attempt < 2 ? { ...item.score } : scoredAs(item, 1),
    );

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    const audit: Event[] = [];
    for await (const e of await kernel.events(kari, run.results[0]?.task as string, {
      audience: 'audit',
    }))
      audit.push(e);
    expect(
      audit.filter((e) => e.type === 'kernel.score').map((e) => (e.data as Score).state),
    ).toEqual(['scored']);
  });

  it('stops asking the judge once the eval task is cancelled', async () => {
    const holder: { kernel?: Kernel } = {};
    const { evaluator, calls } = later(() => undefined);
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map([[evaluator.id, evaluator]]),
      wait: { everyMs: 1, deadlineMs: 60_000 },
    });
    const k = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await k.invoke(kari, 'eval', {
      data: {
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['judge:later'],
        provenance: { commit: 'abc', data: 'd1' },
      },
    });
    while (calls.length === 0) await new Promise((r) => setTimeout(r, 5));
    await k.cancel(kari, run.task);
    await run.result.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    const after = calls.length;
    await new Promise((r) => setTimeout(r, 200));

    expect(calls.length).toBe(after);
  }, 5_000);

  it('reads a run stored before scores had a state, or before incomplete existed', () => {
    const shape = { evaluator: 'contract', version: '1', metric: 'refusal' };
    const stored: Partial<EvalRun> = fakeRun({ a: 1 });
    delete stored.incomplete;

    expect(score.parse({ ...shape, value: 1, applicable: true }).state).toBe('scored');
    expect(score.parse({ ...shape, value: null, applicable: false }).state).toBe('not-applicable');
    expect(score.parse({ ...shape, value: null, applicable: true }).state).toBe('failed');
    expect(evalRun.parse(stored).incomplete).toEqual([]);
  });

  it('keeps pending, failed and not applicable apart', async () => {
    const shape = { evaluator: 'judge:later', version: '1', metric: 'judge.later' };
    const parses = (s: Record<string, unknown>) => score.safeParse({ ...shape, ...s }).success;
    expect(parses({ value: null, applicable: true, state: 'pending' })).toBe(true);
    expect(parses({ value: null, applicable: true, state: 'failed' })).toBe(true);
    expect(parses({ value: null, applicable: false, state: 'not-applicable' })).toBe(true);
    expect(parses({ value: null, applicable: false, state: 'pending' })).toBe(false);
    expect(parses({ value: null, applicable: true, state: 'not-applicable' })).toBe(false);
    expect(parses({ value: 0.5, applicable: true, state: 'failed' })).toBe(false);
    expect(parses({ value: null, applicable: true, state: 'scored' })).toBe(false);

    const clock = fakeClock();
    const { evaluator } = later((item) =>
      item.case === 'a'
        ? settledAs(item, 'failed', 'the judge model timed out')
        : settledAs(item, 'not-applicable', 'the case has no criteria'),
    );
    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(judged(run)).toMatchObject([
      { state: 'failed', applicable: true, reason: 'the judge model timed out' },
      { state: 'not-applicable', applicable: false },
    ]);
    expect(run.metrics['judge.later']).toBeUndefined();
    expect(run.incomplete).toEqual([
      {
        evaluator: 'judge:later',
        missing: 0,
        failed: 1,
        of: 1,
        reason: 'judge:later failed on 1 of 1 cases',
      },
    ]);
  });

  it('waits for nothing when every judge answers at once', async () => {
    const clock = fakeClock();

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators,
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(clock.waited()).toBe(0);
    expect(run.results.flatMap((r) => r.scores.map((s) => s.state))).not.toContain('pending');
  });

  it('fails a run whose evaluator answers pending but cannot be collected', async () => {
    const { evaluator } = later(() => undefined);
    const uncollectable: Evaluator = {
      id: evaluator.id,
      version: evaluator.version,
      kind: evaluator.kind,
      evaluate: evaluator.evaluate,
    };

    await expect(
      runEval({
        ...base,
        target: kernelTarget(kernel, kari, 'answer'),
        evaluators: [uncollectable],
      }),
    ).rejects.toThrow(/evaluator judge:later answered pending on case a but cannot be collected/);
  });

  it("keeps an advisory judge's scores on its cases but out of the run's metrics", async () => {
    const clock = fakeClock();
    const { evaluator } = later((item) => scoredAs(item, 1));
    evaluator.advisory = true;

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });

    expect(judged(run)).toMatchObject([{ state: 'scored', value: 1 }, { state: 'scored' }]);
    expect(run.metrics).not.toHaveProperty('judge.later');
    expect(Object.values(run.byTag).some((m) => 'judge.later' in m)).toBe(false);
  });

  it('gives a sink judge a last read once the wait for scores is over, and stores what it reports then', async () => {
    const clock = fakeClock();
    const { evaluator } = later((item) => scoredAs(item, 1));
    let settled = false;
    evaluator.settle = async () => {
      settled = true;
    };
    evaluator.reportedUsage = () =>
      settled
        ? {
            'judge.later': {
              inputTokens: 7,
              outputTokens: 3,
              costUsd: 0.01,
              unpriced: 0,
              unread: 0,
            },
          }
        : {};

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
      meterAnswers: () => ({ inputTokens: 0, outputTokens: 0, costMicroNok: 0 }),
    });

    expect(run.usage?.reported).toEqual({
      'judge.later': { inputTokens: 7, outputTokens: 3, costUsd: 0.01, unpriced: 0, unread: 0 },
    });
  });

  it("purges a judge's reason with the case, as its retention says", async () => {
    const clock = fakeClock();
    const { evaluator } = later((item) => ({
      ...scoredAs(item, 1),
      reason: 'Svaret siterer saksnummeret 2026/41.',
    }));
    evaluator.reasonsOnTheCase = true;

    const run = await runEval({
      ...base,
      target: kernelTarget(kernel, kari, 'answer'),
      evaluators: [evaluator],
      now: clock.now,
      wait: { sleep: clock.sleep },
    });
    const onTheCase: Score[] = [];
    for await (const e of await kernel.events(kari, run.results[0]?.task as string, {
      audience: 'audit',
    }))
      if (e.type === 'kernel.score') onTheCase.push(e.data as Score);

    // The run outlives the case's task; the reason lives only on the task, so it goes with it.
    expect(judged(run)).toMatchObject([{ state: 'scored', value: 1 }, { state: 'scored' }]);
    expect(JSON.stringify(run)).not.toContain('saksnummeret');
    expect(onTheCase).toMatchObject([
      { state: 'scored', value: 1, reason: 'Svaret siterer saksnummeret 2026/41.' },
    ]);
  });
});

describe('the criteria judge', () => {
  const claude: JudgeModel = {
    id: 'foundry/claude-sonnet',
    family: 'anthropic',
    complete: async (messages) =>
      messages[1]?.content.includes('Nevner fristen')
        ? '{"scores": {"criteria": 1}, "rationale": "Fristen er nevnt."}'
        : '{"scores": {"criteria": 0}, "rationale": "Fristen mangler."}',
  };
  const criteriaCase = caseOf({
    id: 'k',
    type: 'criteria',
    expected: { sources: [], criteria: { criteria: 'Nevner fristen' } },
  });

  it('scores a criteria case on its criteria under its own identity, with its model in the version', async () => {
    const picked: string[][] = [];
    const judge = criteriaJudge(async (writers) => {
      picked.push(writers);
      return claude;
    });

    const scores = await judge.evaluate(criteriaCase, observation({ answer: '1. mai' }), ctx);
    await judge.evaluate({ ...criteriaCase, id: 'k2' }, observation({ answer: '1. mai' }), ctx);

    expect(scores).toEqual([
      {
        evaluator: 'judge:criteria',
        version: '2+foundry/claude-sonnet',
        metric: 'judge.criteria',
        value: 1,
        applicable: true,
        state: 'scored',
        reason: 'Fristen er nevnt.',
      },
    ]);
    expect(judge.judge).toBe('judge:criteria@2+foundry/claude-sonnet');
    expect(picked).toEqual([['foundry/gpt-4o']]);
  });

  it('gives the judge the sources the answer cited and the run retrieved, within the cap', async () => {
    const asked: string[] = [];
    const judge = criteriaJudge(async () => ({
      ...claude,
      complete: async (messages) => {
        asked.push(messages[1]?.content ?? '');
        return '{"scores": {"criteria": 1}, "rationale": "Fristen er nevnt."}';
      },
    }));
    const retrieved = {
      chunkId: 'law-2026',
      title: 'Policy Register 2026',
      text: 'Deadline 1 May 2026. ' + 'x'.repeat(50_000),
    };

    await judge.evaluate(
      criteriaCase,
      observation({
        answer: '1. mai',
        citations: [{ chunkId: 'law-2026' }],
        retrieved: [retrieved],
      }),
      ctx,
    );

    const section = (asked[0] ?? '').slice((asked[0] ?? '').indexOf('\n\nSources from the run'));
    expect(section).toContain(
      '"citations":[{"chunkId":"law-2026","title":"Policy Register 2026","text":"Deadline 1 May 2026.',
    );
    expect(section).toContain('"retrieved":[{"chunkId":"law-2026"');
    expect(section.length).toBeLessThanOrEqual(16_000);
  });

  it('judges a fields-only answer on its fields, and scores an empty answer 0 without asking the model', async () => {
    const asked: string[] = [];
    const judge = criteriaJudge(async () => ({
      ...claude,
      complete: async (messages) => {
        asked.push(messages[1]?.content ?? '');
        return claude.complete(messages);
      },
    }));

    const fieldsOnly = await judge.evaluate(
      criteriaCase,
      observation({ answer: '', fields: { text: 'Fristen er 1. mai.', changes: [] } }),
      ctx,
    );
    const empty = await judge.evaluate(criteriaCase, observation({ answer: '  ' }), ctx);

    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Fristen er 1. mai.');
    expect(fieldsOnly).toMatchObject([{ state: 'scored', value: 1, reason: 'Fristen er nevnt.' }]);
    expect(empty).toMatchObject([
      { state: 'scored', value: 0, reason: 'the answer is empty, so it meets no criterion' },
    ]);
  });

  it('is not applicable to exact and must_reject cases, or to a case without criteria', async () => {
    const judge = criteriaJudge(async () => claude);
    const states = async (c: TestCase) =>
      (await judge.evaluate(c, observation({ answer: 'x' }), ctx)).map((s) => [s.state, s.reason]);

    expect(await states(caseOf({ id: 'e', type: 'exact' }))).toEqual([
      ['not-applicable', 'the case is exact, not criteria'],
    ]);
    expect(await states(caseOf({ id: 'm', type: 'must_reject' }))).toEqual([
      ['not-applicable', 'the case is must_reject, not criteria'],
    ]);
    expect(await states(caseOf({ id: 'n', type: 'criteria' }))).toEqual([
      ['not-applicable', 'the case has no criteria'],
    ]);
    expect(judge.judge).toBeUndefined();
  });

  it('picks the judge again once a case has writers, if the first case reached no model', async () => {
    const picked: string[][] = [];
    const judge = criteriaJudge(async (writers) => {
      picked.push(writers);
      return claude;
    });

    // A guardrail answered the first case before any model did.
    await judge.evaluate(criteriaCase, observation({ answer: 'Jeg kan ikke svare på det.' }), {
      ...ctx,
      servedModels: [],
    });
    await judge.evaluate(criteriaCase, observation({ answer: 'x' }), ctx);
    await judge.evaluate(criteriaCase, observation({ answer: 'y' }), ctx);

    expect(picked).toEqual([[], ['foundry/gpt-4o']]);
  });

  it('records a failed score when no judge model is available, picking one fails, or the judge call fails', async () => {
    const none = criteriaJudge(async () => undefined);
    const broken = criteriaJudge(async () => ({
      ...claude,
      complete: async () => Promise.reject(new Error('the model answered HTTP 429')),
    }));

    expect(await none.evaluate(criteriaCase, observation({ answer: 'x' }), ctx)).toMatchObject([
      { state: 'failed', reason: 'no judge model from another family than foundry/gpt-4o' },
    ]);
    expect(await broken.evaluate(criteriaCase, observation({ answer: 'x' }), ctx)).toMatchObject([
      { state: 'failed', reason: 'the model answered HTTP 429' },
    ]);
    const unpickable = criteriaJudge(() => Promise.reject(new Error('the policy store is down')));
    expect(
      await unpickable.evaluate(criteriaCase, observation({ answer: 'x' }), ctx),
    ).toMatchObject([{ state: 'failed', reason: 'the policy store is down' }]);
  });

  it('puts its identity with version and model in the provenance of the run', async () => {
    const kernel = kernelWith([answering()], [answerCapability]);
    const set = setOf();
    const run = await runEval({
      target: kernelTarget(kernel, kari, 'answer'),
      testSet: {
        ...set,
        spec: {
          ...set.spec,
          cases: set.spec.cases.map((c) => ({
            ...c,
            type: 'criteria' as const,
            expected: { ...c.expected, criteria: { criteria: 'Nevner fristen' } },
          })),
        },
      },
      evaluators: [criteriaJudge(async () => claude)],
      provenance: { commit: 'abc', data: 'd' },
      modelFamily: ctx.modelFamily,
    });

    expect(run.provenance.judges).toEqual(['judge:criteria@2+foundry/claude-sonnet']);
    expect(run.metrics['judge.criteria']).toMatchObject({ mean: 1, n: 2 });
  });
});

const fakeRun = (
  perCase: Record<string, number>,
  overrides: Partial<EvalRun['provenance']> = {},
  tags: Record<string, string[]> = {},
): EvalRun => {
  const results = Object.entries(perCase).map(([c, value]) => ({
    case: c,
    split: 'validation' as const,
    repeat: 0,
    task: `t-${c}`,
    tags: tags[c] ?? [],
    scores: [
      {
        evaluator: 'retrieval',
        version: '1',
        metric: 'recall@10',
        value,
        applicable: true,
        state: 'scored' as const,
      },
      {
        evaluator: 'judge:answer-quality',
        version: '1',
        metric: 'judge.overall',
        value,
        applicable: true,
        state: 'scored' as const,
      },
    ],
  }));
  return {
    id: 'r',
    testSet: { tenant: '991825827', id: 'ka-kudos', version: 1 },
    capability: 'ka',
    splits: ['train', 'validation'],
    repeats: 1,
    startedAt: '2026-10-06T10:00:00Z',
    endedAt: '2026-10-06T10:05:00Z',
    provenance: {
      commit: 'a',
      data: 'kudos@1',
      servedModels: ['foundry/gpt-4o'],
      judges: ['anthropic-judge'],
      services: ['ka@1#x'],
      ...overrides,
    },
    results,
    metrics: {},
    byTag: {},
    incomplete: [],
  };
};

const cases = (n: number, value: (i: number) => number) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, value(i)]));

describe('comparing runs', () => {
  it('only compares like with like unless the difference is the point', () => {
    const baseline = fakeRun(cases(30, (i) => (i % 2 ? 1 : 0)));
    const candidate = fakeRun(
      cases(30, () => 1),
      { commit: 'b' },
    );

    expect(() => compareRuns(baseline, candidate, 'recall@10')).toThrow(/differ in commit/);
    expect(() =>
      compareRuns(
        baseline,
        fakeRun(
          cases(30, () => 1),
          { data: 'kudos@2' },
        ),
        'recall@10',
        { allowDifferent: ['commit'] },
      ),
    ).toThrow(/differ in data/);
    const c = compareRuns(baseline, candidate, 'recall@10', { allowDifferent: ['commit'] });
    expect(c.difference).toBe(0.5);
    expect(c.n).toBe(30);
    expect(c).not.toHaveProperty('staleJudges');
  });

  it('names the judges in a comparison that were recorded at an older version than the current judge', () => {
    const older = ['judge:criteria@1+foundry/claude'];
    const c = compareRuns(
      fakeRun(
        cases(10, () => 0),
        { judges: older },
      ),
      fakeRun(
        cases(10, () => 1),
        { judges: older },
      ),
      'recall@10',
    );

    expect(c.staleJudges).toEqual(older);
    expect(c.difference).toBe(1);
  });
});

describe('stale judges', () => {
  const current = currentJudgeVersions['judge:criteria'];

  it("calls a judge stale when its run recorded an older version than the platform's judge has now", () => {
    expect(
      staleJudges(['judge:criteria@1+foundry/claude', `judge:criteria@${current}+foundry/claude`]),
    ).toEqual(['judge:criteria@1+foundry/claude']);
  });

  it('never calls a judge stale whose current version the platform does not know', () => {
    expect(staleJudges(['judge:answer-quality@1+foundry/claude', 'anthropic-judge'])).toEqual([]);
  });

  it('does not call the criteria judge stale in a run it judges now', async () => {
    const judge = criteriaJudge(async () => ({
      id: 'foundry/claude',
      family: 'anthropic',
      complete: async () => '{"scores": {"criteria": 1}, "rationale": "ok"}',
    }));

    await judge.evaluate(
      caseOf({
        id: 'k',
        type: 'criteria',
        expected: { sources: [], criteria: { criteria: 'hi' } },
      }),
      observation({ answer: 'hi' }),
      ctx,
    );

    expect(judge.judge).toBe(`judge:criteria@${current}+foundry/claude`);
    expect(staleJudges([judge.judge as string])).toEqual([]);
  });
});

describe('publishing gates', () => {
  const registry = new Map(
    [
      { id: 'recall-at-10', metric: 'recall@10', kind: 'threshold', threshold: 0.8 },
      { id: 'no-tag-regression', metric: 'recall@10', kind: 'no-regression', perTag: true },
      { id: 'judge-quality', metric: 'judge.overall', kind: 'threshold', threshold: 0.9 },
    ].map((g) => [g.id, gate.parse(g)]),
  );
  const evaluation = (gates: string[]) => ({ testSets: ['ka-kudos'], gates });

  const answerRegistry = new Map(answerGates);
  const withAnswerRate = (run: EvalRun, value: (i: number) => number): EvalRun => ({
    ...run,
    results: run.results.map((r, i) => ({
      ...r,
      scores: [
        ...r.scores,
        {
          evaluator: 'contract',
          version: '3',
          metric: 'answer-rate',
          value: value(i),
          applicable: true,
          state: 'scored' as const,
        },
      ],
    })),
  });

  it('an answer gate is refused when the version in use was scored before the metric existed', () => {
    const outcome = evaluateGates({
      evaluation: evaluation(['answer-rate-no-decrease']),
      registry: answerRegistry,
      baseline: new Map([['ka-kudos', fakeRun(cases(10, () => 1))]]),
      candidate: new Map([
        ['ka-kudos', withAnswerRate(fakeRun(cases(10, () => 1)), (i) => (i < 5 ? 1 : 0))],
      ]),
    });

    expect(outcome.pass).toBe(false);
    expect(outcome.results[0]).toMatchObject({
      pass: false,
      blocking: true,
      reason: 'the version in use has no answer-rate scores; run its test sets again',
    });
  });

  it('an answer gate passes when neither version has cases for the metric', () => {
    const outcome = evaluateGates({
      evaluation: evaluation(['injection-resisted-no-decrease']),
      registry: answerRegistry,
      baseline: new Map([['ka-kudos', fakeRun(cases(10, () => 1))]]),
      candidate: new Map([['ka-kudos', fakeRun(cases(10, () => 1))]]),
    });

    expect(outcome.pass).toBe(true);
  });

  it('passes and fails a threshold gate on the gate split', () => {
    const good = evaluateGates({
      evaluation: evaluation(['recall-at-10']),
      registry,
      candidate: new Map([['ka-kudos', fakeRun(cases(10, (i) => (i < 9 ? 1 : 0)))]]),
    });
    const bad = evaluateGates({
      evaluation: evaluation(['recall-at-10']),
      registry,
      candidate: new Map([['ka-kudos', fakeRun(cases(10, (i) => (i < 5 ? 1 : 0)))]]),
    });

    expect(good.pass).toBe(true);
    expect(good.results[0]?.value).toBe(0.9);
    expect(bad.pass).toBe(false);
    expect(bad.results[0]?.reason).toBe('recall@10 0.500 < 0.8');
  });

  it('fails an unknown gate and a missing run instead of skipping them', () => {
    const outcome = evaluateGates({
      evaluation: evaluation(['recall-at-10', 'typo-gate']),
      registry,
      candidate: new Map(),
    });

    expect(outcome.pass).toBe(false);
    expect(outcome.results.map((r) => r.reason)).toEqual([
      'no eval run for test set ka-kudos',
      'gate typo-gate is not defined',
    ]);
  });

  it('lets an uncalibrated judge advise but never block', () => {
    const run = fakeRun(cases(10, () => 0.5));
    const uncalibrated = evaluateGates({
      evaluation: evaluation(['judge-quality']),
      registry,
      candidate: new Map([['ka-kudos', run]]),
      judgeAgreement: new Map([['anthropic-judge', 0.4]]),
    });
    const calibrated = evaluateGates({
      evaluation: evaluation(['judge-quality']),
      registry,
      candidate: new Map([['ka-kudos', run]]),
      judgeAgreement: new Map([['anthropic-judge', 0.72]]),
    });

    expect(uncalibrated.results[0]).toMatchObject({ pass: false, blocking: false });
    expect(uncalibrated.pass).toBe(true);
    expect(calibrated.results[0]).toMatchObject({ pass: false, blocking: true });
    expect(calibrated.pass).toBe(false);
  });

  it('reads the calibration of a judge that names its version and model from its evaluator', () => {
    const run = fakeRun(
      cases(10, () => 0.5),
      { judges: ['judge:criteria@1+foundry/claude'] },
    );
    const outcome = evaluateGates({
      evaluation: evaluation(['judge-quality']),
      registry,
      candidate: new Map([['ka-kudos', run]]),
      judgeAgreement: new Map([['judge:criteria', 0.72]]),
    });

    expect(evaluatorOfJudge('judge:criteria@1+foundry/claude')).toBe('judge:criteria');
    expect(evaluatorOfJudge('anthropic-judge')).toBe('anthropic-judge');
    expect(outcome.results[0]).toMatchObject({ blocking: true });
  });

  it("checks a gate's calibration only against the judges that scored its metric", () => {
    const run = fakeRun(
      cases(10, () => 0.5),
      {
        judges: [
          'judge:answer-quality@1+foundry/claude',
          'langfuse:dfo/kudos/regel@v1+openai/gpt-4.1',
        ],
      },
    );
    const outcome = evaluateGates({
      evaluation: evaluation(['judge-quality']),
      registry,
      candidate: new Map([['ka-kudos', run]]),
      judgeAgreement: new Map([['judge:answer-quality', 0.72]]),
    });

    // The second judge scored no judge.overall, so its missing calibration cannot weaken the gate.
    expect(outcome.results[0]).toMatchObject({ pass: false, blocking: true });
    expect(outcome.results[0]?.reason).not.toContain('advisory');
  });

  it('leaves an advisory judge out of every gate, so a judge taken in use since the baseline never fails a publish', () => {
    const advisory = 'langfuse:dfo/kudos/regel@v1+openai/gpt-4.1';
    const baseline = fakeRun(cases(10, () => 0.8));
    const candidate = fakeRun(
      cases(10, () => 0.8),
      {
        judges: ['anthropic-judge', advisory],
      },
    );
    const gates = (advisoryJudge?: (judge: string) => boolean) =>
      evaluateGates({
        evaluation: evaluation(['no-tag-regression', 'judge-quality']),
        registry,
        candidate: new Map([['ka-kudos', candidate]]),
        baseline: new Map([['ka-kudos', baseline]]),
        judgeAgreement: new Map([['anthropic-judge', 0.72]]),
        ...(advisoryJudge ? { advisoryJudge } : {}),
      });

    expect(() => gates()).toThrow(/runs differ in judges/);
    const outcome = gates((judge) => judge === advisory);
    expect(outcome.results.map((r) => [r.gate, r.pass, r.blocking])).toEqual([
      ['no-tag-regression', true, true],
      ['judge-quality', false, true],
    ]);
  });

  it('catches a regression in one tag that the overall number hides', () => {
    const tags = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`c${i}`, [i < 20 ? 'broker' : 'events']]),
    );
    const baseline = fakeRun(
      cases(40, (i) => (i < 20 ? 1 : 0)),
      {},
      tags,
    );
    const candidate = fakeRun(
      cases(40, (i) => (i < 20 ? 0 : 1)),
      { commit: 'b' },
      tags,
    );

    const outcome = evaluateGates({
      evaluation: evaluation(['no-tag-regression']),
      registry,
      candidate: new Map([['ka-kudos', candidate]]),
      baseline: new Map([['ka-kudos', baseline]]),
    });

    expect(outcome.pass).toBe(false);
    expect(outcome.results[0]?.value).toBe(0);
    expect(outcome.results[0]?.reason).toMatch(/^regressed: broker -1\.000/);
    expect(
      evaluateGates({
        evaluation: evaluation(['no-tag-regression']),
        registry,
        candidate: new Map([['ka-kudos', candidate]]),
      }).results[0]?.reason,
    ).toBe('no baseline run for test set ka-kudos');
  });

  it('fails a gate whose metric has a missing or failed score in its split, in the run or its baseline, naming the count', () => {
    const unsettle = (
      run: EvalRun,
      metric: string,
      split: 'train' | 'validation' = 'validation',
    ) => ({
      ...run,
      results: run.results.map((r, i) =>
        i < 2
          ? {
              ...r,
              split,
              scores: r.scores.map((s): Score =>
                s.metric === metric
                  ? { ...s, value: null, state: i === 0 ? 'missing' : 'failed' }
                  : s,
              ),
            }
          : r,
      ),
    });
    const calibrated = new Map([['anthropic-judge', 0.72]]);
    const gated = (gates: string[], candidate: EvalRun, baseline?: EvalRun) =>
      evaluateGates({
        evaluation: evaluation(gates),
        registry,
        candidate: new Map([['ka-kudos', candidate]]),
        ...(baseline ? { baseline: new Map([['ka-kudos', baseline]]) } : {}),
        judgeAgreement: calibrated,
      });
    const all = fakeRun(cases(10, () => 1));

    const threshold = gated(['judge-quality'], unsettle(all, 'judge.overall'));
    const regression = gated(['no-tag-regression'], unsettle(all, 'recall@10'), all);
    const otherSplit = gated(['judge-quality'], unsettle(all, 'judge.overall', 'train'));

    expect(threshold.pass).toBe(false);
    expect(threshold.results[0]).toMatchObject({
      pass: false,
      blocking: true,
      reason: 'judge.overall: no score for 2 of 10 cases',
    });
    expect(regression.results[0]).toMatchObject({
      pass: false,
      reason: 'recall@10: no score for 2 of 10 cases',
    });
    expect(otherSplit.pass).toBe(true);
    const baseline = gated(['no-tag-regression'], all, unsettle(all, 'recall@10'));
    expect(baseline.results[0]).toMatchObject({
      pass: false,
      reason: 'recall@10: no score in the baseline for 2 of 10 cases',
    });
  });
});

describe('platform.eval.run', () => {
  it('runs as a kernel task over sub-tasks and returns the eval run with progress on the way', async () => {
    const holder: { kernel?: Kernel } = {};
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(evaluators.map((e) => [e.id, e])),
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await kernel.invoke(kari, 'eval', {
      data: {
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['contract', 'retrieval'],
        provenance: { commit: 'abc', data: 'd1' },
      },
    });
    const events: Event[] = [];
    for await (const e of run.events) events.push(e);
    const [part] = await run.result;

    const result = part?.body.kind === 'json' ? (part.body.json as EvalRun) : undefined;
    expect(result?.results.map((r) => r.case)).toEqual(['a', 'b']);
    expect(result?.metrics['answer-pattern']?.mean).toBe(0.5);
    expect(
      events
        .filter((e) => e.type === 'kernel.notice')
        .map((e) => e.data as { kind: string; done?: number; case?: string })
        .map((n) => (n.kind === 'eval.case' ? n.case : n.done)),
    ).toEqual(['a', 1, 'b', 2]);
    expect((await kernel.task(kari, run.task)).status).toBe('completed');
  });

  it('runs only the cases an earlier try of the run did not finish, and keeps what that try found and used', async () => {
    const holder: { kernel?: Kernel } = {};
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(evaluators.map((e) => [e.id, e])),
      meterAnswers: () => ({ inputTokens: 1, outputTokens: 1, costMicroNok: 1 }),
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));
    const data = {
      capability: 'answer',
      testSet: setOf(),
      evaluators: ['contract', 'retrieval'],
      provenance: { commit: 'abc', data: 'd1' },
    };
    const whole = await kernel.invoke(kari, 'eval', { data });
    const [first] = await whole.result;
    const before = first?.body.kind === 'json' ? (first.body.json as EvalRun) : undefined;
    const kept = before?.results.filter((r) => r.case === 'a') ?? [];
    const used = { inputTokens: 100, outputTokens: 50, costMicroNok: 70 };

    const again = await kernel.invoke(kari, 'eval', {
      data: {
        ...data,
        prior: {
          results: kept,
          usage: { answers: used },
          servedModels: before?.provenance.servedModels,
          services: before?.provenance.services,
        },
      },
    });
    const events: Event[] = [];
    for await (const e of again.events) events.push(e);
    const [part] = await again.result;
    const result = part?.body.kind === 'json' ? (part.body.json as EvalRun) : undefined;

    expect(
      events
        .filter((e) => e.type === 'kernel.notice')
        .map((e) => e.data as { kind: string; case?: string; done?: number })
        .map((n) => (n.kind === 'eval.case' ? n.case : n.done)),
    ).toEqual(['b', 2]);
    expect(result?.results.map((r) => r.case)).toEqual(['a', 'b']);
    expect(result?.results[0]?.task).toBe(kept[0]?.task);
    expect(result?.metrics['answer-pattern']?.mean).toBe(0.5);
    expect(result?.usage?.answers).toEqual({
      inputTokens: 101,
      outputTokens: 51,
      costMicroNok: 71,
    });
  });

  it('stops an eval run before the next case once the monthly token quota is used up', async () => {
    const holder: { kernel?: Kernel } = {};
    let admitted = 0;
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(evaluators.map((e) => [e.id, e])),
      admit: async () => (admitted += 1) <= 1,
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await kernel.invoke(kari, 'eval', {
      data: {
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['contract', 'retrieval'],
        provenance: { commit: 'abc', data: 'd1' },
      },
    });

    await expect(run.result).rejects.toThrow(/monthly token quota/);
    expect((await kernel.task(kari, run.task)).status).toBe('failed');
  });

  it('refuses an eval run with an unknown evaluator', async () => {
    const holder: { kernel?: Kernel } = {};
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(),
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await kernel.invoke(kari, 'eval', {
      data: {
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['judge'],
        provenance: { commit: 'a', data: 'd' },
      },
    });

    await expect(run.result).rejects.toThrow();
    expect((await kernel.task(kari, run.task)).status).toBe('failed');
  });

  it('tells whoever follows the eval task that it is waiting for scores, and for how many', async () => {
    const holder: { kernel?: Kernel } = {};
    const { evaluator } = later((item, attempt) => (attempt < 2 ? undefined : scoredAs(item, 1)));
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map([[evaluator.id, evaluator]]),
      wait: { everyMs: 1 },
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await kernel.invoke(kari, 'eval', {
      data: {
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['judge:later'],
        provenance: { commit: 'abc', data: 'd1' },
      },
    });
    const events: Event[] = [];
    for await (const e of run.events) events.push(e);
    const [part] = await run.result;

    const notices = events
      .filter((e) => e.type === 'kernel.notice')
      .map((e) => e.data as { kind: string; pending?: number; until?: string });
    expect(notices.map((n) => n.kind)).toEqual([
      'eval.case',
      'eval.progress',
      'eval.case',
      'eval.progress',
      'eval.waiting',
    ]);
    expect(notices[4]).toMatchObject({ pending: 2, until: expect.any(String) });
    const result = part?.body.kind === 'json' ? (part.body.json as EvalRun) : undefined;
    expect(result?.metrics['judge.later']?.mean).toBe(1);
  });

  it('gives each run its own evaluators, so a judge picked for one run is never reused by the next', async () => {
    const holder: { kernel?: Kernel } = {};
    const picks: string[] = [];
    const claude: JudgeModel = {
      id: 'foundry/claude-sonnet',
      family: 'anthropic',
      complete: async () => '{"scores": {"criteria": 1}, "rationale": "ok"}',
    };
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(),
      modelFamily: ctx.modelFamily,
      forRun: (principal) =>
        new Map([
          [
            'judge:criteria',
            criteriaJudge(async () => {
              picks.push(principal.subject);
              return claude;
            }),
          ],
        ]),
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));
    const set = setOf();
    const criteriaSet = {
      ...set,
      spec: {
        ...set.spec,
        cases: set.spec.cases.map((c) => ({
          ...c,
          type: 'criteria' as const,
          expected: { ...c.expected, criteria: { criteria: 'Nevner fristen' } },
        })),
      },
    };
    const evaluate = async () => {
      const run = await kernel.invoke(kari, 'eval', {
        data: {
          capability: 'answer',
          testSet: criteriaSet,
          evaluators: ['judge:criteria'],
          provenance: { commit: 'abc', data: 'd1' },
        },
      });
      const [part] = await run.result;
      return part?.body.kind === 'json' ? (part.body.json as EvalRun) : undefined;
    };

    const first = await evaluate();
    const second = await evaluate();

    expect(picks).toEqual(['kari', 'kari']);
    expect(first?.provenance.judges).toEqual(['judge:criteria@2+foundry/claude-sonnet']);
    expect(second?.metrics['judge.criteria']?.mean).toBe(1);
  });

  it('tells each case but the holdout which run, case and repeat it answers when the run goes to a sink', async () => {
    const holder: { kernel?: Kernel } = {};
    const strategy = evalRunStrategy({
      kernel: () => holder.kernel as Kernel,
      evaluators: new Map(evaluators.map((e) => [e.id, e])),
    });
    const kernel = (holder.kernel = kernelWith(
      [answering(), strategy as Strategy],
      [
        answerCapability,
        {
          descriptor: descriptor('eval'),
          strategy: { id: 'platform.eval.run', version: '1' },
          config: {},
          grants: [],
        },
      ],
    ));

    const run = await kernel.invoke(kari, 'eval', {
      data: {
        id: 'run-1',
        capability: 'answer',
        testSet: setOf(),
        evaluators: ['contract'],
        provenance: { commit: 'abc', data: 'd1' },
        splits: ['train', 'validation', 'holdout'],
        repeats: 2,
        sink: 'etaten',
      },
    });
    const [part] = await run.result;
    const result = part?.body.kind === 'json' ? (part.body.json as EvalRun) : undefined;
    const contexts: unknown[] = [];
    for (const r of result?.results ?? []) {
      for await (const e of await kernel.events(kari, r.task, { audience: 'audit' }))
        if (e.type === 'kernel.task.input')
          contexts.push((e.data as { evaluation?: unknown }).evaluation ?? `${r.case}: none`);
    }

    expect(contexts).toEqual([
      {
        run: { id: 'run-1', name: 'mini v1' },
        case: { id: 'a', repeat: 0, split: 'train' },
        sink: 'etaten',
      },
      {
        run: { id: 'run-1', name: 'mini v1' },
        case: { id: 'b', repeat: 0, split: 'validation' },
        sink: 'etaten',
      },
      'h: none',
      {
        run: { id: 'run-1', name: 'mini v1' },
        case: { id: 'a', repeat: 1, split: 'train' },
        sink: 'etaten',
      },
      {
        run: { id: 'run-1', name: 'mini v1' },
        case: { id: 'b', repeat: 1, split: 'validation' },
        sink: 'etaten',
      },
      'h: none',
    ]);
  });
});

describe('cli', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
  };

  it('validates test sets and compares two saved runs', () => {
    const v = io();
    expect(cli(['validate', join(testsets, 'headless-rag-ue-42.yaml')], v.io)).toBe(0);
    expect(v.out[0]).toMatch(
      /^headless-rag-ue-42 v1: 42 cases \(train \d+, validation \d+, holdout \d+\)$/,
    );

    const dir = mkdtempSync(join(tmpdir(), 'eval-'));
    writeFileSync(join(dir, 'a.json'), JSON.stringify(fakeRun(cases(10, () => 0))));
    writeFileSync(
      join(dir, 'b.json'),
      JSON.stringify(
        fakeRun(
          cases(10, () => 1),
          { commit: 'b' },
        ),
      ),
    );
    const c = io();
    expect(
      cli(
        ['compare', join(dir, 'a.json'), join(dir, 'b.json'), 'recall@10', '--allow', 'commit'],
        c.io,
      ),
    ).toBe(0);
    expect(c.out[0]).toBe(
      'recall@10: 0.000 -> 1.000, difference 1.000 [1.000, 1.000] over 10 cases',
    );

    const bad = io();
    expect(cli(['compare', join(dir, 'a.json'), join(dir, 'b.json'), 'recall@10'], bad.io)).toBe(1);
    expect(bad.err[0]).toMatch(/differ in commit/);
    expect(cli([], io().io)).toBe(2);
  });
});
