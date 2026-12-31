import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  agentLoopConfigOf,
  compileTechnique,
  serviceDefinition,
  stepFlowDefinition,
  techniqueGuarantees,
  techniqueLimits,
  techniquePreset,
  toCapabilities,
  validateDefinition,
  type PluginSchemas,
  type StepFlowDefinition,
} from './index.js';

const config = join(import.meta.dirname, '..', '..', '..', 'apps', 'api', 'config', 'local');
const yamlIn = (dir: string) =>
  readdirSync(join(config, dir))
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => ({ file: f, value: parseYaml(readFileSync(join(config, dir, f), 'utf8')) }));

const builtIns = [
  'model',
  'extract',
  'classify',
  'retrieve',
  'rerank',
  'synthesize',
  'evidence-gate',
  'overview-finalize',
  'answer',
  'template',
  'route',
  'approval',
  'agent',
  'documents',
  'read-document',
  'table',
  'tool',
  'call-operation',
].map((b) => `${b}@1`);

const plugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set([
    ...builtIns,
    'agent@2',
    'source-check@1',
    'cell-check@1',
    'research-figure@1',
    'entity-table@1',
    'plan@1',
    'refine@1',
    'scope@1',
    'screen@1',
  ]),
  models: new Map(),
};

const technique = (id: string) => {
  const found = yamlIn('techniques').find((t) => t.file === `${id}.yaml`);
  return stepFlowDefinition.parse(found?.value);
};

const techniqueOf = (flow: StepFlowDefinition) => {
  if (!flow.spec.technique) throw new Error(`${flow.metadata.id} is not a technique`);
  return flow.spec.technique;
};

const firstStep = (flow: StepFlowDefinition) => {
  const [step] = flow.spec.steps;
  if (!step) throw new Error('no steps');
  return step;
};

const compiled = (...args: Parameters<typeof compileTechnique>) => {
  const result = compileTechnique(...args);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.value;
};

const errorsOf = (definition: unknown) => {
  const result = validateDefinition(definition, plugins);
  return result.ok ? [] : result.errors.map((e) => e.message);
};

const withAgentFill = (fill: Record<string, string>) => {
  const agent = technique('agent');
  return {
    ...agent,
    spec: {
      ...agent.spec,
      steps: agent.spec.steps.map((s) => ({ ...s, fills: { ...s.fills, ...fill } })),
    },
  };
};

/** Ids that name a test set, gate, step or block, not a text the model or a person reads. */
const idKeys = new Set(['id', 'testSets', 'gates', 'block', 'origin', 'fills']);

/** Every string in a technique, with its path, leaving out the id references above. */
const textsOf = (value: unknown, path: string[] = []): { key: string; text: string }[] => {
  if (typeof value === 'string') return [{ key: path.join('.'), text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => textsOf(v, [...path, String(i)]));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) =>
      idKeys.has(k) ? [] : textsOf(v, [...path, k]),
    );
  return [];
};

const kaVocabulary = () =>
  (
    yamlIn('services').find((s) => s.file === 'kunnskapsassistenten.yaml')?.value as {
      spec: { strategy: { config: { vocabulary: unknown } } };
    }
  ).spec.strategy.config.vocabulary;

describe('techniques', () => {
  it('every existing flow and service still validates and gains no technique fields', () => {
    for (const { file, value } of yamlIn('flows')) {
      const result = validateDefinition(value, plugins);
      expect(result.ok, file).toBe(true);
      const json = JSON.stringify(result.ok && result.definition);
      expect(json).not.toMatch(/"technique"|"slot"|"fills"/);
    }
    for (const { file, value } of yamlIn('services'))
      expect(serviceDefinition.safeParse(value).success, file).toBe(true);
  });

  it('every seeded technique validates', () => {
    const seeded = yamlIn('techniques');
    expect(seeded.length).toBeGreaterThanOrEqual(22);
    for (const { file, value } of seeded) expect(errorsOf(value), file).toEqual([]);
  });

  it('ka-svar classic compiles to the agent-loop config of Kunnskapsassistenten except its refusal, with its excerpt footnotes', () => {
    const ka = yamlIn('services').find((s) => s.file === 'kunnskapsassistenten.yaml')?.value as {
      spec: { strategy: { id: string; config: Record<string, unknown> } };
    };

    const { agents } = compiled(technique('ka-svar'), 'thorough');
    const { noAnswerText, ...research } = agents.research ?? {};
    const { noAnswerText: kaNoAnswerText, ...kaConfig } = ka.spec.strategy.config;

    expect(ka.spec.strategy.id).toBe('agent-loop');
    expect(JSON.stringify(research)).toBe(JSON.stringify({ ...kaConfig, citeBy: 'excerpt' }));
    expect(kaNoAnswerText).toBe('Kildene i Kudos dekker ikke dette.');
    expect(noAnswerText).toBe('Kildene dekker ikke dette.');
  });

  it('no technique names Kudos, Kunnskapsassistenten or a service dataset in its name, purpose or texts', () => {
    const datasets = yamlIn('services').flatMap(({ value }) =>
      (
        (value as { spec?: { knowledge?: { datasets?: { dataset: string }[] } } }).spec?.knowledge
          ?.datasets ?? []
      ).flatMap(({ dataset }) => [dataset, dataset.split('/').pop() ?? dataset]),
    );
    const named = (value: unknown) =>
      textsOf(value)
        .filter(
          ({ text }) =>
            /kudos|kunnskapsassistent/i.test(text) ||
            datasets.some((d) => text.toLowerCase().includes(d.toLowerCase())),
        )
        .map(({ key }) => key);

    expect(datasets).toContain('digdir/kudos');
    expect(textsOf(technique('ka-agent')).length).toBeGreaterThan(5);
    expect(
      yamlIn('techniques').flatMap(({ file, value }) => named(value).map((k) => `${file}: ${k}`)),
    ).toEqual([]);

    expect(
      named({
        metadata: { id: 'kudos-agent', name: 'Kunnskapsassistenten' },
        spec: {
          technique: {
            testSets: ['ka-kudos-draft'],
            presets: [{ id: 'kudos', title: { nb: 'Som Kudos' } }],
          },
          steps: [{ id: 'outline', input: { prompt: 'Svar ut fra digdir/public-docs.' } }],
        },
      }),
    ).toEqual(['metadata.name', 'spec.technique.presets.0.title.nb', 'spec.steps.0.input.prompt']);
  });

  it('ka-agent refuses with a text that names no collection in every preset', () => {
    const ka = technique('ka-agent');
    const presets = techniqueOf(ka).presets.map((p) => p.id);

    expect(presets).toEqual([
      'today',
      'recommended',
      'recommended-whole-run',
      'low-cost-checks',
      'recommended-ledger',
    ]);
    for (const preset of presets) {
      const research = compiled(ka, preset).agents.research;
      expect(research?.instructions, preset).toContain('«Kildene dekker ikke dette.»');
      if (preset === 'today') continue;
      expect(research, preset).toMatchObject({
        noAnswerText: 'Kildene dekker ikke dette.',
        declineNote: {
          searched: 'Jeg søkte etter {queries}.',
          closest: 'Det nærmeste jeg fant, er {documents}.',
        },
      });
    }
  });

  it('every ka-agent preset tells the agent to try the fitting tools before it declines', () => {
    const ka = technique('ka-agent');
    for (const { id } of techniqueOf(ka).presets)
      expect(compiled(ka, id).agents.research?.instructions, id).toContain(
        'Si at kildene ikke dekker spørsmålet først når du har lest de relevante kapitlene og prøvd verktøyene som passer til spørsmålet',
      );
  });

  it('agent@1 classic compiles to the default agent-loop config', () => {
    expect(compiled(technique('agent')).agents.agent).toEqual({ maxIterations: 8 });
  });

  it('ka-agent «Som i dag» compiles to the agent-loop settings Kunnskapsassistenten runs today, with source-neutral words', () => {
    expect(compiled(technique('ka-agent'), 'today').agents.research).toEqual({
      instructions: expect.stringMatching(
        /^## Rolle og oppgave\n[\s\S]*kildene og verktøyene tjenesten har/,
      ),
      promptSections: { reasoning: '' },
      budget: { reads: 50, seconds: 200, searches: 100, readChars: 150000 },
      maxIterations: 30,
      temperature: 0.3,
      instructionsInAnswer: true,
      vocabulary: kaVocabulary(),
      citeBy: 'excerpt',
      sources: 'cited',
    });
    expect(
      createHash('sha256')
        .update(String(compiled(technique('ka-agent'), 'today').agents.research?.instructions))
        .digest('hex'),
    ).toBe('639f6970da138457f572bec8a367a6e38cfa0282a0b93baef20fbbdf7c81aec6');
  });

  it('ka-agent «Anbefalt» checks once at the end, runs no judges per round and caps the run', () => {
    const today = compiled(technique('ka-agent'), 'today').agents.research;
    const recommended = compiled(technique('ka-agent'), 'recommended').agents.research;

    expect(recommended).toEqual({
      instructions: expect.stringMatching(/^## Rolle og oppgave\n/),
      promptSections: { reasoning: '' },
      budget: { reads: 20, seconds: 150, searches: 30, readChars: 90000 },
      maxIterations: 12,
      temperature: 0.3,
      synthesisMaxTokens: 12000,
      noAnswerText: 'Kildene dekker ikke dette.',
      readBeforeDecline: true,
      exitGuards: true,
      declineNote: {
        searched: 'Jeg søkte etter {queries}.',
        closest: 'Det nærmeste jeg fant, er {documents}.',
      },
      instructionsInAnswer: true,
      vocabulary: kaVocabulary(),
      citeBy: 'excerpt',
      sources: 'cited',
      strictAnswers: true,
      search: { snippets: true },
      ablate: ['read-signal-eval', 'sufficiency-gate'],
      verification: 'final',
      abstain: { partial: 'gaps' },
    });
    expect(recommended?.instructions).not.toBe(today?.instructions);
  });

  it('ka-agent keeps time for the answer and continues cut answers only in its whole-run preset', () => {
    const recommended = compiled(technique('ka-agent'), 'recommended').agents.research;
    const wholeRun = compiled(technique('ka-agent'), 'recommended-whole-run').agents.research;
    const today = compiled(technique('ka-agent'), 'today').agents.research;

    expect(wholeRun).toEqual({
      ...recommended,
      budget: { ...(recommended?.budget as object), answerSeconds: 30 },
      continueCutAnswers: true,
    });
    for (const config of [today, recommended]) {
      expect(config?.continueCutAnswers).toBeUndefined();
      expect((config?.budget as { answerSeconds?: number }).answerSeconds).toBeUndefined();
    }
  });

  it('ka-agent «Rimelige kontroller» judges and verifies on a free gateway model and stops when the model answers', () => {
    const cheap = compiled(technique('ka-agent'), 'low-cost-checks');

    expect(cheap.models).toEqual({
      judge: 'ai-gateway/sigma2-qwen3.8-27b',
      verifier: 'ai-gateway/sigma2-qwen3.8-27b',
    });
    expect(cheap.fills.stopRule).toBe('model-answers@1');
    expect(cheap.agents.research).toMatchObject({
      verification: 'final',
      budget: { reads: 20, seconds: 150, searches: 30, readChars: 90000 },
    });
    expect(compiled(technique('ka-agent'), 'recommended').models).toBeUndefined();
  });

  it("ka-agent «Rimelige kontroller» runs on KA's instructions and vocabulary and cites gaps on its judge model", () => {
    const cheap = compiled(technique('ka-agent'), 'low-cost-checks').agents.research;
    const recommended = compiled(technique('ka-agent'), 'recommended').agents.research;

    expect(cheap?.instructions).toBe(recommended?.instructions);
    expect(cheap?.vocabulary).toEqual(kaVocabulary());
    expect(cheap).toMatchObject({ gapCitations: 'judge', readBeforeDecline: true });
    expect(recommended?.gapCitations).toBeUndefined();
  });

  it('ka-agent reads before it declines in every preset but the one that runs as today', () => {
    for (const preset of [
      'recommended',
      'recommended-whole-run',
      'low-cost-checks',
      'recommended-ledger',
    ])
      expect(compiled(technique('ka-agent'), preset).agents.research?.readBeforeDecline).toBe(true);
    const today = compiled(technique('ka-agent'), 'today').agents.research;
    expect(today?.readBeforeDecline).toBeUndefined();
    expect(today?.declineNote).toBeUndefined();
    expect(today?.gapCitations).toBeUndefined();
    expect(compiled(technique('ka-agent'), 'recommended').fills.stopRule).toBe('model-answers@1');
  });

  it('ka-agent lists its golden sets and the gates a service on it publishes through', () => {
    expect(techniqueOf(technique('ka-agent'))).toMatchObject({
      testSets: ['ka-kudos-draft', 'ka-hierarchy'],
      gates: expect.arrayContaining([
        'answer-rate-no-decrease',
        'claims-cited-no-decrease',
        'claim-support-no-decrease',
      ]),
    });
  });

  it('a service on ka-agent sets its own instructions and answer length, up to the budget Kunnskapsassistenten runs today', () => {
    const ka = technique('ka-agent');
    const { research } = compiled(ka, 'today', undefined, {
      serviceInstructions: 'Svar kort.',
      answer: { maxTokens: 4000, sayWhenCut: true, budget: { searches: 100, seconds: 200 } },
    }).agents;

    expect(research).toMatchObject({
      instructions: expect.stringMatching(/tjenesten har[\s\S]*\n\nSvar kort\.$/),
      instructionsInAnswer: true,
      synthesisMaxTokens: 4000,
      strictAnswers: true,
      budget: { searches: 100, seconds: 200, reads: 50, readChars: 150000 },
    });
    expect(
      compileTechnique(ka, 'today', undefined, {
        answer: { maxTokens: 12001, budget: { searches: 101 } },
      }),
    ).toMatchObject({
      ok: false,
      errors: [{ path: 'answer.maxTokens' }, { path: 'answer.budget.searches' }],
    });
  });

  it("an agent's reranker slot takes the agent's options, never a step's", () => {
    const ka = technique('ka-agent');

    expect(compiled(ka, 'today', { reranker: 'no-reranker@1' }).fills.reranker).toBe(
      'no-reranker@1',
    );
    expect(compileTechnique(ka, 'today', { reranker: 'rerank@1' })).toMatchObject({
      ok: false,
      errors: [{ path: 'fills.reranker', message: 'rerank@1 fills a step, not the slot reranker' }],
    });
    expect(errorsOf(withAgentFill({ reranker: 'rerank@1' }))).toEqual([
      'rerank@1 fills a step, not the slot reranker',
    ]);
  });

  it('t- flow copies have the same steps as their originals', () => {
    const flows = yamlIn('flows');
    for (const { value } of flows) {
      const original = stepFlowDefinition.parse(value);
      const copy = technique(`t-${original.metadata.id}`);
      expect(copy.spec.steps).toEqual(original.spec.steps);
      expect(copy.spec.technique?.origin).toBe(`${original.metadata.id}@1`);
    }
  });

  it('publish refuses a fill that is not honoured yet', () => {
    expect(errorsOf(withAgentFill({ afterTools: 'injection-screen@1' }))).toEqual([
      'injection-screen@1 for the slot afterTools is not something the runtime can run yet',
    ]);
    expect(
      compileTechnique(technique('agent'), undefined, { afterTools: 'injection-screen@1' }),
    ).toMatchObject({ ok: false, errors: [{ path: 'fills.afterTools' }] });
  });

  it('ledger@1 runs: the agent clears used results into an evidence ledger', () => {
    expect(errorsOf(withAgentFill({ context: 'ledger@1' }))).toEqual([]);
    expect(agentLoopConfigOf({}, { context: 'ledger@1' })).toEqual({ context: 'ledger' });
  });

  it('ka-agent «Anbefalt, tømmer brukte svar» is «Anbefalt» with the ledger, and «Anbefalt» keeps everything', () => {
    const ka = technique('ka-agent');
    const recommended = compiled(ka, 'recommended').agents.research;

    expect(recommended).not.toHaveProperty('context');
    expect(compiled(ka, 'today').agents.research).not.toHaveProperty('context');
    expect(compiled(ka, 'recommended-ledger').agents.research).toEqual({
      ...recommended,
      context: 'ledger',
    });
  });

  it('plan-covered@1 runs: the agent stops on the plan', () => {
    expect(errorsOf(withAgentFill({ stopRule: 'plan-covered@1' }))).toEqual([]);
    expect(agentLoopConfigOf({}, { stopRule: 'plan-covered@1' })).toEqual({
      stopRule: 'plan-covered',
    });
  });

  it('a preset fills slots, and a service binding still overrides them', () => {
    const sparring = technique('sparring');

    expect(compiled(sparring, 'fast').fills).toMatchObject({
      verifier: 'verify-claims-final@1',
      roundCheck: 'empty@1',
    });
    expect(compiled(sparring, 'thorough').fills).toMatchObject({
      verifier: 'cascade-classic@1',
      roundCheck: 'cascade-classic@1',
    });
    expect(compiled(sparring, 'fast', { verifier: 'cascade-classic@1' }).fills.verifier).toBe(
      'cascade-classic@1',
    );
  });

  it('the plan run of sparring stops on the plan whatever the preset', () => {
    for (const preset of ['fast', 'thorough'])
      expect(compiled(technique('sparring'), preset).agents.run).toMatchObject({
        stopRule: 'plan-covered',
      });
  });

  it('publish refuses a preset fill for a slot the technique does not open', () => {
    const agent = technique('agent');
    const closed = {
      ...agent,
      spec: {
        ...agent.spec,
        technique: {
          ...techniqueOf(agent),
          slots: [],
          presets: [{ id: 'lukket', fills: { verifier: 'cascade-classic@1' } }],
        },
      },
    };

    expect(errorsOf(closed)).toContain('the slot verifier is not open in this technique');
  });

  it('publish refuses a preset whose step settings make the agent params invalid', () => {
    const agent = technique('agent');
    const step = firstStep(agent).id;
    const broken = {
      ...agent,
      spec: {
        ...agent.spec,
        technique: {
          ...techniqueOf(agent),
          presets: [
            ...techniqueOf(agent).presets,
            { id: 'brutt', settings: { [`${step}.stop.maxIterations`]: 999 } },
          ],
        },
      },
    };

    expect(errorsOf(broken).length).toBeGreaterThan(0);
    expect(compileTechnique(broken, 'brutt')).toMatchObject({ ok: false });
  });

  it('publish refuses a fill that is not an option of the slot', () => {
    expect(errorsOf(withAgentFill({ verifier: 'model-answers@1' }))).toEqual([
      'model-answers@1 is not an option for the slot verifier (Verifier@1)',
    ]);
  });

  it('publish refuses naming or dropping a guarantee', () => {
    const agent = technique('agent');
    const named = {
      ...agent,
      spec: { ...agent.spec, technique: { ...agent.spec.technique, guarantees: [] } },
    };
    const dropped = {
      ...agent,
      spec: {
        ...agent.spec,
        technique: {
          ...agent.spec.technique,
          presets: [{ id: 'loose', guarantees: { drop: ['citations@1'] } }],
        },
      },
    };
    const off = {
      ...agent,
      spec: {
        ...agent.spec,
        technique: { ...agent.spec.technique, presets: [{ id: 'loose', off: ['budget'] }] },
      },
    };
    const fixed = 'guarantees are fixed for every technique and cannot be named or dropped';

    expect(errorsOf(named)).toEqual([fixed]);
    expect(errorsOf(dropped)).toEqual([fixed]);
    expect(errorsOf(off)).toEqual(['budget is a guarantee and cannot be switched off']);
    expect(compiled(agent).guarantees).toEqual(techniqueGuarantees);
  });

  it('a service may fill only the slots the technique leaves open', () => {
    const closed = { ...technique('agent') };
    closed.spec = { ...closed.spec, technique: { ...techniqueOf(closed), slots: [] } };

    expect(compileTechnique(closed, undefined, { verifier: 'verify-claims-final@1' })).toEqual({
      ok: false,
      errors: [
        { path: 'fills.verifier', message: 'the slot verifier is not open in this technique' },
      ],
    });
  });

  it('a verifier fill changes only the verification of the agent', () => {
    const value = compiled(technique('ka-svar'), undefined, {
      verifier: 'verify-claims-final@1',
      roundCheck: 'empty@1',
    });

    expect(value.agents.research).toMatchObject({
      ablate: ['read-signal-eval', 'sufficiency-gate'],
      verification: 'final',
      noAnswerText: 'Kildene dekker ikke dette.',
    });
    expect(value.config).toEqual({
      flow: 'ka-svar@1',
      preset: 'thorough',
      fills: { verifier: 'verify-claims-final@1', roundCheck: 'empty@1' },
    });
  });

  it('a preset sets step params, models and skips its off steps', () => {
    expect(compiled(technique('agent'), 'fast').agents.agent).toEqual({ maxIterations: 4 });
    expect(compiled(technique('ka-svar'), 'fast').models).toEqual({
      primary: 'foundry-openai/gpt-5-mini',
    });
    const router = technique('scope-router');
    techniqueOf(router).presets.push({ id: 'direct', off: ['route'] });

    const value = compiled(router, 'direct');

    expect(value.skipped).toEqual(['route']);
    expect(value.steps.map((s) => s.id)).toEqual(['by-scope']);
  });

  it('an unknown preset is refused', () => {
    expect(compileTechnique(technique('agent'), 'eu')).toMatchObject({
      ok: false,
      errors: [{ path: 'preset' }],
    });
  });

  it('a slot step compiles to the block of its fill', () => {
    const [, rank] = compiled(technique('search-only')).steps;

    expect(rank).toEqual({
      id: 'rank',
      block: 'rerank@1',
      input: { query: '{{input.query}}', chunks: '{{retrieve.chunks}}' },
      params: {},
    });
  });

  it('a slot step needs a technique', () => {
    const flow: StepFlowDefinition = {
      ...technique('search-only'),
      spec: { ...technique('search-only').spec, technique: undefined },
    };

    expect(errorsOf(flow)).toEqual(['a slot step needs spec.technique']);
  });

  it('advanced params may not set what a typed param or slot owns', () => {
    const agent = technique('agent');
    const step = { ...firstStep(agent), params: { advanced: { verification: 'final' } } };

    expect(errorsOf({ ...agent, spec: { ...agent.spec, steps: [step] } })[0]).toMatch(
      /advanced may not set/,
    );
  });

  it('effort fast and deep run as low and high reasoning effort on agent turns, custom leaves it to advanced', () => {
    expect(agentLoopConfigOf({ effort: 'fast' }).effort).toBe('low');
    expect(agentLoopConfigOf({ effort: 'deep' }).effort).toBe('high');
    expect(agentLoopConfigOf({ effort: 'custom' }).effort).toBeUndefined();
    expect(agentLoopConfigOf({ effort: 'custom', advanced: { effort: 'medium' } }).effort).toBe(
      'medium',
    );
    const agent = technique('agent');
    const step = { ...firstStep(agent), params: { effort: 'deep' } };

    expect(errorsOf({ ...agent, spec: { ...agent.spec, steps: [step] } })).toEqual([]);
  });
});

describe('a service binding a technique', () => {
  const instructions = 'Svar som Kunnskapsassistenten.';

  it('passes the service instructions to every agent turn and the answer writer, after the technique own', () => {
    const sparring = technique('sparring');
    const withOwn = technique('agent');
    firstStep(withOwn).params = { ...firstStep(withOwn).params, instructions: 'Teknikkens egne.' };

    const agents = compiled(sparring, 'thorough', undefined, {
      serviceInstructions: instructions,
    }).agents;
    const layered = compiled(withOwn, undefined, undefined, { serviceInstructions: instructions })
      .agents.agent;

    for (const step of ['run', 'direct'])
      expect(agents[step]).toMatchObject({ instructions, instructionsInAnswer: true });
    expect(layered).toMatchObject({
      instructions: `Teknikkens egne.\n\n${instructions}`,
      instructionsInAnswer: true,
    });
  });

  it('keeps every language of the technique own instructions when the service adds its own', () => {
    const perLanguage = technique('agent');
    firstStep(perLanguage).params = {
      ...firstStep(perLanguage).params,
      instructions: { nb: 'Svar på bokmål.', nn: 'Svar på nynorsk.', en: 'Answer in English.' },
    };

    const { agent } = compiled(perLanguage, undefined, undefined, {
      serviceInstructions: instructions,
    }).agents;

    expect(agent?.instructions).toEqual({
      nb: `Svar på bokmål.\n\n${instructions}`,
      nn: `Svar på nynorsk.\n\n${instructions}`,
      en: `Answer in English.\n\n${instructions}`,
    });
  });

  it('service instructions leave the guarantees as they are', () => {
    expect(
      compiled(technique('ka-svar'), undefined, undefined, { serviceInstructions: instructions })
        .guarantees,
    ).toEqual(techniqueGuarantees);
  });

  it('changes the answer settings of every agent step within the technique limits', () => {
    const answer = {
      maxTokens: 12000,
      citeBy: 'document' as const,
      sayWhenCut: true,
      budget: { searches: 30, reads: 20, seconds: 150 },
    };

    const { agents, config } = compiled(technique('sparring'), 'fast', undefined, { answer });

    for (const step of ['run', 'direct'])
      expect(agents[step]).toMatchObject({
        synthesisMaxTokens: 12000,
        citeBy: 'document',
        strictAnswers: true,
        budget: { searches: 30, reads: 20, readChars: 16000, seconds: 150 },
      });
    expect(config).toMatchObject({ preset: 'fast', answer });
  });

  it('refuses budget.seconds above the 300 seconds every run stops at, in presets and limits', () => {
    const message = 'budget.seconds can be at most 300: every run stops after 300 seconds';

    expect(techniquePreset.safeParse({ id: 'slow', budget: { seconds: 300 } }).success).toBe(true);
    expect(
      techniquePreset.safeParse({ id: 'slow', budget: { seconds: 301 } }).error?.issues[0]?.message,
    ).toBe(message);
    expect(techniqueLimits.safeParse({ budget: { seconds: 301 } }).error?.issues[0]?.message).toBe(
      message,
    );
  });

  it('refuses an answer setting above the technique limit', () => {
    expect(
      compileTechnique(technique('ka-svar'), undefined, undefined, {
        answer: { maxTokens: 50000, budget: { reads: 51 } },
      }),
    ).toEqual({
      ok: false,
      errors: [
        {
          path: 'answer.maxTokens',
          message: 'answer.maxTokens may be at most 12000 for this technique',
        },
        {
          path: 'answer.budget.reads',
          message: 'answer.budget.reads may be at most 50 for this technique',
        },
      ],
    });
  });

  it('refuses an answer setting the technique does not open to services', () => {
    const result = compileTechnique(technique('agent'), undefined, undefined, {
      answer: { maxTokens: 1000, citeBy: 'excerpt', sayWhenCut: true, budget: { seconds: 60 } },
    });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.map((e) => e.path)).toEqual([
      'answer.maxTokens',
      'answer.citeBy',
      'answer.sayWhenCut',
      'answer.budget.seconds',
    ]);
  });

  it('a binding sets model roles over the preset models', () => {
    const { models } = compiled(technique('sparring'), 'thorough', undefined, {
      models: { verifier: 'foundry-openai/gpt-5.4-mini', planner: 'foundry-openai/gpt-5-mini' },
    });

    expect(models).toEqual({
      planner: 'foundry-openai/gpt-5-mini',
      verifier: 'foundry-openai/gpt-5.4-mini',
    });
  });

  it('a variant binding grants its role models only when the service names them', () => {
    const ka = yamlIn('services').find((s) => s.file === 'kunnskapsassistenten.yaml')?.value as {
      spec: Record<string, unknown>;
    };
    const service = serviceDefinition.parse({
      ...ka,
      spec: {
        ...ka.spec,
        model: { primary: 'foundry-openai/gpt-5.6-terra', residency: 'global' },
        variants: [
          'default',
          { id: 'billig', model: 'foundry-openai/gpt-5.4-mini' },
          {
            id: 'teknikk',
            strategy: {
              id: 'step-flow',
              version: 1,
              config: {
                flow: 'ka-svar@1',
                models: { verifier: 'foundry-openai/gpt-5.4-mini', judge: 'other/model' },
              },
            },
          },
        ],
      },
    });

    const grants = (variant: string) =>
      toCapabilities(service, 1)
        .find((c) => c.variant === variant)
        ?.capability.grants.filter((g) => g.port === 'model')
        .map((g) => g.ref.id);

    expect(grants('teknikk')).toContain('foundry-openai/gpt-5.4-mini');
    expect(grants('teknikk')).not.toContain('other/model');
    expect(grants('default')).not.toContain('foundry-openai/gpt-5.4-mini');
  });

  it('ka-svar and sparring cite by excerpt, as Kunnskapsassistenten does', () => {
    expect(compiled(technique('ka-svar')).agents.research).toMatchObject({ citeBy: 'excerpt' });
    for (const step of ['run', 'direct'])
      expect(compiled(technique('sparring')).agents[step]).toMatchObject({ citeBy: 'excerpt' });
  });
});
