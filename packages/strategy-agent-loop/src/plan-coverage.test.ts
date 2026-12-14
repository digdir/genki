import type { ResearchPlan } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  result,
  retrieval,
  run,
  systemMessages,
  type Script,
} from './harness.test-utils.js';
import type { AgentLoopRuntimeConfig } from './index.js';
import { covers, planNote, uncoveredQuestions } from './plan-coverage.js';

const plan: ResearchPlan = {
  questions: [
    'Hva sier Skatteetaten om kunstig intelligens?',
    'Hva sier Lånekassen om kunstig intelligens?',
  ],
  scope: { types: ['Årsrapport'], years: [2023] },
  format: 'answer',
  depth: 'thorough',
};

const store = new Map([
  [
    'c1',
    chunk(1, {
      title: 'Skatteetaten årsrapport 2023',
      content: 'Skatteetaten tok i bruk kunstig intelligens i kontroll.',
    }),
  ],
  [
    'c2',
    chunk(2, {
      title: 'Lånekassen årsrapport 2023',
      content: 'Lånekassen prøvde kunstig intelligens i saksbehandling.',
    }),
  ],
  ['c3', chunk(3, { title: 'Nav årsrapport 2023', content: 'Nav skrev om sykefravær.' })],
]);

const plainLoop = (stopRule?: 'plan-covered'): AgentLoopRuntimeConfig => ({
  ...baseConfig,
  strategy: {
    ...baseConfig.strategy,
    ablate: ['read-signal-eval', 'sufficiency-gate', 'grounding-gate', 'response-validation'],
    search: { autoReadTopK: 0 },
    ...(stopRule ? { stopRule } : {}),
  },
});

const loop: Script['loop'] = [
  () => result('Søker.', [call('search', { queries: ['årsrapport kunstig intelligens'] })]),
  () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1'] })]),
  () => result('Skatteetaten tok i bruk kunstig intelligens [1].'),
  () => result('Leser mer.', [call('read_chunks', { chunk_ids: ['c2'] })]),
  () => result('Skatteetaten [1] og Lånekassen [2] tok i bruk kunstig intelligens.'),
];

const runPlan = (config: AgentLoopRuntimeConfig, withPlan = true) =>
  run({
    config,
    question: 'Hva sier årsrapportene om KI?',
    retrieval: retrieval({}, store).impl,
    ...(withPlan ? { steering: { plan } } : {}),
    scripts: { primary: { loop }, fallback: { loop: [] } },
  });

describe('plan-covered@1', () => {
  it('keeps searching while a plan question has no read excerpt, then stops once all have one', async () => {
    const out = await runPlan(plainLoop('plan-covered'));

    expect(out.loops).toHaveLength(5);
    expect(systemMessages(out.loops[3])).toContainEqual(
      expect.stringContaining('Sub-question 2 of the plan'),
    );
    expect(out.text).toContain('Lånekassen');
    expect(out.notices).toContainEqual({ stage: 'plan-coverage', questions: 2, uncovered: [] });
  });

  it('stops when every question has a cited excerpt and names the uncovered ones', async () => {
    const out = await run({
      config: plainLoop('plan-covered'),
      question: 'Hva sier årsrapportene om KI?',
      retrieval: retrieval({}, store).impl,
      steering: {
        plan: { ...plan, questions: [...plan.questions, 'Hva sier Statens vegvesen om droner?'] },
      },
      scripts: {
        primary: {
          loop: [
            ...loop.slice(0, 4),
            () => result('Ingen mer å finne.', [call('search', { queries: ['vegvesen droner'] })]),
            () => result('Skatteetaten [1] og Lånekassen [2] tok i bruk kunstig intelligens.'),
          ],
        },
        fallback: { loop: [] },
      },
    });

    expect(out.notices).toContainEqual({
      stage: 'plan-coverage',
      questions: 3,
      uncovered: ['Hva sier Statens vegvesen om droner?'],
    });
    expect(out.text).toMatch(
      /Kildene dekket ikke disse delspørsmålene i planen:\n- Hva sier Statens vegvesen om droner\?$/,
    );
  });

  it('without the stop rule the model answers when it likes, and the plan still guides it', async () => {
    const out = await runPlan(plainLoop());

    expect(out.loops).toHaveLength(3);
    expect(String(out.loops[0]?.messages[0]?.content)).toContain('sub-questions of their plan');
    expect(out.notices.some((n) => n.stage === 'plan-coverage')).toBe(false);
  });

  it('the plan’s own words never reach the system message, only the checked question', async () => {
    const out = await runPlan(plainLoop('plan-covered'));
    const [system, user] = out.loops[0]?.messages ?? [];

    expect(system?.role).toBe('system');
    expect(String(system?.content)).not.toContain('Skatteetaten');
    expect(user?.role).toBe('user');
    expect(String(user?.content)).toBe('Hva sier årsrapportene om KI?');
  });

  it('a plan in the caller’s data is ignored: only the server sets a turn’s plan', async () => {
    const out = await run({
      config: plainLoop('plan-covered'),
      question: 'Hva sier årsrapportene om KI?',
      retrieval: retrieval({}, store).impl,
      data: { plan },
      scripts: { primary: { loop }, fallback: { loop: [] } },
    });

    expect(out.loops).toHaveLength(3);
    expect(String(out.loops[0]?.messages[0]?.content)).not.toContain('plan');
    expect(out.notices.some((n) => n.stage === 'plan-coverage')).toBe(false);
  });

  it('a run without a plan is the same with or without the stop rule', async () => {
    const out = await runPlan(plainLoop('plan-covered'), false);

    expect(out.loops).toHaveLength(3);
    expect(String(out.loops[0]?.messages[0]?.content)).not.toContain('sub-questions of their plan');
  });

  it('a question counts as covered only by a text with its terms', () => {
    expect(
      covers(
        'Hva sier Lånekassen om kunstig intelligens?',
        'Lånekassen prøvde kunstig intelligens',
      ),
    ).toBe(true);
    expect(covers('Hva sier Lånekassen om kunstig intelligens?', 'Nav skrev om sykefravær')).toBe(
      false,
    );
    expect(uncoveredQuestions(['Hva gjorde Nav i 2023?'], ['Nav 2023: sykefravær'])).toEqual([]);
    expect(uncoveredQuestions(['Hva gjorde Nav i 2023?'], ['Nav 2022: sykefravær'])).toEqual([
      'Hva gjorde Nav i 2023?',
    ]);
    expect(
      covers('Hvilke hindringer finnes for deling av data?', 'Hindringer for deling av data'),
    ).toBe(true);
  });
});

describe('planNote', () => {
  it('with a scope, tells the model in fixed words that a × line is left out, not one more sub-question', () => {
    const scoped = planNote({
      ...plan,
      research: {
        brief: 'Brief',
        include: [],
        exclude: ['Lærere'],
        subQuestions: plan.questions,
        filters: {},
        format: 'report',
        estimate: { kr: 0, seconds: 0 },
      },
    });

    expect(scoped).toContain('a line starting with × what it leaves out');
    expect(scoped).not.toContain('Lærere');
    expect(planNote(plan)).not.toContain('×');
  });

  it('a two-letter name such as «KI» counts as a term, so a text without it can still cover the question', () => {
    const question = 'Hva brukes KI til, og hvilke tiltak eller piloter beskrives?';

    expect(covers(question, 'Tiltakene omfatter piloter med kunstig intelligens.')).toBe(true);
    expect(covers(question, 'KI-tiltak og piloter i etaten.')).toBe(true);
    expect(covers(question, 'Sykefraværet gikk ned.')).toBe(false);
  });

  it('a genitive name such as «NAVs» is covered by a text that names NAV', () => {
    expect(covers('Hva sier NAVs årsrapport om KI?', 'NAV tok i bruk KI i 2024.')).toBe(true);
    expect(covers('Hva sier NAVs årsrapport om KI?', 'Skatteetaten tok i bruk KI.')).toBe(false);
  });
});
