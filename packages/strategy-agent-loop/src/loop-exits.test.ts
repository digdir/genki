import { ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  baseConfig,
  call,
  localKaConfig,
  result,
  run,
  systemMessages,
} from './harness.test-utils.js';
import {
  actNowNudge,
  announcesNextStep,
  honestMisses,
  searchBeforeDeclineNudge,
  type AgentLoopRuntimeConfig,
} from './index.js';

const planAnswers = {
  q005: 'Jeg vil nå lese de mest relevante dokumentene som ble funnet i søket: DFØs rapport om Datatilsynet og Riksrevisjonens rapport om politiet. Deretter vil jeg sammenligne funnene.',
  q012: 'Søket ga treff i rapporten om produktutvikling. For å svare vil jeg nå lese de første 10 chunkene.\n\n```python\nread_chunks(doc_num="kudos:018e14b7-0000", chunk_range={"from": 0, "to": 9})\n```',
  q013: 'Under Arbeids- og inkluderingsdepartementet ligger NAV, Arbeidstilsynet, Petroleumstilsynet, Pensjonstrygden for sjømenn, STAMI, IMDi, Diskrimineringsnemnda, Likestillings- og diskrimineringsombudet og Trygderetten.\n\nJeg vil nå søke etter relevante dokumenter for hver virksomhet.',
  q016: 'Rapporten viser andelen for første halvår. Jeg vil derfor søke etter og lese de resterende delene av rapporten.',
};

const declines = {
  q009: 'Kildene i Kudos dekker ikke dette. Det nyeste tilgjengelige dokumentet av samme type er «Fylkesmannens årsrapport 2025».',
  q015: 'Beklager, men kildene i Kudos ikke inneholder informasjon om lønn for kvinner i Helsedirektoratet i 2023.',
  q021: 'Jeg har ikke tilgang til årsrapportene for 2025 for virksomhetene under Finansdepartementet. Disse dokumentene er ikke publisert ennå.',
};

const guarded = (extra: Record<string, unknown> = {}): AgentLoopRuntimeConfig => ({
  ...baseConfig,
  strategy: { ...baseConfig.strategy, exitGuards: true, ...extra },
});

const registry = () =>
  new ToolRegistry().register({
    name: 'organisation',
    version: '1',
    description: 'Look up a state organisation',
    input: z.object({ name: z.string() }),
    run: async ({ name }) => ({
      parts: [
        {
          mime: 'application/json',
          body: { kind: 'json', json: { name, parent: 'Helse- og omsorgsdepartementet' } },
          meta: { untrusted: true },
        },
      ],
    }),
  });

const withRegistry = (config: AgentLoopRuntimeConfig): AgentLoopRuntimeConfig => ({
  ...config,
  tools: ['organisation@1'],
});

const sent = (out: Awaited<ReturnType<typeof run>>) =>
  JSON.stringify(out.loops.map((l) => l.messages)).replace(/call_\d+/g, 'call');

const allSystem = (out: Awaited<ReturnType<typeof run>>) =>
  out.loops.flatMap((l) => systemMessages(l));

describe('loop exits (#1652)', () => {
  it('recognises each recorded plan as an announced next step or a tool call written as text', () => {
    for (const text of Object.values(planAnswers))
      expect(announcesNextStep(text, ['search', 'read_chunks'])).toBe(true);
    expect(
      announcesNextStep('Digdir hadde 1 024 årsverk i 2024 [1].', ['search', 'read_chunks']),
    ).toBe(false);
    expect(
      announcesNextStep('Hvis du vil, kan jeg søke etter årsrapporten for 2023.', ['search']),
    ).toBe(false);
  });

  it.each(Object.entries(planAnswers))(
    'never returns the plan %s as the answer, and asks the model to act instead',
    async (_id, plan) => {
      const out = await run({
        config: guarded(),
        scripts: {
          primary: {
            loop: [
              () => result('', [call('search', { queries: ['rapport'] })]),
              () => result(plan),
              () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
              () => result('Rapporten sier dette [c1].'),
            ],
          },
        },
      });

      expect(allSystem(out)).toContain(actNowNudge);
      expect(out.text).not.toBe(plan);
      expect(out.text).not.toMatch(/Jeg vil|vil jeg|read_chunks\(/);
    },
  );

  it('writes from what was found when the model keeps planning after a search', async () => {
    const out = await run({
      config: guarded(),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['rapport'] })]),
            () => result(planAnswers.q016),
          ],
          final: 'Rapporten viser andelen for første halvår [c1].',
        },
      },
    });

    expect(systemMessages(out.loops.at(-1)).filter((m) => m === actNowNudge)).toHaveLength(2);
    expect(out.seen.some((s) => s.kind === 'final')).toBe(true);
    expect(out.text).not.toBe(planAnswers.q016);
  });

  it('gives the honest miss when the model keeps planning without any search', async () => {
    const out = await run({
      config: guarded(),
      scripts: { primary: { loop: [() => result(planAnswers.q005)] } },
    });

    expect(systemMessages(out.loops.at(-1)).filter((m) => m === actNowNudge)).toHaveLength(2);
    expect(out.text).toBe(honestMisses.nb);
  });

  it.each(Object.entries(declines))(
    'sends the decline %s back to search before it may decline',
    async (_id, decline) => {
      const out = await run({
        config: guarded(),
        scripts: {
          primary: {
            loop: [
              () => result(decline),
              () => result('', [call('search', { queries: ['årsrapport 2025'] })]),
              () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
              () => result('Årsrapporten sier dette [c1].'),
            ],
          },
        },
      });

      expect(allSystem(out)).toContain(searchBeforeDeclineNudge);
      expect(out.text).not.toBe(decline);
    },
  );

  it('does not count an organisation registry lookup as a search before a decline', async () => {
    const out = await run({
      registry: registry(),
      tools: ['organisation@1'],
      config: withRegistry(guarded()),
      question: 'Hva var gjennomsnittslønnen for kvinner i Helsedirektoratet i 2023?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('organisation', { name: 'Helsedirektoratet' })]),
            () => result(declines.q015),
            () => result('', [call('search', { queries: ['Helsedirektoratet lønn 2023'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Gjennomsnittslønnen for kvinner var oppgitt i årsrapporten [c1].'),
          ],
        },
      },
    });

    expect(allSystem(out)).toContain(searchBeforeDeclineNudge);
    expect(out.text).not.toBe(declines.q015);
  });

  it('answers a decline that never searched with the honest miss, never with an invented document', async () => {
    const out = await run({
      config: guarded({ noAnswerText: 'Kildene i Kudos dekker ikke dette.' }),
      scripts: { primary: { loop: [() => result(declines.q009)] } },
    });

    expect(
      systemMessages(out.loops.at(-1)).filter((m) => m === searchBeforeDeclineNudge),
    ).toHaveLength(2);
    expect(out.text).toBe('Kildene i Kudos dekker ikke dette.');
  });

  it('lets small talk through without a search', async () => {
    const out = await run({
      config: guarded(),
      question: 'Hei!',
      scripts: {
        primary: {
          loop: [() => result('Hei! Jeg fant ikke noe spørsmål, men spør gjerne om Kudos.')],
          smallTalk: () => 'SMALL_TALK',
        },
      },
    });

    expect(allSystem(out)).not.toContain(searchBeforeDeclineNudge);
    expect(out.text).toBe('Hei! Jeg fant ikke noe spørsmål, men spør gjerne om Kudos.');
  });

  it('names a document in a decline only if the search returned it', async () => {
    const declineWith = (title: string) =>
      run({
        config: guarded({ noAnswerText: 'Kildene i Kudos dekker ikke dette.' }),
        question: 'Hvordan lager man brunost?',
        scripts: {
          primary: {
            loop: [
              () => result('', [call('search', { queries: ['brunost'] })]),
              () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
              () => result(`Kildene i Kudos dekker ikke dette. Det nærmeste er «${title}».`),
            ],
          },
        },
      });

    const invented = await declineWith('Tradisjonell mat: Oppskrifter fra Norge');
    const found = await declineWith('Rapport 1');

    expect(invented.text).toBe('Kildene i Kudos dekker ikke dette.');
    expect(found.text).not.toBe('Kildene i Kudos dekker ikke dette.');
  });

  it("keeps KA i dag's exits, history and prompts unchanged with exitGuards off", async () => {
    const ka = localKaConfig();
    expect(ka.exitGuards).toBeUndefined();
    const today: AgentLoopRuntimeConfig = { ...baseConfig, strategy: ka };
    const off: AgentLoopRuntimeConfig = { ...baseConfig, strategy: { ...ka, exitGuards: false } };
    const recorded = [
      ...Object.values(planAnswers).map((plan) => [
        () => result('', [call('search', { queries: ['rapport'] })]),
        () => result(plan),
      ]),
      ...Object.values(declines).map((decline) => [() => result(decline)]),
    ];

    for (const loop of recorded) {
      const a = await run({ config: today, scripts: { primary: { loop } } });
      const b = await run({ config: off, scripts: { primary: { loop } } });

      expect(allSystem(a)).not.toContain(actNowNudge);
      expect(allSystem(a)).not.toContain(searchBeforeDeclineNudge);
      expect(b.text).toBe(a.text);
      expect(sent(b)).toBe(sent(a));
      expect(b.seen.map((s) => s.kind)).toEqual(a.seen.map((s) => s.kind));
    }

    const plan = await run({
      config: { ...baseConfig, strategy: { ...baseConfig.strategy, exitGuards: false } },
      scripts: { primary: { loop: [() => result(planAnswers.q005)] } },
    });
    expect(plan.text).toBe(planAnswers.q005);
  });

  it('does not take an offer or a question after an answer for a plan', () => {
    for (const text of [
      'Digdir hadde 1 024 årsverk i 2024 [1]. Vil du at jeg skal sjekke tallene for 2023?',
      'Digdir hadde 1 024 årsverk i 2024 [1].\n\nØnsker du at jeg skal finne tilsvarende tall for 2022?',
      'Digdir hadde 1 024 årsverk i 2024 [1]. Skal jeg sjekke tallene for 2023?',
      'Digdir hadde 1 024 årsverk i 2024 [1]. Si fra om jeg skal lese mer.',
    ])
      expect(announcesNextStep(text, ['search', 'read_chunks'])).toBe(false);
  });

  it.each([
    'Rapporten sier dette [c1]. Vil du at jeg skal sjekke tallene for 2023?',
    'Rapporten sier dette [c1].\n\nØnsker du at jeg skal finne tilsvarende tall for 2022?',
  ])('lets a cited answer that ends with an offer through: %s', async (answer) => {
    const out = await run({
      config: guarded(),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['rapport'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result(answer),
          ],
        },
      },
    });

    expect(allSystem(out)).not.toContain(actNowNudge);
    expect(out.text).not.toBe(honestMisses.nb);
  });

  it('checks a decline written by generate_response for documents the search did not return', async () => {
    const written = (exitGuards: boolean) =>
      run({
        config: guarded({ exitGuards, noAnswerText: 'Kildene i Kudos dekker ikke dette.' }),
        question: 'Hvordan lager man brunost?',
        scripts: {
          primary: {
            loop: [
              () => result('', [call('search', { queries: ['brunost'] })]),
              () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
              () => result('', [call('generate_response', { query: 'brunost' })]),
            ],
            synth: [
              () =>
                'Kildene i Kudos dekker ikke dette [1]. Det nærmeste er «Tradisjonell mat: Oppskrifter fra Norge» [1].',
            ],
          },
        },
      });

    const on = await written(true);
    const off = await written(false);

    expect(on.seen.some((s) => s.kind === 'final')).toBe(false);
    expect(on.text).toBe('Kildene i Kudos dekker ikke dette.');
    expect(on.notices).toContainEqual({ stage: 'answer-discarded', reason: 'exit-guard' });
    expect(off.notices).not.toContainEqual({ stage: 'answer-discarded', reason: 'exit-guard' });
  });

  it('checks the final synthesis for a decline that never searched', async () => {
    const out = await run({
      registry: registry(),
      tools: ['organisation@1'],
      config: withRegistry(guarded({ maxIterations: 2 })),
      question: 'Hva var gjennomsnittslønnen for kvinner i Helsedirektoratet i 2023?',
      scripts: {
        primary: {
          loop: [() => result('', [call('organisation', { name: 'Helsedirektoratet' })])],
          final: 'Jeg fant ikke informasjon om lønn i Kudos.',
        },
      },
    });

    expect(out.seen.some((s) => s.kind === 'final')).toBe(true);
    expect(out.text).toBe(honestMisses.nb);
    expect(out.notices).toContainEqual({ stage: 'answer-discarded', reason: 'exit-guard' });
  });
});
