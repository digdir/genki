import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { interfaceLooksOf, lookStylesheetsModule, lookStylesheetsOf } from './look-stylesheets.js';
import type { MountDeps, ModuleDeps } from './platform-modules.js';

const boot = () => {
  const configEntries = new InMemoryConfigEntryStore();
  const app = new Hono();
  lookStylesheetsModule({ configEntries } as unknown as ModuleDeps).mount(
    app,
    {} as unknown as MountDeps,
  );
  return { app, stylesheets: lookStylesheetsOf(configEntries) };
};

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('the look stylesheet of an interface', () => {
  it('serves the variables as a public, immutable stylesheet named by the SHA-256 of its bytes', async () => {
    const { app, stylesheets } = boot();

    const looks = await interfaceLooksOf(stylesheets, {
      sources: { variables: { '--genai-sources-gap': 'size.4' } },
    });
    const response = await app.request(looks?.css ?? '');
    const body = await response.text();

    expect(looks?.css).toMatch(/^\/v1\/looks\/[0-9a-f]{64}\.css$/);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(looks?.css).toBe(`/v1/looks/${sha256(body)}.css`);
    expect(body).toBe(':root {\n  --genai-sources-gap: var(--ds-size-4);\n}\n');
  });

  it('answers 404 for a stylesheet no interface built, and any other name', async () => {
    const { app } = boot();

    expect((await app.request(`/v1/looks/${'a'.repeat(64)}.css`)).status).toBe(404);
    expect((await app.request('/v1/looks/..%2Fthemes.css')).status).toBe(404);
  });

  it('gives no stylesheet for words alone, and null with no look at all', async () => {
    const { stylesheets } = boot();

    expect(
      await interfaceLooksOf(stylesheets, {
        sources: { texts: { nb: { 'sources.title': 'Kildeliste' } } },
      }),
    ).toEqual({
      css: null,
      blocks: { sources: { texts: { nb: { 'sources.title': 'Kildeliste' } } } },
    });
    expect(await interfaceLooksOf(stylesheets, {})).toBeNull();
  });

  it('writes no raw value into the stylesheet, only Designsystemet tokens', async () => {
    const { app, stylesheets } = boot();

    const looks = await interfaceLooksOf(stylesheets, {
      sources: {
        variables: {
          '--genai-sources-gap': '}body{display:none',
          '--genai-sources-actions-gap': 'size.1',
        },
      },
    });

    expect(await (await app.request(looks?.css ?? '')).text()).toBe(
      ':root {\n  --genai-sources-actions-gap: var(--ds-size-1);\n}\n',
    );
  });
});
