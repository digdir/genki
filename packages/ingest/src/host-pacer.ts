import { kudosDownloadFirstWaitMs, kudosDownloadLongestWaitMs } from './kudos-downloads.js';
import { retryAfterMs } from './kudos.js';
import {
  guardedFetchText,
  HttpStatusError,
  robotsProductToken,
  websiteFetchPolicy,
  type GuardedFetchOptions,
  type WebPace,
} from './website.js';

/** Every website and CELLAR request waits its host's turn here, shared by all jobs (issue 1399). */
export interface HostPacer {
  /** Waits until one more request to the URL's host keeps its pace, and counts it. */
  take(url: string, options?: HostTurnOptions): Promise<void>;
  /** Holds the host after a 429 or 503 and counts a 403; throws past the limit, or a pipeline's block. */
  refused(url: string, refusal: HttpStatusError, heldMs: number, pipeline?: string): number;
  /** Told that the host answered, so the next refusal backs off from the start again. */
  served(url: string, pipeline?: string): void;
  /** Each host's requests, waits and refusals since the last call, which starts them again (issue 1376). */
  tally?(): HostTally[];
}

/** What one host's requests met since the pacer was last asked: never a path or query. */
export interface HostTally {
  host: string;
  /** Requests given a turn. */
  requests: number;
  /** The time those requests waited for their turns, summed. */
  waitedMs: number;
  /** 403, 429 and 503 answers the host gave. */
  refused: number;
}

export interface HostTurnOptions {
  /** A pipeline's own slower pace, in milliseconds; never faster than the host's. */
  paceMs?: number;
  /** Whose pace it is, so one pipeline's pace never holds up another's requests. */
  pipeline?: string;
  signal?: AbortSignal;
  /** The fetch and resolver the request itself uses, for reading the host's robots.txt. */
  web?: GuardedFetchOptions;
}

/** One wait worth logging: the host and how long, never the path or query. */
export interface HostWait {
  host: string;
  waitMs: number;
  /** `turn`, `crawl-delay`, or the refusal, such as `HTTP 403 cf-mitigated=challenge`. */
  cause: string;
}

export interface HostPacerOptions {
  /** The least time between two requests to one host; one second unless a test says otherwise. */
  intervalMs?: number;
  /** A host's own gap where its operator names one, in place of `intervalMs`; `hostGapsMs` by default. */
  hostGapsMs?: Readonly<Record<string, number>>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** From 0 to 1, for the backoff's jitter. */
  random?: () => number;
  /** Reads robots.txt at the request's origin, or nothing when it has none. */
  readRobots?: (origin: string, web: GuardedFetchOptions) => Promise<string | undefined>;
  /** Told of every wait over `logOverMs`, every hold and every Crawl-delay read. */
  onWait?: (wait: HostWait) => void;
  logOverMs?: number;
  /** How long one request may be held by its host's refusals before it fails. */
  holdLimitMs?: number;
  /** 403 or 429 answers in a row that block a pipeline at a host; `hostBlockRefusals` by default. */
  blockRefusals?: number;
}

/** A host that refused one pipeline's requests `hostBlockRefusals` times in a row; never names a path. */
export class HostBlocked extends Error {
  override readonly name = 'HostBlocked';
  constructor(
    readonly host: string,
    readonly status: number,
    readonly refusals: number,
    /** The `cf-mitigated` header of the last 403, such as `challenge`. */
    readonly mitigated?: string,
  ) {
    super(
      `${host} refused ${refusals} requests in a row (HTTP ${status}${mitigated ? `, cf-mitigated: ${mitigated}` : ''})`,
    );
  }
}

/** The `HostBlocked` an error is, or was caused by. */
export const hostBlockedOf = (error: unknown): HostBlocked | undefined => {
  for (let at = error, depth = 0; at instanceof Error && depth < 10; at = at.cause, depth += 1)
    if (at instanceof HostBlocked) return at;
  return undefined;
};

/** One request a second per host: the pace CELLAR's operators ask of automated clients. */
export const hostIntervalMs = 1000;
/** Stortinget allows 100 calls a minute and answers 429 above it: one call per 650 ms stays under. */
export const stortingetGapMs = 650;
/** regjeringen.no answered 403 after about 40 minutes of fetching (18 Dec); four seconds stays polite. */
export const regjeringenGapMs = 4000;
/** Hosts whose operators name their own limit, or that refused a faster pace, by hostname (issue 1322). */
export const hostGapsMs: Readonly<Record<string, number>> = {
  'data.stortinget.no': stortingetGapMs,
  'www.regjeringen.no': regjeringenGapMs,
};
/** This many 403 or 429 answers to one pipeline, with no other answer between them, is a block. */
export const hostBlockRefusals = 10;
/** A longer Crawl-delay counts as this: an index job lives 30 minutes. */
export const longestCrawlDelayMs = 60_000;
/** A request its host holds back longer than this fails, and the queue retries the job later. */
export const hostHoldLimitMs = 10 * 60_000;
/** Waits shorter than this are ordinary queueing and are not logged. */
export const hostWaitLogOverMs = 10_000;
/** How long a host's robots.txt is kept before it is read again. */
export const robotsKeptMs = 24 * 60 * 60_000;
/** A read that failed for a while, such as a timeout or a 5xx, is tried again after this. */
export const robotsRetryMs = 5 * 60_000;
const robotsMaxBytes = 512 * 1024;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Sleeps, or rejects with the signal's reason once it is aborted; leaves no listener behind. */
const sleepUnless = async (
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
) => {
  if (!signal) return sleep(ms);
  signal.throwIfAborted();
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', abort, { once: true });
    stop = () => signal.removeEventListener('abort', abort);
  });
  try {
    await Promise.race([sleep(ms), aborted]);
  } finally {
    stop();
  }
};

export const hostOfUrl = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return 'unknown';
  }
};

/** The scheme, host and port robots.txt is read from. */
const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return 'https://unknown';
  }
};

/** genki's robots.txt Crawl-delay in ms: a `genki` group replaces the `*` group (RFC 9309). */
export const crawlDelayOf = (robots: string): number | undefined => {
  let agents: string[] = [];
  let inRules = false;
  let namesGenki = false;
  let genki: number | undefined;
  let everyone: number | undefined;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
      if (value.toLowerCase() === robotsProductToken) namesGenki = true;
      continue;
    }
    inRules = true;
    if (key !== 'crawl-delay') continue;
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    if (agents.includes(robotsProductToken)) genki ??= seconds;
    if (agents.includes('*')) everyone ??= seconds;
  }
  const seconds = namesGenki ? genki : everyone;
  return seconds === undefined ? undefined : Math.min(seconds * 1000, longestCrawlDelayMs);
};

/** A sure answer about robots.txt: the host has none, refuses it, or sends it elsewhere. */
const robotsAnswered = (error: unknown) =>
  (error instanceof HttpStatusError && error.status < 500) ||
  (error instanceof Error &&
    /^(Too many redirects|Redirect without a location)/.test(error.message));

/** robots.txt over the request's own guard; no file, a 4xx or a redirect is no Crawl-delay. */
const guardedRobots = async (origin: string, web: GuardedFetchOptions) => {
  const url = `${origin}/robots.txt`;
  const unpaced = { ...web };
  delete unpaced.pace;
  try {
    return await guardedFetchText(
      url,
      websiteFetchPolicy({ sitemapUrl: url, limits: { maxRedirects: 0 } }),
      robotsMaxBytes,
      unpaced,
    );
  } catch (error) {
    // A timeout or a 5xx says nothing about the file, so the pacer tries again later.
    if (web.signal?.aborted || !robotsAnswered(error)) throw error;
    return undefined;
  }
};

interface HostState {
  /** When the host's last slot was given. */
  last: number;
  heldUntil: number;
  refusedInARow: number;
  crawlDelayMs: number;
  robotsReadAt: number;
  queue: Promise<void>;
}

interface Lane {
  last: number;
  queue: Promise<void>;
}

/** Runs `work` after everything queued before it; a failure does not stop the queue. */
const queued = (line: { queue: Promise<void> }, work: () => Promise<void>) => {
  const next = line.queue.then(work);
  line.queue = next.catch(() => undefined);
  return next;
};

/** The work, or the signal's reason as soon as it is aborted; the queue goes on without it. */
const raced = (work: Promise<void>, signal: AbortSignal | undefined) => {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(signal.reason as Error);
  }
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', abort, { once: true });
    stop = () => signal.removeEventListener('abort', abort);
  });
  work.catch(() => undefined);
  return Promise.race([work, aborted]).finally(stop);
};

/** One slot per host and interval, in the order asked; a slot counts as given, not as read. */
export const hostPacer = (options: HostPacerOptions = {}): HostPacer => {
  const interval = options.intervalMs ?? hostIntervalMs;
  const gaps = options.hostGapsMs ?? hostGapsMs;
  const gapOf = (host: string) => gaps[host] ?? interval;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? pause;
  const random = options.random ?? Math.random;
  const readRobots = options.readRobots ?? guardedRobots;
  const logOver = options.logOverMs ?? hostWaitLogOverMs;
  const holdLimit = options.holdLimitMs ?? hostHoldLimitMs;
  const blockAfter = options.blockRefusals ?? hostBlockRefusals;
  /** 403 and 429 answers to one pipeline at one host since it last had another answer. */
  const blocking = new Map<string, number>();
  const hosts = new Map<string, HostState>();
  const tallies = new Map<string, HostTally>();
  const tallyOf = (host: string) => {
    let tally = tallies.get(host);
    if (!tally) {
      tally = { host, requests: 0, waitedMs: 0, refused: 0 };
      tallies.set(host, tally);
    }
    return tally;
  };

  const stateOf = (host: string) => {
    let state = hosts.get(host);
    if (!state) {
      state = {
        last: -Infinity,
        heldUntil: 0,
        refusedInARow: 0,
        crawlDelayMs: 0,
        robotsReadAt: -Infinity,
        queue: Promise.resolve(),
      };
      hosts.set(host, state);
    }
    return state;
  };

  /** Sleeps until `gap` after the host's last slot and past its hold, then counts the slot. */
  const slot = async (host: string, state: HostState, gap: number, signal?: AbortSignal) => {
    for (;;) {
      const start = now();
      const at = Math.max(start, state.last + gap, state.heldUntil);
      const wait = at - start;
      if (wait <= 0) {
        state.last = start;
        return;
      }
      if (wait > logOver) options.onWait?.({ host, waitMs: wait, cause: 'turn' });
      const heldUntil = state.heldUntil;
      await sleepUnless(sleep, wait, signal);
      // A hold set while this request slept holds it too.
      if (state.heldUntil === heldUntil) {
        // A timer can wake late; the next request counts from when this one really goes.
        state.last = Math.max(at, now());
        return;
      }
    }
  };

  const lanes = new Map<string, Lane>();
  const laneOf = (key: string) => {
    let lane = lanes.get(key);
    if (!lane) {
      lane = { last: -Infinity, queue: Promise.resolve() };
      lanes.set(key, lane);
    }
    return lane;
  };

  /** One host turn: robots.txt when it is due, then a slot at the host's own gap. */
  const hostTurn = async (
    host: string,
    origin: string,
    state: HostState,
    turn: HostTurnOptions,
    asked: number,
  ) => {
    turn.signal?.throwIfAborted();
    if (now() - state.robotsReadAt >= robotsKeptMs) {
      // Reading robots.txt is a request to the host too, so it takes a slot of its own.
      await slot(host, state, Math.max(gapOf(host), state.crawlDelayMs), turn.signal);
      try {
        const robots = await readRobots(origin, {
          ...turn.web,
          ...(turn.signal ? { signal: turn.signal } : {}),
        });
        state.robotsReadAt = now();
        const delay = robots === undefined ? undefined : crawlDelayOf(robots);
        state.crawlDelayMs = delay !== undefined && delay > gapOf(host) ? delay : 0;
        if (state.crawlDelayMs)
          options.onWait?.({ host, waitMs: state.crawlDelayMs, cause: 'crawl-delay' });
      } catch {
        turn.signal?.throwIfAborted();
        // The last Crawl-delay stays; the file is read again after a short while, not a day.
        state.robotsReadAt = now() - robotsKeptMs + robotsRetryMs;
      }
    }
    await slot(host, state, Math.max(gapOf(host), state.crawlDelayMs), turn.signal);
    // Counted once its turn is given, with all it waited since it asked (issue 1376).
    const tally = tallyOf(host);
    tally.requests += 1;
    tally.waitedMs += now() - asked;
  };

  /** Holds the host after a 429 or 503 with the Kudos downloads' backoff, or its Retry-After. */
  const backoff = (host: string, state: HostState, refusal: HttpStatusError) => {
    state.refusedInARow += 1;
    const ceiling = Math.min(
      kudosDownloadLongestWaitMs,
      kudosDownloadFirstWaitMs * 2 ** Math.min(state.refusedInARow - 1, 30),
    );
    let wait = Math.round(random() * ceiling);
    if (refusal.retryAfter !== undefined)
      wait = Math.max(wait, retryAfterMs(refusal.retryAfter, now()));
    // Held first, so other jobs wait even when this request gives up; never past the limit.
    state.heldUntil = Math.max(state.heldUntil, now() + Math.min(wait, holdLimit));
    const mitigated = refusal.mitigated ? ` cf-mitigated=${refusal.mitigated}` : '';
    options.onWait?.({ host, waitMs: wait, cause: `HTTP ${refusal.status}${mitigated}` });
    return wait;
  };

  return {
    take(url, turn = {}) {
      const host = hostOfUrl(url);
      const origin = originOf(url);
      const state = stateOf(host);
      const { paceMs, signal } = turn;
      const asked = now();
      if (!paceMs || paceMs <= gapOf(host))
        return raced(
          queued(state, () => hostTurn(host, origin, state, turn, asked)),
          signal,
        );
      // A slower pace waits in its pipeline's own lane, then takes an ordinary host turn.
      const lane = laneOf(`${turn.pipeline ?? ''}\n${host}`);
      return raced(
        queued(lane, async () => {
          const wait = lane.last + paceMs - now();
          if (wait > 0) await sleepUnless(sleep, wait, signal);
          await raced(
            queued(state, () => hostTurn(host, origin, state, turn, asked)),
            signal,
          );
          lane.last = now();
        }),
        signal,
      );
    },
    refused(url, refusal, heldMs, pipeline) {
      const host = hostOfUrl(url);
      const state = stateOf(host);
      tallyOf(host).refused += 1;
      const mitigated = refusal.mitigated ? ` cf-mitigated=${refusal.mitigated}` : '';
      const counted = pipeline !== undefined && (refusal.status === 403 || refusal.status === 429);
      const key = `${pipeline ?? ''}\n${host}`;
      const inARow = counted ? (blocking.get(key) ?? 0) + 1 : 0;
      if (counted) blocking.set(key, inARow);
      // A 403 is one page's answer: it holds no other request to the host.
      const wait = refusal.status === 403 ? 0 : backoff(host, state, refusal);
      if (refusal.status === 403)
        options.onWait?.({ host, waitMs: 0, cause: `HTTP 403${mitigated}` });
      // Stays blocked until the host answers this pipeline otherwise, so each job left stops too.
      if (counted && inARow >= blockAfter)
        throw new HostBlocked(host, refusal.status, inARow, refusal.mitigated);
      if (heldMs + wait > holdLimit) throw refusal;
      return heldMs + wait;
    },
    served(url, pipeline) {
      const host = hostOfUrl(url);
      blocking.delete(`${pipeline ?? ''}\n${host}`);
      const state = hosts.get(host);
      if (state) state.refusedInARow = 0;
    },
    tally() {
      const all = [...tallies.values()];
      tallies.clear();
      return all;
    },
  };
};

/** The pace of one website source's requests: the host pacer, at the pipeline's own pace if slower. */
export const webPace = (pacer: HostPacer, paceSeconds?: number, pipeline?: string): WebPace => ({
  turn: (url, web) =>
    pacer.take(url, {
      ...(paceSeconds ? { paceMs: paceSeconds * 1000 } : {}),
      ...(pipeline ? { pipeline } : {}),
      ...(web.signal ? { signal: web.signal } : {}),
      web,
    }),
  refused: (url, refusal, heldMs) => pacer.refused(url, refusal, heldMs, pipeline ?? ''),
  served: (url) => pacer.served(url, pipeline ?? ''),
});

/** The pacer every website and CELLAR request in this process goes through, unless one is passed. */
export const processHostPacer = hostPacer();
