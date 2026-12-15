import {
  syncStortinget,
  type ConfigEntryStore,
  type GuardedRequest,
  type StortingetStore,
  type StortingetSync,
} from '@genai/composition';
import type { HostPacer } from '@genai/ingest';

/** data.stortinget.no into the store for stortinget@1, nightly and at start, on one replica (ADR 0082). */

export interface StortingetJobDeps {
  configEntries: ConfigEntryStore;
  store: StortingetStore;
  guard: GuardedRequest;
  /** The host pacer the stortinget source's calls wait in too (issue 1322). */
  pacer?: HostPacer;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Asked with `tryAcquire` before each call (its cached `held` lapses after 15 s). */
  lease?: { tryAcquire(): Promise<boolean> };
}

export const onStortingetStale =
  (log: StortingetJobDeps['log']) =>
  (sync: StortingetSync): void =>
    log('stortinget stale', { ...sync });

/** One sync at a time: a night that comes during the hours-long first fill is skipped. */
export const stortingetJob = (deps: StortingetJobDeps) => {
  let running = false;
  const run = async (missingOnly: boolean) => {
    if (running) {
      deps.log('stortinget skipped', { reason: 'a sync is still running' });
      return;
    }
    running = true;
    try {
      const result = await syncStortinget({
        configEntries: deps.configEntries,
        store: deps.store,
        guard: deps.guard,
        ...(deps.pacer ? { pacer: deps.pacer } : {}),
        now: deps.now ?? (() => new Date()),
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        ...(missingOnly ? { missingOnly } : {}),
        ...(deps.lease ? { held: deps.lease.tryAcquire.bind(deps.lease) } : {}),
        onStale: onStortingetStale(deps.log),
        onSession: (session, r) => deps.log('stortinget session', { session, ...r }),
      });
      deps.log(
        'stortinget',
        result.ok
          ? { read: result.read, ...(result.failed ? { failed: result.failed } : {}) }
          : { error: result.error },
      );
    } finally {
      running = false;
    }
  };
  return {
    /** The current and previous session again, and any older one not stored yet. */
    nightly: () => run(false),
    /** Every session not stored yet, newest first; `leaseRetry` waits out a deploy's old replica. */
    atStart: async (
      lease?: { tryAcquire(): Promise<boolean> },
      leaseRetry?: { times: number; wait: () => Promise<void> },
    ) => {
      for (let attempt = 0; lease && !(await lease.tryAcquire()); attempt += 1) {
        if (attempt >= (leaseRetry?.times ?? 0)) return;
        await leaseRetry?.wait();
      }
      await run(true);
    },
  };
};
