import {
  convertPriority,
  InMemoryJobQueue,
  knowledgeBuildQueue,
  knowledgeCheckQueue,
  knowledgeFillQueue,
  queueWork,
  type Job,
  type JobData,
  type QueueDefinition,
} from '@genai/jobs';
import type { DatasetConfig } from '@genai/port-knowledge';
import { describe, expect, it, vi } from 'vitest';
import {
  buildProgressMs,
  buildWork,
  cancelHeavyWork,
  checkWork,
  finishRun,
  givingWay,
  heavyRunning,
  heavyWindow,
  recallMargin,
  rebuildDeadShare,
  recallQueries,
  runVacuum,
  type HeavyDeps,
  type HeavyServer,
} from './heavy-work.js';

// November: Oslo is UTC+1, so the default window 01:00-06:00 is 00:00-05:00 UTC.
const day = new Date('2026-11-03T13:00:00Z');
const night = new Date('2026-11-04T01:30:00Z');
const nextStart = '2026-11-04T00:00:00.000Z';

const dataset: DatasetConfig = {
  id: '991825827/docs',
  filters: {},
  options: {},
  generation: 'g-docs-1',
  embedding: { model: 'fake/embed', dimensions: 8 },
};

const server = (overrides: Partial<HeavyServer> = {}): HeavyServer => ({
  state: vi.fn(async () => 'attached' as const),
  chunks: vi.fn(async () => 10),
  missingTable: vi.fn(async () => undefined),
  vacuum: vi.fn(async () => undefined),
  build: vi.fn(async () => undefined),
  reindex: vi.fn(async () => undefined),
  prewarm: vi.fn(async () => 1),
  toFreeze: vi.fn(async () => []),
  progress: vi.fn(async () => ({ phase: 'building index', blocks: '10/40' })),
  cancel: vi.fn(async () => undefined),
  terminate: vi.fn(async () => undefined),
  analyze: vi.fn(async () => undefined),
  recall: vi.fn(async () => ({ recall: 0.995, queries: 200, cut: false })),
  baseline: vi.fn(async (_g: string, measured: number) => measured),
  datasetOf: vi.fn(async () => dataset.id),
  ...overrides,
});

interface Sent {
  queue: string;
  data: JobData;
  startAfter?: Date;
}

const deps = (overrides: Partial<HeavyDeps> = {}, at = day) => {
  const sent: Sent[] = [];
  const worked: string[] = [];
  const concurrency: Record<string, number | undefined> = {};
  const stopped: string[] = [];
  const retimed: { queues: string[]; startAfter: Date; priority?: number }[] = [];
  const scheduled: { queue: string; cron: string; tz: string }[] = [];
  const d: HeavyDeps = {
    server: server(),
    queue: {
      send: async (queue: QueueDefinition, data: JobData, options = {}) => {
        sent.push({
          queue: queue.name,
          data,
          ...(options.startAfter ? { startAfter: options.startAfter } : {}),
        });
        return 'job';
      },
      work: async (queue: QueueDefinition, _handler, options) => {
        worked.push(queue.name);
        concurrency[queue.name] = options?.concurrency;
        return async () => {
          stopped.push(queue.name);
        };
      },
      retime: async (queues: QueueDefinition[], startAfter: Date, options = {}) => {
        retimed.push({
          queues: queues.map((q) => q.name),
          startAfter,
          ...(options.priority === undefined ? {} : { priority: options.priority }),
        });
        return 0;
      },
      schedule: async (queue: QueueDefinition, cron: string, _data, options) => {
        scheduled.push({ queue: queue.name, cron, tz: options.tz });
      },
    } as HeavyDeps['queue'],
    window: () => '01:00-06:00',
    threshold: () => 100,
    datasets: () => [dataset],
    now: () => at,
    log: () => undefined,
    ...overrides,
  };
  return { deps: d, sent, worked, concurrency, stopped, retimed, scheduled };
};

const job = <T extends JobData>(queue: QueueDefinition<T>, data: T): Job<T> => ({
  id: crypto.randomUUID(),
  queue: queue.name,
  data,
  retryCount: 0,
  signal: new AbortController().signal,
});

const noop = (queue: QueueDefinition) => queueWork(queue, async () => undefined);

describe('heavy work waits for the night window', () => {
  it('a heavy job does not start outside the night window', async () => {
    const t = deps({ server: server({ chunks: vi.fn(async () => 500) }) });
    expect(await runVacuum(t.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1')).toBe('sent');
    expect(t.sent).toEqual([
      {
        queue: 'knowledge.build',
        data: { tenant: '991825827', generation: 'g-docs-1', kind: 'vacuum', run: 'run-1' },
        startAfter: new Date(nextStart),
      },
    ]);
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    expect(t.worked).toEqual([]);
  });

  it('work above the heavy threshold waits for the window and work below it does not', async () => {
    const below = deps({ server: server({ chunks: vi.fn(async () => 100) }) });
    expect(await runVacuum(below.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1')).toBe(
      'done',
    );
    expect(below.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ analyze: true }),
    );
    expect(below.sent).toEqual([]);
    const above = deps({ server: server({ chunks: vi.fn(async () => 101) }) });
    expect(await runVacuum(above.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1')).toBe(
      'sent',
    );
    expect(above.deps.server.vacuum).not.toHaveBeenCalled();
  });

  it('VACUUM outside the window is throttled', async () => {
    const byDay = deps();
    await runVacuum(byDay.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1');
    expect(byDay.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ throttled: true }),
    );
    const byNight = deps({}, night);
    await runVacuum(byNight.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1');
    expect(byNight.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ throttled: false }),
    );
  });

  it('with the night window set to always, heavy jobs start at once', async () => {
    const t = deps({ window: () => 'always', server: server({ chunks: vi.fn(async () => 500) }) });
    await runVacuum(t.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1');
    expect(t.sent[0]?.startAfter).toEqual(day);
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    expect(t.worked).toEqual(['knowledge.build', 'knowledge.fill']);
  });

  it('fill jobs are worked in the window as many at a time as their work asks', async () => {
    const t = deps({ window: () => 'always' });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: queueWork(knowledgeFillQueue, async () => undefined, { concurrency: 8 }),
    });
    await window.tick();
    expect(t.concurrency).toEqual({ 'knowledge.build': undefined, 'knowledge.fill': 8 });
  });

  it('a change of the night window moves waiting heavy jobs to its next start', async () => {
    let setting = '01:00-06:00';
    const t = deps({ window: () => setting });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    await window.tick();
    setting = 'always';
    await window.tick();
    expect(t.retimed.filter((r) => r.queues.includes('knowledge.build'))).toEqual([
      { queues: ['knowledge.build', 'knowledge.fill'], startAfter: new Date(nextStart) },
      { queues: ['knowledge.build', 'knowledge.fill'], startAfter: day },
    ]);
  });

  it('a change of the night window moves waiting re-derive batches to its next start', async () => {
    let setting = '01:00-06:00';
    const t = deps({ window: () => setting });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    setting = 'always';
    await window.tick();
    expect(t.retimed.filter((r) => r.queues.includes('knowledge.rederive'))).toEqual([
      { queues: ['knowledge.rederive'], startAfter: new Date(nextStart) },
      { queues: ['knowledge.rederive'], startAfter: day },
    ]);
  });

  it("a change of the night window moves waiting replacement convert jobs, and leaves a run's own convert jobs as they are", async () => {
    let setting = 'always';
    const t = deps({ window: () => setting });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    setting = '01:00-06:00';
    await window.tick();
    // Only the lowest priority, which only a replacement run's convert jobs are sent at.
    expect(t.retimed.filter((r) => r.queues.includes('knowledge.convert'))).toEqual([
      { queues: ['knowledge.convert'], startAfter: day, priority: convertPriority.replacement },
      {
        queues: ['knowledge.convert'],
        startAfter: new Date(nextStart),
        priority: convertPriority.replacement,
      },
    ]);
    expect(convertPriority.replacement).toBeLessThan(
      Math.min(convertPriority.upload, convertPriority.run, convertPriority.candidate),
    );
  });

  it("the worker stops taking heavy jobs at the window's end", async () => {
    let at = night;
    const t = deps({ now: () => at });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    });
    await window.tick();
    expect(t.worked).toEqual(['knowledge.build', 'knowledge.fill']);
    at = new Date('2026-11-04T05:00:00Z');
    await window.tick();
    expect(t.stopped).toEqual(['knowledge.build', 'knowledge.fill']);
    await window.tick();
    expect(t.worked).toHaveLength(2);
  });

  it('schedules the nightly checks at the window start in Europe/Oslo', async () => {
    const t = deps({ window: () => '22:30-04:00' });
    await heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: noop(knowledgeFillQueue),
    }).tick();
    expect(t.scheduled).toEqual([
      { queue: knowledgeCheckQueue.name, cron: '30 22 * * *', tz: 'Europe/Oslo' },
    ]);
  });
});

describe("a run's end", () => {
  const run = { id: 'run-1', dataset: dataset.id } as Parameters<ReturnType<typeof finishRun>>[0];

  it('a heavy run sends its VACUUM once, then ends when that job has', async () => {
    const reports: Record<string, number>[] = [];
    const t = deps({ server: server({ chunks: vi.fn(async () => 500) }) });
    const finish = finishRun(t.deps, async (_id, counts) => {
      reports.push(counts);
    });
    expect(await finish(run)).toBe(false);
    expect(reports).toEqual([{ vacuumSent: 1 }]);
    expect(
      await finish({ ...run, report: { stored: 1, skipped: 0, failed: [], vacuumSent: 1 } }),
    ).toBe(true);
    expect(t.sent).toHaveLength(1);
  });

  it('a run of a dataset with no generation on the server ends without a VACUUM', async () => {
    const t = deps({ datasets: () => [] });
    expect(await finishRun(t.deps, async () => undefined)(run)).toBe(true);
    expect(t.deps.server.vacuum).not.toHaveBeenCalled();
  });

  it('a run whose VACUUM fails stays open for the next pass', async () => {
    const t = deps({
      server: server({ vacuum: vi.fn(async () => Promise.reject(new Error('connection reset'))) }),
    });
    expect(await finishRun(t.deps, async () => undefined)(run)).toBe(false);
    const gone = Object.assign(new Error('relation does not exist'), { code: '42P01' });
    const dropped = deps({ server: server({ chunks: vi.fn(async () => Promise.reject(gone)) }) });
    expect(await finishRun(dropped.deps, async () => undefined)(run)).toBe(true);
  });

  it('a cancelled run ends without building its standalone generation', async () => {
    const cancelled = {
      ...run,
      generation: 'g-20261104-7f3c2a',
      engineSwitch: 'docs:1',
      cancelRequestedAt: '2026-11-04T10:00:00Z',
    };
    const standalone = deps({
      server: server({ state: vi.fn(async () => 'standalone' as const) }),
    });
    expect(await finishRun(standalone.deps, async () => undefined)(cancelled)).toBe(true);
    expect(standalone.deps.server.build).not.toHaveBeenCalled();
    expect(standalone.sent).toEqual([]);
  });

  it("a new dataset's cancelled first run still builds the generation the catalog names", async () => {
    // Nothing drops the catalog's own generation, so searches need it attached.
    const cancelled = { ...run, cancelRequestedAt: '2026-11-04T10:00:00Z' };
    const standalone = deps({
      server: server({ state: vi.fn(async () => 'standalone' as const) }),
    });
    expect(await finishRun(standalone.deps, async () => undefined)(cancelled)).toBe(true);
    expect(standalone.deps.server.build).toHaveBeenCalled();
  });

  it('a run on a standalone generation ends by building and attaching it, as a build job above the heavy threshold', async () => {
    const switched: DatasetConfig = { ...dataset, generation: 'g-20261104-7f3c2a' };
    const own = { ...run, generation: 'g-20261104-7f3c2a', engineSwitch: 'docs:1' };
    // At or below the threshold: built and attached at once, then its VACUUM (ANALYZE).
    const small = deps({
      server: server({ state: vi.fn(async () => 'standalone' as const) }),
      datasetOfGeneration: async (g) => (g === switched.generation ? switched : undefined),
    });
    expect(await finishRun(small.deps, async () => undefined)(own)).toBe(true);
    expect(small.deps.server.build).toHaveBeenCalledWith(
      expect.objectContaining({ id: dataset.id }),
      'g-20261104-7f3c2a',
      expect.anything(),
    );
    expect(small.deps.server.vacuum).toHaveBeenCalledWith(
      'g-20261104-7f3c2a',
      expect.objectContaining({ analyze: true }),
    );
    expect(small.sent).toEqual([]);
    // Above it: a build job that names the run, which stays open until the job has ended.
    const reports: Record<string, number>[] = [];
    const large = deps({
      server: server({
        state: vi.fn(async () => 'standalone' as const),
        chunks: vi.fn(async () => 500),
      }),
      datasetOfGeneration: async () => switched,
    });
    expect(
      await finishRun(large.deps, async (_id, counts) => {
        reports.push(counts);
      })(own),
    ).toBe(false);
    expect(large.sent).toEqual([
      {
        queue: 'knowledge.build',
        data: { tenant: '991825827', generation: 'g-20261104-7f3c2a', kind: 'index', run: 'run-1' },
        startAfter: new Date(nextStart),
      },
    ]);
    expect(reports).toEqual([{ buildSent: 1 }]);
    expect(large.deps.server.build).not.toHaveBeenCalled();
    // The build job attached it: the run ends.
    const built = deps({ server: server({ state: vi.fn(async () => 'attached' as const) }) });
    expect(
      await finishRun(
        built.deps,
        async () => undefined,
      )({
        ...own,
        report: { stored: 1, skipped: 0, failed: [], buildSent: 1 },
      }),
    ).toBe(true);
    expect(built.deps.server.vacuum).not.toHaveBeenCalled();
  });

  it("a run on an attached generation vacuums that generation, not the dataset's active one", async () => {
    const t = deps();
    expect(
      await finishRun(t.deps, async () => undefined)({ ...run, generation: 'g-20261104-7f3c2a' }),
    ).toBe(true);
    expect(t.deps.server.vacuum).toHaveBeenCalledTimes(1);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-20261104-7f3c2a',
      expect.objectContaining({ analyze: true }),
    );
  });

  it('a VACUUM that waited too long for the lock is tried again on the next pass', async () => {
    const busy = Object.assign(new Error('canceling statement due to lock timeout'), {
      code: '55P03',
    });
    const t = deps({ server: server({ vacuum: vi.fn(async () => Promise.reject(busy)) }) });
    expect(await finishRun(t.deps, async () => undefined)(run)).toBe(false);
  });
});

describe("a run's closing VACUUM keeps search fast (#983)", () => {
  const closing = (at = day, overrides: Partial<HeavyDeps> = {}) => {
    const reports: { id: string; counts: Record<string, number> }[] = [];
    const t = deps(
      {
        window: () => 'always',
        vcores: 4,
        report: async (id, counts) => {
          reports.push({ id, counts });
        },
        ...overrides,
      },
      at,
    );
    return { ...t, reports };
  };
  const vacuumJob = job(knowledgeBuildQueue, {
    tenant: '991825827',
    generation: 'g-docs-1',
    kind: 'vacuum',
    run: 'run-1',
  });

  it("analyzes the generation's partitions before its closing VACUUM", async () => {
    const t = closing();
    await buildWork(t.deps).handler(vacuumJob);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ analyze: true }),
    );
  });

  it('asks for a rebuild of the HNSW index when the chunks written pass a fifth of the live ones', async () => {
    const t = closing();
    await buildWork(t.deps).handler(vacuumJob);
    expect(rebuildDeadShare).toBe(0.2);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ rebuildAbove: 0.2 }),
    );
  });

  it('throttles a VACUUM when the night window is always', async () => {
    const t = closing(night);
    await buildWork(t.deps).handler(vacuumJob);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ throttled: true }),
    );
    const small = closing(night);
    await runVacuum(small.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1');
    expect(small.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ throttled: true }),
    );
    const freeze = closing(night);
    await buildWork(freeze.deps).handler(
      job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-1', kind: 'freeze' }),
    );
    expect(freeze.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ freeze: true, throttled: true }),
    );
    const window = closing(night, { window: () => '01:00-06:00' });
    await buildWork(window.deps).handler(vacuumJob);
    expect(window.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ throttled: false }),
    );
  });

  it('keeps a finished VACUUM when its report cannot be written', async () => {
    const log = vi.fn();
    const t = closing(day, {
      log,
      report: async () => Promise.reject(new Error('connection terminated')),
    });
    await buildWork(t.deps).handler(vacuumJob);
    expect(log).toHaveBeenCalledWith(
      'knowledge run report failed',
      expect.objectContaining({ run: 'run-1' }),
    );
    expect(t.deps.server.prewarm).toHaveBeenCalled();
  });

  it('rebuilds with half the vCores outside a real night window', async () => {
    const t = closing();
    await buildWork(t.deps).handler(vacuumJob);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ maintenanceWorkers: 2 }),
    );
    const window = closing(night, { window: () => '01:00-06:00' });
    await buildWork(window.deps).handler(vacuumJob);
    expect(window.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ maintenanceWorkers: 3 }),
    );
  });

  it("logs a build job's start, then its phase and blocks every 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      let finish: () => void = () => undefined;
      const log = vi.fn();
      const slow = server({
        vacuum: vi.fn(
          (_g: string, options: { onBackend?: (pid: number) => void }) =>
            new Promise<undefined>((resolve) => {
              options.onBackend?.(4242);
              finish = () => resolve(undefined);
            }),
        ),
        progress: vi.fn(async () => ({ phase: 'vacuuming indexes', blocks: '120/900' })),
      });
      const t = closing(day, { server: slow, log });
      const running = buildWork(t.deps).handler(vacuumJob);
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toHaveBeenCalledWith(
        'knowledge build started',
        expect.objectContaining({ generation: 'g-docs-1', kind: 'vacuum', run: 'run-1' }),
      );
      await vi.advanceTimersByTimeAsync(buildProgressMs - 1_000);
      expect(log).not.toHaveBeenCalledWith('knowledge build progress', expect.anything());
      await vi.advanceTimersByTimeAsync(2_000);
      expect(log).toHaveBeenCalledWith(
        'knowledge build progress',
        expect.objectContaining({
          generation: 'g-docs-1',
          progress: { phase: 'vacuuming indexes', blocks: '120/900' },
        }),
      );
      finish();
      await running;
    } finally {
      vi.useRealTimers();
    }
  });

  it('vacuums a generation it just built without rebuilding the index it built', async () => {
    const t = closing(night, { window: () => '01:00-06:00' });
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, {
        tenant: '991825827',
        generation: 'g-docs-2',
        kind: 'index',
        run: 'run-1',
      }),
    );
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-2',
      expect.not.objectContaining({ rebuildAbove: expect.anything() }),
    );
    const small = closing(night, {
      server: server({ state: vi.fn(async () => 'standalone' as const) }),
    });
    await finishRun(
      small.deps,
      async () => undefined,
    )({
      id: 'run-1',
      dataset: dataset.id,
      generation: 'g-docs-3',
    } as Parameters<ReturnType<typeof finishRun>>[0]);
    expect(small.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-3',
      expect.not.objectContaining({ rebuildAbove: expect.anything() }),
    );
  });

  it("analyzes a heavy run's generation at once, while its VACUUM waits for the window", async () => {
    const t = closing(day, {
      window: () => '01:00-06:00',
      server: server({ chunks: vi.fn(async () => 500) }),
    });
    expect(await runVacuum(t.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1')).toBe('sent');
    expect(t.deps.server.analyze).toHaveBeenCalledWith('g-docs-1', { throttled: true });
    expect(t.deps.server.vacuum).not.toHaveBeenCalled();
  });

  it("records the closing VACUUM's duration in the run's report", async () => {
    let at = day.getTime();
    const t = closing(day, {
      now: () => new Date(at),
      server: server({
        vacuum: vi.fn(async () => {
          at += 90_000;
          return { rebuilt: true, written: 900, live: 100 };
        }),
      }),
    });
    await buildWork(t.deps).handler(vacuumJob);
    expect(t.reports).toEqual([{ id: 'run-1', counts: { vacuumMs: 90_000, vacuumRebuilt: 1 } }]);
  });
});

describe('a VACUUM that outlives its worker (issue 948)', () => {
  it('ends its heavy backends when the worker stops, and sends the job again without spending its retry', async () => {
    let fail: (error: Error) => void = () => undefined;
    const slow = server({
      vacuum: vi.fn(
        (_g: string, options: { onBackend?: (pid: number) => void }) =>
          new Promise<undefined>((_resolve, reject) => {
            options.onBackend?.(4242);
            fail = reject;
          }),
      ),
      terminate: vi.fn(async () =>
        fail(new Error('terminating connection due to administrator command')),
      ),
    });
    const t = deps({ server: slow, running: heavyRunning() }, night);
    const data = {
      tenant: '991825827',
      generation: 'g-docs-1',
      kind: 'vacuum',
      run: 'run-1',
    } as const;
    const running = buildWork(t.deps).handler(job(knowledgeBuildQueue, data));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await cancelHeavyWork(t.deps);
    await running;
    // Ended, not cancelled: a cancel is lost on a session between two statements.
    expect(slow.terminate).toHaveBeenCalledWith(4242);
    expect(slow.cancel).not.toHaveBeenCalled();
    expect(t.deps.running?.backends.size).toBe(0);
    // A minute on, so this stopping worker's own poller does not take it again.
    expect(t.sent).toEqual([
      { queue: 'knowledge.build', data, startAfter: new Date(night.getTime() + 60_000) },
    ]);
    expect(slow.prewarm).not.toHaveBeenCalled();
  });

  it("logs which backend holds a busy generation's lock, at most once a minute", async () => {
    let at = day.getTime();
    const log = vi.fn();
    const holder = {
      pid: 341548,
      application: 'genki-heavy',
      since: '2026-11-22T14:50:00Z',
      progress: { phase: 'vacuuming indexes', blocks: '10/40' },
    };
    const t = deps({
      log,
      now: () => new Date(at),
      server: server({ lockHolder: vi.fn(async () => holder) }),
    });
    const busy = givingWay(t.deps);
    await busy('g-docs-1');
    at += 30_000;
    await busy('g-docs-1');
    expect(log.mock.calls.filter(([event]) => event === 'knowledge writers giving way')).toEqual([
      ['knowledge writers giving way', { generation: 'g-docs-1', holder }],
    ]);
    at += 31_000;
    await busy('g-docs-1');
    expect(
      log.mock.calls.filter(([event]) => event === 'knowledge writers giving way'),
    ).toHaveLength(2);
  });
  it('a job taken while the worker stops is sent again for the next worker, and runs nothing', async () => {
    const running = heavyRunning();
    running.stopping = true;
    const t = deps({ running }, night);
    const data = {
      tenant: '991825827',
      generation: 'g-docs-1',
      kind: 'vacuum',
      run: 'run-1',
    } as const;
    await buildWork(t.deps).handler(job(knowledgeBuildQueue, data));
    expect(t.deps.server.vacuum).not.toHaveBeenCalled();
    expect(t.sent).toEqual([
      { queue: 'knowledge.build', data, startAfter: new Date(night.getTime() + 60_000) },
    ]);
  });

  it('starts no heavy session once the worker is stopping, and leaves none tracked', async () => {
    const running = heavyRunning();
    const t = deps(
      {
        running,
        server: server({
          state: vi.fn(async () => 'standalone' as const),
          build: vi.fn(async (_d, _g, options: { onBackend?: (pid: number) => void }) => {
            options.onBackend?.(7);
            // The worker begins to stop while the reconciler's build runs.
            await cancelHeavyWork({ ...t.deps, running });
          }),
          vacuum: vi.fn(async (_g, options: { onBackend?: (pid: number) => void }) => {
            options.onBackend?.(8);
            return undefined;
          }),
        }),
      },
      night,
    );
    const finished = await finishRun(
      t.deps,
      async () => undefined,
    )({
      id: 'run-1',
      dataset: dataset.id,
      generation: 'g-docs-3',
    } as Parameters<ReturnType<typeof finishRun>>[0]);
    // The run's VACUUM never started: it is tried again on a later pass.
    expect(finished).toBe(false);
    expect(t.deps.server.terminate).toHaveBeenCalledWith(7);
    expect(t.deps.server.terminate).not.toHaveBeenCalledWith(8);
    expect([...running.backends]).toEqual([]);
  });

  it('forgets every backend of a job once it ends', async () => {
    const t = deps(
      {
        running: heavyRunning(),
        server: server({
          build: vi.fn(async (_d, _g, options: { onBackend?: (pid: number) => void }) => {
            options.onBackend?.(1);
          }),
          vacuum: vi.fn(async (_g, options: { onBackend?: (pid: number) => void }) => {
            options.onBackend?.(2);
            return undefined;
          }),
        }),
      },
      night,
    );
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, {
        tenant: '991825827',
        generation: 'g-docs-2',
        kind: 'index',
        run: 'run-1',
      }),
    );
    expect([...(t.deps.running?.backends ?? [])]).toEqual([]);
  });

  it('only a build job takes over a leftover session, and names itself by its job', async () => {
    const t = deps({}, night);
    const vacuum = job(knowledgeBuildQueue, {
      tenant: '991825827',
      generation: 'g-docs-1',
      kind: 'vacuum',
      run: 'run-1',
    });
    await buildWork(t.deps).handler(vacuum);
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ takeOver: true, job: vacuum.id }),
    );
    const inline = deps();
    await runVacuum(inline.deps, { id: 'run-1', dataset: dataset.id }, 'g-docs-1');
    expect(inline.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.not.objectContaining({ takeOver: true }),
    );
  });
});

describe('knowledge.build', () => {
  it("a build runs with the server's vCores minus one maintenance workers", async () => {
    const t = deps({ vcores: 4 }, night);
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-2', kind: 'index' }),
    );
    expect(t.deps.server.build).toHaveBeenCalledWith(
      expect.objectContaining({ id: dataset.id }),
      'g-docs-2',
      expect.objectContaining({ maintenanceWorkers: 3 }),
    );
    const unset = deps({}, night);
    await buildWork(unset.deps).handler(
      job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-2', kind: 'reindex' }),
    );
    expect(unset.deps.server.reindex).toHaveBeenCalledWith(
      'g-docs-2',
      expect.not.objectContaining({ maintenanceWorkers: expect.anything() }),
    );
  });

  it('an index build that ends a run vacuums the generation it attached', async () => {
    const t = deps({}, night);
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, {
        tenant: '991825827',
        generation: 'g-docs-2',
        kind: 'index',
        run: 'run-1',
      }),
    );
    expect(t.deps.server.build).toHaveBeenCalled();
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-2',
      expect.objectContaining({ analyze: true }),
    );
  });

  it("a switch's generation is built with the switch's dataset", async () => {
    const switched: DatasetConfig = {
      ...dataset,
      generation: 'g-20261104-7f3c2a',
      embedding: { model: 'other/embed', dimensions: 4 },
    };
    const t = deps({ datasetOfGeneration: async () => switched }, night);
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, {
        tenant: '991825827',
        generation: 'g-20261104-7f3c2a',
        kind: 'index',
      }),
    );
    expect(t.deps.server.build).toHaveBeenCalledWith(
      switched,
      'g-20261104-7f3c2a',
      expect.anything(),
    );
  });

  it('the active indexes are prewarmed after a heavy job', async () => {
    const t = deps({}, night);
    await buildWork(t.deps).handler(
      job(knowledgeBuildQueue, {
        tenant: '991825827',
        generation: 'g-docs-1',
        kind: 'vacuum',
        run: 'run-1',
      }),
    );
    expect(t.deps.server.vacuum).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ analyze: true, throttled: false }),
    );
    expect(t.deps.server.prewarm).toHaveBeenCalledWith(['g-docs-1']);
  });

  it('a build still running an hour after the window is cancelled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let cancel: (error: Error) => void = () => undefined;
      const slow = server({
        build: vi.fn(
          (_d: DatasetConfig, _g: string, options: { onBackend?: (pid: number) => void }) =>
            new Promise<void>((_resolve, reject) => {
              options.onBackend?.(4242);
              cancel = reject;
            }),
        ),
        cancel: vi.fn(async () => cancel(new Error('canceling statement due to user request'))),
      });
      const log = vi.fn();
      // Started at 02:30 Oslo time; the window ends at 06:00, so the build is cancelled at 07:00.
      const t = deps({ server: slow, log }, night);
      const running = buildWork(t.deps).handler(
        job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-2', kind: 'index' }),
      );
      const outcome = expect(running).rejects.toThrow(
        /an hour after the night window ended.*building index/,
      );
      await vi.advanceTimersByTimeAsync(4.5 * 3_600_000 - 1_000);
      expect(slow.cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      await outcome;
      expect(slow.cancel).toHaveBeenCalledWith(4242);
      expect(log).toHaveBeenCalledWith(
        'knowledge build cancelled',
        expect.objectContaining({ generation: 'g-docs-2', progress: expect.anything() }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('a build whose cancel fails is logged, and the build goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let finish: () => void = () => undefined;
      const slow = server({
        build: vi.fn(
          (_d: DatasetConfig, _g: string, options: { onBackend?: (pid: number) => void }) =>
            new Promise<void>((resolve) => {
              options.onBackend?.(4242);
              finish = resolve;
            }),
        ),
        cancel: vi.fn(async () => Promise.reject(new Error('permission denied to cancel query'))),
      });
      const log = vi.fn();
      const t = deps({ server: slow, log }, night);
      const running = buildWork(t.deps).handler(
        job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-2', kind: 'index' }),
      );
      await vi.advanceTimersByTimeAsync(4.5 * 3_600_000 + 1_000);
      expect(log).toHaveBeenCalledWith(
        'knowledge build cancel failed',
        expect.objectContaining({ generation: 'g-docs-2' }),
      );
      finish();
      await running;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed build is logged', async () => {
    const log = vi.fn();
    const t = deps(
      {
        log,
        server: server({ vacuum: vi.fn(async () => Promise.reject(new Error('disk full'))) }),
      },
      night,
    );
    await expect(
      buildWork(t.deps).handler(
        job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-1', kind: 'freeze' }),
      ),
    ).rejects.toThrow('disk full');
    expect(log).toHaveBeenCalledWith(
      'knowledge build failed',
      expect.objectContaining({ generation: 'g-docs-1', kind: 'freeze' }),
    );
  });

  it('a catch-up build is refused until candidates exist', async () => {
    const t = deps({}, night);
    await expect(
      buildWork(t.deps).handler(
        job(knowledgeBuildQueue, { tenant: '991825827', generation: 'g-docs-1', kind: 'catch-up' }),
      ),
    ).rejects.toThrow(/catch-up/);
  });
});

describe('the nightly checks', () => {
  it('a partition past half the freeze age gets VACUUM (FREEZE) in the next window', async () => {
    const t = deps({ server: server({ toFreeze: vi.fn(async () => ['g-docs-1']) }) });
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.sent).toContainEqual({
      queue: 'knowledge.build',
      data: { tenant: '991825827', generation: 'g-docs-1', kind: 'freeze' },
      startAfter: new Date(nextStart),
    });
  });

  it('a drop in sampled recall sends a REINDEX', async () => {
    const t = deps(
      {
        server: server({
          recall: vi.fn(async () => ({ recall: 0.9, queries: 200, cut: false })),
          baseline: vi.fn(async () => 0.995),
        }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.sent).toEqual([
      {
        queue: 'knowledge.build',
        data: { tenant: '991825827', generation: 'g-docs-1', kind: 'reindex' },
        startAfter: night,
      },
    ]);
  });

  it("a large generation's recall check samples fewer vectors, with a margin widened to match", async () => {
    expect(recallQueries(100_000)).toEqual({ sample: 200, margin: 0.01 });
    expect(recallQueries(1_000_000).sample).toBe(100);
    expect(recallQueries(3_000_000)).toEqual({ sample: 50, margin: 0.02 });
    // A drop of 0.015 is a REINDEX on a small generation and noise on a large one.
    const drop = (chunks: number) =>
      deps(
        {
          server: server({
            chunks: vi.fn(async () => chunks),
            recall: vi.fn(async (_g: string, options: { sample: number }) => ({
              recall: 0.98,
              queries: options.sample,
              cut: false,
            })),
            baseline: vi.fn(async () => 0.995),
          }),
        },
        night,
      );
    const small = drop(100_000);
    await checkWork(small.deps).handler(job(knowledgeCheckQueue, {}));
    expect(small.deps.server.recall).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ sample: 200 }),
    );
    expect(small.sent).toHaveLength(1);
    const large = drop(3_000_000);
    await checkWork(large.deps).handler(job(knowledgeCheckQueue, {}));
    expect(large.deps.server.recall).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ sample: 50 }),
    );
    expect(large.sent).toEqual([]);
  });

  it('recall inside the measured margin sends nothing', async () => {
    const t = deps(
      {
        server: server({
          recall: vi.fn(async () => ({
            recall: 0.995 - recallMargin / 2,
            queries: 200,
            cut: false,
          })),
          baseline: vi.fn(async () => 0.995),
        }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.sent).toEqual([]);
  });
});

describe('the recall check inside its time', () => {
  const minutes = (n: number) => new Date(night.getTime() + n * 60_000);

  it('the recall check stops starting searches 90 minutes after the job starts', async () => {
    let clock = night;
    const stops: (boolean | undefined)[] = [];
    const t = deps({
      now: () => clock,
      server: server({
        recall: vi.fn(async (_generation: string, options: { stop?: () => boolean }) => {
          stops.push(options.stop?.());
          clock = minutes(89);
          stops.push(options.stop?.());
          clock = minutes(90);
          stops.push(options.stop?.());
          return { recall: 0.995, queries: 200, cut: false };
        }),
      }),
    });
    const check = job(knowledgeCheckQueue, {});
    await checkWork(t.deps).handler(check);
    expect(stops).toEqual([false, false, true]);
    // The job's signal goes along, so an expired job stops its query.
    expect(t.deps.server.recall).toHaveBeenCalledWith(
      'g-docs-1',
      expect.objectContaining({ signal: check.signal }),
    );
  });

  it('the margin follows the searches done, not the planned sample', async () => {
    // 100,000 chunks plan 200 searches (margin 0.01); the deadline let 50 run (margin 0.02).
    const t = deps(
      {
        server: server({
          chunks: vi.fn(async () => 100_000),
          recall: vi.fn(async () => ({ recall: 0.98, queries: 50, cut: true })),
          baseline: vi.fn(async () => 0.995),
        }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.sent).toEqual([]);
  });

  it('a recall check cut short below 20 searches sends nothing and keeps the baseline', async () => {
    const log = vi.fn();
    const t = deps(
      {
        log,
        server: server({
          chunks: vi.fn(async () => 100_000),
          recall: vi.fn(async () => ({ recall: 0.5, queries: 19, cut: true })),
        }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.sent).toEqual([]);
    expect(t.deps.server.baseline).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('knowledge recall check cut short', {
      generation: 'g-docs-1',
      planned: 200,
      queries: 19,
    });
  });

  it('a generation with fewer than 20 vectors is still judged', async () => {
    const log = vi.fn();
    const t = deps(
      {
        log,
        server: server({
          chunks: vi.fn(async () => 12),
          // Every vector it holds was searched: nothing was cut.
          recall: vi.fn(async () => ({ recall: 1, queries: 12, cut: false })),
        }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(t.deps.server.baseline).toHaveBeenCalledWith('g-docs-1', 1);
    expect(log).not.toHaveBeenCalledWith('knowledge recall check cut short', expect.anything());
  });

  it('a generation reached after the deadline is not sampled', async () => {
    let clock = night;
    const log = vi.fn();
    const sizes: Record<string, number> = { 'g-small': 10, 'g-big': 3_000_000 };
    const t = deps({
      now: () => clock,
      log,
      datasets: () =>
        ['g-small', 'g-big'].map((generation) => ({
          ...dataset,
          id: `991825827/${generation}`,
          generation,
        })),
      server: server({
        chunks: vi.fn(async (generation: string) => sizes[generation] ?? 0),
        recall: vi.fn(async () => {
          clock = minutes(91);
          return { recall: 0.995, queries: 200, cut: false };
        }),
      }),
    });
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(vi.mocked(t.deps.server.recall).mock.calls.map(([generation]) => generation)).toEqual([
      'g-small',
    ]);
    expect(log).toHaveBeenCalledWith('knowledge recall check cut short', {
      generation: 'g-big',
      planned: 50,
      queries: 0,
    });
  });

  it('a generation without vectors logs that its check was skipped', async () => {
    const log = vi.fn();
    const t = deps({ log, server: server({ recall: vi.fn(async () => undefined) }) }, night);
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(log).toHaveBeenCalledWith('knowledge recall check skipped', {
      generation: 'g-docs-1',
      reason: 'no vectors',
    });
  });

  it('small generations are checked before large ones', async () => {
    const sizes: Record<string, number> = { 'g-big': 3_000_000, 'g-small': 10, 'g-mid': 400_000 };
    const t = deps(
      {
        datasets: () =>
          ['g-big', 'g-small', 'g-mid'].map((generation) => ({
            ...dataset,
            id: `991825827/${generation}`,
            generation,
          })),
        server: server({ chunks: vi.fn(async (generation: string) => sizes[generation] ?? 0) }),
      },
      night,
    );
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(vi.mocked(t.deps.server.recall).mock.calls.map(([generation]) => generation)).toEqual([
      'g-small',
      'g-mid',
      'g-big',
    ]);
  });

  describe('a catalog generation without a table (issue 986)', () => {
    const parts: DatasetConfig = { ...dataset, id: 'digdir/kudos-parts', generation: 'g-parts-1' };
    const both = () => [parts, dataset];
    const missing = (generation: string) =>
      generation === 'g-parts-1' ? 'kn_chunks_g_19222ce036bb' : undefined;

    it('skips a catalog generation the knowledge server has never filled, logs it as never filled with dataset, generation and table, and checks the other generations', async () => {
      const log = vi.fn();
      const t = deps(
        {
          log,
          datasets: both,
          server: server({
            missingTable: vi.fn(async (generation: string) => missing(generation)),
            state: vi.fn(async (generation: string) =>
              generation === 'g-parts-1' ? undefined : ('attached' as const),
            ),
          }),
        },
        night,
      );
      await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
      expect(log).toHaveBeenCalledWith('knowledge recall check skipped', {
        dataset: 'digdir/kudos-parts',
        generation: 'g-parts-1',
        table: 'kn_chunks_g_19222ce036bb',
        reason: 'never_filled',
      });
      expect(t.deps.server.chunks).not.toHaveBeenCalledWith('g-parts-1');
      expect(vi.mocked(t.deps.server.recall).mock.calls.map(([generation]) => generation)).toEqual([
        'g-docs-1',
      ]);
      expect(log).toHaveBeenCalledWith(
        'knowledge recall checked',
        expect.objectContaining({ generation: 'g-docs-1' }),
      );
    });

    it('skips a catalog generation whose table is gone while the server still records it, and logs it as table lost', async () => {
      const log = vi.fn();
      const t = deps(
        {
          log,
          datasets: both,
          server: server({
            missingTable: vi.fn(async (generation: string) => missing(generation)),
            state: vi.fn(async () => 'attached' as const),
          }),
        },
        night,
      );
      await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
      expect(log).toHaveBeenCalledWith('knowledge recall check skipped', {
        dataset: 'digdir/kudos-parts',
        generation: 'g-parts-1',
        table: 'kn_chunks_g_19222ce036bb',
        reason: 'table_lost',
      });
      expect(vi.mocked(t.deps.server.recall).mock.calls.map(([generation]) => generation)).toEqual([
        'g-docs-1',
      ]);
    });

    const dropped = () => Object.assign(new Error('relation does not exist'), { code: '42P01' });

    it('skips a generation whose table is dropped after it was found, while its chunks are counted, and checks the others', async () => {
      const log = vi.fn();
      let gone = false;
      const t = deps(
        {
          log,
          datasets: both,
          server: server({
            missingTable: vi.fn(async (generation: string) =>
              gone ? missing(generation) : undefined,
            ),
            chunks: vi.fn(async (generation: string) => {
              if (generation !== 'g-parts-1') return 10;
              gone = true;
              throw dropped();
            }),
          }),
        },
        night,
      );
      await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
      expect(log).toHaveBeenCalledWith('knowledge recall check skipped', {
        dataset: 'digdir/kudos-parts',
        generation: 'g-parts-1',
        table: 'kn_chunks_g_19222ce036bb',
        reason: 'table_lost',
      });
      expect(vi.mocked(t.deps.server.recall).mock.calls.map(([generation]) => generation)).toEqual([
        'g-docs-1',
      ]);
    });

    it('skips a generation whose table is dropped during its recall sample, and checks the others', async () => {
      const log = vi.fn();
      let gone = false;
      const t = deps(
        {
          log,
          datasets: both,
          server: server({
            missingTable: vi.fn(async (generation: string) =>
              gone ? missing(generation) : undefined,
            ),
            chunks: vi.fn(async (generation: string) => (generation === 'g-parts-1' ? 1 : 10)),
            recall: vi.fn(async (generation: string) => {
              if (generation !== 'g-parts-1') return { recall: 1, queries: 50, cut: false };
              gone = true;
              throw dropped();
            }),
          }),
        },
        night,
      );
      await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
      expect(log).toHaveBeenCalledWith('knowledge recall check skipped', {
        dataset: 'digdir/kudos-parts',
        generation: 'g-parts-1',
        table: 'kn_chunks_g_19222ce036bb',
        reason: 'table_lost',
      });
      expect(log).toHaveBeenCalledWith(
        'knowledge recall checked',
        expect.objectContaining({ generation: 'g-docs-1' }),
      );
    });

    it('still fails the nightly check on a missing-relation error while the generation table is there', async () => {
      const other = dropped();
      const t = deps(
        {
          datasets: both,
          server: server({
            chunks: vi.fn(async (generation: string) => {
              if (generation === 'g-parts-1') throw other;
              return 10;
            }),
          }),
        },
        night,
      );
      await expect(checkWork(t.deps).handler(job(knowledgeCheckQueue, {}))).rejects.toBe(other);
    });

    it('still fails the nightly check on an error other than a missing table', async () => {
      const denied = Object.assign(new Error('permission denied'), { code: '42501' });
      const t = deps(
        {
          datasets: both,
          server: server({
            chunks: vi.fn(async (generation: string) => {
              if (generation === 'g-parts-1') throw denied;
              return 10;
            }),
          }),
        },
        night,
      );
      await expect(checkWork(t.deps).handler(job(knowledgeCheckQueue, {}))).rejects.toBe(denied);
      expect(t.deps.server.recall).not.toHaveBeenCalled();
    });
  });

  it("the recall check logs when each generation's check starts", async () => {
    const log = vi.fn();
    const t = deps({ log, server: server({ chunks: vi.fn(async () => 3_000_000) }) }, night);
    await checkWork(t.deps).handler(job(knowledgeCheckQueue, {}));
    expect(log).toHaveBeenCalledWith('knowledge recall check started', {
      generation: 'g-docs-1',
      chunks: 3_000_000,
      planned: 50,
    });
  });
});

describe('the heavy queues on an in-memory queue', () => {
  it('a fill job sent by day is not taken before the window', async () => {
    const queue = new InMemoryJobQueue({ now: () => day });
    const seen: string[] = [];
    const t = deps({ queue });
    const window = heavyWindow(t.deps, {
      build: noop(knowledgeBuildQueue),
      fill: queueWork(knowledgeFillQueue, async (j) => {
        seen.push(j.data.record);
      }),
    });
    await queue.send(
      knowledgeFillQueue,
      { run: 'run-1', tenant: '991825827', generation: 'g-docs-1', record: '7' },
      { startAfter: new Date(nextStart) },
    );
    await window.tick();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toEqual([]);
    await queue.stop();
  });
});
