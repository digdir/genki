import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AnswerFormatError } from '@genai/operations';
import { describe, expect, it } from 'vitest';
import {
  ProviderAbortError,
  ProviderHttpError,
  providerJson,
  providerStream,
  providerURL,
  retryWaitMs,
  sseJson,
  type ErrorShape,
  type ProviderCall,
} from './http.js';

const json = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } });

const scripted = (...replies: (() => Response | Promise<Response>)[]) => {
  const seen: RequestInit[] = [];
  const fetch = (async (_url: unknown, init: RequestInit) => {
    seen.push(init);
    const reply = replies[Math.min(seen.length, replies.length) - 1];
    if (!reply) throw new Error('no reply');
    return reply();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
};

const call = (fetch: typeof globalThis.fetch, over: Partial<ProviderCall> = {}): ProviderCall => ({
  url: 'https://model.example/v1/chat/completions',
  headers: { 'content-type': 'application/json' },
  body: { model: 'm' },
  signal: new AbortController().signal,
  maxRetries: 2,
  timeoutMs: 5000,
  fetch,
  errors: 'openai',
  ...over,
});

const noWait = { 'retry-after-ms': '0' };

const sseResponse = (...chunks: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

const events = async (response: Response, shape: ErrorShape) => {
  const out: unknown[] = [];
  for await (const event of sseJson(response, shape)) out.push(event);
  return out;
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (e: unknown) => e,
  );

describe('providerJson retries', () => {
  it.each([408, 409, 429, 500, 503])('retries a %i answer', async (status) => {
    const { fetch, seen } = scripted(
      () => json(status, '{}', noWait),
      () => json(200, '{"ok":true}'),
    );
    expect(await providerJson(call(fetch))).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
  });

  it.each([400, 401, 403, 404, 422])('does not retry a %i answer', async (status) => {
    const { fetch, seen } = scripted(() => json(status, '{"error":{"message":"nei"}}', noWait));
    expect(await failure(providerJson(call(fetch)))).toMatchObject({ status });
    expect(seen).toHaveLength(1);
  });

  it('retries an answer the provider marks x-should-retry true, whatever its status', async () => {
    const { fetch, seen } = scripted(
      () => json(400, '{}', { ...noWait, 'x-should-retry': 'true' }),
      () => json(200, '{}'),
    );
    await providerJson(call(fetch));
    expect(seen).toHaveLength(2);
  });

  it('does not retry an answer the provider marks x-should-retry false, even a 5xx', async () => {
    const { fetch, seen } = scripted(() =>
      json(503, '{}', { ...noWait, 'x-should-retry': 'false' }),
    );
    expect(await failure(providerJson(call(fetch)))).toMatchObject({ status: 503 });
    expect(seen).toHaveLength(1);
  });

  it('gives up after maxRetries more tries and names each try in x-stainless-retry-count', async () => {
    const { fetch, seen } = scripted(() => json(500, '{}', noWait));
    expect(await failure(providerJson(call(fetch)))).toMatchObject({ status: 500 });
    expect(
      seen.map((init) => (init.headers as Record<string, string>)['x-stainless-retry-count']),
    ).toEqual(['0', '1', '2']);
  });

  it('sends a call with maxRetries 0 once', async () => {
    const { fetch, seen } = scripted(() => json(503, '{}', noWait));
    await failure(providerJson(call(fetch, { maxRetries: 0 })));
    expect(seen).toHaveLength(1);
  });

  it('retries a connection that is refused, then fails as a connection error without a status', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    let tries = 0;
    const counted = ((url: string, init: RequestInit) => {
      tries += 1;
      return fetch(url, init);
    }) as typeof fetch;
    const error = await failure(
      providerJson(call(counted, { url: `http://127.0.0.1:${port}/v1`, maxRetries: 1 })),
    );
    expect(error).toBeInstanceOf(ProviderHttpError);
    expect(error).toMatchObject({ status: undefined, message: 'Connection error.' });
    expect(tries).toBe(2);
  });
});

describe('retryWaitMs', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const headers = (h: Record<string, string>) => new Headers(h);

  it('waits as retry-after-ms asks, before retry-after', () => {
    expect(retryWaitMs(headers({ 'retry-after-ms': '250', 'retry-after': '9' }), 0, now)).toBe(250);
  });

  it('waits as retry-after asks in seconds', () => {
    expect(retryWaitMs(headers({ 'retry-after': '1.5' }), 0, now)).toBe(1500);
  });

  it('waits until a retry-after HTTP date', () => {
    expect(retryWaitMs(headers({ 'retry-after': 'Mon, 30 Nov 2026 12:00:20 GMT' }), 0, now)).toBe(
      20_000,
    );
  });

  it('backs off on its own when the provider asks for more than 60 seconds', () => {
    const wait = retryWaitMs(headers({ 'retry-after': '61' }), 0, now);
    expect(wait).toBeGreaterThan(375 - 1);
    expect(wait).toBeLessThanOrEqual(500);
  });

  it('backs off on its own from a date in the past or a value it cannot read', () => {
    for (const after of ['Mon, 30 Nov 2026 11:00:00 GMT', 'soon'])
      expect(retryWaitMs(headers({ 'retry-after': after }), 1, now)).toBeGreaterThan(750 - 1);
  });

  it('doubles the backoff from half a second up to eight seconds, less up to a quarter jitter', () => {
    for (const [retry, max] of [
      [0, 500],
      [1, 1000],
      [2, 2000],
      [3, 4000],
      [4, 8000],
      [9, 8000],
    ] as const) {
      const wait = retryWaitMs(new Headers(), retry, now);
      expect(wait).toBeGreaterThanOrEqual(max * 0.75);
      expect(wait).toBeLessThanOrEqual(max);
    }
  });
});

describe('timeouts and cancellation', () => {
  const hanging = (() => {
    const fetch = ((_url: unknown, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
      })) as unknown as typeof globalThis.fetch;
    return fetch;
  })();

  it('fails an attempt that outlasts the timeout as a timeout, not a cancellation', async () => {
    const error = await failure(providerJson(call(hanging, { timeoutMs: 10, maxRetries: 0 })));
    expect(error).toBeInstanceOf(ProviderHttpError);
    expect(error).toMatchObject({ status: undefined, message: 'Request timed out.' });
  });

  it("fails as a cancellation when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const pending = failure(providerJson(call(hanging, { signal: controller.signal })));
    controller.abort();
    expect(await pending).toBeInstanceOf(ProviderAbortError);
  });

  it('sends nothing when the signal is aborted already', async () => {
    const { fetch, seen } = scripted(() => json(200, '{}'));
    const controller = new AbortController();
    controller.abort();
    expect(await failure(providerJson(call(fetch, { signal: controller.signal })))).toBeInstanceOf(
      ProviderAbortError,
    );
    expect(seen).toHaveLength(0);
  });

  it("stops waiting between retries when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const { fetch, seen } = scripted(() => {
      setTimeout(() => controller.abort(), 5);
      return json(503, '{}', { 'retry-after-ms': '10000' });
    });
    expect(await failure(providerJson(call(fetch, { signal: controller.signal })))).toBeInstanceOf(
      ProviderAbortError,
    );
    expect(seen).toHaveLength(1);
  });

  it('lets a stream run past the timeout once its headers came', async () => {
    const slow = new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        controller.enqueue(new TextEncoder().encode('data: {"n":1}\n\n'));
        controller.close();
      },
    });
    const { fetch } = scripted(() => new Response(slow, { status: 200 }));
    const response = await providerStream(call(fetch, { timeoutMs: 10 }));
    expect(await events(response, 'openai')).toEqual([{ n: 1 }]);
  });

  it('never retries once a stream has started, even when its body fails', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"n":1}\n\n'));
        controller.error(new TypeError('terminated'));
      },
    });
    const { fetch, seen } = scripted(() => new Response(broken, { status: 200 }));
    const response = await providerStream(call(fetch));
    await expect(events(response, 'openai')).rejects.toThrow('terminated');
    expect(seen).toHaveLength(1);
  });
});

describe('error bodies', () => {
  const error = async (shape: ErrorShape, status: number, body: string) =>
    (await failure(
      providerJson(
        call(scripted(() => json(status, body)).fetch, { errors: shape, maxRetries: 0 }),
      ),
    )) as ProviderHttpError;

  it("reads an OpenAI error body's message, code and param", async () => {
    const e = await error(
      'openai',
      400,
      '{"error":{"message":"max_tokens is not supported","code":"unsupported_parameter","param":"max_tokens"}}',
    );
    expect(e).toMatchObject({
      status: 400,
      message: '400 max_tokens is not supported',
      code: 'unsupported_parameter',
      param: 'max_tokens',
    });
  });

  it('reads an OpenAI-family body without the error wrapper as the error itself', async () => {
    expect((await error('openai', 400, '{"message":"flat"}')).message).toBe('400 flat');
  });

  it('keeps the whole Anthropic error body in the message, as the Anthropic SDK did', async () => {
    const body = '{"type":"error","error":{"type":"invalid_request_error","message":"nei"}}';
    expect((await error('anthropic', 400, body)).message).toBe(`400 ${body}`);
  });

  it('puts a body that is not JSON in the message as it is', async () => {
    expect((await error('openai', 500, 'upstream exploded')).message).toBe('500 upstream exploded');
  });

  it('names an answer without a body', async () => {
    expect((await error('anthropic', 502, '')).message).toBe('502 status code (no body)');
  });

  it('keeps the response headers on the error', async () => {
    const { fetch } = scripted(() => json(429, '{}', { 'retry-after-ms': '7' }));
    const e = (await failure(providerJson(call(fetch, { maxRetries: 0 })))) as ProviderHttpError;
    expect(e.headers?.get('retry-after-ms')).toBe('7');
  });
});

describe('sseJson', () => {
  it('reads CRLF line ends, data split over several lines, and skips comments', async () => {
    const response = sseResponse(
      ': keep-alive\r\n',
      'data: {"a":\r\ndata: 1}\r\n\r\n',
      'data: {"b":2}\r\n\r\n',
    );
    expect(await events(response, 'openai')).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('stops at [DONE] and reads nothing after it', async () => {
    const response = sseResponse('data: {"a":1}\n\ndata: [DONE]\n\ndata: {"broken\n\n');
    expect(await events(response, 'openai')).toEqual([{ a: 1 }]);
  });

  it('fails an OpenAI stream at an error payload, with its code', async () => {
    const response = sseResponse(
      'data: {"a":1}\n\n',
      'data: {"error":{"message":"filtered","code":"content_filter"}}\n\n',
    );
    const out: unknown[] = [];
    const error = await failure(
      (async () => {
        for await (const e of sseJson(response, 'openai')) out.push(e);
      })(),
    );
    expect(out).toEqual([{ a: 1 }]);
    expect(error).toMatchObject({ status: undefined, message: 'filtered', code: 'content_filter' });
  });

  it('fails an OpenAI stream at an error event', async () => {
    const response = sseResponse(
      'event: error\ndata: {"type":"error","code":"x","message":"boom"}\n\n',
    );
    expect(await failure(events(response, 'openai'))).toMatchObject({ message: 'boom', code: 'x' });
  });

  it('fails an OpenAI stream at malformed JSON', async () => {
    expect(await failure(events(sseResponse('data: {"broken\n\n'), 'openai'))).toBeInstanceOf(
      SyntaxError,
    );
  });

  it('skips Anthropic pings and frames without an event name, and fails at an error event', async () => {
    const body = '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    const response = sseResponse(
      'event: ping\ndata: {"type":"ping"}\n\n',
      'data: {"nameless":true}\n\n',
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      `event: error\ndata: ${body}\n\n`,
    );
    const out: unknown[] = [];
    const error = await failure(
      (async () => {
        for await (const e of sseJson(response, 'anthropic')) out.push(e);
      })(),
    );
    expect(out).toEqual([{ type: 'message_start' }]);
    expect(error).toBeInstanceOf(ProviderHttpError);
    expect(error).toMatchObject({ status: undefined, message: body });
  });

  it('fails a stream over the byte cap', async () => {
    const mb = 'data: ' + 'x'.repeat(1024 * 1024) + '\n\n';
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new TextEncoder().encode(mb));
        if (sent > 40) controller.close();
      },
    });
    const response = new Response(endless, { status: 200 });
    expect(await failure(events(response, 'anthropic'))).toBeInstanceOf(AnswerFormatError);
    expect(sent).toBeLessThanOrEqual(34);
  });
});

describe('providerURL', () => {
  it('appends the path to the base, with one slash between them', () => {
    expect(providerURL('https://x.example/anthropic', '/v1/messages')).toBe(
      'https://x.example/anthropic/v1/messages',
    );
    expect(providerURL('https://x.example/openai/v1/', '/responses')).toBe(
      'https://x.example/openai/v1/responses',
    );
  });

  it('keeps a query the base carries at the end of the URL', () => {
    expect(providerURL('https://x.example/openai?api-version=2025-01-01', '/embeddings')).toBe(
      'https://x.example/openai/embeddings?api-version=2025-01-01',
    );
  });
});
