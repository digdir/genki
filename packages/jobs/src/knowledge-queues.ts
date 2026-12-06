import { z } from 'zod';
import {
  defineQueue,
  maximumExpireInSeconds,
  type JobQueue,
  type QueueDefinition,
} from './job-queue.js';

/** Ids only: a run, a record, a generation or a file hash, never a title, path or text (ADR 0041). */
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,127}$/, 'an id');

/** The organisation a job serves, only for filtering dead letters: a handler takes it from its record. */
const tenant = z.string().regex(/^(\d{9}|platform)$/, 'an organisation number or platform');

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'a sha256');

const minute = 60;
const hour = 60 * minute;

const runPayload = z.strictObject({ run: id, tenant });
const pushPayload = z.strictObject({ run: id, tenant, dataset: id, record: id });
const datasetPayload = z.strictObject({ tenant, dataset: id });
/** A deleted dataset, or one generation of it past its retention. */
const dropPayload = z.union([
  z.strictObject({ tenant, dataset: id }),
  z.strictObject({ tenant, dataset: id, generation: id }),
]);
/** The fills a fields-only refresh knows, each by the source whose records it reads (ADR 0042). */
export const fieldFills = [
  'kudos-org-numbers',
  'kudos-links-and-abbreviations',
  'kudos-report-keys',
  'kudos-document-types',
] as const;
/** A dataset whose stored documents get new fields, without re-chunking or embedding. */
const fieldsPayload = z.strictObject({ tenant, dataset: id, fill: z.enum(fieldFills) });
/**
 * A file to convert, the record whose source fetches it, and every other organisation with a record
 * waiting on it, comma-separated and starting with its own, so the job's dead letter is shown to
 * each (ADR 0042, "Jobs"). Job data keeps 128 characters a value, so the list holds 12.
 */
const convertFields = {
  run: id,
  tenant,
  file: sha256,
  dataset: id,
  record: id,
  tenants: z.string().regex(/^(\d{9}|platform)(,(\d{9}|platform))*$/, 'organisation numbers'),
};
/**
 * A text-layer job names no converter, as before issue 477, so a worker of the release before reads
 * it; a Docling job names Docling. A job whose records wait on the file's parts, not its pages, says
 * `parts: true` (issue 635); a job without it is a pages job, as every job was before.
 */
const docling = { converter: z.literal('docling') };
const parts = { parts: z.literal(true) };
/**
 * An HTML file's parts, derived from the page's bytes the index job kept in Blob storage (issue
 * 1306): only ever a parts job.
 */
const html = { converter: z.literal('html') };
const convertPayload = z.union([
  z.strictObject(convertFields),
  z.strictObject({ ...convertFields, ...docling }),
  z.strictObject({ ...convertFields, ...parts }),
  z.strictObject({ ...convertFields, ...docling, ...parts }),
  z.strictObject({ ...convertFields, ...html, ...parts }),
]);
const documentPayload = z.strictObject({ run: id, tenant, generation: id, record: id });
/**
 * A `vacuum` or `index` build that ends an ingestion run names the run, which stays open until the
 * job ends: `index` builds and attaches the run's standalone generation (ADR 0025, ADR 0042).
 */
const buildKind = z.enum(['index', 'catch-up', 'vacuum', 'freeze', 'reindex']);
const buildPayload = z.union([
  z.strictObject({ tenant, generation: id, kind: buildKind }),
  z.strictObject({ tenant, generation: id, kind: z.enum(['vacuum', 'index']), run: id }),
]);
const nightlyPayload = z.strictObject({});
/**
 * A batch of a seed: the native outputs in Blob of one converter, version and settings hash whose
 * file sha256 starts with `prefix`, stored as conversions (ADR 0042, issue 474).
 */
const seedFields = {
  tenant,
  prefix: z.string().regex(/^[0-9a-f]{2}$/, 'two hex characters'),
  converter: id,
  version: id,
  settings: sha256,
};
/** A batch of parts names its derivation (ADR 0055); one without stores pages, as before issue 634. */
const seedPayload = z.union([
  z.strictObject(seedFields),
  z.strictObject({ ...seedFields, derivation: z.literal('docling-parts') }),
]);

/**
 * A batch of a re-derive (issue 1184): the files a dataset's records list whose sha256 starts with
 * `prefix`, each given `docling-parts` 3 from Docling's output in Blob and its fetched PDF.
 */
const rederivePayload = z.strictObject({
  tenant,
  dataset: id,
  prefix: z.string().regex(/^[0-9a-f]{2}$/, 'two hex characters'),
});

/** A seed's target: one converter, version and settings hash, and parts or, when left out, pages. */
export interface SeedTarget {
  converter: string;
  version: string;
  settings: string;
  derivation?: 'docling-parts';
}

const retried = { retryLimit: 2, retryDelaySeconds: 30, retryBackoff: true } as const;

/**
 * Six hours an attempt: a full CELLAR listing of acts, COM and SWD took about 110 minutes on 5
 * December 2026, and some nights CELLAR is slower (issue 1404). The heartbeat still catches a dead worker.
 */
export const knowledgeIngestQueue = defineQueue({
  name: 'knowledge.ingest',
  policy: 'exclusive',
  payload: runPayload,
  expireInSeconds: 6 * hour,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/** Unused since issue 250, which pushes on `knowledge.push-2`; removed in a later release. */
export const knowledgePushQueue = defineQueue({
  name: 'knowledge.push',
  policy: 'exclusive',
  payload: pushPayload,
  expireInSeconds: 15 * minute,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/**
 * One uploaded or deleted document of a push run (issue 250): `stately`, so a file sent again while
 * its job runs waits as one queued job, which reads the file when it runs. A policy cannot change
 * in place, so it is a new queue beside the unused `knowledge.push`.
 */
export const knowledgePush2Queue = defineQueue({
  name: 'knowledge.push-2',
  policy: 'stately',
  payload: pushPayload,
  expireInSeconds: 15 * minute,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

export const knowledgeActivateQueue = defineQueue({
  name: 'knowledge.activate',
  policy: 'singleton',
  payload: datasetPayload,
  expireInSeconds: 15 * minute,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

export const knowledgeDropQueue = defineQueue({
  name: 'knowledge.drop',
  policy: 'singleton',
  payload: dropPayload,
  expireInSeconds: hour,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/** Writes new fields on a dataset's stored documents, sent by an operator through the API. */
export const knowledgeFieldsQueue = defineQueue({
  name: 'knowledge.fields',
  policy: 'singleton',
  payload: fieldsPayload,
  expireInSeconds: hour,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/** The Marker client's own default, `markerTimeoutMs` in packages/ingest/src/converter.ts. */
export const defaultMarkerTimeoutMs = 6 * hour * 1000;

/** Conversions wait up to the Marker client's own timeout, plus an hour, within pg-boss's 24 hours. */
export const conversionExpireInSeconds = (markerTimeoutMs: number) =>
  Math.min(maximumExpireInSeconds, Math.ceil(markerTimeoutMs / 1000) + hour);

export const knowledgeConvertQueue = (markerTimeoutMs: number) =>
  defineQueue({
    name: 'knowledge.convert',
    policy: 'exclusive',
    payload: convertPayload,
    expireInSeconds: conversionExpireInSeconds(markerTimeoutMs),
    heartbeatSeconds: minute,
    ...retried,
    deadLetter: true,
  });

/**
 * A replacement run's first step (ADR 0042, "Conversion"): its dataset's records whose files have
 * only a text-layer conversion wait on Docling, each convert job sent for the night window.
 */
export const knowledgeReplaceQueue = defineQueue({
  name: 'knowledge.replace',
  policy: 'exclusive',
  payload: runPayload,
  expireInSeconds: 2 * hour,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

export const knowledgeIndexQueue = defineQueue({
  name: 'knowledge.index',
  policy: 'exclusive',
  payload: documentPayload,
  expireInSeconds: 30 * minute,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

export const knowledgeFillQueue = defineQueue({
  name: 'knowledge.fill',
  policy: 'exclusive',
  payload: documentPayload,
  expireInSeconds: 30 * minute,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

export const knowledgeBuildQueue = defineQueue({
  name: 'knowledge.build',
  policy: 'singleton',
  payload: buildPayload,
  expireInSeconds: 24 * hour,
  heartbeatSeconds: minute,
  retryLimit: 1,
  deadLetter: false,
});

/**
 * Nightly at the window's start: the freeze check, the check for knowledge data the catalog does
 * not know (issue 250) and the recall check (ADR 0042, "Heavy work").
 */
export const knowledgeCheckQueue = defineQueue({
  name: 'knowledge.check',
  policy: 'singleton',
  payload: nightlyPayload,
  expireInSeconds: 2 * hour,
  heartbeatSeconds: minute,
  // The next night's check is the retry (issue 615).
  retryLimit: 0,
  deadLetter: false,
});

export const knowledgeCleanupQueue = defineQueue({
  name: 'knowledge.cleanup',
  policy: 'singleton',
  payload: nightlyPayload,
  expireInSeconds: 2 * hour,
  heartbeatSeconds: minute,
  retryLimit: 2,
  deadLetter: false,
});

export const knowledgeExportQueue = defineQueue({
  name: 'knowledge.export',
  policy: 'singleton',
  payload: nightlyPayload,
  expireInSeconds: 2 * hour,
  heartbeatSeconds: minute,
  retryLimit: 2,
  deadLetter: false,
});

export const knowledgeSeedQueue = defineQueue({
  name: 'knowledge.seed',
  policy: 'exclusive',
  payload: seedPayload,
  expireInSeconds: hour,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/**
 * Heavy work (ADR 0042): sent for the night window at the lowest priority; a batch that reaches the
 * window's end, or is taken outside it, sends itself again for the next one.
 */
export const knowledgeRederiveQueue = defineQueue({
  name: 'knowledge.rederive',
  policy: 'exclusive',
  payload: rederivePayload,
  expireInSeconds: maximumExpireInSeconds,
  heartbeatSeconds: minute,
  ...retried,
  deadLetter: true,
});

/** Jobs that follow a platform record: on the platform server, sent by the API as genai_runtime. */
export const knowledgePlatformQueues: QueueDefinition[] = [
  knowledgeIngestQueue,
  knowledgePushQueue,
  knowledgePush2Queue,
  knowledgeActivateQueue,
  knowledgeDropQueue,
  knowledgeFieldsQueue,
];

/** Jobs that follow a document record: on the knowledge server, sent and worked by the writer. */
export const knowledgeServerQueues = (markerTimeoutMs: number): QueueDefinition[] => [
  knowledgeConvertQueue(markerTimeoutMs),
  knowledgeReplaceQueue,
  knowledgeIndexQueue,
  knowledgeFillQueue,
  knowledgeBuildQueue,
  knowledgeCheckQueue,
  knowledgeCleanupQueue,
  knowledgeExportQueue,
  knowledgeSeedQueue,
  knowledgeRederiveQueue,
];

/** Heavy queues: sent to start at the window and worked only inside it (ADR 0042, "Jobs"). */
export const heavyQueueNames = ['knowledge.build', 'knowledge.fill'] as const;

/** The queues whose jobs belong to an ingestion run and name it under `run`. */
export const runQueueNames = [
  'knowledge.ingest',
  'knowledge.push',
  'knowledge.push-2',
  'knowledge.convert',
  'knowledge.replace',
  'knowledge.index',
  'knowledge.fill',
  'knowledge.build',
] as const;

/** Each queue's key, given with every send (ADR 0042, "Jobs"). */
export const knowledgeKeys = {
  ingest: (pipeline: { dataset: string; id: string }) => `${pipeline.dataset}#${pipeline.id}`,
  push: (dataset: string, record: string) => `${dataset}#${record}`,
  activate: (dataset: string) => dataset,
  drop: (dataset: string) => dataset,
  fields: (dataset: string) => dataset,
  convert: (file: { sha256: string; converter: string; version: string; settings: string }) =>
    `${file.sha256}:${file.converter}:${file.version}:${file.settings}`,
  index: (generation: string, record: string) => `${generation}#${record}`,
  fill: (generation: string, record: string) => `${generation}#${record}`,
  build: () => 'knowledge-server',
  check: () => 'knowledge-server',
  seed: (batch: SeedTarget & { prefix: string }) =>
    `${batch.converter}:${batch.version}:${batch.settings}:${batch.prefix}${batch.derivation ? `:${batch.derivation}` : ''}`,
  rederive: (batch: { dataset: string; prefix: string }) => `${batch.dataset}:${batch.prefix}`,
} as const;

/** The two-character sha256 prefixes a seed is split by: 256 batches. */
export const seedPrefixes = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/**
 * Uploads before ingestion runs before candidates before replacement runs; pg-boss takes the highest
 * first. Only a replacement run's convert jobs are sent at 0, so the night window moves them alone.
 */
export const convertPriority = { upload: 3, run: 2, candidate: 1, replacement: 0 } as const;

/**
 * Sends a seed's batches, one job per prefix, every prefix unless `prefixes` names some; a batch
 * whose job still waits or runs is not sent again.
 */
export const sendSeed = async (
  queue: Pick<JobQueue, 'send'>,
  target: SeedTarget,
  prefixes: readonly string[] = seedPrefixes,
) => {
  let sent = 0;
  for (const prefix of prefixes) {
    const { derivation, ...rest } = target;
    const batch = { prefix, ...rest, ...(derivation ? { derivation } : {}) };
    if (
      await queue.send(
        knowledgeSeedQueue,
        { tenant: 'platform', ...batch },
        { key: knowledgeKeys.seed(batch) },
      )
    )
      sent += 1;
  }
  return sent;
};

/**
 * Sends a re-derive's batches (issue 1184), one job per prefix, every prefix unless `prefixes` names
 * some, at the lowest priority to start at `startAfter`; a batch whose job still waits or runs is
 * not sent again.
 */
export const sendRederive = async (
  queue: Pick<JobQueue, 'send'>,
  dataset: string,
  startAfter: Date,
  prefixes: readonly string[] = seedPrefixes,
) => {
  let sent = 0;
  for (const prefix of prefixes) {
    const batch = { dataset, prefix };
    if (
      await queue.send(
        knowledgeRederiveQueue,
        { tenant: 'platform', ...batch },
        { key: knowledgeKeys.rederive(batch), startAfter, priority: convertPriority.replacement },
      )
    )
      sent += 1;
  }
  return sent;
};
