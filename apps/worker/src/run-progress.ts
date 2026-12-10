import type { HostPacer } from '@genai/ingest';

export type ProgressLog = (msg: string, fields: Record<string, unknown>) => void;

/** The steps of an index job whose time the progress line sums (issue 1376). */
export type TimedStep = 'fetch' | 'embed' | 'store';

/** One index or fill job's part of its run's progress line. */
export interface JobProgress {
  /** The job read the page its first fetch kept, instead of fetching it again. */
  kept(): void;
  /** The job ended waiting on its file's parts or conversion. */
  waiting(): void;
  took(step: TimedStep, ms: number): void;
  ended(): void;
}

export interface RunProgress {
  started(run: { id: string; dataset: string }): JobProgress;
  stored(run: string, chunks: number): void;
  stop(): void;
}

interface Tally {
  dataset: string;
  stored: number;
  chunks: number;
  active: number;
  jobs: number;
  waiting: number;
  kept: number;
  fetchMs: number;
  embedMs: number;
  storeMs: number;
}

const minuteCounts = {
  stored: 0,
  chunks: 0,
  jobs: 0,
  waiting: 0,
  kept: 0,
  fetchMs: 0,
  embedMs: 0,
  storeMs: 0,
};

/**
 * The once-a-minute `knowledge run progress` line of each run this worker writes: documents stored,
 * jobs ended, and the time they spent fetching, embedding and storing, summed over the minute
 * (issue 1376). It names runs and datasets only, never a document, URL or path.
 */
export const runProgress = (log: ProgressLog, everyMs = 60_000): RunProgress => {
  const runs = new Map<string, Tally>();
  const flush = () => {
    for (const [run, tally] of runs) {
      if (tally.stored > 0 || tally.active > 0 || tally.jobs > 0)
        log('knowledge run progress', {
          run,
          dataset: tally.dataset,
          stored: tally.stored,
          chunks: tally.chunks,
          active: tally.active,
          jobs: tally.jobs,
          waiting: tally.waiting,
          kept: tally.kept,
          fetchMs: Math.round(tally.fetchMs),
          embedMs: Math.round(tally.embedMs),
          storeMs: Math.round(tally.storeMs),
        });
      if (tally.active === 0) runs.delete(run);
      else Object.assign(tally, minuteCounts);
    }
  };
  const timer = setInterval(flush, everyMs);
  timer.unref?.();
  const tallyOf = (run: string, dataset = '') => {
    const found = runs.get(run);
    if (found) return found;
    const tally = { dataset, active: 0, ...minuteCounts };
    runs.set(run, tally);
    return tally;
  };
  return {
    started: ({ id, dataset }) => {
      const tally = tallyOf(id, dataset);
      tally.active += 1;
      let ended = false;
      // A job's counts go to its run's tally of the minute they happen in.
      const current = () => tallyOf(id, dataset);
      return {
        kept: () => {
          current().kept += 1;
        },
        waiting: () => {
          current().waiting += 1;
        },
        took: (step, ms) => {
          current()[`${step}Ms`] += ms;
        },
        ended: () => {
          if (ended) return;
          ended = true;
          const now = current();
          now.active -= 1;
          now.jobs += 1;
        },
      };
    },
    stored: (run, chunks) => {
      const tally = tallyOf(run);
      tally.stored += 1;
      tally.chunks += chunks;
    },
    stop: () => clearInterval(timer),
  };
};

/**
 * The once-a-minute `host pacer` line of each host this worker's pacer gave turns to: its requests,
 * the time they waited for their turns, and its refusals (issue 1376). It names the host only.
 */
export const hostProgress = (
  pacer: Pick<HostPacer, 'tally'>,
  log: ProgressLog,
  everyMs = 60_000,
): { stop(): void } => {
  const timer = setInterval(() => {
    for (const tally of pacer.tally?.() ?? [])
      if (tally.requests > 0 || tally.refused > 0)
        log('host pacer', {
          host: tally.host,
          requests: tally.requests,
          waitedMs: Math.round(tally.waitedMs),
          refused: tally.refused,
        });
  }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
};
