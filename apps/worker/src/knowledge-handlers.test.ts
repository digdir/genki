import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  copyListing,
  copyOwner,
  documentId,
  knowledgeListingOf,
  memoryListingProgress,
  parquetSourcesOf,
  pipelineSpec,
  uploadDocumentId,
  uploadPrefix,
  type CopyListingOptions,
  type CopySource,
  type IngestSourceOptions,
  type PipelineSpec,
  hostPacer,
} from '@genai/ingest';
import {
  knowledgeFillQueue,
  knowledgeIndexQueue,
  knowledgeIngestQueue,
  knowledgePlatformQueues,
  knowledgePush2Queue,
  knowledgeServerQueues,
  type Job,
  type JobData,
  type QueueWork,
} from '@genai/jobs';
import { InMemoryBlobStore } from '@genai/port-blob';
import { EmbeddingError, type EmbeddingPort } from '@genai/port-embedding';
import type { DatasetConfig, IndexDocument, KnowledgeConnection } from '@genai/port-knowledge';
import {
  attachGeneration,
  generationLockSpace,
  knowledgeRecordsOf,
  migrateKnowledgeServer,
  openKnowledgePools,
  partitionOf,
  pgvectorEngine,
  prepareGeneration,
  setUpKnowledgeServer,
  type PgvectorDatasetOptions,
} from '@genai/providers-pgvector';
import { installJobQueue, PgBossJobQueue } from '@genai/providers-pgboss';
import { parquetReader } from '@genai/providers-parquet';
import {
  createPool,
  createPostgresStores,
  ingestSender,
  LocalKeyWrapper,
  PostgresJobRunRecords,
  PostgresJobRuns,
  pushSender,
  runtimeRole,
  workerRole,
} from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { knowledgeWork } from './knowledge-handlers.js';
import { givingWayWhileStarting } from './starting-give-way.js';
import { runProgress, type RunProgress } from './run-progress.js';

const ORG = '991825827';
const signal = new AbortController().signal;
const unpaced = () => hostPacer({ intervalMs: 0, readRobots: async () => undefined });

/** Generations the ingest handler asked the owner to prepare. */
const ownerPrepares: string[] = [];
let platformContainer: StartedPostgreSqlContainer;
let knowledgeContainer: StartedPostgreSqlContainer;
let platform: Awaited<ReturnType<typeof createPostgresStores>>;
let workerStores: Awaited<ReturnType<typeof createPostgresStores>>;
type Pool = ReturnType<typeof createPool>;
let admin: Pool;
let knowledgeServer: ReturnType<typeof openKnowledgePools>;
let knowledgeQueue: PgBossJobQueue;
let runRecords: PostgresJobRunRecords;
let folderRoot: string;

const owner = () => knowledgeServer.pools.owner as Pool;
const writer = () => knowledgeServer.pools.writer as Pool;

beforeAll(async () => {
  [platformContainer, knowledgeContainer] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start(),
    new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start(),
  ]);
  const wrapper = new LocalKeyWrapper(randomBytes(32));
  platform = await createPostgresStores(
    { connectionString: platformContainer.getConnectionUri() },
    wrapper,
  );
  workerStores = await createPostgresStores(
    { connectionString: platformContainer.getConnectionUri() },
    wrapper,
    { role: workerRole },
  );
  admin = createPool({ connectionString: knowledgeContainer.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password 'login-pw'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  knowledgeServer = openKnowledgePools(
    {
      host: knowledgeContainer.getHost(),
      port: knowledgeContainer.getPort(),
      database: knowledgeContainer.getDatabase(),
      user: 'knowledge_worker',
      password: 'login-pw',
    },
    'worker',
  );
  await migrateKnowledgeServer(owner());
  await installJobQueue(owner(), knowledgeServerQueues(60_000), {
    worker: 'genai_knowledge_writer',
  });
  knowledgeQueue = await PgBossJobQueue.start(writer(), { works: false });
  runRecords = new PostgresJobRunRecords(
    workerStores.runtimePool,
    ingestSender({ send: async () => null }),
  );
  folderRoot = await mkdtemp(join(tmpdir(), 'knowledge-handlers-'));
}, 240_000);

afterAll(async () => {
  await knowledgeQueue?.stop();
  await knowledgeServer?.close();
  await admin?.end();
  for (const db of [platform, workerStores]) {
    await db?.close();
    await db?.runtimePool.end();
    await db?.pool.end();
  }
  await stopPostgres(platformContainer);
  await stopPostgres(knowledgeContainer);
});

let datasets = 0;

/** A dataset on the knowledge database with an attached generation, a folder and its pipeline. */
const scenario = async (
  source: Record<string, unknown> = {},
  sourceOptions?: IngestSourceOptions,
  extra: {
    /** The embedding the generation is built with; the catalog's dataset may name another. */
    builtWith?: DatasetConfig['embedding'];
    catalogEmbedding?: DatasetConfig['embedding'];
    embedded?: string[];
    bound?: () => void;
    /** The pipeline's last saved version; as the API leaves it, deleted for a removal run. */
    latestPipeline?: () => { version: number; deleted: boolean };
    /** `knowledge.heavyThreshold` and `knowledge.nightWindow` as the worker reads them. */
    heavy?: {
      threshold: number;
      window: string;
      now?: Date;
      givingWay?: (generation: string) => Promise<void>;
    };
    /** Leaves the catalog's generation unmade, as for a dataset just published. */
    unprepared?: boolean;
    /** How the dataset differs at an engine switch's endpoint, for runs that name the switch. */
    switched?: Partial<DatasetConfig>;
    /** The chunking an engine switch that rebuilds the dataset fills its generation with. */
    switchChunking?: unknown;
    /** A platform dataset, such as digdir/genki-docs, instead of one of the organisation's. */
    platform?: boolean;
    /** What a copy run reads from the dataset's current engine. */
    copy?: Omit<CopyListingOptions, 'earlierIds'>;
    /** Holds an embedding call until it resolves. */
    embedWait?: (texts: string[]) => Promise<void>;
    /** Holds each source load, and each write into the generation, until it resolves. */
    loadWait?: () => Promise<void>;
    storeWait?: () => Promise<void>;
    /** Collects the options each index job opens its embedder with. */
    opened?: unknown[];
    /** Collects the worker's log lines. */
    logged?: { msg: string; fields: Record<string, unknown> }[];
    progress?: RunProgress;
    /** The filters the dataset declares, which its generation indexes. */
    filters?: DatasetConfig['filters'];
    /** Whether the catalog's latest version of the dataset is a deletion. */
    deleted?: () => boolean;
    /** Collects, per listing, the run whose kept pages it was given; none when it was given none. */
    listed?: { progress: string | undefined }[];
    /** While it holds, the listing comes back as an inexact CELLAR listing does: new records only. */
    inexact?: { now: boolean };
    /** Called as the listing gives each document. */
    onListed?: () => Promise<void>;
    /** While it holds, the worker is still starting: its catalog is not read yet (issue 583). */
    starting?: { now: boolean };
  } = {},
) => {
  datasets += 1;
  const dataset: DatasetConfig = {
    id: extra.platform ? `digdir/docs-${datasets}` : `${ORG}/docs-${datasets}`,
    filters: extra.filters ?? {},
    options: {},
    generation: `g-handlers-${datasets}`,
    ...(extra.catalogEmbedding ? { embedding: extra.catalogEmbedding } : {}),
  };
  const built = { ...dataset, ...(extra.builtWith ? { embedding: extra.builtWith } : {}) };
  if (!extra.unprepared) {
    await prepareGeneration(owner(), built, dataset.generation as string);
    await attachGeneration(owner(), built, dataset.generation as string);
  }
  const folder = `docs-${datasets}`;
  await mkdir(join(folderRoot, folder));
  const spec = pipelineSpec.parse({
    name: 'Docs',
    source: source.kind ? source : { kind: 'folder', path: folder, ...source },
    chunking: { minimumLength: 1 },
  });
  const sent: Record<string, string>[] = [];
  const sentTo: { queue: string; data: Record<string, string>; startAfter?: Date }[] = [];
  const sentAgain: { queue: string; data: Record<string, string>; startAfter: Date }[] = [];
  const failing = { load: false };
  // As main.ts's runtimeFor: the catalog cannot be read while the worker starts.
  const stillStarting = () => {
    if (extra.starting?.now)
      throw new Error('the worker is still starting, so it cannot read the catalog yet');
  };
  const records = knowledgeRecordsOf(writer());
  const work = knowledgeWork({
    records: {
      ...records,
      replace: async (...args) => {
        await extra.storeWait?.();
        return records.replace(...args);
      },
    },
    knowledge: {
      send: async (queue, data, options) => {
        sent.push(data as Record<string, string>);
        sentTo.push({
          queue: queue.name,
          data: data as Record<string, string>,
          ...(options?.startAfter ? { startAfter: options.startAfter } : {}),
        });
        return knowledgeQueue.send(queue, data, options);
      },
      sendAgain: async (queue, j, options) => {
        sentAgain.push({
          queue: queue.name,
          data: j.data as Record<string, string>,
          startAfter: options.startAfter,
        });
      },
    },
    heavy: {
      threshold: () => extra.heavy?.threshold ?? 100_000,
      window: () => extra.heavy?.window ?? '01:00-06:00',
      ...(extra.heavy?.now ? { now: () => extra.heavy?.now as Date } : {}),
      ...(extra.heavy?.givingWay ? { givingWay: extra.heavy.givingWay } : {}),
    },
    runs: runRecords,
    // As main.ts: a removal run names its pipeline's deleted version, which has no source.
    pipeline: async (run) => (run.removes ? undefined : spec),
    latestPipeline: async (run) =>
      extra.latestPipeline?.() ?? { version: run.pipelineVersion, deleted: run.removes === true },
    dataset: (id) => {
      stillStarting();
      return id === dataset.id ? dataset : undefined;
    },
    switchDataset: async (run) => {
      stillStarting();
      return run.dataset === dataset.id && run.engineSwitch === 'docs:1' && extra.switched
        ? { ...dataset, ...extra.switched }
        : undefined;
    },
    switchChunking: async (run) =>
      run.dataset === dataset.id && run.engineSwitch === 'docs:1'
        ? extra.switchChunking
        : undefined,
    generationExists: async (generation) =>
      Boolean(
        (await owner().query(`select 1 from kn_generations where generation = $1`, [generation]))
          .rowCount,
      ),
    prepare: (d, generation) => {
      ownerPrepares.push(generation);
      return prepareGeneration(owner(), d, generation);
    },
    ...(extra.listed
      ? { listingProgress: (run) => Object.assign(memoryListingProgress(), { run: run.id }) }
      : {}),
    listingOf: async (pipeline: PipelineSpec, scope, s, _converter, progress) => {
      extra.listed?.push({ progress: (progress as { run?: string } | undefined)?.run });
      const listing = await knowledgeListingOf(pipeline, sourceOptions ?? { folderRoot }, scope, s);
      const inexact = extra.inexact;
      return {
        ...listing,
        ...(inexact
          ? { complete: () => !inexact.now && listing.complete(), newOnly: () => inexact.now }
          : {}),
        ...(extra.onListed
          ? {
              documents: async function* () {
                for await (const doc of listing.documents()) {
                  await extra.onListed?.();
                  yield doc;
                }
              },
            }
          : {}),
        load: async (record) => {
          if (failing.load) throw new Error('the file share went away');
          await extra.loadWait?.();
          return listing.load(record);
        },
      };
    },
    embedder: (d, _ctx, request) => {
      extra.opened?.push(request);
      if (!d.embedding) return undefined;
      const { model, dimensions } = d.embedding;
      return {
        info: () => ({ id: model, dimensions }),
        embed: async (texts: string[]) => {
          extra.embedded?.push(model);
          await extra.embedWait?.(texts);
          return { vectors: texts.map(() => Array.from({ length: dimensions }, () => 0.5)) };
        },
      } as unknown as EmbeddingPort;
    },
    ...(extra.bound ? { bound: extra.bound } : {}),
    ...(extra.deleted
      ? { deletedFromCatalog: async () => (extra.deleted as () => boolean)() }
      : {}),
    ...(extra.progress ? { progress: extra.progress } : {}),
    ...(extra.logged
      ? {
          log: (msg: string, fields: Record<string, unknown>) =>
            extra.logged?.push({ msg, fields }),
        }
      : {}),
    ...(extra.copy
      ? {
          copyListingOf: async () =>
            copyListing({ ...(extra.copy as CopyListingOptions), earlierIds: copyEarlierIds }),
        }
      : {}),
    admission: { records: runRecords, platformTenant: ORG, lockdown: false },
  });
  const file = (name: string, text: string) => writeFile(join(folderRoot, folder, name), text);
  return {
    dataset,
    generation: dataset.generation as string,
    work,
    sent,
    sentTo,
    sentAgain,
    file,
    failing,
  };
};

const startRun = async (
  dataset: string,
  names: {
    generation?: string;
    engineSwitch?: string;
    pipeline?: string;
    removes?: true;
  } = {},
) => {
  const id = crypto.randomUUID();
  await platform.pool.query(
    `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
       status, started_by, started_at, runs_as_jobs, admitted_at, generation, engine_switch, removes)
     values ($1, $2, $3, $7, 1, 'index-writer', 'running', 'test', $4, true, $4, $5, $6, $8)`,
    [
      id,
      ORG,
      dataset,
      new Date().toISOString(),
      names.generation ?? null,
      names.engineSwitch ?? null,
      names.pipeline ?? 'docs',
      names.removes ?? null,
    ],
  );
  return id;
};

const job = <T extends JobData>(queue: string, data: T): Job<T> => ({
  id: crypto.randomUUID(),
  queue,
  data,
  retryCount: 0,
  signal,
});

const handler = (work: QueueWork[], queue: string) => {
  const found = work.find((w) => w.queue.name === queue);
  if (!found) throw new Error(`no handler for ${queue}`);
  return found.handler;
};

/** Runs a run as the worker would: its ingest job, then each index job it sent. */
const runOnce = async (
  s: Awaited<ReturnType<typeof scenario>>,
  names: Parameters<typeof startRun>[1] = {},
) => {
  const run = await startRun(s.dataset.id, names);
  const before = s.sent.length;
  await handler(
    s.work.platform,
    knowledgeIngestQueue.name,
  )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
  for (const data of s.sent.slice(before))
    await handler(s.work.knowledge, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data));
  // Its jobs have ended, so the reconciler would end it now.
  const record = await runRecords.find(run);
  if (record)
    await runRecords.end(
      record,
      { status: 'succeeded', report: { failedDocuments: 0 } },
      new Date().toISOString(),
      { expiredError: 'expired' },
    );
  return { run, sent: s.sent.slice(before) };
};

const reportOf = async (run: string) =>
  (
    await platform.pool.query<{ report: Record<string, unknown> }>(
      `select report from ingestion_executions where id = $1`,
      [run],
    )
  ).rows[0]?.report;

const docsIn = async (generation: string) =>
  (
    await admin.query<{ id: string; title: string | null }>(
      `select id, title from ${partitionOf('kn_docs', generation)} order by id`,
    )
  ).rows;

const chunkTexts = async (generation: string) =>
  (
    await admin.query<{ text: string }>(
      `select text from ${partitionOf('kn_chunks', generation)} order by text`,
    )
  ).rows.map((r) => r.text);

const versions = async (dataset: string, generation: string) => {
  const { rows } = await admin.query<{ data_version: string; last_change: string }>(
    `select g.data_version::text, c.last_change::text
       from kn_generations g join src_changes c on c.dataset = g.dataset
      where g.generation = $1 and g.dataset = $2`,
    [generation, dataset],
  );
  return rows[0];
};

const ingestOnly = async (s: Awaited<ReturnType<typeof scenario>>) => {
  const run = await startRun(s.dataset.id);
  const before = s.sent.length;
  await handler(
    s.work.platform,
    knowledgeIngestQueue.name,
  )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
  return { run, sent: s.sent.slice(before) };
};

describe('heavy work and the VACUUM lock', () => {
  it("a writer that cannot get its generation's lock is sent again later, and says what holds it", async () => {
    const embedded: string[] = [];
    const givingWay = vi.fn(async () => undefined);
    const s = await scenario({}, undefined, {
      builtWith: { model: 'fake/embed', dimensions: 3 },
      catalogEmbedding: { model: 'fake/embed', dimensions: 3 },
      embedded,
      heavy: { threshold: 100_000, window: '01:00-06:00', givingWay },
    });
    await s.file('a.md', '# A\n\nInnhold i a.');
    const { sent } = await ingestOnly(s);
    const vacuum = await owner().connect();
    await vacuum.query(`select pg_advisory_lock($1::int, hashtext($2))`, [
      generationLockSpace,
      s.generation,
    ]);
    const before = Date.now();
    try {
      await handler(
        s.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, sent[0] as Record<string, string>));
    } finally {
      await vacuum.query(`select pg_advisory_unlock_all()`);
      vacuum.release();
    }
    expect(s.sentAgain).toHaveLength(1);
    expect(s.sentAgain[0]?.queue).toBe('knowledge.index');
    expect(givingWay).toHaveBeenCalledWith(s.generation);
    const wait = (s.sentAgain[0]?.startAfter.getTime() ?? 0) - before;
    expect(wait).toBeGreaterThanOrEqual(110_000);
    expect(wait).toBeLessThanOrEqual(130_000);
    expect(await docsIn(s.generation)).toEqual([]);
    // Given way before anything was embedded, so the retry pays for the model once.
    expect(embedded).toEqual([]);
    const { rows } = await admin.query(`select state from src_documents where dataset = $1`, [
      s.dataset.id,
    ]);
    expect(rows[0]?.state).toBeNull();
  }, 60_000);

  it("a run's index jobs become fill jobs once it has written the heavy threshold", async () => {
    // Tuesday 3 November 2026 at 14:00 in Oslo: the next window starts at 01:00, 00:00 UTC.
    const s = await scenario({}, undefined, {
      heavy: { threshold: 2, window: '01:00-06:00', now: new Date('2026-11-03T13:00:00Z') },
    });
    for (const name of ['a', 'b', 'c'])
      await s.file(`${name}.md`, `# ${name}\n\nInnhold i ${name}.`);
    const { run, sent } = await ingestOnly(s);
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    for (const data of sent) await index(job(knowledgeIndexQueue.name, data));
    expect(await reportOf(run)).toMatchObject({ stored: 2, chunks: 2 });
    const fills = s.sentTo.filter((x) => x.queue === 'knowledge.fill');
    expect(fills).toEqual([
      { queue: 'knowledge.fill', data: sent[2], startAfter: new Date('2026-11-04T00:00:00Z') },
    ]);
    expect(await docsIn(s.generation)).toHaveLength(2);
    await handler(
      s.work.heavy,
      knowledgeFillQueue.name,
    )(job(knowledgeFillQueue.name, fills[0]?.data as Record<string, string>));
    expect(await docsIn(s.generation)).toHaveLength(3);
    expect(await reportOf(run)).toMatchObject({ stored: 3, chunks: 3 });
  }, 60_000);
});

describe('knowledge.ingest and knowledge.index', () => {
  it("a folder pipeline run twice with one file changed writes one document, reports 1 changed, and its generation's data version equals the dataset's last change", async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nFørste versjon av a.');
    await s.file('b.md', '# B\n\nInnhold i b.');
    const first = await runOnce(s);
    expect(first.sent).toHaveLength(2);
    expect(await docsIn(s.generation)).toHaveLength(2);

    await s.file('a.md', '# A\n\nAndre versjon av a.');
    const second = await runOnce(s);
    expect(second.sent).toHaveLength(1);
    expect(await reportOf(second.run)).toMatchObject({ changed: 1, unchanged: 1, stored: 1 });
    expect((await chunkTexts(s.generation)).join(' ')).toContain('Andre versjon av a.');
    expect((await chunkTexts(s.generation)).join(' ')).not.toContain('Første versjon');
    const v = await versions(s.dataset.id, s.generation);
    expect(v?.data_version).toBe(v?.last_change);
    expect(v?.last_change).toBe('3');
  }, 60_000);

  it("a folder dataset's documents get ids by its owner: platform or the organisation number", async () => {
    const s = await scenario({}, undefined, { platform: true });
    await s.file('a.md', '# A\n\nInnhold i a.');
    await runOnce(s);
    expect((await docsIn(s.generation)).map((d) => d.id)).toEqual([
      `folder:platform/${documentId(`docs-${datasets}/a.md`)}`,
    ]);
    const tenant = await scenario();
    await tenant.file('a.md', '# A\n\nInnhold i a.');
    await runOnce(tenant);
    expect((await docsIn(tenant.generation)).map((d) => d.id)).toEqual([
      `folder:${ORG}/${documentId(`docs-${datasets}/a.md`)}`,
    ]);
  }, 60_000);

  it("a run's report counts new, changed, deleted, unchanged, stored, skipped and failed documents", async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nInnhold i a.');
    await s.file('tom.md', '   ');
    await s.file('borte.md', '# Borte\n\nSnart borte.');
    const first = await runOnce(s);
    expect(await reportOf(first.run)).toMatchObject({
      new: 3,
      changed: 0,
      deleted: 0,
      unchanged: 0,
      stored: 2,
      skipped: 1,
      failed: [],
    });
    const { rm } = await import('node:fs/promises');
    await rm(join(folderRoot, `docs-${datasets}`, 'borte.md'));
    await runOnce(s);
    const third = await runOnce(s);
    expect(await reportOf(third.run)).toMatchObject({ deleted: 1, unchanged: 2 });
    expect((await docsIn(s.generation)).map((d) => d.title)).toEqual(['A']);
  }, 60_000);

  it('a run reports how many documents it sends jobs for', async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nInnhold i a.');
    await s.file('b.md', '# B\n\nInnhold i b.');
    const first = await runOnce(s);
    expect(await reportOf(first.run)).toMatchObject({ new: 2, sent: 2 });
    await s.file('c.md', '# C\n\nInnhold i c.');
    const again = await runOnce(s);
    expect(await reportOf(again.run)).toMatchObject({ new: 1, unchanged: 2, sent: 1 });
  }, 60_000);

  it('a redelivered ingest job counts the documents its first delivery indexed as sent', async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nInnhold i a.');
    await s.file('b.md', '# B\n\nInnhold i b.');
    const run = await startRun(s.dataset.id);
    const ingest = handler(s.work.platform, knowledgeIngestQueue.name);
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    for (const data of s.sent) await index(job(knowledgeIndexQueue.name, data));
    // The first delivery stopped before it reported its counts, as a deploy stops a long listing.
    await platform.pool.query(
      `update ingestion_executions
          set report = report - 'new' - 'changed' - 'deleted' - 'unchanged' - 'held' - 'sent'
        where id = $1`,
      [run],
    );
    await s.file('c.md', '# C\n\nInnhold i c.');
    const before = s.sent.length;
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    for (const data of s.sent.slice(before)) await index(job(knowledgeIndexQueue.name, data));
    expect(await reportOf(run)).toMatchObject({ new: 1, unchanged: 2, sent: 3, stored: 3 });
  }, 60_000);

  it('records in the run report whether its listing was exact', async () => {
    const inexact = { now: false };
    const s = await scenario({}, undefined, { inexact });
    await s.file('a.md', '# A\n\nInnhold i a.');
    const exact = await runOnce(s);
    expect(await reportOf(exact.run)).toMatchObject({ listing: 'exact' });
    inexact.now = true;
    const short = await runOnce(s);
    expect(await reportOf(short.run)).toMatchObject({ listing: 'inexact' });
  }, 60_000);

  it('counts the changed records an inexact run holds back as held in its report', async () => {
    const inexact = { now: false };
    const s = await scenario({}, undefined, { inexact });
    await s.file('a.md', '# A\n\nInnhold i a.');
    await s.file('b.md', '# B\n\nInnhold i b.');
    const first = await runOnce(s);
    expect(await reportOf(first.run)).toMatchObject({ new: 2, held: 0 });
    await s.file('b.md', '# B\n\nNytt innhold i b.');
    await s.file('c.md', '# C\n\nInnhold i c.');
    inexact.now = true;
    const held = await runOnce(s);
    expect(await reportOf(held.run)).toMatchObject({
      new: 1,
      changed: 0,
      held: 1,
      unchanged: 1,
      listing: 'inexact',
    });
    // B stays as stored until an exact night writes it.
    expect((await docsIn(s.generation)).map((d) => d.title).sort()).toEqual(['A', 'B', 'C']);
    const texts = (await chunkTexts(s.generation)).join('\n');
    expect(texts).toContain('Innhold i b.');
    expect(texts).not.toContain('Nytt innhold i b.');
    expect(held.sent).toHaveLength(1);
  }, 60_000);

  it('a handler run twice leaves the same result (knowledge.ingest and knowledge.index)', async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nInnhold i a.');
    const run = await startRun(s.dataset.id);
    const ingest = handler(s.work.platform, knowledgeIngestQueue.name);
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const { rows: queued } = await admin.query(
      `select id from pgboss.job where name = 'knowledge.index' and data ->> 'run' = $1`,
      [run],
    );
    expect(queued).toHaveLength(1);
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    const data = s.sent.at(-1) as Record<string, string>;
    await index(job(knowledgeIndexQueue.name, data));
    const once = { docs: await docsIn(s.generation), chunks: await chunkTexts(s.generation) };
    await index(job(knowledgeIndexQueue.name, data));
    expect({ docs: await docsIn(s.generation), chunks: await chunkTexts(s.generation) }).toEqual(
      once,
    );
    const v = await versions(s.dataset.id, s.generation);
    expect(v?.data_version).toBe('1');
    expect(v?.last_change).toBe('1');
  }, 60_000);

  it("the ingest job's listing reads on from its own run's kept pages (issue 1416)", async () => {
    const listed: { progress: string | undefined }[] = [];
    const s = await scenario({}, undefined, { listed });
    await s.file('a.md', '# A\n\nInnhold i a.');
    const run = await startRun(s.dataset.id);
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(listed).toEqual([{ progress: run }]);
  }, 60_000);

  it("an index job names its document by the record's number, never its source id", async () => {
    const s = await scenario();
    await s.file('personnavn-ola-nordmann.md', '# Søknad\n\nInnhold.');
    const { sent } = await runOnce(s);
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0] ?? {}).sort()).toEqual(['generation', 'record', 'run', 'tenant']);
    expect(sent[0]?.record).toMatch(/^\d+$/);
    expect(JSON.stringify(sent)).not.toContain('ola-nordmann');
  }, 60_000);
  it('a crawled page is deleted after a 404 or 410 seen twice', async () => {
    const pages: Record<string, string> = {
      'https://www.example.no/sitemap.xml':
        '<urlset><url><loc>https://www.example.no/side.md</loc><lastmod>2026-10-30</lastmod></url></urlset>',
      'https://www.example.no/side.md': '# Side\n\nInnhold.',
    };
    const s = await scenario(
      { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
      {
        hosts: unpaced(),
        web: {
          resolve: async () => ['93.184.216.34'],
          fetch: (async (url: string | URL | Request) => {
            const body = pages[String(url)];
            return body === undefined ? new Response('', { status: 404 }) : new Response(body);
          }) as typeof fetch,
        },
      },
    );
    await runOnce(s);
    expect(await docsIn(s.generation)).toHaveLength(1);
    delete pages['https://www.example.no/side.md'];
    const record = s.sent[0] as Record<string, string>;
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    const indexAgain = async () => {
      const run = await startRun(s.dataset.id);
      await index(job(knowledgeIndexQueue.name, { ...record, run }));
      const ended = await runRecords.find(run);
      if (ended)
        await runRecords.end(ended, { status: 'succeeded' }, new Date().toISOString(), {
          expiredError: 'expired',
        });
    };
    await indexAgain();
    expect(await docsIn(s.generation)).toHaveLength(1);
    await indexAgain();
    expect(await docsIn(s.generation)).toEqual([]);
    const { rows } = await admin.query(`select id_hash from src_tombstones where dataset = $1`, [
      s.dataset.id,
    ]);
    expect(rows).toHaveLength(1);
  }, 60_000);
  it('a timeout while listing one page without lastmod fails that document and the run continues', async () => {
    const url = (name: string) => `https://www.example.no/${name}.md`;
    const s = await scenario(
      { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
      {
        hosts: unpaced(),
        web: {
          resolve: async () => ['93.184.216.34'],
          fetch: (async (asked: string | URL | Request) => {
            if (String(asked) === url('treg'))
              throw new DOMException('The operation timed out.', 'TimeoutError');
            return new Response(
              String(asked).endsWith('sitemap.xml')
                ? `<urlset>${['a', 'treg', 'b'].map((n) => `<url><loc>${url(n)}</loc></url>`).join('')}</urlset>`
                : '# Side\n\nInnhold.',
            );
          }) as typeof fetch,
        },
      },
    );
    const run = await startRun(s.dataset.id);
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(s.sent).toHaveLength(3);
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    const ended = await Promise.allSettled(
      s.sent.map((data) => index(job(knowledgeIndexQueue.name, data))),
    );
    expect(ended.filter((e) => e.status === 'rejected')).toHaveLength(1);
    expect(await reportOf(run)).toMatchObject({ new: 3, stored: 2 });
    expect(await docsIn(s.generation)).toHaveLength(2);
    const { rows } = await admin.query<{ state: string; reason: string }>(
      `select state, reason from src_documents where number = any($1::bigint[]) and state = 'failed'`,
      [s.sent.map((data) => data.record)],
    );
    expect(rows).toEqual([{ state: 'failed', reason: 'TimeoutError' }]);
  }, 60_000);

  describe('a page without lastmod that did not answer while listed, then answered its index job', () => {
    type Answer = () => Response;
    const answers: Answer = () => new Response('# Side\n\nInnhold.');
    const timesOut: Answer = () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    };
    const siteWith = async () => {
      const site = { answer: timesOut };
      const s = await scenario(
        { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
        {
          hosts: unpaced(),
          web: {
            resolve: async () => ['93.184.216.34'],
            fetch: (async (asked: string | URL | Request) =>
              String(asked).endsWith('sitemap.xml')
                ? new Response(
                    '<urlset><url><loc>https://www.example.no/treg.md</loc></url></urlset>',
                  )
                : site.answer()) as typeof fetch,
          },
        },
      );
      const runWith = async (listed: Answer, indexed: Answer) => {
        site.answer = listed;
        const { run, sent } = await ingestOnly(s);
        site.answer = indexed;
        const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
        const jobs = await Promise.allSettled(
          sent.map((data) => index(job(knowledgeIndexQueue.name, data))),
        );
        const report = await reportOf(run);
        const record = await runRecords.find(run);
        if (record)
          await runRecords.end(record, { status: 'succeeded' }, new Date().toISOString(), {
            expiredError: 'expired',
          });
        return { jobs, report };
      };
      expect((await runWith(timesOut, answers)).report).toMatchObject({ new: 1, stored: 1 });
      return { s, runWith };
    };

    it('fails again in the next run when it times out both times', async () => {
      const { s, runWith } = await siteWith();
      const { jobs } = await runWith(timesOut, timesOut);
      expect(jobs).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ name: 'TimeoutError' }) },
      ]);
      expect(await docsIn(s.generation)).toHaveLength(1);
    }, 60_000);

    it('keeps its stored version when only its job answers, until a listing reads it', async () => {
      const { s, runWith } = await siteWith();
      const newer: Answer = () => new Response('# Side\n\nNytt innhold.');
      expect((await runWith(timesOut, newer)).report).toMatchObject({ unchanged: 1, checked: 1 });
      expect((await chunkTexts(s.generation)).join(' ')).not.toContain('Nytt innhold.');
      expect((await runWith(newer, newer)).report).toMatchObject({ changed: 1, stored: 1 });
      expect((await chunkTexts(s.generation)).join(' ')).toContain('Nytt innhold.');
    }, 60_000);

    it('is written again from what its job fetched when the listing before read it', async () => {
      const { s, runWith } = await siteWith();
      const newer: Answer = () => new Response('# Side\n\nNytt innhold.');
      await runWith(answers, answers);
      expect((await runWith(timesOut, newer)).report).toMatchObject({ changed: 1, stored: 1 });
      expect((await chunkTexts(s.generation)).join(' ')).toContain('Nytt innhold.');
    }, 60_000);

    it('is deleted after a 404 in each of the next two runs', async () => {
      const { s, runWith } = await siteWith();
      const gone: Answer = () => new Response('', { status: 404 });
      expect((await runWith(gone, gone)).report).toMatchObject({ skipped: 1 });
      expect(await docsIn(s.generation)).toHaveLength(1);
      expect((await runWith(gone, gone)).report).toMatchObject({ removed: 1 });
      expect(await docsIn(s.generation)).toEqual([]);
    }, 60_000);
  });

  it('an index job reports a re-checked page and a removed document as done', async () => {
    const pages: Record<string, string> = {
      'https://www.example.no/sitemap.xml':
        '<urlset><url><loc>https://www.example.no/side.md</loc><lastmod>2026-10-30</lastmod></url></urlset>',
      'https://www.example.no/side.md': '# Side\n\nInnhold.',
    };
    const s = await scenario(
      { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
      {
        hosts: unpaced(),
        web: {
          resolve: async () => ['93.184.216.34'],
          fetch: (async (url: string | URL | Request) => {
            const body = pages[String(url)];
            return body === undefined ? new Response('', { status: 404 }) : new Response(body);
          }) as typeof fetch,
        },
      },
    );
    await runOnce(s);
    const record = s.sent[0] as Record<string, string>;
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    // A 404 counts once per run, so each index job runs in a run of its own.
    const indexIn = async () => {
      const run = await startRun(s.dataset.id);
      await index(job(knowledgeIndexQueue.name, { ...record, run }));
      const report = await reportOf(run);
      const ended = await runRecords.find(run);
      if (ended)
        await runRecords.end(ended, { status: 'succeeded' }, new Date().toISOString(), {
          expiredError: 'expired',
        });
      return report;
    };
    expect(await indexIn()).toMatchObject({ checked: 1 });
    delete pages['https://www.example.no/side.md'];
    expect(await indexIn()).toMatchObject({ skipped: 1 });
    expect(await indexIn()).toMatchObject({ removed: 1 });
    expect(await docsIn(s.generation)).toEqual([]);
  }, 60_000);
  it('a failed index job keeps what its generation held and leaves the data version below its change', async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nFørste versjon.');
    await s.file('b.md', '# B\n\nInnhold i b.');
    await runOnce(s);
    await s.file('a.md', '# A\n\nAndre versjon.');
    s.failing.load = true;
    const run = await startRun(s.dataset.id);
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const data = s.sent.at(-1) as Record<string, string>;
    await expect(
      handler(s.work.knowledge, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data)),
    ).rejects.toThrow('the file share went away');
    expect((await chunkTexts(s.generation)).join(' ')).toContain('Første versjon.');
    const { rows } = await admin.query<{ state: string; reason: string }>(
      `select state, reason from src_documents where number = $1::bigint`,
      [data.record],
    );
    expect(rows[0]).toEqual({ state: 'failed', reason: 'Error' });
    const v = await versions(s.dataset.id, s.generation);
    expect(v).toEqual({ data_version: '2', last_change: '3' });
    const ended = await runRecords.find(run);
    if (ended)
      await runRecords.end(ended, { status: 'succeeded' }, new Date().toISOString(), {
        expiredError: 'expired',
      });
  }, 60_000);

  it("the next run writes a failed document again without a source change, and the data version reaches the dataset's last change", async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nFørste versjon.');
    await runOnce(s);
    await s.file('a.md', '# A\n\nAndre versjon.');
    s.failing.load = true;
    await expect(runOnce(s)).rejects.toThrow('the file share went away');
    await platform.pool.query(
      `update ingestion_executions set status = 'succeeded', ended_at = $2
        where dataset = $1 and status = 'running'`,
      [s.dataset.id, new Date().toISOString()],
    );
    s.failing.load = false;
    const retry = await runOnce(s);
    expect(retry.sent).toHaveLength(1);
    expect(await reportOf(retry.run)).toMatchObject({ changed: 0, unchanged: 1, stored: 1 });
    expect((await chunkTexts(s.generation)).join(' ')).toContain('Andre versjon.');
    const v = await versions(s.dataset.id, s.generation);
    expect(v?.data_version).toBe(v?.last_change);
  }, 60_000);
  it("a redelivered ingest job keeps the run's first counts", async () => {
    const s = await scenario();
    await s.file('a.md', '# A\n\nInnhold i a.');
    const run = await startRun(s.dataset.id);
    const ingest = handler(s.work.platform, knowledgeIngestQueue.name);
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const data = s.sent.at(-1) as Record<string, string>;
    await handler(s.work.knowledge, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data));
    await ingest(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(await reportOf(run)).toMatchObject({ new: 1, unchanged: 0, stored: 1 });
  }, 60_000);

  it("index jobs embed with the generation's embedding model, not the catalog's", async () => {
    const embedded: string[] = [];
    const s = await scenario({}, undefined, {
      builtWith: { model: 'fake/old', dimensions: 3 },
      catalogEmbedding: { model: 'fake/new', dimensions: 3 },
      embedded,
    });
    await s.file('a.md', '# A\n\nInnhold i a.');
    await runOnce(s);
    expect(embedded.length).toBeGreaterThan(0);
    expect(new Set(embedded)).toEqual(new Set(['fake/old']));
  }, 60_000);

  it('a run that writes documents logs its progress once a minute', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const lines: Record<string, unknown>[] = [];
    const progress = runProgress((msg, fields) => lines.push({ msg, ...fields }));
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let embedding = () => {};
    const heldEmbedding = new Promise<void>((resolve) => {
      embedding = resolve;
    });
    try {
      const s = await scenario({}, undefined, {
        builtWith: { model: 'fake/small', dimensions: 3 },
        embedWait: (texts) => {
          if (!texts.some((t) => t.includes('Holdt'))) return Promise.resolve();
          embedding();
          return held;
        },
        // The fetch and the write each take a known time, so their sums never round to 0 on a fast runner.
        loadWait: () => new Promise((resolve) => setTimeout(resolve, 20)),
        storeWait: () => new Promise((resolve) => setTimeout(resolve, 20)),
        progress,
      });
      await s.file('a.md', '# A\n\nInnhold i a.');
      await s.file('b.md', '# B\n\nHoldt tilbake.');
      const { run, sent } = await ingestOnly(s);
      const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
      const jobs = sent.map((data) => index(job(knowledgeIndexQueue.name, data)));
      // The job that is not held has ended, its counts in the minute, before the minute is logged.
      await Promise.race(jobs);
      await vi.waitFor(async () => expect(await reportOf(run)).toMatchObject({ stored: 1 }));

      vi.advanceTimersByTime(60_000);
      expect(lines).toEqual([
        {
          msg: 'knowledge run progress',
          run,
          dataset: s.dataset.id,
          stored: 1,
          chunks: expect.any(Number),
          active: 1,
          // The job that stored has ended; the held one is still active.
          jobs: 1,
          waiting: 0,
          kept: 0,
          fetchMs: expect.any(Number),
          embedMs: expect.any(Number),
          storeMs: expect.any(Number),
        },
      ]);
      expect(lines[0]?.chunks).toBeGreaterThan(0);
      // The stored job's fetch and its write into Postgres reach the line (issue 1376).
      expect(lines[0]?.fetchMs).toBeGreaterThanOrEqual(15);
      expect(lines[0]?.storeMs).toBeGreaterThanOrEqual(15);

      // The held job's embed waits at least this long, and its time lands in the minute it ends.
      await heldEmbedding;
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      await Promise.all(jobs);
      vi.advanceTimersByTime(60_000);
      expect(lines[1]).toMatchObject({ stored: 1, active: 0 });
      expect(lines[1]?.embedMs).toBeGreaterThanOrEqual(40);

      vi.advanceTimersByTime(60_000);
      expect(lines).toHaveLength(2);
    } finally {
      release();
      progress.stop();
      vi.useRealTimers();
    }
  }, 60_000);

  it('an index job refuses a record of another dataset', async () => {
    const mine = await scenario();
    const other = await scenario();
    await other.file('b.md', '# B\n\nInnhold i b.');
    await runOnce(other);
    const foreign = other.sent.at(-1) as Record<string, string>;
    const run = await startRun(mine.dataset.id);
    await expect(
      handler(
        mine.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, { ...foreign, run })),
    ).rejects.toThrow(`is not a record of ${mine.dataset.id}`);
  }, 60_000);

  it('a knowledge job does nothing while the knowledge server is bound to another platform server', async () => {
    const s = await scenario({}, undefined, {
      bound: () => {
        throw new Error('the knowledge server is bound to another platform server');
      },
    });
    await s.file('a.md', '# A\n\nInnhold i a.');
    const run = await startRun(s.dataset.id);
    await expect(
      handler(
        s.work.platform,
        knowledgeIngestQueue.name,
      )(job(knowledgeIngestQueue.name, { run, tenant: ORG })),
    ).rejects.toThrow('bound to another platform server');
    expect(s.sent).toEqual([]);
    const { rows } = await admin.query(`select 1 from src_documents where dataset = $1`, [
      s.dataset.id,
    ]);
    expect(rows).toEqual([]);
  }, 60_000);

  it('an ingest job into a generation that exists does not log in as the owner', async () => {
    const ready = await scenario();
    await ready.file('a.md', '# A\n\nInnhold i a.');
    ownerPrepares.length = 0;
    await runOnce(ready);
    expect((await docsIn(ready.generation)).map((d) => d.title)).toEqual(['A']);
    expect(ownerPrepares).toEqual([]);
  }, 60_000);

  it("a cancelled run's ingest job prepares nothing", async () => {
    const switched = await scenario({}, undefined, {
      unprepared: true,
      switched: { embedding: { model: 'fake/embed', dimensions: 3 }, options: {} },
    });
    const target = `g-20261104-c${String(datasets).padStart(5, '0')}`;
    const run = await startRun(switched.dataset.id, { generation: target, engineSwitch: 'docs:1' });
    await platform.pool.query(
      `update ingestion_executions set cancel_requested_at = $2, cancelled_by = 'test' where id = $1`,
      [run, new Date().toISOString()],
    );
    ownerPrepares.length = 0;
    await handler(
      switched.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(ownerPrepares).toEqual([]);
  }, 60_000);

  it('a run cancelled while its ingest job lists writes no records', async () => {
    let run = '';
    const cancelling = await scenario({}, undefined, {
      onListed: async () => {
        await platform.pool.query(
          `update ingestion_executions set cancel_requested_at = $2, cancelled_by = 'test' where id = $1`,
          [run, new Date().toISOString()],
        );
      },
    });
    await cancelling.file('a.md', '# A\n\nInnhold i a.');
    run = await startRun(cancelling.dataset.id);
    await handler(
      cancelling.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(cancelling.sent).toEqual([]);
    const { rows } = await admin.query(`select 1 from src_documents where dataset = $1`, [
      cancelling.dataset.id,
    ]);
    expect(rows).toEqual([]);
  }, 60_000);

  it('the first ingest job prepares a generation that does not exist yet', async () => {
    // A dataset just published on the knowledge database: its catalog generation is not made yet.
    const fresh = await scenario({}, undefined, { unprepared: true });
    await fresh.file('a.md', '# A\n\nInnhold i a.');
    await runOnce(fresh);
    expect((await docsIn(fresh.generation)).map((d) => d.title)).toEqual(['A']);

    // A switch's run: the catalog still names the old engine, the run names the switch's generation.
    const embedding = { model: 'fake/embed', dimensions: 3 };
    const switched = await scenario({}, undefined, {
      unprepared: true,
      switched: { embedding, options: { textSearchConfig: 'english' } },
    });
    const target = `g-20261104-${String(datasets).padStart(6, '0')}`;
    await switched.file('b.md', '# B\n\nInnhold i b.');
    const run = await startRun(switched.dataset.id, { generation: target, engineSwitch: 'docs:1' });
    const before = switched.sent.length;
    await handler(
      switched.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    for (const data of switched.sent.slice(before))
      await handler(
        switched.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, data));
    const { rows } = await admin.query<{ dataset: string; state: string; recipe: unknown }>(
      `select dataset, state, recipe from kn_generations where generation = $1`,
      [target],
    );
    expect(rows[0]).toMatchObject({
      dataset: switched.dataset.id,
      state: 'standalone',
      recipe: { embedding, textSearchConfig: 'english' },
    });
    expect((await docsIn(target)).map((d) => d.title)).toEqual(['B']);
    expect(switched.sent.slice(before).every((d) => d.generation === target)).toBe(true);
  }, 60_000);
});

describe('the change brake', () => {
  const files = async (s: Awaited<ReturnType<typeof scenario>>, count: number, text: string) => {
    for (let i = 0; i < count; i += 1) await s.file(`f-${i}.md`, `# F${i}\n\n${text} ${i}.`);
  };
  const statusOf = async (run: string) => (await runRecords.find(run))?.status;
  const approve = (s: Awaited<ReturnType<typeof scenario>>, run: string) =>
    new PostgresJobRuns(platform.runtimePool, { send: async () => 'job' }).approve({
      dataset: s.dataset.id,
      pipeline: 'docs',
      execution: run,
      by: 'employee:test:kari',
      at: new Date().toISOString(),
    });

  it("a run that would change more than 5 % and more than 50 of its pipeline's documents stops for approval and releases its pipeline", async () => {
    const s = await scenario();
    await files(s, 51, 'Første');
    expect((await runOnce(s)).sent).toHaveLength(51);
    const before = await versions(s.dataset.id, s.generation);

    await files(s, 51, 'Andre');
    const large = await ingestOnly(s);
    expect(large.sent).toEqual([]);
    expect(await statusOf(large.run)).toBe('waiting');
    expect(await reportOf(large.run)).toMatchObject({ new: 0, changed: 51, deleted: 0 });
    expect(await versions(s.dataset.id, s.generation)).toEqual(before);
    // Its pipeline is free: another run becomes the open one, which one_open allows only then.
    expect(await statusOf(await startRun(s.dataset.id))).toBe('running');
  }, 90_000);

  it('an approved run lists again and goes on', async () => {
    const s = await scenario();
    await files(s, 51, 'Første');
    await runOnce(s);
    await files(s, 51, 'Andre');
    const { run } = await ingestOnly(s);
    // Changed after the run stopped: the approved run reads the source again, not what it read before.
    await s.file('f-0.md', '# F0\n\nTredje 0.');
    expect(await approve(s, run)).toMatchObject({ ok: true, value: { status: 'running' } });
    const before = s.sent.length;
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    for (const data of s.sent.slice(before))
      await handler(
        s.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, data));
    expect(await reportOf(run)).toMatchObject({ changed: 51, stored: 51 });
    const texts = (await chunkTexts(s.generation)).join(' ');
    expect(texts).toContain('Tredje 0.');
    expect(texts).not.toContain('Første');
  }, 90_000);

  it("a pipeline's first run in a dataset is not stopped, also after one that failed part way", async () => {
    const s = await scenario();
    await files(s, 1, 'Første');
    const part = await ingestOnly(s);
    await platform.pool.query(`update ingestion_executions set status = 'failed' where id = $1`, [
      part.run,
    ]);
    await files(s, 60, 'Første');
    const first = await ingestOnly(s);
    expect(await statusOf(first.run)).toBe('running');
    expect(first.sent.length).toBeGreaterThan(50);
  }, 90_000);

  it("an engine switch's own run is not stopped: a person starts and activates the switch", async () => {
    const s = await scenario({}, undefined, { switched: {} });
    await files(s, 51, 'Første');
    await runOnce(s);
    await files(s, 51, 'Andre');
    const run = await startRun(s.dataset.id, { generation: s.generation, engineSwitch: 'docs:1' });
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    expect(await statusOf(run)).toBe('running');
  }, 90_000);

  it('deleting a pipeline deletes the documents only it owns, through the change brake', async () => {
    const s = await scenario();
    await files(s, 52, 'Første');
    await runOnce(s);
    await admin.query(
      `update src_documents set owners = owners || array['other']
        where dataset = $1 and number = (select min(number) from src_documents where dataset = $1)`,
      [s.dataset.id],
    );
    const run = await startRun(s.dataset.id, { removes: true });
    const ingest = () =>
      handler(
        s.work.platform,
        knowledgeIngestQueue.name,
      )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    await ingest();
    expect(await statusOf(run)).toBe('waiting');
    expect(await reportOf(run)).toMatchObject({ deleted: 51 });
    expect(await docsIn(s.generation)).toHaveLength(52);

    await approve(s, run);
    const before = s.sent.length;
    await ingest();
    for (const data of s.sent.slice(before))
      await handler(
        s.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, data));
    expect(await docsIn(s.generation)).toHaveLength(1);
    const { rows } = await admin.query(`select owners from src_documents where dataset = $1`, [
      s.dataset.id,
    ]);
    expect(rows).toEqual([{ owners: ['other'] }]);
    expect(await reportOf(run)).toMatchObject({ deleted: 51, removed: 51 });
  }, 90_000);

  it('a removal deletes nothing until its deleted version is saved, nor once its pipeline is saved again', async () => {
    let latest = { version: 0, deleted: false };
    const s = await scenario({}, undefined, { latestPipeline: () => latest });
    await files(s, 2, 'Første');
    await runOnce(s);
    const run = await startRun(s.dataset.id, { removes: true });
    const ingest = () =>
      handler(
        s.work.platform,
        knowledgeIngestQueue.name,
      )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const states = async () =>
      (
        await admin.query<{ state: string }>(`select state from src_documents where dataset = $1`, [
          s.dataset.id,
        ])
      ).rows.map((r) => r.state);
    const before = await states();
    await expect(ingest()).rejects.toThrow(/not saved yet/);
    latest = { version: 2, deleted: false };
    await expect(ingest()).rejects.toThrow(/saved again/);
    expect(await states()).toEqual(before);
    latest = { version: 1, deleted: true };
    await ingest();
    expect(await states()).toEqual(['deleted', 'deleted']);
  }, 90_000);

  it('a small removal needs no approval, and the pipeline saved again after it has a first run', async () => {
    const s = await scenario();
    await files(s, 2, 'Første');
    await runOnce(s);
    await runOnce(s, { removes: true });
    expect(await docsIn(s.generation)).toEqual([]);
    await files(s, 60, 'Første');
    expect((await runOnce(s)).sent).toHaveLength(60);
  }, 90_000);
});

describe('a worker still starting', () => {
  it('a knowledge job taken while the worker is still starting is tried again, not dead-lettered', async () => {
    const starting = { now: false };
    const now = new Date('2026-11-15T06:57:32Z');
    const s = await scenario({}, undefined, {
      starting,
      unprepared: true,
      switched: { embedding: { model: 'fake/embed', dimensions: 3 }, options: {} },
      heavy: { threshold: 100_000, window: '01:00-06:00', now },
    });
    await s.file('a.md', '# A\n\nInnhold i a.');
    const target = `g-20261115-s${String(datasets).padStart(5, '0')}`;
    const run = await startRun(s.dataset.id, { generation: target, engineSwitch: 'docs:1' });
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const data = s.sent[0] as Record<string, string>;
    const sentAgain: { queue: string; key?: string; startAfter: Date }[] = [];
    const work = [...s.work.knowledge, ...s.work.heavy].map((entry) =>
      givingWayWhileStarting(entry, {
        starting: () => starting.now,
        queue: {
          sendAgain: async (queue, _job, options) =>
            void sentAgain.push({
              queue: queue.name,
              ...(options.key === undefined ? {} : { key: options.key }),
              startAfter: options.startAfter,
            }),
        },
        now: () => now,
      }),
    );
    starting.now = true;
    // Unwrapped, the job reads the catalog and fails, using a retry, as on 15 November.
    await expect(
      handler(s.work.knowledge, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data)),
    ).rejects.toThrow(/still starting/);
    for (const queue of [knowledgeIndexQueue, knowledgeFillQueue])
      await expect(
        handler(work, queue.name)({ ...job(queue.name, data), key: `${target}#${data.record}` }),
      ).resolves.toBeUndefined();
    expect(sentAgain).toEqual(
      [knowledgeIndexQueue, knowledgeFillQueue].map((queue) => ({
        queue: queue.name,
        key: `${target}#${data.record}`,
        startAfter: new Date(now.getTime() + 30_000),
      })),
    );
    expect(await docsIn(target)).toHaveLength(0);
    expect(await reportOf(run)).toMatchObject({ failed: [] });

    starting.now = false;
    await handler(work, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data));
    expect(await docsIn(target)).toHaveLength(1);
  }, 60_000);
});

describe('a rebuild of a dataset on the knowledge database', () => {
  it("a rebuild's run chunks with the switch's chunking and records it in the generation's recipe", async () => {
    const rebuilt = await scenario({}, undefined, {
      switched: {},
      switchChunking: {
        strategy: { kind: 'fixed-width', width: 12, overlap: 0 },
        minimumLength: 1,
        maximumLength: 4000,
      },
    });
    await rebuilt.file('a.md', '# A\n\nInnhold i a som er langt nok til flere biter.');
    const target = `g-20261209-r${String(datasets).padStart(5, '0')}`;
    const run = await startRun(rebuilt.dataset.id, { generation: target, engineSwitch: 'docs:1' });
    const before = rebuilt.sent.length;
    await handler(
      rebuilt.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    for (const data of rebuilt.sent.slice(before))
      await handler(
        rebuilt.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, data));
    const { rows } = await admin.query<{ recipe: { chunking: Record<string, unknown> } }>(
      `select recipe from kn_generations where generation = $1`,
      [target],
    );
    expect(rows[0]?.recipe.chunking.docs).toMatchObject({
      strategy: { kind: 'fixed-width', width: 12, overlap: 0 },
    });
    const chunks = await admin.query<{ text: string }>(
      `select text from ${partitionOf('kn_chunks', target)} order by position`,
    );
    expect(chunks.rows.length).toBeGreaterThan(2);
    expect(chunks.rows.every((c) => c.text.length <= 12)).toBe(true);
    // The dataset's active generation is chunked as its pipeline says, untouched by the rebuild.
    await platform.pool.query(
      `update ingestion_executions set status = 'succeeded', ended_at = now() where id = $1`,
      [run],
    );
    await runOnce(rebuilt);
    const active = await admin.query<{ recipe: { chunking: Record<string, unknown> } }>(
      `select recipe from kn_generations where generation = $1`,
      [rebuilt.generation],
    );
    expect(active.rows[0]?.recipe.chunking.docs).toMatchObject({
      strategy: { kind: 'header-based' },
    });
  }, 60_000);
});

const copyEarlierIds = new Map([['kudos:de77ffc7-1a57-456a-af49-167e699a4e6e', ['377252']]]);

const sourceDoc = (id: string, texts: string[]): IndexDocument => ({
  id,
  title: `Rapport ${id}`,
  fields: {
    type: 'Statusrapport',
    files: [{ url: `https://kudos.example/${id}.pdf`, sha256: `sha-${id}` }],
  },
  chunks: texts.map((text, position) => ({
    id: 'reused-by-the-source',
    position,
    text,
    metadata: { metadata: '{}' },
  })),
  phrases: [],
});

const copySource = (docs: IndexDocument[]): CopySource => ({
  list: async function* () {
    for (const { chunks, phrases, ...rest } of docs) {
      void chunks;
      void phrases;
      yield rest;
    }
  },
  document: async (id) => docs.find((d) => d.id === id),
});

/** A copy run of the engine switch `docs:1`, into the scenario's generation. */
const copyRun = (s: Awaited<ReturnType<typeof scenario>>) => ({
  pipeline: copyOwner,
  engineSwitch: 'docs:1',
  generation: s.generation,
});

describe('copying a dataset into the knowledge database', () => {
  const embedding = { model: 'fake/large-1536', dimensions: 3 };

  it('a switch into the knowledge database can copy a dataset, with a record per document', async () => {
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      copy: {
        source: copySource([sourceDoc('377252', ['Forord']), sourceDoc('364', ['Borte'])]),
        ids: 'kudos',
      },
    });
    const { run } = await runOnce(s, copyRun(s));
    const { rows } = await admin.query<{
      id: string;
      owners: string[];
      earlier_ids: string[];
      record: Record<string, unknown>;
      state: string;
    }>(`select id, owners, earlier_ids, record, state from src_documents where dataset = $1`, [
      s.dataset.id,
    ]);
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'kudos:de77ffc7-1a57-456a-af49-167e699a4e6e',
        owners: [copyOwner],
        earlier_ids: ['377252'],
        record: expect.objectContaining({ id: '377252', title: 'Rapport 377252' }),
        state: 'stored',
      }),
    ]);
    const files = await admin.query<{ file: string; sha256: string }>(
      `select file, sha256 from src_files where dataset = $1`,
      [s.dataset.id],
    );
    expect(files.rows).toEqual([
      { file: 'https://kudos.example/377252.pdf', sha256: 'sha-377252' },
    ]);
    expect(await reportOf(run)).toMatchObject({ new: 1, stored: 1, 'skipped.no_uuid': 1 });
  }, 60_000);

  it("copied chunks keep their text and order and are embedded with the target's model", async () => {
    const embedded: string[] = [];
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      embedded,
      copy: { source: copySource([sourceDoc('15d652024721', ['første', 'andre', 'tredje'])]) },
    });
    await runOnce(s, copyRun(s));
    const { rows } = await admin.query<{ position: number; text: string; dims: number }>(
      `select position, text, vector_dims(vec::vector) as dims
         from ${partitionOf('kn_chunks', s.generation)} order by position`,
    );
    expect(rows).toEqual([
      { position: 0, text: 'første', dims: 3 },
      { position: 1, text: 'andre', dims: 3 },
      { position: 2, text: 'tredje', dims: 3 },
    ]);
    expect(new Set(embedded)).toEqual(new Set(['fake/large-1536']));
  }, 60_000);
  it("index jobs open their embedder without the SDK's retries, since they wait out a 429 themselves", async () => {
    const opened: unknown[] = [];
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      opened,
      copy: { source: copySource([sourceDoc('377252', ['Forord'])]) },
    });

    await runOnce(s, copyRun(s));

    expect(opened).toEqual([{ retries: 0 }]);
  }, 60_000);

  it('a run cancelled while its index job waits out a 429 stops the job at once', async () => {
    let run = '';
    let calls = 0;
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      copy: { source: copySource([sourceDoc('377252', ['Forord'])]) },
      embedWait: async () => {
        calls += 1;
        await platform.pool.query(
          `update ingestion_executions set cancel_requested_at = $2, cancelled_by = 'test' where id = $1`,
          [run, new Date().toISOString()],
        );
        throw new EmbeddingError('rate_limited', 'the embedder is rate limited', {
          retryAfterMs: 10 * 60_000,
        });
      },
    });
    run = await startRun(s.dataset.id, copyRun(s));
    const before = s.sent.length;
    await handler(
      s.work.platform,
      knowledgeIngestQueue.name,
    )(job(knowledgeIngestQueue.name, { run, tenant: ORG }));
    const data = s.sent[before] as Record<string, string>;

    const started = Date.now();
    await expect(
      handler(s.work.knowledge, knowledgeIndexQueue.name)(job(knowledgeIndexQueue.name, data)),
    ).rejects.toMatchObject({ code: 'cancelled' });

    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 60_000);

  it('an index job whose embedder gives up logs model call failed once, with its code', async () => {
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      logged,
      copy: { source: copySource([sourceDoc('377252', ['Forord'])]) },
      embedWait: () => Promise.reject(new EmbeddingError('unavailable', 'down')),
    });

    await runOnce(s, copyRun(s)).catch(() => undefined);

    expect(logged.filter((l) => l.msg === 'model call failed')).toEqual([
      {
        msg: 'model call failed',
        fields: expect.objectContaining({ model: 'fake/large-1536', code: 'unavailable' }),
      },
    ]);
  }, 60_000);

  it('a copy whose embedder answers 429 for its first calls stores every document and fails none', async () => {
    let refused = 0;
    const s = await scenario({}, undefined, {
      builtWith: embedding,
      switched: { embedding },
      copy: {
        source: copySource([
          sourceDoc('377252', ['Forord']),
          sourceDoc('364', ['Kapittel']),
          sourceDoc('15d652024721', ['første', 'andre']),
        ]),
      },
      embedWait: () => {
        if (refused >= 4) return Promise.resolve();
        refused += 1;
        return Promise.reject(
          new EmbeddingError('rate_limited', 'the embedder is rate limited', { retryAfterMs: 5 }),
        );
      },
    });

    const { run } = await runOnce(s, copyRun(s));

    expect(refused).toBe(4);
    expect(await docsIn(s.generation)).toHaveLength(3);
    expect(await reportOf(run)).toMatchObject({ stored: 3 });
    expect((await reportOf(run))?.failed ?? []).toEqual([]);
  }, 60_000);
});

describe('a Parquet pipeline on the knowledge database', () => {
  const fixture = (name: string) =>
    new Uint8Array(
      readFileSync(
        join(
          import.meta.dirname,
          '../../../packages/providers-parquet/src/fixtures',
          `${name}.parquet`,
        ),
      ),
    );
  /** A dataset whose Parquet pipeline reads files uploaded to it. */
  const parquetScenario = async (
    mapping: Record<string, unknown>,
    filters: DatasetConfig['filters'] = {},
  ) => {
    const blobs = new InMemoryBlobStore();
    const scratch = await mkdtemp(join(tmpdir(), 'knowledge-parquet-'));
    const options: IngestSourceOptions = {
      uploads: blobs,
      parquet: parquetSourcesOf({ reader: parquetReader(), workingDirectory: scratch }, blobs),
    };
    const s = await scenario(
      { kind: 'parquet', upload: { name: 'innspill.parquet' }, mapping },
      options,
      { filters },
    );
    const upload = (name: string, file: string) =>
      blobs.put(
        { tenant: ORG, path: `${uploadPrefix(s.dataset.id, ORG)}${name}` },
        fixture(file),
        'application/vnd.apache.parquet',
      );
    return { ...s, blobs, scratch, upload };
  };
  /** The API's read pools, as `/api/facets` and a filtered document list read the dataset. */
  const reader = () =>
    openKnowledgePools(
      {
        host: knowledgeContainer.getHost(),
        port: knowledgeContainer.getPort(),
        database: knowledgeContainer.getDatabase(),
        user: 'knowledge_api',
        password: 'login-pw',
      },
      'api',
    );
  const shards = { fields: { id: 'id', title: 'title', text: ['body'] } };

  it('indexes each row once, and its list fields filter and facet like any multiselect field', async () => {
    const s = await parquetScenario(
      {
        fields: {
          id: 'id',
          title: 'term',
          text: ['definition', 'english'],
          metadata: ['record_id'],
        },
        lookups: [
          {
            upload: { name: 'records.parquet' },
            key: 'id',
            on: 'record_id',
            fields: ['jurisdiction', { column: 'safety_topics', as: 'topics' }],
          },
        ],
      },
      { topics: 'multiselect', jurisdiction: 'multiselect' },
    );
    await s.upload('innspill.parquet', 'definitions');
    await s.upload('records.parquet', 'lookup-records');

    const first = await runOnce(s);
    expect(await reportOf(first.run)).toMatchObject({ new: 26, stored: 26, failed: [] });
    expect(await docsIn(s.generation)).toHaveLength(26);
    expect(await readdir(s.scratch)).toEqual([]);

    const api = reader();
    const connection = pgvectorEngine({ knowledge: api.pools }).adapter.connect({
      options: { connection: 'knowledge' },
      timeoutMs: 5000,
    } as never) as KnowledgeConnection<PgvectorDatasetOptions>;
    const config: DatasetConfig<PgvectorDatasetOptions> = {
      ...s.dataset,
      options: {},
      allowed: [s.dataset.id],
    };
    const facets = await connection.facets(config, ['topics'], {}, signal);
    const [topic] = facets.topics ?? [];
    if (!topic) throw new Error('expected a topic facet');
    expect(topic.count).toBeGreaterThan(0);
    const page = await connection.documents?.(
      config,
      { filters: { topics: [topic.value] }, limit: 100 },
      signal,
    );
    expect(page?.documents.length).toBe(topic.count);
    for (const doc of page?.documents ?? [])
      expect(doc.fields.topics as unknown[]).toContain(topic.value);
    await api.close();

    const second = await runOnce(s);
    expect(second.sent).toEqual([]);
    expect(await reportOf(second.run)).toMatchObject({ new: 0, changed: 0, unchanged: 26 });
  }, 90_000);

  it('a re-upload indexes only the new rows, and a row gone from the file is deleted after two complete listings', async () => {
    const s = await parquetScenario(shards);
    await s.upload('innspill.parquet', 'shard-a');
    await runOnce(s);
    const ids = async () => (await docsIn(s.generation)).map((d) => d.title).sort();
    expect(await ids()).toEqual(['Title a', 'Title b']);

    await s.upload('innspill.parquet', 'reshard-a');
    const second = await runOnce(s);
    expect(second.sent).toHaveLength(1);
    expect(await reportOf(second.run)).toMatchObject({ new: 1, unchanged: 1, deleted: 0 });
    expect(await ids()).toEqual(['Title a', 'Title b', 'Title d']);

    const third = await runOnce(s);
    expect(await reportOf(third.run)).toMatchObject({ deleted: 1, unchanged: 2 });
    expect(await ids()).toEqual(['Title b', 'Title d']);
  }, 90_000);

  it('a missing file fails the listing and deletes nothing, however many runs miss it', async () => {
    const s = await parquetScenario(shards);
    const stored = await s.upload('innspill.parquet', 'shard-a');
    await runOnce(s);
    await s.blobs.delete(stored);

    for (let i = 0; i < 3; i++) {
      const run = await startRun(s.dataset.id);
      await expect(
        handler(
          s.work.platform,
          knowledgeIngestQueue.name,
        )(job(knowledgeIngestQueue.name, { run, tenant: ORG })),
      ).rejects.toMatchObject({
        sourceRefusal: true,
        message: 'the uploaded Parquet file is not in the dataset',
      });
      const failed = await runRecords.find(run);
      if (failed)
        await runRecords.end(failed, { status: 'failed' }, new Date().toISOString(), {
          expiredError: 'expired',
        });
    }
    const { rows } = await admin.query<{ missing: number; state: string }>(
      `select missing, state from src_documents where dataset = $1`,
      [s.dataset.id],
    );
    expect(rows).toEqual([
      { missing: 0, state: 'stored' },
      { missing: 0, state: 'stored' },
    ]);
    expect((await docsIn(s.generation)).map((d) => d.title).sort()).toEqual(['Title a', 'Title b']);
    expect(await readdir(s.scratch)).toEqual([]);
  }, 90_000);
});

describe('knowledge.push-2', () => {
  /** The API's side on the platform server: push runs and their jobs, as genai_runtime. */
  let apiQueue: PgBossJobQueue;
  let apiRuns: PostgresJobRuns;

  beforeAll(async () => {
    await installJobQueue(platform.pool, knowledgePlatformQueues, {
      worker: workerRole,
      readers: [runtimeRole],
      senders: [runtimeRole],
    });
    apiQueue = await PgBossJobQueue.start(platform.runtimePool, { works: false });
    apiRuns = new PostgresJobRuns(platform.runtimePool, {
      ...ingestSender(apiQueue),
      ...pushSender(apiQueue),
    });
  }, 60_000);

  afterAll(async () => {
    await apiQueue?.stop();
  });

  /** An upload store that runs `during` once, as a full run's listing has just been read. */
  class ListingBlobStore extends InMemoryBlobStore {
    during: (() => Promise<void>) | undefined;
    override async list(tenant: string, prefix?: string) {
      const listed = await super.list(tenant, prefix);
      const during = this.during;
      this.during = undefined;
      await during?.();
      return listed;
    }
  }

  /** An upload dataset on the knowledge database, with the API's upload and delete of one file. */
  const uploads = async (extra: Parameters<typeof scenario>[2] = {}) => {
    const blobs = new ListingBlobStore();
    const s = await scenario({ kind: 'upload' }, { uploads: blobs }, extra);
    const prefix = uploadPrefix(s.dataset.id, ORG);
    const record = (name: string) => uploadDocumentId(ORG, `${prefix}${name}`);
    const put = (name: string, text: string) =>
      blobs.put(
        { tenant: ORG, path: `${prefix}${name}` },
        new TextEncoder().encode(text),
        'text/markdown',
      );
    const remove = (name: string) => blobs.delete({ tenant: ORG, path: `${prefix}${name}` });
    /** The API's push run of these files, as an upload or a delete starts it. */
    const pushed = async (...names: string[]) => {
      const now = new Date().toISOString();
      const started = await apiRuns.push({
        id: crypto.randomUUID(),
        dataset: s.dataset.id,
        pipeline: 'docs',
        pipelineVersion: 1,
        backend: 'index-writer',
        startedBy: 'employee:test:kari',
        startedAt: now,
        admittedAt: now,
        records: names.map(record),
      });
      if (!started.ok) throw new Error(started.message);
      return started;
    };
    const pushJob = (run: string, name: string) =>
      job(knowledgePush2Queue.name, {
        run,
        tenant: ORG,
        dataset: s.dataset.id,
        record: record(name),
      });
    /** The worker's push job of one file, then each index job it sent. */
    const pushAndIndex = async (run: string, name: string) => {
      // As pg-boss would once the job is done, which frees its file's key for the next push.
      await platform.pool.query(
        `update pgboss.job set state = 'completed', completed_on = now()
          where name = 'knowledge.push-2' and data ->> 'run' = $1 and data ->> 'record' = $2`,
        [run, record(name)],
      );
      const before = s.sent.length;
      await handler(s.work.platform, knowledgePush2Queue.name)(pushJob(run, name));
      for (const data of s.sent.slice(before))
        await handler(
          s.work.knowledge,
          knowledgeIndexQueue.name,
        )(job(knowledgeIndexQueue.name, data));
      return s.sent.slice(before);
    };
    return { ...s, blobs, put, remove, pushed, pushJob, pushAndIndex, record };
  };

  const filesOf = async (dataset: string, document: string) =>
    (
      await admin.query<{ sha256: string }>(
        `select f.sha256 from src_files f join src_documents d
            on d.dataset = f.dataset and d.id = f.document
          where f.dataset = $1 and f.document = $2 and d.state is distinct from 'deleted'`,
        [dataset, document],
      )
    ).rows.map((r) => r.sha256);

  const pushJobsOf = async (run: string) =>
    (
      await platform.pool.query<{ state: string; singleton_key: string }>(
        `select state, singleton_key from pgboss.job where name = 'knowledge.push-2'
          and data ->> 'run' = $1`,
        [run],
      )
    ).rows;

  it('a file sent again while its push job runs reaches search with the newer file', async () => {
    const s = await uploads();
    await s.put('veileder.md', '# Veileder\n\nFørste utgave.');
    const first = await s.pushed('veileder.md');
    // The first push job is taken: it runs, and reads the file as it is now.
    await platform.pool.query(
      `update pgboss.job set state = 'active', started_on = now()
        where name = 'knowledge.push-2' and data ->> 'run' = $1`,
      [first.value.id],
    );
    await handler(
      s.work.platform,
      knowledgePush2Queue.name,
    )(s.pushJob(first.value.id, 'veileder.md'));

    // Sent again while it runs: a queue that kept one job per file would refuse this one.
    await s.put('veileder.md', '# Veileder\n\nAndre utgave.');
    const second = await s.pushed('veileder.md');
    expect(second.joined).toBeUndefined();
    expect(await pushJobsOf(second.value.id)).toEqual([
      { state: 'created', singleton_key: `${s.dataset.id}#${s.record('veileder.md')}` },
    ]);

    await s.pushAndIndex(second.value.id, 'veileder.md');
    for (const data of s.sent)
      await handler(
        s.work.knowledge,
        knowledgeIndexQueue.name,
      )(job(knowledgeIndexQueue.name, data));
    const texts = (await chunkTexts(s.generation)).join(' ');
    expect(texts).toContain('Andre utgave.');
    expect(texts).not.toContain('Første utgave.');
  }, 60_000);

  it('a file deleted and uploaded again before its push runs stays searchable', async () => {
    const s = await uploads();
    await s.put('veileder.md', '# Veileder\n\nSlik søker du.');
    const first = await s.pushed('veileder.md');
    await s.pushAndIndex(first.value.id, 'veileder.md');
    expect((await docsIn(s.generation)).map((d) => d.title)).toEqual(['veileder']);
    // Its jobs have ended, so the reconciler ends it.
    await runRecords.end(first.value, { status: 'succeeded' }, new Date().toISOString(), {
      expiredError: 'expired',
    });

    await s.remove('veileder.md');
    const deleted = await s.pushed('veileder.md');
    await s.put('veileder.md', '# Veileder\n\nSlik søker du.');
    // Its push is already queued and reads the file when it runs, so this one joins it.
    const again = await s.pushed('veileder.md');
    expect(again).toMatchObject({ joined: deleted.value.id, value: { status: 'succeeded' } });
    expect(await pushJobsOf(again.value.id)).toEqual([]);

    await s.pushAndIndex(deleted.value.id, 'veileder.md');
    expect((await docsIn(s.generation)).map((d) => d.title)).toEqual(['veileder']);
    expect((await chunkTexts(s.generation)).join(' ')).toContain('Slik søker du.');
  }, 60_000);

  it('a push that joins names the run whose job is queued', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nInnhold i a.');
    await s.put('b.md', '# B\n\nInnhold i b.');
    const first = await s.pushed('a.md');
    const second = await s.pushed('b.md');
    const third = await s.pushed('a.md');
    expect(third.joined).toBe(first.value.id);
    expect(second.joined).toBeUndefined();
  }, 60_000);

  it('deleting an uploaded file removes its document at once, without a run', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nInnhold i a.');
    await s.put('b.md', '# B\n\nInnhold i b.');
    const added = await s.pushed('a.md', 'b.md');
    await s.pushAndIndex(added.value.id, 'a.md');
    await s.pushAndIndex(added.value.id, 'b.md');
    expect((await docsIn(s.generation)).map((d) => d.title).sort()).toEqual(['a', 'b']);

    await s.remove('a.md');
    const removed = await s.pushed('a.md');
    await s.pushAndIndex(removed.value.id, 'a.md');
    expect((await docsIn(s.generation)).map((d) => d.title)).toEqual(['b']);
    expect(await reportOf(removed.value.id)).toMatchObject({ deleted: 1 });
  }, 60_000);

  it('a push job keeps no listing pages: only the ingest job hands back (issue 1416)', async () => {
    const listed: { progress: string | undefined }[] = [];
    const s = await uploads({ listed });
    await s.put('a.md', '# A\n\nInnhold i a.');
    const { value } = await s.pushed('a.md');
    await handler(s.work.platform, knowledgePush2Queue.name)(s.pushJob(value.id, 'a.md'));
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((l) => l.progress === undefined)).toBe(true);
  }, 60_000);

  it('a handler run twice leaves the same result (knowledge.push-2)', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nInnhold i a.');
    const { value } = await s.pushed('a.md');
    const push = handler(s.work.platform, knowledgePush2Queue.name);
    await push(s.pushJob(value.id, 'a.md'));
    await push(s.pushJob(value.id, 'a.md'));
    const { rows: queued } = await admin.query(
      `select id from pgboss.job where name = 'knowledge.index' and data ->> 'run' = $1`,
      [value.id],
    );
    expect(queued).toHaveLength(1);
    const index = handler(s.work.knowledge, knowledgeIndexQueue.name);
    const data = s.sent.at(-1) as Record<string, string>;
    await index(job(knowledgeIndexQueue.name, data));
    const once = { docs: await docsIn(s.generation), chunks: await chunkTexts(s.generation) };
    await push(s.pushJob(value.id, 'a.md'));
    await index(job(knowledgeIndexQueue.name, data));
    expect({ docs: await docsIn(s.generation), chunks: await chunkTexts(s.generation) }).toEqual(
      once,
    );
    const v = await versions(s.dataset.id, s.generation);
    expect(v?.data_version).toBe('1');
    expect(v?.last_change).toBe('1');
  }, 60_000);

  it('a full run keeps a file pushed while it listed the folder', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nInnhold i a.');
    const first = await s.pushed('a.md');
    await s.pushAndIndex(first.value.id, 'a.md');
    // The full run has listed only a.md when b.md is uploaded and pushed.
    s.blobs.during = async () => {
      await s.put('b.md', '# B\n\nInnhold i b.');
      const pushed = await s.pushed('b.md');
      await s.pushAndIndex(pushed.value.id, 'b.md');
    };
    await runOnce(s);
    expect((await docsIn(s.generation)).map((d) => d.title).sort()).toEqual(['a', 'b']);
  }, 60_000);

  it('a full run leaves a file pushed again while it ran at its newer version', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nFørste utgave.');
    const first = await s.pushed('a.md');
    await s.pushAndIndex(first.value.id, 'a.md');
    // The full run lists the second version, and the third is pushed before it writes its plan.
    await s.put('a.md', '# A\n\nAndre utgave.');
    s.blobs.during = async () => {
      const third = await s.put('a.md', '# A\n\nTredje utgave.');
      const pushed = await s.pushed('a.md');
      await s.pushAndIndex(pushed.value.id, 'a.md');
      expect(await filesOf(s.dataset.id, s.record('a.md'))).toEqual([third.sha256]);
    };
    await runOnce(s);
    const newest = await s.blobs.head({
      tenant: ORG,
      path: `${uploadPrefix(s.dataset.id, ORG)}a.md`,
    });
    expect(await filesOf(s.dataset.id, s.record('a.md'))).toEqual([newest?.sha256]);
    expect((await chunkTexts(s.generation)).join(' ')).toContain('Tredje utgave.');
  }, 60_000);

  it('a push job delivered again counts its document once', async () => {
    const s = await uploads();
    await s.put('a.md', '# A\n\nInnhold i a.');
    const { value } = await s.pushed('a.md');
    const push = handler(s.work.platform, knowledgePush2Queue.name);
    await push(s.pushJob(value.id, 'a.md'));
    await push({ ...s.pushJob(value.id, 'a.md'), retryCount: 1 });
    expect(await reportOf(value.id)).toMatchObject({ new: 1, unchanged: 0 });
  }, 60_000);

  it('a push into a dataset the catalog has deleted writes nothing', async () => {
    const s = await uploads({ deleted: () => true });
    await s.put('a.md', '# A\n\nInnhold i a.');
    const { value } = await s.pushed('a.md');
    expect(await s.pushAndIndex(value.id, 'a.md')).toEqual([]);
    expect(await docsIn(s.generation)).toEqual([]);
  }, 60_000);
});
