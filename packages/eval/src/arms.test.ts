import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  armsPreamble,
  chatObservation,
  compareArms,
  estimateArmsCost,
  judgeApiKey,
  pairwiseSummary,
  parseArmsArgs,
  planArms,
  runArmsCli,
  signTest,
  type Arm,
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
    const plan = planArms([comparison, research], { smoke: true, repeats: 3, pairwise: true });

    expect(plan.cases).toHaveLength(8);
    expect(plan.repeats).toBe(1);
    expect(plan.cases.every((c) => c.testCase.tags.includes('comparison'))).toBe(true);
    expect(plan.cases[0]?.testCase.id).toBe('cmp-sykefravaer-2024-sju-virksomheter');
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
      async () => bothModels,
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
      async () => ['ka-agent-test__ka-today', 'ka-agent-test__other'],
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
      async () => bothModels,
      today,
    );

    expect(code).toBe(2);
    expect(connected).toBe(false);
    expect(err.join('\n')).toContain('does not list eval-judge__default');
  });

  it('leaves the judge out of the /v1/models check when it runs on another host', async () => {
    const { err, io: sink } = io();

    const code = await runArmsCli(
      [
        '--smoke',
        '--judge-model',
        'sigma2-qwen3.8-27b',
        '--judge-family',
        'qwen',
        '--judge-url',
        'https://gateway.example',
      ],
      sink,
      load,
      () => {
        throw new Error('must not connect');
      },
      async () => bothModels,
      today,
    );

    expect(code).toBe(2);
    expect(err.join('\n')).not.toContain('does not list');
    expect(err.join('\n')).toContain('Add --yes');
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
      async () => {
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
      async () => bothModels,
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
    expect(report.notWorse).toBe(false);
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
