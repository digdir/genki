import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  attachRuntimeBlocks,
  type BlockTexts,
  boundPlatformId,
  createRuntime,
  modelDiscoveryFromEnv,
  type DiscoveryListing,
  databaseHosts,
  knowledgeServerEndpoints,
  savedKnowledgeCatalog,
  followChanges,
  exchangeRateGuard,
  isLockdown,
  isTestOnProductionAnsattporten,
  knowledgeRecordsOf,
  latestUsdNok,
  loadCatalog,
  mayUseModels,
  openKnowledgePools,
  ownedByPlatformTenant,
  platformTenantFrom,
  readUsdNok,
  keepRunningOnRejection,
  runtimeBlocksOf,
  saveUsdNok,
  scheduleUsdNok,
  scheduleRegisterSync,
  onKnowledgeServer,
  stateRegisterGuard,
  stortingetCopy,
  stortingetSyncCron,
  TenantSecretVault,
  traceSinkAccess,
  tracesContent,
  tracingEgress,
  withBlockSettings,
  withModelAdmission,
  organisationNameFrom,
} from '@genai/composition';
import { workerToolCallRefusal } from './own-host-refusal.js';
import {
  defaultHeavyThreshold,
  defaultNightWindow,
  InMemoryDefinitionStore,
  platformSettings,
  SettingsRegistry,
  type ServiceDefinition,
} from '@genai/definitions';
import {
  assistantCapabilityPrefix,
  costOf,
  deleteSinkTraces,
  failStoppedRuns,
  InMemoryTriggerRuns,
  monthlyModelQuota,
  monthlyQuotaGate,
  recordTriggerRuns,
  scheduleProviderObjectSweep,
  scheduleRetention,
  triggerId,
  lifecycleBlock,
  triggerPauseKind,
  type TokenPrice,
  type TriggerBinding,
  defaultMarkerTimeoutMs,
  InMemoryJobQueue,
  keptDeleteQueue,
  keptDeleteWork,
  knowledgeIngestQueue,
  schedule,
  workQueues,
  type QueueWork,
  type RunJobs,
} from '@genai/jobs';
import {
  envSecrets,
  hostTargetFrom,
  InMemoryEventLog,
  InMemoryStateStore,
  InMemoryTaskStore,
  type EventLog,
} from '@genai/kernel';
import { workerTraceDeps } from './traces.js';
import {
  copyListing,
  copyOwner,
  doclingConverter,
  fetchKudosFile,
  knowledgeListingOf,
  hostPacer,
  parquetSourcesOf,
  kudosClient,
  kudosDownloads,
  kudosFileDownloader,
  kudosProd,
  type CopyIds,
  doclingParts,
  readDoclingOutput,
} from '@genai/ingest';
import { FileSystemBlobStore } from '@genai/port-blob';
import {
  aiGatewayUsageSource,
  federatedAppTokens,
  gatewayUsageConfigFromEnv,
} from '@genai/providers-ai-gateway';
import { EgressGuard } from '@genai/providers-mcp-client';
import { nativeOutputStoreFromEnv } from '@genai/providers-azure-blob';
import {
  createLocalConverter,
  pdfNeedsPassword,
  pdfTitle,
  pdfPageCount,
  readPdfLayout,
} from '@genai/providers-documents';
import { parquetReader } from '@genai/providers-parquet';
import {
  createTraceExporter,
  langfuseTraceSink,
  observedEventLog,
} from '@genai/providers-langfuse';
import type { DatasetConfig } from '@genai/port-knowledge';
import { openJobQueue, PgBossRunJobs } from '@genai/providers-pgboss';
import {
  addChunkColumns,
  datasetFilesUnder,
  knowledgeConversionsOf,
  knowledgeHeavyWork,
  prepareGeneration,
  privateSpaceWriter,
} from '@genai/providers-pgvector';
import {
  createPostgresStores,
  executionScope,
  ingestSender,
  knowledgeSourceFromEnv,
  LocalKeyWrapper,
  managedIdentityTokenSource,
  platformId,
  PostgresDefinitionStore,
  PostgresDiscoveredModels,
  PostgresJobRunRecords,
  PostgresLeases,
  postgresSourceFromEnv,
  listingPagesKeptMs,
  workerRole,
} from '@genai/providers-postgres';
import { parse as parseYaml } from 'yaml';
import {
  isDevMode,
  knowledgeServerProblems,
  workerBootProblems,
  workerDevModeWarning,
} from './boot-guard.js';
import { followPublished } from './follow.js';
import { afterRegisterSync, onRegisterStale, syncRegisterAtStart } from './state-register-job.js';
import { stortingetJob } from './stortinget-job.js';
import {
  knowledgeRuntimeInput,
  startHealthServer,
  watchKnowledgeBinding,
} from './knowledge-binding.js';
import {
  buildWork,
  cancelHeavyWork,
  checkWork,
  finishRun,
  givingWay,
  heavyRunning,
  heavyWindow,
  type HeavyDeps,
} from './heavy-work.js';
import { dropWork } from './knowledge-drop.js';
import { handingBack, queueOnceOpen } from './ingest-hand-back.js';
import { givingWayWhileStarting } from './starting-give-way.js';
import { listingProgressFor } from './listing-progress.js';
import { knownDatasets } from './knowledge-orphans.js';
import { fieldsWork } from './knowledge-fields.js';
import {
  convertConcurrencyOf,
  indexConcurrencyOf,
  knowledgePoolSizeOf,
  knowledgeWork,
  replacementRuns,
} from './knowledge-handlers.js';
import { catalogLookups } from './catalog-lookups.js';
import { conversionRunJobs, logLostAttempts, openWorkerJobs } from './knowledge-jobs.js';
import { platformWork } from './platform-work.js';
import { keptReadWork, unreadableKeptPage } from './kept-documents.js';
import {
  ingestionDoclingOptions,
  readUpload,
  uploadConvertConcurrencyOf,
  uploadConvertWork,
  uploadDoclingOptions,
} from './upload-convert.js';
import { startQueueStats } from './queue-stats.js';
import { warnInexactListings } from './inexact-listings.js';
import { reconcileKnowledgeRuns } from './reconciler.js';
import { hostProgress, runProgress } from './run-progress.js';
import { scheduleUsagePolls, usagePollWork, type PolledSource } from './usage-poll.js';
import { auditEntry, authoritativeDns, scheduleHostnameDns } from './hostname-dns.js';
import { createWorker, ownTenantOnly, triggerLock } from './worker.js';

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ msg, ...extra }));
keepRunningOnRejection(log);

/** One request a second per site from this worker, every listing and index job alike (issue 1399). */
const hostRequests = hostPacer({
  onWait: (wait) => log('a request waits for its site', { ...wait }),
});

/** One pacing for every KUDOS file download this worker runs; each wait is logged (issue 931). */
const kudosFileDownloads = kudosDownloads({
  onWait: (wait) => log('a KUDOS download waits', { ...wait }),
});

const root = join(import.meta.dirname, '..', '..', '..');
const envFile = join(root, '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const refused = workerBootProblems(process.env);
if (refused.length > 0) {
  log('refusing to start', { problems: refused });
  process.exit(1);
}
if (isDevMode(process.env)) {
  console.warn(`\n*** DEV MODE ***\n${workerDevModeWarning}\n`);
  log('dev mode', { warning: workerDevModeWarning });
}

const servicesDir = process.env.WORKER_SERVICES_DIR ?? join(root, 'packages', 'jobs', 'examples');
const configDir = process.env.CONFIG_DIR ?? join(root, 'apps', 'api', 'config', 'local');
// The API's default, so locally the worker reads the uploads the API wrote.
const blobDir =
  process.env.BLOB_DIR ?? join(process.env.DATA_DIR ?? join(root, 'apps', 'api', '.data'), 'blobs');
const platformTenant = platformTenantFrom(process.env);
const uploadBlobs = new FileSystemBlobStore(blobDir);
// The same reader, scratch directory and ceiling as the API's Parquet runs (ADR 0039).
const parquetAccess = {
  reader: parquetReader(),
  ...(process.env.INGEST_WORKING_DIRECTORY
    ? { workingDirectory: process.env.INGEST_WORKING_DIRECTORY }
    : {}),
  ...(process.env.INGEST_PARQUET_MAX_BYTES
    ? { maxBytes: Number(process.env.INGEST_PARQUET_MAX_BYTES) }
    : {}),
};

const databaseSource = postgresSourceFromEnv(process.env);
const db = databaseSource
  ? await createPostgresStores(databaseSource, LocalKeyWrapper.fromEnv(process.env), {
      onError: (error) => log('postgres connection error', { error: String(error) }),
      role: workerRole,
      ...(process.env.DATABASE_RUNTIME_URL
        ? { runtime: { connectionString: process.env.DATABASE_RUNTIME_URL } }
        : {}),
    })
  : undefined;
log('storage', { kind: db ? 'postgres' : 'memory' });

const knowledgeSource = db ? knowledgeSourceFromEnv(process.env, 'worker') : undefined;
// Read at start, so a bad value stops the worker before it takes a job.
const indexConcurrency = indexConcurrencyOf(process.env);
const convertConcurrency = convertConcurrencyOf(process.env);
const uploadConvertConcurrency = uploadConvertConcurrencyOf(process.env);
// Docling, when DOCLING_URL names a server (ADR 0042, issue 477): convert jobs ask it first, and the
// text layer reads what it refuses. Without it, the text layer converts. A URL without its key
// stops the worker at start (`workerBootProblems`).
const docling = process.env.DOCLING_URL
  ? doclingConverter(
      ingestionDoclingOptions({
        url: process.env.DOCLING_URL,
        key: async () => process.env.DOCLING_API_KEY ?? '',
        log,
        countPages: pdfPageCount,
      }),
    )
  : undefined;
// Files sent with a question get a Docling client of their own for each job (ADR 0077, #1316).
const uploadDocling = process.env.DOCLING_URL
  ? (gaveUp: () => boolean, busy: () => void) =>
      doclingConverter(
        uploadDoclingOptions({
          url: process.env.DOCLING_URL ?? '',
          key: async () => process.env.DOCLING_API_KEY ?? '',
          gaveUp,
          log,
          busy,
          countPages: pdfPageCount,
        }),
      )
  : undefined;
/** A PDF's parts from Docling's output and the PDF's layout: `docling-parts` 3, for its sections. */
const uploadParts = async (output: Uint8Array, bytes: Uint8Array) =>
  doclingParts(readDoclingOutput(output), {
    layout: await readPdfLayout(bytes),
    runningHeaders: true,
  }).units;
log('document converter', {
  converter: docling ? 'docling' : 'text-layer',
  convertConcurrency,
  uploadConvertConcurrency,
});
const knowledgeServer = knowledgeSource
  ? openKnowledgePools({ ...knowledgeSource, max: knowledgePoolSizeOf(indexConcurrency) }, 'worker')
  : undefined;
const knowledgeWriter = knowledgeServer?.pools.writer;
// Set once the runtime exists: filter indexes skipped while unbound are followed when the binding is fixed.
let followKnowledge = () => {};
const knowledgeBinding = watchKnowledgeBinding({
  platformId: () => (db ? platformId(db.pool) : Promise.resolve('')),
  ...(knowledgeWriter ? { boundTo: () => boundPlatformId(knowledgeWriter) } : {}),
  log,
  onBound: () => followKnowledge(),
});
await knowledgeBinding.start();
const health = await startHealthServer({
  port: Number(process.env.WORKER_HEALTH_PORT ?? 8081),
  ready: () => knowledgeBinding.ready(),
});
log('health', { url: health.url, knowledgeServer: Boolean(knowledgeServer) });

const secrets = envSecrets();
const catalogs = {
  models: loadCatalog(configDir, 'models.yaml', 'models'),
  knowledge: loadCatalog(configDir, 'knowledge.yaml', 'datasets'),
  rerank: loadCatalog(configDir, 'rerank.yaml', 'rerankers'),
  embeddings: existsSync(join(configDir, 'embeddings.yaml'))
    ? loadCatalog(configDir, 'embeddings.yaml', 'models')
    : { catalog: { endpoints: {}, models: [] }, skipped: [] },
};
const savedKnowledge = savedKnowledgeCatalog(
  db ? await db.configEntries.latest({ kind: 'knowledge-endpoint' }) : [],
);
const knowledgeRefused = [
  ...knowledgeServerProblems(process.env, catalogs.knowledge.catalog),
  ...knowledgeServerProblems(process.env, savedKnowledge),
];
if (
  !process.env.KNOWLEDGE_DATABASE_URL &&
  !process.env.KNOWLEDGE_PGHOST &&
  knowledgeServerEndpoints(savedKnowledge).length > 0
)
  log('warning', {
    message: `saved knowledge endpoints skipped, no knowledge server is configured: ${knowledgeServerEndpoints(savedKnowledge).join(', ')}`,
  });
if (knowledgeRefused.length > 0) {
  log('refusing to start', { problems: knowledgeRefused });
  process.exit(1);
}
const gatewayUsage = gatewayUsageConfigFromEnv(process.env);
const federatedTokens = federatedAppTokens({
  assertion: managedIdentityTokenSource(process.env.AZURE_CLIENT_ID),
});
if (gatewayUsage.problems.length > 0) {
  log('refusing to start', { problems: gatewayUsage.problems });
  process.exit(1);
}
const egressOptions = { platformHosts: ['localhost', '127.0.0.1', ...databaseHosts(process.env)] };
const polledSources: PolledSource[] =
  gatewayUsage.config && db
    ? [
        {
          source: aiGatewayUsageSource(gatewayUsage.config, {
            secrets: envSecrets(),
            egress: new EgressGuard(egressOptions),
            federatedTokens,
          }),
          since: gatewayUsage.config.since,
        },
      ]
    : [];
if (gatewayUsage.config && !db) log('gateway usage is off: it needs a database');
const work = [
  ...platformWork,
  // PDF, Word and HTML files sent with a question, read next to their upload (ADR 0077).
  uploadConvertWork({
    blobs: new FileSystemBlobStore(blobDir),
    ...(uploadDocling ? { docling: uploadDocling } : {}),
    converter: createLocalConverter({
      onUnreadablePage: (page) => log('a PDF page of an upload could not be read', { ...page }),
    }),
    pdfNeedsPassword,
    concurrency: uploadConvertConcurrency,
    // A conversation file's parts, kept beside it for its section chunks (#1170 Q20).
    parts: uploadParts,
    // Its PDF's own Title, which names it when it is a real one (#1377).
    pdfTitle,
    log,
  }),
  ...(db && polledSources.length > 0
    ? [usagePollWork({ sources: polledSources, store: db.usageBuckets, log })]
    : []),
];
// The queues are worked only once the worker has passed every refusal above.
const jobError = (error: unknown) =>
  log('job queue error', {
    error: error instanceof Error ? error.message : JSON.stringify(error),
  });
// Filled once the runtime and the job queues exist; the knowledge handlers read them when a job runs.
const late: {
  runtime?: Awaited<ReturnType<typeof createRuntime>>;
  jobs?: Awaited<ReturnType<typeof openWorkerJobs>>;
} = {};
// Aborted first when the worker is told to stop: a running ingest job hands itself back (issue 1416).
const shutdown = new AbortController();
const runtimeFor = (what: string) => {
  if (!late.runtime) throw new Error(`the worker is still starting, so it cannot ${what} yet`);
  return late.runtime;
};
const openedJobs = () => {
  if (!late.jobs) throw new Error('the job queues are not open yet');
  return late.jobs;
};
const settings = new SettingsRegistry(platformSettings);
if (db) await settings.attach(db.settings);
const platformSetting = <T>(key: string, fallback: T) =>
  (settings.effective(platformTenant)[key]?.value as T | undefined) ?? fallback;
// Heavy knowledge work waits for the night window (ADR 0042, "Heavy work"); both are read per job.
const heavySettings = {
  window: () => platformSetting('knowledge.nightWindow', defaultNightWindow),
  threshold: () => platformSetting('knowledge.heavyThreshold', defaultHeavyThreshold),
};
const knowledgeVcores = process.env.KNOWLEDGE_VCORES
  ? Number(process.env.KNOWLEDGE_VCORES)
  : undefined;
if (knowledgeServer && knowledgeVcores === undefined)
  log(
    "KNOWLEDGE_VCORES is not set: index builds use PostgreSQL's max_parallel_maintenance_workers",
  );
const openedKnowledge = () => {
  const knowledge = openedJobs().knowledge;
  if (!knowledge) throw new Error('no knowledge server is configured');
  return knowledge;
};
/** The catalog's datasets on the knowledge server, each with its active generation. */
const knowledgeServerDatasets = (): DatasetConfig[] => {
  const runtime = late.runtime;
  if (!runtime) return [];
  return runtime.writers
    .datasetIds((endpoint) => onKnowledgeServer(endpoint))
    .flatMap((id) => {
      try {
        const { dataset } = runtime.writers.open(id, { signal: new AbortController().signal });
        return dataset.generation ? [dataset] : [];
      } catch {
        return [];
      }
    });
};
/** An engine switch's spec, as far as the worker reads it (apps/api/src/engine-switches.ts). */
interface SwitchSpec {
  dataset: string;
  to: string;
  state: string;
  generation: string;
  embedding?: DatasetConfig['embedding'];
  options?: Record<string, unknown>;
  /** A rebuild's chunking, which its runs fill the new generation with (issue 1237). */
  chunking?: unknown;
  /** A copy's naming and named documents, decided at its start (#366). */
  copy?: { ids?: CopyIds; documents?: string[] };
}
const openSwitchStates = ['running', 'failed', 'comparing', 'ready', 'activating'];
// Nothing only for a dataset or switch really gone; a worker still starting throws (issue 583).
const catalog = catalogLookups(() => runtimeFor('read the catalog').writers);
/** The dataset at a switch's endpoint, filling the switch's generation (ADR 0025). */
const switchedDataset = (spec: SwitchSpec, signal: AbortSignal) => catalog.switched(spec, signal);
const switchOfRun = async (run: { dataset: string; engineSwitch?: string }) => {
  if (!db || !run.engineSwitch) return undefined;
  const entry = (
    await db.configEntries.history('engine-switch', executionScope(run.dataset), run.engineSwitch)
  ).at(-1);
  return entry && !entry.deleted ? (entry.spec as SwitchSpec) : undefined;
};
const switchOfGeneration = async (generation: string) => {
  if (!db) return undefined;
  const entry = (await db.configEntries.latest({ kind: 'engine-switch' })).find(
    (e) =>
      !e.deleted &&
      (e.spec as SwitchSpec).generation === generation &&
      openSwitchStates.includes((e.spec as SwitchSpec).state),
  );
  return entry?.spec as SwitchSpec | undefined;
};
const heavyDeps: HeavyDeps | undefined = knowledgeServer?.pools.owner
  ? {
      server: knowledgeHeavyWork(knowledgeServer.pools.owner),
      queue: {
        send: (queue, data, options) => openedKnowledge().send(queue, data, options),
        work: (queue, handler, options) => openedKnowledge().work(queue, handler, options),
        retime: (queues, startAfter, options) =>
          openedKnowledge().retime(queues, startAfter, options),
        schedule: (queue, cron, data, options) =>
          openedKnowledge().schedule(queue, cron, data, options),
      },
      ...heavySettings,
      datasets: knowledgeServerDatasets,
      datasetOfGeneration: async (generation) => {
        const spec = await switchOfGeneration(generation);
        return spec && switchedDataset(spec, AbortSignal.timeout(10_000));
      },
      ...(knowledgeVcores === undefined ? {} : { vcores: knowledgeVcores }),
      log,
      // A closing VACUUM's duration goes in its run's report (#983).
      report: (id, counts, mode) =>
        knowledgeRunRecords?.report(id, counts, mode) ?? Promise.resolve(),
      running: heavyRunning(),
      // Data for a dataset the catalog has never known is reported to operators (issue 250).
      ...(db
        ? {
            orphans: {
              server: knowledgeHeavyWork(knowledgeServer.pools.owner),
              known: () =>
                knownDatasets(
                  db.configEntries,
                  runtimeFor('compare the knowledge server with the catalog')
                    .writers.datasetIds()
                    .map((id) => ({ id })),
                ),
              store: db.knowledgeOrphans,
            },
          }
        : {}),
    }
  : undefined;
// Writers that give way log who holds the generation's lock, once a minute at most (issue 948).
const givingWayLog = heavyDeps ? givingWay(heavyDeps) : undefined;
// Runs of datasets on the knowledge database, as jobs (ADR 0042): text layer only until #141.
const knowledgeRunRecords = db
  ? new PostgresJobRunRecords(
      db.runtimePool,
      ingestSender({
        send: (queue, data, options) => openedJobs().platform.send(queue, data, options),
      }),
      // A run that ends forgets the listing pages it kept (issue 1416).
      { ended: (run) => db.listingPages.endRun(run) },
    )
  : undefined;
const knowledgeProgress = runProgress(log);
/** Each site's requests, waits and refusals, once a minute (issue 1376). */
const hostRequestsProgress = hostProgress(hostRequests, log);
// Converters' native output, in the Blob container CONVERSIONS_BLOB_URL names, or a folder locally (ADR 0042).
const nativeOutputs = knowledgeWriter
  ? (
      await nativeOutputStoreFromEnv(
        process.env,
        process.env.DATA_DIR ?? join(root, 'apps', 'api', '.data'),
      )
    ).store
  : undefined;
const knowledgeHandlers =
  db && knowledgeRunRecords && knowledgeWriter
    ? knowledgeWork({
        indexConcurrency,
        log,
        progress: knowledgeProgress,
        records: knowledgeRecordsOf(knowledgeWriter),
        knowledge: {
          send: (queue, data, options) => openedKnowledge().send(queue, data, options),
          sendAgain: (queue, job, options) => openedKnowledge().sendAgain(queue, job, options),
          serveAlso: (queue, key, tenant, options) =>
            openedKnowledge().serveAlso?.(queue, key, tenant, options) ?? Promise.resolve(),
        },
        // Stored conversions, with Docling when the worker has a server (ADR 0042).
        conversions: knowledgeConversionsOf(knowledgeWriter),
        convertConcurrency,
        ...(docling ? { docling } : {}),
        // Docling's parts get heading levels from the PDF's outline and text sizes (issue 516); read
        // on every worker, since a re-derive job calls no Docling (issue 1184).
        pdfLayout: readPdfLayout,
        // Re-derive batches: a dataset's files, and KUDOS files at the Kudos source's pace (issue 1184).
        rederive: {
          files: (dataset, prefix) => datasetFilesUnder(knowledgeWriter, dataset, prefix),
          fetch: async (file, signal) =>
            (
              await fetchKudosFile(
                file,
                kudosFileDownloader({ downloads: kudosFileDownloads }, {}, signal),
              )
            ).bytes,
        },
        // A PDF page the text layer cannot read is left empty and logged; the rest of the file is kept.
        converter: createLocalConverter({
          onUnreadablePage: (page) => log('a PDF page could not be read', { ...page }),
        }),
        ...(nativeOutputs ? { nativeOutputs } : {}),
        heavy: {
          ...heavySettings,
          ...(givingWayLog ? { givingWay: givingWayLog } : {}),
        },
        runs: knowledgeRunRecords,
        pipeline: async (run) =>
          (
            await db.configEntries.history(
              'ingestion-pipeline',
              executionScope(run.dataset),
              `${run.dataset}#${run.pipeline}`,
            )
          ).find((entry) => entry.version === run.pipelineVersion && !entry.deleted)?.spec,
        latestPipeline: async (run) =>
          (
            await db.configEntries.history(
              'ingestion-pipeline',
              executionScope(run.dataset),
              `${run.dataset}#${run.pipeline}`,
            )
          ).at(-1),
        deletedFromCatalog: async (dataset) =>
          (await db.configEntries.history('dataset', executionScope(dataset), dataset)).at(-1)
            ?.deleted === true,
        dataset: (id, signal) => catalog.dataset(id, signal),
        switchDataset: async (run, signal) => {
          const spec = await switchOfRun(run);
          return spec && spec.dataset === run.dataset ? switchedDataset(spec, signal) : undefined;
        },
        switchChunking: async (run) => {
          const spec = await switchOfRun(run);
          return spec && spec.dataset === run.dataset ? spec.chunking : undefined;
        },
        generationExists: async (generation: string) =>
          Boolean(
            (
              await knowledgeWriter.query(`select 1 from kn_generations where generation = $1`, [
                generation,
              ])
            ).rowCount,
          ),
        ...(knowledgeServer?.pools.owner
          ? {
              prepare: (dataset: DatasetConfig, generation: string) =>
                prepareGeneration(
                  knowledgeServer.pools.owner as Parameters<typeof prepareGeneration>[0],
                  dataset,
                  generation,
                ),
              // Before every parts write: it takes no lock once the columns are there (issue 635).
              chunkColumns: () =>
                addChunkColumns(
                  knowledgeServer.pools.owner as Parameters<typeof addChunkColumns>[0],
                ),
            }
          : {}),
        listingProgress: (run) => listingProgressFor(db.listingPages, run, log),
        listingOf: (spec, scope, signal, converter, listingProgress) =>
          knowledgeListingOf(
            spec,
            {
              ...(listingProgress ? { listingProgress } : {}),
              uploads: uploadBlobs,
              parquet: parquetSourcesOf(parquetAccess, uploadBlobs),
              // A JSONL download has the same scratch directory and byte ceiling as a Parquet one.
              jsonl: {
                ...(parquetAccess.workingDirectory
                  ? { workingDirectory: parquetAccess.workingDirectory }
                  : {}),
                ...(parquetAccess.maxBytes ? { maxBytes: parquetAccess.maxBytes } : {}),
              },
              converter: converter ?? createLocalConverter(),
              kudos: { downloads: kudosFileDownloads },
              // stortinget@1's copy; its sync waits in hostRequests too (issue 1322).
              stortinget: { copy: stortingetCopy(db.stortinget) },
              hosts: hostRequests,
              ...(process.env.INGEST_FOLDER_ROOT
                ? { folderRoot: process.env.INGEST_FOLDER_ROOT }
                : {}),
            },
            scope,
            signal,
          ),
        copyListingOf: async (run, signal) => {
          const spec = await switchOfRun(run);
          if (!spec || spec.dataset !== run.dataset)
            throw new Error(
              `the engine switch ${run.engineSwitch} of dataset ${run.dataset} is gone`,
            );
          const scope = executionScope(run.dataset);
          const tenant = scope === 'platform' ? platformTenant : scope;
          // The catalog still names the engine the dataset is copied from, until the switch publishes.
          const exported = runtimeFor('read the catalog').knowledge.open(
            { kind: 'dataset', id: run.dataset, tenant },
            {
              tenant,
              principal: {
                kind: 'agency-system',
                issuer: 'platform',
                subject: 'engine-switch',
                tenant,
              },
              task: `ingestion:${run.id}`,
              signal,
              meter: async () => undefined,
            },
          ).export;
          const { list, document } = exported ?? {};
          if (!list || !document)
            throw new Error(`the engine of dataset ${run.dataset} cannot hand over its documents`);
          return copyListing({
            source: { list, document },
            ...(spec.copy?.ids ? { ids: spec.copy.ids } : {}),
            ...(spec.copy?.documents ? { documents: spec.copy.documents } : {}),
          });
        },
        embedder: (dataset, ctx, request) => {
          const runtime = runtimeFor('embed');
          const residency = runtime.residencyOf(dataset.id);
          return dataset.embedding
            ? runtime.embedders.open({ kind: 'embedder', id: dataset.embedding.model }, ctx, {
                ...request,
                ...(residency ? { maxResidency: residency } : {}),
              })
            : undefined;
        },
        bound: () => knowledgeBinding.knowledgeBound(),
        admission: {
          records: knowledgeRunRecords,
          platformTenant,
          lockdown: isLockdown(process.env),
          onRefused: (message) => log('knowledge job refused', { message }),
        },
      })
    : undefined;
// A person's kept documents (ADR 0077): read into the private space, and deleted in one order.
const keptChunks =
  knowledgeServer?.pools.writer && knowledgeServer.pools.owner
    ? privateSpaceWriter(knowledgeServer.pools.writer, knowledgeServer.pools.owner)
    : undefined;
const keptReader = createLocalConverter({
  onUnreadablePage: unreadableKeptPage(log),
});
const keptEmbedBatch = 64;
const keptWork =
  db && keptChunks
    ? [
        keptReadWork({
          store: db.keptDocuments,
          blobs: uploadBlobs,
          read: (file, deadline, signal, onOutput) =>
            readUpload(
              {
                blobs: uploadBlobs,
                ...(uploadDocling ? { docling: uploadDocling } : {}),
                converter: keptReader,
                pdfNeedsPassword,
                concurrency: 1,
                log,
              },
              file,
              deadline,
              signal,
              Date.now,
              onOutput,
            ),
          // Cut by section from the same parts, made in memory and kept nowhere (#1309).
          parts: uploadParts,
          // Embedded as the organisation, as knowledge jobs are, through the model gate.
          embed: async (tenant, texts, signal) => {
            const runtime = runtimeFor('embed a kept document');
            const embedding = runtime.defaultEmbedding;
            if (!embedding) return undefined;
            const principal = withModelAdmission({
              kind: 'agency-system',
              issuer: 'platform',
              subject: 'kept-documents',
              tenant,
            });
            const port = runtime.embedders.open(
              { kind: 'embedder', id: embedding.model },
              { tenant, principal, task: `kept:${tenant}`, signal, meter: async () => undefined },
            );
            const vectors: number[][] = [];
            for (let i = 0; i < texts.length; i += keptEmbedBatch)
              vectors.push(...(await port.embed(texts.slice(i, i + keptEmbedBatch))).vectors);
            return { model: embedding.model, vectors };
          },
          chunks: keptChunks,
          log,
        }),
        keptDeleteWork({
          store: db.keptDocuments,
          chunks: keptChunks,
          blobs: uploadBlobs,
          audit: {
            deleted: (entry) =>
              db.adminRecords.appendAudit({
                task: randomUUID(),
                tenant: entry.tenant,
                action: 'platform.kept-document.delete',
                actor: `platform:kept-documents:${entry.by}`,
                at: new Date().toISOString(),
                outcome: 'applied',
                target: `kept-document:${entry.document}`,
                reason: `${entry.scope}, ${entry.mediaType}, ${entry.size} bytes, deleted by ${entry.by}`,
              }),
          },
        }),
      ]
    : [];
// The hand-back sends on the platform queue as soon as it opens, before late.jobs is set (issue 1416).
const platformQueue = queueOnceOpen();
const knowledgeQueue = queueOnceOpen();
// A job that reads the catalog before the runtime is set gives way, using no retry (issue 583).
const startingGivesWay = (queue: typeof platformQueue) => (entry: QueueWork) =>
  givingWayWhileStarting(entry, { starting: () => !late.runtime, queue: queue.queue, log });
const workerJobs = db
  ? await openWorkerJobs({
      platform: { owner: db.pool, worker: db.runtimePool },
      ...(knowledgeServer?.pools.owner && knowledgeServer.pools.writer
        ? {
            knowledge: { owner: knowledgeServer.pools.owner, writer: knowledgeServer.pools.writer },
          }
        : {}),
      markerTimeoutMs: Number(process.env.MARKER_TIMEOUT_MS ?? defaultMarkerTimeoutMs),
      work: [
        ...work,
        ...keptWork,
        // A worker told to stop hands its ingest job back, and one still starting gives way (issue 1416).
        ...(knowledgeHandlers?.platform ?? []).map((entry) =>
          entry.queue.name === knowledgeIngestQueue.name && knowledgeRunRecords
            ? (handingBack(entry as Parameters<typeof handingBack>[0], {
                shutdown: shutdown.signal,
                starting: () => !late.runtime,
                queue: platformQueue.queue,
                records: knowledgeRunRecords,
                handBacks: db.listingPages,
                log,
              }) as QueueWork)
            : startingGivesWay(platformQueue)(entry),
        ),
        ...(knowledgeServer?.pools.owner
          ? [
              // Gives way while starting: an empty list would let it drop an active generation.
              startingGivesWay(platformQueue)(
                dropWork({
                  datasets: knowledgeServerDatasets,
                  server: knowledgeHeavyWork(knowledgeServer.pools.owner),
                  catalog: async (scope, id) =>
                    (await db.configEntries.history('dataset', scope, id)).at(-1),
                  drops: db.datasetDrops,
                  listingPages: db.listingPages,
                  bound: () => knowledgeBinding.knowledgeBound(),
                  log,
                }) as QueueWork,
              ),
            ]
          : []),
        ...(knowledgeWriter
          ? [
              fieldsWork({
                records: knowledgeRecordsOf(knowledgeWriter),
                bound: () => knowledgeBinding.knowledgeBound(),
                log,
              }),
            ]
          : []),
      ],
      ...(knowledgeHandlers
        ? {
            knowledgeWork: [
              ...knowledgeHandlers.knowledge.map(startingGivesWay(knowledgeQueue)),
              ...(heavyDeps ? [checkWork(heavyDeps)] : []),
            ],
          }
        : {}),
      open: openJobQueue,
      runJobs: (pool, queue, queues) => new PgBossRunJobs(pool, queue, queues),
      ...(knowledgeWriter
        ? {
            knowledgeRunJobs: (jobs: RunJobs) =>
              conversionRunJobs(jobs, knowledgeConversionsOf(knowledgeWriter)),
          }
        : {}),
      platformOpened: platformQueue.open,
      knowledgeOpened: knowledgeQueue.open,
      onError: jobError,
      log,
    })
  : undefined;
if (workerJobs) late.jobs = workerJobs;
// knowledge.build and knowledge.fill are worked only inside the night window (ADR 0042, "Jobs").
const heavyFill = knowledgeHandlers?.heavy[0];
const fillWork = heavyFill && startingGivesWay(knowledgeQueue)(heavyFill);
const nightWindow =
  heavyDeps && workerJobs?.knowledge && fillWork
    ? heavyWindow(heavyDeps, { build: buildWork(heavyDeps), fill: fillWork })
    : undefined;
const tickNightWindow = async () => {
  await settings.reload();
  await nightWindow?.tick();
};
if (nightWindow) await tickNightWindow();
const nightWindowTimer = nightWindow
  ? setInterval(
      () =>
        void tickNightWindow().catch((error: unknown) =>
          log('knowledge night window failed', { error: String(error) }),
        ),
      30_000,
    )
  : undefined;
const jobs = workerJobs?.platform ?? new InMemoryJobQueue();
const queueStats = workerJobs
  ? startQueueStats(
      () => [
        { server: 'platform', jobs: workerJobs.platform },
        ...(workerJobs.knowledge ? [{ server: 'knowledge', jobs: workerJobs.knowledge }] : []),
      ],
      log,
    )
  : undefined;
if (!workerJobs) await workQueues(jobs, work);
await scheduleUsagePolls(jobs, polledSources);
log('jobs', {
  kind: db ? 'pg-boss' : 'memory',
  queues: work.length,
  usageSources: polledSources.map((s) => s.source.id),
  knowledgeServer: Boolean(workerJobs?.knowledge),
});
const skipped = Object.values(catalogs).flatMap((c) => c.skipped);
if (skipped.length > 0) log('catalog entries skipped for missing settings', { skipped });

const pricesFile = join(configDir, 'prices.yaml');
const prices = existsSync(pricesFile)
  ? ((parseYaml(readFileSync(pricesFile, 'utf8')) as { models?: Record<string, TokenPrice> })
      .models ?? {})
  : {};

const tasks = db?.tasks ?? new InMemoryTaskStore();
const traces = process.env.TRACES_ENDPOINT
  ? createTraceExporter(
      {
        endpoint: process.env.TRACES_ENDPOINT,
        auth: process.env.LANGFUSE_PUBLIC_KEY
          ? {
              kind: 'langfuse',
              publicKey: process.env.LANGFUSE_PUBLIC_KEY,
              secretKey: 'secret://env/langfuse-secret-key',
            }
          : { kind: 'none' },
        content: tracesContent(process.env),
        ...(process.env.TRACES_ENVIRONMENT ? { environment: process.env.TRACES_ENVIRONMENT } : {}),
      },
      workerTraceDeps({ secrets, tasks: async (id) => (await tasks.get(id))?.task, settings }),
    )
  : undefined;
log('traces', { enabled: Boolean(traces) });

const blockTexts: BlockTexts = {
  disabled: (name) =>
    `Delen «${name}» er slått av for virksomheten. Slå den på igjen under Katalog, eller fjern den fra tjenesten.`,
  toolTimedOut: (seconds) => `Verktøyet svarte ikke innen ${seconds} sekunder.`,
};
const knowledgeDatasets =
  (
    catalogs.knowledge.catalog as {
      datasets?: { id: string; aliases?: string[]; endpoint?: string }[];
    }
  ).datasets ?? [];
const datasetOf = (id: string) =>
  knowledgeDatasets.find((d) => d.id === id || d.aliases?.includes(id));

const lockdown = isLockdown(process.env);
if (lockdown) log('lockdown: the worker runs no triggers and refuses every model call');
if (isTestOnProductionAnsattporten(process.env))
  log('production Ansattporten on test: no triggers until the API has paused the TestID era');

const blob = new FileSystemBlobStore(blobDir);
const vault = new TenantSecretVault(db?.tenantSecrets);
const eventLog = db?.log ?? new InMemoryEventLog();
const monthlyTokens = (tenant: string) => {
  const value = settings.effective(tenant)['usage.monthlyTokens']?.value;
  return typeof value === 'number' && value > 0 ? value : 50_000_000;
};
const usedTokens = async (tenant: string, since: string) =>
  db
    ? db.tasks.tokensUsed({ tenant, since, excludeCapabilityPrefix: assistantCapabilityPrefix })
    : 0;
const runtime = await createRuntime({
  platformTenant,
  ...(db ? { organisationName: organisationNameFrom(db.tenants) } : {}),
  federatedTokens,
  catalogs: {
    models: catalogs.models.catalog,
    knowledge: catalogs.knowledge.catalog,
    rerank: catalogs.rerank.catalog,
    embeddings: catalogs.embeddings.catalog,
  },
  secrets,
  vault,
  settings,
  ...(db
    ? {
        configEntries: db.configEntries,
        datasetDrops: db.datasetDrops,
        stateAccounts: db.stateAccounts,
        stortinget: db.stortinget,
      }
    : {}),
  definitions: (plugins, sharedSkill) =>
    db
      ? new PostgresDefinitionStore(
          db.runtimePool,
          { ...plugins, settings: settings.definitions() },
          undefined,
          sharedSkill,
        )
      : new InMemoryDefinitionStore(
          { ...plugins, settings: settings.definitions() },
          undefined,
          sharedSkill,
        ),
  policy: ownTenantOnly(),
  ...(lockdown ? { admitsModelUse: mayUseModels } : {}),
  modelQuota: monthlyModelQuota({ monthlyTokens, usedTokens }),
  log: eventLog,
  tasks,
  prices,
  ...(db
    ? {
        toolCallRefusal: workerToolCallRefusal({
          clients: db.clients,
          connections: db.connections,
          env: process.env,
        }),
      }
    : {}),
  ...(db
    ? {
        wrapStrategy: (strategy) => withBlockSettings(db.configEntries, strategy, blockTexts),
        decorateAfter: (store) => async (capability, context) => {
          const definition = context.definition as ServiceDefinition | undefined;
          if (definition?.kind !== 'Service') return capability;
          const blocks = await runtimeBlocksOf(definition, {
            flowSteps: async (tenant, flow) =>
              (
                (await store.get('StepFlow', tenant, flow.id, flow.version))?.definition as
                  { spec?: { steps?: unknown[] } } | undefined
              )?.spec?.steps ?? [],
            resolveDataset: (id) => datasetOf(id)?.id ?? id,
            datasetEndpoint: (id) => datasetOf(id)?.endpoint,
            sharedTools: async () => new Map(),
          });
          return attachRuntimeBlocks(capability, definition.metadata.tenant, blocks);
        },
      }
    : {}),
  state: db?.state ?? new InMemoryStateStore(),
  blobStore: blob,
  egress: egressOptions,
  ...(traces ? { observe: (l: EventLog) => observedEventLog(l, traces) } : {}),
  ...(db
    ? {
        ...knowledgeRuntimeInput(knowledgeServer, knowledgeBinding),
        connections: db.connections,
        modelClassifications: db.modelClassifications,
        discoveredModels: new PostgresDiscoveredModels<DiscoveryListing>(db.runtimePool),
      }
    : {}),
  modelDiscovery: modelDiscoveryFromEnv(process.env),
  onWarning: (message) => log('warning', { message }),
  logger: log,
  logFailureMessages: process.env.LOG_FAILURE_MESSAGES === 'true',
});
followKnowledge = runtime.followKnowledge;
late.runtime = runtime;

if (!db) {
  const promptsDir = join(servicesDir, 'prompts');
  const prompts = existsSync(promptsDir)
    ? Object.fromEntries(
        readdirSync(promptsDir).map((f) => [
          `prompts/${f}`,
          readFileSync(join(promptsDir, f), 'utf8'),
        ]),
      )
    : {};
  for (const file of readdirSync(servicesDir).filter((f) => f.endsWith('.yaml'))) {
    const text = readFileSync(join(servicesDir, file), 'utf8');
    const used = Object.fromEntries(
      Object.entries(prompts).filter(([path]) => text.includes(path)),
    );
    const result = await runtime.store.publish(
      ownedByPlatformTenant(parseYaml(text) as { metadata?: { tenant?: unknown } }, platformTenant),
      'worker:seed',
      'local configuration',
      used,
    );
    log(result.ok ? 'service published' : 'service refused', {
      file,
      ...(result.ok ? {} : { errors: result.errors }),
    });
  }
}

const loadToolConnections = async () => {
  const tenants = new Set([
    platformTenant,
    ...(await runtime.store.capabilities()).map((c) => c.service.tenant),
  ]);
  for (const tenant of tenants) {
    await runtime.mcp.load(tenant);
    await runtime.refreshTools(tenant);
  }
};
await loadToolConnections().catch((error: unknown) =>
  log('tool connections not loaded at boot', { error: String(error) }),
);

const triggerRuns = db?.triggerRuns ?? new InMemoryTriggerRuns();
const recordRun = recordTriggerRuns(triggerRuns, {
  onError: (error) => log('trigger run not recorded', { error: String(error) }),
});
const paused = async (binding: TriggerBinding) => {
  const id = triggerId(binding.service, binding.trigger);
  const latest = (await db?.configEntries.history(triggerPauseKind, binding.tenant, id))?.at(-1);
  return Boolean(latest && !latest.deleted);
};

const pricedModels = runtime.prices as Record<string, TokenPrice | undefined>;

const leases = db ? new PostgresLeases(db.pool) : undefined;
const lease = leases?.lease('genai-worker-triggers');
const reportError = (error: unknown) => log('worker sync failed', { error: String(error) });
const worker = createWorker({
  runtime,
  onRun: (run) => {
    log('trigger ran', {
      service: run.binding.service,
      outcome: run.outcome,
      task: run.task,
      ...(run.usage ? { usage: run.usage } : {}),
      ...(run.costMicroNok === undefined ? {} : { costMicroNok: run.costMicroNok }),
    });
    recordRun(run);
  },
  paused,
  blocked: async (binding) =>
    db ? lifecycleBlock((k, s, i) => db.configEntries.history(k, s, i), binding) : undefined,
  admit: monthlyQuotaGate({ monthlyTokens, usedTokens }),
  meter: (task) =>
    costOf(
      eventLog.read(task, 0, () => false),
      pricedModels,
    ),
  ...(lease ? { active: () => lease.tryAcquire() } : {}),
  locked: triggerLock(process.env, platformTenant, db?.configEntries),
});
log('worker started', {
  version: process.env.APP_VERSION ?? 'dev',
  blobDir,
  knowledgeIndexConcurrency: indexConcurrency,
  ...(knowledgeServer ? { knowledgePoolSize: knowledgePoolSizeOf(indexConcurrency) } : {}),
  ...(await worker.sync()),
});
const following = followPublished({
  sync: async () => {
    const synced = await worker.sync();
    log('triggers synced', synced);
    return synced;
  },
  ...(lease ? { leadership: lease } : {}),
  onError: reportError,
});
const stopFollowingChanges = db
  ? followChanges(db.changes, {
      settings,
      contentReasons: { reload: async () => undefined },
      catalog: {
        refresh: async () => {
          await runtime.catalog.refresh();
          await following.run();
        },
      },
      descriptors: runtime.descriptors,
      definitions: { sync: following.run },
      models: runtime.modelDiscovery,
      toolConnections: { reload: loadToolConnections },
    })
  : undefined;

const retentionLease = leases?.lease('genai-worker-retention');
const sinkAccess = db
  ? traceSinkAccess({
      configEntries: db.configEntries,
      secrets: vault.resolver(secrets),
      egress: tracingEgress(
        {
          platformHosts: ['localhost', '127.0.0.1', ...databaseHosts(process.env)],
        },
        isDevMode(process.env),
      ),
    })
  : async () => undefined;
const retention = db
  ? scheduleRetention({
      store: db.retention,
      settings,
      capabilities: () => runtime.store.capabilities(),
      threads: db.threadRetention,
      outsideRun: db.outsideRunRetention,
      documents: blob,
      tenants: async () => (await db.tenants.list()).map((t) => t.orgNumber),
      deliveries: db.traceDeliveries,
      ...(keptChunks
        ? {
            kept: {
              store: db.keptDocuments,
              blobs: uploadBlobs,
              sendDelete: (job) => openedJobs().platform.send(keptDeleteQueue, job),
            },
          }
        : {}),
      ...(retentionLease ? { active: () => retentionLease.tryAcquire() } : {}),
      onRun: (run) => {
        log('retention purged', {
          payloads: run.payloads,
          envelopes: run.envelopes,
          conversations: run.conversations,
          documents: run.documents,
          outsideRunDays: run.outsideRunDays,
          keptExpired: run.keptExpired,
          keptResent: run.keptResent,
          groups: run.groups.length,
          traceDeletes: run.traceDeletes,
        });
      },
      // After every purge, also one that failed, for up to three hours a night.
      afterPurge: () =>
        Promise.all([
          // A run's kept listing pages are gone two days on at the latest (issue 1416).
          db.listingPages
            .sweep(new Date(Date.now() - listingPagesKeptMs))
            .then((deleted) => log('listing pages swept', { deleted }))
            .catch((error: unknown) => log('listing page sweep failed', { error: String(error) })),
          deleteSinkTraces({
            deliveries: db.traceDeliveries,
            sinkFor: async (tenant, sink) => {
              const access = await sinkAccess(tenant, sink);
              return access && langfuseTraceSink(access);
            },
            budgetMs: 3 * 60 * 60_000,
          })
            .then((deleted) => {
              log('trace sink deletes', { deleted: deleted.deleted, failed: deleted.failed });
              if (deleted.failing.length > 0)
                log('trace sink deletes keep failing', {
                  failing: deleted.failing.map((d) => ({
                    tenant: d.tenant,
                    sink: d.sink,
                    trace: d.trace,
                    attempts: d.attempts,
                    error: d.lastError,
                  })),
                });
            })
            .catch((error: unknown) => log('trace sink deletes failed', { error: String(error) })),
        ]).then(() => undefined),
      onError: (error) => log('retention purge failed', { error: String(error) }),
    })
  : undefined;
log('retention', { scheduled: retention?.next()?.toISOString() ?? null });

// Norges Bank's USD/NOK rate, read once a day through the egress guard, shows a judge's reported cost in kroner.
const rateLease = leases?.lease('genai-worker-exchange-rate');
const rateGuard = exchangeRateGuard();
const exchangeRate = db
  ? scheduleUsdNok({
      configEntries: db.configEntries,
      guard: rateGuard,
      ...(rateLease ? { active: () => rateLease.tryAcquire() } : {}),
      onRead: (rate) => log('usd/nok rate', { ...rate }),
      onError: (error) => log('usd/nok rate failed', { error: String(error) }),
    })
  : undefined;
if (db)
  void latestUsdNok(db.configEntries)
    .then(async (known) => {
      // One replica reads it, as the daily job does.
      if (known || (rateLease && !(await rateLease.tryAcquire()))) return;
      const rate = await readUsdNok(rateGuard);
      await saveUsdNok(db.configEntries, rate, new Date());
      log('usd/nok rate', { ...rate });
    })
    .catch((error: unknown) => log('usd/nok rate failed', { error: String(error) }));

// The state's organisation (ADR 0058): Enhetsregisteret nightly, on one replica under a lease.
const stateLease = leases?.lease('genai-worker-state-register');
const stateJob = db
  ? {
      configEntries: db.configEntries,
      stateAccounts: db.stateAccounts,
      guard: stateRegisterGuard(),
      kudos: kudosClient({ profile: kudosProd }),
      log,
    }
  : undefined;
const stateRegister = stateJob
  ? scheduleRegisterSync({
      configEntries: stateJob.configEntries,
      guard: stateJob.guard,
      ...(stateLease ? { active: () => stateLease.tryAcquire() } : {}),
      afterSync: afterRegisterSync(stateJob),
      onStale: onRegisterStale(log),
      onError: (error) => log('state register sync failed', { error: String(error) }),
    })
  : undefined;
if (stateJob)
  void syncRegisterAtStart({
    ...stateJob,
    // During a deploy the replica being replaced holds the lease for a few minutes.
    ...(stateLease
      ? {
          lease: stateLease,
          leaseRetry: {
            times: 12,
            wait: () => new Promise<void>((done) => setTimeout(done, 5 * 60_000).unref()),
          },
        }
      : {}),
  }).catch((error: unknown) => log('state register sync failed', { error: String(error) }));

// Stortinget's cases and written questions (ADR 0082): data.stortinget.no nightly, on one replica.
const stortingetLease = leases?.lease('genai-worker-stortinget');
const stortinget = db
  ? stortingetJob({
      configEntries: db.configEntries,
      store: db.stortinget,
      guard: stateRegisterGuard(),
      // The stortinget source's calls wait here too, so both keep under Stortinget's limit.
      pacer: hostRequests,
      log,
      ...(stortingetLease ? { lease: stortingetLease } : {}),
    })
  : undefined;
const stortingetNightly = stortinget
  ? schedule(
      stortingetSyncCron,
      async () => {
        if (stortingetLease && !(await stortingetLease.tryAcquire())) return;
        await stortinget.nightly();
      },
      {
        timeZone: 'Europe/Oslo',
        onError: (error) => log('stortinget sync failed', { error: String(error) }),
      },
    )
  : undefined;
if (stortinget)
  void stortinget
    .atStart(stortingetLease, {
      times: 12,
      wait: () => new Promise<void>((done) => setTimeout(done, 5 * 60_000).unref()),
    })
    .catch((error: unknown) => log('stortinget sync failed', { error: String(error) }));

const sweepLease = leases?.lease('genai-worker-provider-objects');
const providerObjectSweep = db
  ? scheduleProviderObjectSweep({
      store: db.providerObjects,
      remove: (record) => runtime.models.removeProviderObject(record),
      report: (record, reason) =>
        db.adminRecords.appendAudit({
          task: record.run,
          tenant: record.tenant,
          action: 'platform.provider-object.incident',
          actor: 'platform',
          at: new Date().toISOString(),
          outcome: 'rejected',
          target: `${record.connection}/${record.objectId}`,
          reason: `${record.descriptor} left ${record.objectId} at ${record.connection} and it could not be deleted: ${reason}`,
        }),
      ...(sweepLease ? { active: () => sweepLease.tryAcquire() } : {}),
      onRun: (run) => log('provider objects swept', { ...run }),
      onError: (error) => log('provider object sweep failed', { error: String(error) }),
    })
  : undefined;

const hostnameDnsLease = leases?.lease('genai-worker-hostname-dns');
const hostnameDns = db
  ? scheduleHostnameDns({
      claims: db.hostnameClaims,
      dns: authoritativeDns(),
      target: hostTargetFrom(process.env),
      audit: (entry) => db.adminRecords.appendAudit(auditEntry(entry, new Date())),
      log,
      ...(hostnameDnsLease ? { active: () => hostnameDnsLease.tryAcquire() } : {}),
    })
  : undefined;

const stoppedRunsLease = leases?.lease('genai-worker-stopped-runs');
const stoppedRunTasks = db?.tasks.withLease({ instance: `sweep:${randomUUID()}` });
const failStopped = async () => {
  if (!db || !stoppedRunTasks || !(await stoppedRunsLease?.tryAcquire())) return;
  const failed = await failStoppedRuns({ tasks: stoppedRunTasks, events: db.log });
  if (failed.length > 0) log('runs failed after their server stopped', { tasks: failed });
};
const stoppedRunSweep = db
  ? setInterval(
      () =>
        void failStopped().catch((error: unknown) =>
          log('stopped run sweep failed', { error: String(error) }),
        ),
      60_000,
    )
  : undefined;

// Ends runs whose jobs have ended, starts queued runs and applies send-backs (ADR 0042, "Jobs").
const knowledgeRunsLease = leases?.lease('genai-worker-knowledge-runs');
const sendReplacement =
  docling && knowledgeWriter && knowledgeRunRecords
    ? replacementRuns({
        conversions: knowledgeConversionsOf(knowledgeWriter),
        runs: knowledgeRunRecords,
        knowledge: { send: (queue, data, options) => openedKnowledge().send(queue, data, options) },
        lockdown,
      })
    : undefined;
let reconciling = false;
const reconcileKnowledge = async () => {
  // A pass may wait minutes for a VACUUM's lock; the next tick does not start a second one.
  if (reconciling) return;
  if (!knowledgeRunRecords || !workerJobs || !(await knowledgeRunsLease?.tryAcquire())) return;
  reconciling = true;
  try {
    await reconcilePass(knowledgeRunRecords, workerJobs);
  } finally {
    reconciling = false;
  }
};
const reconcilePass = async (
  records: NonNullable<typeof knowledgeRunRecords>,
  opened: NonNullable<typeof workerJobs>,
) => {
  const pass = await reconcileKnowledgeRuns({
    records,
    servers: opened.runJobs,
    lockdown,
    ...(heavyDeps
      ? { finishing: finishRun(heavyDeps, (id, counts, mode) => records.report(id, counts, mode)) }
      : {}),
    failureBudget: async (run) => {
      const spec = (
        await db?.configEntries.history(
          'ingestion-pipeline',
          executionScope(run.dataset),
          `${run.dataset}#${run.pipeline}`,
        )
      )?.find((entry) => entry.version === run.pipelineVersion)?.spec as
        { maxDocumentFailures?: number } | undefined;
      // A copy has no pipeline: it stops after 1 % of Kudos's documents have failed.
      if (run.pipeline === copyOwner) return 100;
      return spec?.maxDocumentFailures ?? 10;
    },
  });
  // A run that ended with text-layer files sends its replacement run, once Docling runs (issue 477).
  if (sendReplacement)
    for (const ended of pass.ended)
      try {
        const replacement = await sendReplacement(ended);
        if (replacement)
          log('knowledge replacement run', { run: replacement.id, sender: ended.id });
      } catch (error) {
        log('a replacement run could not be sent', {
          sender: ended.id,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
  // Three inexact listings in a row delete nothing a source dropped: say so (issue 1656).
  await warnInexactListings({ records, log }, pass.ended).catch((error: unknown) =>
    log('the inexact listing check failed', {
      error: error instanceof Error ? error.name : typeof error,
    }),
  );
  if (pass.sentBack + pass.ended.length + pass.started.length + pass.dropped > 0)
    log('knowledge runs reconciled', {
      sentBack: pass.sentBack,
      ended: pass.ended.map((run) => run.id),
      started: pass.started.map((run) => run.id),
      dropped: pass.dropped,
    });
};
const knowledgeReconciler = knowledgeRunRecords
  ? setInterval(
      () =>
        void reconcileKnowledge().catch((error: unknown) =>
          log('knowledge reconciler failed', { error: String(error) }),
        ),
      60_000,
    )
  : undefined;

// Its own timer: a reconciler pass can wait minutes, and a retry starts after 30 s (issue 535).
const lostAttempts = workerJobs
  ? setInterval(
      () =>
        void (async () => {
          if (await knowledgeRunsLease?.tryAcquire())
            await logLostAttempts(workerJobs.runJobs, log);
        })().catch((error: unknown) =>
          log('the lost attempts could not be read', {
            error: error instanceof Error ? error.name : typeof error,
          }),
        ),
      20_000,
    )
  : undefined;

const stop = () => {
  shutdown.abort();
  queueStats?.stop();
  knowledgeProgress.stop();
  hostRequestsProgress.stop();
  retention?.stop();
  exchangeRate?.stop();
  stateRegister?.stop();
  stortingetNightly?.stop();
  providerObjectSweep?.stop();
  hostnameDns?.stop();
  if (stoppedRunSweep) clearInterval(stoppedRunSweep);
  if (knowledgeReconciler) clearInterval(knowledgeReconciler);
  if (lostAttempts) clearInterval(lostAttempts);
  if (nightWindowTimer) clearInterval(nightWindowTimer);
  stopFollowingChanges?.();
  following.stop();
  worker.stop();
  void (async () => {
    // First, so no VACUUM goes on in the database without a worker, holding its lock (issue 948).
    if (heavyDeps) await cancelHeavyWork(heavyDeps);
    await jobs.stop();
    await nightWindow?.stop();
    await workerJobs?.knowledge?.stop();
    knowledgeBinding.stop();
    await health.close();
    await knowledgeServer?.close();
    await db?.close();
    await lease?.release();
    await retentionLease?.release();
    await sweepLease?.release();
    await hostnameDnsLease?.release();
    await knowledgeRunsLease?.release();
    await db?.runtimePool.end();
    await db?.pool.end();
  })().finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
