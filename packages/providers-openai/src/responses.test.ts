import { afterEach, describe, expect, it } from 'vitest';
import { envSecrets, type GateRecord } from '@genai/kernel';
import { ModelRouter, type ChatChunk, type ChatRequest } from '@genai/port-model';
import { fakeHttp, testContext, type FakeReply, type FakeServer } from '@genai/port-model/testing';
import { openAiChat } from './index.js';

const servers: FakeServer[] = [];
const fake = async (
  reply: (body: Record<string, unknown>, attempt: number, path: string) => FakeReply,
) => {
  const server = await fakeHttp(reply);
  servers.push(server);
  return server;
};
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
const text = (value: string) => ({
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text: value, annotations: [] }],
});
const call = (id = 'call_1', name = 'search', args = '{"q":"Oslo"}') => ({
  type: 'function_call',
  id: `fc_${id}`,
  call_id: id,
  name,
  arguments: args,
  status: 'completed',
});
const reasoning = {
  type: 'reasoning',
  id: 'rs_1',
  summary: [],
  encrypted_content: 'opaque-reasoning',
};
const response = (output: Record<string, unknown>[] = [text('Hei')], extra = {}) => ({
  id: 'resp_1',
  object: 'response',
  model: 'gpt-6.1-sol-served',
  status: 'completed',
  output,
  usage: {
    input_tokens: 21,
    output_tokens: 8,
    total_tokens: 29,
    input_tokens_details: { cached_tokens: 13 },
    output_tokens_details: { reasoning_tokens: 3 },
  },
  ...extra,
});
const event = (type: string, extra: Record<string, unknown> = {}) => ({
  event: type,
  data: { type, ...extra },
});
const tools = [
  {
    name: 'search',
    description: 'Search documents',
    parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  },
];
const ask: ChatRequest = { messages: [{ role: 'user', content: 'Finn Oslo' }] };
const refusal =
  "Function tools with reasoning_effort are not supported for gpt-6.1-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.";
const error = (message: string, status = 400): FakeReply => ({
  status,
  json: { error: { message } },
});
const setup = (
  url: string,
  apis: Record<string, string> | null = { chat: 'openai/responses@1' },
  discovery = false,
  signal?: AbortSignal,
) => {
  const router = new ModelRouter({
    catalog: {
      endpoints: {
        foundry: {
          families: { openai: '' },
          baseURL: `${url}/v1`,
          auth: { kind: 'bearer', secret: 'secret://env/test-key' },
          ...(discovery
            ? {
                discovery: [
                  {
                    source: 'fake',
                    capabilities: ['stream', 'tools', 'json-schema', 'reasoning'],
                  },
                ],
              }
            : {}),
        },
        other: {
          families: { openai: '' },
          baseURL: `${url}/other/v1`,
          auth: { kind: 'bearer', secret: 'secret://env/test-key' },
        },
      },
      models: discovery
        ? []
        : [
            {
              id: 'foundry/gpt-6.1-sol',
              endpoint: 'foundry',
              deployment: 'gpt-6.1-sol',
              residency: 'norway',
              capabilities: ['stream', 'tools', 'json-schema', 'reasoning'],
              ...(apis ? { apis } : {}),
            },
            {
              id: 'foundry/unchanged',
              endpoint: 'foundry',
              deployment: 'unchanged',
              residency: 'norway',
              capabilities: ['tools', 'reasoning'],
            },
            {
              id: 'other/gpt-6.1-sol',
              endpoint: 'other',
              deployment: 'gpt-6.1-sol',
              residency: 'norway',
              capabilities: ['tools', 'reasoning'],
            },
          ],
    },
    adapters: [openAiChat],
    secrets: envSecrets({ TEST_KEY: 'key' }),
    maxRetries: 0,
    sources: [{ kind: 'fake', list: async () => [{ deployment: 'gpt-6.1-sol' }] }],
  });
  const { ctx, metered } = testContext(signal);
  const audit: GateRecord[] = [];
  const audited = { ...ctx, audit: async (record: GateRecord) => void audit.push(record) };
  const open = (id = 'foundry/gpt-6.1-sol') => router.open({ kind: 'model', id }, audited);
  return { router, open, metered, audit };
};
const collect = async (stream: AsyncIterable<ChatChunk>) => {
  const chunks: ChatChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
};

describe('OpenAI Responses behind the model port', () => {
  it('round-trips full history, function calls and outputs with stateless encrypted reasoning', async () => {
    const { url, seen } = await fake((_body, attempt) => ({
      status: 200,
      json: response(
        attempt === 1 ? [reasoning, text('Looking'), call()] : [text('Oslo is the capital')],
      ),
    }));
    const { open, metered, router } = setup(url);
    const first = await open().chat({
      messages: [{ role: 'system', content: 'Be helpful' }, ...ask.messages],
      tools,
      reasoning: 'high',
    });
    expect(first.toolCalls).toEqual([{ id: 'call_1', name: 'search', arguments: '{"q":"Oslo"}' }]);
    expect(first.finishReason).toBe('tool_calls');
    const final = await open().chat({
      messages: [
        { role: 'system', content: 'Be helpful' },
        ...ask.messages,
        {
          role: 'assistant',
          content: first.content,
          toolCalls: first.toolCalls,
          continuation: first.continuation,
        },
        { role: 'tool', toolCallId: 'call_1', content: 'Capital: Oslo' },
      ],
      tools,
      reasoning: 'high',
    });
    expect(final.content).toBe('Oslo is the capital');
    expect(final.finishReason).toBe('stop');
    expect(seen.map((request) => request.path)).toEqual(['/v1/responses', '/v1/responses']);
    expect(seen[1]?.body.input).toEqual([
      { role: 'developer', content: 'Be helpful' },
      { role: 'user', content: 'Finn Oslo' },
      reasoning,
      { type: 'message', role: 'assistant', content: 'Looking' },
      { type: 'function_call', call_id: 'call_1', name: 'search', arguments: '{"q":"Oslo"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'Capital: Oslo' },
    ]);
    for (const request of seen) {
      expect(request.body).toMatchObject({
        store: false,
        include: ['reasoning.encrypted_content'],
        tools: [{ type: 'function', ...tools[0], strict: false }],
      });
      expect(request.body).not.toHaveProperty('previous_response_id');
      expect(request.body).not.toHaveProperty('messages');
    }
    expect(metered).toHaveLength(2);
    expect(router.describe()[0]?.transport).toEqual({ api: 'responses', source: 'configured' });
  });

  it.each([false, true])(
    'replays assistant phases and output order with stream=%s',
    async (stream) => {
      const output = [
        { ...text('Checking Oslo'), phase: 'commentary' },
        reasoning,
        call(),
        { ...text('Waiting for search'), id: 'msg_2', phase: 'final_answer' },
      ];
      const { url, seen } = await fake((body, attempt) => ({
        status: 200,
        ...(body.stream
          ? { sse: [event('response.completed', { response: response(output) })] }
          : { json: response(attempt === 1 ? output : [text('Oslo')]) }),
      }));
      const { open } = setup(url);
      const port = open();
      const first = stream
        ? (await collect(port.chatStream({ ...ask, tools }))).find((chunk) => chunk.kind === 'done')
            ?.result
        : await port.chat({ ...ask, tools });
      expect(first).toBeDefined();
      if (!first) throw new Error('the stream ended without a result');
      await port.chat({
        messages: [
          ...ask.messages,
          {
            role: 'assistant',
            content: first.content,
            toolCalls: first.toolCalls,
            continuation: first.continuation,
          },
          { role: 'tool', toolCallId: 'call_1', content: 'Capital: Oslo' },
        ],
        tools,
      });
      expect(seen[1]?.body.input).toEqual([
        ...ask.messages,
        { type: 'message', role: 'assistant', content: 'Checking Oslo', phase: 'commentary' },
        reasoning,
        { type: 'function_call', call_id: 'call_1', name: 'search', arguments: '{"q":"Oslo"}' },
        {
          type: 'message',
          role: 'assistant',
          content: 'Waiting for search',
          phase: 'final_answer',
        },
        { type: 'function_call_output', call_id: 'call_1', output: 'Capital: Oslo' },
      ]);
    },
  );

  it('accepts an older reasoning-only continuation', async () => {
    const { url, seen } = await fake(() => ({ status: 200, json: response() }));
    await setup(url)
      .open()
      .chat({
        messages: [
          ...ask.messages,
          {
            role: 'assistant',
            content: 'Looking',
            toolCalls: [{ id: 'call_1', name: 'search', arguments: '{}' }],
            continuation: { api: 'openai-responses', reasoning: [reasoning] },
          },
          { role: 'tool', toolCallId: 'call_1', content: 'Oslo' },
        ],
        tools,
      });
    expect(seen[0]?.body.input).toEqual([
      ...ask.messages,
      reasoning,
      { role: 'assistant', content: 'Looking' },
      { type: 'function_call', call_id: 'call_1', name: 'search', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'Oslo' },
    ]);
  });

  it.each([false, true])(
    'reports cancellation after a streamed delta without metering, with terminal snapshot=%s',
    async (terminalOnly) => {
      const { url } = await fake(() => ({
        status: 200,
        sse: [
          ...(terminalOnly ? [] : [event('response.output_text.delta', { delta: 'Hei' })]),
          event('response.completed', { response: response() }),
        ],
      }));
      const controller = new AbortController();
      const { open, metered } = setup(
        url,
        { chat: 'openai/responses@1' },
        false,
        controller.signal,
      );
      const iterator = open().chatStream(ask)[Symbol.asyncIterator]();
      expect(await iterator.next()).toMatchObject({ value: { kind: 'delta', text: 'Hei' } });
      controller.abort();
      await expect(iterator.next()).rejects.toMatchObject({ code: 'cancelled' });
      expect(metered).toEqual([]);
    },
  );

  it.each(['low', 'medium', 'high'] as const)(
    'passes reasoning effort %s and the Responses output ceiling',
    async (effort) => {
      const { url, seen } = await fake(() => ({ status: 200, json: response() }));
      await setup(url)
        .open()
        .chat({ ...ask, reasoning: effort, maxTokens: 57, temperature: 0.5 });
      expect(seen[0]?.body).toMatchObject({
        model: 'gpt-6.1-sol',
        reasoning: { effort },
        max_output_tokens: 57,
        temperature: 0.5,
      });
      expect(seen[0]?.body).not.toHaveProperty('reasoning_effort');
      expect(seen[0]?.body).not.toHaveProperty('max_completion_tokens');
    },
  );

  it('maps JSON schema to strict text.format and counts cached input once in usage', async () => {
    const { url, seen } = await fake(() => ({
      status: 200,
      json: response([text('{"answer":"Oslo"}')]),
    }));
    const jsonSchema = {
      name: 'answer',
      schema: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
        additionalProperties: false,
      },
    };
    const { open, metered } = setup(url);
    const result = await open().chat({ ...ask, jsonSchema });
    expect(seen[0]?.body.text).toEqual({
      format: { type: 'json_schema', ...jsonSchema, strict: true },
    });
    expect(result.usage).toEqual({
      inputTokens: 21,
      outputTokens: 8,
      cachedInputTokens: 13,
      requests: 1,
    });
    expect(result.servedModel).toBe('gpt-6.1-sol-served');
    expect(metered[0]?.usage).toEqual(result.usage);
    expect(JSON.parse(result.content)).toEqual({ answer: 'Oslo' });
  });

  it('streams text and assembles interleaved tool arguments by output index without duplicating done values', async () => {
    const { url, seen } = await fake(() => ({
      status: 200,
      sse: [
        event('response.output_text.delta', { delta: 'Hei ' }),
        event('response.output_text.delta', { delta: 'Oslo' }),
        event('response.output_item.added', { output_index: 2, item: call('b', 'second', '') }),
        event('response.output_item.added', { output_index: 1, item: call('a', 'first', '') }),
        event('response.function_call_arguments.delta', { output_index: 1, delta: '{"q":' }),
        event('response.function_call_arguments.delta', { output_index: 2, delta: '{"n":' }),
        event('response.function_call_arguments.delta', { output_index: 2, delta: '2}' }),
        event('response.function_call_arguments.delta', { output_index: 1, delta: '"Oslo"}' }),
        event('response.function_call_arguments.done', {
          output_index: 1,
          arguments: '{"q":"Oslo"}',
        }),
        event('response.output_item.done', { output_index: 3, item: reasoning }),
        event('response.completed', { response: response([]) }),
      ],
    }));
    const { open, metered } = setup(url);
    const chunks = await collect(open().chatStream({ ...ask, tools }));
    expect(chunks.slice(0, -1)).toEqual([
      { kind: 'delta', text: 'Hei ' },
      { kind: 'delta', text: 'Oslo' },
    ]);
    expect(chunks.at(-1)).toMatchObject({
      kind: 'done',
      result: {
        content: 'Hei Oslo',
        toolCalls: [
          { id: 'a', name: 'first', arguments: '{"q":"Oslo"}' },
          { id: 'b', name: 'second', arguments: '{"n":2}' },
        ],
        finishReason: 'tool_calls',
        usage: { inputTokens: 21, outputTokens: 8, cachedInputTokens: 13, requests: 1 },
        servedModel: 'gpt-6.1-sol-served',
        continuation: { api: 'openai-responses', output: expect.arrayContaining([reasoning]) },
      },
    });
    expect(seen[0]?.body).toMatchObject({ stream: true, store: false });
    expect(seen[0]?.body).not.toHaveProperty('stream_options');
    expect(metered).toHaveLength(1);
  });

  it('uses completed output items and terminal output without appending the same arguments twice', async () => {
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.output_item.added', { output_index: 0, item: call('a', 'search', '') }),
        event('response.function_call_arguments.delta', { output_index: 0, delta: '{}' }),
        event('response.output_item.done', { output_index: 0, item: call('a', 'search', '{}') }),
        event('response.completed', { response: response([call('a', 'search', '{}')]) }),
      ],
    }));
    expect((await collect(setup(url).open().chatStream(ask))).at(-1)).toMatchObject({
      kind: 'done',
      result: { toolCalls: [{ id: 'a', name: 'search', arguments: '{}' }] },
    });
  });

  it.each([false, true])(
    'learns the exact tools/reasoning 400 on a discovered deployment with stream=%s and remembers across opens and refresh',
    async (stream) => {
      const { url, seen } = await fake((body, _attempt, path) =>
        path.endsWith('/chat/completions')
          ? error(refusal)
          : body.stream
            ? {
                status: 200,
                sse: [
                  event('response.output_text.delta', { delta: 'Hei' }),
                  event('response.completed', { response: response() }),
                ],
              }
            : { status: 200, json: response() },
      );
      const { router, open, metered } = setup(url, null, true);
      await router.refresh();
      expect(
        router.describe().find((model) => model.id === 'foundry/gpt-6.1-sol')?.transport,
      ).toEqual({ api: 'chat-completions', source: 'default' });
      const request = { ...ask, tools, reasoning: 'high' as const };
      if (stream) await collect(open().chatStream(request));
      else await open().chat(request);
      await router.refresh();
      await open().chat(ask);
      expect(seen.map((request) => request.path)).toEqual([
        '/v1/chat/completions',
        '/v1/responses',
        '/v1/responses',
      ]);
      expect(
        router.describe().find((model) => model.id === 'foundry/gpt-6.1-sol')?.transport,
      ).toEqual({ api: 'responses', source: 'learned' });
      expect(metered).toHaveLength(2);
    },
  );

  it('learns the exact refusal when the provider applies reasoning by default', async () => {
    const { url, seen } = await fake((_body, _attempt, path) =>
      path.endsWith('/chat/completions') ? error(refusal) : { status: 200, json: response() },
    );
    await setup(url, null)
      .open()
      .chat({ ...ask, tools });
    expect(seen.map((request) => request.path)).toEqual(['/v1/chat/completions', '/v1/responses']);
    expect(seen[1]?.body).not.toHaveProperty('reasoning');
  });

  it('resets learned selection when the catalog rebuilds endpoint connections', async () => {
    const { url } = await fake((_body, _attempt, path) =>
      path.endsWith('/chat/completions') ? error(refusal) : { status: 200, json: response() },
    );
    const { router, open } = setup(url, null);
    await open().chat({ ...ask, tools });
    const fresh = setup(url, null);
    expect(fresh.router.describe()[0]?.transport).toEqual({
      api: 'chat-completions',
      source: 'default',
    });
    router.reload({
      endpoints: {
        foundry: {
          families: { openai: '' },
          baseURL: `${url}/v1`,
          auth: { kind: 'bearer', secret: 'secret://env/test-key' },
        },
      },
      models: [
        {
          id: 'foundry/gpt-6.1-sol',
          endpoint: 'foundry',
          deployment: 'gpt-6.1-sol',
          residency: 'norway',
          capabilities: ['tools'],
        },
      ],
    });
    expect(router.describe()[0]?.transport).toEqual({ api: 'chat-completions', source: 'default' });
  });

  it('isolates learned API selection by deployment and endpoint', async () => {
    const { url, seen } = await fake((_body, _attempt, path) =>
      path.endsWith('/chat/completions') ? error(refusal) : { status: 200, json: response() },
    );
    const { open, router } = setup(url, null);
    await open().chat({ ...ask, tools, reasoning: 'high' });
    await expect(open('foundry/unchanged').chat(ask)).rejects.toMatchObject({
      code: 'bad_request',
    });
    await expect(open('other/gpt-6.1-sol').chat(ask)).rejects.toMatchObject({
      code: 'bad_request',
    });
    expect(seen.map((request) => request.path)).toEqual([
      '/v1/chat/completions',
      '/v1/responses',
      '/v1/chat/completions',
      '/other/v1/chat/completions',
    ]);
    expect(
      router
        .describe()
        .filter((model) => model.transport?.source === 'learned')
        .map((model) => model.id),
    ).toEqual(['foundry/gpt-6.1-sol']);
  });

  it.each([
    [400, 'Unsupported tools'],
    [400, "Unsupported value: 'reasoning_effort'."],
    [403, refusal],
    [400, refusal + ' different error'],
  ])('does not learn Responses from unrelated refusal %s %s', async (status, message) => {
    const { url, seen } = await fake(() => error(message as string, status as number));
    const { open, router } = setup(url, null);
    await expect(open().chat({ ...ask, tools, reasoning: 'high' })).rejects.toBeDefined();
    expect(seen).toHaveLength(1);
    expect(router.describe()[0]?.transport?.source).toBe('default');
  });

  it('a model that binds openai/chat-completions@1 by name keeps the learned switch to Responses', async () => {
    const { url, seen } = await fake((_body, _attempt, path) =>
      path.endsWith('/chat/completions') ? error(refusal) : { status: 200, json: response() },
    );
    const { open, router } = setup(url, { chat: 'openai/chat-completions@1' });
    await open().chat({ ...ask, tools, reasoning: 'high' });
    expect(seen.map((request) => request.path)).toEqual(['/v1/chat/completions', '/v1/responses']);
    expect(router.describe()[0]?.transport).toEqual({ api: 'responses', source: 'learned' });
  });

  it.each([false, true])(
    'learns temperature refusals on Responses after learning the API with stream=%s and reports the omission',
    async (stream) => {
      const { url, seen } = await fake((body, _attempt, path) =>
        path.endsWith('/chat/completions')
          ? error(refusal)
          : 'temperature' in body
            ? error("Unsupported value: 'temperature'. Only the default (1) value is supported.")
            : body.stream
              ? {
                  status: 200,
                  sse: [
                    event('response.output_text.delta', { delta: 'Hei' }),
                    event('response.completed', { response: response() }),
                  ],
                }
              : { status: 200, json: response() },
      );
      const { open, router } = setup(url, null);
      const request = { ...ask, tools, reasoning: 'high' as const, temperature: 0 };
      if (stream) await collect(open().chatStream(request));
      else await open().chat(request);
      await open().chat(request);
      expect(seen.map((request) => [request.path, 'temperature' in request.body])).toEqual([
        ['/v1/chat/completions', true],
        ['/v1/responses', true],
        ['/v1/responses', false],
        ['/v1/responses', false],
      ]);
      expect(router.describe()[0]?.rejectedParameters).toHaveProperty('temperature');
    },
  );

  it.each(['max_output_tokens', 'content_filter'])(
    'maps incomplete %s for both chat and stream',
    async (reason) => {
      const terminal = response([text('Partial')], {
        status: 'incomplete',
        incomplete_details: { reason },
      });
      const { url } = await fake((body) =>
        body.stream
          ? {
              status: 200,
              sse: [
                event('response.output_text.delta', { delta: 'Partial' }),
                event('response.incomplete', { response: terminal }),
              ],
            }
          : { status: 200, json: terminal },
      );
      const port = setup(url).open();
      const expected = reason === 'max_output_tokens' ? 'length' : 'content_filter';
      expect((await port.chat(ask)).finishReason).toBe(expected);
      expect((await collect(port.chatStream(ask))).at(-1)).toMatchObject({
        kind: 'done',
        result: { finishReason: expected },
      });
    },
  );

  it('maps refusal output to content_filter for chat and streaming', async () => {
    const terminal = response([
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'refusal', refusal: 'Cannot comply' }],
      },
    ]);
    const { url } = await fake((body) =>
      body.stream
        ? { status: 200, sse: [event('response.completed', { response: terminal })] }
        : { status: 200, json: terminal },
    );
    const port = setup(url).open();
    expect((await port.chat(ask)).finishReason).toBe('content_filter');
    expect((await collect(port.chatStream(ask))).at(-1)).toMatchObject({
      kind: 'done',
      result: { finishReason: 'content_filter' },
    });
  });

  it.each(['error', 'response.failed', 'truncated'])(
    'fails an unsuccessful %s stream, and meters only the usage its answer says was billed',
    async (kind) => {
      const { url } = await fake(() => ({
        status: 200,
        sse: [
          event('response.output_text.delta', { delta: 'Partial' }),
          ...(kind === 'truncated'
            ? []
            : [
                kind === 'error'
                  ? event('error', { code: 'server_error', message: 'broken' })
                  : event('response.failed', {
                      response: response([], {
                        status: 'failed',
                        error: { code: 'server_error', message: 'broken' },
                      }),
                    }),
              ]),
        ],
      }));
      const { open, metered } = setup(url);
      await expect(collect(open().chatStream(ask))).rejects.toMatchObject({ code: 'unavailable' });
      expect(metered.map((m) => m.usage)).toEqual(
        kind === 'response.failed'
          ? [{ inputTokens: 21, outputTokens: 8, cachedInputTokens: 13, requests: 1 }]
          : [],
      );
    },
  );

  it("keeps a 5xx answer's status and message on the error for the audit, and gives the caller only that the model is unavailable", async () => {
    const { url } = await fake(() => ({
      status: 503,
      json: { error: { message: 'the deployment is overloaded', code: 'server_error' } },
    }));
    const { open } = setup(url);
    const error = await open()
      .chat(ask)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'unavailable',
      message: 'the model is unavailable',
      provider: { status: 503, body: expect.stringContaining('the deployment is overloaded') },
    });
  });

  it('a Responses answer counts the fields it leaves out, by the kind of each output item', async () => {
    const { url } = await fake(() => ({
      status: 200,
      json: response(
        [
          { ...text('Hei'), surprise: 1 },
          { type: 'image_generation_call', id: 'ig_1' },
        ],
        { novelty: true },
      ),
    }));
    const { open, audit } = setup(url);
    await open().chat(ask);
    expect(audit).toMatchObject([{ outcome: 'ok', dropped: 3 }]);
  });

  it('a stream that breaks after its final answer reported usage still meters that usage', async () => {
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.output_text.delta', { delta: 'Hei' }),
        event('response.completed', { response: response([text('Hei')]) }),
        { data: '{not json' },
      ],
    }));
    const { open, metered, audit } = setup(url);
    await expect(collect(open().chatStream(ask))).rejects.toMatchObject({ code: 'unavailable' });
    expect(metered.map((m) => m.usage)).toEqual([
      { inputTokens: 21, outputTokens: 8, cachedInputTokens: 13, requests: 1 },
    ]);
    expect(audit).toMatchObject([{ outcome: 'failed', usage: { inputTokens: 21 } }]);
  });

  it('a Responses answer from Azure, with the fields a live answer echoes back, counts none', async () => {
    // The top-level fields of a live answer from gpt-5.4-mini on Azure Foundry, December 2026.
    const live =
      'access_programs background completed_at content_filters created_at error frequency_penalty id image incomplete_details input_transformations instructions max_output_tokens max_tool_calls metadata model moderation object output parallel_tool_calls presence_penalty previous_response_id prompt_cache_key prompt_cache_retention reasoning safety_identifier service_tier status store temperature text tool_choice tool_usage tools top_logprobs top_p truncation usage user';
    const base = response([text('Hei')]);
    const answer = Object.fromEntries(
      live.split(' ').map((key) => [key, key in base ? base[key as keyof typeof base] : null]),
    );
    const { url } = await fake(() => ({ status: 200, json: answer }));
    const { open, audit } = setup(url);
    await open().chat(ask);
    expect(audit[0]).not.toHaveProperty('dropped');
  });

  it('a Responses answer with every documented field counts none', async () => {
    const documented = {
      access_programs: null,
      output_text: 'Hei',
      created_at: 0,
      error: null,
      incomplete_details: null,
      instructions: null,
      metadata: {},
      parallel_tool_calls: true,
      temperature: 1,
      tool_choice: 'auto',
      tools: [],
      top_p: 1,
      background: false,
      completed_at: 0,
      conversation: null,
      image: null,
      input_transformations: null,
      max_output_tokens: null,
      max_tool_calls: null,
      moderation: null,
      previous_response_id: null,
      prompt: null,
      prompt_cache_diagnostics: null,
      prompt_cache_key: null,
      prompt_cache_options: null,
      prompt_cache_retention: null,
      reasoning: { effort: 'low', summary: null },
      safety_identifier: null,
      service_tier: 'default',
      text: { format: { type: 'text' } },
      tool_usage: null,
      top_logprobs: 0,
      truncation: 'disabled',
      user: null,
    };
    const items = [
      { ...text('Hei'), phase: null },
      { ...reasoning, content: [], status: 'completed' },
      { ...call(), async: false, caller: null, namespace: null },
    ];
    items[0] = {
      ...items[0],
      content: [
        { type: 'output_text', text: 'Hei', annotations: [], logprobs: [] },
        { type: 'refusal', refusal: '' },
      ],
    } as (typeof items)[0];
    const { url } = await fake(() => ({ status: 200, json: response(items, documented) }));
    const { open, audit } = setup(url);
    await open().chat({ ...ask, tools });
    expect(audit[0]).not.toHaveProperty('dropped');
  });

  it('a streamed Responses answer counts the fields its events and its final answer leave out', async () => {
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.created', { sequence_number: 0, response: response([]) }),
        event('response.output_text.delta', {
          sequence_number: 1,
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Hei',
          logprobs: [],
          obfuscation: 'xy',
          surprise: 1,
        }),
        event('response.completed', {
          sequence_number: 2,
          response: response([text('Hei')], { novelty: true }),
        }),
      ],
    }));
    const { open, audit } = setup(url);
    await collect(open().chatStream(ask));
    expect(audit).toMatchObject([{ outcome: 'ok', dropped: 2 }]);
  });

  it('a Responses answer that failed after the provider billed still meters its usage', async () => {
    const { url } = await fake(() => ({
      status: 200,
      json: response([], { status: 'failed', error: { code: 'server_error', message: 'boom' } }),
    }));
    const { open, metered, audit } = setup(url);
    await expect(open().chat(ask)).rejects.toMatchObject({ code: 'unavailable' });
    expect(metered.map((m) => m.usage)).toEqual([
      { inputTokens: 21, outputTokens: 8, cachedInputTokens: 13, requests: 1 },
    ]);
    expect(audit).toMatchObject([{ outcome: 'failed', usage: { inputTokens: 21 } }]);
  });

  const billedUsage = [{ inputTokens: 21, outputTokens: 8, cachedInputTokens: 13, requests: 1 }];

  it('a Responses answer without output still meters the tokens the provider billed', async () => {
    const { url } = await fake(() => ({
      status: 200,
      json: { ...response([]), output: undefined },
    }));
    const { open, metered, audit } = setup(url);
    await expect(open().chat(ask)).rejects.toMatchObject({ code: 'unavailable' });
    expect(metered.map((m) => m.usage)).toEqual(billedUsage);
    expect(audit).toMatchObject([{ outcome: 'failed', usage: { inputTokens: 21 } }]);
  });

  it('a streamed Responses answer without output still meters the tokens the provider billed', async () => {
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.completed', {
          sequence_number: 0,
          response: { ...response([]), output: undefined },
        }),
      ],
    }));
    const { open, metered } = setup(url);
    await expect(collect(open().chatStream(ask))).rejects.toMatchObject({ code: 'unavailable' });
    expect(metered.map((m) => m.usage)).toEqual(billedUsage);
  });

  it('a stream whose text does not match its answer still meters the tokens the provider billed', async () => {
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.output_text.delta', {
          sequence_number: 0,
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Hei',
        }),
        event('response.completed', { sequence_number: 1, response: response([text('Hallo')]) }),
      ],
    }));
    const { open, metered } = setup(url);
    await expect(collect(open().chatStream(ask))).rejects.toMatchObject({
      message: 'the response stream text was inconsistent',
    });
    expect(metered.map((m) => m.usage)).toEqual(billedUsage);
  });

  it('a streamed Responses answer with every documented field of the events it reads counts none', async () => {
    const at = { sequence_number: 0, output_index: 0 };
    const { url } = await fake(() => ({
      status: 200,
      sse: [
        event('response.created', { sequence_number: 0, response: response([]) }),
        event('response.in_progress', { sequence_number: 0, response: response([]) }),
        event('response.output_item.added', { ...at, item: text('') }),
        event('response.output_text.delta', {
          ...at,
          item_id: 'msg_1',
          content_index: 0,
          delta: 'Hei',
          logprobs: [],
          obfuscation: 'xy',
        }),
        event('response.output_item.done', { ...at, item: text('Hei') }),
        event('response.output_item.added', { ...at, output_index: 1, item: call() }),
        event('response.function_call_arguments.delta', {
          ...at,
          output_index: 1,
          item_id: 'fc_call_1',
          delta: '{"q":"Oslo"}',
          obfuscation: 'xy',
        }),
        event('response.function_call_arguments.done', {
          ...at,
          output_index: 1,
          item_id: 'fc_call_1',
          arguments: '{"q":"Oslo"}',
        }),
        event('response.completed', {
          sequence_number: 0,
          response: response([
            text('Hei'),
            { ...reasoning, summary: [{ type: 'summary_text', text: 'Tenker.' }] },
            call(),
          ]),
        }),
      ],
    }));
    const { open, audit } = setup(url);
    await collect(open().chatStream({ ...ask, tools }));
    expect(audit[0]).not.toHaveProperty('dropped');
  });

  it('an output item the adapter does not read counts as one dropped field', async () => {
    const { url } = await fake(() => ({
      status: 200,
      json: response([
        text('Hei'),
        { type: 'web_search_call', id: 'ws_1', status: 'completed', action: {} },
      ]),
    }));
    const { open, audit } = setup(url);
    await open().chat(ask);
    expect(audit).toMatchObject([{ outcome: 'ok', dropped: 1 }]);
  });
});
