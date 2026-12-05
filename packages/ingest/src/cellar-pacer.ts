/**
 * Every request a cellar source sends to CELLAR waits its turn here, one a second (issue 1376): the
 * listing's SPARQL queries, each text fetch and each redirect hop alike. The worker builds one and
 * gives it to every cellar listing and index job it runs, so jobs side by side share the pace.
 */
export interface CellarPacer {
  /** Waits until one more request keeps the pace, and counts it. */
  take(): Promise<void>;
}

export interface CellarPacerOptions {
  /** The least time between two requests; one second unless a test says otherwise. */
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called with each wait, so a worker can log how long its jobs queue for CELLAR. */
  onWait?: (ms: number) => void;
}

/** One request a second: the pace CELLAR's operators ask of automated clients, and our measure's. */
export const cellarIntervalMs = 1000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Hands out one slot per interval, in the order asked. Each slot is counted as given, not as read
 * after the wait, so a clock that only moves when the pacer sleeps cannot make it spin.
 */
export const cellarPacer = (options: CellarPacerOptions = {}): CellarPacer => {
  const interval = options.intervalMs ?? cellarIntervalMs;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? pause;
  let next = -Infinity;
  let queue = Promise.resolve();
  return {
    take() {
      const turn = queue.then(async () => {
        const start = now();
        const at = Math.max(start, next);
        next = at + interval;
        const wait = at - start;
        if (wait > 0) {
          options.onWait?.(wait);
          await sleep(wait);
        }
      });
      queue = turn.catch(() => undefined);
      return turn;
    },
  };
};
