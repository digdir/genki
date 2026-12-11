import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { systemAtlas } from './vite-atlas.ts';

const page = (n: number) => `<!doctype html><p>build ${n}</p><script>run(${n})</script>`;

const counting = () => {
  let builds = 0;
  return { build: async () => page(++builds), builds: () => builds };
};

const deferred = () => {
  let resolve!: (html: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const turn = () => new Promise((resolve) => setImmediate(resolve));

type Handler = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void;

const devServer = (build: () => Promise<string>) => {
  let route = '';
  let handler: Handler | undefined;
  const server = {
    middlewares: {
      use: (path: string, fn: Handler) => {
        route = path;
        handler = fn;
      },
    },
  } as unknown as ViteDevServer;
  const hook = systemAtlas(build).configureServer as (s: ViteDevServer) => void;
  hook(server);
  const request = () => {
    const sent: { headers: Record<string, string>; body?: string; error?: unknown } = {
      headers: {},
    };
    const res = {
      setHeader: (name: string, value: string) => (sent.headers[name] = value),
      end: (body: string) => (sent.body = body),
    } as unknown as ServerResponse;
    handler?.({} as IncomingMessage, res, (error) => (sent.error = error));
    return sent;
  };
  return { route: () => route, request };
};

describe('the System Atlas vite plugin', () => {
  it('serves a freshly built atlas in the console dev server on each request', async () => {
    const { build, builds } = counting();
    const server = devServer(build);
    expect(server.route()).toBe('/system-atlas.html');
    expect(builds()).toBe(0);

    const first = server.request();
    await turn();
    expect(first).toEqual({
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: page(1),
    });
    const second = server.request();
    await turn();
    expect(second.body).toBe(page(2));
  });

  it('keeps the dev server answering while the atlas builds', async () => {
    const build = deferred();
    const server = devServer(() => build.promise);
    const sent = server.request();
    let otherWork = false;
    setImmediate(() => (otherWork = true));
    await turn();
    expect(otherWork).toBe(true);
    expect(sent.body).toBeUndefined();
    build.resolve(page(1));
    await turn();
    expect(sent.body).toBe(page(1));
  });

  it('shares one atlas build between requests that arrive while it runs', async () => {
    let builds = 0;
    let build = deferred();
    const server = devServer(() => {
      builds++;
      return build.promise;
    });
    const first = server.request();
    const second = server.request();
    build.resolve(page(1));
    await turn();
    expect(builds).toBe(1);
    expect([first.body, second.body]).toEqual([page(1), page(1)]);

    build = deferred();
    const later = server.request();
    build.resolve(page(2));
    await turn();
    expect(builds).toBe(2);
    expect(later.body).toBe(page(2));
  });

  it('passes a failed atlas build to the dev server as an error, and builds again on the next request', async () => {
    let build = deferred();
    const server = devServer(() => build.promise);
    const failed = server.request();
    build.reject(new Error('the System Atlas did not build'));
    await turn();
    expect(failed.body).toBeUndefined();
    expect(String(failed.error)).toContain('the System Atlas did not build');

    build = deferred();
    const next = server.request();
    build.resolve(page(2));
    await turn();
    expect(next.body).toBe(page(2));
  });

  it('emits the atlas page and its script file in the console build without reading a committed file', async () => {
    const { build, builds } = counting();
    const emitted: { fileName: string; source: string }[] = [];
    const hook = systemAtlas(build).generateBundle as (this: unknown) => Promise<void>;
    await hook.call({
      emitFile: (file: { fileName: string; source: string }) => emitted.push(file),
    });
    expect(builds()).toBe(1);
    expect(emitted.map((f) => f.fileName)).toEqual(['system-atlas.html', 'system-atlas.js']);
    expect(emitted[0]?.source).toBe(
      '<!doctype html><p>build 1</p><script src="/system-atlas.js"></script>',
    );
    expect(emitted[1]?.source).toBe('run(1)');
  });
});
