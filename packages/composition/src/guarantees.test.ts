import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  figuresOf,
  figuresPart,
  planFrom,
  planPart,
  textPart,
  type Event,
  type Figure,
  type Part,
  type Principal,
} from '@genai/contracts';
import {
  agentLoopStages,
  compileTechnique,
  stepFlowDefinition,
  type StepFlowDefinition,
} from '@genai/definitions';
import {
  chatShape,
  createGate,
  createKernel,
  KernelError,
  type Capability,
  type GateCall,
  type InvocationContext,
  type PortProvider,
  type Strategy,
} from '@genai/kernel';
import type { ChatRequest, ChatResult, ModelPort, ToolCall } from '@genai/port-model';
import { ToolRegistry } from '@genai/port-tools';
import {
  ablatableStages,
  createAgentLoop,
  evaluatorSystemPrompt,
  readEvaluatorSystemPrompt,
  smallTalkCheck,
  SOURCES_MIME,
  verdictSchemaName,
  type AgentRetrieval,
  type Chunk,
} from '@genai/strategy-agent-loop';
import { guardStrategy } from '@genai/guardrails';
import { builtinBlocks, createStepFlow, planLead } from '@genai/strategy-step-flow';
import { costMeter, guardedResult, heldBackBy, withGuarantees } from './guarantees.js';

const tenant = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant };
const now = () => new Date('2026-12-04T10:00:00Z');

const seeded = (id: string): StepFlowDefinition =>
  stepFlowDefinition.parse(
    parse(
      readFileSync(
        new URL(`../../../apps/api/config/local/techniques/${id}.yaml`, import.meta.url),
        'utf8',
      ),
    ),
  );

const flow = (doc: { id: string; technique?: unknown; steps: unknown[] }): StepFlowDefinition =>
  stepFlowDefinition.parse({
    apiVersion: 'genai/v1',
    kind: 'StepFlow',
    metadata: { tenant, id: doc.id },
    spec: {
      purpose: 'Test',
      ...(doc.technique ? { technique: doc.technique } : {}),
      steps: doc.steps,
    },
  });

const chunk = (n: number): Chunk => ({
  chunkId: `c${n}`,
  document: `d${n}`,
  position: 0,
  totalChunks: 4,
  title: `Rapport ${n}`,
  url: `https://kudos.dfo.no/d${n}`,
  content: `Innhold i chunk ${n}.`,
});

const retrieval = (): AgentRetrieval => {
  const store = new Map([1, 2, 3].map((n) => [`c${n}`, chunk(n)]));
  return {
    search: async () => ({
      chunks: [...store.values()].map(({ content: _c, ...summary }, i) => ({
        ...summary,
        rank: i + 1,
        score: 1 - i / 10,
      })),
    }),
    read: async (ids) => ids.flatMap((id) => (store.has(id) ? [store.get(id) as Chunk] : [])),
    readRange: async () => [],
    plan: async (query) => ({ queries: [query], userIntent: query }),
    rerank: async (_query, chunks) => chunks,
    reranks: true,
    filterFields: async () => [],
    facets: async () => ({}),
  };
};

const answer = (content: string, toolCalls: ToolCall[] = []): ChatResult => ({
  content,
  toolCalls,
  finishReason: toolCalls.length ? 'tool_calls' : 'stop',
  usage: { inputTokens: 10, outputTokens: 5, requests: 1 },
  servedModel: 'served',
});

const tool = (name: string, args: unknown, n: number): ToolCall => ({
  id: `call_${n}`,
  name,
  arguments: JSON.stringify(args),
});

const scriptedModels = () => {
  const seen: { model: string; request: ChatRequest }[] = [];
  let loop = 0;
  const reply = (request: ChatRequest): ChatResult => {
    const system = request.messages[0]?.content;
    if (request.tools) {
      loop += 1;
      if (loop === 1) return answer('', [tool('search', { queries: ['frist'] }, loop)]);
      if (loop === 2) return answer('', [tool('read_chunks', { chunk_ids: ['c1', 'c2'] }, loop)]);
      return answer('', [tool('generate_response', { query: 'frist' }, loop)]);
    }
    if (request.jsonSchema?.name === verdictSchemaName)
      return answer(JSON.stringify({ segments: [], gaps: [] }));
    if (system === smallTalkCheck) return answer('QUESTION');
    if (system === readEvaluatorSystemPrompt)
      return answer(
        JSON.stringify({
          status: 'support-found',
          scope_assessment: 'aligned',
          supported_claims: [],
          remaining_gaps: [],
          contradictions: [],
          next_action_hint: 'finalize',
          confidence: 0.9,
        }),
      );
    if (system === evaluatorSystemPrompt)
      return answer(
        JSON.stringify({
          status: 'sufficient',
          reasoning: 'ok',
          missing_info: [],
          contradiction_detected: false,
          suggested_strategy: 'finalize',
        }),
      );
    return answer('Fristen er 1. mars [1].');
  };
  const provider: PortProvider<ModelPort> = {
    open: (ref, ctx) => ({
      info: () => ({ id: ref.id, residency: 'norway', capabilities: ['tools'] }),
      chat: async (request) => {
        seen.push({ model: ref.id, request });
        const result = reply(request);
        await ctx.meter(result.usage, ref);
        return result;
      },
      chatStream: async function* (request) {
        seen.push({ model: ref.id, request });
        const result = reply(request);
        yield { kind: 'done' as const, result };
      },
    }),
  };
  return { provider, seen };
};

const descriptor = {
  id: 'ka',
  version: '1',
  tenant,
  title: 'KA',
  description: 'Svarer på spørsmål om offentlig økonomi.',
  input: {},
  interaction: ['unary' as const],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: true, riskClass: 'limited' as const, aiDisclosure: 'KI' },
};

const grants = [
  { port: 'model', ref: { kind: 'model', id: 'primary', tenant } },
  { port: 'model', ref: { kind: 'model', id: 'mini', tenant } },
];

const pricedModel = (costMicroNok: number) => {
  const gate = createGate();
  let calls = 0;
  const priced: PortProvider<ModelPort> = {
    open: (ref, ctx) => ({
      info: () => ({ id: ref.id, residency: 'norway', capabilities: [] }),
      chat: (request) =>
        gate.call(
          ctx,
          { port: 'model', operation: 'chat', model: ref, residency: 'norway', admission: 'open' },
          { shape: chatShape(), usage: (r: ChatResult) => r.usage },
          request,
          async () => {
            calls += 1;
            return { ...answer('Tekst'), usage: { inputTokens: 1, outputTokens: 1, costMicroNok } };
          },
        ),
      chatStream: async function* () {
        yield* [];
        throw new Error('not used');
      },
    }),
  };
  return { priced, calls: () => calls };
};

const kernelFor = (
  strategies: Strategy[],
  capability: Omit<Capability, 'descriptor' | 'grants'>,
  model: PortProvider,
) =>
  createKernel({
    strategies,
    capabilities: [{ descriptor, grants, ...capability }],
    ports: { model, tools: new ToolRegistry() },
    policy: { decide: async () => ({ allow: true }) },
  });

const invoke = async (kernel: ReturnType<typeof createKernel>, query = 'Når er fristen?') => {
  const started = await kernel.invoke(kari, 'ka', {
    data: { query, history: [] },
    parts: [textPart(query)],
  });
  const events: Event[] = [];
  const result = await started.result.catch((error: unknown) => error);
  for await (const e of started.events) events.push(e);
  return { result, events };
};

const liveCtx = () =>
  ({ tenant, signal: new AbortController().signal }) as unknown as InvocationContext;

const notices = (events: Event[]) =>
  events.filter((e) => e.type === 'kernel.notice').map((e) => e.data as Record<string, unknown>);

const stepFlowWith = (flows: StepFlowDefinition[], agent?: Strategy) => {
  const byRef = new Map(flows.map((f) => [`${f.metadata.id}@1`, f]));
  const lookup = (ref: string) => byRef.get(ref);
  const strategy = createStepFlow({
    blocks: builtinBlocks(),
    flows: lookup,
    ...(agent ? { agent: agent as Strategy<unknown> } : {}),
    now,
  }) as Strategy;
  return withGuarantees(strategy, { flows: lookup });
};

describe('technique runtime', () => {
  afterEach(() => vi.useRealTimers());

  it('the agent-loop stages the technique slots switch off are the stages agent-loop knows', () => {
    expect([...agentLoopStages]).toEqual([...ablatableStages]);
  });

  it('agent@2 with classic fills sends the same model requests as agent-loop', async () => {
    const kaSvar = seeded('ka-svar');
    const compiled = compileTechnique(kaSvar);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
    const loopConfig = compiled.value.agents.research;
    const model = { primary: 'primary', tenant };

    const direct = scriptedModels();
    const agentLoop = () => createAgentLoop({ retrieval: () => retrieval(), now }) as Strategy;
    await invoke(
      kernelFor(
        [agentLoop()],
        { strategy: { id: 'agent-loop', version: '1' }, config: { strategy: loopConfig, model } },
        direct.provider,
      ),
    );

    const viaTechnique = scriptedModels();
    const { result } = await invoke(
      kernelFor(
        [stepFlowWith([kaSvar], agentLoop())],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: { strategy: { flow: 'ka-svar@1', vars: {} }, model },
        },
        viaTechnique.provider,
      ),
    );

    expect(result).toEqual(expect.any(Array));
    expect(direct.seen.length).toBeGreaterThan(3);
    expect(viaTechnique.seen).toEqual(direct.seen);
  });

  it('a preset skips its off steps with a visible notice', async () => {
    const technique = flow({
      id: 'two-steps',
      technique: {
        purpose: 'write',
        presets: [
          { id: 'full', default: true },
          { id: 'quick', off: ['polish'] },
        ],
      },
      steps: [
        { id: 'draft', block: 'template@1', input: { text: 'Utkast' } },
        { id: 'polish', block: 'template@1', input: { text: 'Pusset' } },
      ],
    });
    const { result, events } = await invoke(
      kernelFor(
        [stepFlowWith([technique])],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: { strategy: { flow: 'two-steps@1', vars: {}, preset: 'quick' }, model: {} },
        },
        scriptedModels().provider,
      ),
    );
    const steps = notices(events).filter((n) => n.kind === 'step');
    expect(steps).toContainEqual({
      kind: 'step',
      step: 'polish',
      path: 'polish',
      status: 'skipped',
      reason: 'preset',
    });
    expect(steps.some((n) => n.step === 'polish' && n.status === 'started')).toBe(false);
    expect((result as Part[])[0]?.body).toEqual({ kind: 'json', json: { text: 'Utkast' } });
  });

  it('a plan turn is not withheld by citations@1', async () => {
    const sparring = seeded('sparring');
    for (const preset of sparring.spec.technique?.presets ?? []) delete preset.models;
    const drafted = answer(
      JSON.stringify({
        broad: true,
        questions: ['Hva sier Skatteetaten om KI?', 'Hva sier Nav om KI?'],
        types: ['Årsrapport'],
        bodies: ['Skatteetaten', 'Nav', 'Lånekassen'],
        years: [2023],
        format: 'table',
      }),
    );
    const planner: PortProvider<ModelPort> = {
      open: (ref, ctx) => ({
        info: () => ({ id: ref.id, residency: 'norway', capabilities: ['tools'] }),
        chat: async () => {
          await ctx.meter(drafted.usage, ref);
          return drafted;
        },
        chatStream: async function* () {
          yield { kind: 'done' as const, result: drafted };
        },
      }),
    };
    const { result, events } = await invoke(
      kernelFor(
        [stepFlowWith([sparring])],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: {
            strategy: { flow: 'sparring@1', vars: {} },
            model: { primary: 'primary', tenant },
          },
        },
        planner,
      ),
      'Hva sier årsrapportene 2023 for Skatteetaten, NAV og Lånekassen om KI?',
    );

    const parts = result as Part[];
    expect(planFrom(parts)?.questions).toHaveLength(2);
    expect(parts.find((p) => p.mime === 'text/plain')?.body).toEqual({
      kind: 'text',
      text: planLead.nb,
    });
    expect(notices(events).filter((n) => n.kind === 'guarantee')).toEqual([]);
  });

  it('a sparring plan keeps its plan with the require-sources guardrail on', async () => {
    const sparring = seeded('sparring');
    for (const preset of sparring.spec.technique?.presets ?? []) delete preset.models;
    const drafted = answer(
      JSON.stringify({
        broad: true,
        questions: ['Hva sier Skatteetaten om KI?', 'Hva sier Nav om KI?'],
        types: ['Årsrapport'],
        bodies: ['Skatteetaten', 'Nav'],
        years: [2023],
        format: 'table',
      }),
    );
    const planner: PortProvider<ModelPort> = {
      open: (ref, ctx) => ({
        info: () => ({ id: ref.id, residency: 'norway', capabilities: ['tools'] }),
        chat: async () => {
          await ctx.meter(drafted.usage, ref);
          return drafted;
        },
        chatStream: async function* () {
          yield { kind: 'done' as const, result: drafted };
        },
      }),
    };
    const lookup = (ref: string) => (ref === 'sparring@1' ? sparring : undefined);
    const guarded = withGuarantees(
      guardStrategy(createStepFlow({ blocks: builtinBlocks(), flows: lookup, now }) as Strategy),
      { flows: lookup },
    );
    const { result } = await invoke(
      kernelFor(
        [guarded],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: {
            strategy: { flow: 'sparring@1', vars: {} },
            model: { primary: 'primary', tenant },
            guardrails: { 'require-sources': true },
          },
        },
        planner,
      ),
      'Hva sier årsrapportene 2023 for Skatteetaten og NAV om KI?',
    );

    const parts = result as Part[];
    expect(planFrom(parts)?.questions).toHaveLength(2);
    expect(parts.find((p) => p.mime === 'text/plain')?.body).toEqual({
      kind: 'text',
      text: planLead.nb,
    });
  });

  it('a technique run cannot exceed the seconds of its preset budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const technique = flow({
      id: 'slow',
      technique: { purpose: 'write', presets: [{ id: 'kort', budget: { seconds: 10 } }] },
      steps: [{ id: 'write', block: 'model@1', input: { prompt: 'Skriv' } }],
    });
    const hanging: PortProvider<ModelPort> = {
      open: (ref, ctx) => ({
        info: () => ({ id: ref.id, residency: 'norway', capabilities: [] }),
        chat: () =>
          new Promise((_, reject) =>
            ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
        chatStream: async function* () {
          yield* [];
          throw new Error('not used');
        },
      }),
    };
    const kernel = kernelFor(
      [stepFlowWith([technique])],
      {
        strategy: { id: 'step-flow', version: '1' },
        config: { strategy: { flow: 'slow@1', vars: {} }, model: { primary: 'primary', tenant } },
      },
      hanging,
    );
    const started = await kernel.invoke(kari, 'ka', { parts: [textPart('Hei')] });
    const outcome = started.result.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_001);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/10 seconds/);
  });

  it('a technique run cannot spend more kroner than its preset budget', async () => {
    const technique = flow({
      id: 'costly',
      technique: { purpose: 'write', presets: [{ id: 'billig', budget: { kr: 1 } }] },
      steps: [
        { id: 'one', block: 'model@1', input: { prompt: 'En' } },
        { id: 'two', block: 'model@1', input: { prompt: 'To' }, onError: 'skip' },
        { id: 'three', block: 'model@1', input: { prompt: 'Tre' }, onError: 'skip' },
      ],
    });
    const { priced, calls } = pricedModel(600_000);
    const { result } = await invoke(
      kernelFor(
        [stepFlowWith([technique])],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: {
            strategy: { flow: 'costly@1', vars: {} },
            model: { primary: 'primary', tenant },
          },
        },
        priced,
      ),
    );
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(/1 kr/);
    expect(calls()).toBe(2);
  });

  it('a covered repeat stops its rounds before they would pass the preset kroner budget', async () => {
    const technique = flow({
      id: 'rounds',
      technique: { purpose: 'answer', presets: [{ id: 'standard', budget: { kr: 2 } }] },
      steps: [
        {
          id: 'reflect',
          repeat: {
            max: 5,
            until: { covered: 'vars.questions', sources: 'find.text' },
            steps: [{ id: 'find', block: 'model@1', input: { prompt: 'Finn' } }],
          },
        },
      ],
    });
    const { priced, calls } = pricedModel(600_000);
    const { result } = await invoke(
      kernelFor(
        [stepFlowWith([technique])],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: {
            strategy: { flow: 'rounds@1', vars: { questions: ['Hvilke anbefalinger gis?'] } },
            model: { primary: 'primary', tenant },
          },
        },
        priced,
      ),
    );
    expect(result).not.toBeInstanceOf(Error);
    expect(calls()).toBe(3);
  });

  it('the kroner meter reserves each call in flight, so parallel calls cannot overshoot the cap', () => {
    const meter = costMeter(1, {
      cheap: { chat: { 'input-token': 0.00001, 'output-token': 0.0002 } },
    });
    const body = { messages: [{ role: 'user', content: 'Les dokumentet.' }], maxTokens: 1000 };
    const calls: GateCall[] = [0, 1, 2, 3, 4].map(() => ({
      port: 'model',
      operation: 'chat',
      model: 'cheap',
    }));

    for (const call of calls.slice(0, 4)) meter.request?.(call, body);
    expect(() => meter.request?.(calls[4] as GateCall, body)).toThrow(/1 kr/);
    expect(meter.overspent()).toBe(true);
    expect(meter.spentMicroNok() + meter.heldMicroNok()).toBeLessThanOrEqual(1_000_000);
  });

  it('the kroner left in a run leaves out what calls in flight hold', () => {
    const meter = costMeter(1, {
      cheap: { chat: { 'input-token': 0.00001, 'output-token': 0.0002 } },
    });
    const body = { messages: [{ role: 'user', content: 'Les dokumentet.' }], maxTokens: 1000 };
    const call: GateCall = { port: 'model', operation: 'chat', model: 'cheap' };

    expect(costMeter(undefined).leftMicroNok()).toBeUndefined();
    meter.request?.(call, body);
    expect(meter.leftMicroNok()).toBe(1_000_000 - meter.heldMicroNok());
    expect(meter.heldMicroNok()).toBeGreaterThan(0);
  });

  it('the kroner meter frees a reservation when the call ends, keeping what it really cost', () => {
    const meter = costMeter(1, {
      cheap: { chat: { 'input-token': 0.00001, 'output-token': 0.0002 } },
    });
    const body = { messages: [{ role: 'user', content: 'Les dokumentet.' }], maxTokens: 1000 };
    const [done, failed, next] = [0, 1, 2].map(() => ({
      port: 'model',
      operation: 'chat',
      model: 'cheap',
    })) as [GateCall, GateCall, GateCall];

    meter.request?.(done, body);
    meter.request?.(failed, body);
    meter.result?.(done, { usage: { inputTokens: 100, outputTokens: 100 } });
    meter.failed?.(failed);

    expect(meter.heldMicroNok()).toBe(0);
    expect(meter.spentMicroNok()).toBe(21_000);
    expect(() => meter.request?.(next, body)).not.toThrow();
    expect(meter.overspent()).toBe(false);
  });

  it('a preset residency narrower than the model refuses the model call', async () => {
    const technique = flow({
      id: 'local',
      technique: { purpose: 'write', presets: [{ id: 'norge', residency: 'norway' }] },
      steps: [{ id: 'write', block: 'model@1', input: { prompt: 'Skriv' } }],
    });
    const gate = createGate();
    const global: PortProvider<ModelPort> = {
      open: (ref, ctx) => ({
        info: () => ({ id: ref.id, residency: 'global', capabilities: [] }),
        chat: (request) =>
          gate.call(
            ctx,
            {
              port: 'model',
              operation: 'chat',
              model: ref,
              residency: 'global',
              admission: 'open',
            },
            { shape: chatShape(), usage: (r: ChatResult) => r.usage },
            request,
            async () => answer('Tekst'),
          ),
        chatStream: async function* () {
          yield* [];
          throw new Error('not used');
        },
      }),
    };
    const { result } = await invoke(
      kernelFor(
        [stepFlowWith([technique])],
        {
          strategy: { id: 'step-flow', version: '1' },
          config: {
            strategy: { flow: 'local@1', vars: {} },
            model: { primary: 'primary', tenant },
          },
        },
        global,
      ),
    );
    expect((result as Error).message).toMatch(/outside norway/);
  });

  it('withGuarantees is a no-op for a service without a technique', async () => {
    const inner: Strategy = {
      id: 'agent-loop',
      version: '1',
      requires: { kernel: 1, ports: [], features: [] },
      run: async function* () {
        yield* [];
      },
    };
    expect(withGuarantees(inner, { flows: () => undefined })).toBe(inner);

    const plain = flow({
      id: 'plain',
      steps: [{ id: 'say', block: 'template@1', input: { text: 'Hei' } }],
    });
    const seenCtx: InvocationContext[] = [];
    const seenConfig: unknown[] = [];
    const parts: Part[] = [
      textPart('Ukildet svar'),
      { mime: SOURCES_MIME, body: { kind: 'json', json: { sources: [{ chunkId: 'c1' }] } } },
    ];
    const recording: Strategy = {
      id: 'step-flow',
      version: '1',
      requires: { kernel: 1, ports: [], features: [] },
      run: async function* (ctx, _input, config) {
        seenCtx.push(ctx);
        seenConfig.push(config);
        yield { type: 'kernel.notice', data: { kind: 'step', step: 'say', status: 'started' } };
        yield { type: 'kernel.result', data: parts };
      },
    };
    const wrapped = withGuarantees(recording, { flows: () => plain });
    const ctx = liveCtx();
    const config = { strategy: { flow: 'plain@1' } };
    const events = [];
    for await (const e of wrapped.run(ctx, { parts: [] }, config)) events.push(e);
    expect(seenCtx[0]).toBe(ctx);
    expect(seenConfig[0]).toBe(config);
    expect(events).toEqual([
      { type: 'kernel.notice', data: { kind: 'step', step: 'say', status: 'started' } },
      { type: 'kernel.result', data: parts },
    ]);
    expect(events[1]?.data).toBe(parts);
  });
});

describe('guarantees on the final answer', () => {
  const technique = flow({
    id: 'answers',
    technique: { purpose: 'answer', presets: [{ id: 'standard' }] },
    steps: [{ id: 'say', block: 'template@1', input: { text: 'Hei' } }],
  });
  const compiled = compileTechnique(technique);
  if (!compiled.ok) throw new Error('the test technique does not compile');
  const bound = { technique: compiled.value, purpose: 'answer' };
  const sources = (ids: string[]): Part => ({
    mime: SOURCES_MIME,
    body: { kind: 'json', json: { sources: ids.map((chunkId) => ({ chunkId })) } },
  });

  it('a not-covered answer carries no sources', () => {
    const out = guardedResult(
      [
        {
          ...textPart('Kildene dekker ikke dette.'),
          meta: { noAnswer: true, citations: [{ index: 1, chunkId: 'c1' }] },
        },
        sources(['c1', 'c2']),
      ],
      bound,
    );
    expect(out.parts[0]?.meta).toEqual({ noAnswer: true });
    expect(out.parts[1]?.body).toEqual({ kind: 'json', json: { sources: [] } });
    expect(out.notices[0]?.data).toMatchObject({
      guarantee: 'not-covered-without-sources@1',
      removed: 2,
    });
  });

  it('an answer from sources that cites none of them is held back', () => {
    const out = guardedResult([textPart('Fristen er 1. mars.'), sources(['c1'])], bound);
    expect(out.parts).toEqual([
      textPart('Jeg fant ikke kilder som støtter et svar, så jeg svarer ikke på dette.'),
    ]);
    expect(out.notices[0]?.data).toMatchObject({ guarantee: 'citations@1', status: 'refused' });
  });

  it('an answer the citations guarantee would refuse counts as held back, a cited one does not', async () => {
    const heldBack = heldBackBy({ flows: () => technique });
    const ctx = { tenant } as unknown as InvocationContext;
    const config = { strategy: { flow: 'answers@1' } };

    expect(await heldBack(ctx, config, [textPart('Fristen er 1. mars.'), sources(['c1'])])).toBe(
      true,
    );
    expect(
      await heldBack(ctx, config, [
        {
          ...textPart('Fristen er 1. mars [1].'),
          meta: { citations: [{ index: 1, chunkId: 'c1' }] },
        },
        sources(['c1']),
      ]),
    ).toBe(false);
    expect(await heldBack(ctx, {}, [textPart('Fristen er 1. mars.')])).toBe(false);
  });

  it('a citation to a source the answer does not carry is removed', () => {
    const out = guardedResult(
      [
        {
          ...textPart('Fristen er 1. mars [1].'),
          meta: {
            citations: [
              { index: 1, chunkId: 'c1' },
              { index: 2, chunkId: 'c9' },
            ],
          },
        },
        sources(['c1']),
      ],
      bound,
    );
    expect(out.parts[0]?.meta).toEqual({ citations: [{ index: 1, chunkId: 'c1' }] });
  });

  const toolSource = (extra: Record<string, unknown> = {}): Part => ({
    mime: SOURCES_MIME,
    body: {
      kind: 'json',
      json: {
        sources: [
          {
            chunkId: 'tool:1',
            document: 'tool:1',
            title: 'state_organisation',
            tool: 'state_organisation',
            text: 'Digdir ligger under Digitaliseringsdepartementet.',
            ...extra,
          },
        ],
      },
    },
  });
  const toolAnswer = {
    ...textPart('Digdir ligger under Digitaliseringsdepartementet [1].'),
    meta: { citations: [{ index: 1, chunkId: 'tool:1' }] },
  };

  it('a tool-only answer is kept with a citable tool source', () => {
    const parts = [toolAnswer, toolSource()];

    expect(guardedResult(parts, bound)).toEqual({ parts, notices: [] });
  });

  it('an uncited factual answer is still refused when a tool ran', () => {
    const out = guardedResult(
      [textPart('Digdir ligger under Digitaliseringsdepartementet.'), sources([])],
      bound,
    );

    expect(out.parts).toEqual([
      textPart('Jeg fant ikke kilder som støtter et svar, så jeg svarer ikke på dette.'),
    ]);
    expect(out.notices[0]?.data).toMatchObject({ status: 'refused', reason: 'uncited' });
  });

  it('an answer held back after the agent read sources says it could not tie the answer to them, not that it found none', () => {
    const read: Part = {
      mime: SOURCES_MIME,
      body: { kind: 'json', json: { sources: [], excerptsRead: 7 } },
    };
    const out = guardedResult([textPart('Fristen er 1. mars.'), read], bound);

    expect(out.parts).toEqual([
      textPart(
        'Jeg fant kilder, men klarte ikke å knytte svaret til dem, så jeg holder det tilbake. Spør gjerne igjen.',
      ),
    ]);
    expect(out.notices[0]?.data).toMatchObject({ status: 'refused', reason: 'uncited' });
  });

  it('an answer held back when nothing was read still says no sources support an answer', () => {
    const out = guardedResult([textPart('Fristen er 1. mars.'), sources([])], bound);

    expect(out.parts).toEqual([
      textPart('Jeg fant ikke kilder som støtter et svar, så jeg svarer ikke på dette.'),
    ]);
  });

  it('an answer with no sources part is judged as one with no sources, not let through', () => {
    const out = guardedResult([textPart('Fristen er 1. mars.')], bound);

    expect(out.parts).toEqual([
      textPart('Jeg fant ikke kilder som støtter et svar, så jeg svarer ikke på dette.'),
    ]);
    expect(out.notices[0]?.data).toMatchObject({ guarantee: 'citations@1', status: 'refused' });
  });

  it('an answer without a sources part is judged the same as one with an empty sources part', () => {
    const plan: Part = {
      mime: 'application/vnd.genai.plan+json',
      body: {
        kind: 'json',
        json: {
          plan: {
            questions: ['Hva sier Nav om KI?'],
            scope: {},
            format: 'answer',
            depth: 'thorough',
          },
        },
      },
    };
    const lead = textPart('Forslag til plan. Endre den om du vil, og trykk Start.');
    const without = guardedResult([lead, plan], bound);
    const withEmpty = guardedResult([lead, sources([]), plan], bound);

    expect(without.notices).toEqual(withEmpty.notices);
    expect(without.parts.filter((p) => p.mime !== SOURCES_MIME)).toEqual(
      withEmpty.parts.filter((p) => p.mime !== SOURCES_MIME),
    );
  });

  it('a tool source that does not show what the tool returned cannot carry an answer', () => {
    const out = guardedResult([toolAnswer, toolSource({ text: ' ' })], bound);

    expect(out.notices[0]?.data).toMatchObject({ guarantee: 'citations@1', status: 'refused' });
  });

  it('small talk with no source gets the platform reply, never the model text', () => {
    const out = guardedResult(
      [
        { ...textPart('Hei! Statsbudsjettet er på 2000 milliarder.'), meta: { smallTalk: true } },
        sources([]),
      ],
      bound,
    );

    expect(out.parts).toEqual([textPart('Hva kan jeg hjelpe deg med?')]);
    expect(out.notices[0]?.data).toMatchObject({ status: 'refused', reason: 'small-talk' });
  });

  const figure = (
    origin: 'data' | 'extracted' | undefined,
    cites: Record<string, Record<string, string[]>>,
  ): Figure => ({
    title: { nb: 'Funn', en: 'Findings' },
    ...(origin ? { origin } : {}),
    table: {
      columns: [
        { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
        { key: 'goal', label: { nb: 'Mål', en: 'Goal' } },
        { key: 'result', label: { nb: 'Resultat', en: 'Result' } },
      ],
      rows: [{ document: 'Årsrapport', goal: 'Mer deling', result: '90' }],
      cites,
    },
    source: { cite: { nb: 'Kilde: 1 dokument.', en: 'Source: 1 document.' } },
  });
  const cited = (...figures: Figure[]): Part[] => [
    { ...textPart('Mer deling [1].'), meta: { citations: [{ index: 1, chunkId: 'c1' }] } },
    sources(['c1']),
    figuresPart(figures),
  ];

  it('a cell without a source that was read is emptied before the answer leaves the server', () => {
    const out = guardedResult(
      cited(figure('extracted', { '0': { goal: ['c1'], result: ['c9'] } })),
      bound,
    );
    const [kept] = figuresOf(out.parts);
    expect(kept?.table.rows[0]).toEqual({
      document: 'Årsrapport',
      goal: 'Mer deling',
      result: null,
    });
    expect(kept?.table.cites).toEqual({ '0': { goal: ['c1'] } });
    expect(out.notices[0]?.data).toMatchObject({
      guarantee: 'citations@1',
      status: 'enforced',
      cells: 1,
      figures: 0,
    });
  });

  it('an extracted figure with no supported cell is dropped', () => {
    const out = guardedResult(cited(figure('extracted', { '0': { goal: ['c7'] } })), bound);
    expect(figuresOf(out.parts)).toEqual([]);
    expect(out.notices[0]?.data).toMatchObject({ cells: 2, figures: 1 });
  });

  it('a question that needs sources is never answered without a search step', () => {
    const plan = planPart({
      questions: ['Hva sier Nav om KI?'],
      scope: {},
      format: 'answer',
      depth: 'thorough',
    });
    const unsearched = [
      [textPart('Nav bruker KI i saksbehandlingen.'), sources([])],
      [textPart('Nav bruker KI i saksbehandlingen.'), sources([]), plan],
      [textPart(planLead.nb), textPart('Nav bruker KI i saksbehandlingen.'), sources([]), plan],
    ];
    for (const parts of unsearched) {
      const out = guardedResult(parts, bound);
      expect(out.parts).toEqual([
        textPart('Jeg fant ikke kilder som støtter et svar, så jeg svarer ikke på dette.'),
      ]);
      expect(out.notices[0]?.data).toMatchObject({ guarantee: 'citations@1', status: 'refused' });
    }
  });

  it("withGuarantees leaves a tool's figure untouched", () => {
    const parts = cited(figure(undefined, {}), figure('data', {}));
    const out = guardedResult(parts, bound);
    expect(out.parts).toEqual(parts);
    expect(out.notices).toEqual([]);
  });

  it('a run whose step started and never said how it ended fails', async () => {
    const silent: Strategy = {
      id: 'step-flow',
      version: '1',
      requires: { kernel: 1, ports: [], features: [] },
      run: async function* () {
        yield {
          type: 'kernel.notice',
          data: { kind: 'step', step: 'say', path: 'say', status: 'started' },
        };
        yield { type: 'kernel.result', data: [textPart('Hei')] };
      },
    };
    const wrapped = withGuarantees(silent, { flows: () => technique });
    const run = async () => {
      const events = [];
      for await (const event of wrapped.run(
        liveCtx(),
        { parts: [] },
        {
          strategy: { flow: 'answers@1' },
        },
      ))
        events.push(event);
      return events;
    };
    await expect(run()).rejects.toBeInstanceOf(KernelError);
  });
});
