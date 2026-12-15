import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

export const rendererLimits = {
  htmlBytes: 1024 * 1024,
  minWidth: 320,
  maxWidth: 1440,
  maxHeight: 2000,
  timeoutMs: 15_000,
  concurrent: 2,
} as const;

export interface RenderRequest {
  html: string;
  width: number;
}

export interface Shooter {
  shoot(request: RenderRequest): Promise<Buffer>;
}

export const readRenderRequest = (body: unknown): RenderRequest | string => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'send a JSON object';
  const { html, width } = body as { html?: unknown; width?: unknown };
  if (typeof html !== 'string' || html.length === 0) return 'html must be text';
  if (Buffer.byteLength(html, 'utf8') > rendererLimits.htmlBytes) return 'html is over 1 MiB';
  if (
    typeof width !== 'number' ||
    !Number.isInteger(width) ||
    width < rendererLimits.minWidth ||
    width > rendererLimits.maxWidth
  )
    return `width must be a whole number from ${rendererLimits.minWidth} to ${rendererLimits.maxWidth}`;
  return { html, width };
};

const digest = (value: string) => createHash('sha256').update(value).digest();

export const sameToken = (header: string | undefined, token: string) => {
  const given = /^Bearer (.+)$/.exec(header ?? '')?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(token));
};

const readBody = async (request: IncomingMessage, limit: number) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const answer = (response: ServerResponse, status: number, text: string) => {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  response.end(text);
};

export const rendererHandler = (shooter: Shooter, token: string) => {
  let busy = 0;
  return async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === 'GET' && request.url === '/health') return answer(response, 200, 'ok');
    if (request.method !== 'POST' || request.url !== '/render')
      return answer(response, 404, 'not found');
    if (!sameToken(request.headers.authorization, token))
      return answer(response, 401, 'unauthorized');
    if (busy >= rendererLimits.concurrent) return answer(response, 503, 'busy');
    busy += 1;
    try {
      const text = await readBody(request, rendererLimits.htmlBytes + 1024);
      if (text === undefined) return answer(response, 413, 'too large');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return answer(response, 400, 'send a JSON object');
      }
      const read = readRenderRequest(parsed);
      if (typeof read === 'string') return answer(response, 400, read);
      const png = await shooter.shoot(read);
      response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      response.end(png);
    } catch {
      answer(response, 500, 'could not render');
    } finally {
      busy -= 1;
    }
  };
};

export const contextOptions = (width: number) => ({
  javaScriptEnabled: false,
  offline: true,
  acceptDownloads: false,
  serviceWorkers: 'block' as const,
  viewport: { width, height: 800 },
  deviceScaleFactor: 1,
});

interface Page {
  setContent(html: string, options: { waitUntil: 'load'; timeout: number }): Promise<void>;
  locator(selector: string): { boundingBox(): Promise<{ height: number } | null> };
  screenshot(options: {
    type: 'png';
    clip: { x: number; y: number; width: number; height: number };
    timeout: number;
  }): Promise<Buffer>;
}

export interface Browser {
  newContext(options: ReturnType<typeof contextOptions>): Promise<{
    route(
      pattern: string,
      handler: (route: { abort(): Promise<void> }) => Promise<void>,
    ): Promise<void>;
    newPage(): Promise<Page>;
    close(): Promise<void>;
  }>;
}

export const browserShooter = (browser: Browser): Shooter => ({
  async shoot({ html, width }) {
    const context = await browser.newContext(contextOptions(width));
    try {
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: rendererLimits.timeoutMs });
      const height = Math.min(
        rendererLimits.maxHeight,
        Math.max(1, (await page.locator('body').boundingBox())?.height ?? 800),
      );
      return await page.screenshot({
        type: 'png',
        clip: { x: 0, y: 0, width, height: Math.ceil(height) },
        timeout: rendererLimits.timeoutMs,
      });
    } finally {
      await context.close();
    }
  },
});

export const chromiumShooter = async (executablePath?: string): Promise<Shooter> => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    args: ['--disable-gpu', '--no-first-run'],
    ...(executablePath ? { executablePath } : {}),
  });
  return browserShooter(browser as unknown as Browser);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const token = process.env.GENAI_BLOCK_PREVIEW_TOKEN ?? '';
  if (token.length < 32)
    throw new Error('GENAI_BLOCK_PREVIEW_TOKEN must be at least 32 characters');
  const shooter = await chromiumShooter();
  createServer(rendererHandler(shooter, token)).listen(Number(process.env.PORT ?? 8080));
}
