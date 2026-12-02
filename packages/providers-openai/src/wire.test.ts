import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { openAiChat, openAiEmbeddings } from './index.js';

const recording = (reply: (url: string) => Response) => {
  const seen: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    seen.push({ url, headers, body: init.body });
    return reply(url);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
};

const endpoint = (baseURL: string, fetch: typeof globalThis.fetch) => ({
  baseURL,
  credential: { kind: 'bearer' as const, token: async () => 'tok' },
  maxRetries: 0,
  timeoutMs: 30_000,
  fetch,
});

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

// Captured from openai 7.53.0 for the same requests, less its User-Agent and platform headers.
const sdkHeaders = {
  accept: 'application/json',
  authorization: 'Bearer tok',
  'content-type': 'application/json',
  'x-stainless-retry-count': '0',
};
const tools =
  '"tools":[{"type":"function","function":{"name":"finn_sak","description":"Finner en sak","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}}]';
const completionsBody = `{"model":"gpt","messages":[{"role":"system","content":"Svar kort."},{"role":"user","content":"Hei"}],"temperature":0.2,"max_completion_tokens":100,"reasoning_effort":"low",${tools}`;
const responsesBody = `{"model":"gpt","input":[{"role":"developer","content":"Svar kort."},{"role":"user","content":"Hei"}],"store":false,"include":["reasoning.encrypted_content"],"temperature":0.2,"max_output_tokens":100,"reasoning":{"effort":"low"},"tools":[{"type":"function","name":"finn_sak","description":"Finner en sak","parameters":{"type":"object","properties":{"q":{"type":"string"}}},"strict":false}]`;

const base = 'https://foundry.example/openai/v1';
const done = () =>
  new Response('data: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
const completion = () =>
  Response.json({
    model: 'gpt',
    choices: [{ message: { content: 'Hei' }, finish_reason: 'stop' }],
  });
const response = () => Response.json({ model: 'gpt', status: 'completed', output: [] });
const signal = () => new AbortController().signal;

describe('the OpenAI requests on the wire', () => {
  it('sends the Chat Completions requests the OpenAI SDK sent, byte for byte', async () => {
    const { fetch, seen } = recording(() => (seen.length === 1 ? completion() : done()));
    const chat = openAiChat.connect(endpoint(base, fetch));
    const model = { deployment: 'gpt', api: 'openai/chat-completions@1', options: {} };
    await chat.chat(model, request, signal());
    for await (const _ of chat.chatStream(model, request, signal())) void _;
    expect(seen).toEqual([
      {
        url: `${base}/chat/completions`,
        headers: sdkHeaders,
        body: `${completionsBody},"stream":false}`,
      },
      {
        url: `${base}/chat/completions`,
        headers: sdkHeaders,
        body: `${completionsBody},"stream":true,"stream_options":{"include_usage":true}}`,
      },
    ]);
  });

  it('sends the Responses requests the OpenAI SDK sent, byte for byte', async () => {
    const { fetch, seen } = recording(() => response());
    const chat = openAiChat.connect(endpoint(base, fetch));
    await chat.chat(
      { deployment: 'gpt', api: 'openai/responses@1', options: {} },
      request,
      signal(),
    );
    expect(seen).toEqual([
      { url: `${base}/responses`, headers: sdkHeaders, body: `${responsesBody},"stream":false}` },
    ]);
  });

  it('sends the decide and embeddings requests the OpenAI SDK sent, byte for byte', async () => {
    const { fetch, seen } = recording((url) =>
      url.endsWith('/decisions')
        ? Response.json({
            answers: [{ type: 'predicate', name: 'klage', probability: 0.9 }],
            usage: { input_tokens: 1, output_tokens: 1 },
          })
        : Response.json({ data: [{ index: 0, embedding: [1, 2, 3] }] }),
    );
    await openAiChat.connect(endpoint(base, fetch)).decide?.(
      { deployment: 'gpt', api: 'openai/decide@1', options: {} },
      {
        input: 'Er dette en klage?',
        questions: [{ type: 'predicate', name: 'klage', instructions: 'Er det en klage?' }],
      },
      signal(),
    );
    await openAiEmbeddings
      .connect(endpoint('https://foundry.example/openai', fetch))
      .embed(
        { deployment: 'emb', dimensions: 3, options: { sendDimensions: true } },
        ['a'],
        signal(),
      );
    expect(seen).toEqual([
      {
        url: `${base}/decisions`,
        headers: sdkHeaders,
        body: '{"model":"gpt","input":"Er dette en klage?","questions":[{"type":"predicate","name":"klage","instructions":"Er det en klage?"}]}',
      },
      {
        url: 'https://foundry.example/openai/embeddings',
        headers: sdkHeaders,
        body: '{"model":"emb","input":["a"],"encoding_format":"float","dimensions":3}',
      },
    ]);
  });

  it('sends a user message with images as text and image parts on both chat APIs', async () => {
    const { fetch, seen } = recording((url) =>
      url.endsWith('/responses') ? response() : completion(),
    );
    const chat = openAiChat.connect(endpoint(base, fetch));
    const bytes = new Uint8Array([1, 2, 3]);
    const withImages: ChatRequest = {
      messages: [
        {
          role: 'user',
          content: 'Bilde 1:',
          images: [
            { image: { mediaType: 'image/jpeg', data: 'AAEC' }, detail: 'high' },
            {
              image: {
                kind: 'media-input',
                mediaType: 'image/png',
                bytes: 3,
                sha256: 'x',
                body: bytes,
              },
            },
          ],
        },
      ],
    };
    await chat.chat(
      { deployment: 'gpt', api: 'openai/chat-completions@1', options: {} },
      withImages,
      signal(),
    );
    await chat.chat(
      { deployment: 'gpt', api: 'openai/responses@1', options: {} },
      withImages,
      signal(),
    );
    expect(seen.map((s) => s.body)).toEqual([
      '{"model":"gpt","messages":[{"role":"user","content":[{"type":"text","text":"Bilde 1:"},{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,AAEC","detail":"high"}},{"type":"image_url","image_url":{"url":"data:image/png;base64,AQID"}}]}],"stream":false}',
      '{"model":"gpt","input":[{"role":"user","content":[{"type":"input_text","text":"Bilde 1:"},{"type":"input_image","image_url":"data:image/jpeg;base64,AAEC","detail":"high"},{"type":"input_image","image_url":"data:image/png;base64,AQID","detail":"auto"}]}],"store":false,"include":["reasoning.encrypted_content"],"stream":false}',
    ]);
  });

  it('sends a user message without images as plain text, as before', async () => {
    const { fetch, seen } = recording(() => completion());
    const chat = openAiChat.connect(endpoint(base, fetch));
    await chat.chat(
      { deployment: 'gpt', api: 'openai/chat-completions@1', options: {} },
      { messages: [{ role: 'user', content: 'Hei', images: [] }] },
      signal(),
    );
    expect(seen[0]?.body).toBe(
      '{"model":"gpt","messages":[{"role":"user","content":"Hei"}],"stream":false}',
    );
  });
});
