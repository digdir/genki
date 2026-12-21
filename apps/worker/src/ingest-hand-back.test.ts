import { randomBytes } from 'node:crypto';
import {
  knowledgeIndexQueue,
  knowledgeIngestQueue,
  knowledgePlatformQueues,
  type JobQueue,
  type QueueWork,
  type RunJobs,
} from '@genai/jobs';
import { installJobQueue, PgBossJobQueue } from '@genai/providers-pgboss';
import {
  createPostgresStores,
  ingestSender,
  LocalKeyWrapper,
  PostgresJobRunRecords,
  PostgresJobRuns,
  PostgresListingPages,
  runtimeRole,
  type IngestionExecution,
  workerRole,
} from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  handBackDelayMs,
  handBackLimit,
  handingBack,
  queueOnceOpen,
  type HandBackDeps,
} from './ingest-hand-back.js';
import { admittedWork, openWorkerJobs } from './knowledge-jobs.js';
import { listingProgressFor } from './listing-progress.js';

const ORG = '991825827';
const OTHER_ORG = '889640782';

let container: StartedPostgreSqlContainer;
let api: Awaited<ReturnType<typeof createPostgresStores>>;
let worker: Awaited<ReturnType<typeof createPostgresStores>>;
let apiQueue: PgBossJobQueue;
let apiRuns: PostgresJobRuns;
let records: PostgresJobRunRecords;
// Ahead of the real clock pg-boss runs on, so a job handed back in one test never runs in the next.
let clock = new Date('2030-12-06T02:00:00Z');
let pages: PostgresListingPages;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const wrapper = new LocalKeyWrapper(randomBytes(32));
  api = await createPostgresStores({ connectionString: container.getConnectionUri() }, wrapper);
  worker = await createPostgresStores({ connectionString: container.getConnectionUri() }, wrapper, {
    role: workerRole,
  });
  await installJobQueue(worker.pool, knowledgePlatformQueues, {
    worker: workerRole,
    readers: [runtimeRole],
    senders: [runtimeRole],
  });
  apiQueue = await PgBossJobQueue.start(api.runtimePool, { works: false });
  apiRuns = new PostgresJobRuns(api.runtimePool, ingestSender(apiQueue));
  pages = new PostgresListingPages(worker.runtimePool, () => clock);
  records = new PostgresJobRunRecords(worker.runtimePool, ingestSender(apiQueue), {
    ended: (run) => pages.endRun(run),
  });
}, 240_000);

afterAll(async () => {
  await apiQueue?.stop();
  for (const db of [api, worker]) {
    await db?.close();
    await db?.runtimePool.end();
    await db?.pool.end();
  }
  await stopPostgres(container);
});

let pipelines = 0;
const startRun = async (org = ORG) => {
  const started = await apiRuns.start({
    id: crypto.randomUUID(),
    dataset: `${org}/eu-documents-${(pipelines += 1)}`,
    pipeline: 'cellar',
    pipelineVersion: 1,
    backend: 'index-writer',
    startedBy: 'employee:test:kari',
    startedAt: new Date().toISOString(),
    admittedAt: new Date().toISOString(),
  });
  if (!started.ok) throw new Error(started.message);
  return started.value;
};

const ingestJobs = async (run: string) => {
  const { rows } = await api.pool.query<{
    state: string;
    retry_count: number;
    start_after: Date;
  }>(
    `select state, retry_count, start_after from pgboss.job
      where name = 'knowledge.ingest' and data ->> 'run' = $1 order by created_on`,
    [run],
  );
  return rows;
};

/** A worker working `knowledge.ingest` with a handler that lists until its job's signal aborts. */
const listingWorker = async (deps: Partial<HandBackDeps> = {}) => {
  const queue = await PgBossJobQueue.start(worker.runtimePool, {
    works: true,
    pollingIntervalSeconds: 0.5,
  });
  const shutdown = new AbortController();
  const logged: { msg: string; fields: Record<string, unknown> }[] = [];
  const listing: string[] = [];
  let handled = 0;
  const work = admittedWork(
    knowledgeIngestQueue,
    async ({ job }) => {
      handled += 1;
      listing.push(job.data.run);
      await new Promise((_, reject) =>
        job.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      );
    },
    { records, platformTenant: ORG, lockdown: false },
  );
  const entry = handingBack(work, {
    shutdown: shutdown.signal,
    starting: () => false,
    queue,
    records,
    handBacks: pages,
    log: (msg, fields) => logged.push({ msg, fields }),
    now: () => clock,
    ...deps,
  });
  await queue.work(entry.queue, (job) => entry.handler(job));
  return {
    logged,
    listing: () => [...listing],
    handled: () => handled,
    /** As SIGTERM does: the shutdown first, then the queue's own stop. */
    stop: async () => {
      shutdown.abort();
      await queue.stop();
    },
  };
};

describe('a worker restart during a knowledge listing (issue 1416)', () => {
  it('hands a running ingest job back on shutdown without using a retry', async () => {
    const run = await startRun();
    const deploy = await listingWorker();
    await expect.poll(deploy.listing, { timeout: 20_000 }).toContain(run.id);
    await deploy.stop();

    const jobs = await ingestJobs(run.id);
    expect(jobs.map((j) => j.state)).toEqual(['completed', 'created']);
    expect(jobs[1]?.retry_count).toBe(0);
    expect(jobs[1]?.start_after).toEqual(new Date(clock.getTime() + handBackDelayMs));
    expect(deploy.logged).toContainEqual({
      msg: 'knowledge job handed back',
      fields: expect.objectContaining({ run: run.id, handBacks: 1 }),
    });
  }, 90_000);

  it('fails the job as before once a run has been handed back 10 times', async () => {
    const run = await startRun();
    for (let i = 0; i < handBackLimit; i++) await pages.handBack(run);
    const deploy = await listingWorker();
    await expect.poll(deploy.listing, { timeout: 20_000 }).toContain(run.id);
    await deploy.stop();

    // The queue's own retry, as before issue 1416.
    await expect
      .poll(async () => (await ingestJobs(run.id)).map((j) => j.state), { timeout: 20_000 })
      .toEqual(['retry']);
  }, 90_000);

  it('gives way to a job that comes while the worker is still starting, without using a retry', async () => {
    const run = await startRun();
    const starting = await listingWorker({ starting: () => true });
    await expect
      .poll(async () => (await ingestJobs(run.id)).map((j) => j.state), { timeout: 20_000 })
      .toEqual(['completed', 'created']);
    await starting.stop();
    expect(starting.handled()).toBe(0);
    expect((await ingestJobs(run.id))[1]?.retry_count).toBe(0);
    expect(starting.logged.map((l) => l.msg)).toContain(
      'knowledge job gives way while the worker starts',
    );
  }, 90_000);
});

describe("a run's kept listing pages (issue 1416)", () => {
  const rows = (n: number) => [{ s: { type: 'uri', value: `http://eurovoc.europa.eu/${n}` } }];

  it('keeps the first write of a page when two attempts write it', async () => {
    const run = await startRun();
    const progress = pages.forRun(run);
    await progress.keep('cellar:subjects:REG:abc', 0, rows(1));
    await progress.keep('cellar:subjects:REG:abc', 0, rows(2));
    expect(await progress.pages('cellar:subjects:REG:abc')).toEqual(new Map([[0, rows(1)]]));
  });

  it('ignores kept pages older than 12 hours', async () => {
    const run = await startRun();
    const progress = pages.forRun(run);
    const saved = clock;
    await progress.keep('cellar:works:REG:abc', 0, rows(1));
    clock = new Date(saved.getTime() + 11 * 3_600_000);
    await progress.keep('cellar:works:REG:abc', 1, rows(2));
    expect((await progress.pages('cellar:works:REG:abc')).size).toBe(2);
    clock = new Date(saved.getTime() + 12 * 3_600_000 + 1);
    expect((await progress.pages('cellar:works:REG:abc')).size).toBe(0);
    clock = saved;
  });

  it('uses kept pages only for the run that kept them', async () => {
    const one = await startRun();
    const other = await startRun();
    const elsewhere = await startRun(OTHER_ORG);
    await pages.forRun(one).keep('cellar:works:REG:abc', 0, rows(1));
    expect((await pages.forRun(other).pages('cellar:works:REG:abc')).size).toBe(0);
    // A run id named under another organisation's dataset reads nothing of this one's.
    expect(
      (await pages.forRun({ id: one.id, dataset: elsewhere.dataset }).pages('cellar:works:REG:abc'))
        .size,
    ).toBe(0);
    expect((await pages.forRun(one).pages('cellar:works:REG:abc')).size).toBe(1);
  });

  it("deletes a run's kept pages when the run ends, in any status", async () => {
    for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
      const run = await startRun();
      await pages.forRun(run).keep('cellar:works:REG:abc', 0, rows(1));
      await pages.handBack(run);
      await records.end(run, { status }, new Date().toISOString(), { expiredError: 'expired' });
      expect((await pages.forRun(run).pages('cellar:works:REG:abc')).size, status).toBe(0);
      expect(await pages.handBack(run), status).toBe(1);
    }
  });

  it('deletes kept pages when their dataset is dropped', async () => {
    const run = await startRun();
    await pages.forRun(run).keep('cellar:works:REG:abc', 0, rows(1));
    await pages.dropDataset(ORG, run.dataset);
    expect((await pages.forRun(run).pages('cellar:works:REG:abc')).size).toBe(0);
  });

  it('the retention sweep deletes kept pages older than 2 days', async () => {
    const old = await startRun();
    const fresh = await startRun(OTHER_ORG);
    const saved = clock;
    clock = new Date(saved.getTime() - 3 * 24 * 3_600_000);
    await pages.forRun(old).keep('cellar:works:REG:abc', 0, rows(1));
    clock = saved;
    await pages.forRun(fresh).keep('cellar:works:REG:abc', 0, rows(1));
    const swept = await pages.sweep(new Date(saved.getTime() - 2 * 24 * 3_600_000));
    expect(swept).toBeGreaterThanOrEqual(1);
    const { rows: left } = await api.pool.query<{ run: string }>('select run from listing_pages');
    expect(left.map((r) => r.run)).toContain(fresh.id);
    expect(left.map((r) => r.run)).not.toContain(old.id);
  });

  it('logs that an attempt resumed, with the part and offset it reads on from', async () => {
    const run = await startRun();
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const progress = listingProgressFor(pages, run, (msg, fields) => logged.push({ msg, fields }));
    progress.resumed?.('cellar:subjects:REG:abc', 2, 10_000);
    expect(logged).toEqual([
      {
        msg: 'knowledge listing resumed',
        fields: { run: run.id, part: 'cellar:subjects:REG:abc', pages: 2, offset: 10_000 },
      },
    ]);
  });

  it("logs 'knowledge listing counted' with the run id and safe fields only", async () => {
    const run = await startRun();
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const progress = listingProgressFor(pages, run, (msg, fields) => logged.push({ msg, fields }));
    progress.counted?.({
      query: 'cellar:works:REG',
      rows: 7727,
      counts: [7719, 7727],
      outcome: 'matched',
    });
    expect(logged).toEqual([
      {
        msg: 'knowledge listing counted',
        fields: {
          run: run.id,
          query: 'cellar:works:REG',
          rows: 7727,
          counts: [7719, 7727],
          outcome: 'matched',
        },
      },
    ]);
  });

  it('logs a page store failure by the error name alone', async () => {
    const run = await startRun();
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const progress = listingProgressFor(pages, run, (msg, fields) => logged.push({ msg, fields }));
    progress.failed?.('cellar:subjects:REG:abc', new TypeError('row 3 of /secret/path'));
    expect(logged).toEqual([
      {
        msg: 'knowledge listing pages not kept',
        fields: { run: run.id, part: 'cellar:subjects:REG:abc', error: 'TypeError' },
      },
    ]);
  });
});

describe('handing an ingest job back, with fakes (issue 1416)', () => {
  const run = {
    id: 'run-1',
    dataset: `${ORG}/eu-documents`,
    pipeline: 'cellar',
  } as unknown as IngestionExecution;
  const ingestJob = (key?: string) => ({
    id: 'job-1',
    queue: knowledgeIngestQueue.name,
    data: { run: run.id, tenant: ORG },
    retryCount: 0,
    signal: new AbortController().signal,
    ...(key ? { key } : {}),
  });
  const stoppedOn = Object.assign(new Error('aborted'), { name: 'AbortError' });

  /** A handler that fails with `error`, with the shutdown aborted first when `shutdown` says so. */
  const handBack = (
    error: Error,
    options: { shutdown?: boolean; found?: boolean; sendFails?: boolean } = {},
  ) => {
    const shutdown = new AbortController();
    const sent: { key?: string }[] = [];
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    let count = 0;
    const entry = handingBack(
      {
        queue: knowledgeIngestQueue,
        handler: async () => {
          if (options.shutdown ?? true) shutdown.abort();
          throw error;
        },
      },
      {
        shutdown: shutdown.signal,
        starting: () => false,
        queue: {
          sendAgain: async (_queue, _job, sendOptions) => {
            if (options.sendFails) throw new Error('could not be sent again');
            sent.push(sendOptions.key ? { key: sendOptions.key } : {});
          },
        },
        records: { find: async () => ((options.found ?? true) ? run : undefined) },
        handBacks: {
          handBacksOf: async () => count,
          handBack: async () => (count += 1),
        },
        log: (msg, fields) => logged.push({ msg, fields }),
        now: () => clock,
      },
    );
    return { entry, sent, logged, count: () => count };
  };

  it('throws again an error that comes outside a shutdown, and hands nothing back', async () => {
    const failing = new Error('CELLAR is down');
    const h = handBack(failing, { shutdown: false });
    await expect(h.entry.handler(ingestJob())).rejects.toBe(failing);
    expect(h.sent).toEqual([]);
    expect(h.count()).toBe(0);
  });

  it('throws again when the run is gone, and hands nothing back', async () => {
    const h = handBack(stoppedOn, { found: false });
    await expect(h.entry.handler(ingestJob())).rejects.toBe(stoppedOn);
    expect(h.sent).toEqual([]);
  });

  it('hands a job sent with no key back under the key its run names', async () => {
    const h = handBack(stoppedOn);
    await h.entry.handler(ingestJob());
    expect(h.sent).toEqual([{ key: `${run.dataset}#cellar` }]);
  });

  it('hands a job back under its own key when it has one', async () => {
    const h = handBack(stoppedOn);
    await h.entry.handler(ingestJob('its-own-key'));
    expect(h.sent).toEqual([{ key: 'its-own-key' }]);
  });

  it('counts a hand-back only once the job was sent again', async () => {
    const h = handBack(stoppedOn, { sendFails: true });
    await expect(h.entry.handler(ingestJob())).rejects.toThrow('could not be sent again');
    expect(h.count()).toBe(0);
  });

  it('logs the name of the error a handed-back job stopped on', async () => {
    const h = handBack(stoppedOn);
    await h.entry.handler(ingestJob());
    expect(h.logged).toContainEqual({
      msg: 'knowledge job handed back',
      fields: expect.objectContaining({ handBacks: 1, error: 'AbortError' }),
    });
  });

  it('a job that comes while the platform queue is still opening gives way once it is open', async () => {
    const opening = queueOnceOpen();
    const sent: string[] = [];
    const entry = handingBack(
      { queue: knowledgeIngestQueue, handler: async () => undefined },
      {
        shutdown: new AbortController().signal,
        starting: () => true,
        queue: opening.queue,
        records: { find: async () => run },
        handBacks: { handBacksOf: async () => 0, handBack: async () => 1 },
      },
    );
    const handled = entry.handler(ingestJob());
    opening.open({ sendAgain: async (_q, job) => void sent.push(job.id) });
    await handled;
    expect(sent).toEqual(['job-1']);
  });

  it('gives the platform queue to the hand-back before it works any queue', async () => {
    const order: string[] = [];
    const fake = {
      work: async (queue: { name: string }) => void order.push(`work ${queue.name}`),
    } as unknown as JobQueue;
    await openWorkerJobs({
      platform: { owner: {}, worker: {} },
      markerTimeoutMs: 1,
      work: [{ queue: knowledgeIngestQueue, handler: async () => undefined } as QueueWork],
      open: async () => fake,
      runJobs: () => ({}) as RunJobs,
      platformOpened: () => void order.push('opened'),
      log: () => undefined,
    });
    expect(order).toEqual(['opened', `work ${knowledgeIngestQueue.name}`]);
  });

  it("gives the knowledge server's queue to the give-way before it works any of its queues", async () => {
    const order: string[] = [];
    const fake = {
      work: async (queue: { name: string }) => void order.push(`work ${queue.name}`),
    } as unknown as JobQueue;
    await openWorkerJobs({
      platform: { owner: {}, worker: {} },
      knowledge: { owner: {}, writer: {} },
      markerTimeoutMs: 1,
      work: [],
      knowledgeWork: [{ queue: knowledgeIndexQueue, handler: async () => undefined } as QueueWork],
      open: async () => fake,
      runJobs: () => ({}) as RunJobs,
      knowledgeOpened: () => void order.push('knowledge opened'),
      log: () => undefined,
    });
    expect(order).toEqual(['knowledge opened', `work ${knowledgeIndexQueue.name}`]);
  });
});
