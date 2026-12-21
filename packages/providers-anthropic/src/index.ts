import {
  authenticatedFetch,
  billedFailure,
  byKind,
  errorFromStatus,
  ModelError,
  ProviderAbortError,
  ProviderHttpError,
  providerJson,
  providerStream,
  providerURL,
  rejectedParameter,
  shape,
  sseJson,
  unknownFields,
  type KnownFields,
  type ProviderCall,
  type ChatChunk,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type DeploymentConfig,
  type EndpointConfig,
  type FinishReason,
  type ModelAdapter,
  type ToolCall,
  type TunableParameter,
} from '@genai/port-model';
import { z } from 'zod';
import type {
  ContentBlock,
  ContentBlockParam,
  Message,
  MessageCreateParams,
  MessageParam,
  MessageStreamEvent,
  RefusalStopDetails,
  StopReason,
  ToolResultBlockParam,
} from './wire.js';

export const anthropicVersion = '2026-10-21';

const modelOptions = z.strictObject({
  defaultMaxTokens: z.number().int().positive().default(4096),
});
type ModelOptions = z.infer<typeof modelOptions>;

const finishReasons: Partial<Record<StopReason, FinishReason>> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  model_context_window_exceeded: 'length',
  tool_use: 'tool_calls',
  refusal: 'content_filter',
};

const stopDetailOf = (details: RefusalStopDetails | null | undefined) =>
  details?.category ? { stopDetail: { category: details.category } } : {};

const parseArguments = (raw: string): unknown => {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
};

const assistantContent = (m: Extract<ChatMessage, { role: 'assistant' }>): ContentBlockParam[] => {
  if (Array.isArray(m.continuation)) return m.continuation as ContentBlockParam[];
  return [
    ...(m.content ? [{ type: 'text' as const, text: escapeNoteTag(m.content) }] : []),
    ...(m.toolCalls ?? []).map((c) => ({
      type: 'tool_use' as const,
      id: c.id,
      name: c.name,
      input: parseArguments(c.arguments),
    })),
  ];
};

/** Ends a cache prefix: the provider caches everything up to and including the marked block. */
const cacheMark = { type: 'ephemeral' } as const;

const withCacheMark = (message: MessageParam): MessageParam => {
  const { content } = message;
  if (typeof content === 'string')
    return content
      ? { ...message, content: [{ type: 'text', text: content, cache_control: cacheMark }] }
      : message;
  // Thinking blocks and empty text cannot carry a cache mark.
  const at = content.findLastIndex(
    (b) =>
      b.type !== 'thinking' && b.type !== 'redacted_thinking' && !(b.type === 'text' && !b.text),
  );
  if (at < 0) return message;
  return {
    ...message,
    content: content.map((b, i) => (i === at ? { ...b, cache_control: cacheMark } : b)),
  } as MessageParam;
};

// Only the platform's own notes may open or close the tag, so it is escaped in every other text.
const notePattern = /<(?=\/?platform_instruction)/gi;
const escapeNoteTag = (text: string) => text.replace(notePattern, '&lt;');

const platformInstruction = (text: string) =>
  `<platform_instruction>\n${escapeNoteTag(text)}\n</platform_instruction>`;

const toAnthropic = (messages: ChatMessage[]) => {
  // Only leading system messages make the system prompt; a later one is a tagged note in place.
  const leading = messages.findIndex((m) => m.role !== 'system');
  const head = leading < 0 ? messages : messages.slice(0, leading);
  const system = head.flatMap((m) => (m.role === 'system' ? [m.content] : [])).join('\n\n');
  const out: MessageParam[] = [];
  const notes = new WeakSet<ContentBlockParam>();
  for (const m of messages.slice(head.length)) {
    if (m.role === 'system') {
      const last = out.at(-1);
      const note = { type: 'text' as const, text: platformInstruction(m.content) };
      notes.add(note);
      if (last?.role === 'user')
        last.content = [
          ...(typeof last.content === 'string'
            ? [{ type: 'text' as const, text: last.content }]
            : last.content),
          note,
        ];
      else out.push({ role: 'user', content: [note] });
      continue;
    }
    if (m.role === 'assistant') {
      // The API refuses empty content on any message but a last assistant one.
      const content = assistantContent(m);
      if (content.length) out.push({ role: 'assistant', content });
    } else if (m.role !== 'tool') {
      if (m.images?.length)
        throw new ModelError('unsupported', 'this adapter sends no images to the model');
      out.push({ role: 'user', content: escapeNoteTag(m.content) });
    } else {
      const result: ToolResultBlockParam = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: escapeNoteTag(m.content),
      };
      const last = out.at(-1);
      const turn =
        last?.role === 'user' && Array.isArray(last.content)
          ? (last.content as ContentBlockParam[])
          : undefined;
      // A turn's tool results go ahead of any note given while they came in.
      if (turn?.every((b) => b.type === 'tool_result' || notes.has(b))) {
        const at = turn.findIndex((b) => b.type !== 'tool_result');
        turn.splice(at < 0 ? turn.length : at, 0, result);
      } else out.push({ role: 'user', content: [result] });
    }
  }
  return { system, messages: out };
};

const params = (
  model: DeploymentConfig<ModelOptions>,
  request: ChatRequest,
  omitTemperature = false,
): MessageCreateParams => {
  const { system, messages } = toAnthropic(request.messages);
  const outputConfig = {
    ...(request.reasoning ? { effort: request.reasoning } : {}),
    ...(request.jsonSchema
      ? { format: { type: 'json_schema' as const, schema: request.jsonSchema.schema } }
      : {}),
  };
  const last = messages.at(-1);
  const tools = request.tools ?? [];
  return {
    model: model.deployment,
    max_tokens: request.maxTokens ?? model.options.defaultMaxTokens,
    // Tools, system prompt and the conversation so far are the cached prefix the next turn reads.
    messages: last ? [...messages.slice(0, -1), withCacheMark(last)] : messages,
    ...(system
      ? { system: [{ type: 'text' as const, text: system, cache_control: cacheMark }] }
      : {}),
    ...(request.temperature === undefined || omitTemperature
      ? {}
      : { temperature: request.temperature }),
    ...(request.reasoning ? { thinking: { type: 'adaptive' as const } } : {}),
    ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
    ...(tools.length
      ? {
          tools: tools.map((t, i) => ({
            name: t.name,
            description: t.description,
            input_schema: { type: 'object' as const, ...t.parameters },
            ...(i === tools.length - 1 ? { cache_control: cacheMark } : {}),
          })),
        }
      : {}),
  };
};

const inputTokens = (u: {
  input_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}) => u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

const cached = (u: {
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}) => ({
  ...(u.cache_read_input_tokens ? { cachedInputTokens: u.cache_read_input_tokens } : {}),
  ...(u.cache_creation_input_tokens ? { cacheWriteTokens: u.cache_creation_input_tokens } : {}),
});

const usageOf = (u: Message['usage']): ChatResult['usage'] => ({
  inputTokens: inputTokens(u),
  outputTokens: u.output_tokens,
  ...cached(u),
  requests: 1,
});

/** The tokens an answer says were billed, read before anything else in it can fail. */
const billedTokens = (u: Partial<Message['usage']> | undefined) =>
  typeof u?.input_tokens === 'number' && typeof u.output_tokens === 'number'
    ? usageOf(u as Message['usage'])
    : undefined;

const toolResult = { tool_use_id: true, content: true, caller: true } as const;

/** A content block's documented fields by kind, as the Anthropic SDK's types list them. */
const blockFields: KnownFields = byKind('type', {
  text: { text: true, citations: true },
  thinking: { thinking: true, signature: true },
  redacted_thinking: { data: true },
  tool_use: { id: true, name: true, input: true, caller: true, toolset_name: true },
  server_tool_use: { id: true, name: true, input: true, caller: true },
  web_search_tool_result: toolResult,
  web_fetch_tool_result: toolResult,
  code_execution_tool_result: toolResult,
  bash_code_execution_tool_result: toolResult,
  text_editor_code_execution_tool_result: toolResult,
  tool_search_tool_result: toolResult,
  container_upload: { file_id: true },
});

const usageFields = {
  input_tokens: true,
  output_tokens: true,
  cache_creation_input_tokens: true,
  cache_read_input_tokens: true,
  output_tokens_details: true,
  server_tool_use: true,
} as const;

/** A message's documented fields; the others are counted as dropped, as a descriptor counts them. */
const messageFields: KnownFields = {
  id: true,
  type: true,
  role: true,
  model: true,
  content: [blockFields],
  stop_reason: true,
  stop_sequence: true,
  stop_details: true,
  container: true,
  diagnostics: true,
  usage: {
    ...usageFields,
    cache_creation: true,
    inference_geo: true,
    service_tier: true,
    speed: true,
  },
};

/** The stream events, with their documented fields; `ping` and `error` carry nothing the adapter reads. */
const eventFields: Record<string, KnownFields> = {
  message_start: { type: true, message: messageFields },
  content_block_start: { type: true, index: true, content_block: blockFields },
  content_block_delta: {
    type: true,
    index: true,
    delta: byKind('type', {
      text_delta: { text: true },
      input_json_delta: { partial_json: true },
      citations_delta: { citation: true },
      thinking_delta: { thinking: true },
      signature_delta: { signature: true },
    }),
  },
  content_block_stop: { type: true, index: true },
  message_delta: {
    type: true,
    delta: { stop_reason: true, stop_sequence: true, stop_details: true, container: true },
    usage: usageFields,
  },
  message_stop: { type: true },
};

const hasThinking = (blocks: { type: string }[]) =>
  blocks.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking');

const replayBlock = (b: ContentBlock): ContentBlockParam[] => {
  if (b.type === 'text') return [{ type: 'text', text: b.text }];
  if (b.type === 'tool_use') return [{ type: 'tool_use', id: b.id, name: b.name, input: b.input }];
  if (b.type === 'thinking')
    return [{ type: 'thinking', thinking: b.thinking, signature: b.signature }];
  if (b.type === 'redacted_thinking') return [{ type: 'redacted_thinking', data: b.data }];
  return [];
};

const fromContent = (blocks: ContentBlock[]) => ({
  content: blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
  toolCalls: blocks.flatMap((b) =>
    b.type === 'tool_use' ? [{ id: b.id, name: b.name, arguments: JSON.stringify(b.input) }] : [],
  ),
  ...(hasThinking(blocks) ? { continuation: blocks.flatMap(replayBlock) } : {}),
});

const messagesContinuation = shape.array(
  shape.variant('type', {
    text: { text: shape.opaque },
    tool_use: { id: shape.ref(), name: shape.plain(), input: shape.json },
    thinking: { thinking: shape.opaque, signature: shape.opaque },
    redacted_thinking: { data: shape.opaque },
  }),
);

const toModelError = (error: unknown, signal: AbortSignal): ModelError => {
  if (error instanceof ModelError) return error;
  if (signal.aborted || error instanceof ProviderAbortError)
    return new ModelError('cancelled', 'the request was cancelled');
  if (error instanceof ProviderHttpError)
    return errorFromStatus(error.status, error.message, undefined, error.message);
  return new ModelError('unavailable', error instanceof Error ? error.message : String(error));
};

type StreamBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; json: string }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

const toBlock = (b: StreamBlock): ContentBlockParam =>
  b.type === 'tool_use'
    ? { type: 'tool_use', id: b.id, name: b.name, input: parseArguments(b.json) }
    : b;

export const anthropicMessages: ModelAdapter<ModelOptions> = {
  apis: [
    {
      id: 'anthropic/messages@1',
      kind: 'chat',
      family: 'anthropic',
      modelOptions,
      units: ['input-token', 'output-token', 'cached-input-token', 'request'],
      default: true,
    },
  ],
  continuation: messagesContinuation,

  connect(endpoint: EndpointConfig) {
    const fetch = authenticatedFetch(endpoint.credential, 'x-api-key', [], endpoint.fetch);
    const call = (
      body: MessageCreateParams & { stream: boolean },
      signal: AbortSignal,
    ): ProviderCall => ({
      url: providerURL(endpoint.baseURL, '/v1/messages'),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'anthropic-version': anthropicVersion,
        'x-stainless-timeout': String(Math.trunc(endpoint.timeoutMs / 1000)),
      },
      body,
      signal,
      maxRetries: endpoint.maxRetries,
      timeoutMs: endpoint.timeoutMs,
      fetch,
      errors: 'anthropic',
    });

    const noTemperature = new Set<string>();
    const create = async <T>(
      model: DeploymentConfig<ModelOptions>,
      request: ChatRequest,
      send: (body: MessageCreateParams) => Promise<T>,
    ): Promise<{ response: T; dropped: TunableParameter[] }> => {
      const known = request.temperature !== undefined && noTemperature.has(model.deployment);
      try {
        return {
          response: await send(params(model, request, known)),
          dropped: known ? ['temperature'] : [],
        };
      } catch (error) {
        const rejected =
          error instanceof ProviderHttpError &&
          rejectedParameter(error.status, error.message) === 'temperature';
        if (request.temperature === undefined || !rejected) throw error;
        noTemperature.add(model.deployment);
        return { response: await send(params(model, request, true)), dropped: ['temperature'] };
      }
    };

    return {
      chat: async (model, request, signal): Promise<ChatResult> => {
        let billed: ChatResult['usage'] | undefined;
        try {
          const { response: message, dropped } = await create(model, request, (body) =>
            providerJson(call({ ...body, stream: false }, signal)).then((raw) => raw as Message),
          );
          billed = billedTokens(message?.usage);
          const left = unknownFields(message, messageFields);
          return {
            ...fromContent(message.content),
            finishReason: (message.stop_reason && finishReasons[message.stop_reason]) || 'other',
            ...stopDetailOf(message.stop_details),
            usage: usageOf(message.usage),
            servedModel: message.model,
            ...(dropped.length ? { droppedParameters: dropped } : {}),
            ...(left ? { dropped: left } : {}),
          };
        } catch (error) {
          throw billedFailure(toModelError(error, signal), billed);
        }
      },

      chatStream: async function* (model, request, signal): AsyncIterable<ChatChunk> {
        const blocks = new Map<number, StreamBlock>();
        let served = model.deployment;
        let finish: FinishReason = 'other';
        let stopDetail: ReturnType<typeof stopDetailOf> = {};
        const usage: ChatResult['usage'] = { inputTokens: 0, outputTokens: 0, requests: 1 };
        const dropped: TunableParameter[] = [];
        let left = 0;
        let billed = false;
        try {
          const opened = await create(model, request, (body) =>
            providerStream(call({ ...body, stream: true }, signal)),
          );
          dropped.push(...opened.dropped);
          for await (const raw of sseJson(opened.response, 'anthropic')) {
            const event = raw as MessageStreamEvent;
            const fields = Object.hasOwn(eventFields, event.type)
              ? eventFields[event.type]
              : undefined;
            if (fields) left += unknownFields(event, fields);
            if (event.type === 'message_start') {
              served = event.message.model || served;
              usage.inputTokens = inputTokens(event.message.usage);
              usage.outputTokens = event.message.usage.output_tokens;
              Object.assign(usage, cached(event.message.usage));
              billed = true;
            } else if (event.type === 'content_block_start') {
              const b = event.content_block;
              if (b.type === 'text') blocks.set(event.index, { type: 'text', text: '' });
              else if (b.type === 'tool_use')
                blocks.set(event.index, { type: 'tool_use', id: b.id, name: b.name, json: '' });
              else if (b.type === 'thinking')
                blocks.set(event.index, { type: 'thinking', thinking: '', signature: '' });
              else if (b.type === 'redacted_thinking')
                blocks.set(event.index, { type: 'redacted_thinking', data: b.data });
            } else if (event.type === 'content_block_delta') {
              const block = blocks.get(event.index);
              const d = event.delta;
              if (d.type === 'text_delta' && block?.type === 'text') {
                block.text += d.text;
                yield { kind: 'delta', text: d.text };
              } else if (d.type === 'input_json_delta' && block?.type === 'tool_use')
                block.json += d.partial_json;
              else if (d.type === 'thinking_delta' && block?.type === 'thinking')
                block.thinking += d.thinking;
              else if (d.type === 'signature_delta' && block?.type === 'thinking')
                block.signature += d.signature;
            } else if (event.type === 'message_delta') {
              if (event.delta.stop_reason)
                finish = finishReasons[event.delta.stop_reason] ?? 'other';
              stopDetail = stopDetailOf(event.delta.stop_details);
              usage.outputTokens = event.usage.output_tokens;
            }
          }
        } catch (error) {
          throw billedFailure(toModelError(error, signal), billed ? usage : undefined);
        }
        const ordered = [...blocks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b);
        const toolCalls: ToolCall[] = ordered.flatMap((b) =>
          b.type === 'tool_use'
            ? [{ id: b.id, name: b.name, arguments: JSON.stringify(parseArguments(b.json)) }]
            : [],
        );
        yield {
          kind: 'done',
          result: {
            content: ordered.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
            toolCalls,
            finishReason: finish,
            ...stopDetail,
            usage,
            servedModel: served,
            ...(dropped.length ? { droppedParameters: dropped } : {}),
            ...(left ? { dropped: left } : {}),
            ...(hasThinking(ordered) ? { continuation: ordered.map(toBlock) } : {}),
          },
        };
      },
    };
  },
};
