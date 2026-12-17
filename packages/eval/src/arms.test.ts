import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answerCounts,
  armsReportLines,
  armsPreamble,
  chatObservation,
  compareArms,
  estimateArmsCost,
  judgeApiKey,
  pairwiseSummary,
  parseArmsArgs,
  planArms,
  readChatStream,
  runArmsCli,
  signTest,
  unresolvedMarkers,
  type Arm,
  type ArmAnswer,
  type ArmsDeps,
} from './arms.js';
import type { JudgeModel } from './evaluators.js';
import { researchChecks, researchMetrics } from './research.js';
import { parseTestSetYaml, testCase, type TestSet } from './schema.js';

const testsets = join(import.meta.dirname, '..', 'testsets');
const load = (file: string) =>
  parseTestSetYaml(readFileSync(join(testsets, file.split('/').at(-1) as string), 'utf8'));
const comparison = load('ka-research-comparison.yaml');
const research = load('ka-research.yaml');
const today = '2026-12-10';
const ctx = { servedModels: ['foundry-claude/claude-opus-5-5'], modelFamily: () => 'anthropic' };
const baseline: Arm = { id: 'baseline', model: 'ka-agent-test__ka-today' };
const candidate: Arm = { id: 'candidate', model: 'ka-agent-test__default', mode: 'research' };

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
};

const answering =
  (texts: Record<string, string>): ArmsDeps['ask'] =>
  async (arm) => ({
    observation: { answer: texts[arm.id] ?? '', retrieved: [], citations: [] },
    seconds: 10,
  });

const sykefravaer = (set: TestSet) => {
  const found = set.spec.cases.find((c) => c.id === 'cmp-sykefravaer-2024-sju-virksomheter');
  if (!found) throw new Error('the sykefravaer case is missing');
  return { set, testCase: found };
};

describe('planning a two-arm comparison', () => {
  it('runs eight comparison cases once in smoke mode', () => {
    const plan = planArms([comparison, research], { smoke: true, pairwise: true });

    expect(plan.cases).toHaveLength(8);
    expect(plan.repeats).toBe(1);
    expect(plan.cases.every((c) => c.testCase.tags.includes('comparison'))).toBe(true);
    expect(plan.cases[0]?.testCase.id).toBe('cmp-sykefravaer-2024-sju-virksomheter');
  });

  it('runs the smoke cases as many times as --repeats asks', () => {
    const options = parseArmsArgs(['--smoke', '--repeats', '3', '--no-pairwise'], today);
    const plan = planArms([comparison], {
      smoke: options.smoke,
      ...(options.repeats === undefined ? {} : { repeats: options.repeats }),
      pairwise: false,
    });

    expect(plan).toMatchObject({ repeats: 3 });
    expect(plan.cases).toHaveLength(8);
    expect(estimateArmsCost(plan).expected).toBe(3 * 36);
  });

  it('estimates a thread case as one answer per turn for each arm and one judged pair', () => {
    const set = parseTestSetYaml(readFileSync(join(testsets, 'ka-followups.yaml'), 'utf8'));
    const plan = planArms([set], { smoke: false, repeats: 1, pairwise: true });
    const turns = set.spec.cases.reduce((n, c) => n + 1 + (c.thread?.length ?? 0), 0);

    expect(
      armsPreamble(parseArmsArgs(['--no-pairwise'], today), plan, estimateArmsCost(plan))[0],
    ).toContain(`${set.spec.cases.length} cases x 1 repeats on ka-agent-test, ${turns} turns`);
    expect(estimateArmsCost(plan)).toMatchObject({
      baseline: { expected: Math.round(turns * 3) },
      candidate: { expected: Math.round(turns * 1.5) },
      pairwise: { expected: Math.round(set.spec.cases.length * 0.45) },
    });
  });

  it('runs every case of every test set three times in a full run', () => {
    const plan = planArms([comparison, research], { smoke: false, pairwise: true });

    expect(plan.cases).toHaveLength(comparison.spec.cases.length + research.spec.cases.length);
    expect(plan.repeats).toBe(3);
  });

  it('estimates cost per pair of answers from the study unit costs, with the pairwise judge only when it runs', () => {
    const smoke = planArms([comparison], { smoke: true, pairwise: true });
    const noJudge = planArms([comparison], { smoke: true, pairwise: false });

    expect(estimateArmsCost(smoke)).toMatchObject({ low: 22, expected: 40, high: 101 });
    expect(estimateArmsCost(noJudge).pairwise.expected).toBe(0);
  });

  it('warns when the candidate mode may spend more than its monthly cap per login', () => {
    const options = parseArmsArgs(['--no-pairwise'], today);
    const plan = planArms([comparison, research], { smoke: false, pairwise: false });

    expect(armsPreamble(options, plan, estimateArmsCost(plan)).join('\n')).toContain(
      'above its cap of 100 kr',
    );
  });

  it('compares ka-today with the research mode of the same service by default', () => {
    const options = parseArmsArgs(['--judge-model', 'foundry-mistral/mistral-large'], today);

    expect(options.baseline.model).toBe('ka-agent-test__ka-today');
    expect(options.candidate).toMatchObject({ model: 'ka-agent-test__default', mode: 'research' });
    expect(options.judge).toMatchObject({ family: 'mistral' });
    expect(options.runName).toBe('arms-2026-12-10');
  });

  it('takes the per-entity mode of the same service as the candidate arm', () => {
    const options = parseArmsArgs(
      ['--candidate-mode', 'per-entity', '--judge-model', 'foundry-mistral/mistral-large'],
      today,
    );
    const plan = planArms([comparison], { smoke: true, pairwise: true });

    expect(options.candidate).toEqual({
      id: 'candidate',
      model: 'ka-agent-test__default',
      mode: 'per-entity',
    });
    expect(armsPreamble(options, plan, estimateArmsCost(plan)).join('\n')).toContain(
      'candidate: ka-agent-test__default in mode per-entity',
    );
  });

  it('asks the candidate in no mode when --candidate-mode is none', () => {
    const options = parseArmsArgs(['--candidate-mode', 'none', '--no-pairwise'], today);

    expect(options.candidate).toEqual({ id: 'candidate', model: 'ka-agent-test__default' });
  });

  it("the candidate arm runs the service's default variant unless another is named", () => {
    const judge = ['--judge-model', 'foundry-mistral/mistral-large'];

    expect(parseArmsArgs(judge, today).candidate.model).toBe('ka-agent-test__default');
    expect(
      parseArmsArgs(['--candidate-variant', 'ka-today', ...judge], today).candidate.model,
    ).toBe('ka-agent-test__ka-today');
  });

  it('refuses to plan pairwise judging without a named judge', () => {
    expect(() => parseArmsArgs([], today)).toThrow('--judge-model');
  });
});

describe('the comparison runner', () => {
  const bothModels = ['ka-agent-test__ka-today', 'ka-agent-test__default'];

  it('prints the cost estimate and refuses to run without --yes, calling nothing', async () => {
    const { out, err, io: sink } = io();
    let connected = false;

    const code = await runArmsCli(
      ['--smoke', '--no-pairwise'],
      sink,
      load,
      () => {
        connected = true;
        return { ask: answering({}) };
      },
      () => async () => bothModels,
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(out.join('\n')).toContain('estimated cost: about 36 kr');
    expect(err.join('\n')).toContain('Add --yes');
  });

  it("stops before any paid call when an arm's model is not listed by /v1/models", async () => {
    const { err, io: sink } = io();
    let connected = false;

    const code = await runArmsCli(
      ['--smoke', '--yes', '--no-pairwise'],
      sink,
      load,
      () => {
        connected = true;
        return { ask: answering({}) };
      },
      () => async () => ['ka-agent-test__ka-today', 'ka-agent-test__other'],
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(err.join('\n')).toContain('does not list ka-agent-test__default');
    expect(err.join('\n')).toContain('ka-agent-test__other');
  });

  it("stops before any paid call when the judge's model on genki is not listed by /v1/models", async () => {
    const { err, io: sink } = io();
    let connected = false;

    const code = await runArmsCli(
      ['--smoke', '--yes', '--judge-model', 'eval-judge__default', '--judge-family', 'qwen'],
      sink,
      load,
      () => {
        connected = true;
        return { ask: answering({}) };
      },
      () => async () => bothModels,
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(err.join('\n')).toContain('does not list eval-judge__default');
  });

  it("checks a judge on another host against that host's /v1/models before any paid call", async () => {
    const judgeArgs = [
      '--smoke',
      '--yes',
      '--judge-model',
      'sigma2-qwen3.8-27b',
      '--judge-family',
      'qwen',
      '--judge-url',
      'https://gateway.example',
    ];
    const asked: string[] = [];
    const lists = (gateway: string[]) => () => async (url: string) => {
      asked.push(url);
      return url === 'https://gateway.example' ? gateway : bothModels;
    };
    const missing = io();
    let connected = false;

    const code = await runArmsCli(
      judgeArgs,
      missing.io,
      load,
      () => {
        connected = true;
        return { ask: answering({}) };
      },
      lists(['ai-gateway/sigma2-qwen3.8-27b']),
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(asked).toEqual(['https://api.genki.digdir.cloud', 'https://gateway.example']);
    expect(missing.err.join('\n')).toContain(
      'https://gateway.example/v1/models does not list sigma2-qwen3.8-27b',
    );

    const listed = io();
    const dry = await runArmsCli(
      judgeArgs.filter((a) => a !== '--yes'),
      listed.io,
      load,
      () => {
        throw new Error('must not connect');
      },
      lists(['sigma2-qwen3.8-27b']),
      today,
    );

    expect(dry).toBe(2);
    expect(listed.err.join('\n')).not.toContain('does not list');
    expect(listed.err.join('\n')).toContain('Add --yes');
  });

  it('exits 3 and says not judged when the judge answers no pair, though the candidate scores lower', async () => {
    const { out, io: sink } = io();

    const code = await runArmsCli(
      ['--smoke', '--yes', '--judge-model', 'eval-judge__default', '--judge-family', 'qwen'],
      sink,
      load,
      () => ({
        ask: answering({
          baseline: 'Skatteetaten 5,7.\nPolitiet 6,1.',
          candidate: 'Politiet 6,1.',
        }),
        judge: {
          id: 'eval-judge__default',
          family: 'qwen',
          complete: async () => {
            throw new Error('404 model not found');
          },
        },
      }),
      () => async () => [...bothModels, 'eval-judge__default'],
      today,
    );

    expect(code).toBe(3);
    expect(out.join('\n')).toContain('candidate is not judged: no pair of 8 was judged');
    expect(out.join('\n')).toContain('judged 0 of 8 pairs (8 failed)');
    expect(out.join('\n')).not.toContain('is worse');
  });

  it('stops before any paid call when /v1/models cannot be listed', async () => {
    const { err, io: sink } = io();
    let connected = false;

    const code = await runArmsCli(
      ['--smoke', '--yes', '--no-pairwise'],
      sink,
      load,
      () => {
        connected = true;
        return { ask: answering({}) };
      },
      () => async () => {
        throw new Error('GENKI_API_KEY is not set');
      },
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(err.join('\n')).toContain('could not list models');
  });

  it('refuses a judge of the same family as a model under test', async () => {
    const { err, io: sink } = io();

    const code = await runArmsCli(
      ['--smoke', '--yes', '--judge-model', 'foundry-openai/gpt-5.4'],
      sink,
      load,
      () => {
        throw new Error('must not connect');
      },
      () => async () => bothModels,
      today,
    );

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('same family');
  });
});

describe('comparing two arms', () => {
  const plan = { cases: [sykefravaer(comparison)], repeats: 2, pairwise: true };
  const full =
    'Skatteetaten 5,7.\nPolitiet 6,1.\nStatens vegvesen 5,8.\nLånekassen 6,2.\nBrønnøysundregistrene 4,9.\nMattilsynet 6,4.\nUDI oppgir ikke tallet.';
  const short = 'Skatteetaten 5,7.\nPolitiet 6,1.\nStatens vegvesen 5,8.';

  it('finds the candidate worse when it covers fewer entities on a comparison case than the baseline', async () => {
    const report = await compareArms(
      { ...plan, pairwise: false },
      { baseline, candidate },
      { ask: answering({ baseline: full, candidate: short }) },
      ctx,
    );

    expect(report.baseline.entityRecall).toBe(1);
    expect(report.candidate.entityRecall).toBeCloseTo(3 / 7);
    expect(report.verdict).toBe('worse');
    expect(report.entityRecallWorseOn).toEqual(['cmp-sykefravaer-2024-sju-virksomheter']);
  });

  it('judges each pair in both orders and records every answer with its scores', async () => {
    const recorded: string[] = [];
    const judge: JudgeModel = {
      id: 'j',
      family: 'mistral',
      complete: async (messages) =>
        messages
          .at(-1)
          ?.content.indexOf(
            'Answer A:\nSkatteetaten 5,7.\nPolitiet 6,1.\nStatens vegvesen 5,8.\nLånekassen',
          ) !== -1
          ? '{"winner": "A"}'
          : '{"winner": "B"}',
    };

    const report = await compareArms(
      plan,
      { baseline, candidate },
      {
        ask: answering({ baseline: full, candidate: short }),
        judge,
        record: async (r) => {
          recorded.push(`${r.arm.id}#${r.repeat}:${r.scores.map((s) => s.metric).join(',')}`);
        },
      },
      ctx,
    );

    expect(report.pairwise).toMatchObject({ baselineWins: 2, candidateWins: 0, ties: 0 });
    expect(report.reasons.join(' ')).toContain('both orders preferred baseline');
    expect(recorded).toHaveLength(4);
    expect(recorded[0]).toContain('research.entity-recall');
  });

  it('counts a failed answer as not delivered instead of stopping the run', async () => {
    const report = await compareArms(
      { ...plan, pairwise: false, repeats: 1 },
      { baseline, candidate },
      {
        ask: async (arm) => {
          if (arm.id === 'candidate') throw new Error('deadline');
          return answering({ baseline: full })(arm, sykefravaer(comparison).testCase);
        },
      },
      ctx,
    );

    expect(report.candidate.delivered).toBe(0);
    expect(report.reasons.join(' ')).toContain('delivered 0 of 1');
  });
});

describe('the judge key', () => {
  const keys = { genki: 'g', judge: 'j' };

  it('sends the genki API key only to the genki host', () => {
    expect(judgeApiKey('https://g.example', 'https://g.example', { genki: 'g' })).toBe('g');
    expect(judgeApiKey('https://other.example', 'https://g.example', keys)).toBe('j');
    expect(() => judgeApiKey('https://other.example', 'https://g.example', { genki: 'g' })).toThrow(
      /JUDGE_API_KEY/,
    );
  });
});

describe('a failing recorder', () => {
  it('does not stop the run and the report is still produced', async () => {
    const logged: string[] = [];
    const report = await compareArms(
      { cases: [sykefravaer(comparison)], repeats: 1, pairwise: false },
      { baseline, candidate },
      {
        ask: answering({ baseline: 'Skatteetaten 5,7.', candidate: 'Politiet 6,1.' }),
        record: async () => {
          throw new Error('langfuse down');
        },
        log: (line) => logged.push(line),
      },
      ctx,
    );

    expect(report.baseline.delivered).toBe(1);
    expect(logged.join(' ')).toContain('recording failed (langfuse down)');
  });
});

describe('pairwise summary', () => {
  const verdict = (winner: 'baseline' | 'candidate' | 'tie', positionBias = false) => ({
    case: winner,
    verdict: {
      winner,
      positionBias,
      value: winner === 'candidate' ? 1 : winner === 'tie' ? 0.5 : 0,
    },
  });

  it('drops ties from the sign test and counts position bias apart', () => {
    const s = pairwiseSummary([
      ...Array.from({ length: 18 }, () => verdict('candidate')),
      ...Array.from({ length: 7 }, () => verdict('baseline')),
      verdict('tie', true),
      verdict('tie'),
    ]);

    expect(s).toMatchObject({ candidateWins: 18, baselineWins: 7, ties: 2, positionBias: 1 });
    expect(s.pCandidateBetter).toBeCloseTo(signTest(18, 7));
    expect(s.pCandidateBetter).toBeLessThan(0.05);
  });

  it('gives the one-sided sign test probability of at least that many wins', () => {
    expect(signTest(0, 0)).toBe(1);
    expect(signTest(1, 0)).toBe(0.5);
    expect(signTest(5, 0)).toBeCloseTo(1 / 32);
    expect(signTest(18, 7)).toBeCloseTo(0.0216, 3);
  });
});

describe('reading a chat answer', () => {
  it('counts a cited table cell toward a key fact', async () => {
    const keyFactCase = testCase.parse({
      id: 'kf',
      split: 'validation',
      input: 'Hva er sykefraværet?',
      type: 'criteria',
      expected: {
        criteria: { criteria: 'Nevner tallet' },
        research: {
          scope: {},
          gold: [{ document: 'kudos:a', title: 'A', type: 'Evaluering', year: 2023 }],
          keyFacts: [{ fact: 'Mattilsynet 6,4', pattern: '6,4' }],
        },
      },
    });
    const body = (sources: unknown[]) => ({
      choices: [{ message: { role: 'assistant', content: 'Se tabellen.' } }],
      table: {
        columns: [{ key: 'value', label: 'Sykefravær' }],
        rows: [{ cells: { value: { value: '6,4 %', sources } } }],
      },
    });
    const recall = async (sources: unknown[]) =>
      (await researchChecks().evaluate(keyFactCase, chatObservation(body(sources)), ctx)).find(
        (s) => s.metric === researchMetrics.keyFactRecall,
      )?.value;

    expect(await recall([])).toBe(0);
    expect(await recall([{ id: 'c1' }])).toBe(1);
  });

  it('turns the table of a chat answer into rows the entity check reads', () => {
    const o = chatObservation({
      choices: [{ message: { role: 'assistant', content: 'Se tabellen.' } }],
      table: {
        columns: [
          { key: 'org', label: 'Virksomhet' },
          { key: 'value', label: 'Sykefravær' },
        ],
        rows: [
          {
            cells: {
              org: { value: 'Mattilsynet', sources: [] },
              value: { value: '6,4 %', sources: [] },
            },
          },
        ],
      },
    });

    expect(o.answer).toBe('Se tabellen.');
    expect(JSON.stringify(o.parts)).toContain('Mattilsynet');
  });
});

describe('reading a live stream', () => {
  const frames = (...lines: unknown[]) =>
    [...lines.map((l) => `data: ${JSON.stringify(l)}`), 'data: [DONE]', ''].join('\n\n');

  it('starts the text again after each retract and counts the retracts', () => {
    const { body, retracts } = readChatStream(
      frames(
        {
          object: 'chat.completion.chunk',
          choices: [{ delta: { role: 'assistant' } }],
          conversation_id: 'c-1',
        },
        { choices: [{ delta: { content: 'Rapporten ' } }] },
        { choices: [{ delta: { content: 'sier [1] at' } }] },
        { choices: [{ delta: {} }], retract: true },
        { choices: [{ delta: { content: 'Rapporten sier [1] at det gikk bra.' } }] },
        {
          choices: [{ delta: {} }],
          sources: [{ index: 1, title: 'Årsrapport' }],
          markers: [{ marker: '1', chunk_id: 'k1', document: 'd1' }],
        },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
      ),
    );

    expect(retracts).toBe(1);
    expect(body.conversation_id).toBe('c-1');
    expect(chatObservation(body)).toMatchObject({
      answer: 'Rapporten sier [1] at det gikk bra.',
      citations: [{ chunkId: 'k1', document: 'd1' }],
      markers: [1],
    });
  });

  it('carries no_answer from its own frame after the text', () => {
    const { body } = readChatStream(
      frames(
        { choices: [{ delta: { content: 'Kildene i Kudos dekker ikke dette.' } }] },
        { choices: [{ delta: {} }], no_answer: true, notice: 'Kildene i Kudos dekker ikke dette.' },
      ),
    );

    expect(chatObservation(body).noAnswer).toBe(true);
  });

  it('fails the answer when the stream ends with an error', () => {
    expect(() =>
      readChatStream(
        frames({
          choices: [{ delta: {}, finish_reason: 'error' }],
          error: { message: 'x', failure_code: 'deadline_exceeded' },
        }),
      ),
    ).toThrow(/deadline_exceeded/);
  });
});

describe('resolving [N] through markers only', () => {
  it('cites the excerpts markers lists and counts the markers it does not list', () => {
    const body = {
      choices: [{ message: { content: 'A [1]. B [2]. C [5].' } }],
      sources: [{ index: 5, title: 'Not a marker' }],
      markers: [
        { marker: '1', chunk_id: 'k1', document: 'd1' },
        { marker: '2', chunk_id: 'k2', document: 'd1' },
      ],
    };

    expect(chatObservation(body)).toMatchObject({ markers: [1, 2], citations: [{}, {}] });
    expect(unresolvedMarkers(body)).toBe(1);
    expect(unresolvedMarkers({ choices: [{ message: { content: 'A [1].' } }] })).toBeUndefined();
  });
});

describe('smoke counts', () => {
  const said = (text: string, documents: string[] = []): ArmAnswer['observation'] => ({
    answer: text,
    retrieved: [],
    citations: documents.map((document) => ({ document })),
  });

  it('counts removed claims in both languages and their share of cited sentences', () => {
    const counts = answerCounts([
      {
        answer: {
          observation: said(
            'Tallet er 5,7 [1]. Det gikk ned [2].\n\n2 påstander uten støtte i kildene er tatt ut av svaret.',
          ),
          seconds: 1,
          retracts: 2,
        },
      },
      {
        answer: {
          observation: said(
            'It rose [1].\n\nOne claim without support in the sources was removed from the answer.',
          ),
          seconds: 1,
          retracts: 0,
        },
      },
    ]);

    expect(counts).toMatchObject({ retracts: 2, removedClaims: 3 });
    expect(counts.removedShare).toBeCloseTo((2 / 4 + 1 / 2) / 2);
  });

  it('counts «dekker ikke» and the answers that say it more than once', () => {
    const counts = answerCounts([
      {
        answer: {
          observation: said('Kildene dekker ikke dette. Kildene i Kudos dekker ikke dette.'),
          seconds: 1,
        },
      },
      { answer: { observation: said('The sources do not cover this.'), seconds: 1 } },
    ]);

    expect(counts).toMatchObject({ notCovered: 3, notCoveredTwice: 1, retracts: null });
  });

  it('counts a follow-up as answered when it does not decline, and as kept when it cites a document of an earlier turn', () => {
    const counts = answerCounts([
      {
        answer: {
          observation: said('Kort: 5,7 [1].', ['d1']),
          earlier: [said('Svar [1].', ['d1'])],
          seconds: 1,
        },
      },
      {
        answer: {
          observation: said('Kildene i Kudos dekker ikke dette.'),
          earlier: [said('Svar [1].', ['d2'])],
          seconds: 1,
        },
      },
      {
        answer: {
          observation: said('Kildene dekker ikke dette.'),
          earlier: [said('Kildene dekker ikke dette.')],
          seconds: 1,
        },
        declineExpected: true,
      },
      { answer: { observation: said('Enkelt svar [1].', ['d1']), seconds: 1 } },
    ]);

    expect(counts.followUps).toEqual({ threads: 2, answered: 1, keptSource: 1 });
  });
});

describe('a thread case', () => {
  const followups = parseTestSetYaml(readFileSync(join(testsets, 'ka-followups.yaml'), 'utf8'));

  it('holds six threads of three turns, each tagged smoke, for eval:arms', () => {
    expect(followups.spec.cases).toHaveLength(6);
    expect(followups.spec.cases.every((c) => c.thread?.length === 2)).toBe(true);
    expect(followups.spec.cases.every((c) => c.tags.includes('smoke'))).toBe(true);
  });

  it('shows the judge the earlier questions with the follow-up and prints the follow-up counts', async () => {
    const [first] = followups.spec.cases;
    if (!first) throw new Error('no thread case');
    const prompts: string[] = [];

    const report = await compareArms(
      { cases: [{ set: followups, testCase: first }], repeats: 1, pairwise: true },
      { baseline, candidate },
      {
        ask: async (arm) => ({
          observation: {
            answer: arm.id === 'baseline' ? 'Kildene dekker ikke dette.' : 'Tre punkter [1].',
            retrieved: [],
            citations: [{ document: 'd1' }],
          },
          earlier: [{ answer: 'Svar [1].', retrieved: [], citations: [{ document: 'd1' }] }],
          seconds: 1,
          retracts: 0,
        }),
        judge: {
          id: 'j',
          family: 'mistral',
          complete: async (messages) => {
            prompts.push(messages.at(-1)?.content ?? '');
            return '{"winner": "B"}';
          },
        },
      },
      ctx,
    );

    expect(prompts[0]).toContain('Hvor mange ansatte hadde Skatteetaten i 2024?');
    expect(prompts[0]).toContain('Oppsummer det i tre korte punkter.');
    expect(report.verdict).toBe('not-worse');
    expect(armsReportLines(report).join('\n')).toContain(
      'candidate retracts 0, removed claims 0 (share 0.00), «dekker ikke» 0 (0 answers more than once), unresolved [N] n/a, follow-ups answered 1/1, kept a cited document 1/1',
    );
  });
});
