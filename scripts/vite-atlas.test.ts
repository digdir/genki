import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { systemAtlas } from './vite-atlas.ts';

const page = (n: number) => `<!doctype html><p>build ${n}</p><script>run(${n})</script>`;

const counting = () => {
  let builds = 0;
  return { build: () => page(++builds), builds: () => builds };
};

describe('the System Atlas vite plugin', () => {
  it('serves a freshly built atlas in the console dev server on each request', () => {
    const { build, builds } = counting();
    let route = '';
    let handler: ((req: IncomingMessage, res: ServerResponse) => void) | undefined;
    const server = {
      middlewares: {
        use: (path: string, fn: typeof handler) => {
          route = path;
          handler = fn;
        },
      },
    } as unknown as ViteDevServer;
    const hook = systemAtlas(build).configureServer as (s: ViteDevServer) => void;
    hook(server);
    expect(route).toBe('/system-atlas.html');
    expect(builds()).toBe(0);

    const serve = () => {
      const sent: { headers: Record<string, string>; body?: string } = { headers: {} };
      const res = {
        setHeader: (name: string, value: string) => (sent.headers[name] = value),
        end: (body: string) => (sent.body = body),
      } as unknown as ServerResponse;
      handler?.({} as IncomingMessage, res);
      return sent;
    };
    expect(serve()).toEqual({
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: page(1),
    });
    expect(serve().body).toBe(page(2));
  });

  it('emits the atlas page and its script file in the console build without reading a committed file', () => {
    const { build, builds } = counting();
    const emitted: { fileName: string; source: string }[] = [];
    const hook = systemAtlas(build).generateBundle as (this: unknown) => void;
    hook.call({ emitFile: (file: { fileName: string; source: string }) => emitted.push(file) });
    expect(builds()).toBe(1);
    expect(emitted.map((f) => f.fileName)).toEqual(['system-atlas.html', 'system-atlas.js']);
    expect(emitted[0]?.source).toBe(
      '<!doctype html><p>build 1</p><script src="/system-atlas.js"></script>',
    );
    expect(emitted[1]?.source).toBe('run(1)');
  });
});
