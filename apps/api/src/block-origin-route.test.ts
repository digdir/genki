import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { InMemoryDefinitionStore, type PluginSchemas } from '@genai/definitions';
import { checkClient } from '@genai/identity';
import { describe, expect, it, vi } from 'vitest';
import { sha256Of } from './block-bundles.js';
import { bundleText, codeBlock } from './block-code.test-utils.js';
import { blockRuntimePath } from './block-frame-runtime.js';
import { createBlockFrames } from './block-frames.js';
import { blockOriginRouter } from './block-origin.js';
import { attachSessionUpgrade } from './session-upgrade.js';
import { digdir } from './testkit.js';

const plugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map(),
};

const origin = 'https://blocks.example.test';
const hash = sha256Of(bundleText);
const framePath = `/frame/${digdir}/figur/1/${hash}`;

const setup = async () => {
  const store = new InMemoryDefinitionStore(plugins);
  const saved = await store.publish(
    codeBlock(digdir, bundleText),
    'employee:test:kari',
    'første utgave',
    { 'block/bundle.js': bundleText },
  );
  if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
  const frames = createBlockFrames({
    origin,
    store,
    frameAncestors: ['https://portal.genki.digdir.cloud'],
  });
  const api = vi.fn(() => new Response('api', { headers: { 'set-cookie': '__Host-genki=1' } }));
  const route = blockOriginRouter(origin, (request: Request) => frames.fetch(request), api);
  const send = (path: string, host: string, init: RequestInit = {}) =>
    route(
      new Request(`https://${host.replace(/\.$/, '')}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), host },
      }),
      undefined,
    );
  return { api, send, frames };
};

describe('the block origin on the API listener', () => {
  it("hands a request for the block origin's host to the block frames, before the BFF or any API route sees it", async () => {
    const { api, send } = await setup();

    const frame = await send(framePath, 'blocks.example.test', {
      headers: { cookie: '__Host-genki=stjålet', authorization: 'Bearer stjålet' },
    });
    const write = await send('/bff/auth/login', 'blocks.example.test', { method: 'POST' });
    const route = await send('/tenants/991825827/blocks', 'blocks.example.test');

    expect(frame.status).toBe(200);
    expect(frame.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(frame.headers.get('set-cookie')).toBeNull();
    expect(write.status).toBe(404);
    expect(route.status).toBe(404);
    expect(api).not.toHaveBeenCalled();
  });

  it("keeps every other host on the API, also one that only looks like the block origin's", async () => {
    const { api, send } = await setup();

    for (const host of [
      'api.genki.digdir.cloud',
      'blocks.example.test.evil.no',
      'evil-blocks.example.test',
      'blocks.example.test:8443',
    ])
      expect(await (await send(blockRuntimePath, host)).text(), host).toBe('api');
    expect(api).toHaveBeenCalledTimes(4);
  });

  it('takes the block host in any case, with a trailing dot or the https port, as the block origin', async () => {
    const { api, send } = await setup();

    for (const host of ['BLOCKS.example.test', 'blocks.example.test.', 'blocks.example.test:443'])
      expect(await (await send('/bff/auth/login', host)).text(), host).toBe('Not found');
    expect(api).not.toHaveBeenCalled();
  });

  it("sends a live session upgrade on the block origin's host to the block frames, never to the API", async () => {
    const { frames } = await setup();
    const api = vi.fn(() => new Response('{}', { status: 401 }));
    const server = createServer();
    attachSessionUpgrade(
      server,
      { fetch: blockOriginRouter(origin, (request: Request) => frames.fetch(request), api) },
      { provide: () => undefined } as never,
    );
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const upgrade = (host: string) =>
      new Promise<string>((done) => {
        const socket = connect(port, '127.0.0.1', () =>
          socket.write(
            `GET /v1/sessions HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from('0123456789abcdef').toString('base64')}\r\n\r\n`,
          ),
        );
        let text = '';
        socket.on('data', (chunk) => (text += String(chunk)));
        socket.on('close', () => done(text));
      });

    try {
      expect(await upgrade('blocks.example.test')).toMatch(/^HTTP\/1\.1 404 /);
      expect(api).not.toHaveBeenCalled();
      expect(await upgrade('api.genki.digdir.cloud')).toMatch(/^HTTP\/1\.1 401 /);
      expect(api).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
    }
  });

  it('keeps every request on the API while no block origin is set', async () => {
    const api = vi.fn(() => new Response('api'));
    const route = blockOriginRouter(undefined, undefined, api);

    expect(
      await (
        await route(
          new Request(`${origin}${framePath}`, { headers: { host: 'blocks.example.test' } }),
        )
      ).text(),
    ).toBe('api');
  });

  it('never lets a client list the opaque origin of a block frame, so the API grants a frame no CORS', () => {
    const checked = checkClient(
      {
        apiVersion: 'genai/v1',
        kind: 'Client',
        metadata: { tenant: digdir, id: 'figur-web' },
        spec: {
          service: 'figur',
          kind: 'browser',
          channels: ['conversations'],
          allowedOrigins: ['null'],
          oidc: { clientId: 'figur-web', redirectUris: ['https://figur.example.no/callback'] },
        },
      },
      [],
    );

    expect(checked.ok ? [] : checked.errors.map((e) => e.path)).toEqual(['spec.allowedOrigins.0']);
  });
});
