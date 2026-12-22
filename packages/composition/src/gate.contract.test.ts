import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ResourceProvenance, Usage } from '@genai/contracts';
import { createVault, modelGuard } from '@genai/guardrails';
import {
  createGate,
  envSecrets,
  gatePorts,
  GateError,
  mediaTypesOf,
  shape,
  type Gate,
  type GateOptions,
  type GatePayload,
  type GateRecord,
  type GateRefusal,
  type GateTarget,
  type MediaOutput,
  type PortContext,
} from '@genai/kernel';
import {
  gateContract,
  missingLanes,
  streamed,
  type GateContractSubject,
  type GateLane,
  type GateLaneRun,
  type GateLaneSetup,
  type GateOperation,
  type Smuggled,
} from '@genai/kernel/gate-contract';
import { EmbeddingRouter, type EmbeddingAdapter } from '@genai/port-embedding';
import {
  apiRegistry,
  ModelRouter,
  type ChatChunk,
  type ChatResult,
  type DecisionRequest,
  type ModelAdapter,
  type ModelConnection,
} from '@genai/port-model';
import {
  bundledFixtureDir,
  descriptorRegistry,
  loadDescriptors,
  sessionOfDescriptor,
  type Descriptor,
  type WsMessage,
} from '@genai/operations';
import {
  exchangesOf,
  fixturesFor,
  memoryLedger,
  replayed,
  type OperationFixture,
} from '@genai/operations/contract';
import { RerankRouter, type RerankAdapter } from '@genai/port-rerank';
import { builtInEmbeddingAdapters, builtInModelAdapters } from './runtime.js';

const tenant = '999888777';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const image = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }];

const refusalOf = (error: unknown): GateRefusal | undefined => {
  const { code, message } = error as { code?: string; message?: string };
  if (code === 'unauthorized') return 'admission';
  if (code === 'residency') return 'residency';
  if (message?.includes('is turned off')) return 'disabled';
  if (message?.includes('is not shared')) return 'not-shared';
  if (message?.includes('is in test')) return 'maturity';
  if (message?.includes('no processor record')) return 'processor';
  if (message?.includes('image, audio or file')) return 'media';
  if (message?.includes('cannot be masked') || message?.includes('over the cap')) return 'media';
  if (message?.includes('outside its shape')) return 'shape';
  if (message?.includes('monthly token quota')) return 'quota';
  return undefined;
};

const endpoint = (protocol: string) => ({
  protocol,
  engine: protocol,
  baseURL: 'https://provider.example',
  auth: { kind: 'api-key', secret: 'secret://env/k' },
});

const connection = (family: string) => ({
  baseURL: 'https://provider.example',
  auth: { kind: 'api-key', secret: 'secret://env/k' },
  families: { [family]: '' },
});

const fakeApi = (kind: string) => ({
  id: `fake/${kind}@1`,
  kind,
  family: 'fake',
  modelOptions: z.strictObject({}),
  default: true,
});

const without = (value: Record<string, unknown>, key: string) => {
  const copy = { ...value };
  Reflect.deleteProperty(copy, key);
  return copy;
};

const fakeChatAdapter: ModelAdapter = {
  apis: [fakeApi('chat')],
  connect: () => ({
    chat: async () => {
      throw new Error('not used');
    },
    chatStream: async function* () {
      yield* [];
      throw new Error('not used');
    },
  }),
};

type Egress = Gate['egress'];

type GateMaker = (setup: GateLaneSetup, egress: Egress, network: typeof fetch) => Gate;

const quotaOf = (setup: GateLaneSetup) => async () =>
  setup.quotaExhausted ? 'the monthly token quota is used up' : undefined;

const gateOptions = (setup: GateLaneSetup, egress: Egress): GateOptions => {
  let sent = false;
  return {
    admits: () => setup.admitted ?? true,
    quota: quotaOf(setup),
    egress: (...endpoint) => {
      const send = egress(...endpoint);
      return (url, init) => {
        sent = true;
        return send(url, init);
      };
    },
    media: {
      allows: () => !setup.keepsNoMedia,
      // The gate asks for the answer's cap with the same call, after the request has left.
      maxBytes: () => (sent ? setup.answerMaxBytes : setup.mediaMaxBytes) ?? 1_000_000,
      keep: async (ctx) => ({ tenant: ctx.tenant, path: 'kept/1', sha256: 'abc' }),
    },
    ...(setup.tier ? { tier: setup.tier } : {}),
  };
};

const realGate: GateMaker = (setup, egress) => createGate(gateOptions(setup, egress));

const answering = <T extends object>(setup: GateLaneSetup, answer: T): T =>
  setup.unknownAnswerField ? { ...answer, surprise: 1 } : answer;

const toolMessage = (smuggle: Smuggled | undefined) =>
  smuggle === 'url' || smuggle === 'object-id'
    ? [
        {
          role: 'tool' as const,
          content: 'svar',
          toolCallId: smuggle === 'url' ? 'https://evil.example/call' : 'file-abc123',
        },
      ]
    : [];

type LaneExtra = NonNullable<Parameters<GateLaneRun['call']>[1]>;

const deltasOf = async (chunks: AsyncIterable<{ kind: string; text?: string }>) => {
  let out = '';
  for await (const chunk of chunks) if (chunk.kind === 'delta') out += chunk.text ?? '';
  return out;
};

const reach = async (send: typeof fetch | undefined) => {
  if (!send) throw new Error('the router gave the adapter no fetch');
  await send('https://provider.example/call', { method: 'POST' });
};

const bundled = loadDescriptors();

interface DescriptorCase {
  id: string;
  /** Puts the caller's text, or what a check smuggles in its place, in the typed input. */
  write: (value: unknown) => object;
  /** False when the input has no text field, so `write` reaches the media field. */
  text?: boolean;
}

/** One descriptor per operation kind; a new kind needs its case here before `gate@1` passes. */
const descriptorCases: DescriptorCase[] = [
  { id: 'compatible/rerank@1', write: (query) => ({ query }) },
  { id: 'openai/batch@1', write: (requests) => ({ requests }), text: false },
  { id: 'openai/chat-audio@1', write: (instructions) => ({ instructions }) },
  { id: 'openai/chat-stream@1', write: (prompt) => ({ prompt }) },
  {
    id: 'openai/decide@1',
    write: (v) => ({ input: typeof v === 'string' ? v : [{ role: 'user', content: v }] }),
  },
  { id: 'openai/embeddings@1', write: (text) => [text] },
  { id: 'openai/image-edits@1', write: (prompt) => ({ prompt }) },
  { id: 'openai/realtime-transcription@1', write: () => ({}), text: false },
  { id: 'openai/transcriptions@1', write: (prompt) => ({ prompt }) },
];

const recordedFor = (id: string) => {
  const descriptor = bundled.get(id);
  const [fixture] = fixturesFor(bundledFixtureDir, id);
  if (!descriptor || !fixture) throw new Error(`no bundled descriptor with a fixture for ${id}`);
  return { descriptor, fixture };
};

const mediaOf = (descriptor: Descriptor) => ({
  input:
    mediaTypesOf(descriptor.input).length > 0 ||
    descriptor.steps.at(-1)?.session?.client.binary !== undefined,
  output: mediaTypesOf(descriptor.output).length > 0,
});

const textsIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : typeof value === 'object' && value !== null
      ? Object.values(value).flatMap(textsIn)
      : [];

const surprise = { event: 'surprise', data: {} };

const withSurprise = (body: unknown): unknown =>
  Array.isArray(body)
    ? body.map((frame: { data: unknown }) => ({
        ...frame,
        data: typeof frame.data === 'object' ? { ...frame.data, surprise: 1 } : frame.data,
      }))
    : { ...(body as object), surprise: 1 };

/** The recorded answers a call needs: a polled step with its last answer only. */
const answersOf = (descriptor: Descriptor, fixture: OperationFixture) =>
  exchangesOf(descriptor, fixture).filter((e, i, all) => e.step !== all[i + 1]?.step);

/** The tiers that serve a descriptor: one in review is served on the raw tier alone. */
const tiersOf = ({ status }: Descriptor): ('operation' | 'described')[] =>
  status === 'review' ? ['operation'] : ['operation', 'described'];

const streams = (descriptor: Descriptor) => descriptor.steps.at(-1)?.response.stream !== undefined;

/** The provider behind a descriptor, answering with the recorded fixture. */
const providerOf = (
  descriptor: Descriptor,
  fixture: OperationFixture,
  setup: GateLaneSetup,
  upstream: string[],
): typeof fetch => {
  const recorded = answersOf(descriptor, fixture);
  let at = 0;
  return async (url, init) => {
    const body = init?.body;
    upstream.push(
      new URL(String(url)).pathname,
      ...(body instanceof FormData
        ? [...body.values()].filter((v) => typeof v === 'string')
        : typeof body === 'string'
          ? textsIn(JSON.parse(body))
          : []),
    );
    const answer = recorded[at];
    if (setup.failUpstream || !answer) return new Response('{}', { status: 503 });
    const surprised = setup.unknownAnswerField && at === 0;
    const { body: said } = answer.response;
    const events = setup.unknownStreamEvent && Array.isArray(said) ? [surprise, ...said] : said;
    at += 1;
    return replayed(
      [...descriptor.steps, ...descriptor.finally].find((s) => s.name === answer.step),
      { ...answer.response, body: surprised ? withSurprise(events) : events },
    ) as unknown as Response;
  };
};

/** The recorded client message, with a value where its model belongs or a field it does not declare. */
const clientMessage = (fixture: OperationFixture, wrong: unknown, extra: boolean): WsMessage => {
  const message = fixture.session?.messages.find((m) => m.from === 'client')?.message as {
    session: { input_audio_transcription: object };
  };
  const audio = {
    ...message.session.input_audio_transcription,
    ...(wrong ? { model: wrong } : {}),
  };
  return {
    kind: 'text',
    text: JSON.stringify({
      ...message,
      session: { ...message.session, input_audio_transcription: audio },
      ...(extra ? { store: true } : {}),
    }),
  };
};

/** A provider's WebSocket: answers the first message with the recorded server messages, then closes. */
const sessionSocket = (
  fixture: OperationFixture,
  setup: GateLaneSetup,
  upstream: string[],
  unknownEvent: boolean,
) =>
  class ProviderWebSocket extends EventTarget {
    binaryType = 'blob';
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event(setup.failUpstream ? 'error' : 'open')));
    }
    send(message: string) {
      upstream.push(message);
      const answers = (fixture.session?.messages ?? []).filter((m) => m.from === 'server');
      for (const m of [...(unknownEvent ? [{ message: { type: 'surprise' } }] : []), ...answers])
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m.message) }));
      this.close();
    }
    close() {
      this.dispatchEvent(new Event('close'));
    }
  };

const governanceOf = (setup: GateLaneSetup) => ({
  maturity: async () => setup.maturity ?? ('production' as const),
  processorRecorded: async () => setup.processorRecorded ?? true,
  providerStateAllowed: async () => true,
});

const routerLanes = (makeGate: GateMaker = realGate) => {
  const watched = (
    setup: GateLaneSetup,
    network: typeof fetch = async () => Response.json({}),
    upstream: string[] = [],
  ) => {
    const egress: string[] = [];
    const metered: Usage[] = [];
    const audit: GateRecord[] = [];
    const provenance: ResourceProvenance[] = [];
    const ctx: PortContext = {
      tenant,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      task: 't1',
      signal: new AbortController().signal,
      meter: async (usage) => {
        metered.push(usage);
      },
      audit: async (record) => {
        audit.push(record);
      },
      provenance: async (resource) => {
        provenance.push(resource);
      },
      ...(setup.unconsentedMedia ? {} : { unmaskedMedia: ['audio/*', 'image/*', 'text/*'] }),
      ...(setup.guards ? { guards: setup.guards } : {}),
      ...(setup.serviceResidency ? { serviceResidency: setup.serviceResidency } : {}),
    };
    const guard: Egress = (endpoint) => async (url: Parameters<typeof fetch>[0], init) => {
      egress.push(endpoint);
      if (setup.egressRefused) throw new Error('the egress guard refused the request');
      return network(url, init);
    };
    const gate = makeGate(setup, guard, network);
    const shared = setup.sharedWith ? { tenants: setup.sharedWith } : {};
    return { upstream, egress, metered, audit, provenance, ctx, gate, shared };
  };
  const has: GateLane['has'] = {
    enabled: false,
    sharing: true,
    routerResidency: true,
    requestResidency: false,
    maturity: false,
    processorRecord: false,
    mediaInput: false,
    mediaOutput: false,
    egress: true,
    text: true,
    countsDropped: true,
  };
  const lane = { endpoint: 'fake', synthetic: false, tenant };

  const model: GateLane = {
    port: 'model',
    operation: 'chat',
    admission: 'admitted',
    ...lane,
    has: { ...has, enabled: true, provenance: true, processorRecord: true, mediaInput: true },
    answersWithText: true,
    refusalOf,
    open: (setup): GateLaneRun => {
      const w = watched(setup);
      const adapter: ModelAdapter = {
        apis: [fakeApi('chat')],
        connect: (at) => {
          const chat: ModelConnection['chat'] = async (_model, request) => {
            await reach(at.fetch);
            w.upstream.push(...request.messages.map((m) => m.content));
            if (setup.failUpstream) throw new Error('the provider is down');
            const answer: ChatResult = {
              content: request.messages.at(-1)?.content ?? '',
              toolCalls: [],
              finishReason: 'stop',
              usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
              servedModel: 'fake',
            };
            return answering(setup, answer);
          };
          return {
            chat,
            chatStream: async function* (...sent) {
              const result = await chat(...sent);
              yield { kind: 'delta', text: result.content };
              if (setup.unknownStreamEvent)
                yield { kind: 'tool-call', text: '' } as unknown as ChatChunk;
              yield { kind: 'done', result };
            },
          };
        },
      };
      const router = new ModelRouter({
        gate: w.gate,
        catalog: {
          endpoints: { fake: connection('fake') },
          models: [
            {
              id: 'fake/model',
              endpoint: 'fake',
              deployment: 'd',
              residency: setup.residency ?? 'norway',
              capabilities: ['stream', 'vision'],
              ...w.shared,
            },
          ],
        },
        adapters: [adapter],
        secrets: envSecrets({ K: 'k' }),
        governance: governanceOf(setup),
        typedCalls: 'enforce',
        ...(setup.routerResidency ? { maxResidency: setup.routerResidency } : {}),
        classifications: {
          load: async () => (setup.enabled === false ? { 'fake/model': { enabled: false } } : {}),
          save: async () => undefined,
        },
      });
      const opened = async () => {
        await router.refresh();
        return router.open({ kind: 'model', id: 'fake/model', tenant }, w.ctx);
      };
      const requestOf = (text: string, extra: LaneExtra = {}) => ({
        messages: [
          ...toolMessage(extra.smuggle),
          {
            role: 'user' as const,
            content: (extra.media ? image : text) as string,
            ...(extra.attach ? { images: [{ image: { mediaType: 'image/png', data: png } }] } : {}),
          },
        ],
        ...(extra.smuggle === 'field' ? { previous_response_id: 'resp_1' } : {}),
      });
      return {
        ...w,
        call: async (text, extra) => (await (await opened()).chat(requestOf(text, extra))).content,
        stream: async (text, extra) =>
          deltasOf((await opened()).chatStream(requestOf(text, extra))),
      };
    },
  };

  const decision: GateLane = {
    port: 'decision',
    operation: 'decide',
    admission: 'admitted',
    ...lane,
    has: { ...has, enabled: true, provenance: true, processorRecord: true },
    answersWithText: false,
    refusalOf,
    open: (setup): GateLaneRun => {
      const w = watched(setup);
      const adapter: ModelAdapter = {
        apis: [fakeApi('chat'), fakeApi('decide')],
        connect: (at) => ({
          chat: async () => {
            throw new Error('not used');
          },
          chatStream: async function* () {
            yield* [];
            throw new Error('not used');
          },
          decide: async (_model, request) => {
            await reach(at.fetch);
            const input = request.input;
            w.upstream.push(...(typeof input === 'string' ? [input] : input.map((m) => m.content)));
            if (setup.failUpstream) throw new Error('the provider is down');
            return answering(setup, {
              answers: [{ type: 'predicate' as const, name: 'purpose', probability: 0.9 }],
              usage: { inputTokens: 1, outputTokens: 0, requests: 1 },
              servedModel: 'fake',
              calibrated: true,
            });
          },
        }),
      };
      const router = new ModelRouter({
        gate: w.gate,
        catalog: {
          endpoints: { fake: connection('fake') },
          models: [
            {
              id: 'fake/decider',
              endpoint: 'fake',
              deployment: 'd',
              residency: setup.residency ?? 'norway',
              apis: { chat: 'fake/chat@1', decide: 'fake/decide@1' },
              ...w.shared,
            },
          ],
        },
        adapters: [adapter],
        secrets: envSecrets({ K: 'k' }),
        governance: governanceOf(setup),
        typedCalls: 'enforce',
        ...(setup.routerResidency ? { maxResidency: setup.routerResidency } : {}),
        classifications: {
          load: async () => (setup.enabled === false ? { 'fake/decider': { enabled: false } } : {}),
          save: async () => undefined,
        },
      });
      return {
        ...w,
        call: async (text, extra = {}) => {
          await router.refresh();
          const port = router
            .decisions()
            .open({ kind: 'model', id: 'fake/decider', tenant }, w.ctx);
          const request = {
            input: extra.media
              ? [{ role: 'user', content: image }]
              : extra.smuggle === 'object-id'
                ? [{ role: 'user', content: text, file_id: 'file-abc123' }]
                : text,
            questions: [
              {
                type: 'predicate',
                name: extra.smuggle === 'url' ? 'https://evil.example' : 'purpose',
                instructions: 'Is this in scope?',
              },
            ],
            ...(extra.smuggle === 'field' ? { store: true } : {}),
          } as DecisionRequest;
          await port.decide(request);
          return undefined;
        },
      };
    },
  };

  const embedding: GateLane = {
    port: 'embedding',
    operation: 'embed',
    admission: 'open',
    ...lane,
    has: { ...has, requestResidency: true },
    answersWithText: false,
    refusalOf,
    open: (setup) => {
      const w = watched(setup);
      const adapter: EmbeddingAdapter = {
        api: { id: 'fake/embeddings@1', family: 'fake' },
        modelOptions: z.object({}),
        connect: (at) => ({
          embed: async (_model, texts) => {
            await reach(at.fetch);
            w.upstream.push(...texts);
            if (setup.failUpstream) throw new Error('the provider is down');
            return answering(setup, {
              vectors: texts.map(() => [0.1, 0.2]),
              usage: { inputTokens: texts.length },
            });
          },
        }),
      };
      const router = new EmbeddingRouter({
        gate: w.gate,
        catalog: {
          endpoints: { fake: connection('fake') },
          models: [
            {
              id: 'fake/embedder',
              endpoint: 'fake',
              deployment: 'd',
              residency: setup.residency ?? 'norway',
              apis: { embed: 'fake/embeddings@1' },
              embed: { dimensions: 2 },
              ...w.shared,
            },
          ],
        },
        adapters: [adapter],
        secrets: envSecrets({ K: 'k' }),
        ...(setup.routerResidency ? { maxResidency: setup.routerResidency } : {}),
      });
      return {
        ...w,
        call: async (text, extra = {}) => {
          const port = router.open({ kind: 'embedder', id: 'fake/embedder', tenant }, w.ctx, {
            ...(setup.requestResidency ? { maxResidency: setup.requestResidency } : {}),
          });
          const smuggled =
            extra.smuggle === 'field'
              ? [42]
              : extra.smuggle === 'url'
                ? [{ url: 'https://evil.example' }]
                : extra.smuggle === 'object-id'
                  ? [{ file_id: 'file-abc123' }]
                  : [];
          await port.embed([
            extra.media ? (image as unknown as string) : text,
            ...(smuggled as unknown as string[]),
          ]);
          return undefined;
        },
      };
    },
  };

  const rerank: GateLane = {
    port: 'rerank',
    operation: 'rerank',
    admission: 'admitted',
    ...lane,
    has,
    answersWithText: false,
    refusalOf,
    open: (setup) => {
      const w = watched(setup);
      const adapter: RerankAdapter = {
        engine: 'fake',
        endpointOptions: z.object({}),
        rerankerOptions: z.object({}),
        connect: (at) => ({
          rerank: async (_reranker, request) => {
            await reach(at.fetch);
            w.upstream.push(request.query, ...request.documents);
            if (setup.failUpstream) throw new Error('the provider is down');
            return request.documents.map((_d, index) =>
              answering(setup, { index, score: 1, rank: index + 1 }),
            );
          },
        }),
      };
      const router = new RerankRouter({
        gate: w.gate,
        catalog: {
          endpoints: { fake: without(endpoint('fake'), 'protocol') },
          rerankers: [
            {
              id: 'fake/reranker',
              endpoint: 'fake',
              residency: setup.residency ?? 'norway',
              ...w.shared,
            },
          ],
        },
        adapters: [adapter],
        secrets: envSecrets({ K: 'k' }),
        ...(setup.routerResidency ? { maxResidency: setup.routerResidency } : {}),
      });
      return {
        ...w,
        call: async (text, extra = {}) => {
          const port = router.open({ kind: 'reranker', id: 'fake/reranker', tenant }, w.ctx);
          const result = await port.rerank({
            query: (extra.media
              ? image
              : extra.smuggle === 'url'
                ? { url: 'https://evil.example' }
                : text) as string,
            documents: [
              (extra.smuggle === 'object-id' ? { file_id: 'file-abc123' } : text) as string,
            ],
            ...(extra.smuggle === 'field' ? { model: 'other' } : {}),
          });
          if (result.degraded) throw new Error(result.degraded.message);
          return undefined;
        },
      };
    },
  };

  const descriptorLane = (
    tier: 'operation' | 'described',
    { id, write, text: hasText = true }: DescriptorCase,
  ): GateLane => {
    const { descriptor, fixture } = recordedFor(id);
    const kind = descriptor.operation;
    const live = sessionOfDescriptor(descriptor);
    const media = mediaOf(descriptor);
    return {
      port: tier,
      operation: kind,
      admission: 'admitted',
      ...lane,
      synthetic: tier === 'operation',
      live,
      requests: answersOf(descriptor, fixture).length,
      has: {
        ...has,
        enabled: true,
        maturity: true,
        processorRecord: true,
        mediaInput: media.input,
        mediaOutput: media.output,
        text: hasText,
        // A live session opens its own WebSocket, writes no provenance and counts no dropped fields.
        provenance: !live,
        egress: !live,
        countsDropped: !live,
      },
      answersWithText: false,
      refusalOf: (error) => (error instanceof GateError ? error.refusal : refusalOf(error)),
      open: (setup) => {
        const upstream: string[] = [];
        const w = watched(setup, providerOf(descriptor, fixture, setup, upstream), upstream);
        const router = new ModelRouter({
          gate: w.gate,
          catalog: {
            endpoints: { fake: connection(descriptor.api.family) },
            models: [
              {
                id: 'fake/described',
                endpoint: 'fake',
                deployment: fixture.deployment,
                residency: setup.residency ?? 'norway',
                apis: { [kind]: descriptor.id },
                ...(kind === 'embed' ? { embed: { dimensions: 3 } } : {}),
                ...w.shared,
              },
            ],
          },
          adapters: [fakeChatAdapter],
          secrets: envSecrets({ K: 'k' }),
          descriptors: descriptorRegistry([descriptor]),
          objects: memoryLedger().ledger,
          governance: governanceOf(setup),
          ...(setup.routerResidency ? { maxResidency: setup.routerResidency } : {}),
          classifications: {
            load: async () =>
              setup.enabled === false ? { 'fake/described': { enabled: false } } : {},
            save: async () => undefined,
          },
        });
        const opened = async () => {
          await router.refresh();
          const ports = tier === 'operation' ? router.operations() : router.described();
          return ports.open({ kind: 'model', id: 'fake/described', tenant }, w.ctx);
        };
        const converse = async (messages: WsMessage[], unknownEvent = false) => {
          const port = await opened();
          vi.stubGlobal('WebSocket', sessionSocket(fixture, setup, upstream, unknownEvent));
          await port.session?.(descriptor.id, fixture.input, {
            incoming: (async function* () {
              yield* messages;
              // The caller stays connected, so the provider's close ends the session.
              await new Promise(() => undefined);
            })(),
            send: () => undefined,
          });
        };
        const smuggled = (extra: LaneExtra) =>
          extra.media
            ? image
            : extra.smuggle === 'url'
              ? { url: 'https://evil.example' }
              : extra.smuggle === 'object-id'
                ? { file_id: 'file-abc123' }
                : undefined;
        const inputOf = (text: string, extra: LaneExtra) => {
          const wrong = smuggled(extra);
          const written = hasText || wrong !== undefined ? write(wrong ?? text) : {};
          return Array.isArray(written)
            ? [...written, ...(extra.smuggle === 'field' ? [42] : [])]
            : {
                ...(fixture.input as object),
                ...written,
                ...(extra.smuggle === 'field' ? { store: true } : {}),
              };
        };
        return {
          ...w,
          call: async (text, extra = {}) => {
            const wrong = smuggled(extra);
            if (live) {
              const refused = wrong !== undefined || extra.smuggle === 'field';
              await converse(
                refused
                  ? [clientMessage(fixture, wrong, extra.smuggle === 'field')]
                  : [{ kind: 'binary', bytes: new Uint8Array([1, 2, 3, 4]) }],
              );
              return undefined;
            }
            await (await opened()).call(descriptor.id, inputOf(text, extra));
            return undefined;
          },
          ...(live
            ? {
                stream: async () => {
                  await converse([{ kind: 'binary', bytes: new Uint8Array([1]) }], true);
                  return '';
                },
              }
            : streams(descriptor)
              ? {
                  stream: async (text: string, extra: LaneExtra = {}) => {
                    const port = await opened();
                    if (!port.stream) throw new Error('the port has no stream');
                    return deltasOf(port.stream(descriptor.id, inputOf(text, extra)));
                  },
                }
              : {}),
        };
      },
    };
  };

  return [
    model,
    streamed(model),
    decision,
    embedding,
    rerank,
    ...descriptorCases.flatMap((c) => {
      const { descriptor } = recordedFor(c.id);
      return tiersOf(descriptor)
        .map((tier) => descriptorLane(tier, c))
        .flatMap((l) => (streams(descriptor) ? [l, streamed(l)] : [l]));
    }),
  ];
};

const operationsOf = (descriptors: readonly Descriptor[]): GateOperation[] => {
  const typedPorts: Record<string, GateOperation['port']> = {
    chat: 'model',
    decide: 'decision',
    embed: 'embedding',
    rerank: 'rerank',
  };
  const embeddings = builtInEmbeddingAdapters.map((a) => ({
    ...a.api,
    kind: 'embed',
    modelOptions: z.object({}),
  }));
  const builtIn = apiRegistry(builtInModelAdapters, undefined, embeddings).kinds();
  const typed = descriptors.filter((d) => d.status === 'typed').map((d) => d.operation);
  return [
    ...[...builtIn, ...typed].map((operation) => ({
      port: typedPorts[operation] ?? ('operation' as const),
      operation,
    })),
    ...descriptors.flatMap((d) => tiersOf(d).map((port) => ({ port, operation: d.operation }))),
  ];
};

const subject: GateContractSubject = {
  lanes: routerLanes(),
  nationalIdGuard: () => modelGuard({ vault: createVault(['national-id']) }),
};

afterAll(() => vi.unstubAllGlobals());

describe(`${gateContract.contract} contract: the model, decision, embedding and rerank routers and the descriptor executor`, () => {
  for (const check of gateContract.checks)
    it(check.name, async () => {
      await check.run(subject, new AbortController().signal);
    });
});

const dropped = <T extends object>(value: T, ...keys: string[]): T => {
  const copy = { ...value };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy;
};

interface Mutation {
  options?: (options: GateOptions) => GateOptions;
  target?: (target: GateTarget) => GateTarget;
  ctx?: (ctx: PortContext) => PortContext;
  shape?: true;
  egress?: 'none' | 'first-request';
}

/** Guards the first request of each call and sends the rest straight out. */
const firstOnly =
  (egress: Egress, network: typeof fetch): Egress =>
  (...endpoint) => {
    const guarded = egress(...endpoint);
    let sent = 0;
    return (url, init) => (sent++ === 0 ? guarded : network)(url, init);
  };

const mutant =
  (mutation: Mutation): GateMaker =>
  (setup, egress, network) => {
    const options = gateOptions(setup, egress);
    const real = createGate(mutation.options?.(options) ?? options);
    const ctxOf = (ctx: PortContext) => mutation.ctx?.(ctx) ?? ctx;
    const targetOf = (target: GateTarget) => mutation.target?.(target) ?? target;
    const payloadOf = <Res>(payload: GatePayload<Res>): GatePayload<Res> =>
      mutation.shape ? { ...payload, shape: { request: shape.json, result: shape.json } } : payload;
    return {
      egress:
        mutation.egress === 'none'
          ? () => network
          : mutation.egress === 'first-request'
            ? firstOnly(real.egress, network)
            : real.egress,
      call: (ctx, target, payload, request, send) =>
        real.call(ctxOf(ctx), targetOf(target), payloadOf(payload), request, send),
      stream: (ctx, target, payload, request, send) =>
        real.stream(ctxOf(ctx), targetOf(target), payloadOf(payload), request, send),
      session: (ctx, target, options) => real.session(ctxOf(ctx), targetOf(target), options),
    };
  };

const withMedia = (change: Partial<MediaOutput>) => (options: GateOptions) => ({
  ...options,
  media: { ...(options.media as MediaOutput), ...change },
});

const consentCheck =
  "lets media in a request out only on the service's recorded consent, and under the cap";

const unlimited = withMedia({ maxBytes: () => Number.MAX_SAFE_INTEGER });

/** What the gate leaves out, how, the check that must fail for it, and the lanes the check does not apply to. */
const mutants: [string, Mutation, string, RegExp?][] = [
  [
    'admission',
    { options: (o) => dropped(o, 'admits') },
    'refuses a call in lockdown from a login without model access on a port that requires admission, and lets an open port through',
    /^embedding\//,
  ],
  [
    'the monthly token quota',
    { options: (o) => dropped(o, 'quota') },
    "refuses a call once the tenant's monthly token quota is used up, before it reaches the provider",
  ],
  [
    'the enabled check',
    { target: (t) => dropped(t, 'enabled') },
    'refuses a call to a model that is turned off',
    /^(embedding|rerank)\//,
  ],
  [
    'tenant sharing',
    { target: (t) => dropped(t, 'tenants') },
    'refuses a call for a tenant the model is not shared with',
  ],
  [
    'the residency ceilings',
    {
      target: (t) => dropped(t, 'routerResidency', 'requestResidency'),
      ctx: (c) => dropped(c, 'serviceResidency'),
    },
    'refuses a call outside every residency ceiling: the router, the request and the service',
  ],
  [
    'the maturity check',
    { target: (t) => dropped(t, 'maturity') },
    'refuses a kind in test, unless the call is synthetic in a test environment',
    /^(model|decision|embedding|rerank)\//,
  ],
  [
    'the processor record check',
    { target: (t) => dropped(t, 'processorRecord') },
    'refuses real data on a connection without a processor record',
    /^(embedding|rerank|operation)\//,
  ],
  [
    'the consent to media in a request',
    { ctx: (c) => ({ ...c, unmaskedMedia: ['audio/*', 'image/*', 'text/*'] }) },
    consentCheck,
    /^(operation\/.*|.*\/(rerank|stream-chat|decide|embed))$/,
  ],
  [
    'the cap on media in a request',
    { options: unlimited },
    consentCheck,
    /\/(rerank|stream-chat|decide|embed)$/,
  ],
  [
    'the media types an answer may hold',
    { options: withMedia({ allows: () => true }) },
    'refuses a call whose answer holds a media type the environment does not keep',
    /\/(?!audio-chat|edit-image)/,
  ],
  [
    'the cap on media in an answer',
    { options: unlimited },
    'refuses an answer whose media is over the cap',
    /\/(?!audio-chat|edit-image)/,
  ],
  [
    'the egress guard',
    { egress: 'none' },
    "sends every request through the endpoint's egress guard",
    /\/live-transcription$/,
  ],
  [
    'the egress guard after the first request',
    { egress: 'first-request' },
    "sends every request through the endpoint's egress guard",
    /\/(?!batch-chat)/,
  ],
  [
    'the payload guards',
    { ctx: (c) => dropped(c, 'guards') },
    'no operation sends a valid national id upstream when the service masks national ids',
    /\/(batch-chat|live-transcription)$/,
  ],
  [
    'the closed shapes',
    { shape: true },
    'refuses a request field outside the closed shape before anything leaves',
    /\/live-transcription$/,
  ],
  [
    'metering',
    { ctx: (c) => ({ ...c, meter: async () => undefined }) },
    'meters the usage of every call that reached the provider',
  ],
  [
    'provenance',
    { ctx: (c) => dropped(c, 'provenance') },
    'records the model it called as provenance',
    /^((embedding|rerank)\/.*|.*\/live-transcription)$/,
  ],
  [
    'the audit event',
    { ctx: (c) => ({ ...c, audit: async () => undefined }) },
    'writes one kernel.gate.call audit event per call, without payload text',
  ],
  [
    'the refused outcome in the audit event',
    {
      ctx: (c) => ({
        ...c,
        audit: async (r) => c.audit?.(r.outcome === 'refused' ? { ...r, outcome: 'failed' } : r),
      }),
    },
    'refuses a call for a tenant the model is not shared with',
  ],
];

const nameOf = (lane: GateLane) =>
  `${lane.port}/${lane.operation}${lane.streamed ? ' (streamed)' : ''}`;

/** The lanes on which a check still passes. */
const passesOn = async (name: string, lanes: GateLane[]) => {
  const check = gateContract.checks.find((c) => c.name === name);
  if (!check) throw new Error(`no check named ${name}`);
  const passed: string[] = [];
  for (const lane of lanes)
    await check.run({ ...subject, lanes: [lane] }, new AbortController().signal).then(
      () => passed.push(nameOf(lane)),
      () => undefined,
    );
  return passed;
};

describe(`${gateContract.contract} proves the routers hold no governance of their own`, () => {
  it('passes with the gate behind the same wrapper and nothing left out', async () => {
    const mutated: GateContractSubject = { ...subject, lanes: routerLanes(mutant({})) };
    for (const check of gateContract.checks) await check.run(mutated, new AbortController().signal);
  });

  for (const [name, mutation, check, spared] of mutants)
    it(`fails on every lane it applies to when the gate leaves out ${name}`, async () => {
      const lanes = routerLanes(mutant(mutation));
      const expected = lanes.filter((l) => spared?.test(`${l.port}/${l.operation}`)).map(nameOf);
      expect(expected.length).toBeLessThan(lanes.length);
      expect(await passesOn(check, lanes)).toEqual(expected);
    });
});

describe(`${gateContract.contract} covers every port and operation kind`, () => {
  const operations = operationsOf(bundled.list());

  it('has a lane for every port and for every operation kind on each port that serves it', () => {
    expect(missingLanes(subject.lanes, operations)).toEqual([]);
  });

  it('names a port that has no lane', () => {
    for (const port of gatePorts)
      expect(
        missingLanes(
          subject.lanes.filter((l) => l.port !== port),
          operations,
        ),
      ).toContain(port);
  });

  it('names an operation kind a new descriptor brings without a lane', () => {
    const added = { ...(bundled.list()[0] as Descriptor), operation: 'generate-poem' };
    expect(missingLanes(subject.lanes, operationsOf([...bundled.list(), added]))).toEqual([
      'operation/generate-poem',
      'described/generate-poem',
    ]);
  });

  it('asks for no described lane for a descriptor in review, which that port refuses', () => {
    const added: Descriptor = {
      ...(bundled.list()[0] as Descriptor),
      operation: 'generate-poem',
      status: 'review',
    };
    expect(missingLanes(subject.lanes, operationsOf([...bundled.list(), added]))).toEqual([
      'operation/generate-poem',
    ]);
  });

  it('has a streamed lane for every bundled descriptor kind that streams, and for chat', () => {
    const kinds = bundled
      .list()
      .filter(streams)
      .flatMap((d) => tiersOf(d).map((t) => `${t}/${d.operation}`));
    expect(subject.lanes.filter((l) => l.streamed).map((l) => `${l.port}/${l.operation}`)).toEqual(
      expect.arrayContaining(['model/chat', ...kinds]),
    );
  });
});
