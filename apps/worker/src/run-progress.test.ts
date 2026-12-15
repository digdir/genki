import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostPacer, HttpStatusError } from '@genai/ingest';
import { hostProgress, runProgress } from './run-progress.js';

describe('the run progress line', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the run progress line sums each step's time and counts jobs that waited on parts and jobs that read kept bytes", () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const lines: Record<string, unknown>[] = [];
    const progress = runProgress((msg, fields) => lines.push({ msg, ...fields }));
    try {
      const run = { id: 'run-1', dataset: 'digdir/eu-documents' };
      // A first job fetches the page and waits on its parts.
      const first = progress.started(run);
      first.took('fetch', 1200);
      first.waiting();
      first.ended();
      // The job after the wait reads the kept bytes, embeds and stores.
      const second = progress.started(run);
      second.kept();
      second.took('fetch', 30);
      second.took('embed', 400);
      second.took('store', 250);
      second.took('store', 50);
      progress.stored(run.id, 12);
      second.ended();

      vi.advanceTimersByTime(60_000);
      expect(lines).toEqual([
        {
          msg: 'knowledge run progress',
          run: 'run-1',
          dataset: 'digdir/eu-documents',
          stored: 1,
          chunks: 12,
          active: 0,
          jobs: 2,
          waiting: 1,
          kept: 1,
          fetchMs: 1230,
          embedMs: 400,
          storeMs: 300,
        },
      ]);

      // Each minute counts its own jobs; a run with none left logs nothing more.
      vi.advanceTimersByTime(60_000);
      expect(lines).toHaveLength(1);
    } finally {
      progress.stop();
    }
  });

  it('the timing lines carry no URL, path or title', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const lines: Record<string, unknown>[] = [];
    const progress = runProgress((msg, fields) => lines.push({ msg, ...fields }));
    try {
      const job = progress.started({ id: 'run-1', dataset: 'digdir/eu-documents' });
      job.took('fetch', 10);
      job.ended();
      vi.advanceTimersByTime(60_000);
      expect(Object.keys(lines[0] ?? {}).sort()).toEqual(
        [
          'active',
          'chunks',
          'dataset',
          'embedMs',
          'fetchMs',
          'jobs',
          'kept',
          'msg',
          'run',
          'storeMs',
          'stored',
          'waiting',
        ].sort(),
      );
    } finally {
      progress.stop();
    }
  });

  it("the pacer logs each host's requests, wait and refusals once a minute", async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let clock = 0;
    const pacer = hostPacer({
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      random: () => 1,
      readRobots: async () => undefined,
    });
    const lines: Record<string, unknown>[] = [];
    const logging = hostProgress(pacer, (msg, fields) => lines.push({ msg, ...fields }));
    try {
      // Three jobs ask CELLAR at once: one slot for robots.txt, then one a second.
      const cellar = 'https://publications.europa.eu/resource/celex/32016R0679';
      await Promise.all([1, 2, 3].map(() => pacer.take(cellar)));
      pacer.refused(cellar, new HttpStatusError(429, 'CELLAR answered HTTP 429', '5'), 0);
      await pacer.take('https://data.stortinget.no/eksport/publikasjon?publikasjonid=inns-1');

      vi.advanceTimersByTime(60_000);
      expect(lines).toEqual([
        {
          msg: 'host pacer',
          host: 'publications.europa.eu',
          requests: 3,
          // After robots.txt's slot at 0 s, the three go at 1, 2 and 3 s, all asked at 0 s.
          waitedMs: 6000,
          refused: 1,
        },
        {
          msg: 'host pacer',
          host: 'data.stortinget.no',
          requests: 1,
          // Its own robots.txt slot, then its gap of 650 ms.
          waitedMs: 650,
          refused: 0,
        },
      ]);

      // A minute with no requests logs nothing.
      vi.advanceTimersByTime(60_000);
      expect(lines).toHaveLength(2);
    } finally {
      logging.stop();
    }
  });
});
