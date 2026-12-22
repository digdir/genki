import { randomBytes } from 'node:crypto';
import { knowledgePlatformQueues } from '@genai/jobs';
import { installJobQueue, PgBossJobQueue } from '@genai/providers-pgboss';
import {
  createPostgresStores,
  ingestSender,
  LocalKeyWrapper,
  PostgresJobRuns,
  pushSender,
  type PushSender,
  runtimeRole,
  workerRole,
  type IngestSender,
} from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { publicDatasetState } from './dataset-status.js';
import {
  IngestionService,
  type ExecutionStore,
  type IngestionBackend,
  type Pipeline,
} from './ingestion.js';

const tenant = '991825827';
const target = (dataset: string) => ({ dataset, endpoint: `${tenant}/sok`, collections: {} });

const notInProcess: IngestionBackend = {
  name: 'index-writer',
  available: true,
  run: async () => {
    throw new Error('a run that runs as jobs never runs in the API process');
  },
};

let container: StartedPostgreSqlContainer;
let db: Awaited<ReturnType<typeof createPostgresStores>>;
let api: PgBossJobQueue;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  db = await createPostgresStores(
    { connectionString: container.getConnectionUri() },
    new LocalKeyWrapper(randomBytes(32)),
  );
  await installJobQueue(db.pool, knowledgePlatformQueues, {
    worker: workerRole,
    readers: [runtimeRole],
    senders: [runtimeRole],
  });
  api = await PgBossJobQueue.start(db.runtimePool, { works: false });
}, 180_000);

afterAll(async () => {
  await api?.stop();
  await db?.close();
  await db?.runtimePool.end();
  await db?.pool.end();
  await stopPostgres(container);
});

const ingestJobs = async (run: string) => {
  const { rows } = await db.pool.query<{ singleton_key: string }>(
    `select singleton_key from pgboss.job where name = 'knowledge.ingest' and data ->> 'run' = $1`,
    [run],
  );
  return rows;
};

const recordOf = async (id: string) => {
  const { rows } = await db.pool.query<{ status: string; runs_as_jobs: boolean }>(
    `select status, runs_as_jobs from ingestion_executions where id = $1`,
    [id],
  );
  return rows[0];
};

let datasets = 0;

const boot = (
  options: {
    clock?: { now: Date };
    sender?: IngestSender & Partial<PushSender>;
    admits?: () => boolean;
  } = {},
) => {
  const dataset = `${tenant}/jobs-${(datasets += 1)}`;
  const service = new IngestionService({
    store: new InMemoryConfigEntryStore(),
    executions: db.ingestionExecutions as ExecutionStore,
    backend: notInProcess,
    ...(options.clock ? { now: () => options.clock?.now ?? new Date() } : {}),
    ...(options.admits ? { admits: options.admits } : {}),
    jobs: {
      runsAsJobs: (id) => id === dataset,
      runs: new PostgresJobRuns(
        db.runtimePool,
        options.sender ?? { ...ingestSender(api), ...pushSender(api) },
      ),
    },
  });
  const save = async (schedule = 'none'): Promise<Pipeline> => {
    const saved = await service.save({
      scope: tenant,
      dataset,
      id: 'kudos',
      spec: {
        name: 'Kudos',
        source: { kind: 'kudos', types: ['Årsrapport'] },
        chunking: { minimumLength: 1 },
        schedule,
      },
      by: 'kari',
      reason: 'Test',
    });
    if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
    return saved.value;
  };
  const start = async (pipeline: Pipeline) =>
    service.execute({ pipeline, target: target(dataset), by: 'employee:test:kari' });
  const saveUploads = async (): Promise<Pipeline> => {
    const saved = await service.save({
      scope: tenant,
      dataset,
      id: 'filer',
      spec: { name: 'Filer', source: { kind: 'upload' }, chunking: { minimumLength: 1 } },
      by: 'kari',
      reason: 'Test',
    });
    if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
    return saved.value;
  };
  /** A full run of the pipeline that has ended as succeeded, its ingest job done. */
  const succeeded = async (pipeline: Pipeline) => {
    const started = await start(pipeline);
    if (!started.ok) throw new Error(JSON.stringify(started.errors));
    await db.pool.query(
      `update ingestion_executions set status = 'succeeded', ended_at = started_at where id = $1`,
      [started.value.id],
    );
    await db.pool.query(`delete from pgboss.job where data ->> 'run' = $1`, [started.value.id]);
    return started.value;
  };
  const push = async (records: string[]) => {
    const prepared = await service.preparePush({
      scope: tenant,
      dataset,
      by: 'employee:test:kari',
    });
    if (!prepared.ok || !prepared.push) throw new Error('the dataset takes no push');
    return prepared.push(records);
  };
  return { service, dataset, save, start, saveUploads, succeeded, push };
};

const pushJobs = async (run: string) => {
  const { rows } = await db.pool.query<{ singleton_key: string; data: Record<string, string> }>(
    `select singleton_key, data from pgboss.job where name = 'knowledge.push-2'
      and data ->> 'run' = $1 order by singleton_key`,
    [run],
  );
  return rows;
};

describe('ingestion runs as jobs', () => {
  it("a run's ingest job commits with its record", async () => {
    const { save, start } = boot();
    const pipeline = await save();
    const started = await start(pipeline);
    if (!started.ok) throw new Error(JSON.stringify(started.errors));
    expect(await recordOf(started.value.id)).toEqual({ status: 'running', runs_as_jobs: true });
    expect(await ingestJobs(started.value.id)).toEqual([
      { singleton_key: `${pipeline.dataset}#kudos` },
    ]);

    let lost = '';
    const failing = boot({
      sender: {
        send: async (run, transaction) => {
          lost = run.id;
          await ingestSender(api).send(run, transaction);
          throw new Error('the connection dropped before commit');
        },
      },
    });
    await expect(failing.start(await failing.save())).rejects.toThrow(/connection dropped/);
    expect(lost).not.toBe('');
    expect(await recordOf(lost)).toBeUndefined();
    expect(await ingestJobs(lost)).toEqual([]);
  });

  it('one run per pipeline is open at a time and at most one waits, as queued', async () => {
    const { save, start } = boot();
    const pipeline = await save();
    const open = await start(pipeline);
    const waiting = await start(pipeline);
    if (!open.ok || !waiting.ok) throw new Error('both runs should be accepted');
    expect(open.value.status).toBe('running');
    expect(waiting.value.status).toBe('queued');
    expect(await ingestJobs(waiting.value.id)).toEqual([]);

    const insert = (id: string, status: string) =>
      db.pool.query(
        `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
           status, started_by, started_at, runs_as_jobs)
         values ($1, $2, $3, 'kudos', 1, 'index-writer', $4, 'test', '2026-11-02T00:00:00Z', true)`,
        [id, tenant, pipeline.dataset, status],
      );
    await expect(insert(crypto.randomUUID(), 'queued')).rejects.toThrow(/duplicate key/);
    await expect(insert(crypto.randomUUID(), 'running')).rejects.toThrow(/duplicate key/);
  });

  it("a replacement run is not its pipeline's open run", async () => {
    const { save, start } = boot();
    const pipeline = await save();
    const first = await start(pipeline);
    if (!first.ok) throw new Error(JSON.stringify(first.errors));
    await db.pool.query(
      `update ingestion_executions set status = 'succeeded', ended_at = $2 where id = $1`,
      [first.value.id, new Date().toISOString()],
    );
    // The ended run's ingest job is done, which frees the pipeline's ingest key.
    await db.pool.query(`delete from pgboss.job where data ->> 'run' = $1`, [first.value.id]);
    const replacement = (id: string) =>
      db.pool.query(
        `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
           status, started_by, started_at, runs_as_jobs, replaces)
         values ($1, $2, $3, 'kudos', 1, 'index-writer', 'running', 'replacement',
                 '2026-11-17T00:00:00Z', true, $4)`,
        [id, tenant, pipeline.dataset, first.value.id],
      );
    await replacement(crypto.randomUUID());

    // The next run starts at once, beside the replacement run.
    const next = await start(pipeline);
    if (!next.ok) throw new Error(JSON.stringify(next.errors));
    expect(next.value.status).toBe('running');
    expect(await ingestJobs(next.value.id)).toHaveLength(1);
    // One replacement run per pipeline at a time.
    await expect(replacement(crypto.randomUUID())).rejects.toThrow(/duplicate key/);
  });

  it("a replacement run holds no field refresh or delete, and is not its pipeline's latest run", async () => {
    const { save, start, service, dataset } = boot({ admits: () => true });
    const pipeline = await save();
    const first = await start(pipeline);
    if (!first.ok) throw new Error(JSON.stringify(first.errors));
    await db.pool.query(
      `update ingestion_executions set status = 'succeeded', ended_at = $2 where id = $1`,
      [first.value.id, new Date().toISOString()],
    );
    const id = crypto.randomUUID();
    await db.pool.query(
      `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
         status, started_by, started_at, runs_as_jobs, admitted_at, replaces)
       values ($1, $2, $3, 'kudos', 1, 'index-writer', 'running', 'replacement', $4, true, $4, $5)`,
      [id, tenant, dataset, new Date(Date.now() + 1000).toISOString(), first.value.id],
    );

    expect(await service.openRuns(tenant, dataset)).toEqual([]);
    expect(await publicDatasetState(service, tenant, dataset)).toBe('ready');
    const replacement = (await service.executions(dataset, 'kudos')).find((r) => r.id === id);
    expect(replacement && service.admission(replacement).admissionRunsOutAt).toBeUndefined();
  });

  it('the release before replacement runs still starts beside a running one', async () => {
    const { save, start } = boot();
    const pipeline = await save();
    const first = await start(pipeline);
    if (!first.ok) throw new Error(JSON.stringify(first.errors));
    await db.pool.query(
      `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
         status, started_by, started_at, runs_as_jobs, replaces)
       values ($1, $2, $3, 'kudos', 1, 'index-writer', 'running', 'replacement',
               '2026-11-17T00:00:00Z', true, $4)`,
      [crypto.randomUUID(), tenant, pipeline.dataset, first.value.id],
    );

    // What its migration runs at every start: a no-op on the index this release keeps under its name.
    await expect(
      db.pool.query(`create unique index if not exists ingestion_executions_one_open
         on ingestion_executions (dataset, pipeline) where status = 'running' and runs_as_jobs`),
    ).resolves.toBeDefined();
  });

  it('a start or an approval while a run is queued is refused', async () => {
    const clock = { now: new Date('2026-10-07T10:00:00Z') };
    const { save, start, service } = boot({ clock });
    const pipeline = await save('daily');
    await start(pipeline);
    await start(pipeline);
    const third = await start(pipeline);
    expect(third).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/already waits for the open one/) }],
    });

    clock.now = new Date('2026-10-08T01:00:30Z');
    const [fired] = await service.runDue(() => target(pipeline.dataset), 'platform');
    expect(fired).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/already waits for the open one/),
    });
    expect(await ingestJobs(fired?.id ?? '')).toEqual([]);
  });

  /** As the worker leaves a run its change brake stopped: waiting, its ingest job done. */
  const brake = async (id: string) => {
    await db.pool.query(
      `update ingestion_executions set status = 'waiting', report = '{"changed": 60}' where id = $1`,
      [id],
    );
    await db.pool.query(`delete from pgboss.job where data ->> 'run' = $1`, [id]);
  };
  const approval = (dataset: string, execution: string) => ({
    scope: tenant,
    dataset,
    pipeline: 'kudos',
    execution,
    by: 'employee:test:siri',
  });

  it('an approval while a run is queued is refused', async () => {
    const { save, start, service, dataset } = boot();
    const pipeline = await save();
    const stopped = await start(pipeline);
    if (!stopped.ok) throw new Error('the run should start');
    await brake(stopped.value.id);
    await start(pipeline);
    const queued = await start(pipeline);
    expect(queued).toMatchObject({ value: { status: 'queued' } });
    expect(await service.approve(approval(dataset, stopped.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/already waits for the open one/) }],
    });
    expect(await recordOf(stopped.value.id)).toMatchObject({ status: 'waiting' });
  });

  it('approving admits a run again from that moment', async () => {
    const clock = { now: new Date('2026-12-01T10:00:00Z') };
    const { save, start, service, dataset } = boot({ clock });
    const started = await start(await save());
    if (!started.ok) throw new Error('the run should start');
    await brake(started.value.id);
    clock.now = new Date('2026-12-04T10:00:00Z');
    const approved = await service.approve(approval(dataset, started.value.id));
    expect(approved).toMatchObject({
      ok: true,
      value: {
        status: 'running',
        admittedAt: '2026-12-04T10:00:00.000Z',
        approvedAt: '2026-12-04T10:00:00.000Z',
        approvedBy: 'employee:test:siri',
      },
    });
    // It lists again, so the counts it stopped with are gone and its ingest job is sent.
    expect(approved.ok && approved.value.report).toBeUndefined();
    expect(await ingestJobs(started.value.id)).toHaveLength(1);
    expect(await service.approve(approval(dataset, started.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/waits for approval/) }],
    });
  });

  it('a run approved while its pipeline has an open run is queued behind it', async () => {
    const { save, start, service, dataset } = boot();
    const pipeline = await save();
    const stopped = await start(pipeline);
    if (!stopped.ok) throw new Error('the run should start');
    await brake(stopped.value.id);
    await start(pipeline);
    expect(await service.approve(approval(dataset, stopped.value.id))).toMatchObject({
      ok: true,
      value: { status: 'queued' },
    });
    expect(await ingestJobs(stopped.value.id)).toEqual([]);
  });

  const removal = (dataset: string) => ({
    scope: tenant,
    dataset,
    id: 'kudos',
    by: 'employee:test:siri',
    reason: 'Kilden er avviklet',
  });

  it('deleting a pipeline that has had runs starts its removal run, and one that never ran starts none', async () => {
    const { save, start, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    const stopped = await start(pipeline);
    if (!stopped.ok) throw new Error('the run should start');
    await brake(stopped.value.id);

    const removed = await service.removeWithDocuments(removal(dataset));
    expect(removed).toMatchObject({ ok: true, run: { status: 'running', removes: true } });
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    expect(await ingestJobs(removed.run.id)).toHaveLength(1);
    expect(await service.get(tenant, dataset, 'kudos')).toBeUndefined();
    // What the deleted pipeline had waiting would bring its documents back.
    expect(await recordOf(stopped.value.id)).toMatchObject({ status: 'cancelled' });

    const unused = boot();
    await unused.save();
    const gone = await unused.service.removeWithDocuments(removal(unused.dataset));
    expect(gone.ok && gone.run).toBeUndefined();
    expect(gone.ok).toBe(true);
  });

  it('while a removal run is open its pipeline starts no run and no pipeline is saved in the dataset', async () => {
    const { save, start, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    expect(await start(pipeline)).toMatchObject({ ok: false, conflict: true });
    await expect(save()).rejects.toThrow(/being removed/);
    await brake(removed.run.id);
    await expect(save()).rejects.toThrow(/being removed/);
    await service.cancel({ dataset, execution: removed.run.id, by: 'employee:test:siri' });
    await expect(save()).resolves.toMatchObject({ id: 'kudos' });
  });

  it('a pipeline whose next run is queued is not deleted until that run is cancelled', async () => {
    const { save, start, service, dataset } = boot();
    const pipeline = await save();
    await start(pipeline);
    await start(pipeline);
    expect(await service.removeWithDocuments(removal(dataset))).toMatchObject({
      ok: false,
      conflict: true,
    });
    expect(await service.get(tenant, dataset, 'kudos')).toMatchObject({ id: 'kudos' });
  });

  it('a stopped run of a deleted pipeline is not approved, and a removal only once its pipeline is deleted', async () => {
    const { save, start, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    const running = await start(pipeline);
    if (!running.ok) throw new Error('the run should start');
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    expect(removed.run.status).toBe('queued');
    await brake(running.value.id);
    expect(await service.approve(approval(dataset, running.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/pipeline is deleted/) }],
    });
    await brake(removed.run.id);
    expect(await service.approve(approval(dataset, removed.run.id))).toMatchObject({
      ok: true,
      value: { removes: true, status: 'running' },
    });
  });

  /** As the worker ends a run, its jobs done. */
  const endedAs = async (id: string, status: 'succeeded' | 'failed') => {
    await db.pool.query(
      `update ingestion_executions set status = $2, ended_at = started_at where id = $1`,
      [id, status],
    );
    await db.pool.query(`delete from pgboss.job where data ->> 'run' = $1`, [id]);
  };
  const sendBack = (dataset: string, execution: string, pipeline = 'kudos') => ({
    scope: tenant,
    dataset,
    pipeline,
    execution,
    by: 'employee:test:siri',
    reason: 'Kilden svarer igjen',
  });

  it('a run of a deleted pipeline is not sent back, which would list its documents again', async () => {
    const { save, start, service, dataset } = boot();
    const failed = await start(await save());
    if (!failed.ok) throw new Error('the run should start');
    await endedAs(failed.value.id, 'failed');
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    // While the removal waits for approval, and once it has ended.
    await brake(removed.run.id);
    for (const step of [async () => undefined, () => endedAs(removed.run?.id ?? '', 'succeeded')]) {
      await step();
      expect(await service.redrive(sendBack(dataset, failed.value.id))).toMatchObject({
        ok: false,
        conflict: true,
        errors: [{ message: expect.stringMatching(/pipeline is deleted/) }],
      });
    }
    // Nor once the pipeline is saved again: the run is from before the removal.
    await save();
    expect(await service.redrive(sendBack(dataset, failed.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/from before its documents were removed/) }],
    });
    expect(await recordOf(failed.value.id)).toMatchObject({ status: 'failed' });
  });

  it('a failed removal is sent back while its pipeline is deleted, not once it is saved again', async () => {
    const { save, service, dataset, succeeded } = boot();
    await succeeded(await save());
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    await endedAs(removed.run.id, 'failed');
    expect(await service.redrive(sendBack(dataset, removed.run.id))).toMatchObject({
      ok: true,
      value: { status: 'running', removes: true },
    });
    await endedAs(removed.run.id, 'failed');
    await save();
    expect(await service.redrive(sendBack(dataset, removed.run.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/pipeline exists/) }],
    });
    expect(await recordOf(removed.run.id)).toMatchObject({ status: 'failed' });
  });

  it("a switch's copy run, whose pipeline was never saved, is sent back", async () => {
    const { service, dataset } = boot();
    const id = crypto.randomUUID();
    await db.pool.query(
      `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
         status, started_by, started_at, runs_as_jobs, engine_switch)
       values ($1, $2, $3, '_copy', 0, 'knowledge-jobs', 'failed', 'test', '2026-12-01T00:00:00Z', true, 's:1')`,
      [id, tenant, dataset],
    );
    expect(await service.redrive(sendBack(dataset, id, '_copy'))).toMatchObject({ ok: true });
  });

  it('a run read before its pipeline was removed does not start after the removal', async () => {
    const { save, start, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    await endedAs(removed.run.id, 'succeeded');
    expect(await start(pipeline)).toMatchObject({ ok: false, conflict: true });
    expect(await start(await save())).toMatchObject({ ok: true });
  });

  it('sending a run back takes its approval away, so a new listing meets the change brake again', async () => {
    const { save, start, service, dataset } = boot();
    const started = await start(await save());
    if (!started.ok) throw new Error('the run should start');
    await brake(started.value.id);
    await service.approve(approval(dataset, started.value.id));
    await endedAs(started.value.id, 'failed');
    const sent = await service.redrive(sendBack(dataset, started.value.id));
    if (!sent.ok) throw new Error(JSON.stringify(sent.errors));
    expect(sent.value.approvedAt).toBeUndefined();
    expect(sent.value.approvedBy).toBeUndefined();
  });

  it('a stopped run is not approved once its pipeline reads another source, and is while it is only paused', async () => {
    const { save, start, service, dataset } = boot();
    const pipeline = await save();
    const started = await start(pipeline);
    if (!started.ok) throw new Error('the run should start');
    await brake(started.value.id);
    const change = async (spec: object) => {
      const saved = await service.save({
        scope: tenant,
        dataset,
        id: 'kudos',
        spec: { ...pipeline.spec, ...spec },
        by: 'kari',
        reason: 'Test',
      });
      if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
    };
    await change({ source: { ...pipeline.spec.source, types: ['Årsrapport', 'Tildelingsbrev'] } });
    expect(await service.approve(approval(dataset, started.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/another source/) }],
    });

    const paused = boot();
    const own = await paused.save();
    const run = await paused.start(own);
    if (!run.ok) throw new Error('the run should start');
    await brake(run.value.id);
    await paused.service.save({
      scope: tenant,
      dataset: paused.dataset,
      id: 'kudos',
      spec: { ...own.spec, enabled: false },
      by: 'kari',
      reason: 'Pause',
    });
    expect(await paused.service.approve(approval(paused.dataset, run.value.id))).toMatchObject({
      ok: true,
    });
  });

  it('a pipeline is not deleted while a push run of it is open, and no push starts while it is being removed', async () => {
    const { service, dataset, saveUploads, succeeded, push } = boot();
    await succeeded(await saveUploads());
    const { run } = await push(['rec-a']);
    const uploads = { ...removal(dataset), id: 'filer' };
    expect(await service.removeWithDocuments(uploads)).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/files of .* are being stored/) }],
    });
    expect(await service.get(tenant, dataset, 'filer')).toMatchObject({ id: 'filer' });
    await endedAs(run ?? '', 'succeeded');

    // Prepared before the delete, as an upload request beside it is.
    const prepared = await service.preparePush({
      scope: tenant,
      dataset,
      by: 'employee:test:kari',
    });
    if (!prepared.ok || !prepared.push) throw new Error('the dataset takes no push');
    const removed = await service.removeWithDocuments(uploads);
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    expect(await prepared.push(['rec-b'])).toEqual({});
    await endedAs(removed.run.id, 'succeeded');
    expect(await prepared.push(['rec-b'])).toEqual({});
  });

  it('a removal that failed because its deletion was never saved leaves the live pipeline able to run', async () => {
    const { save, start, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    // As when the API stops after the run commits: the pipeline stays live, the worker fails the run.
    await db.pool.query(
      `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
         status, started_by, started_at, runs_as_jobs, removes)
       values ($1, $2, $3, 'kudos', $4, 'knowledge-jobs', 'failed', 'test', '2026-12-01T00:00:00Z', true, true)`,
      [crypto.randomUUID(), tenant, dataset, pipeline.version + 1],
    );
    expect(await start(pipeline)).toMatchObject({ ok: true, value: { status: 'running' } });
  });

  it('a stopped run from before a removal is not approved once the pipeline is saved again', async () => {
    const { save, start, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    const open = await start(pipeline);
    if (!open.ok) throw new Error('the run should start');
    const removed = await service.removeWithDocuments(removal(dataset));
    if (!removed.ok || !removed.run) throw new Error('no removal run');
    await brake(open.value.id);
    await endedAs(removed.run.id, 'succeeded');
    await save();
    expect(await service.approve(approval(dataset, open.value.id))).toMatchObject({
      ok: false,
      conflict: true,
      errors: [{ message: expect.stringMatching(/from before its documents were removed/) }],
    });
    expect(await recordOf(open.value.id)).toMatchObject({ status: 'waiting' });
  });

  it('a delete that starts while a push is being recorded sees that push', async () => {
    const sender = { ...ingestSender(api), ...pushSender(api) };
    let sending = () => {};
    const reached = new Promise<void>((resolve) => (sending = resolve));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { service, dataset, saveUploads, succeeded, push } = boot({
      sender: {
        ...sender,
        push: async (...args) => {
          sending();
          await held;
          return sender.push(...args);
        },
      },
    });
    await succeeded(await saveUploads());
    const pushing = push(['rec-a']);
    await reached;
    const removing = service.removeWithDocuments({ ...removal(dataset), id: 'filer' });
    const early = await Promise.race([
      removing,
      new Promise((resolve) => setTimeout(() => resolve('waits'), 500)),
    ]);
    release();
    expect(early).toBe('waits');
    expect(await pushing).toMatchObject({ run: expect.any(String) });
    expect(await removing).toMatchObject({ ok: false, conflict: true });
  });

  it('disabling a pipeline starts no removal and keeps its documents', async () => {
    const { save, service, dataset, succeeded } = boot();
    const pipeline = await save();
    await succeeded(pipeline);
    await service.save({
      scope: tenant,
      dataset,
      id: 'kudos',
      spec: { ...pipeline.spec, enabled: false },
      by: 'kari',
      reason: 'Pause',
    });
    expect((await service.executions(dataset, 'kudos')).some((run) => run.removes)).toBe(false);
  });

  it('approving a run is refused in lockdown', async () => {
    const locked = { now: false };
    const { save, start, service, dataset } = boot({ admits: () => !locked.now });
    const started = await start(await save());
    if (!started.ok) throw new Error('the run should start');
    await brake(started.value.id);
    locked.now = true;
    expect(await service.approve(approval(dataset, started.value.id))).toMatchObject({
      ok: false,
      errors: [{ message: expect.stringMatching(/locked/) }],
    });
    expect(await service.removeWithDocuments(removal(dataset))).toMatchObject({ ok: false });
    expect(await recordOf(started.value.id)).toMatchObject({ status: 'waiting' });
  });

  it('a scheduled run in lockdown sends no job and is recorded as failed', async () => {
    const clock = { now: new Date('2026-10-07T10:00:00Z') };
    const { save, service } = boot({ clock, admits: () => false });
    const pipeline = await save('daily');
    clock.now = new Date('2026-10-08T01:00:30Z');
    const [fired] = await service.runDue(() => target(pipeline.dataset), 'platform');
    expect(fired).toMatchObject({ status: 'failed', error: expect.stringMatching(/locked/) });
    const { rows } = await db.pool.query(
      `select j.id from pgboss.job j join ingestion_executions e on e.id = j.data ->> 'run'
        where e.dataset = $1`,
      [pipeline.dataset],
    );
    expect(rows).toEqual([]);
  });

  it('the check for stopped runs leaves a run that runs as jobs alone', async () => {
    const clock = { now: new Date('2026-11-02T10:00:00Z') };
    const { save, start, service } = boot({ clock });
    const started = await start(await save());
    if (!started.ok) throw new Error(JSON.stringify(started.errors));
    clock.now = new Date('2026-11-03T10:00:00Z');
    await service.failStaleRuns();
    expect(await recordOf(started.value.id)).toEqual({ status: 'running', runs_as_jobs: true });
  });
});

describe('pushes into a dataset on the knowledge database', () => {
  it('an upload into a dataset on the knowledge database is one push run whose jobs commit with it, beside an open run of its pipeline', async () => {
    const { dataset, saveUploads, succeeded, start, push } = boot();
    const pipeline = await saveUploads();
    await succeeded(pipeline);
    const open = await start(pipeline);
    if (!open.ok) throw new Error(JSON.stringify(open.errors));

    const { run } = await push(['rec-a', 'rec-b']);
    const { rows } = await db.pool.query<{ status: string; push: boolean; runs_as_jobs: boolean }>(
      `select status, push, runs_as_jobs from ingestion_executions where id = $1`,
      [run],
    );
    expect(rows).toEqual([{ status: 'running', push: true, runs_as_jobs: true }]);
    expect(await pushJobs(run ?? '')).toEqual([
      {
        singleton_key: `${dataset}#rec-a`,
        data: { run, tenant, dataset, record: 'rec-a' },
      },
      {
        singleton_key: `${dataset}#rec-b`,
        data: { run, tenant, dataset, record: 'rec-b' },
      },
    ]);
    expect(await recordOf(open.value.id)).toEqual({ status: 'running', runs_as_jobs: true });

    let lost = '';
    const failing = boot({
      sender: {
        ...ingestSender(api),
        push: async (pushed, record, transaction) => {
          lost = pushed.id;
          await pushSender(api).push(pushed, record, transaction);
          throw new Error('the connection dropped before commit');
        },
      },
    });
    await failing.succeeded(await failing.saveUploads());
    await expect(failing.push(['rec-a'])).rejects.toThrow(/connection dropped/);
    expect(lost).not.toBe('');
    expect(await recordOf(lost)).toBeUndefined();
    expect(await pushJobs(lost)).toEqual([]);
  });

  it("a push run is not its pipeline's latest run, and a delete waits for it", async () => {
    const { service, dataset, saveUploads, succeeded, push } = boot();
    await succeeded(await saveUploads());
    const { run } = await push(['rec-a']);
    expect(await publicDatasetState(service, tenant, dataset)).toBe('ready');
    expect(await service.openRuns(tenant, dataset)).toEqual([run]);
  });

  it('an upload is refused like a run start in lockdown, during a dataset delete or an engine switch', async () => {
    let admitted = true;
    const { service, dataset, saveUploads, succeeded, start } = boot({ admits: () => admitted });
    const pipeline = await saveUploads();
    await succeeded(pipeline);
    const refusals = async () => ({
      push: await service.preparePush({ scope: tenant, dataset, by: 'employee:test:kari' }),
      start: await start(pipeline),
    });
    const same = async (message: RegExp) => {
      const { push, start: started } = await refusals();
      expect(push).toMatchObject({
        ok: false,
        errors: [{ message: expect.stringMatching(message) }],
      });
      expect(push).toEqual(started);
    };

    admitted = false;
    await same(/locked/);
    admitted = true;

    const release = await service.hold(dataset, 'employee:test:kari', 'Sletter datasettet');
    await same(/being deleted/);
    await release?.();

    service.holdWith(async (id) => (id === dataset ? 'filer-switch' : undefined));
    await same(/switched to another search engine/);

    const { rows } = await db.pool.query(
      `select id from ingestion_executions where dataset = $1 and push`,
      [dataset],
    );
    expect(rows).toEqual([]);
  });

  it('no push run starts while the push queue does not exist yet', async () => {
    // The worker of the release before installs no knowledge.push-2 queue.
    const { dataset, saveUploads, succeeded, push } = boot({
      sender: {
        ...ingestSender(api),
        ...pushSender({
          send: (queue, data, options) =>
            api.send({ ...queue, name: 'knowledge.push-missing' }, data, options),
        }),
      },
    });
    await succeeded(await saveUploads());
    expect(await push(['rec-a'])).toEqual({});
    const { rows } = await db.pool.query(
      `select id from ingestion_executions where dataset = $1 and push`,
      [dataset],
    );
    expect(rows).toEqual([]);
  });
});
