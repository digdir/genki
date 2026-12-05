import {
  syncStortinget,
  type ConfigEntryStore,
  type GuardedRequest,
  type StortingetStore,
  type StortingetSync,
} from '@genai/composition';

/** data.stortinget.no into the store for stortinget@1, nightly and at start, on one replica (ADR 0082). */

export interface StortingetJobDeps {
  configEntries: ConfigEntryStore;
  store: StortingetStore;
  guard: GuardedRequest;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /**
   * The lease the sync runs under, asked before each call: a sync stops once it is lost. Its
   * `tryAcquire`, not its cached `held`, which lapses 15 s after the last check.
   */
  lease?: { tryAcquire(): Promise<boolean> };
}

export const onStortingetStale =
  (log: StortingetJobDeps['log']) =>
  (sync: StortingetSync): void =>
    log('stortinget stale', { ...sync });

/**
 * One sync at a time in this process: the first fill from 2011-2012 takes hours (about 51 minutes
 * a session at Stortinget's 100 calls a minute), so a night that comes while it runs is skipped.
 */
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
    /**
     * Every session not stored yet, newest first. During a deploy the replica being replaced holds
     * the lease for a few minutes, so with `leaseRetry` it tries again.
     */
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
