import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { anthropicMessages } from './index.js';

const recording = (reply: (init: RequestInit) => Response) => {
  const seen: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    seen.push({ url, headers, body: init.body });
    return reply(init);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
};

const connect = (fetch: typeof globalThis.fetch) =>
  anthropicMessages.connect({
    baseURL: 'https://foundry.example/anthropic',
    credential: { kind: 'bearer', token: async () => 'tok' },
    maxRetries: 0,
    timeoutMs: 30_000,
    fetch,
  });

const model = {
  deployment: 'claude',
  api: 'anthropic/messages@1',
  options: { defaultMaxTokens: 4096 },
};

const request: ChatRequest = {
  messages: [
    { role: 'system', content: 'Svar kort.' },
    { role: 'user', content: 'Hei' },
  ],
  temperature: 0.2,
  maxTokens: 100,
  reasoning: 'low',
  tools: [
    {
      name: 'finn_sak',
      description: 'Finner en sak',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
    },
  ],
};

// Captured from @anthropic-ai/sdk 1.6.0 for the same request, less its User-Agent and platform headers.
const sdkBody = (stream: boolean) =>
  `{"model":"claude","max_tokens":100,"messages":[{"role":"user","content":[{"type":"text","text":"Hei","cache_control":{"type":"ephemeral"}}]}],"system":[{"type":"text","text":"Svar kort.","cache_control":{"type":"ephemeral"}}],"temperature":0.2,"thinking":{"type":"adaptive"},"output_config":{"effort":"low"},"tools":[{"name":"finn_sak","description":"Finner en sak","input_schema":{"type":"object","properties":{"q":{"type":"string"}}},"cache_control":{"type":"ephemeral"}}],"stream":${stream}}`;

const sdkHeaders = {
  accept: 'application/json',
  'anthropic-version': '2026-10-21',
  authorization: 'Bearer tok',
  'content-type': 'application/json',
  'x-stainless-retry-count': '0',
  'x-stainless-timeout': '30',
};

const message = {
  model: 'claude',
  content: [{ type: 'text', text: 'Hei' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 1, output_tokens: 1 },
};

describe('the Messages request on the wire', () => {
  it('sends the request the Anthropic SDK sent, byte for byte', async () => {
    const { fetch, seen } = recording(() => Response.json(message));
    await connect(fetch).chat(model, request, new AbortController().signal);
    expect(seen).toEqual([
      {
        url: 'https://foundry.example/anthropic/v1/messages',
        headers: sdkHeaders,
        body: sdkBody(false),
      },
    ]);
  });

  it('sends the streamed request the Anthropic SDK sent, byte for byte', async () => {
    const { fetch, seen } = recording(
      () => new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    for await (const _ of connect(fetch).chatStream(model, request, new AbortController().signal))
      void _;
    expect(seen).toEqual([
      {
        url: 'https://foundry.example/anthropic/v1/messages',
        headers: sdkHeaders,
        body: sdkBody(true),
      },
    ]);
  });

  it('a stream the caller cancels partway fails as cancelled', async () => {
    const controller = new AbortController();
    const { fetch } = recording(
      (init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(body) {
              body.enqueue(
                new TextEncoder().encode(
                  `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { ...message, content: [] } })}\n\n`,
                ),
              );
              init.signal?.addEventListener('abort', () => body.error(init.signal?.reason));
            },
          }),
          { status: 200 },
        ),
    );
    const stream = connect(fetch).chatStream(model, request, controller.signal);
    setTimeout(() => controller.abort(), 10);
    await expect(
      (async () => {
        for await (const _ of stream) void _;
      })(),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });
});
