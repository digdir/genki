import { randomBytes } from 'node:crypto';
import { openKnowledgePools } from '@genai/composition';
import { knowledgeFillQueue, type Job, type JobHandler, type QueueDefinition } from '@genai/jobs';
import { waitFor } from '@genai/jobs/testing';
import { openJobQueue, PgBossRunJobs } from '@genai/providers-pgboss';
import { createPostgresStores, LocalKeyWrapper, workerRole } from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  conversionRunJobs,
  knowledgeReaderRole,
  knowledgeWriterRole,
  logLostAttempts,
  openWorkerJobs,
  type WorkerJobs,
} from './knowledge-jobs.js';

const ORG = '991825827';
const failed = 'a knowledge job failed';

let container: StartedPostgreSqlContainer;
const opened: WorkerJobs[] = [];

type Stores = Awaited<ReturnType<typeof createPostgresStores>>;
type Pool = NonNullable<ReturnType<typeof openKnowledgePools>['pools']['owner']>;
let platformDb: Stores;
let knowledgeServer: ReturnType<typeof openKnowledgePools>;
let knowledgeDb: Pool;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  platformDb = await createPostgresStores(
    { connectionString: container.getConnectionUri() },
    new LocalKeyWrapper(randomBytes(32)),
    { role: workerRole },
  );
  const admin = platformDb.pool;
  await admin.query('create database knowledge');
  for (const role of ['genai_knowledge_owner', knowledgeWriterRole, knowledgeReaderRole])
    await admin.query(`create role ${role} nologin nosuperuser nobypassrls`);
  await admin.query('grant create on database knowledge to genai_knowledge_owner');
  knowledgeServer = openKnowledgePools(
    { connectionString: container.getConnectionUri().replace(/\/[^/]+$/, '/knowledge') },
    'worker',
  );
  knowledgeDb = knowledgeServer.pools.owner as Pool;
}, 240_000);

const stopOpened = async () => {
  for (const { platform, knowledge } of opened.splice(0))
    await Promise.allSettled([platform.stop(), knowledge?.stop()]);
};

afterAll(async () => {
  await stopOpened();
  await knowledgeServer?.close();
  await platformDb?.close();
  await platformDb?.runtimePool.end();
  await platformDb?.pool.end();
  await stopPostgres(container);
}, 60_000);

type Line = { msg: string; fields: Record<string, unknown> };

/** A worker replica on both servers, working one queue when given its handler. */
const replica = async (
  lines: Line[],
  queue: QueueDefinition,
  handler?: JobHandler,
  writer = knowledgeServer.pools.writer as Pool,
) => {
  const log = (msg: string, fields: Record<string, unknown>) => void lines.push({ msg, fields });
  const jobs = await openWorkerJobs<Pool>({
    platform: { owner: platformDb.pool, worker: platformDb.runtimePool },
    knowledge: { owner: knowledgeDb, writer },
    markerTimeoutMs: 60_000,
    work: [],
    knowledgeWork: handler ? [{ queue, handler }] : [],
    open: (servers, queues, options) =>
      openJobQueue(servers, queues, {
        ...options,
        pollingIntervalSeconds: 0.5,
        superviseIntervalSeconds: 1,
        onError: () => undefined,
      }),
    runJobs: (pool, opening, queues) => new PgBossRunJobs(pool, opening, queues),
    // As main.ts wraps them: the lost attempts must come through the wrapper too.
    knowledgeRunJobs: (inner) => conversionRunJobs(inner, noWaits),
    log,
  });
  opened.push(jobs);
  return { jobs, sweep: () => logLostAttempts(jobs.runJobs, log) };
};

const noWaits = {
  waitKeys: () => Promise.resolve([]),
  waitsSince: () => Promise.resolve([]),
  release: () => Promise.resolve(),
  waitedKeys: () => Promise.resolve([]),
} as unknown as Parameters<typeof conversionRunJobs>[1];

const data = (record: string) => ({ run: 'run-1', tenant: ORG, generation: 'gen-1', record });

const sendFill = async (jobs: WorkerJobs, record: string) => {
  const id = await jobs.knowledge?.send(knowledgeFillQueue, data(record), { key: record });
  if (!id) throw new Error('not sent');
  return id;
};

/** The writer's pool, holding the answer to the claim of a job until it is let go. */
const lateClaims = () => {
  const pool = knowledgeServer.pools.writer as Pool;
  const claim = Promise.withResolvers<undefined>();
  const held: string[] = [];
  const query = async (...args: unknown[]) => {
    const result = (await Reflect.apply(pool.query, pool, args)) as unknown;
    if (JSON.stringify(result ?? null).includes('"record":"late"')) {
      held.push('late');
      await claim.promise;
    }
    return result;
  };
  const writer = new Proxy(pool, {
    get: (target, key) => {
      if (key === 'query') return query;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
  return { writer, held, letGo: () => claim.resolve(undefined) };
};

const row = async (id: string) => {
  const { rows } = await knowledgeDb.query<{ state: string; retry_count: number }>(
    `select state, retry_count from pgboss.job where id = $1`,
    [id],
  );
  return rows[0];
};

/** Claims a job as a worker that then died: no process touches it again. */
const dieHolding = (
  id: string,
  {
    startedAgo = '0',
    beatAgo = '0',
    retries = 0,
  }: Partial<Record<'startedAgo' | 'beatAgo', string>> & {
    retries?: number;
  },
) =>
  knowledgeDb.query(
    `update pgboss.job set state = 'active', retry_count = $4,
            started_on = now() - $2::interval, heartbeat_on = now() - $3::interval where id = $1`,
    [id, startedAgo, beatAgo, retries],
  );

/** A handler that runs until its signal aborts, then throws the abort, as fetch does. */
const untilAborted = (job: Job) =>
  new Promise<void>((_, reject) => {
    job.signal.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError')));
  });

describe('knowledge attempts pg-boss fails itself', () => {
  beforeEach(async () => {
    await stopOpened();
    await knowledgeDb.query(`delete from pgboss.job`).catch(() => undefined);
  }, 60_000);

  it('a knowledge job that passes its expiry is logged with its queue and the expiry error', async () => {
    const lines: Line[] = [];
    const { jobs: sender } = await replica([], knowledgeFillQueue);
    const id = await sendFill(sender, 'record-4711');
    await knowledgeDb.query(`update pgboss.job set expire_seconds = 1 where id = $1`, [id]);
    const { sweep } = await replica(lines, knowledgeFillQueue, untilAborted);
    await waitFor(async () => (await row(id))?.state === 'retry', 20_000);
    await sweep();
    expect(lines).toEqual([
      {
        msg: failed,
        fields: {
          queue: 'knowledge.fill',
          job: id,
          attempt: 1,
          next: 'retry',
          error: 'Error',
          message: 'handler execution exceeded 1s',
        },
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('record-4711');
  }, 60_000);

  it.each([
    ['job heartbeat timeout', { beatAgo: '5 minutes' }],
    ['job timed out', { startedAgo: '2 hours' }],
  ])(
    'a knowledge job whose worker died is logged once its heartbeat fails it: %s',
    async (message, silence) => {
      const lines: Line[] = [];
      const { jobs, sweep } = await replica(lines, knowledgeFillQueue);
      const id = await sendFill(jobs, 'record-1');
      await dieHolding(id, silence);
      await waitFor(async () => (await row(id))?.state === 'retry', 20_000);
      await sweep();
      expect(lines).toMatchObject([
        { msg: failed, fields: { job: id, attempt: 1, next: 'retry', message } },
      ]);

      // The last attempt ends as a dead letter, and is another attempt to log.
      await dieHolding(id, { ...silence, retries: 2 });
      await waitFor(async () => (await row(id))?.state === 'failed', 20_000);
      await sweep();
      expect(lines).toHaveLength(2);
      expect(lines[1]?.fields).toMatchObject({ job: id, attempt: 3, next: 'dead letter' });
    },
    60_000,
  );

  it('a failed attempt is logged when its retry started before the pass', async () => {
    const lines: Line[] = [];
    const { jobs, sweep } = await replica(lines, knowledgeFillQueue);
    const id = await sendFill(jobs, 'record-1');
    await dieHolding(id, { beatAgo: '5 minutes' });
    await waitFor(async () => (await row(id))?.state === 'retry', 20_000);
    await dieHolding(id, { retries: 1 });
    await sweep();
    expect(lines).toMatchObject([{ fields: { job: id, attempt: 1, next: 'retry' } }]);
  }, 60_000);

  it('a job that ended over a day ago is not logged as new, so a first deploy logs no old failures', async () => {
    const lines: Line[] = [];
    const { jobs, sweep } = await replica(lines, knowledgeFillQueue);
    const id = await sendFill(jobs, 'record-1');
    await dieHolding(id, { beatAgo: '5 minutes', retries: 2 });
    await waitFor(async () => (await row(id))?.state === 'failed', 20_000);
    await knowledgeDb.query(
      `update pgboss.job set completed_on = now() - interval '25 hours' where id = $1`,
      [id],
    );
    await sweep();
    expect(lines).toEqual([]);
  }, 60_000);

  it('a failed attempt is logged once, also with two workers', async () => {
    const lines: Line[] = [];
    const one = await replica(lines, knowledgeFillQueue);
    const two = await replica(lines, knowledgeFillQueue);
    const ids = await Promise.all(['a', 'b', 'c'].map((record) => sendFill(one.jobs, record)));
    for (const id of ids) await dieHolding(id, { beatAgo: '5 minutes' });
    await waitFor(
      async () => (await Promise.all(ids.map(row))).every((r) => r?.state === 'retry'),
      20_000,
    );
    await Promise.all([one.sweep(), two.sweep(), one.sweep(), two.sweep()]);
    await two.sweep();
    expect(lines.map((line) => line.fields.job).sort()).toEqual([...ids].sort());
  }, 60_000);

  it("an attempt the handler's own throw already logged is not logged again", async () => {
    const lines: Line[] = [];
    const { jobs, sweep } = await replica(lines, knowledgeFillQueue, () =>
      Promise.reject(new Error('the disk is full')),
    );
    const id = await sendFill(jobs, 'record-1');
    await waitFor(async () => (await row(id))?.state === 'retry', 20_000);
    await sweep();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.fields).toMatchObject({ job: id, attempt: 1 });
    expect(lines[0]?.fields.message).toMatch(/^knowledge\.fill failed for record/);
  }, 60_000);

  it('a knowledge job stopped by a deploy is logged once, with the stop as its error', async () => {
    const lines: Line[] = [];
    const next = await replica(lines, knowledgeFillQueue);
    const started: string[] = [];
    const stopping = await replica(lines, knowledgeFillQueue, (job) => {
      started.push(job.id);
      return untilAborted(job);
    });
    const id = await sendFill(next.jobs, 'record-1');
    await waitFor(() => started.length === 1, 20_000);
    await stopping.jobs.knowledge?.stop();
    await next.sweep();
    expect(lines).toMatchObject([
      { msg: failed, fields: { job: id, message: 'pg-boss shut down while active' } },
    ]);
  }, 60_000);

  it('a knowledge job claimed after the stop gave up waiting is logged, though no handler ran', async () => {
    const lines: Line[] = [];
    const next = await replica(lines, knowledgeFillQueue);
    const id = await sendFill(next.jobs, 'late');
    const { writer, held, letGo } = lateClaims();
    let ran = 0;
    const stopping = await replica(
      lines,
      knowledgeFillQueue,
      () => Promise.resolve(void (ran += 1)),
      writer,
    );
    await waitFor(() => held.length > 0, 20_000);
    // A stop waits 10 seconds for its jobs, then ends only once this claim is answered.
    setTimeout(letGo, 11_000);
    await stopping.jobs.knowledge?.stop();
    await waitFor(async () => (await row(id))?.state === 'retry', 20_000);
    await next.sweep();
    expect(ran).toBe(0);
    expect(lines).toMatchObject([
      {
        msg: failed,
        fields: { job: id, attempt: 1, message: 'pg-boss shut down before the handler started' },
      },
    ]);
  }, 60_000);

  it('a server that cannot be read does not keep the other from logging its lost attempts', async () => {
    const lines: Line[] = [];
    const lost = {
      queue: 'knowledge.fill',
      job: 'job-1',
      attempt: 1,
      next: 'retry' as const,
      message: 'job heartbeat timeout',
    };
    const servers = [
      { takeLostAttempts: () => Promise.reject(new TypeError('password in a URL')) },
      { takeLostAttempts: () => Promise.resolve([lost]) },
    ] as unknown as Parameters<typeof logLostAttempts>[0];
    await logLostAttempts(servers, (msg, fields) => void lines.push({ msg, fields }));
    expect(lines).toEqual([
      { msg: 'the lost attempts could not be read', fields: { error: 'TypeError' } },
      { msg: failed, fields: { ...lost, error: 'Error' } },
    ]);
  });
});
