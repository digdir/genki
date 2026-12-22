import { randomUUID } from 'node:crypto';
import { SettingError } from '@genai/composition';
import type { Principal } from '@genai/contracts';
import {
  chunkingOf,
  ConversionRefused,
  DoclingFailed,
  DocxRefused,
  NotDocx,
  copyOwner,
  doclingIdentity,
  doclingKey,
  failedStep,
  FileUnreachable,
  hostBlockedOf,
  htmlParts,
  isPartsStrategy,
  indexRecord,
  ingestListing,
  markStep,
  pushRecord,
  removeOwned,
  doclingParts,
  filePartsOf,
  htmlPartsMaxBytes,
  partsFormatOf,
  PartsRefused,
  NotDoclingDocument,
  pipelineSpec,
  readDoclingOutput,
  ResponseTooLarge,
  storedConverter,
  textLayer,
  textLayerParts,
  type DocumentConverter,
  throttledEmbedder,
  EmbeddingPauses,
  type ChangeBrake,
  type ChunkDocumentConfig,
  type CopyListing,
  type DocumentFile,
  type DocumentRecords,
  type HtmlPages,
  type KnowledgeListingScope,
  type Listing,
  type ListingProgress,
  type PdfLayout,
  type PipelineSpec,
  type RecordTransaction,
  deepestCause,
} from '@genai/ingest';
import {
  convertPriority,
  defaultMarkerTimeoutMs,
  heavyWorkStart,
  inNightWindow,
  knowledgeConvertQueue,
  knowledgeFillQueue,
  knowledgeIndexQueue,
  knowledgeIngestQueue,
  knowledgeKeys,
  knowledgePush2Queue,
  knowledgeReplaceQueue,
  nextNightWindowStart,
  type JobQueue,
  type QueueDefinition,
  type QueueWork,
} from '@genai/jobs';
import {
  acceptedConverters,
  acceptedPartsConverters,
  acceptedPartsConvertersBeforeDocx,
  conversionKey,
  doclingPagesDerivation,
  doclingPartsDerivation,
  doclingPartsHeadersDerivation,
  doclingPartsLevelledDerivation,
  docxConverter,
  docxPartsDerivation,
  htmlConverter,
  htmlPartsDerivation,
  markdownPartsDerivation,
  isPartsKey,
  GenerationBusy,
  textLayerDerivation,
  textLayerPartsDerivation,
  type ConversionTarget,
  type ConversionUnit,
  type Derivation,
  type ConversionWaiter,
  type ConverterKey,
  type IndexRecord,
  type StoredConversions,
} from '@genai/port-knowledge';
import type { EmbeddingOpenOptions, EmbeddingPort } from '@genai/port-embedding';
import type { RunProgress } from './run-progress.js';
import { rederiveWork, type RederiveDeps } from './conversion-rederive.js';
import { seedWork } from './conversion-seed.js';
import { nativeOutputEntry, type NativeOutputStore } from '@genai/port-blob';
import type { PortContext } from '@genai/kernel';
import type { DatasetConfig } from '@genai/port-knowledge';
import {
  executionScope,
  type IngestionExecution,
  type QueuedRunRules,
} from '@genai/providers-postgres';
import {
  admissionRefusal,
  admittedConversion,
  admittedWork,
  causeCodes,
  KnowledgeJobFailed,
  queuedRunRules,
  type AdmissionDeps,
  type KnowledgeJob,
} from './knowledge-jobs.js';

export interface KnowledgeHandlerDeps {
  /** The document records on the knowledge server, as the writer role. */
  records: DocumentRecords;
  /** The worker's log: an embedder that gives up is logged as `model call failed`. */
  log?: (msg: string, fields: Record<string, unknown>) => void;
  /** The knowledge server's queue, where index and convert jobs commit with their records. */
  knowledge: Pick<JobQueue, 'send' | 'sendAgain' | 'serveAlso'>;
  /**
   * Stored conversions (ADR 0042): with them, the ingest job sends a convert job for each file a
   * converter reads that has none, index jobs read stored pages, and convert jobs store them.
   * Without them, index jobs convert as they load.
   */
  conversions?: StoredConversions;
  /** The converter convert jobs run without Docling, and after Docling refuses a file: the text layer. */
  converter?: DocumentConverter;
  /**
   * Docling, when `DOCLING_URL` names a server (issue 477): every convert job asks it first, and a
   * file it refuses, a file that is not a PDF among them, goes to the text layer in the same job.
   */
  docling?: DocumentConverter;
  /**
   * Reads a PDF's outline and text sizes, so a convert job that has a PDF's bytes stores Docling's
   * parts as `docling-parts` 3, with heading levels (issue 516) and without running headers (issue
   * 635), and version 2 beside it for one release. Without it, or when it fails, the parts are version 1.
   * A re-derive job reads it too, on a worker without Docling (issue 1184).
   */
  pdfLayout?: (bytes: Uint8Array) => Promise<PdfLayout>;
  /**
   * A dataset's files under a sha256 prefix, and a KUDOS file's verified bytes: with them, with
   * `pdfLayout` and Docling's output in Blob, the worker works re-derive batches (issue 1184).
   */
  rederive?: Pick<RederiveDeps, 'files' | 'fetch'>;
  /**
   * The Blob container for converters' native output (#473), keyed by file sha256; the text layer
   * has none, so nothing is written there until Docling.
   */
  nativeOutputs?: {
    put(
      key: ConverterKey & { sha256: string },
      output: Uint8Array,
      pages: number,
    ): Promise<{ path: string }>;
  } & Partial<Pick<NativeOutputStore, 'files' | 'read'>>;
  /** The most bytes an HTML file's parts are derived from (issue 1306); `htmlPartsMaxBytes` when left out. */
  htmlPartsMaxBytes?: number;
  /** How many convert jobs this worker works at once; 2 when left out. */
  convertConcurrency?: number;
  /** `knowledge.heavyThreshold` and `knowledge.nightWindow`, read again for every job. */
  heavy: {
    threshold(): number;
    window(): string;
    now?: () => Date;
    /** Logs who holds a generation's lock when a writer gives way to it (issue 948). */
    givingWay?: (generation: string) => Promise<void>;
  };
  /** The run's counts on the platform server. */
  runs: {
    /** Sets a run's listing counts and words, or adds numbers to them; only 'set' takes a word. */
    report(id: string, counts: Record<string, number | string>, mode: 'set' | 'add'): Promise<void>;
    /** Stops a run at its change brake, to wait for approval, and releases its pipeline. */
    brake(
      run: IngestionExecution,
      counts: Record<string, number>,
      at: string,
      rules: QueuedRunRules,
    ): Promise<boolean>;
    /** The pipeline's last ended runs, newest first, push runs left out. */
    ended(run: { dataset: string; pipeline: string }, limit: number): Promise<IngestionExecution[]>;
  };
  /** The pipeline's spec at the version the run was started with. */
  pipeline(run: IngestionExecution): Promise<unknown>;
  /** The last saved version of the run's pipeline: a removal deletes only while it is deleted. */
  latestPipeline(
    run: IngestionExecution,
  ): Promise<{ version: number; deleted: boolean } | undefined>;
  /** The dataset as the catalog names it now, with its active generation. */
  dataset(id: string, signal: AbortSignal): DatasetConfig | undefined;
  /**
   * The dataset at its engine switch's endpoint, for a run the switch started: its options and
   * embedding come from the switch, since the catalog still names the previous engine (ADR 0025).
   */
  switchDataset?(run: IngestionExecution, signal: AbortSignal): Promise<DatasetConfig | undefined>;
  /** The chunking of a rebuild the run's engine switch makes; none otherwise (issue 1237). */
  switchChunking?(run: IngestionExecution): Promise<unknown>;
  /** Makes a generation that does not exist yet, standalone, as the knowledge server's owner. */
  prepare?(dataset: DatasetConfig, generation: string): Promise<void>;
  /** Whether the generation exists, read as the writer, so only a missing one needs the owner. */
  generationExists?(generation: string): Promise<boolean>;
  /**
   * Adds the columns a chunk made from parts fills to `kn_chunks` and to tables not yet attached, as
   * the knowledge server's owner, before every parts write: false when it could not get its lock in
   * time (issue 635). Only a parts index job waits for
   * it; chunks from pages never name those columns. Without it, the columns are taken as there.
   */
  chunkColumns?(): Promise<boolean>;
  /** A run's listing, with index jobs' converter and the ingest job's kept pages (issue 1416). */
  listingOf(
    spec: PipelineSpec,
    scope: KnowledgeListingScope,
    signal: AbortSignal,
    converter?: DocumentConverter,
    progress?: ListingProgress,
  ): Promise<Listing>;
  /** The pages a run's listing keeps on the platform server; none when left out. */
  listingProgress?(run: IngestionExecution): ListingProgress;
  embedder(
    dataset: DatasetConfig,
    ctx: PortContext,
    request?: EmbeddingOpenOptions,
  ): EmbeddingPort | undefined;
  /**
   * The listing of an engine switch's copy run (#366): the dataset as its current engine holds it,
   * named as the switch decided at its start.
   */
  copyListingOf?(run: IngestionExecution, signal: AbortSignal): Promise<CopyListing>;
  /** Throws while the knowledge server is bound to another platform server (ADR 0042). */
  bound?: () => void;
  /** Whether the dataset's latest catalog version is a deletion: a push then writes nothing. */
  deletedFromCatalog?(dataset: string): Promise<boolean>;
  admission: AdmissionDeps;
  /** How many index and fill jobs this worker works at once; 1 when left out. */
  indexConcurrency?: number;
  /** The once-a-minute `knowledge run progress` line of each run this worker writes. */
  progress?: RunProgress;
}

const tenantOf = (run: IngestionExecution, platformTenant: string) => {
  const scope = executionScope(run.dataset);
  return scope === 'platform' ? platformTenant : scope;
};

/** Whom a run's listing lists for; folder documents are named by the dataset's own scope. */
const listingScope = (run: IngestionExecution, platformTenant: string): KnowledgeListingScope => ({
  tenant: tenantOf(run, platformTenant),
  dataset: run.dataset,
  owner: executionScope(run.dataset),
});

/** A run's report keys for documents its index jobs are done with, as its switch counts them. */
const indexedKeys = ['stored', 'skipped', 'failedDocuments', 'checked', 'removed'] as const;

/** What a copy records as its chunking: the chunks are its engine's, cut by no setting here. */
const copiedChunking = { copied: true };

/**
 * A run's listing and the chunking its generation keeps for it: a copy run's from its engine switch
 * (#366), any other run's from its pipeline at the version it was started with.
 */
const listingFor = async (
  deps: KnowledgeHandlerDeps,
  run: IngestionExecution,
  signal: AbortSignal,
  converterFor?: (
    chunking: ChunkDocumentConfig,
  ) => Promise<DocumentConverter | undefined> | DocumentConverter | undefined,
  progress?: ListingProgress,
) => {
  if (run.pipeline === copyOwner) {
    if (!run.engineSwitch || !deps.copyListingOf)
      throw new Error(`run ${run.id} copies, but names no engine switch`);
    return { listing: await deps.copyListingOf(run, signal), chunking: copiedChunking };
  }
  const spec = await specOf(deps, run);
  const chunking = chunkingOf(spec.chunking);
  const converter = await converterFor?.(chunking);
  return {
    listing: await (progress
      ? deps.listingOf(
          spec,
          listingScope(run, deps.admission.platformTenant),
          signal,
          converter,
          progress,
        )
      : deps.listingOf(
          spec,
          listingScope(run, deps.admission.platformTenant),
          signal,
          ...(converter ? [converter] : []),
        )),
    chunking,
  };
};

const readsParts = (chunking: ChunkDocumentConfig | typeof copiedChunking) =>
  'strategy' in chunking && isPartsStrategy(chunking.strategy);

/** Whether a generation's kept recipe names a parts derivation among those it reads. */
const recipeReads = (kept: unknown, derivation: string) =>
  typeof kept === 'object' &&
  kept !== null &&
  Array.isArray((kept as { reads?: unknown }).reads) &&
  (kept as { reads: { derivation?: unknown }[] }).reads.some((r) => r.derivation === derivation);

/**
 * Whether a generation's kept recipe reads an HTML page's parts: one recorded since `html-parts` was
 * added names it (issue 1306); one recorded before reads the page as text, with the heading split.
 */
const readsHtmlParts = (kept: unknown) => recipeReads(kept, htmlPartsDerivation.name);

/**
 * The converters whose conversions a chunking reads: parts for a parts chunking, pages otherwise
 * (issue 635). A parts generation whose kept recipe names `docx-parts` reads a Word file's own parts
 * (issue 1277); one kept before reads it as before, its parts refusal and the heading split. A copy's
 * chunking is its engine's and reads none.
 */
const acceptedFor = (chunking: ChunkDocumentConfig | typeof copiedChunking, kept: unknown) =>
  !readsParts(chunking)
    ? acceptedConverters
    : recipeReads(kept, docxPartsDerivation.name)
      ? acceptedPartsConverters
      : acceptedPartsConvertersBeforeDocx;

/** The most bytes an HTML file's parts are derived from: a larger page is read as text (issue 1306). */
export { htmlPartsMaxBytes };

/**
 * The converters a generation's parts chunking reads a file from when its parts are refused, such
 * as a Word file's: pages, for the heading split, when its kept recipe names that fallback (issue
 * 1275). A recipe kept before the fallback names none, so its generation skips such a file as before.
 */
const fallbackFor = (kept: unknown) =>
  typeof kept === 'object' &&
  kept !== null &&
  (kept as { fallback?: unknown }).fallback === 'header-based' &&
  'strategy' in kept &&
  isPartsStrategy((kept as ChunkDocumentConfig).strategy)
    ? acceptedConverters
    : undefined;

/**
 * The chunking a generation's recipe records for a pipeline: a parts chunking with the derivations
 * and versions it reads, in the order it accepts them (issue 635).
 */
const recipeChunking = (chunking: ChunkDocumentConfig | typeof copiedChunking) =>
  readsParts(chunking)
    ? {
        ...chunking,
        reads: [
          ...acceptedPartsConverters.map((a) => ({
            converter: a.converter,
            derivation: a.derivation.name,
            version: a.derivation.version,
          })),
          // Made in memory from a text read without a file, never stored (issue 1524).
          {
            converter: 'markdown',
            derivation: markdownPartsDerivation.name,
            version: markdownPartsDerivation.version,
          },
        ],
      }
    : chunking;

/** The run's pipeline spec, with a rebuilding switch's chunking (issue 1237). */
const specOf = async (deps: KnowledgeHandlerDeps, run: IngestionExecution) => {
  const parsed = pipelineSpec.safeParse(await deps.pipeline(run));
  if (!parsed.success) throw new Error(`pipeline ${run.pipeline} v${run.pipelineVersion} is gone`);
  const rebuilt = run.engineSwitch ? await deps.switchChunking?.(run) : undefined;
  if (rebuilt === undefined) return parsed.data;
  const chunking = pipelineSpec.shape.chunking.safeParse(rebuilt);
  if (!chunking.success)
    throw new Error(`the chunking of engine switch ${run.engineSwitch} cannot be read`);
  return { ...parsed.data, chunking: chunking.data };
};

/** The dataset a run writes, and the generation: the one its record names, else the active one. */
const datasetOf = async (
  deps: KnowledgeHandlerDeps,
  run: IngestionExecution,
  signal: AbortSignal,
) => {
  const dataset = run.engineSwitch
    ? await deps.switchDataset?.(run, signal)
    : deps.dataset(run.dataset, signal);
  if (!dataset)
    throw new Error(
      run.engineSwitch
        ? `the engine switch ${run.engineSwitch} of dataset ${run.dataset} is gone`
        : `dataset ${run.dataset} is not on the knowledge database`,
    );
  const generation = run.generation ?? dataset.generation;
  if (!generation)
    throw new Error(`dataset ${run.dataset} names no generation on the knowledge database`);
  return { dataset: { ...dataset, generation }, generation };
};

const contextOf = (
  run: IngestionExecution,
  principal: Principal,
  tenant: string,
  signal: AbortSignal,
): PortContext => ({
  tenant,
  principal,
  task: `ingestion:${run.id}`,
  signal,
  meter: async () => undefined,
});

/** A job that gives way to VACUUM is sent again this much later (ADR 0042, "Heavy work"). */
export const givingWayMs = 2 * 60_000;

/**
 * How many `knowledge.index` and `knowledge.fill` jobs one worker works at once, from
 * `KNOWLEDGE_INDEX_CONCURRENCY` (8 when unset). Documents embed side by side; their writes still
 * take the generation's row lock one at a time.
 */
export const indexConcurrencyOf = (env: NodeJS.ProcessEnv): number => {
  const raw = env.KNOWLEDGE_INDEX_CONCURRENCY;
  if (raw === undefined) return 8;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > 32)
    throw new SettingError('KNOWLEDGE_INDEX_CONCURRENCY', 'a whole number from 1 to 32', raw);
  return value;
};

/**
 * `KNOWLEDGE_CONVERT_CONCURRENCY` (2 when unset): convert jobs this worker works at once. The
 * template sets it to the Docling server's replicas, which convert one file each (issue 477).
 */
export const convertConcurrencyOf = (env: NodeJS.ProcessEnv): number => {
  const raw = env.KNOWLEDGE_CONVERT_CONCURRENCY;
  if (raw === undefined) return 2;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > 32)
    throw new SettingError('KNOWLEDGE_CONVERT_CONCURRENCY', 'a whole number from 1 to 32', raw);
  return value;
};

/**
 * The worker's handlers of `knowledge.ingest` (platform server), `knowledge.index` (knowledge
 * server) and `knowledge.fill` (knowledge server, worked only in the night window), each behind the
 * run's admission (ADR 0042, "Jobs"). Job data names a document only by its record's number.
 */
/**
 * Connections in each of the worker's knowledge pools: one for every index and fill job it works at
 * once, which holds it while waiting its turn for the generation's lock, and room for the queues'
 * pollers and the other knowledge jobs. Never below pg's 10.
 */
export const knowledgePoolSizeOf = (concurrency: number) => Math.max(10, 2 * concurrency + 6);

/** The convert queue as the handlers send to it; its expiry is set where the queues are installed. */
const convertQueue = knowledgeConvertQueue(defaultMarkerTimeoutMs);

/** The detail of a `DoclingFailed` the error is or was caused by, as deep as `causeCodes` looks. */
const doclingDetailOf = (error: unknown) => {
  let level: unknown = error;
  for (let depth = 0; depth < deepestCause && level instanceof Error; depth++) {
    if (level instanceof DoclingFailed) return level.detail;
    level = level.cause;
  }
  return undefined;
};

/** HTML's parts as a converter: the derivation reads the page's own bytes (issue 1306). */
const htmlIdentity = {
  name: htmlConverter.converter,
  version: htmlConverter.version,
  settings: htmlConverter.settings,
};

/**
 * A convert job's converter by the name its data gives: Docling, HTML's parts (issue 1306), else the
 * text layer (issue 477).
 */
const identityOf = (converter: string | undefined) =>
  converter === doclingIdentity.name
    ? doclingIdentity
    : converter === htmlIdentity.name
      ? htmlIdentity
      : textLayer;

/** What a convert job converts with, and the key its waits and its conversion are stored under. */
const conversionTarget = (sha256: string, converter?: string): ConversionTarget => {
  const identity = identityOf(converter);
  return {
    sha256,
    converter: identity.name,
    version: identity.version,
    settings: identity.settings,
  };
};

/** The text layer as an accepted converter, to find a file's own text-layer conversion. */
const textLayerOnly = [{ converter: textLayer.name, derivation: textLayerDerivation, kept: false }];
/** The text layer's parts, to find whether a file has them. */
const textLayerPartsOnly = [
  { converter: textLayer.name, derivation: textLayerPartsDerivation, kept: false },
];
/** A Word file's own parts, to find whether a file has them (issue 1277). */
const docxPartsOnly = [
  { converter: docxConverter.converter, derivation: docxPartsDerivation, kept: true },
];
/** Docling's pages of any version and settings, which name its output in Blob storage. */
const doclingPagesOnly = [
  { converter: doclingIdentity.name, derivation: doclingPagesDerivation, kept: true },
];

/** How a converter's pages are derived from its output: `text-layer` 1 for the text layer. */
const derivationOf = (converter: string) =>
  converter === textLayer.name ? textLayerDerivation : { name: `${converter}-pages`, version: 1 };

type ConvertData = typeof convertQueue extends QueueDefinition<infer T> ? T : never;

/** The converter a convert job's data names: Docling, or the text layer when it names none. */
const converterOf = (data: ConvertData) => ('converter' in data ? data.converter : undefined);

/** Whether a convert job's records wait on the file's parts (issue 635): a job from before has no such field. */
const partsOf = (data: ConvertData) => ('parts' in data ? { parts: true as const } : {});

/**
 * The key a convert job was sent with, as the queue keeps it, which its records wait under: it
 * names the converter's version and settings when the job was sent, which a deploy may have changed
 * since (issue 945). A job the queue holds no key for, or one naming another file or converter, has
 * the key this worker's converter gives.
 */
const jobKeyOf = (job: { data: ConvertData; key?: string }) => {
  const target = {
    ...conversionTarget(job.data.file, converterOf(job.data)),
    ...partsOf(job.data),
  };
  return job.key?.startsWith(`${target.sha256}:${target.converter}:`) &&
    isPartsKey(job.key) === Boolean(target.parts)
    ? job.key
    : conversionKey(target);
};
type ConvertJob = KnowledgeJob<ConvertData> & {
  sender?: IngestionExecution;
  /** The open, admitted runs the conversion is for: its sender and the runs waiting on it. */
  running: IngestionExecution[];
};

/** Converter errors about the file itself, and the failure each is stored as (ADR 0042). */
const fileRefusals: Readonly<
  Record<string, 'too_large' | 'unsupported_type' | 'conversion_failed'>
> = {
  DocumentTooLargeError: 'too_large',
  TooManyPagesError: 'too_large',
  UnsupportedDocumentError: 'unsupported_type',
  InvalidPDFException: 'conversion_failed',
  PasswordException: 'conversion_failed',
};

/**
 * Why a converter refused a file, when its error is known to be about the file. Every other
 * error, from a bug, a host that timed out or answered with a status, or a Word file the
 * converter could not read, is not stored: its job is tried again and then dead-lettered.
 */
const refusalOf = (error: unknown) => {
  if (error instanceof ConversionRefused && error.reason !== 'unreachable') return error.reason;
  return error instanceof Error && Object.hasOwn(fileRefusals, error.name)
    ? fileRefusals[error.name]
    : undefined;
};

/** Why a convert job's fetch cannot have the file (issue 597); other fetch errors are retried. */
const fetchRefusalOf = (error: unknown) =>
  error instanceof FileUnreachable || error instanceof ResponseTooLarge ? 'unreachable' : undefined;

/** A file a convert job could not fetch: tried again unless `fetchRefusalOf` names why. */
class FetchFailed extends Error {
  override readonly name = 'FetchFailed';
  constructor(override readonly cause: unknown) {
    super('the file could not be fetched');
  }
}

/** A conversion stored while an index job it must send still ran: the convert job is tried again. */
export class IndexJobBusy extends Error {
  override readonly name = 'IndexJobBusy';
}

/** Thrown when a conversion was stored while an index job read it: the job's retry reads it. */
export class ConversionStoredMeanwhile extends Error {
  override readonly name = 'ConversionStoredMeanwhile';
}

export const knowledgeWork = (
  deps: KnowledgeHandlerDeps,
): { platform: QueueWork[]; knowledge: QueueWork[]; heavy: QueueWork[] } => {
  const pauses = new EmbeddingPauses();
  /**
   * When this worker's chunk columns step last missed its lock: until two minutes after, parts index
   * jobs give way without trying again, so a busy `kn_chunks` makes searches wait at most once
   * every two minutes per worker, not once per document (issue 635).
   */
  let chunkColumnsMissedAt: number | undefined;
  const chunkColumnsReady = async (now: Date) => {
    if (!deps.chunkColumns) return true;
    if (chunkColumnsMissedAt !== undefined && now.getTime() - chunkColumnsMissedAt < givingWayMs)
      return false;
    const ready = await deps.chunkColumns();
    chunkColumnsMissedAt = ready ? undefined : now.getTime();
    return ready;
  };
  /** The converter new convert jobs ask: Docling when the worker has a server, else the text layer. */
  const converterNow = () => (deps.docling ? doclingIdentity.name : textLayer.name);
  /**
   * Makes a record wait on a file's conversion and sends its convert job, or, when the job is
   * already waiting or running, adds the record's organisation to it (ADR 0042, "Jobs"). False
   * when the conversion is already stored. A replacement run sends at its own priority, to start
   * in the night window, and names the converter when it fills short files (issue 749).
   */
  const waitOn = (
    conversions: StoredConversions,
    sha256: string,
    waiter: ConversionWaiter,
    transaction?: RecordTransaction,
    timing: { priority: number; startAfter?: Date } = { priority: convertPriority.run },
    converter = converterNow(),
    parts = false,
  ) => {
    const target = { ...conversionTarget(sha256, converter), ...(parts ? { parts } : {}) };
    const key = conversionKey(target);
    return conversions.wait(
      target,
      waiter,
      async (tx) => {
        const sent = await deps.knowledge.send(
          convertQueue,
          {
            run: waiter.run,
            tenant: waiter.tenant,
            file: sha256,
            dataset: waiter.dataset,
            record: waiter.record,
            tenants: waiter.tenant,
            ...(converter === doclingIdentity.name ? { converter: 'docling' as const } : {}),
            ...(converter === htmlIdentity.name ? { converter: 'html' as const } : {}),
            ...(parts ? { parts: true as const } : {}),
          },
          {
            key,
            priority: timing.priority,
            ...(timing.startAfter ? { startAfter: timing.startAfter } : {}),
            transaction: tx,
          },
        );
        if (sent === null)
          await deps.knowledge.serveAlso?.(convertQueue, key, waiter.tenant, { transaction: tx });
      },
      transaction,
    );
  };
  /**
   * Sends the index job of a record a run wrote, or, with stored conversions, makes the record
   * wait on each file a converter reads that has none, whose finished conversion sends the index
   * job (ADR 0042, "Ingestion runs"). A push sends its convert jobs at the upload priority.
   */
  const sendRecord =
    (
      run: IngestionExecution,
      tenant: string,
      generation: string,
      chunking: ChunkDocumentConfig | typeof copiedChunking,
      kept: unknown,
      priority: number = convertPriority.run,
    ) =>
    async (record: string, transaction: RecordTransaction) => {
      const index = () =>
        deps.knowledge.send(
          knowledgeIndexQueue,
          { run: run.id, tenant, generation, record },
          { key: knowledgeKeys.index(generation, record), transaction },
        );
      const conversions = deps.conversions;
      if (!conversions) return index();
      const waiter = { dataset: run.dataset, record, generation, run: run.id, tenant };
      // A wait left from an earlier run, on a file the record no longer holds or on a
      // conversion that ended as a dead letter, is ended before the record waits again.
      await conversions.clear(transaction, run.dataset, record);
      // A parts chunking waits on parts, any other on pages (issue 635).
      const parts = readsParts(chunking);
      let waiting = false;
      for (const file of await conversions.missing(
        transaction,
        record,
        acceptedFor(chunking, kept),
      ))
        waiting =
          (await waitOn(
            conversions,
            file.sha256,
            waiter,
            transaction,
            { priority },
            undefined,
            parts,
          )) || waiting;
      return waiting ? undefined : index();
    };
  /** Ended runs read to tell a pipeline's first run from one whose earlier runs all failed. */
  const firstRunHistory = 100;
  /** A run's change brake; none once approved, nor for a switch's run, which a person starts and activates. */
  const brakeOf = async (run: IngestionExecution): Promise<ChangeBrake | undefined> => {
    if (run.approvedAt || run.engineSwitch) return undefined;
    const ended = await deps.runs.ended(run, firstRunHistory);
    const last = ended.find((r) => r.status === 'succeeded' && !r.replaces);
    return {
      first: last ? last.removes === true : ended.length < firstRunHistory,
      stop: async (counts) => {
        const now = deps.admission.now?.() ?? new Date();
        await deps.runs.brake(
          run,
          { ...counts },
          now.toISOString(),
          queuedRunRules(now, deps.admission.lockdown),
        );
        deps.log?.('knowledge run stopped at the change brake', { run: run.id, ...counts });
      },
    };
  };
  const ingest = admittedWork(
    knowledgeIngestQueue,
    async ({ job, run, cancelled }) => {
      deps.bound?.();
      const signal = job.signal;
      const { dataset, generation } = await datasetOf(deps, run, signal);
      // A switch's generation, or a new dataset's, is made by the first ingest job that writes it.
      // A cancelled run makes nothing: its generation may already be dropped.
      if (await cancelled()) return;
      const brake = await brakeOf(run);
      if (run.removes) {
        // The API commits the run before it saves the deleted version, which may still be refused.
        const latest = await deps.latestPipeline(run);
        if (!latest || latest.version < run.pipelineVersion)
          throw new Error(`the deletion of pipeline ${run.pipeline} is not saved yet`);
        if (!latest.deleted)
          throw new Error(`pipeline ${run.pipeline} is saved again, so its documents stay`);
        const removed = run.report?.removed ?? 0;
        await removeOwned({
          records: deps.records,
          dataset: run.dataset,
          pipeline: run.pipeline,
          generation,
          ...(brake ? { brake } : {}),
          onPlan: (plan) =>
            deps.runs.report(run.id, { ...plan.counts, sent: plan.sent + removed }, 'set'),
          cancelled,
          // A deletion converts nothing, so its index job is sent at once.
          send: async (record, transaction) => {
            await deps.conversions?.clear(transaction, run.dataset, record);
            return deps.knowledge.send(
              knowledgeIndexQueue,
              { run: run.id, tenant: job.data.tenant, generation, record },
              { key: knowledgeKeys.index(generation, record), transaction },
            );
          },
        });
        return;
      }
      if (deps.prepare && !(await deps.generationExists?.(generation)))
        await deps.prepare(dataset, generation);
      const { listing, chunking } = await listingFor(
        deps,
        run,
        signal,
        undefined,
        deps.listingProgress?.(run),
      );
      const kept = await deps.records.chunking(generation, run.pipeline, recipeChunking(chunking));
      // A copy's skips, by reason, as `skipped.<reason>` beside the listing's counts.
      const skips = () =>
        'skipped' in listing && typeof listing.skipped === 'function'
          ? Object.fromEntries(
              Object.entries((listing as CopyListing).skipped()).map(([k, v]) => [
                `skipped.${k}`,
                v,
              ]),
            )
          : {};
      // An earlier delivery's indexed documents are unchanged to this one, yet were sent (issue 592).
      const indexed = indexedKeys.reduce((n, k) => n + (run.report?.[k] ?? 0), 0);
      await ingestListing({
        records: deps.records,
        listing,
        dataset: run.dataset,
        pipeline: run.pipeline,
        generation,
        // Whether the listing was exact, and the changes an inexact one held back (issue 1656).
        onPlan: (plan) =>
          deps.runs.report(
            run.id,
            {
              ...plan.counts,
              held: plan.counts.held ?? 0,
              // The documents the run sends jobs for, which its switch's progress counts (issue 592).
              sent: plan.sent + indexed,
              listing: listing.complete() ? 'exact' : 'inexact',
              ...skips(),
            },
            'set',
          ),
        cancelled,
        ...(brake ? { brake } : {}),
        send: sendRecord(run, job.data.tenant, generation, chunking, kept),
      });
    },
    deps.admission,
  );

  /**
   * One document of a push run (issue 250): reads the upload listing of the run's pipeline, takes
   * only the job's record and writes it as the ingest job would, beside any open run. Nothing for
   * a dataset the catalog has deleted, or a job whose dataset is not its run's.
   */
  const push = admittedWork(
    knowledgePush2Queue,
    async ({ job, run, cancelled }) => {
      deps.bound?.();
      if (job.data.dataset !== run.dataset || (await deps.deletedFromCatalog?.(run.dataset))) {
        deps.log?.('a push job wrote nothing', { run: run.id, job: job.id });
        return;
      }
      const signal = job.signal;
      const { dataset, generation } = await datasetOf(deps, run, signal);
      if (await cancelled()) return;
      if (deps.prepare && !(await deps.generationExists?.(generation)))
        await deps.prepare(dataset, generation);
      const { listing, chunking } = await listingFor(deps, run, signal);
      const kept = await deps.records.chunking(generation, run.pipeline, recipeChunking(chunking));
      const counts = await pushRecord({
        records: deps.records,
        listing,
        dataset: run.dataset,
        pipeline: run.pipeline,
        generation,
        record: job.data.record,
        send: sendRecord(run, job.data.tenant, generation, chunking, kept, convertPriority.upload),
      });
      // Counted once its write has committed. A job delivered again that finds its write done
      // sees the document unchanged, which its first delivery has already counted.
      const wrote = counts.new + counts.changed + counts.deleted > 0;
      if (wrote || job.retryCount === 0) await deps.runs.report(run.id, { ...counts }, 'add');
    },
    deps.admission,
  );

  /**
   * Where an index job keeps an HTML page for its convert job (issue 1306): the bytes it fetched, in
   * Blob storage as the page's native output, and their sha256 on the record as its first fetch.
   * None without a Blob container: the page is then read as text.
   */
  const htmlPagesOf = (number: string, generation?: string): HtmlPages | undefined => {
    const outputs = deps.nativeOutputs;
    if (!outputs) return undefined;
    // The record as this job read it for its first fetch, so the fetch is kept at that change and
    // never at a change written since, whose job fetches the page again.
    let read: Promise<IndexRecord | undefined> | undefined;
    const record = () => (read ??= deps.records.find(number));
    return {
      maxBytes: deps.htmlPartsMaxBytes ?? htmlPartsMaxBytes,
      first: async () => {
        const found = await record();
        return found && deps.records.firstFetch ? deps.records.firstFetch(found) : undefined;
      },
      keep: async (sha256, bytes) => {
        await outputs.put({ sha256, ...htmlConverter }, bytes, 1);
        const found = await record();
        if (found) await deps.records.keepFirstFetch?.(found, sha256);
      },
      // The kept page, unless the generation holds the record, so a re-check still fetches (#1376).
      ...(generation && outputs.read
        ? {
            read: async (sha256: string) => {
              const found = await record();
              if (!found || (await deps.records.held(found, generation))) return undefined;
              return (await outputs.read?.(nativeOutputEntry({ sha256, ...htmlConverter })))
                ?.output;
            },
          }
        : {}),
    };
  };

  const documentOptions = { concurrency: deps.indexConcurrency ?? 1 };

  const documentWork = (queue: typeof knowledgeIndexQueue | typeof knowledgeFillQueue) =>
    admittedWork(
      queue,
      async ({ job, run, principal, cancelled }) => {
        deps.bound?.();
        if (await cancelled()) return;
        const now = deps.heavy.now?.() ?? new Date();
        // A run that has written the heavy threshold sends its remaining documents to the window.
        if (queue === knowledgeIndexQueue && (run.report?.chunks ?? 0) >= deps.heavy.threshold()) {
          await deps.knowledge.send(knowledgeFillQueue, job.data, {
            key: knowledgeKeys.fill(job.data.generation, job.data.record),
            startAfter: heavyWorkStart(deps.heavy.window(), now),
          });
          return;
        }
        // VACUUM holds the generation: give way, and keep every retry.
        const giveWay = async () => {
          void deps.heavy.givingWay?.(job.data.generation).catch(() => undefined);
          await deps.knowledge.sendAgain(queue, job, {
            key: knowledgeKeys.index(job.data.generation, job.data.record),
            startAfter: new Date(now.getTime() + givingWayMs),
          });
        };
        // A removal run's pipeline is deleted, so there is no source to open; it only deletes.
        if (run.removes) {
          const record = await deps.records.find(job.data.record);
          // Written again by another pipeline since, so its document stays.
          if (record?.dataset !== run.dataset || record.state !== 'deleted') return;
          try {
            await deps.records.remove(record, job.data.generation);
          } catch (error) {
            if (!(error instanceof GenerationBusy)) throw error;
            return giveWay();
          }
          await deps.runs.report(run.id, { removed: 1 }, 'add');
          return;
        }
        // From here the job counts as active in the run's progress line.
        const jobProgress = deps.progress?.started({ id: run.id, dataset: run.dataset });
        try {
          const signal = job.signal;
          const { dataset } = await datasetOf(deps, run, signal);
          const tenant = tenantOf(run, deps.admission.platformTenant);
          const conversions = deps.conversions;
          // With stored conversions, the listing reads them instead of converting (ADR 0042), as
          // the generation's kept recipe says, which names whether a file without parts falls back.
          const found = await listingFor(
            deps,
            run,
            signal,
            conversions
              ? async (chunking) => {
                  const kept = await deps.records.chunking(
                    job.data.generation,
                    run.pipeline,
                    recipeChunking(chunking),
                  );
                  const converter = storedConverter(
                    deps.converter ?? {},
                    conversions,
                    acceptedFor(chunking, kept),
                    fallbackFor(kept),
                    readsHtmlParts(kept)
                      ? htmlPagesOf(job.data.record, job.data.generation)
                      : undefined,
                  );
                  const keptPage = converter.kept;
                  // A job that reads the kept page counts in the run's progress line (issue 1376).
                  return keptPage
                    ? {
                        ...converter,
                        kept: async () => {
                          const bytes = await keptPage.call(converter);
                          if (bytes) jobProgress?.kept();
                          return bytes;
                        },
                      }
                    : converter;
                }
              : undefined,
          );
          const listing = found.listing;
          const chunking = await deps.records.chunking(
            job.data.generation,
            run.pipeline,
            recipeChunking(found.chunking),
          );
          // A chunk from parts fills columns a page chunk never names; until they are added, a
          // parts index job gives way and keeps its retries, and page pipelines go on (issue 635).
          // After a missed lock, this worker does not try again for two minutes.
          if (readsParts(found.chunking) && !(await chunkColumnsReady(now))) {
            await deps.knowledge.sendAgain(queue, job, {
              key: knowledgeKeys.index(job.data.generation, job.data.record),
              startAfter: new Date(now.getTime() + givingWayMs),
            });
            return;
          }
          // The generation's model, so a catalog edit never mixes vectors of two models in one partition.
          const embedding = await deps.records.embedding(job.data.generation);
          // Without the SDK's retries: a 429 waits here and pauses this worker's other jobs on the
          // model, instead of failing the document (#400).
          const ctx = contextOf(run, principal, tenant, signal);
          const opened = embedding
            ? deps.embedder({ ...dataset, embedding }, ctx, { retries: 0 })
            : undefined;
          const embedder =
            opened &&
            throttledEmbedder(opened, {
              pauses,
              signal,
              cancelled,
              // The runtime leaves these to the job, which logs only the try it gives up.
              onGaveUp: (error) =>
                deps.log?.('model call failed', {
                  task: ctx.task,
                  tenant: ctx.tenant,
                  model: embedding?.model,
                  error: error.name,
                  code: error.code,
                }),
            });
          let chunks = 0;
          let partsFrom: string[] = [];
          let fellBack = 0;
          let outcome: Awaited<ReturnType<typeof indexRecord>>;
          try {
            outcome = await indexRecord({
              records: deps.records,
              listing,
              dataset: run.dataset,
              run: run.id,
              record: job.data.record,
              generation: job.data.generation,
              // A copied document keeps its engine's chunks, so a copy's chunking is never applied.
              chunking: chunking as ChunkDocumentConfig,
              onStored: (n, from, fallback) => {
                chunks = n;
                partsFrom = from ?? [];
                fellBack = fallback ?? 0;
              },
              ...(jobProgress ? { onStep: (step, ms) => jobProgress.took(step, ms) } : {}),
              ...(embedder ? { embedder } : {}),
              ...(conversions
                ? {
                    pending: async (files: { sha256: string; converter?: string }[]) => {
                      const waiter = {
                        dataset: run.dataset,
                        record: job.data.record,
                        generation: job.data.generation,
                        run: run.id,
                        tenant: job.data.tenant,
                      };
                      const parts = readsParts(found.chunking);
                      let waiting = false;
                      for (const file of files)
                        waiting =
                          (await waitOn(
                            conversions,
                            file.sha256,
                            waiter,
                            undefined,
                            undefined,
                            file.converter,
                            // An HTML page waits on its parts (issue 1306).
                            parts || file.converter === htmlIdentity.name,
                          )) || waiting;
                      if (!waiting)
                        throw new ConversionStoredMeanwhile(
                          'the conversion was stored while the job read it; its retry reads it',
                        );
                    },
                  }
                : {}),
            });
          } catch (error) {
            if (!(error instanceof GenerationBusy)) throw error;
            return giveWay();
          }
          if (outcome === 'stored') {
            // The files chunked from each parts derivation, as `parts.<derivation>` (issue 635),
            // and those a parts chunking chunked with the heading split (issue 1275).
            const from: Record<string, number> = {};
            for (const derivation of partsFrom)
              from[`parts.${derivation}`] = (from[`parts.${derivation}`] ?? 0) + 1;
            if (fellBack > 0) from['fallback.header-based'] = fellBack;
            await deps.runs.report(run.id, { stored: 1, chunks, ...from }, 'add');
            deps.progress?.stored(run.id, chunks);
          }
          if (outcome === 'skipped') await deps.runs.report(run.id, { skipped: 1 }, 'add');
          // Done too, so an engine switch's progress reaches the documents its run sent (issue 592).
          if (outcome === 'checked') await deps.runs.report(run.id, { checked: 1 }, 'add');
          if (outcome === 'deleted') await deps.runs.report(run.id, { removed: 1 }, 'add');
          if (outcome === 'waiting') jobProgress?.waiting();
        } finally {
          jobProgress?.ended();
        }
      },
      deps.admission,
    );

  /**
   * A convert job's error names its record by number and the error by its code, never a file name,
   * a path or a dataset: its dead letter is shown to every organisation waiting on it (ADR 0042).
   * A `DoclingFailed` adds its detail, which is fixed text and Docling's categories (issue 951).
   */
  const convertError = (record: string, error: unknown) => {
    // A blocked website stops the run (`admittedConversion`), so the block is passed on as it is.
    const blocked = hostBlockedOf(error);
    if (blocked) return blocked;
    const code = causeCodes(error);
    const detail = doclingDetailOf(error);
    // The code and detail go on the error too, so the failed-job log can name them (issue 532).
    const failed = new KnowledgeJobFailed(
      `converting a file of record ${record} failed: ${code}${detail ? ` (${detail})` : ''}`,
      code,
      detail,
    );
    const step = failedStep(error);
    return step ? markStep(failed, step) : failed;
  };

  /**
   * A conversion only replacement runs wait on, taken outside the night window, is sent again for
   * the window's next start and converts nothing now (ADR 0042, "Conversion").
   */
  const outsideWindow = async ({ job, running }: ConvertJob) => {
    if (running.some((r) => !r.replaces)) return false;
    const now = deps.heavy.now?.() ?? new Date();
    const window = deps.heavy.window();
    if (inNightWindow(window, now)) return false;
    await deps.knowledge.sendAgain(convertQueue, job, {
      // The key it was sent with, which its records wait under and its run counts it by.
      key: jobKeyOf(job),
      startAfter: nextNightWindowStart(window, now),
      priority: convertPriority.replacement,
    });
    return true;
  };

  const convert = admittedConversion(
    convertQueue,
    async (input) => {
      try {
        if (await outsideWindow(input)) return;
        await convertFile(input);
      } catch (error) {
        throw convertError(input.job.data.record, error);
      }
    },
    {
      ...deps.admission,
      waiting: async (job) =>
        ((await deps.conversions?.waiting(jobKeyOf(job))) ?? []).map((w) => w.run),
    },
  );

  /**
   * The job's file, fetched as its record's own run fetches it, through the same guard and
   * policies: the sender's record, or, when the sender is gone, the record of the waiting run that
   * admitted the job.
   */
  async function fetchFile(
    job: ConvertJob['job'],
    run: IngestionExecution,
    sender: IngestionExecution | undefined,
  ) {
    let fetched: { file: DocumentFile; record: { dataset: string; id: string } };
    try {
      const waiter = sender
        ? { dataset: job.data.dataset, record: job.data.record }
        : (await deps.conversions?.waiting(jobKeyOf(job)))?.find((w) => w.run === run.id);
      if (!waiter) throw new Error(`no waiting record of run ${run.id} names the file`);
      const record = await deps.records.find(waiter.record);
      if (!record || record.dataset !== waiter.dataset)
        throw new Error(`record ${waiter.record} is not a record of its dataset`);
      const { listing } = await listingFor(deps, sender ?? run, job.signal, () => deps.converter);
      if (!listing.file) throw new Error(`the source of record ${waiter.record} fetches no file`);
      fetched = { file: await listing.file(record.record, job.data.file), record };
    } catch (error) {
      throw new FetchFailed(error);
    }
    // Where the bytes came from is kept with this record's file only, never with the conversion
    // every organisation that holds the file shares (issue 631, ADR 0042). It is extra
    // information: a failed write is logged by the error's name, and the conversion goes on.
    const from = fetched.file.fetchedFrom;
    if (from)
      try {
        await deps.records.fetched(fetched.record, job.data.file, from);
      } catch (error) {
        deps.log?.('fetched url could not be kept', { error: (error as Error).name });
      }
    return fetched.file;
  }

  /** The index job of a record whose wait a stored conversion ended. */
  const sendIndex = (waiter: ConversionWaiter, transaction?: RecordTransaction) =>
    deps.knowledge.send(
      knowledgeIndexQueue,
      {
        run: waiter.run,
        tenant: waiter.tenant,
        generation: waiter.generation,
        record: waiter.record,
      },
      {
        key: knowledgeKeys.index(waiter.generation, waiter.record),
        ...(transaction ? { transaction } : {}),
      },
    );

  /**
   * After Docling refused a file, the same job reads it with the text layer, unless the file has a
   * text-layer conversion already (issue 477): stored before the refusal, so the refusal's end of
   * the waits sends index jobs that read it.
   */
  async function textLayerAfterRefusal(
    conversions: StoredConversions,
    file: DocumentFile,
    sha256: string,
    parts = false,
  ) {
    if (!deps.converter) return;
    const found = await conversions.find(sha256, textLayerOnly);
    if (found) {
      // A job asked for parts makes the text layer's parts from its stored pages when they are
      // missing, the bytes telling a PDF (issue 635).
      if (
        parts &&
        !found.failure &&
        partsFormatOf(file.bytes) === 'pdf' &&
        !(await conversions.find(sha256, textLayerPartsOnly))
      )
        await storeParts(
          conversions,
          conversionTarget(sha256, textLayer.name),
          textLayerPartsDerivation,
          () => textLayerParts(found.pages),
        );
      return;
    }
    let pages: string[];
    try {
      const conversion = await deps.converter.convert(file);
      if (conversion.converter.name !== textLayer.name) return;
      pages = conversion.pages;
    } catch (error) {
      // The text layer refuses it too: the Docling refusal is what documents skip it with.
      if (refusalOf(error)) return;
      throw error;
    }
    const target = conversionTarget(sha256, textLayer.name);
    if (partsFormatOf(file.bytes) === 'pdf')
      await storeParts(conversions, target, textLayerPartsDerivation, () => textLayerParts(pages));
    await conversions.store({ ...target, derivation: textLayerDerivation, pages }, sendIndex);
  }

  /**
   * A PDF's outline and text sizes for its heading levels (issue 516), or undefined for a file that
   * is no PDF or that the reader fails on: its parts are then version 1, and the job goes on.
   */
  async function layoutOf(file: DocumentFile) {
    if (!deps.pdfLayout || partsFormatOf(file.bytes) !== 'pdf') return undefined;
    try {
      return await deps.pdfLayout(file.bytes);
    } catch (error) {
      deps.log?.('pdf layout could not be read', { error: (error as Error).name });
      return undefined;
    }
  }

  /**
   * A file's parts beside its pages (ADR 0055, issue 634), stored before them, so an index job their
   * pages send finds both. Output that is not a `DoclingDocument` is stored as a refusal; a bug in the
   * derivation stores no parts and is logged, and the pages are stored all the same.
   */
  async function storeParts(
    conversions: StoredConversions,
    target: ConversionTarget,
    derivation: Derivation,
    derive: () => ConversionUnit[],
    outputPath?: string,
    jobKey?: string,
  ) {
    const derived = deriveParts(target, derivation, derive);
    return derived && storeDerived(conversions, target, derivation, derived, outputPath, jobKey);
  }

  /**
   * A file's parts as derived: its units, a refusal for output that is not a `DoclingDocument`, or
   * nothing for a bug in the derivation, which is logged.
   */
  function deriveParts(
    target: ConversionTarget,
    derivation: Derivation,
    derive: () => ConversionUnit[],
  ): { units: ConversionUnit[] } | { failure: 'conversion_failed' } | undefined {
    try {
      return { units: derive() };
    } catch (error) {
      // Its name only: a parse error's message quotes the output.
      deps.log?.('parts could not be derived', {
        sha256: target.sha256,
        derivation: derivation.name,
        error: (error as Error).name,
      });
      return error instanceof NotDoclingDocument ? { failure: 'conversion_failed' } : undefined;
    }
  }

  /** Stores parts as derived, or their refusal, which ends the waits on parts as parts do. */
  function storeDerived(
    conversions: StoredConversions,
    target: ConversionTarget,
    derivation: Derivation,
    derived: { units: ConversionUnit[] } | { failure: string },
    outputPath?: string,
    jobKey?: string,
  ) {
    return conversions.store(
      { ...target, derivation, pages: [], ...derived, ...(outputPath ? { outputPath } : {}) },
      sendIndex,
      jobKey,
    );
  }

  /**
   * A Word file's parts, `docx-parts` 1 (issue 1277), stored by a parts job that read the file,
   * before the refusal of parts that ends its waits, so the index job it sends finds them. A file
   * past the derivation's limits, one it cannot read or one with no body text gets a refusal, which a
   * generation that reads docx-parts reads with the heading split; a file that is no Word file (no
   * zip, or a zip with no `word/document.xml`) gets only the `unsupported_type` the job refuses it with. Stored once: a later parts job finds them.
   */
  async function storeDocxParts(
    conversions: StoredConversions,
    sha256: string,
    file: DocumentFile | undefined,
    failure: string | undefined,
  ) {
    if (await conversions.find(sha256, docxPartsOnly)) return;
    let derived: { units: ConversionUnit[] } | { failure: string } | undefined;
    // Made as chat files and kept documents make theirs, so a Word file gets the same parts (#1524).
    if (file && partsFormatOf(file.bytes) === 'docx')
      try {
        const units = (await filePartsOf({ bytes: file.bytes }))?.units ?? [];
        const body = units.some((unit) =>
          unit.parts.some((part) => part.layer === 'body' && part.text !== ''),
        );
        derived = body ? { units } : { failure: 'conversion_failed' };
      } catch (error) {
        // A zip that is no Word file, such as a spreadsheet, is read as any other file below.
        if (!(error instanceof NotDocx)) {
          // Its name only: an XML error's message quotes the file.
          const refused = error instanceof DocxRefused || error instanceof PartsRefused;
          if (!refused)
            deps.log?.('parts could not be derived', {
              sha256,
              derivation: docxPartsDerivation.name,
              error: (error as Error).name,
            });
          derived = { failure: refused ? error.reason : 'conversion_failed' };
        }
      }
    if (!derived && failure === 'unsupported_type') derived = { failure };
    if (!derived) return;
    await storeDerived(conversions, { sha256, ...docxConverter }, docxPartsDerivation, derived);
  }

  /**
   * A job asked for parts (issue 635) of a file with a Docling conversion whose output is in Blob
   * storage derives them from that output, the newest Docling conversion's, with no fetch and no
   * converter call. False when there is none to read.
   */
  async function partsFromBlob(conversions: StoredConversions, sha256: string, jobKey: string) {
    const read = deps.nativeOutputs?.read;
    if (!read) return false;
    const pages = await conversions.find(sha256, doclingPagesOnly);
    // A Docling conversion with no pages, as of a Word file, gives no parts: the file is fetched
    // and read, which gives a Word file its own (issue 1277).
    if (!pages?.outputPath || pages.failure || pages.pages.length === 0) return false;
    const key = {
      sha256,
      converter: pages.converter,
      version: pages.version,
      settings: pages.settings,
    };
    const found = await read(nativeOutputEntry(key));
    if (!found) return false;
    const stored = await storeParts(
      conversions,
      key,
      doclingPartsDerivation,
      () => doclingParts(readDoclingOutput(found.output)).units,
      pages.outputPath,
      jobKey,
    );
    endParts(stored);
    return true;
  }

  /**
   * The end of a job asked for parts: parts that could not be derived, from a bug, keep their waits
   * and the job is tried again; a record whose index job still ran tries the job again too.
   */
  function endParts(stored: Awaited<ReturnType<typeof storeParts>>) {
    if (!stored) throw new Error('the parts could not be derived');
    if (stored.busy.length > 0)
      throw new IndexJobBusy(
        `${stored.busy.length} record(s) had an index job still queued or running; tried again`,
      );
  }

  /**
   * An HTML page's parts (issue 1306), derived from the bytes its index job kept in Blob storage,
   * with no fetch: the page a source serves can change between two fetches. A page over
   * `htmlPartsMaxBytes`, with no body text or that html-parts cannot read, is stored as a refusal, which its documents read as
   * text; a copy missing from Blob storage is stored as unreachable, so the index job keeps it again.
   */
  async function htmlPartsJob(
    conversions: StoredConversions,
    key: ConversionTarget,
    jobKey: string,
  ) {
    const found = deps.nativeOutputs?.read
      ? await deps.nativeOutputs.read(nativeOutputEntry(key))
      : undefined;
    // html-parts reads untrusted pages: one it cannot read, such as a page nested too deep, is
    // refused like a page with no body text and read as text; deriving it again gives the same.
    const derived = !found
      ? { failure: 'unreachable' }
      : found.output.byteLength > (deps.htmlPartsMaxBytes ?? htmlPartsMaxBytes)
        ? { failure: 'too_large' }
        : (deriveParts(key, htmlPartsDerivation, () =>
            htmlParts(new TextDecoder().decode(found.output)),
          ) ?? { failure: 'conversion_failed' });
    const body =
      'units' in derived &&
      derived.units.some((unit) => unit.parts.some((p) => p.layer === 'body' && p.text !== ''));
    endParts(
      await storeDerived(
        conversions,
        key,
        htmlPartsDerivation,
        'units' in derived && !body ? { failure: 'conversion_failed' } : derived,
        found?.entry.path,
        jobKey,
      ),
    );
  }

  async function convertFile({ job, run, sender, cancelled }: ConvertJob) {
    deps.bound?.();
    const conversions = deps.conversions;
    // Stored under the converter's version and settings as this worker has them; it also ends the
    // waits under the key the job was sent with (issue 945).
    const key = conversionTarget(job.data.file, converterOf(job.data));
    // An HTML page's parts need no converter: they are derived from its kept bytes (issue 1306).
    if (conversions && key.converter === htmlIdentity.name) {
      if (await cancelled()) return;
      return htmlPartsJob(conversions, key, jobKeyOf(job));
    }
    const converter = key.converter === doclingIdentity.name ? deps.docling : deps.converter;
    if (!conversions || !converter)
      throw new Error(`this worker keeps no stored conversions with ${key.converter}`);
    if (await cancelled()) return;
    // A job asked for parts (issue 635): its records wait under the parts key, which only stored
    // parts end. Docling's output in Blob gives them with no fetch; otherwise the file is converted
    // as any other, which stores its parts beside its pages.
    const partsKey = 'parts' in job.data ? jobKeyOf(job) : undefined;
    if (partsKey && (await partsFromBlob(conversions, job.data.file, partsKey))) return;
    let stored: { pages: string[]; output?: Uint8Array; outputPath?: string; failure?: string };
    // The file as fetched, when the job fetched it: a Word file's parts are derived from its bytes.
    let read: DocumentFile | undefined;
    // Parts made from this conversion, when it is new: Docling's from its output, a PDF's text layer's from its pages.
    let parts:
      | {
          derivation: Derivation;
          derive: () => ConversionUnit[];
          beside?: { derivation: Derivation; derive: () => ConversionUnit[] };
        }
      | undefined;
    // A conversion stored by an earlier try is not made again: only its waits are ended. A file
    // stored as unreachable is fetched again, by every try. Only this version and settings count:
    // a seeded Docling conversion is another's.
    const found = await conversions.find(job.data.file, [
      { converter: key.converter, derivation: derivationOf(key.converter), kept: false },
    ]);
    const kept = found && conversionKey(found) === conversionKey(key) ? found : undefined;
    // A job asked for parts converts again to make them, but never asks a converter again about a
    // file it refused: the refusal stands, and the text layer may still give parts (issue 635).
    const keptRefusal =
      partsKey && kept?.failure && kept.failure !== 'unreachable' ? kept.failure : undefined;
    if (!partsKey && kept && kept.failure !== 'unreachable')
      stored = {
        pages: kept.pages,
        // Kept with its Blob path, so a later try never stores the conversion without it.
        ...(kept.outputPath ? { outputPath: kept.outputPath } : {}),
        ...(kept.failure ? { failure: kept.failure } : {}),
      };
    else {
      let file: DocumentFile | undefined;
      try {
        file = await fetchFile(job, run, sender);
        read = file;
        if (keptRefusal)
          throw new ConversionRefused(file.name, keptRefusal as ConversionRefused['reason']);
        const conversion = await converter.convert(file);
        const made = conversion.converter;
        if (made.name !== key.converter || made.version !== key.version)
          throw new Error(
            `the converter made ${made.name} ${made.version}, not the job's converter`,
          );
        stored = {
          pages: conversion.pages,
          ...(conversion.output ? { output: conversion.output } : {}),
        };
        const output = conversion.output;
        if (made.name === doclingIdentity.name && output) {
          const layout = await layoutOf(file);
          parts = layout
            ? {
                derivation: doclingPartsHeadersDerivation,
                derive: () =>
                  doclingParts(readDoclingOutput(output), { layout, runningHeaders: true }).units,
                // Version 2 too for one release, so a revert to code that reads no version 3 still finds parts.
                beside: {
                  derivation: doclingPartsLevelledDerivation,
                  derive: () => doclingParts(readDoclingOutput(output), { layout }).units,
                },
              }
            : {
                derivation: doclingPartsDerivation,
                derive: () => doclingParts(readDoclingOutput(output)).units,
              };
        }
        // By its bytes, not its name or media type: a source can pass on a server's Content-Type,
        // such as application/octet-stream for a PDF.
        else if (made.name === textLayer.name && partsFormatOf(file.bytes) === 'pdf')
          parts = {
            derivation: textLayerPartsDerivation,
            derive: () => textLayerParts(conversion.pages),
          };
      } catch (error) {
        const failure =
          error instanceof FetchFailed ? fetchRefusalOf(error.cause) : refusalOf(error);
        if (!failure) throw error instanceof FetchFailed ? markStep(error.cause, 'fetch') : error;
        if (file && key.converter === doclingIdentity.name)
          await textLayerAfterRefusal(conversions, file, job.data.file, Boolean(partsKey));
        // A refusal is stored with no pages, which ends the waits: documents skip the file.
        stored = { pages: [], failure };
      }
    }
    // The native output goes to Blob first, so a stored conversion never names a missing path.
    const output =
      stored.output && deps.nativeOutputs
        ? await deps.nativeOutputs.put(key, stored.output, stored.pages.length)
        : undefined;
    const outputPath = output?.path ?? stored.outputPath;
    const derived = parts ? deriveParts(key, parts.derivation, parts.derive) : undefined;
    // Parts are stored before the pages, so an index job their pages send finds both. A refusal of
    // parts is stored after them (below): it ends the waits on parts, and the index job it sends
    // reads a file without parts from its pages when its recipe names the fallback (issue 1275).
    const refusal =
      parts && derived && 'failure' in derived
        ? { derivation: parts.derivation, failure: derived.failure, jobKey: partsKey }
        : !parts && partsKey
          ? // No parts come from this file: a refusal, or a file the text layer reads that is no
            // PDF, such as a Word file. Stored as a parts refusal, which ends the waits on parts
            // and which documents skip the file with unless they fall back (issues 635 and 1275).
            {
              derivation:
                key.converter === doclingIdentity.name
                  ? doclingPartsDerivation
                  : textLayerPartsDerivation,
              failure: stored.failure ?? 'unsupported_type',
              jobKey: partsKey,
            }
          : undefined;
    // A parts job on a file that gives no other parts, such as a Word file (issue 1277).
    if (partsKey && !parts)
      await storeDocxParts(conversions, job.data.file, read, refusal?.failure);
    let madeParts =
      parts && derived && 'units' in derived
        ? await storeDerived(conversions, key, parts.derivation, derived, outputPath, partsKey)
        : undefined;
    // After the parts that end the waits, so an index job never reads the version beside them first.
    const storeBeside = async () => {
      if (madeParts && parts?.beside)
        await storeParts(
          conversions,
          key,
          parts.beside.derivation,
          parts.beside.derive,
          outputPath,
        );
    };
    await storeBeside();
    // A parts job ends the waits on pages only under the conversion's own key, and stores its pages
    // before it fails on its parts, so a Docling job's retry derives its parts from Blob and does
    // not call Docling again.
    const { sent, busy, held } = await conversions.store(
      {
        ...key,
        derivation: derivationOf(key.converter),
        pages: stored.pages,
        ...(outputPath ? { outputPath } : {}),
        ...(stored.failure ? { failure: stored.failure } : {}),
      },
      sendIndex,
      partsKey ? undefined : jobKeyOf(job),
    );
    if (refusal) {
      const { derivation, failure, jobKey } = refusal;
      madeParts = await storeDerived(conversions, key, derivation, { failure }, outputPath, jobKey);
      await storeBeside();
    }
    if (partsKey) endParts(madeParts);
    // A replacement run's text-layer fill sends its records on to Docling (issue 749).
    if (run.replaces && key.converter === textLayer.name && deps.docling) {
      const startAfter = heavyWorkStart(deps.heavy.window(), deps.heavy.now?.() ?? new Date());
      for (const waiter of [...sent, ...held])
        await waitOn(
          conversions,
          job.data.file,
          waiter,
          undefined,
          { priority: convertPriority.replacement, startAfter },
          doclingIdentity.name,
        );
    }
    // A replacement's new pages reach every document of its pipeline that holds the file, also
    // one written again meanwhile, which ended its wait (ADR 0042, "Conversion").
    if (run.replaces && stored.pages.length > 0) {
      const { generation } = await datasetOf(deps, run, job.signal);
      const indexed = new Set([...sent, ...busy].map((w) => w.record));
      let stillBusy = 0;
      for (const record of await conversions.holding(run.dataset, run.pipeline, job.data.file))
        if (!indexed.has(record)) {
          const queued = await sendIndex({
            dataset: run.dataset,
            record,
            generation,
            run: run.id,
            tenant: executionScope(run.dataset),
          });
          if (queued === null) stillBusy += 1;
        }
      // As for a waiting record: its index job may have read the old pages, so the job is tried again.
      if (stillBusy > 0)
        throw new IndexJobBusy(
          `${stillBusy} record(s) holding the file had an index job still queued or running; tried again`,
        );
    }
    if (busy.length > 0)
      throw new IndexJobBusy(
        `${busy.length} record(s) had an index job still queued or running; tried again`,
      );
  }

  /**
   * A replacement run's first step (ADR 0042, "Conversion"): every record of its dataset whose
   * files have only a text-layer conversion waits on Docling, and every record with a Docling
   * conversion cut short waits on the text layer first (issue 749), with its convert jobs sent for
   * the night window at the lowest priority. Records are read in pages of 500, by record number.
   */
  const replace = admittedWork(
    knowledgeReplaceQueue,
    async ({ job, run, cancelled }) => {
      deps.bound?.();
      const conversions = deps.conversions;
      if (!conversions || !deps.docling) return;
      const { generation } = await datasetOf(deps, run, job.signal);
      const startAfter = heavyWorkStart(deps.heavy.window(), deps.heavy.now?.() ?? new Date());
      const timing = { priority: convertPriority.replacement, startAfter };
      /** Every record `select` names, page by page, waits on each of its files' conversion. */
      const waitAll = async (
        select: StoredConversions['replaceable'],
        converterFor: (sha256: string) => Promise<string>,
      ): Promise<boolean> => {
        let after = '0';
        for (;;) {
          if (await cancelled()) return false;
          const page = await select(run.dataset, run.pipeline, acceptedConverters, after, 500);
          const last = page.at(-1);
          if (!last) return true;
          for (const { record, files } of page) {
            const waiter = {
              dataset: run.dataset,
              record,
              generation,
              run: run.id,
              tenant: job.data.tenant,
            };
            for (const file of files)
              await waitOn(
                conversions,
                file.sha256,
                waiter,
                undefined,
                timing,
                await converterFor(file.sha256),
              );
          }
          after = last.record;
        }
      };
      // Short files first, so their quick text-layer jobs go before the Docling jobs (issue 749).
      const shortTo = async (sha256: string) =>
        (await conversions.find(sha256, textLayerOnly)) ? doclingIdentity.name : textLayer.name;
      // Pages are read here once, never in the reconciler (issue 749).
      await conversions.measure();
      const short: StoredConversions['replaceable'] = (...args) =>
        conversions.short(...args, doclingKey);
      if (!(await waitAll(short, shortTo))) return;
      await waitAll(conversions.replaceable.bind(conversions), async () => doclingIdentity.name);
    },
    deps.admission,
  );

  return {
    platform: [ingest as QueueWork, push as QueueWork],
    knowledge: [
      { ...documentWork(knowledgeIndexQueue), options: documentOptions } as QueueWork,
      ...(deps.conversions
        ? [
            { ...convert, options: { concurrency: deps.convertConcurrency ?? 2 } } as QueueWork,
            replace as QueueWork,
          ]
        : []),
      ...(deps.conversions && deps.nativeOutputs?.files && deps.nativeOutputs.read
        ? [
            seedWork({
              conversions: deps.conversions,
              outputs: deps.nativeOutputs as Required<
                NonNullable<KnowledgeHandlerDeps['nativeOutputs']>
              >,
              sendIndex,
              ...(deps.log ? { log: deps.log } : {}),
              ...(deps.bound ? { bound: deps.bound } : {}),
            }),
          ]
        : []),
      ...(deps.conversions && deps.nativeOutputs?.read && deps.pdfLayout && deps.rederive
        ? [
            rederiveWork({
              conversions: deps.conversions,
              outputs: { read: deps.nativeOutputs.read },
              ...deps.rederive,
              pdfLayout: deps.pdfLayout,
              sendIndex,
              queue: deps.knowledge,
              heavy: deps.heavy,
              ...(deps.log ? { log: deps.log } : {}),
              ...(deps.bound ? { bound: deps.bound } : {}),
            }),
          ]
        : []),
    ],
    heavy: [{ ...documentWork(knowledgeFillQueue), options: documentOptions } as QueueWork],
  };
};

export interface ReplacementDeps {
  conversions: Pick<StoredConversions, 'replaceable' | 'short' | 'unmeasured'>;
  /** The platform server's run records, as the worker starts a replacement run there. */
  runs: {
    startReplacement(
      sender: IngestionExecution,
      id: string,
      at: string,
    ): Promise<IngestionExecution | undefined>;
  };
  /** The knowledge server's queue, where the replacement run's first job goes. */
  knowledge: Pick<JobQueue, 'send'>;
  /** In lockdown, only a run whose admission still holds as it ends hands it on (ADR 0033). */
  lockdown: boolean;
  now?: () => Date;
}

/**
 * Sends the replacement run of a run that ended with text-layer files or short Docling files
 * (ADR 0042, "Conversion"; issue 749), when the worker has a Docling server: one at a time per
 * pipeline, with the sender's admission. A cancelled run, a copy, a push run and a replacement run
 * itself send none.
 */
export const replacementRuns =
  (deps: ReplacementDeps) =>
  async (ended: IngestionExecution): Promise<IngestionExecution | undefined> => {
    if (
      ended.replaces ||
      ended.push ||
      // A removal run has nothing left to convert.
      ended.removes ||
      ended.status === 'cancelled' ||
      ended.pipeline === copyOwner
    )
      return;
    const now = deps.now?.() ?? new Date();
    if (deps.lockdown && admissionRefusal(ended, now, true)) return;
    const left = async (select: StoredConversions['replaceable']) =>
      (await select(ended.dataset, ended.pipeline, acceptedConverters, '0', 1)).length > 0;
    // Text-layer files, unmeasured conversions, or short Docling files (issue 749).
    if (
      !(await left(deps.conversions.replaceable.bind(deps.conversions))) &&
      !(await deps.conversions.unmeasured()) &&
      !(await left((...args) => deps.conversions.short(...args, doclingKey)))
    )
      return;
    const at = now.toISOString();
    const started = await deps.runs.startReplacement(ended, randomUUID(), at);
    if (!started) return;
    await deps.knowledge.send(
      knowledgeReplaceQueue,
      { run: started.id, tenant: executionScope(started.dataset) },
      { key: started.id },
    );
    return started;
  };
