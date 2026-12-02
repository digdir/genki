import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  browserShooter,
  rendererHandler,
  rendererLimits,
  type Browser,
  type RenderRequest,
} from './block-preview-renderer.ts';

const token = randomBytes(32).toString('base64url');
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let server: Server | undefined;
afterEach(() => server?.close());

const start = async () => {
  const shot: RenderRequest[] = [];
  server = createServer(
    rendererHandler(
      {
        shoot: async (request) => {
          shot.push(request);
          return png;
        },
      },
      token,
    ),
  );
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const render = (body: unknown, auth = `Bearer ${token}`) =>
    fetch(`${base}/render`, {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { base, render, shot };
};

describe('the block preview renderer', () => {
  it('draws only for a caller with its token', async () => {
    const { render, shot } = await start();

    const none = await render({ html: '<p>Hei</p>', width: 375 }, '');
    const wrong = await render({ html: '<p>Hei</p>', width: 375 }, 'Bearer feil');
    const right = await render({ html: '<p>Hei</p>', width: 375 });

    expect([none.status, wrong.status, right.status]).toEqual([401, 401, 200]);
    expect(right.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await right.arrayBuffer())).toEqual(png);
    expect(shot).toHaveLength(1);
  });

  it('refuses a width outside 320 to 1440 pixels, a body that is not JSON and html over 1 MiB', async () => {
    const { render, shot } = await start();

    const narrow = await render({ html: '<p>Hei</p>', width: 100 });
    const wide = await render({ html: '<p>Hei</p>', width: 4000 });
    const text = await render('ikke json');
    const big = await render({ html: 'a'.repeat(rendererLimits.htmlBytes + 1), width: 375 });
    const huge = await render({ html: 'a'.repeat(2 * rendererLimits.htmlBytes), width: 375 });

    expect([narrow.status, wide.status, text.status, big.status, huge.status]).toEqual([
      400, 400, 400, 400, 413,
    ]);
    expect(shot).toEqual([]);
  });

  it('draws two pages at a time and answers 503 to a third until one is done', async () => {
    const waiting: (() => void)[] = [];
    server = createServer(
      rendererHandler(
        {
          shoot: () =>
            new Promise<Buffer>((resolve) => {
              waiting.push(() => resolve(png));
            }),
        },
        token,
      ),
    );
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const render = () =>
      fetch(`${base}/render`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ html: '<p>Hei</p>', width: 375 }),
      });
    const until = async (count: number) => {
      while (waiting.length < count) await new Promise((r) => setTimeout(r, 5));
    };

    const first = render();
    const second = render();
    await until(2);
    const third = await render();
    waiting.shift()?.();
    await first;
    const fourth = render();
    await until(2);
    waiting.splice(0).forEach((done) => done());

    expect(rendererLimits.concurrent).toBe(2);
    expect(third.status).toBe(503);
    expect((await second).status).toBe(200);
    expect((await fourth).status).toBe(200);
  });

  it('answers nothing but its health and the render route', async () => {
    const { base } = await start();

    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/render`)).status).toBe(404);
    expect((await fetch(`${base}/anything`, { method: 'POST' })).status).toBe(404);
  });

  it('draws with scripts off, offline and with every request aborted', async () => {
    const seen: { options?: unknown; pattern?: string; aborted: number } = { aborted: 0 };
    const browser: Browser = {
      newContext: async (options) => {
        seen.options = options;
        return {
          route: async (pattern, handler) => {
            seen.pattern = pattern;
            await handler({
              abort: async () => {
                seen.aborted += 1;
              },
            });
          },
          newPage: async () => ({
            setContent: async () => undefined,
            locator: () => ({ boundingBox: async () => ({ height: 9000 }) }),
            screenshot: async (options) => {
              expect(options.clip.height).toBe(rendererLimits.maxHeight);
              return png;
            },
          }),
          close: async () => undefined,
        };
      },
    };

    await browserShooter(browser).shoot({ html: '<p>Hei</p>', width: 375 });

    expect(seen.options).toMatchObject({
      javaScriptEnabled: false,
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    expect(seen.pattern).toBe('**/*');
    expect(seen.aborted).toBe(1);
  });
});
