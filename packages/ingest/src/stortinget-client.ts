/**
 * The one client for data.stortinget.no (issue 1322): stortinget@1's nightly sync (ADR 0082) and the
 * stortinget source both read through it, and through one host pacer, so together they keep under
 * Stortinget's 100 calls a minute.
 */
import { stortingetGapMs, type HostPacer } from './host-pacer.js';
import { defaultFetchPolicy, guardedFetchBytes, HttpStatusError } from './website.js';
import type { GuardedFetchOptions } from './website.js';

export { stortingetGapMs };
export const stortingetHost = 'data.stortinget.no';
export const stortingetBase = `https://${stortingetHost}/eksport/`;
/** The first session both read: stortinget@1's cases and questions and the innstillinger. */
export const firstStortingetSession = '2011-2012';

/** After a 429, wait a minute before the same call again, this many times. */
export const stortingetRetryWaitMs = 60_000;
export const stortingetRetries = 5;
/** A budget innstilling's HTML is about 2 MB; a list or text far over that is not Stortinget's. */
export const stortingetMaxResponseBytes = 32 * 1024 * 1024;

/** One GET to data.stortinget.no: its status, and its body when the status is 200. */
export type StortingetRequest = (
  url: string,
  signal?: AbortSignal,
) => Promise<{ status: number; body: string }>;

/** A request through ingest's egress guard, to data.stortinget.no only. */
export const guardedStortingetRequest =
  (web: GuardedFetchOptions = {}): StortingetRequest =>
  async (url, signal) => {
    try {
      const fetched = await guardedFetchBytes(
        url,
        { ...defaultFetchPolicy, allowedHosts: new Set([stortingetHost]), readTimeoutMs: 120_000 },
        stortingetMaxResponseBytes,
        { ...web, ...(signal ? { signal } : {}) },
      );
      return { status: 200, body: new TextDecoder().decode(fetched.bytes) };
    } catch (error) {
      if (error instanceof HttpStatusError) return { status: error.status, body: '' };
      throw error;
    }
  };

export interface StortingetClientOptions {
  request: StortingetRequest;
  /** The pacer every Stortinget call of this process waits its turn in. */
  pacer: HostPacer;
  /** How a wait after a 429 sleeps; a fake in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Asked after each turn and before its call, such as whether the sync still holds its lease. */
  before?: () => Promise<void>;
  signal?: AbortSignal;
}

const pause = (ms: number) =>
  new Promise<void>((done) => setTimeout(done, ms).unref?.() ?? undefined);

export interface StortingetClient {
  /** The body of one export, such as `publikasjon` with `format=html`. */
  text(path: string, query: Record<string, string>): Promise<string>;
  /** One export as JSON. */
  json(path: string, query: Record<string, string>): Promise<unknown>;
}

/** Each call waits its turn in the pacer; a 429 waits a minute, five times, before it fails. */
export const stortingetClient = (options: StortingetClientOptions): StortingetClient => {
  const sleep = options.sleep ?? pause;
  const text = async (path: string, query: Record<string, string>) => {
    const url = `${stortingetBase}${path}?${new URLSearchParams(query)}`;
    for (let attempt = 0; ; attempt += 1) {
      options.signal?.throwIfAborted();
      await options.pacer.take(url, options.signal ? { signal: options.signal } : {});
      await options.before?.();
      const response = await options.request(url, options.signal);
      if (response.status === 429 && attempt < stortingetRetries) {
        await sleep(stortingetRetryWaitMs);
        continue;
      }
      if (response.status !== 200)
        throw new Error(`data.stortinget.no answered HTTP ${response.status} for ${path}`);
      options.pacer.served(url);
      return response.body;
    }
  };
  return {
    text,
    json: async (path, query) => {
      const body = await text(path, { ...query, format: 'json' });
      try {
        return JSON.parse(body) as unknown;
      } catch {
        throw new Error(`data.stortinget.no answered ${path} with something that is not JSON`);
      }
    },
  };
};
