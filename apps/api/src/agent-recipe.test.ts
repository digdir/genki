import { describe, expect, it } from 'vitest';
import type { Input, Principal } from '@genai/contracts';
import {
  toCapabilities,
  type ServiceDefinition,
  type StepFlowDefinition,
} from '@genai/definitions';
import type { InvocationContext, Strategy } from '@genai/kernel';
import { agentLoopPhases, agentLoopRuntimeConfig } from '@genai/strategy-agent-loop';
import { builtinBlocks, createStepFlow } from '@genai/strategy-step-flow';
import { agentStepSettings, withSettings } from './settings-runtime.js';
import { bootPlatform, digdir, fakeModels, files, testService } from './testkit.js';

const other = '974760673';
const third = '889640782';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  per: {
    kind: 'employee',
    issuer: 'test',
    subject: 'per',
    tenant: other,
    authorizedFor: [{ org: other, actions: ['use-services'] }],
  },
  siv: { kind: 'employee', issuer: 'test', subject: 'siv', tenant: third },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir },
};

const models = {
  ...fakeModels,
  models: fakeModels.models.map((m) => ({
    ...m,
    capabilities: [...m.capabilities, 'tools'],
  })),
};

const agentSettings = {
  maxIterations: 6,
  budget: { searches: 3, reads: 5 },
  instructions: 'prompts/klarsprak.nb.md',
  promptSections: { workflow: 'Søk bredt først, les så de beste treffene.' },
};

const agentService = (): ServiceDefinition => {
  const base = testService('veileder', other);
  return {
    ...base,
    spec: {
      ...base.spec,
      strategy: { id: 'agent-loop', version: 1, config: agentSettings },
      settings: { 'synthesis.temperature': 0.3 },
    },
  } as unknown as ServiceDefinition;
};

const reason = 'Lagrer arbeidsmåten som oppskrift';

const boot = async () => {
  const booted = await bootPlatform({ people, models });
  for (const [orgNumber, name] of [
    [other, 'Brønnøysundregistrene'],
    [third, 'Skatteetaten'],
  ])
    expect(
      (
        await booted.send('/operator/tenants', 'drift', {
          body: { orgNumber, name },
          reason: 'Registrerer testetaten',
        })
      ).status,
    ).toBe(200);
  const published = await booted.platform.definitions.publish(agentService(), 'ola', reason, files);
  expect(published.ok ? [] : published.errors).toEqual([]);
  return booted;
};

type Source = { steps: StepFlowDefinition['spec']['steps']; strategy: { id: string } };

const forkInto = async (booted: Awaited<ReturnType<typeof boot>>, source: Source) => {
  const recipe = {
    apiVersion: 'genai/v1',
    kind: 'StepFlow',
    metadata: { tenant: other, id: 'veileder-oppskrift', name: 'Veileder' },
    spec: {
      purpose: 'Søk, les og svar som veilederen',
      recipe: {
        title: { nb: 'Veileder', en: 'Guide' },
        summary: { nb: 'Som veilederen', en: 'Like the guide' },
      },
      steps: source.steps,
    },
  };
  return booted.send('/definitions', 'ola', { body: { definition: recipe, files: {} }, reason });
};

const recorder = () => {
  const seen: unknown[] = [];
  const strategy: Strategy<unknown> = {
    id: 'agent-loop',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (_ctx, _input, config) {
      seen.push(config);
      yield { type: 'kernel.result', data: [] };
    },
  };
  return { strategy, seen };
};

const ctxFor = (capability: string): InvocationContext =>
  ({
    principal: people.ola,
    tenant: other,
    capability: { id: capability, version: '1' },
    signal: new AbortController().signal,
    state: { checkpoint: async () => undefined },
  }) as unknown as InvocationContext;

const drain = async (strategy: Strategy<unknown>, ctx: InvocationContext, config: unknown) => {
  const input: Input = { data: { query: 'Hva er Altinn?' } };
  const events: unknown[] = [];
  for await (const event of strategy.run(ctx, input, config)) events.push(event);
  return events;
};

describe('an agent-loop service saved as a recipe', () => {
  it('an agent-loop service saved as a recipe runs with the same agent settings', async () => {
    const booted = await boot();
    const { platform, settings, send } = booted;
    expect(settings.setTenant(other, 'synthesis.maxTokens', 2000).ok).toBe(true);
    const source = await send(`/tenants/${other}/services/veileder/recipe-source`, 'ola');
    expect(source.status).toBe(200);
    expect((await forkInto(booted, (await source.json()) as Source)).status).toBe(201);

    const original = await platform.definitions.get('Service', other, 'veileder');
    const forked = {
      ...agentService(),
      metadata: { ...agentService().metadata, id: 'veileder-kopi' },
      spec: {
        ...agentService().spec,
        strategy: { id: 'step-flow', version: 1, config: { flow: 'veileder-oppskrift@1' } },
      },
    } as ServiceDefinition;
    const copied = await platform.definitions.publish(forked, 'ola', reason, {});
    expect(copied.ok ? [] : copied.errors).toEqual([]);
    const stored = await platform.definitions.get('Service', other, 'veileder-kopi');
    const configOf = (entry: typeof stored) =>
      toCapabilities(entry?.definition as ServiceDefinition, 1, entry?.files)[0]?.capability.config;

    const direct = recorder();
    await drain(
      withSettings(settings, direct.strategy),
      ctxFor(`${other}/veileder/default`),
      configOf(original),
    );
    const inFlow = recorder();
    const flow = await platform.definitions.get('StepFlow', other, 'veileder-oppskrift');
    await drain(
      withSettings(
        settings,
        createStepFlow({
          blocks: builtinBlocks(),
          flows: () => flow?.definition as StepFlowDefinition,
          agent: inFlow.strategy,
          agentSettings: agentStepSettings(settings),
        }),
      ),
      ctxFor(`${other}/veileder/default`),
      configOf(stored),
    );

    const resolved = (seen: unknown[]) => {
      const config = agentLoopRuntimeConfig.parse(seen[0]);
      return {
        strategy: config.strategy,
        model: config.model,
        knowledge: config.knowledge,
        tools: config.tools,
      };
    };
    expect(inFlow.seen).toHaveLength(1);
    expect(resolved(inFlow.seen)).toEqual(resolved(direct.seen));
    expect(resolved(direct.seen).strategy).toMatchObject({
      instructions: files['prompts/klarsprak.nb.md'],
      synthesisMaxTokens: 2000,
      synthesisTemperature: 0.3,
      budget: { searches: 3, reads: 5 },
      promptSections: { workflow: 'Søk bredt først, les så de beste treffene.' },
    });
  });

  it('saving a service as a recipe leaves the service on its own way of working', async () => {
    const booted = await boot();
    const source = await booted.send(`/tenants/${other}/services/veileder/recipe-source`, 'ola');
    await forkInto(booted, (await source.json()) as Source);

    const service = await booted.platform.definitions.get('Service', other, 'veileder');
    expect(service?.version).toBe(1);
    expect((service?.definition as ServiceDefinition).spec.strategy).toEqual({
      id: 'agent-loop',
      version: 1,
      config: agentSettings,
    });
  });

  it('only people who manage services in the organisation can read the recipe source', async () => {
    const { send } = await boot();

    expect((await send(`/tenants/${other}/services/veileder/recipe-source`, 'per')).status).toBe(
      403,
    );
    expect((await send(`/tenants/${other}/services/veileder/recipe-source`, 'ola')).status).toBe(
      200,
    );
  });

  it('another organisation cannot fork your service', async () => {
    const { send } = await boot();

    expect((await send(`/tenants/${other}/services/veileder/recipe-source`, 'siv')).status).toBe(
      404,
    );
    expect((await send(`/tenants/${third}/services/veileder/recipe-source`, 'siv')).status).toBe(
      404,
    );
  });

  it('a way of working with no steps to copy is refused with the reason', async () => {
    const { send, platform } = await boot();
    await platform.definitions.publish(testService('klarsprak', other), 'ola', reason, files);

    const refused = await send(`/tenants/${other}/services/klarsprak/recipe-source`, 'ola');

    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      errors: [
        { path: 'strategy.id', message: 'a single-call service cannot be saved as a technique' },
      ],
    });
  });
});

describe('built-in ways of working as Digdir recipes', () => {
  type Listed = {
    id: string;
    origin: string;
    from?: string;
    readOnly?: boolean;
    builtin?: { strategy: string };
    steps: unknown[];
  };
  const list = async (send: Awaited<ReturnType<typeof boot>>['send'], query = '') =>
    (
      (await (await send(`/tenants/${other}/step-flows/recipes${query}`, 'ola')).json()) as {
        recipes: Listed[];
      }
    ).recipes;

  it('Digdir recipes are listed and cannot be changed by an organisation', async () => {
    const { send } = await boot();

    const recipes = await list(send, '?builtin=true');
    const agent = recipes.find((r) => r.builtin?.strategy === 'agent-loop');
    expect(agent).toMatchObject({
      id: 'strategy.agent-loop',
      origin: 'shared',
      from: 'digdir',
      readOnly: true,
      steps: [{ block: 'agent@1', params: { agent: { maxIterations: 8 } } }],
    });
    expect(recipes.every((r) => r.from === 'digdir' && r.readOnly)).toBe(true);
    expect(recipes.map((r) => r.builtin?.strategy)).not.toContain('step-flow');

    const intoDigdir = await send('/definitions', 'ola', {
      body: {
        definition: {
          apiVersion: 'genai/v1',
          kind: 'StepFlow',
          metadata: { tenant: digdir, id: 'agent-loop', name: 'Endret' },
          spec: { purpose: 'Endret', steps: agent?.steps },
        },
        files: {},
      },
      reason,
    });
    expect(intoDigdir.status).toBe(403);
    const asBuiltinId = await send('/definitions', 'ola', {
      body: {
        definition: {
          apiVersion: 'genai/v1',
          kind: 'StepFlow',
          metadata: { tenant: other, id: 'strategy.agent-loop', name: 'Endret' },
          spec: { purpose: 'Endret', steps: agent?.steps },
        },
        files: {},
      },
      reason,
    });
    expect(asBuiltinId.status).toBe(422);
    expect(await list(send, '?builtin=true')).toEqual(recipes);
  });

  it('the recipe list leaves the built-in ways of working out unless asked', async () => {
    const { send } = await boot();

    expect(await list(send)).toEqual([]);
  });

  it('a built-in recipe has the phases of its strategy', async () => {
    const { send } = await boot();

    const recipes = (await (
      await send(`/tenants/${other}/step-flows/recipes?builtin=true`, 'ola')
    ).json()) as { recipes: (Listed & { phases: { id: string }[] })[] };
    const agent = recipes.recipes.find((r) => r.builtin?.strategy === 'agent-loop');

    expect(agent?.phases.map((p) => p.id)).toEqual(agentLoopPhases.map((p) => p.id));
  });

  it('a built-in recipe can be read by its version like any other', async () => {
    const { send } = await boot();

    const read = await send(
      `/tenants/${other}/step-flows/recipes/strategy.agent-loop/versions/1`,
      'ola',
    );

    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      recipe: { ref: 'strategy.agent-loop@1', from: 'digdir', readOnly: true },
    });
  });
});
