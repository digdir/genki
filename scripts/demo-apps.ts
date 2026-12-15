import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exampleBases } from './demo.ts';

export const exampleApps = ['portal', 'console'] as const;

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

export const contentTypeOf = (file: string) =>
  contentTypes[extname(file).toLowerCase()] ?? 'application/octet-stream';

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

export const appFileOf = (root: string, urlPath: string) => {
  const base = resolve(root);
  let path: string;
  try {
    path = decodeURIComponent(new URL(urlPath, 'http://app.localhost').pathname);
  } catch {
    return undefined;
  }
  if (path.includes('\0')) return undefined;
  const file = resolve(base, `.${path}`);
  if (file !== base && !file.startsWith(base + sep)) return undefined;
  if (isFile(file)) return file;
  return extname(path) ? undefined : join(base, 'index.html');
};

export const serveApp = (root: string, port: number, host = '127.0.0.1') =>
  new Promise<Server>((done, failed) => {
    const server = createServer((req, res) => {
      const file =
        req.method === 'GET' || req.method === 'HEAD' ? appFileOf(root, req.url ?? '/') : undefined;
      if (!file || !isFile(file)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      res.writeHead(200, {
        'content-type': contentTypeOf(file),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
    });
    server.once('error', failed);
    server.listen(port, host, () => done(server));
  });

export const portOf = (url: string) => {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || !/(^|\.)localhost$/.test(parsed.hostname))
    throw new Error(`${url} is not a local http address for the example data apps`);
  return Number(parsed.port || 80);
};

export const waitForApps = async (urls: string[], seconds = 20) => {
  const until = Date.now() + seconds * 1000;
  for (const url of urls) {
    const probe = `http://127.0.0.1:${portOf(url)}/`;
    for (;;) {
      const ok = await fetch(probe).then(
        (r) => r.ok,
        () => false,
      );
      if (ok) break;
      if (Date.now() > until) throw new Error(`The example data app at ${url} did not start`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
};

const main = async (mode: string | undefined) => {
  const bases = exampleBases(process.env);
  const root = process.env.DEMO_EXAMPLE_APPS || 'example-apps';
  if (mode === 'serve') {
    for (const app of exampleApps) await serveApp(join(root, app), portOf(bases[app]));
    return;
  }
  if (mode === 'ready') {
    await waitForApps(exampleApps.map((app) => bases[app]));
    return;
  }
  throw new Error('Use: node scripts/demo-apps.ts serve | ready');
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2]);
