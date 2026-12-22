import {
  billedFailure,
  byKind,
  ProviderAbortError,
  imageDataUrl,
  ModelError,
  shape,
  unknownFields,
  type KnownFields,
  type ChatChunk,
  type ChatRequest,
  type ChatResult,
  type DeploymentConfig,
} from '@genai/port-model';
import { z } from 'zod';
import type {
  Response,
  ResponseCreateParams,
  ResponseInputItem,
  ResponseOutputItem,
  ResponseStreamEvent,
} from './wire.js';

const reasoningSchema = z.object({
  type: z.literal('reasoning'),
  id: z.string(),
  summary: z.array(z.object({ type: z.literal('summary_text'), text: z.string() })),
  encrypted_content: z.string(),
});
const replayItemSchema = z
  .discriminatedUnion('type', [
    reasoningSchema,
    z.object({
      type: z.literal('message'),
      role: z.literal('assistant'),
      content: z.string(),
      phase: z.enum(['commentary', 'final_answer']).nullable().optional(),
    }),
    z.object({
      type: z.literal('function_call'),
      call_id: z.string(),
      name: z.string(),
      arguments: z.string(),
    }),
  ])
  .transform((item) => {
    if (item.type !== 'message') return item;
    const { phase, ...message } = item;
    return { ...message, ...(phase === undefined ? {} : { phase }) };
  });
const continuationSchema = z.union([
  z.object({ api: z.literal('openai-responses'), output: z.array(replayItemSchema) }),
  z.object({ api: z.literal('openai-responses'), reasoning: z.array(reasoningSchema) }),
]);

const reasoningFields = {
  id: shape.ref(),
  summary: shape.array(shape.object({ type: shape.oneOf('summary_text'), text: shape.opaque })),
  encrypted_content: shape.opaque,
};

export const responsesContinuation = shape.either(
  shape.object({
    api: shape.oneOf('openai-responses'),
    output: shape.array(
      shape.variant('type', {
        reasoning: reasoningFields,
        message: {
          role: shape.oneOf('assistant'),
          content: shape.opaque,
          phase: shape.optional(
            shape.either(shape.oneOf('commentary', 'final_answer'), shape.nothing),
          ),
        },
        function_call: { call_id: shape.ref(), name: shape.plain(), arguments: shape.opaque },
      }),
    ),
  }),
  shape.object({
    api: shape.oneOf('openai-responses'),
    reasoning: shape.array(shape.variant('type', { reasoning: reasoningFields })),
  }),
);

const replayOutput = (output: ResponseOutputItem[]): z.infer<typeof replayItemSchema>[] =>
  output.flatMap<z.infer<typeof replayItemSchema>>((item) => {
    if (item.type === 'reasoning' && item.encrypted_content) return [reasoningSchema.parse(item)];
    if (item.type === 'message')
      return [
        {
          type: 'message',
          role: 'assistant',
          content: item.content
            .flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
            .join(''),
          ...(item.phase === undefined ? {} : { phase: item.phase }),
        },
      ];
    if (item.type === 'function_call')
      return [
        {
          type: 'function_call',
          call_id: item.call_id,
          name: item.name,
          arguments: item.arguments,
        },
      ];
    return [];
  });

export const responsesParams = (
  model: DeploymentConfig,
  request: ChatRequest,
  omitTemperature: boolean,
): ResponseCreateParams => {
  const input: ResponseInputItem[] = [];
  for (const message of request.messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.toolCallId,
        output: message.content,
      });
    } else if (message.role === 'assistant') {
      const continuation = continuationSchema.safeParse(message.continuation);
      if (continuation.success) {
        if ('output' in continuation.data) {
          input.push(...continuation.data.output);
          continue;
        }
        input.push(...continuation.data.reasoning);
      }
      if (message.content) input.push({ role: 'assistant', content: message.content });
      for (const call of message.toolCalls ?? []) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      }
    } else if (message.role === 'user' && message.images?.length) {
      input.push({
        role: 'user',
        content: [
          ...(message.content ? [{ type: 'input_text' as const, text: message.content }] : []),
          ...message.images.map((i) => ({
            type: 'input_image' as const,
            image_url: imageDataUrl(i),
            detail: i.detail ?? ('auto' as const),
          })),
        ],
      });
    } else {
      input.push({
        role: message.role === 'system' ? 'developer' : 'user',
        content: message.content,
      });
    }
  }
  return {
    model: model.deployment,
    input,
    store: false,
    include: ['reasoning.encrypted_content'],
    ...(request.temperature === undefined || omitTemperature
      ? {}
      : { temperature: request.temperature }),
    ...(request.maxTokens === undefined ? {} : { max_output_tokens: request.maxTokens }),
    ...(request.reasoning ? { reasoning: { effort: request.reasoning } } : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({
            type: 'function' as const,
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: false,
          })),
        }
      : {}),
    ...(request.jsonSchema
      ? {
          text: {
            format: {
              type: 'json_schema' as const,
              name: request.jsonSchema.name,
              schema: request.jsonSchema.schema,
              strict: true,
            },
          },
        }
      : {}),
  };
};

const outputText: KnownFields = byKind('type', {
  output_text: { text: true, annotations: true, logprobs: true },
  refusal: { refusal: true },
});

/** A Response's documented fields (the SDK's types) and the output kinds it reads; others count as dropped. */
const responseFields: KnownFields = {
  ...Object.fromEntries(
    [
      'id',
      'access_programs',
      'output_text',
      'created_at',
      'error',
      'incomplete_details',
      'instructions',
      'metadata',
      'model',
      'object',
      'parallel_tool_calls',
      'temperature',
      'tool_choice',
      'tools',
      'top_p',
      'background',
      'completed_at',
      'conversation',
      'image',
      'input_transformations',
      'max_output_tokens',
      'max_tool_calls',
      'moderation',
      'previous_response_id',
      'prompt',
      'prompt_cache_diagnostics',
      'prompt_cache_key',
      'prompt_cache_options',
      'prompt_cache_retention',
      'reasoning',
      'safety_identifier',
      'service_tier',
      'status',
      'text',
      'tool_usage',
      'top_logprobs',
      'truncation',
      'user',
      // A live answer also echoes these, though the SDK's types leave them out; Azure adds content_filters.
      'store',
      'frequency_penalty',
      'presence_penalty',
      'content_filters',
    ].map((key) => [key, true as const]),
  ),
  usage: {
    input_tokens: true,
    input_tokens_details: true,
    output_tokens: true,
    output_tokens_details: true,
    total_tokens: true,
  },
  output: [
    byKind('type', {
      message: { id: true, role: true, status: true, phase: true, content: [outputText] },
      reasoning: {
        id: true,
        summary: [{ type: true, text: true }],
        content: true,
        encrypted_content: true,
        status: true,
      },
      function_call: {
        id: true,
        call_id: true,
        name: true,
        arguments: true,
        status: true,
        async: true,
        caller: true,
        namespace: true,
      },
    }),
  ],
};

const envelope = { type: true, sequence_number: true } as const;

/** Stream events of a known type, with their documented fields; an `error` event fails the call uncounted. */
const eventFields: Record<string, KnownFields> = {
  'response.created': { ...envelope, response: true },
  'response.in_progress': { ...envelope, response: true },
  'response.output_text.delta': {
    ...envelope,
    item_id: true,
    output_index: true,
    content_index: true,
    delta: true,
    logprobs: true,
    obfuscation: true,
  },
  'response.output_item.added': { ...envelope, output_index: true, item: true },
  'response.output_item.done': { ...envelope, output_index: true, item: true },
  'response.function_call_arguments.delta': {
    ...envelope,
    item_id: true,
    output_index: true,
    delta: true,
    obfuscation: true,
  },
  'response.function_call_arguments.done': {
    ...envelope,
    item_id: true,
    output_index: true,
    arguments: true,
  },
  'response.completed': { ...envelope, response: true },
  'response.incomplete': { ...envelope, response: true },
  'response.failed': { ...envelope, response: true },
};

const usageOf = (response: Response): ChatResult['usage'] => ({
  inputTokens: response.usage?.input_tokens ?? 0,
  outputTokens: response.usage?.output_tokens ?? 0,
  ...(response.usage?.input_tokens_details?.cached_tokens
    ? { cachedInputTokens: response.usage.input_tokens_details.cached_tokens }
    : {}),
  requests: 1,
});

/** Runs `read` on an answer, marking any error it throws with the usage the answer says was billed. */
const billedAnswer = <T>(response: Response, read: () => T): T => {
  try {
    return read();
  } catch (error) {
    throw billedFailure(
      error instanceof ModelError
        ? error
        : new ModelError('unavailable', error instanceof Error ? error.message : String(error)),
      response.usage ? usageOf(response) : undefined,
    );
  }
};

export const responsesResult = (response: Response, extra = 0): ChatResult =>
  billedAnswer(response, () => readResult(response, extra));

const readResult = (response: Response, extra: number): ChatResult => {
  if (response.error || response.status === 'failed') {
    throw new ModelError(
      String(response.error?.code) === 'content_filter' ? 'content_filtered' : 'unavailable',
      response.error?.message ?? 'the response failed',
    );
  }
  const dropped = extra + unknownFields(response, responseFields);
  const output = response.output;
  const toolCalls = output.flatMap((item) =>
    item.type === 'function_call'
      ? [{ id: item.call_id, name: item.name, arguments: item.arguments }]
      : [],
  );
  const reasoning = output.flatMap((item) =>
    item.type === 'reasoning' && item.encrypted_content ? [item] : [],
  );
  const reason = response.incomplete_details?.reason;
  return {
    content: output
      .flatMap((item) =>
        item.type === 'message'
          ? item.content.flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
          : [],
      )
      .join(''),
    toolCalls,
    finishReason:
      reason === 'max_output_tokens'
        ? 'length'
        : reason === 'content_filter' ||
            output.some(
              (item) =>
                item.type === 'message' && item.content.some((part) => part.type === 'refusal'),
            )
          ? 'content_filter'
          : response.status !== 'completed'
            ? 'other'
            : toolCalls.length
              ? 'tool_calls'
              : 'stop',
    usage: usageOf(response),
    servedModel: response.model,
    ...(dropped ? { dropped } : {}),
    ...(reasoning.length || output.some((item) => item.type === 'message' && item.phase != null)
      ? { continuation: { api: 'openai-responses', output: replayOutput(output) } }
      : {}),
  };
};

export async function* responsesStream(
  stream: AsyncIterable<ResponseStreamEvent>,
): AsyncIterable<ChatChunk> {
  const output = new Map<number, ResponseOutputItem>();
  let content = '';
  let terminal: Response | undefined;
  let extra = 0;
  try {
    for await (const event of stream) {
      const fields = Object.hasOwn(eventFields, event.type) ? eventFields[event.type] : undefined;
      if (fields) extra += unknownFields(event, fields);
      if (event.type === 'response.output_text.delta') {
        content += event.delta;
        yield { kind: 'delta', text: event.delta };
      } else if (
        event.type === 'response.output_item.added' ||
        event.type === 'response.output_item.done'
      ) {
        output.set(event.output_index, event.item);
      } else if (event.type === 'response.function_call_arguments.delta') {
        const call = output.get(event.output_index);
        if (call?.type === 'function_call') call.arguments += event.delta;
      } else if (event.type === 'response.function_call_arguments.done') {
        const call = output.get(event.output_index);
        if (call?.type === 'function_call') call.arguments = event.arguments;
      } else if (
        event.type === 'response.completed' ||
        event.type === 'response.incomplete' ||
        event.type === 'response.failed'
      ) {
        terminal = event.response;
      } else if (event.type === 'error') {
        throw new ModelError(
          event.code === 'content_filter' ? 'content_filtered' : 'unavailable',
          event.message,
        );
      }
    }
  } catch (error) {
    // A stream that breaks after its final answer still carries what that answer billed.
    if (!terminal?.usage) throw error;
    throw billedFailure(
      error instanceof ModelError
        ? error
        : error instanceof ProviderAbortError
          ? new ModelError('cancelled', 'the request was cancelled')
          : new ModelError('unavailable', error instanceof Error ? error.message : String(error)),
      usageOf(terminal),
    );
  }
  if (!terminal) throw new ModelError('unavailable', 'the response stream ended without a result');
  const ended = terminal;
  const result = billedAnswer(ended, () => {
    const read = readResult(
      {
        ...ended,
        output: ended.output.length
          ? ended.output
          : [...output.entries()].sort(([a], [b]) => a - b).map(([, item]) => item),
      },
      extra,
    );
    if (read.content && !read.content.startsWith(content))
      throw new ModelError('unavailable', 'the response stream text was inconsistent');
    return read;
  });
  if (result.content && result.content !== content) {
    yield { kind: 'delta', text: result.content.slice(content.length) };
    content = result.content;
  }
  yield { kind: 'done', result: { ...result, content } };
}
