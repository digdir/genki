import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Event, Part, Principal } from '@genai/contracts';
import { serviceDefinition } from '@genai/definitions';
import { createKernel, type Capability, type PortProvider, type TurnSteering } from '@genai/kernel';
import type {
  Capability as ModelCapability,
  ChatRequest,
  ChatResult,
  ModelPort,
  ToolCall,
} from '@genai/port-model';
import { ToolRegistry } from '@genai/port-tools';
import {
  agentLoopConfig,
  createAgentLoop,
  evaluatorSystemPrompt,
  exhaustionNudge,
  readEvaluatorSystemPrompt,
  smallTalkCheck,
  SOURCES_MIME,
  verdictSchemaName,
  type AgentLoopOptions,
  type AgentLoopRuntimeConfig,
  type AgentRetrieval,
  type Chunk,
  type SourceRecord,
  serviceCardText,
} from './index.js';

export const localKaConfig = () => {
  const file = join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'apps',
    'api',
    'config',
    'local',
    'services',
    'kunnskapsassistenten.yaml',
  );
  const definition = serviceDefinition.parse(parseYaml(readFileSync(file, 'utf8')));
  return agentLoopConfig.parse(definition.spec.strategy.config);
};

export const kari: Principal = {
  kind: 'employee',
  issuer: 'test',
  subject: 'kari',
  tenant: '991825827',
};

export const result = (content: string, toolCalls: ToolCall[] = []): ChatResult => ({
  content,
  toolCalls,
  finishReason: toolCalls.length ? 'tool_calls' : 'stop',
  usage: { inputTokens: 10, outputTokens: 5, requests: 1 },
  servedModel: 'served',
});

let callId = 0;
export const call = (name: string, args: unknown): ToolCall => ({
  id: `call_${(callId += 1)}`,
  name,
  arguments: JSON.stringify(args),
});

export const section = (prompt: string, title: string) => {
  const start = prompt.indexOf(`${title}\n`);
  if (start < 0) return undefined;
  const rest = prompt.slice(start + title.length + 1);
  return rest.slice(0, rest.indexOf('\n\n') >= 0 ? rest.indexOf('\n\n') : undefined);
};

export const allSupported = (prompt: string) => {
  const plan = JSON.parse(section(prompt, 'Evidence plan JSON:') ?? '{"required_claims":[]}') as {
    required_claims: { claim_id: string }[];
  };
  const chunks = JSON.parse(section(prompt, 'Newly read chunks JSON:') ?? '[]') as {
    chunk_id: string;
  }[];
  return JSON.stringify({
    status: 'support-found',
    scope_assessment: 'aligned',
    supported_claims: plan.required_claims.map((c) => ({
      claim_id: c.claim_id,
      support: 'explicit',
      chunk_ids: chunks.map((x) => x.chunk_id),
    })),
    remaining_gaps: [],
    contradictions: [],
    next_action_hint: 'finalize',
    confidence: 0.9,
  });
};

export const readSignal = (status: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    status,
    scope_assessment: 'aligned',
    supported_claims: [],
    remaining_gaps: [
      { claim_id: 'answer-bearing-evidence', reason: 'not-addressed', critical: true },
    ],
    contradictions: [],
    next_action_hint: 'read-more',
    confidence: 0.8,
    ...extra,
  });

export const decision = (status: string, strategy: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    status,
    reasoning: `${status} by test`,
    missing_info: status === 'sufficient' ? [] : ['the requested figure'],
    contradiction_detected: false,
    suggested_strategy: strategy,
    ...extra,
  });

type Step = (request: ChatRequest, signal: AbortSignal) => ChatResult | Promise<ChatResult>;

export interface Script {
  loop: Step[];
  synth?: ((request: ChatRequest) => string | ChatResult)[];
  read?: ((
    prompt: string,
    signal: AbortSignal,
  ) => string | ChatResult | Promise<string | ChatResult>)[];
  sufficiency?: ((prompt: string) => string)[];
  smallTalk?: (message: string) => string;
  verify?: (request: ChatRequest) => string | ChatResult;
  final?: string | ChatResult | Step;
  deltas?: string[];
  failFirst?: Error;
  capabilities?: ModelCapability[];
}

export const models = (scripts: Record<string, Script>, stream = false) => {
  const seen: { model: string; kind: string; request: ChatRequest }[] = [];
  const counters = Object.fromEntries(
    Object.keys(scripts).map((k) => [k, { loop: 0, synth: 0, read: 0, sufficiency: 0 }]),
  );
  let failed = false;
  const provider: PortProvider<ModelPort> = {
    open: (ref, ctx) => {
      const script = scripts[ref.id];
      const n = counters[ref.id];
      if (!script || !n) throw new Error(`no model ${ref.id}`);
      const pick = <T>(list: T[] | undefined, key: 'synth' | 'read' | 'sufficiency') => {
        const item = list?.[n[key]] ?? list?.at(-1);
        n[key] += 1;
        return item;
      };
      const next = async (request: ChatRequest): Promise<ChatResult> => {
        if (script.failFirst && !failed) {
          failed = true;
          throw script.failFirst;
        }
        const system = request.messages[0]?.content;
        const user = request.messages[1]?.content ?? '';
        if (request.tools) {
          seen.push({ model: ref.id, kind: 'loop', request });
          const step = script.loop[n.loop] ?? script.loop.at(-1);
          n.loop += 1;
          if (!step) throw new Error('script ran out');
          return step(request, ctx.signal);
        }
        if (request.jsonSchema?.name === verdictSchemaName) {
          seen.push({ model: ref.id, kind: 'verifier', request });
          const verdict = script.verify?.(request) ?? '{}';
          return typeof verdict === 'string' ? result(verdict) : verdict;
        }
        if (system === readEvaluatorSystemPrompt) {
          seen.push({ model: ref.id, kind: 'read', request });
          const judged = await (pick(script.read, 'read') ?? allSupported)(user, ctx.signal);
          return typeof judged === 'string' ? result(judged) : judged;
        }
        if (system === smallTalkCheck) {
          seen.push({ model: ref.id, kind: 'small-talk', request });
          return result(script.smallTalk?.(user) ?? 'QUESTION');
        }
        if (system === evaluatorSystemPrompt) {
          seen.push({ model: ref.id, kind: 'sufficiency', request });
          return result(
            (pick(script.sufficiency, 'sufficiency') ?? (() => decision('sufficient', 'finalize')))(
              user,
            ),
          );
        }
        if (request.messages.at(-1)?.content === exhaustionNudge) {
          seen.push({ model: ref.id, kind: 'final', request });
          const final =
            typeof script.final === 'function'
              ? await script.final(request, ctx.signal)
              : (script.final ?? 'Beste svar ut fra det jeg fant.');
          return typeof final === 'string' ? result(final) : final;
        }
        seen.push({ model: ref.id, kind: 'synth', request });
        const synth = pick(script.synth, 'synth');
        const written = synth ? synth(request) : 'Svar [1].';
        return typeof written === 'string' ? result(written) : written;
      };
      return {
        info: () => ({
          id: ref.id,
          residency: 'norway',
          capabilities: script.capabilities ?? (stream ? ['stream', 'tools'] : ['tools']),
        }),
        chat: async (request) => {
          const r = await next(request);
          await ctx.meter(r.usage, ref);
          return r;
        },
        chatStream: async function* (request) {
          const r = await next(request);
          for (const text of request.tools ? [r.content] : (scripts[ref.id]?.deltas ?? [r.content]))
            yield { kind: 'delta' as const, text };
          yield { kind: 'done' as const, result: r };
        },
      };
    },
  };
  return { provider, seen };
};

export const chunk = (n: number, extra: Partial<Chunk> = {}): Chunk => ({
  chunkId: `c${n}`,
  document: `d${n}`,
  position: 0,
  totalChunks: 20,
  title: `Rapport ${n}`,
  url: `https://kudos.dfo.no/d${n}`,
  content: `Innhold i chunk ${n}.`,
  ...extra,
});

export const retrieval = (
  overrides: Partial<AgentRetrieval> = {},
  store = new Map([1, 2, 3, 4, 5].map((n) => [`c${n}`, chunk(n)])),
) => {
  const calls: { op: string; args: unknown }[] = [];
  const impl: AgentRetrieval = {
    search: async (queries, options) => {
      calls.push({ op: 'search', args: { queries, ...options } });
      return {
        chunks: [...store.values()].map(({ content: _c, ...summary }, i) => ({
          ...summary,
          rank: i + 1,
          score: 1 - i / 10,
        })),
        attribution: { phrase: 3, metadata: 1, content: 1 },
      };
    },
    read: async (ids) => {
      calls.push({ op: 'read', args: ids });
      return ids.flatMap((id) => (store.has(id) ? [store.get(id) as Chunk] : []));
    },
    readRange: async (doc, from, to) => {
      calls.push({ op: 'range', args: [doc, from, to] });
      return [...store.values()].filter(
        (c) => c.document === doc && (c.position ?? 0) >= from && (c.position ?? 0) <= to,
      );
    },
    plan: async (query) => {
      calls.push({ op: 'plan', args: query });
      return {
        queries: ['Hva sier tildelingsbrevet?', 'tildelingsbrev 2025', 'Digdir oppdrag'],
        userIntent: 'Hva sier tildelingsbrevet?',
      };
    },
    rerank: async (query, chunks) => {
      calls.push({ op: 'rerank', args: query });
      return [...chunks].reverse();
    },
    reranks: true,
    filterFields: async () => [{ field: 'orgs_short', type: 'string[]', valueType: 'string' }],
    facets: async (fields) =>
      Object.fromEntries(fields.map((f) => [f, [{ value: 'DIGDIR', count: 12 }]])),
    ...overrides,
  };
  return { impl, calls };
};

export const capability = (config: AgentLoopRuntimeConfig, tools: string[] = []): Capability => ({
  descriptor: {
    id: 'ka',
    version: '1',
    tenant: '991825827',
    title: 'KA',
    description: 'Svarer på spørsmål om offentlig økonomi.',
    input: {},
    interaction: ['unary', 'stream'],
    accepts: [],
    produces: [],
    emits: [],
    oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
  },
  strategy: { id: 'agent-loop', version: '1' },
  config,
  grants: [
    { port: 'model', ref: { kind: 'model', id: 'primary', tenant: '991825827' } },
    { port: 'model', ref: { kind: 'model', id: 'fallback', tenant: '991825827' } },
    ...tools.map((t) => ({ port: 'tools', ref: { kind: 'tool', id: t, tenant: '991825827' } })),
  ],
});

export const harnessCard = (searchable = true, forAnswer = false) =>
  serviceCardText(
    {
      name: 'KA',
      purpose: 'Svarer på spørsmål om offentlig økonomi.',
      searchable,
      sources: [],
      filterFields: searchable ? ['orgs_short'] : [],
      complete: true,
      languages: [],
      filtered: false,
      today: new Date('2026-10-06T10:00:00Z'),
    },
    forAnswer,
  );

export const baseConfig: AgentLoopRuntimeConfig = {
  strategy: { budget: { searches: 4, reads: 6, readChars: 12000 } },
  model: { primary: 'primary', fallback: 'fallback', tenant: '991825827' },
};

// For a test of something else that answers without searching: the search rule is on by default (#1652).
export const searchRuleOff: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, noToolCallRetry: false },
};

export const run = async (opts: {
  scripts: Record<string, Script>;
  retrieval?: AgentRetrieval;
  withoutDataset?: boolean;
  config?: AgentLoopRuntimeConfig;
  stream?: boolean;
  registry?: ToolRegistry;
  tools?: string[];
  question?: string;
  history?: { role: 'user' | 'assistant'; text: string }[];
  overrides?: Record<string, unknown>;
  data?: Record<string, unknown>;
  steering?: TurnSteering;
  parts?: Part[];
  now?: () => Date;
  loopOptions?: AgentLoopOptions;
  environment?: string;
}) => {
  const r = opts.retrieval ?? retrieval().impl;
  const requests: unknown[] = [];
  const { provider, seen } = models(opts.scripts, opts.stream);
  const kernel = createKernel({
    strategies: [
      createAgentLoop(
        opts.loopOptions ?? {
          retrieval: (_ctx, _config, request) => {
            requests.push(request);
            return opts.withoutDataset ? undefined : r;
          },
          now: opts.now ?? (() => new Date('2026-10-06T10:00:00Z')),
        },
      ),
    ],
    capabilities: [capability(opts.config ?? baseConfig, opts.tools)],
    ports: { model: provider, tools: opts.registry ?? new ToolRegistry() },
    policy: { decide: async () => ({ allow: true }) },
  });
  const started = await kernel.invoke(
    kari,
    'ka',
    {
      data: {
        query: opts.question ?? 'Hva sier tildelingsbrevet til Digdir for 2025?',
        history: opts.history ?? [],
        ...(opts.overrides ? { overrides: opts.overrides } : {}),
        ...opts.data,
      },
      ...(opts.parts ? { parts: opts.parts } : {}),
    },
    {
      ...(opts.environment ? { environment: opts.environment } : {}),
      ...(opts.steering ? { steering: opts.steering } : {}),
    },
  );
  const events: Event[] = [];
  for await (const e of started.events) events.push(e);
  const audit: Event[] = [];
  for await (const e of await kernel.events(kari, started.task, { audience: 'audit' }))
    audit.push(e);
  const parts = await started.result.catch(() => undefined);
  const task = await kernel.task(kari, started.task);
  const answer = parts?.find((p) => p.mime === 'text/plain');
  const body = (
    parts?.find((p) => p.mime === SOURCES_MIME)?.body as
      | {
          json: {
            sources: SourceRecord[];
            clarification?: unknown;
            filtersApplied?: unknown[];
            insufficient?: boolean;
            executionMetadata?: Record<string, unknown>;
          };
        }
      | undefined
  )?.json;
  const loops = seen.filter((s) => s.kind === 'loop').map((s) => s.request);
  return {
    events,
    parts: parts ?? [],
    audit,
    requests,
    task,
    seen,
    loops,
    sources: body?.sources ?? [],
    clarification: body?.clarification,
    filtersApplied: body?.filtersApplied,
    insufficient: body?.insufficient,
    executionMetadata: body?.executionMetadata,
    text: answer?.body.kind === 'text' ? answer.body.text : undefined,
    meta: answer?.meta,
    notices: events
      .filter((e) => e.type === 'kernel.notice')
      .map((e) => e.data as Record<string, unknown>),
  };
};

export const rawToolMessages = (request: ChatRequest | undefined) =>
  (request?.messages ?? []).flatMap((m) => (m.role === 'tool' ? [m.content] : []));

export const toolMessages = (request: ChatRequest | undefined) =>
  rawToolMessages(request).map((m) =>
    m
      .replace(/\n\nRemaining budget: [^\n]*$/, '')
      .replace(/\n\nTo use this result in the answer, cite it as \[T\d+\][^\n]*$/, ''),
  );

export const systemMessages = (request: ChatRequest | undefined) =>
  (request?.messages ?? []).slice(1).flatMap((m) => (m.role === 'system' ? [m.content] : []));
