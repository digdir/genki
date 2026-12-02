import { maxAnswerBytes, readFrames } from '@genai/operations';

/** Which vendor's error body a call reads: OpenAI nests it under `error`, Anthropic sends the whole body. */
export type ErrorShape = 'openai' | 'anthropic';

/** A provider call that failed: an error status, an error event in a stream, or no answer at all. */
export class ProviderHttpError extends Error {
  readonly code: string | undefined;
  readonly param: string | undefined;

  constructor(
    readonly status: number | undefined,
    readonly error: unknown,
    message: string,
    readonly headers?: Headers,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
    const fields = (error ?? {}) as { code?: unknown; param?: unknown };
    this.code = typeof fields.code === 'string' ? fields.code : undefined;
    this.param = typeof fields.param === 'string' ? fields.param : undefined;
  }
}

export class ProviderAbortError extends Error {
  constructor() {
    super('Request was aborted.');
    this.name = 'ProviderAbortError';
  }
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const describe = (status: number | undefined, error: unknown, text?: string) => {
  const inner = (error as { message?: unknown } | null | undefined)?.message;
  const message = inner
    ? typeof inner === 'string'
      ? inner
      : JSON.stringify(inner)
    : error
      ? JSON.stringify(error)
      : text;
  if (status && message) return `${status} ${message}`;
  if (status) return `${status} status code (no body)`;
  return message || '(no status code or body)';
};

const errorOf = (shape: ErrorShape, body: unknown): unknown => {
  if (shape === 'anthropic') return body;
  if (typeof body !== 'object' || body === null) return undefined;
  const nested = (body as { error?: unknown }).error;
  return nested == null ? body : nested;
};

export const statusError = (
  shape: ErrorShape,
  status: number,
  text: string,
  headers?: Headers,
): ProviderHttpError => {
  const body = safeJson(text);
  const error = errorOf(shape, body);
  return new ProviderHttpError(
    status,
    error,
    describe(status, error, body ? undefined : text),
    headers,
  );
};

/** The base URL with the path appended, keeping a query the base carries at the end. */
export const providerURL = (baseURL: string, path: string): string => {
  const join = (base: string, endsWithSlash: boolean) =>
    base + (endsWithSlash && path.startsWith('/') ? path.slice(1) : path);
  if (!baseURL.includes('?')) return new URL(join(baseURL, baseURL.endsWith('/'))).href;
  const base = new URL(baseURL);
  const query = base.search;
  base.search = '';
  base.hash = '';
  const url = new URL(join(base.href, base.pathname.endsWith('/')));
  url.search = query;
  return url.href;
};

export interface ProviderCall {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  maxRetries: number;
  /** Each attempt's wait for the answer's headers, and for a JSON answer its body too. */
  timeoutMs: number;
  fetch: typeof fetch;
  errors: ErrorShape;
}

const retryable = (response: Response) => {
  const told = response.headers.get('x-should-retry');
  if (told === 'true') return true;
  if (told === 'false') return false;
  return [408, 409, 429].includes(response.status) || response.status >= 500;
};

const maxRequestedWaitMs = 60_000;

const backoffMs = (retry: number) =>
  Math.min(0.5 * 2 ** retry, 8) * (1 - Math.random() * 0.25) * 1000;

const requestedWaitMs = (headers: Headers, now: number): number | undefined => {
  const ms = parseFloat(headers.get('retry-after-ms') ?? '');
  if (!Number.isNaN(ms)) return ms;
  const after = headers.get('retry-after');
  if (!after) return undefined;
  const seconds = parseFloat(after);
  return Number.isNaN(seconds) ? Date.parse(after) - now : seconds * 1000;
};

export const retryWaitMs = (headers: Headers, retry: number, now = Date.now()): number => {
  const asked = requestedWaitMs(headers, now);
  return asked !== undefined && Number.isFinite(asked) && asked >= 0 && asked <= maxRequestedWaitMs
    ? asked
    : backoffMs(retry);
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ProviderAbortError());
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new ProviderAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });

const connectionError = (timedOut: boolean, cause: unknown) =>
  Object.assign(
    new ProviderHttpError(
      undefined,
      undefined,
      timedOut ? 'Request timed out.' : 'Connection error.',
    ),
    { cause },
  );

type Attempt<T> = { done: true; value: T } | { done: false; waitMs: number };

const attempt = async <T>(
  call: ProviderCall,
  body: string,
  retry: number,
  read: (response: Response) => Promise<T>,
): Promise<Attempt<T>> => {
  const canRetry = retry < call.maxRetries;
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), call.timeoutMs);
  const fail = (error: unknown): Attempt<T> => {
    if (call.signal.aborted) throw new ProviderAbortError();
    if (canRetry) return { done: false, waitMs: backoffMs(retry) };
    throw connectionError(timer.signal.aborted, error);
  };
  try {
    let response: Response;
    try {
      response = await call.fetch(call.url, {
        method: 'POST',
        // The header the vendor SDKs sent; failure-log.ts reads it as the attempt.
        headers: { ...call.headers, 'x-stainless-retry-count': String(retry) },
        body,
        signal: AbortSignal.any([call.signal, timer.signal]),
      });
    } catch (error) {
      return fail(error);
    }
    if (!response.ok) {
      if (canRetry && retryable(response)) {
        await response.body?.cancel().catch(() => undefined);
        return { done: false, waitMs: retryWaitMs(response.headers, retry) };
      }
      const text = await response.text().catch((e: unknown) => String((e as Error)?.message));
      throw statusError(call.errors, response.status, text, response.headers);
    }
    try {
      return { done: true, value: await read(response) };
    } catch (error) {
      if (error instanceof SyntaxError) throw error;
      return fail(error);
    }
  } finally {
    clearTimeout(timeout);
  }
};

const send = async <T>(call: ProviderCall, read: (response: Response) => Promise<T>) => {
  const body = JSON.stringify(call.body);
  for (let retry = 0; ; retry += 1) {
    if (call.signal.aborted) throw new ProviderAbortError();
    const result = await attempt(call, body, retry, read);
    if (result.done) return result.value;
    await sleep(result.waitMs, call.signal);
  }
};

/** Posts a JSON body and reads the JSON answer, retrying as the vendor SDKs did. */
export const providerJson = (call: ProviderCall): Promise<unknown> =>
  send(call, async (response) => JSON.parse(await response.text()) as unknown);

/** Posts a JSON body and returns the answer with its body unread; nothing is retried once it is returned. */
export const providerStream = (call: ProviderCall): Promise<Response> =>
  send(call, async (response) => response);

const streamError = (shape: ErrorShape, data: string, parsed: unknown, headers: Headers) => {
  const error =
    shape === 'anthropic'
      ? (parsed ?? data)
      : ((parsed as { error?: unknown } | null)?.error ?? parsed);
  return new ProviderHttpError(undefined, error, describe(undefined, error), headers);
};

/** The JSON events of a server-sent event stream, ending at `[DONE]` and failing at an error event. */
export async function* sseJson(response: Response, shape: ErrorShape): AsyncGenerator<unknown> {
  for await (const frame of readFrames(response, 'sse', maxAnswerBytes)) {
    if (shape === 'anthropic') {
      if (!frame.event || frame.event === 'ping') continue;
      if (frame.event === 'error')
        throw streamError(shape, frame.data, safeJson(frame.data), response.headers);
      if (!frame.data) continue;
      yield JSON.parse(frame.data) as unknown;
      continue;
    }
    if (frame.data === '[DONE]') return;
    const data = safeJson(frame.data);
    if (data === undefined)
      throw new SyntaxError('Error reading response: malformed server-sent event JSON.');
    if (frame.event === 'error') throw streamError(shape, frame.data, data, response.headers);
    const nested = (data as { error?: unknown } | null)?.error;
    if (nested)
      throw new ProviderHttpError(undefined, nested, describe(undefined, nested), response.headers);
    yield data;
  }
}
