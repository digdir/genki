import { isDeepStrictEqual } from 'node:util';
import type { Principal, Usage } from '@genai/contracts';
import {
  defaultStrategy,
  cellarNarrowing,
  cellarOnKnowledgeOnly,
  FailureBudgetExceeded,
  stortingetOnKnowledgeOnly,
  chunkStrategyKinds,
  isPartsStrategy,
  knowledgeSourceRefusal,
  kudosNarrowing,
  listingErrorMessage,
  partsChunkingRefusal,
  pipelineSpec,
  type PipelineSpec,
  type SkipReason,
  type SkippedDocument,
  type SourceEstimate,
  type SourcePreview,
  type SourcePreviewSpec,
} from '@genai/ingest';
import { admissionRunsOutAt, nextRun, parseCron } from '@genai/jobs';
import { z } from 'zod';
import {
  appendVersion,
  platformScope,
  serialized,
  VersionConflict,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';

export {
  pipelineSpec,
  unboundedKudos,
  unboundedKudosMessage,
  type PipelineSpec,
  type SourceEstimate,
} from '@genai/ingest';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const scheduleCron = { daily: '0 3 * * *', weekly: '0 3 * * 1' } as const;

export interface Pipeline {
  dataset: string;
  id: string;
  version: number;
  spec: PipelineSpec;
  by: string;
  at: string;
  reason: string;
}

export type PipelineVersion = Pipeline & { deleted: boolean };

export interface IngestionTarget {
  dataset: string;
  endpoint: string;
  collections: Record<string, string>;
}

export interface IngestionJob {
  execution: string;
  pipeline: Pipeline;
  target: IngestionTarget;
  tenant?: string;
  admitted?: boolean;
}

export interface IngestionReport {
  stored: number;
  skipped: number;
  skippedDocuments?: SkippedDocument[];
  failed: string[];
  /** Documents whose jobs ended as dead letters, for a run that runs as jobs. */
  failedDocuments?: number;
  /** For a run on the knowledge database: what its listing found against its pipeline's records. */
  new?: number;
  changed?: number;
  deleted?: number;
  unchanged?: number;
  /** Changed records an inexact listing kept as they were (issue 1656). */
  held?: number;
  /** Documents the run sends index jobs for; left out by a run from before issue 592. */
  sent?: number;
  /** Crawled pages an index job re-checked, and deleted documents it removed: done (issue 592). */
  checked?: number;
  removed?: number;
  /** Whether the listing passed every check exactly, or only within its source's cap (issue 1656). */
  listing?: 'exact' | 'inexact';
  /** Set when the build that attaches the run's standalone generation went as a `knowledge.build` job. */
  buildSent?: number;
  generation?: string;
  promoted?: boolean;
  previous?: string;
  usage?: Record<string, Usage>;
  /** Source-specific facts, such as how many rows a Parquet lookup matched. */
  source?: Record<string, unknown>;
  /** A push run that sent no job: the queued push of the same file, in this earlier run, reads it. */
  joined?: string;
}

export interface IngestionBackend {
  readonly name: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  /** The reason the backend cannot write this dataset, or undefined when it can. */
  unavailableFor?(target: IngestionTarget, pipeline?: Pipeline): string | undefined;
  run(job: IngestionJob, signal: AbortSignal): Promise<IngestionReport>;
  estimate?(pipeline: Pipeline): Promise<SourceEstimate | undefined>;
  /** Reads a file source's columns and first rows before a pipeline is saved, or undefined when off (issue 1441). */
  preview?(
    source: SourcePreviewSpec,
    scope: { tenant: string; dataset: string },
    rows: number,
    signal: AbortSignal,
  ): Promise<SourcePreview | undefined>;
}

export interface BackendStatus {
  name: string;
  available: boolean;
  reason?: string;
}

const knowledgePhrasesMessage =
  'search phrases cannot fill a dataset on the knowledge database until the ingestion setup holds them';

export class IngestionUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestionUnavailable';
  }
}

export const pendingWriteKeyReason =
  'Real ingestion is pending a search write key and a decision by the platform owner.';

export const pendingIngestionBackend = (): IngestionBackend => ({
  name: 'pending',
  available: false,
  unavailableReason: pendingWriteKeyReason,
  run: async () => {
    throw new IngestionUnavailable(pendingWriteKeyReason);
  },
});

export interface FakeDocument {
  key: string;
  text: string;
  skip?: SkipReason;
}

export class InMemoryIngestionBackend implements IngestionBackend {
  readonly name = 'memory';
  readonly available = true;
  readonly indexes = new Map<string, Map<string, Record<string, unknown>>>();
  readonly jobs: IngestionJob[] = [];

  constructor(private readonly documents: (job: IngestionJob) => FakeDocument[] = () => []) {}

  async run(job: IngestionJob, signal: AbortSignal): Promise<IngestionReport> {
    this.jobs.push(structuredClone(job));
    const { chunking } = job.pipeline.spec;
    const chunks = job.target.collections.chunks ?? `${job.target.dataset}-chunks`;
    const index = this.indexes.get(chunks) ?? new Map<string, Record<string, unknown>>();
    this.indexes.set(chunks, index);
    const report: IngestionReport = { stored: 0, skipped: 0, failed: [] };
    for (const document of this.documents(job)) {
      if (signal.aborted) throw new Error('the ingestion was cancelled');
      const reason = document.skip ?? (document.text.trim() === '' ? 'no_text' : undefined);
      if (reason) {
        report.skipped += 1;
        report.skippedDocuments = [
          ...(report.skippedDocuments ?? []),
          { document: document.key, reason },
        ];
        continue;
      }
      if (document.text.length < chunking.minimumLength) {
        report.skipped += 1;
        continue;
      }
      const size = chunking.maximumLength;
      for (let at = 0, n = 0; at < document.text.length; at += size, n += 1)
        index.set(`${document.key}#${n}`, {
          chunk_id: `${document.key}#${n}`,
          doc_num: document.key,
          chunk_index: n,
          content_markdown: document.text.slice(at, at + size),
        });
      report.stored += 1;
    }
    return report;
  }
}

export type ExecutionStatus =
  'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export interface Execution {
  id: string;
  dataset: string;
  pipeline: string;
  pipelineVersion: number;
  backend: string;
  status: ExecutionStatus;
  startedBy: string;
  startedAt: string;
  endedAt?: string;
  report?: IngestionReport;
  error?: string;
  cancelledBy?: string;
  /** Runs as knowledge jobs and ends with them, so the check for stopped runs leaves it alone. */
  runsAsJobs?: boolean;
  /** When the API admitted the run; only the API sets it (ADR 0042, "Jobs"). */
  admittedAt?: string;
  /** In lockdown, when an open run's admission runs out and its jobs stop (ADR 0033). */
  admissionRunsOutAt?: string;
  cancelRequestedAt?: string;
  /** The generation a run of an engine switch writes into, and that switch (ADR 0025). */
  generation?: string;
  engineSwitch?: string;
  /**
   * A replacement run, by the run that sent it (ADR 0042, "Conversion"): it converts text-layer
   * files again for weeks of nights, so it holds nothing a person waits on, and in lockdown its
   * admission lasts until its files are converted.
   */
  replaces?: string;
  /**
   * A push run (issue 250): the documents of one upload request or file delete, written beside the
   * pipeline's open run. It is not that open run, and is not the dataset's latest run.
   */
  push?: true;
  /** When and by whom a run its change brake stopped was approved (ADR 0042). */
  approvedAt?: string;
  approvedBy?: string;
  /** The removal run of a deleted pipeline: it lists nothing and deletes the pipeline's documents. */
  removes?: true;
}

export type JobRunResult =
  { ok: true; value: Execution } | { ok: false; message: string; conflict?: boolean };

/**
 * Records of runs that run as jobs (ADR 0042): a run and its ingest job commit together, one run
 * per pipeline is open and at most one waits as `queued`.
 */
export interface JobRunStore {
  start(input: {
    id: string;
    dataset: string;
    pipeline: string;
    pipelineVersion: number;
    backend: string;
    startedBy: string;
    startedAt: string;
    admittedAt: string;
    generation?: string;
    engineSwitch?: string;
    /** The removal run of a deleted pipeline; it cancels the pipeline's waiting runs. */
    removes?: true;
  }): Promise<JobRunResult>;
  cancel(input: {
    dataset: string;
    execution: string;
    by: string;
    at: string;
  }): Promise<Execution | undefined>;
  redrive(input: {
    dataset: string;
    pipeline: string;
    execution: string;
    by: string;
    reason: string;
    at: string;
  }): Promise<JobRunResult>;
  /** Admits a queued or running run again from `at`; its jobs stay as they are (ADR 0033). */
  readmit(input: {
    dataset: string;
    pipeline?: string;
    execution: string;
    at: string;
  }): Promise<JobRunResult>;
  /** Approves a run its change brake stopped, which lists again, admitted from `at` (ADR 0042). */
  approve(input: {
    dataset: string;
    pipeline: string;
    execution: string;
    by: string;
    at: string;
  }): Promise<JobRunResult>;
  /**
   * Starts a push run with a `knowledge.push-2` job per document, in one transaction (issue 250).
   * `joined` names the earlier push run whose queued jobs push every document of this one, which
   * then ended at once; `missing` says the push queue does not exist yet.
   */
  push?(input: {
    id: string;
    dataset: string;
    pipeline: string;
    pipelineVersion: number;
    backend: string;
    startedBy: string;
    startedAt: string;
    admittedAt: string;
    records: string[];
  }): Promise<
    | { ok: true; value: Execution; joined?: string }
    // `removed`: its pipeline has been deleted since it was read.
    | { ok: false; message: string; missing?: true; removed?: true }
  >;
}

/** What starting a push gives: the run to watch, which is an earlier one when this one joined it. */
export interface PushStarted {
  run?: string;
}

export type PushPreparation =
  | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  /** Without `push`, the dataset takes no pushes: its files are only stored. */
  | { ok: true; push?: (records: string[]) => Promise<PushStarted> };

export interface JobRuns {
  /** The datasets whose runs are jobs; #139 sets it to the datasets on `connection: knowledge`. */
  runsAsJobs(dataset: string): boolean;
  runs: JobRunStore;
  /**
   * Sends a `knowledge.drop` job: one generation on the knowledge server (ADR 0025), or a whole
   * dataset whose deletion has committed (issue 250).
   */
  drop?(input: { tenant: string; dataset: string; generation?: string }): Promise<void>;
  /** Sends a `knowledge.fields` job: new fields on a dataset's stored documents (ADR 0042). */
  refreshFields?(input: { tenant: string; dataset: string; fill: string }): Promise<void>;
}

export interface ExecutionStore {
  save(execution: Execution): Promise<void>;
  get(id: string): Promise<Execution | undefined>;
  list(dataset: string, pipeline: string): Promise<Execution[]>;
  beat(execution: Execution, at: string): Promise<void>;
  failStale(input: {
    heartbeatBefore: string;
    except: string[];
    endedAt: string;
    error: string;
  }): Promise<number>;
}

export class InMemoryExecutionStore implements ExecutionStore {
  readonly #executions = new Map<string, Execution>();
  readonly #heartbeats = new Map<string, string>();

  async save(execution: Execution) {
    this.#executions.set(execution.id, structuredClone(execution));
  }

  async get(id: string) {
    const found = this.#executions.get(id);
    return found && structuredClone(found);
  }

  async list(dataset: string, pipeline: string) {
    return [...this.#executions.values()]
      .filter((e) => e.dataset === dataset && e.pipeline === pipeline)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((e) => structuredClone(e));
  }

  async beat(execution: Execution, at: string) {
    if (this.#executions.get(execution.id)?.status === 'running')
      this.#heartbeats.set(execution.id, at);
  }

  async failStale(input: {
    heartbeatBefore: string;
    except: string[];
    endedAt: string;
    error: string;
  }) {
    const stale = [...this.#executions.values()].filter(
      (e) =>
        e.status === 'running' &&
        !e.runsAsJobs &&
        (this.#heartbeats.get(e.id) ?? e.startedAt) < input.heartbeatBefore &&
        !input.except.includes(e.id),
    );
    for (const e of stale)
      this.#executions.set(e.id, {
        ...e,
        status: 'failed',
        endedAt: input.endedAt,
        error: input.error,
      });
    return stale.length;
  }
}

export type PipelineResult =
  | { ok: true; value: Pipeline }
  | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean };

const kind = 'ingestion-pipeline';

/** Why a saved pipeline on the knowledge database keeps its chunking (issue 139). */
export const chunkingLockMessage =
  "chunking changes through a new generation, which is not built yet; the dataset's generation keeps the chunking it was filled with";
/** Why a pipeline that is off starts no run; the pipelines list says it before anyone asks (issue 1436). */
export const pipelineOffMessage = 'the pipeline is turned off';
const scheduleKind = 'ingestion-schedule';
const deleteHoldKind = 'dataset-delete';
const scheduleActor = 'platform:ingestion-schedule';

const toPipeline = (entry: ConfigEntry<unknown>): Pipeline => {
  const split = entry.id.lastIndexOf('#');
  return {
    dataset: entry.id.slice(0, split),
    id: entry.id.slice(split + 1),
    version: entry.version,
    spec: entry.spec as PipelineSpec,
    by: entry.by,
    at: entry.at,
    reason: entry.reason,
  };
};

export const ingestionLockedMessage =
  'the environment is locked: only clients from the configuration may run ingestion here';

export const runLockedMessage = (dataset: string, execution: string) =>
  `the dataset ${dataset} is already being ingested by run ${execution}; wait for it to finish or cancel it`;

export const staleRunMessage = 'the platform restarted while the run was going';

export const switchHoldMessage = (dataset: string, engineSwitch: string) =>
  `the dataset ${dataset} is being switched to another search engine (${engineSwitch}); its pipelines run again once the switch is ready, active or ended`;

export const removalHoldMessage = (dataset: string, pipeline: string, execution: string) =>
  `the documents of the deleted pipeline ${pipeline} are being removed from ${dataset}; approve or cancel its run ${execution} first`;

export const approveDeletedMessage =
  'the pipeline is deleted, so its run cannot be approved; cancel the run instead';

export const approveRemovalMessage =
  'the pipeline exists, so the run that removes its documents cannot be approved; cancel the run instead';

export const approveChangedMessage =
  'the pipeline reads another source than when the run started, so its run cannot be approved; cancel it and start a new one';

export const sendBackDeletedMessage =
  'the pipeline is deleted, so its run cannot be sent back: it would list its documents again';

export const sendBackRemovalMessage =
  'the pipeline exists, so the run that removes its documents cannot be sent back';

export const deleteHoldMessage = (dataset: string) =>
  `the dataset ${dataset} is being deleted; its pipelines do not run`;

const runHeartbeatMs = 30_000;

const staleRunAfterMs = 2 * 60_000;

export const writerLockKeys = (target: IngestionTarget) => [
  `dataset:${target.dataset}`,
  ...Object.values(target.collections).map((c) => `collection:${target.endpoint}/${c}`),
];

const aborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }),
  );

interface RunningExecution {
  execution: Execution;
  controller: AbortController;
  keys: string[];
  cancelledBy?: string;
}

/** The thrown error is for the log alone: its message can name a connection, a host or a user. */
type FinishedListener = (execution: Execution, error?: unknown) => void;

/** A failed in-API run's error, shown to the organisation; a spent budget's text is only a count. */
const runError = (error: unknown) =>
  error instanceof FailureBudgetExceeded ? error.message : listingErrorMessage(error);

export class IngestionService {
  readonly #serial = serialized();
  readonly #finished = new Set<FinishedListener>();
  readonly #running = new Map<string, RunningExecution>();
  #held: (dataset: string) => Promise<string | undefined> = async () => undefined;
  #sendBackRefused: (run: Execution) => Promise<string | undefined> = async () => undefined;

  constructor(
    private readonly options: {
      store: ConfigEntryStore;
      executions: ExecutionStore;
      backend: IngestionBackend;
      now?: () => Date;
      newId?: () => string;
      admits?: (principal: Principal | undefined) => boolean;
      jobs?: JobRuns;
      onRefused?: (message: string) => void;
      onError?: (message: string) => void;
    },
  ) {}

  /** An engine switch refuses sending back a run that wrote to a generation it discarded (issue 598). */
  refuseSendBackWith(refused: (run: Execution) => Promise<string | undefined>) {
    this.#sendBackRefused = refused;
  }

  /** An open engine switch holds every pipeline of its dataset while its own runs are open (ADR 0042). */
  holdWith(held: (dataset: string) => Promise<string | undefined>) {
    this.#held = held;
  }

  /** Records a delete in progress where every replica sees it; new runs are refused until it is released or stale. */
  async hold(
    dataset: string,
    by: string,
    reason: string,
  ): Promise<(() => Promise<void>) | undefined> {
    if (await this.#deleting(dataset)) return undefined;
    let chain: Promise<unknown> = Promise.resolve();
    const write = (deleted: boolean) =>
      (chain = chain.then(() =>
        appendVersion(this.options.store, {
          kind: deleteHoldKind,
          scope: platformScope,
          id: dataset,
          spec: { dataset },
          deleted,
          by,
          reason,
          at: this.#now(),
        }),
      ));
    await write(false);
    const beat = setInterval(() => void write(false).catch(() => undefined), runHeartbeatMs);
    beat.unref?.();
    return async () => {
      clearInterval(beat);
      await write(true);
    };
  }

  async #deleting(dataset: string) {
    const entry = (await this.options.store.history(deleteHoldKind, platformScope, dataset)).at(-1);
    return (
      entry !== undefined &&
      !entry.deleted &&
      Date.parse(entry.at) > Date.parse(this.#now()) - staleRunAfterMs
    );
  }

  /**
   * Starts a run of an engine switch: as jobs, into the switch's generation, admitted here like any
   * run and never held by the switch itself (ADR 0025).
   */
  async startSwitchRun(input: {
    pipeline: Pipeline;
    generation: string;
    engineSwitch: string;
    by: string;
    principal?: Principal;
  }): Promise<JobRunResult> {
    // A switch's runs are admitted like any run: in lockdown only a configured key starts them.
    if (this.options.admits && !this.options.admits(input.principal)) {
      this.options.onRefused?.(
        `${ingestionLockedMessage}; a run of engine switch ${input.engineSwitch} by ${input.by} did not start`,
      );
      return { ok: false, message: ingestionLockedMessage };
    }
    if (await this.#deleting(input.pipeline.dataset))
      return { ok: false, message: deleteHoldMessage(input.pipeline.dataset) };
    const jobs = this.options.jobs;
    if (!jobs) return { ok: false, message: 'runs on the knowledge database need the job queue' };
    const now = this.#now();
    return jobs.runs.start({
      id: this.options.newId?.() ?? crypto.randomUUID(),
      dataset: input.pipeline.dataset,
      pipeline: input.pipeline.id,
      pipelineVersion: input.pipeline.version,
      backend: 'knowledge-jobs',
      startedBy: input.by,
      startedAt: now,
      admittedAt: now,
      generation: input.generation,
      engineSwitch: input.engineSwitch,
    });
  }

  /** Sends the `knowledge.drop` job that removes one generation from the knowledge server. */
  async dropGeneration(input: { tenant: string; dataset: string; generation: string }) {
    const drop = this.options.jobs?.drop;
    if (!drop)
      throw new Error('dropping a generation on the knowledge database needs the job queue');
    await drop(input);
  }

  /**
   * Sends the `knowledge.drop` job that removes a deleted dataset from the knowledge server (issue
   * 250), with the organisation of its catalog scope. Without the job queue nothing is sent; the
   * dataset's id stays held.
   */
  async dropDataset(input: { scope: string; dataset: string }) {
    await this.options.jobs?.drop?.({ tenant: input.scope, dataset: input.dataset });
  }

  /**
   * The dataset's queued, running or waiting runs, deleted pipelines' included. A replacement run
   * is left out: it converts in the background for weeks, and a delete or a field refresh does not
   * wait for it.
   */
  async openRuns(scope: string, dataset: string) {
    const open = new Set(['queued', 'running', 'waiting']);
    const runs = this.running(dataset).map((r) => r.id);
    for (const pipeline of await this.pipelineIdsEver(scope, dataset))
      for (const run of await this.executions(dataset, pipeline))
        if (open.has(run.status) && !run.replaces) runs.push(run.id);
    return [...new Set(runs)];
  }

  /** Sends the `knowledge.fields` job that writes new fields on a dataset's stored documents. */
  async refreshFields(input: { tenant: string; dataset: string; fill: string }) {
    const send = this.options.jobs?.refreshFields;
    if (!send) throw new Error('refreshing fields on the knowledge database needs the job queue');
    await send(input);
  }

  execution(id: string) {
    return this.options.executions.get(id);
  }

  get backend() {
    return {
      name: this.options.backend.name,
      available: this.options.backend.available,
      ...(this.options.backend.unavailableReason
        ? { reason: this.options.backend.unavailableReason }
        : {}),
    };
  }

  availability(target: IngestionTarget, pipeline?: Pipeline): BackendStatus {
    const backend = this.options.backend;
    // The worker writes a dataset on the knowledge database, as jobs: the API only starts the run.
    if (this.options.jobs?.runsAsJobs(target.dataset))
      return { name: 'knowledge-jobs', available: true };
    const reason = backend.available
      ? backend.unavailableFor?.(target, pipeline)
      : (backend.unavailableReason ?? 'ingestion is not available');
    return { name: backend.name, available: reason === undefined, ...(reason ? { reason } : {}) };
  }

  async failStaleRuns(): Promise<number> {
    const now = this.options.now?.() ?? new Date();
    return this.options.executions.failStale({
      heartbeatBefore: new Date(now.getTime() - staleRunAfterMs).toISOString(),
      except: [...this.#running.keys()],
      endedAt: now.toISOString(),
      error: staleRunMessage,
    });
  }

  #now() {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  async list(scope: string, dataset: string): Promise<Pipeline[]> {
    return (await this.options.store.latest({ kind, scope }))
      .filter((e) => !e.deleted && e.id.startsWith(`${dataset}#`))
      .map(toPipeline)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** A dataset's default strategy, parts kinds and locked pipelines, deleted ones too (issue 1276). */
  async chunking(scope: string, dataset: string) {
    const onKnowledge = this.options.jobs?.runsAsJobs(dataset) ?? false;
    const refused = partsChunkingRefusal(
      { chunking: pipelineSpec.shape.chunking.parse({ strategy: defaultStrategy(true) }) },
      onKnowledge,
    );
    const kinds = Object.keys(chunkStrategyKinds).filter((k) => isPartsStrategy({ kind: k }));
    return {
      default: defaultStrategy(onKnowledge),
      parts: refused
        ? { available: false, reason: refused.message, kinds }
        : { available: true, kinds },
      locked: Object.fromEntries(
        onKnowledge
          ? (await this.pipelineIdsEver(scope, dataset)).map((id) => [id, chunkingLockMessage])
          : [],
      ) as Record<string, string>,
    };
  }

  /** The run settings a run on this dataset's engine reads, and why not (issue 1439). */
  runSettings(target: IngestionTarget) {
    const { available } = this.availability(target);
    const phrases = this.options.jobs?.runsAsJobs(target.dataset)
      ? { available: false, reason: knowledgePhrasesMessage }
      : { available };
    return { maxDocumentFailures: { available }, phrases };
  }

  async pipelineIdsEver(scope: string, dataset: string): Promise<string[]> {
    return (await this.options.store.latest({ kind, scope }))
      .filter((e) => e.id.startsWith(`${dataset}#`))
      .map((e) => e.id.slice(dataset.length + 1));
  }

  async get(scope: string, dataset: string, id: string): Promise<Pipeline | undefined> {
    const latest = (await this.options.store.history(kind, scope, `${dataset}#${id}`)).at(-1);
    return latest && !latest.deleted ? toPipeline(latest) : undefined;
  }

  async versions(scope: string, dataset: string, id: string): Promise<PipelineVersion[]> {
    return (await this.options.store.history(kind, scope, `${dataset}#${id}`)).map((entry) => ({
      ...toPipeline(entry),
      deleted: entry.deleted,
    }));
  }

  async save(input: {
    scope: string;
    dataset: string;
    id: string;
    spec: unknown;
    by: string;
    reason: string;
    ifVersion?: number;
    /** An engine switch's rebuild or roll back: the chunking follows the generation (issue 1237). */
    rechunk?: true;
  }): Promise<PipelineResult> {
    return this.#serial(async () => {
      if (!slug.safeParse(input.id).success)
        return { ok: false, errors: [{ path: 'id', message: 'not a valid id' }] };
      const parsed = pipelineSpec.safeParse(await this.#withStrategy(input));
      if (!parsed.success)
        return {
          ok: false,
          errors: parsed.error.issues.map((i) => ({
            path: ['spec', ...i.path.map(String)].join('.'),
            message: i.message,
          })),
        };
      const onKnowledge = this.options.jobs?.runsAsJobs(input.dataset) ?? false;
      const refused =
        partsChunkingRefusal(parsed.data, onKnowledge) ??
        (parsed.data.source.kind === 'cellar' && !onKnowledge
          ? { path: 'spec.source.kind', message: cellarOnKnowledgeOnly }
          : undefined) ??
        (parsed.data.source.kind === 'stortinget' && !onKnowledge
          ? { path: 'spec.source.kind', message: stortingetOnKnowledgeOnly }
          : undefined) ??
        (await this.#narrowing(input, parsed.data)) ??
        (this.options.jobs?.runsAsJobs(input.dataset)
          ? await this.#knowledgeRefusal(input, parsed.data, input.rechunk === true)
          : undefined);
      if (refused) return { ok: false, errors: [refused] };
      try {
        const saved = await appendVersion(this.options.store, {
          kind,
          scope: input.scope,
          id: `${input.dataset}#${input.id}`,
          spec: parsed.data,
          deleted: false,
          by: input.by,
          reason: input.reason,
          at: this.#now(),
          ...(input.ifVersion !== undefined ? { ifVersion: input.ifVersion } : {}),
        });
        return { ok: true, value: toPipeline(saved) };
      } catch (error) {
        if (error instanceof VersionConflict)
          return {
            ok: false,
            conflict: true,
            errors: [{ path: 'if-match', message: error.message }],
          };
        throw error;
      }
    });
  }

  /**
   * A spec that names no chunking strategy takes the one its pipeline was saved with, so a saved
   * pipeline keeps chunking as before; a new pipeline takes the default of its dataset's engine
   * (issue 1275). The strategy is stored with the spec, so a later default never reaches it.
   */
  async #withStrategy(input: { scope: string; dataset: string; id: string; spec: unknown }) {
    const spec = input.spec;
    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return spec;
    // Only a chunking left out takes a strategy: a null one is the schema's to refuse.
    const given = (spec as { chunking?: unknown }).chunking;
    const chunking = given === undefined ? {} : given;
    if (typeof chunking !== 'object' || chunking === null || Array.isArray(chunking)) return spec;
    if ((chunking as { strategy?: unknown }).strategy !== undefined) return spec;
    const previous = (
      await this.options.store.history(kind, input.scope, `${input.dataset}#${input.id}`)
    ).at(-1);
    const before = previous ? pipelineSpec.safeParse(previous.spec) : undefined;
    const strategy = before?.success
      ? before.data.chunking.strategy
      : defaultStrategy(this.options.jobs?.runsAsJobs(input.dataset) ?? false);
    return { ...spec, chunking: { ...chunking, strategy } };
  }

  /**
   * A Kudos or CELLAR slice only grows, whatever engine its dataset is on: an engine switch fills
   * the knowledge database while the dataset is still on its old engine, and two complete listings
   * delete what a narrower slice leaves out. Compared with the last version of the same kind saved,
   * deleted or not, so a change to another kind and back narrows nothing either.
   */
  async #narrowing(
    input: { scope: string; dataset: string; id: string },
    spec: PipelineSpec,
  ): Promise<{ path: string; message: string } | undefined> {
    if (spec.source.kind !== 'kudos' && spec.source.kind !== 'cellar') return undefined;
    const sourceKind = spec.source.kind;
    const before = (
      await this.options.store.history(kind, input.scope, `${input.dataset}#${input.id}`)
    )
      .map((version) => pipelineSpec.safeParse(version.spec))
      .findLast((parsed) => parsed.success && parsed.data.source.kind === sourceKind);
    if (!before?.success) return undefined;
    if (spec.source.kind === 'kudos')
      return before.data.source.kind === 'kudos'
        ? kudosNarrowing(before.data.source, spec.source)
        : undefined;
    return before.data.source.kind === 'cellar'
      ? cellarNarrowing(before.data.source, spec.source)
      : undefined;
  }

  /**
   * What a dataset on the knowledge database does not take yet (issue 139): a second pipeline, until
   * co-owners are built; search phrases, until recipes hold them; a source kind no dataset there
   * needs yet; and a changed chunking, which its generation keeps from its first run.
   */
  async #knowledgeRefusal(
    input: { scope: string; dataset: string; id: string },
    spec: PipelineSpec,
    rechunk = false,
  ): Promise<{ path: string; message: string } | undefined> {
    const source = knowledgeSourceRefusal(spec.source.kind);
    if (source) return { path: 'spec.source.kind', message: source };
    if (spec.phrases)
      return {
        path: 'spec.phrases',
        message: knowledgePhrasesMessage,
      };
    const others = (await this.options.store.latest({ kind, scope: input.scope })).filter(
      (e) =>
        !e.deleted &&
        e.id.startsWith(`${input.dataset}#`) &&
        e.id !== `${input.dataset}#${input.id}`,
    );
    if (others.length > 0)
      return {
        path: 'id',
        message: `a dataset on the knowledge database is filled by one pipeline until co-owners are built; it has ${others
          .map((e) => e.id.slice(input.dataset.length + 1))
          .join(', ')}`,
      };
    const removing = await this.#removal(input.scope, input.dataset);
    if (removing)
      return {
        path: 'id',
        message: removalHoldMessage(input.dataset, removing.pipeline, removing.id),
      };
    // The last version saved, deleted or not: the generation keeps the chunking of the pipeline's first run.
    const previous = (
      await this.options.store.history(kind, input.scope, `${input.dataset}#${input.id}`)
    ).at(-1);
    const before = previous ? pipelineSpec.safeParse(previous.spec) : undefined;
    if (
      !rechunk &&
      before?.success &&
      JSON.stringify(before.data.chunking) !== JSON.stringify(spec.chunking)
    )
      return {
        path: 'spec.chunking',
        message: chunkingLockMessage,
      };
    return undefined;
  }

  /** The dataset's open removal run: until it ends, its documents are still the deleted pipeline's. */
  async #removal(scope: string, dataset: string) {
    const open = new Set(['queued', 'running', 'waiting']);
    for (const pipeline of await this.pipelineIdsEver(scope, dataset)) {
      const run = (await this.executions(dataset, pipeline)).find(
        (r) => r.removes && open.has(r.status),
      );
      if (run) return run;
    }
    return undefined;
  }

  /** Deletes a pipeline and, on the knowledge database, starts the run that removes its documents (ADR 0042). */
  async removeWithDocuments(input: {
    scope: string;
    dataset: string;
    id: string;
    by: string;
    reason: string;
    principal?: Principal;
  }): Promise<
    | { ok: true; value: Pipeline; run?: Execution }
    | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  > {
    const jobs = this.options.jobs;
    // Also a dataset being filled into the knowledge database, whose own engine runs no jobs yet.
    const holder = await this.#held(input.dataset);
    if (holder)
      return {
        ok: false,
        conflict: true,
        errors: [{ path: 'dataset', message: switchHoldMessage(input.dataset, holder) }],
      };
    const current = await this.get(input.scope, input.dataset, input.id);
    if (
      !jobs?.runsAsJobs(input.dataset) ||
      !current ||
      !(await this.executions(input.dataset, input.id)).some((run) => run.runsAsJobs)
    )
      return this.remove(input);
    const refused = await this.#startRefusal(
      input.dataset,
      input.principal,
      `${input.dataset}/${input.id} was not deleted by ${input.by}`,
    );
    if (refused) return refused;
    const now = this.#now();
    // Started first; it names the deleted version, where an old worker finds no source to list.
    const started = await jobs.runs.start({
      id: this.options.newId?.() ?? crypto.randomUUID(),
      dataset: input.dataset,
      pipeline: input.id,
      pipelineVersion: current.version + 1,
      backend: 'knowledge-jobs',
      startedBy: input.by,
      startedAt: now,
      admittedAt: now,
      removes: true,
    });
    if (!started.ok)
      return {
        ok: false,
        ...(started.conflict ? { conflict: true } : {}),
        errors: [{ path: 'pipeline', message: started.message }],
      };
    const cancel = () =>
      jobs.runs.cancel({
        dataset: input.dataset,
        execution: started.value.id,
        by: input.by,
        at: this.#now(),
      });
    try {
      const removed = await this.remove({ ...input, ifVersion: current.version });
      if (removed.ok) return { ...removed, run: started.value };
      await cancel();
      return removed;
    } catch (error) {
      await cancel();
      throw error;
    }
  }

  async remove(input: {
    scope: string;
    dataset: string;
    id: string;
    by: string;
    reason: string;
    ifVersion?: number;
  }): Promise<PipelineResult> {
    return this.#serial(async () => {
      const current = await this.get(input.scope, input.dataset, input.id);
      if (!current)
        return { ok: false, errors: [{ path: 'id', message: `no pipeline ${input.id}` }] };
      try {
        const saved = await appendVersion(this.options.store, {
          kind,
          scope: input.scope,
          id: `${input.dataset}#${input.id}`,
          spec: current.spec,
          deleted: true,
          by: input.by,
          reason: input.reason,
          at: this.#now(),
          ...(input.ifVersion !== undefined ? { ifVersion: input.ifVersion } : {}),
        });
        return { ok: true, value: toPipeline(saved) };
      } catch (error) {
        if (error instanceof VersionConflict)
          return {
            ok: false,
            conflict: true,
            errors: [{ path: 'if-match', message: error.message }],
          };
        throw error;
      }
    });
  }

  #holder(target: IngestionTarget) {
    const keys = new Set(writerLockKeys(target));
    return [...this.#running.values()].find((r) => r.keys.some((k) => keys.has(k)));
  }

  running(dataset: string) {
    return [...this.#running.values()]
      .filter((r) => r.execution.dataset === dataset)
      .map((r) => r.execution);
  }

  /**
   * Why a run may not start now, as a run start refuses: in lockdown without a configured key,
   * while the dataset is being deleted, and while an engine switch holds it.
   */
  async #startRefusal(dataset: string, principal: Principal | undefined, what: string) {
    if (this.options.admits && !this.options.admits(principal)) {
      this.options.onRefused?.(`${ingestionLockedMessage}; ${what}`);
      return {
        ok: false as const,
        errors: [{ path: 'principal', message: ingestionLockedMessage }],
      };
    }
    if (await this.#deleting(dataset))
      return {
        ok: false as const,
        conflict: true,
        errors: [{ path: 'dataset', message: deleteHoldMessage(dataset) }],
      };
    const holder = await this.#held(dataset);
    if (holder)
      return {
        ok: false as const,
        conflict: true,
        errors: [{ path: 'dataset', message: switchHoldMessage(dataset, holder) }],
      };
    return undefined;
  }

  /**
   * Prepares a push of uploaded or deleted files (issue 250), before anything is stored: refused as
   * a run start is; for a dataset on the knowledge database whose upload pipeline has had a full
   * run that succeeded, a `push` that starts one push run for the documents. Any other dataset
   * gets no `push`, and its files are only stored, for a full run to read.
   */
  async preparePush(input: {
    scope: string;
    dataset: string;
    by: string;
    principal?: Principal;
  }): Promise<PushPreparation> {
    const jobs = this.options.jobs;
    const start = jobs?.runs.push?.bind(jobs.runs);
    if (!jobs?.runsAsJobs(input.dataset) || !start) return { ok: true };
    const pipeline = (await this.list(input.scope, input.dataset)).find(
      (p) => p.spec.source.kind === 'upload' && p.spec.enabled,
    );
    if (!pipeline) return { ok: true };
    // A generation is built and attached by its first full run: until one has succeeded, a full
    // run reads the files, so they are searchable once it ends.
    const built = (await this.executions(input.dataset, pipeline.id)).some(
      (run) => run.status === 'succeeded' && !run.push && !run.replaces,
    );
    if (!built) return { ok: true };
    const refused = await this.#startRefusal(
      input.dataset,
      input.principal,
      `a push into ${input.dataset} by ${input.by} did not run`,
    );
    if (refused) return refused;
    return {
      ok: true,
      push: async (records) => {
        const now = this.#now();
        const started = await start({
          id: this.options.newId?.() ?? crypto.randomUUID(),
          dataset: pipeline.dataset,
          pipeline: pipeline.id,
          pipelineVersion: pipeline.version,
          backend: this.options.backend.name,
          startedBy: input.by,
          startedAt: now,
          admittedAt: now,
          records,
        });
        if (started.ok) return { run: started.joined ?? started.value.id };
        if (started.missing || started.removed) return {};
        throw new Error(started.message);
      },
    };
  }

  async execute(input: {
    pipeline: Pipeline;
    target: IngestionTarget;
    by: string;
    tenant?: string;
    principal?: Principal;
  }): Promise<
    | { ok: true; value: Execution; done: Promise<Execution> }
    | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  > {
    const refused = await this.#startRefusal(
      input.pipeline.dataset,
      input.principal,
      `${input.pipeline.dataset}/${input.pipeline.id} by ${input.by} did not run`,
    );
    if (refused) return refused;
    const backend = this.options.backend;
    const status = this.availability(input.target, input.pipeline);
    if (!status.available)
      return {
        ok: false,
        errors: [{ path: 'backend', message: status.reason ?? 'ingestion is not available' }],
      };
    if (!input.pipeline.spec.enabled)
      return { ok: false, errors: [{ path: 'enabled', message: pipelineOffMessage }] };
    const jobs = this.options.jobs;
    if (jobs?.runsAsJobs(input.pipeline.dataset)) {
      const now = this.#now();
      const started = await jobs.runs.start({
        id: this.options.newId?.() ?? crypto.randomUUID(),
        dataset: input.pipeline.dataset,
        pipeline: input.pipeline.id,
        pipelineVersion: input.pipeline.version,
        backend: backend.name,
        startedBy: input.by,
        startedAt: now,
        admittedAt: now,
      });
      if (!started.ok)
        return {
          ok: false,
          ...(started.conflict ? { conflict: true } : {}),
          errors: [{ path: 'pipeline', message: started.message }],
        };
      return { ok: true, value: started.value, done: Promise.resolve(started.value) };
    }
    const locked = this.#holder(input.target);
    if (locked)
      return {
        ok: false,
        conflict: true,
        errors: [
          { path: 'dataset', message: runLockedMessage(input.target.dataset, locked.execution.id) },
        ],
      };
    const execution: Execution = {
      id: this.options.newId?.() ?? crypto.randomUUID(),
      dataset: input.pipeline.dataset,
      pipeline: input.pipeline.id,
      pipelineVersion: input.pipeline.version,
      backend: backend.name,
      status: 'running',
      startedBy: input.by,
      startedAt: this.#now(),
    };
    const controller = new AbortController();
    const running: RunningExecution = {
      execution,
      controller,
      keys: writerLockKeys(input.target),
    };
    this.#running.set(execution.id, running);
    const beat = setInterval(() => {
      void this.options.executions.beat(execution, this.#now()).catch(() => undefined);
    }, runHeartbeatMs);
    beat.unref?.();
    let failure: unknown;
    const done = this.options.executions
      .save(execution)
      .then(() =>
        Promise.race([
          backend.run(
            {
              execution: execution.id,
              pipeline: input.pipeline,
              target: input.target,
              ...(input.tenant ? { tenant: input.tenant } : {}),
              ...(this.options.admits ? { admitted: true } : {}),
            },
            controller.signal,
          ),
          aborted(controller.signal),
        ]),
      )
      .then(
        (report): Execution => ({
          ...execution,
          status: 'succeeded',
          report,
          endedAt: this.#now(),
        }),
        (error: unknown): Execution => {
          if (controller.signal.aborted)
            return {
              ...execution,
              status: 'cancelled',
              endedAt: this.#now(),
              ...(running.cancelledBy ? { cancelledBy: running.cancelledBy } : {}),
            };
          failure = error;
          return { ...execution, status: 'failed', error: runError(error), endedAt: this.#now() };
        },
      )
      .then(async (finished) => {
        try {
          await this.options.executions.save(finished);
        } catch (error) {
          this.options.onError?.(
            `ingestion ${execution.id} ended as ${finished.status} but was not saved: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        } finally {
          clearInterval(beat);
          this.#running.delete(execution.id);
        }
        for (const listener of this.#finished) listener(finished, failure);
        return finished;
      });
    return { ok: true, value: execution, done };
  }

  async cancel(input: {
    dataset: string;
    execution: string;
    by: string;
  }): Promise<
    { ok: true; value: Execution } | { ok: false; errors: { path: string; message: string }[] }
  > {
    const running = this.#running.get(input.execution);
    if (running && running.execution.dataset === input.dataset) {
      running.cancelledBy = input.by;
      running.controller.abort(new Error(`cancelled by ${input.by}`));
      return { ok: true, value: running.execution };
    }
    const marked = this.options.jobs
      ? await this.options.jobs.runs.cancel({ ...input, at: this.#now() })
      : undefined;
    return marked
      ? { ok: true, value: marked }
      : {
          ok: false,
          errors: [{ path: 'execution', message: `no running ingestion ${input.execution}` }],
        };
  }

  /** A deleted pipeline's own run would list its documents back, and a removal would delete a live one's. */
  async #removalRefused(
    input: { scope: string; dataset: string; pipeline: string },
    run: Execution,
  ) {
    // A switch's copy run names a pipeline that was never saved, so it is not a deleted one's.
    const last = (await this.versions(input.scope, input.dataset, input.pipeline)).at(-1);
    if (run.removes) return last?.deleted ? undefined : sendBackRemovalMessage;
    return last?.deleted ? sendBackDeletedMessage : undefined;
  }

  /** Reopens a run that runs as jobs and has the worker send its dead letters back (ADR 0042). */
  async redrive(input: {
    scope: string;
    dataset: string;
    pipeline: string;
    execution: string;
    by: string;
    reason: string;
    principal?: Principal;
  }): Promise<
    | { ok: true; value: Execution }
    | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  > {
    if (this.options.admits && !this.options.admits(input.principal)) {
      this.options.onRefused?.(
        `${ingestionLockedMessage}; sending back ${input.execution} by ${input.by} was refused`,
      );
      return { ok: false, errors: [{ path: 'principal', message: ingestionLockedMessage }] };
    }
    // The store checks the run ran as jobs: a switch's fill does before its dataset moves (issue 598).
    const jobs = this.options.jobs;
    if (!jobs)
      return {
        ok: false,
        errors: [{ path: 'execution', message: 'only a run that runs as jobs can be sent back' }],
      };
    const run = await this.options.executions.get(input.execution);
    const refused =
      run?.dataset === input.dataset && run.pipeline === input.pipeline
        ? ((await this.#sendBackRefused(run)) ?? (await this.#removalRefused(input, run)))
        : undefined;
    if (refused)
      return { ok: false, conflict: true, errors: [{ path: 'execution', message: refused }] };
    const sent = await jobs.runs.redrive({
      dataset: input.dataset,
      pipeline: input.pipeline,
      execution: input.execution,
      by: input.by,
      reason: input.reason,
      at: this.#now(),
    });
    return sent.ok
      ? sent
      : {
          ok: false,
          ...(sent.conflict ? { conflict: true } : {}),
          errors: [{ path: 'execution', message: sent.message }],
        };
  }

  /** Admits a queued or running run that runs as jobs again from now (ADR 0033). */
  async readmit(input: {
    dataset: string;
    pipeline?: string;
    execution: string;
    by: string;
    principal?: Principal;
  }): Promise<
    | { ok: true; value: Execution }
    | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  > {
    if (this.options.admits && !this.options.admits(input.principal)) {
      this.options.onRefused?.(
        `${ingestionLockedMessage}; admitting ${input.execution} again by ${input.by} was refused`,
      );
      return { ok: false, errors: [{ path: 'principal', message: ingestionLockedMessage }] };
    }
    const jobs = this.options.jobs;
    if (!jobs)
      return {
        ok: false,
        errors: [
          { path: 'execution', message: 'only a run that runs as jobs can be admitted again' },
        ],
      };
    const admitted = await jobs.runs.readmit({
      dataset: input.dataset,
      ...(input.pipeline ? { pipeline: input.pipeline } : {}),
      execution: input.execution,
      at: this.#now(),
    });
    return admitted.ok
      ? { ok: true, value: this.admission(admitted.value) }
      : { ok: false, errors: [{ path: 'execution', message: admitted.message }] };
  }

  /** Approves a run its change brake stopped, unless its pipeline has been deleted since (ADR 0042). */
  async approve(input: {
    scope: string;
    dataset: string;
    pipeline: string;
    execution: string;
    by: string;
    principal?: Principal;
  }): Promise<
    | { ok: true; value: Execution }
    | { ok: false; errors: { path: string; message: string }[]; conflict?: boolean }
  > {
    const refused = await this.#startRefusal(
      input.dataset,
      input.principal,
      `approving ${input.execution} by ${input.by} was refused`,
    );
    if (refused) return refused;
    const conflict = (message: string) => ({
      ok: false as const,
      conflict: true,
      errors: [{ path: 'execution', message }],
    });
    const jobs = this.options.jobs;
    if (!jobs) return conflict('runs on the knowledge database need the job queue');
    const run = await this.options.executions.get(input.execution);
    if (run?.dataset === input.dataset && run.pipeline === input.pipeline) {
      const versions = await this.versions(input.scope, input.dataset, input.pipeline);
      const last = versions.at(-1);
      const exists = last !== undefined && !last.deleted;
      if (run.removes ? exists : !exists)
        return conflict(run.removes ? approveRemovalMessage : approveDeletedMessage);
      const listed = versions.find((version) => version.version === run.pipelineVersion);
      if (!run.removes && listed && !isDeepStrictEqual(listed.spec.source, last?.spec.source))
        return conflict(approveChangedMessage);
    }
    const approved = await jobs.runs.approve({
      dataset: input.dataset,
      pipeline: input.pipeline,
      execution: input.execution,
      by: input.by,
      at: this.#now(),
    });
    return approved.ok
      ? { ok: true, value: this.admission(approved.value) }
      : conflict(approved.message);
  }

  /** In lockdown, an open run that runs as jobs, and is not being cancelled, says when its admission runs out (ADR 0033). */
  admission(run: Execution): Execution {
    return this.options.admits &&
      run.admittedAt &&
      !run.replaces &&
      !run.cancelRequestedAt &&
      (run.status === 'queued' || run.status === 'running')
      ? { ...run, admissionRunsOutAt: admissionRunsOutAt(run.admittedAt) }
      : run;
  }

  /** Calls the listener as each in-API run ends, with what a failed one threw. */
  onFinished(listener: FinishedListener) {
    this.#finished.add(listener);
    return () => {
      this.#finished.delete(listener);
    };
  }

  estimate(pipeline: Pipeline) {
    return this.options.backend.estimate?.(pipeline) ?? Promise.resolve(undefined);
  }

  /** A file source's columns and first rows, or undefined when the backend cannot read files. */
  preview(
    source: SourcePreviewSpec,
    scope: { tenant: string; dataset: string },
    rows: number,
    signal: AbortSignal,
  ) {
    return (
      this.options.backend.preview?.(source, scope, rows, signal) ?? Promise.resolve(undefined)
    );
  }

  executions(dataset: string, pipeline: string) {
    return this.options.executions.list(dataset, pipeline);
  }

  async nextRunAt(scope: string, pipeline: Pipeline): Promise<string | null> {
    const { schedule, enabled } = pipeline.spec;
    if (!enabled || !schedule || schedule === 'none') return null;
    const fired = (await this.options.store.history(scheduleKind, scope, scheduleId(pipeline))).at(
      -1,
    );
    const firedAt = (fired?.spec as { firedAt?: string } | undefined)?.firedAt ?? pipeline.at;
    // Turned back on after its last firing, a pipeline counts from that moment (issue 1436).
    const turnedOn = pipeline.at > firedAt ? await this.#turnedOnAt(scope, pipeline) : undefined;
    const base = turnedOn && turnedOn > firedAt ? turnedOn : firedAt;
    return nextRun(parseCron(scheduleCron[schedule]), new Date(base)).toISOString();
  }

  /** When the pipeline's latest stretch of enabled versions began, if one before it was off. */
  async #turnedOnAt(scope: string, pipeline: Pipeline): Promise<string | undefined> {
    const versions = await this.options.store.history(kind, scope, scheduleId(pipeline));
    let since: string | undefined;
    for (const version of [...versions].reverse()) {
      if (version.deleted || (version.spec as PipelineSpec).enabled === false) return since;
      since = version.at;
    }
    return undefined;
  }

  async runDue(
    targetOf: (pipeline: Pipeline) => IngestionTarget | undefined,
    platformScope: string,
  ): Promise<Execution[]> {
    const started: Execution[] = [];
    const now = this.#now();
    for (const entry of await this.options.store.latest({ kind })) {
      if (entry.deleted) continue;
      const pipeline = toPipeline(entry);
      const next = await this.nextRunAt(entry.scope, pipeline);
      if (!next || next > now) continue;
      const id = scheduleId(pipeline);
      const last = (await this.options.store.history(scheduleKind, entry.scope, id)).at(-1);
      try {
        await appendVersion(this.options.store, {
          kind: scheduleKind,
          scope: entry.scope,
          id,
          spec: { firedAt: now, slot: next },
          deleted: false,
          by: scheduleActor,
          reason: 'Planlagt innlesing',
          at: now,
          ifVersion: last?.version ?? 0,
        });
      } catch {
        continue;
      }
      const target = targetOf(pipeline);
      const result = target
        ? await this.execute({
            pipeline,
            target,
            by: scheduleActor,
            ...(entry.scope === platformScope ? {} : { tenant: entry.scope }),
          })
        : { ok: false as const, errors: [{ path: 'dataset', message: 'the dataset is gone' }] };
      if (result.ok) {
        started.push(result.value);
        continue;
      }
      const refused: Execution = {
        id: this.options.newId?.() ?? crypto.randomUUID(),
        dataset: pipeline.dataset,
        pipeline: pipeline.id,
        pipelineVersion: pipeline.version,
        backend: this.options.backend.name,
        status: 'failed',
        startedBy: scheduleActor,
        startedAt: now,
        endedAt: now,
        error: result.errors.map((e) => e.message).join('; '),
      };
      await this.options.executions.save(refused);
      started.push(refused);
    }
    return started;
  }
}

const scheduleId = (pipeline: Pipeline) => `${pipeline.dataset}#${pipeline.id}`;
