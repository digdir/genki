import type { Principal } from '@genai/contracts';
import { withModelAdmission } from '@genai/composition';
import {
  admissionHours,
  FailedForGood,
  knowledgeIngestQueue,
  knowledgePlatformQueues,
  knowledgeServerQueues,
  queueWork,
  workQueues,
  type Job,
  type JobData,
  type JobQueue,
  type QueueDefinition,
  type QueueWork,
  type RunJobs,
} from '@genai/jobs';
import {
  CellarListingIncomplete,
  CellarQueryRefused,
  CellarRecordRefused,
  CellarUnavailable,
  ConversionRefused,
  DocumentTooLargeError,
  failedStep,
  FileChanged,
  FileGone,
  hostBlockedOf,
  HttpStatusError,
  IndexFault,
  PageGone,
  ResponseTooLarge,
  SourceRefused,
  StaleRecord,
  type FailureStep,
} from '@genai/ingest';
import { GateError } from '@genai/kernel';
import { EmbeddingError } from '@genai/port-embedding';
import { GenerationBusy } from '@genai/port-knowledge';
import type { StoredConversions } from '@genai/port-knowledge';
import {
  executionScope,
  runtimeRole,
  workerRole,
  type IngestionExecution,
  type QueuedRunRules,
  type RunOutcome,
} from '@genai/providers-postgres';

export const knowledgeWriterRole = 'genai_knowledge_writer';
export const knowledgeReaderRole = 'genai_knowledge_reader';

/** How the worker installs and opens a server's job queue, given by main.ts (ADR 0023). */
export type OpenJobQueue<Pool> = (
  pools: { owner: Pool; runtime: Pool },
  queues: QueueDefinition[],
  options: {
    worker: string;
    readers?: string[];
    senders?: string[];
    works: boolean;
    onError?: (error: unknown) => void;
  },
) => Promise<JobQueue>;

export interface WorkerJobServers<Pool> {
  /** The platform server: the owner installs, genai_worker sends and works. */
  platform: { owner: Pool; worker: Pool };
  /** The knowledge server, when one is configured: its owner installs, the writer sends and works. */
  knowledge?: { owner: Pool; writer: Pool };
  markerTimeoutMs: number;
  /** The platform queues the worker works, each with its handler. */
  work: QueueWork[];
  /** The knowledge server's queues the worker works, each with its handler. */
  knowledgeWork?: QueueWork[];
  open: OpenJobQueue<Pool>;
  runJobs: (pool: Pool, jobs: JobQueue, queues: QueueDefinition[]) => RunJobs;
  /** Wraps the knowledge server's run jobs, so records waiting on a conversion count as open work. */
  knowledgeRunJobs?: (jobs: RunJobs) => RunJobs;
  onError?: (error: unknown) => void;
  /** Given the platform queue once it is open, before any of its queues is worked. */
  platformOpened?: (queue: JobQueue) => void;
  /** Given the knowledge server's queue once it is open, before any of its queues is worked. */
  knowledgeOpened?: (queue: JobQueue) => void;
  /** Where each failed attempt of a knowledge job is logged. */
  log: (msg: string, fields: Record<string, unknown>) => void;
}

export interface WorkerJobs {
  platform: JobQueue;
  knowledge?: JobQueue;
  /** A run's jobs on each server, for the reconciler. */
  runJobs: RunJobs[];
}

type FailureLog = WorkerJobServers<unknown>['log'];

/** A library's error code, such as `UND_ERR_CONNECT_TIMEOUT` or SQLSTATE `57014`: one word. */
const codeShape = /^\w[\w.-]{0,63}$/;
const codeOf = (code: unknown) =>
  typeof code === 'number' && Number.isFinite(code)
    ? String(code)
    : typeof code === 'string' && codeShape.test(code)
      ? code
      : undefined;
export const deepestCause = 5;

/** Each code along an error's causes, outermost first; `named` puts its name in for no code. */
const codesAlong = (error: unknown, named = false) => {
  const codes: string[] = [];
  let level: unknown = error;
  for (
    let depth = 0;
    depth < deepestCause && typeof level === 'object' && level !== null;
    depth++
  ) {
    // A DOMException's numeric code (23 for TimeoutError) says less than its name.
    const own =
      (level instanceof DOMException ? level.name : codeOf((level as { code?: unknown }).code)) ??
      (named && depth === 0 && level instanceof Error && codeShape.test(level.name)
        ? level.name
        : undefined);
    if (own) codes.push(own);
    level = (level as { cause?: unknown }).cause;
  }
  return codes;
};

/** An error's code or name, then each cause's code, never a message (issue 867). */
export const causeCodes = (error: unknown) => {
  const codes = codesAlong(error, true);
  return codes.length > 0 ? codes.join(' ← ') : 'Error';
};

/**
 * A knowledge job's error with a code and, when one helps, a detail made of fixed text and codes,
 * never a file name, path or text from a file: the failed-job log names both (issue 951).
 */
export class KnowledgeJobFailed extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** A host as a stored error may name it: letters, digits, dots and a port, never a path. */
const hostShape = /^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/i;

/** The first HTTP status, and the host it came from, along an error and its causes. */
const httpOf = (error: unknown) => {
  let level: unknown = error;
  for (
    let depth = 0;
    depth < deepestCause && typeof level === 'object' && level !== null;
    depth++
  ) {
    const { status, host } = level as { status?: unknown; host?: unknown };
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status < 600)
      return `HTTP ${status}${typeof host === 'string' && hostShape.test(host) ? ` from ${host}` : ''}`;
    level = (level as { cause?: unknown }).cause;
  }
  return undefined;
};

/** A record id as a stored error may name it: the record's number, never one that holds a path. */
const recordShape = /^[\w.:-]{1,128}$/;

/** An error's own properties but its cause and stack, on its prototype, so its class stays. */
const withoutCause = (error: Error) => {
  const kept: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(error);
  delete kept.cause;
  delete kept.stack;
  const copy = Object.create(Object.getPrototypeOf(error), kept) as Error;
  Object.defineProperty(copy, 'stack', {
    value: `${copy.name}: ${copy.message}`,
    writable: true,
    configurable: true,
  });
  return copy;
};

/** Sets a property on the stored error as its own, past a getter its prototype may have. */
const own = (stored: Error, name: string, value: unknown) =>
  Object.defineProperty(stored, name, { value, writable: true, configurable: true });

/** A failed knowledge job's stored error: record, name, codes, HTTP host; no message (issue 552). */
export const storedError = (queue: string, data: unknown, error: unknown): unknown => {
  // A refusal's message is safe to show and a failed run shows it (issue 1408); a cause is not.
  if (error instanceof SourceRefused) return withoutCause(error);
  const name = error instanceof Error && codeShape.test(error.name) ? error.name : 'Error';
  const record = (data as { record?: unknown } | null)?.record;
  // An index fault's fixed reason, such as `outside_folder`, is its only code.
  const codes = [...(error instanceof IndexFault ? [error.reason] : []), ...codesAlong(error)];
  const http = httpOf(error);
  // `convertError` already wrote a message of fixed text, codes and Docling's categories.
  const message =
    error instanceof KnowledgeJobFailed
      ? error.message
      : `${queue} failed${typeof record === 'string' && recordShape.test(record) ? ` for record ${record}` : ''}: ${name}${
          codes.length > 0 ? ` (${codes.join(' ← ')})` : ''
        }${http ? `, ${http}` : ''}`;
  const stored = new Error(message);
  if (error instanceof Error) Object.setPrototypeOf(stored, Object.getPrototypeOf(error));
  own(stored, 'name', name);
  own(stored, 'stack', `${name}: ${message}`);
  // A convert error's code is built only from codes; a DOMException's number says less than its name.
  const code =
    error instanceof KnowledgeJobFailed
      ? error.code
      : error instanceof DOMException
        ? error.name
        : (codeOf((error as { code?: unknown } | null)?.code) ?? codes[0]);
  if (code) own(stored, 'code', code);
  if (error instanceof KnowledgeJobFailed && error.detail) own(stored, 'detail', error.detail);
  return stored;
};

/**
 * An error by its name and code, such as SQLSTATE 22021 or ENOENT, never its message: a message can
 * hold a file path or a URL, and logs name a document only by its record's number (ADR 0042).
 */
const errorKind = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return {
    error: error instanceof Error ? error.name : typeof error,
    ...(typeof code === 'string' || typeof code === 'number' ? { code: String(code) } : {}),
    // Only genki's own detail and CELLAR's public refusal text: a library's detail can quote a row.
    ...((error instanceof KnowledgeJobFailed ||
      error instanceof CellarQueryRefused ||
      error instanceof CellarRecordRefused) &&
    error.detail
      ? { detail: error.detail }
      : {}),
  };
};

/** The error's fields a failure line may hold; the wrapper adds `storedError`'s `message`. */
export const failureLineFields = [
  'queue',
  'job',
  'attempt',
  'next',
  'step',
  'error',
  'code',
  'reason',
  'status',
  'limit',
  'size',
  'detail',
] as const;

export const safeFailureFields = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    failureLineFields.flatMap((name) => {
      const value = fields[name];
      return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
        ? [[name, value]]
        : [];
    }),
  );

const measured = (error: { limit?: number; size?: number }) => ({
  reason: 'too_large',
  ...(error.limit !== undefined ? { limit: error.limit } : {}),
  ...(error.size !== undefined ? { size: error.size } : {}),
});

/** A known error's fixed reason code and safe facts, never its message (issue 1486). */
const reasonOf = (error: unknown): Record<string, unknown> => {
  if (error instanceof HttpStatusError) return { reason: 'http_status', status: error.status };
  if (error instanceof ResponseTooLarge || error instanceof DocumentTooLargeError)
    return measured(error);
  if (error instanceof ConversionRefused) return { reason: error.reason };
  if (error instanceof EmbeddingError) return { reason: 'embedding' };
  if (error instanceof GateError) return { reason: 'gate_refused', code: error.refusal };
  if (error instanceof CellarQueryRefused) return { reason: 'cellar_query_refused' };
  if (error instanceof CellarRecordRefused) return { reason: 'cellar_record_refused' };
  if (error instanceof CellarUnavailable) return { reason: 'cellar_unavailable' };
  if (error instanceof CellarListingIncomplete) return { reason: 'cellar_listing_incomplete' };
  if (error instanceof IndexFault) return { reason: error.reason };
  if (error instanceof GenerationBusy) return { reason: 'generation_busy' };
  if (error instanceof StaleRecord) return { reason: 'stale_record' };
  if (error instanceof PageGone) return { reason: 'page_gone' };
  if (error instanceof FileChanged) return { reason: 'file_changed' };
  if (error instanceof FileGone) return { reason: 'file_gone' };
  if (error instanceof Error && error.name === 'AbortError') return { reason: 'aborted' };
  return {};
};

/** The step a queue's job works in when no step marked its error. */
const queueStep: Record<string, FailureStep> = {
  'knowledge.convert': 'convert',
  'knowledge.ingest': 'fetch',
};

/** A failed job's step, error name and code, and a known error's reason and facts (issue 1486). */
export const failureFields = (queue: string, error: unknown): Record<string, unknown> =>
  safeFailureFields({
    step: failedStep(error) ?? queueStep[queue] ?? 'other',
    ...errorKind(error),
    ...reasonOf(error),
  });

/** Logs each failed `knowledge.*` attempt and stores only `storedError`'s error (ADR 0042). */
const loggingFailures = (queue: JobQueue, log: FailureLog): JobQueue =>
  new Proxy(queue, {
    get(target, property) {
      if (property === 'work')
        return <T extends JobData>(
          definition: QueueDefinition<T>,
          handler: (job: Job<T>) => Promise<void>,
          options?: Parameters<JobQueue['work']>[2],
        ) =>
          target.work(
            definition,
            definition.name.startsWith('knowledge.')
              ? async (job: Job<T>) => {
                  try {
                    await handler(job);
                  } catch (error) {
                    // A refused listing gets the same answer again, so its retries are skipped (issue 1752).
                    const refused =
                      definition.name === knowledgeIngestQueue.name &&
                      error instanceof SourceRefused;
                    const last = refused || job.retryCount >= definition.retryLimit;
                    const stored = storedError(definition.name, job.data, error);
                    log('a knowledge job failed', {
                      ...safeFailureFields({
                        queue: definition.name,
                        job: job.id,
                        attempt: job.retryCount + 1,
                        next: !last ? 'retry' : definition.deadLetter ? 'dead letter' : 'none',
                        ...failureFields(definition.name, error),
                      }),
                      // The message the job stores, which `storedError` built without the cause's.
                      ...(stored instanceof Error ? { message: stored.message } : {}),
                    });
                    throw refused ? new FailedForGood(stored) : stored;
                  }
                }
              : handler,
            options,
          );
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/**
 * Installs the job queues on both servers and works the queues that have handlers on each:
 * `knowledge.ingest` and `knowledge.index` since issue 139; the rest come with #140 and #141.
 */
export const openWorkerJobs = async <Pool>(
  servers: WorkerJobServers<Pool>,
): Promise<WorkerJobs> => {
  const onError = servers.onError ? { onError: servers.onError } : {};
  const logged = (queue: JobQueue) => loggingFailures(queue, servers.log);
  const platform = logged(
    await servers.open(
      { owner: servers.platform.owner, runtime: servers.platform.worker },
      [...servers.work.map((w) => w.queue), ...knowledgePlatformQueues],
      {
        worker: workerRole,
        readers: [runtimeRole],
        senders: [runtimeRole],
        works: true,
        ...onError,
      },
    ),
  );
  servers.platformOpened?.(platform);
  await workQueues(platform, servers.work);
  const runJobs: RunJobs[] = [
    servers.runJobs(servers.platform.worker, platform, knowledgePlatformQueues),
  ];
  if (!servers.knowledge) return { platform, runJobs };
  const queues = knowledgeServerQueues(servers.markerTimeoutMs);
  const knowledge = logged(
    await servers.open(
      { owner: servers.knowledge.owner, runtime: servers.knowledge.writer },
      queues,
      { worker: knowledgeWriterRole, readers: [knowledgeReaderRole], works: true, ...onError },
    ),
  );
  servers.knowledgeOpened?.(knowledge);
  await workQueues(knowledge, servers.knowledgeWork ?? []);
  const knowledgeJobs = servers.runJobs(servers.knowledge.writer, knowledge, queues);
  runJobs.push(servers.knowledgeRunJobs ? servers.knowledgeRunJobs(knowledgeJobs) : knowledgeJobs);
  return { platform, knowledge, runJobs };
};

export { admissionHours };

export const notAdmittedMessage =
  'the run was not admitted, so its jobs fetch, convert and embed nothing';

export const admissionRanOutMessage = `the run was admitted more than ${admissionHours} hours ago, and in lockdown its jobs then fetch, convert and embed nothing; start it again`;

export const expiredQueuedRunMessage = `the run waited more than ${admissionHours} hours after it was admitted, and in lockdown it then fails without starting; start it again`;

const hoursAgo = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);

/** Why a job of this run must not fetch, convert or call a model, or nothing when it may. */
export const admissionRefusal = (
  run: IngestionExecution | undefined,
  now: Date,
  lockdown: boolean,
): string | undefined => {
  if (!run) return 'the run is gone';
  if (!run.admittedAt) return notAdmittedMessage;
  // A replacement run carries its sender's admission until its files are converted (ADR 0033).
  if (
    lockdown &&
    !run.replaces &&
    Date.parse(run.admittedAt) < hoursAgo(now, admissionHours).getTime()
  )
    return admissionRanOutMessage;
  return undefined;
};

/** In lockdown, a queued run admitted before this time fails without starting. */
export const queuedRunRules = (now: Date, lockdown: boolean): QueuedRunRules => ({
  ...(lockdown ? { admittedAfter: hoursAgo(now, admissionHours).toISOString() } : {}),
  expiredError: expiredQueuedRunMessage,
});

export interface RunRecords {
  find(id: string): Promise<IngestionExecution | undefined>;
  end(
    run: IngestionExecution,
    outcome: RunOutcome,
    at: string,
    rules: QueuedRunRules,
  ): Promise<{ ended?: IngestionExecution; started?: IngestionExecution }>;
  /** Cancels a running run whose website blocked it; the reconciler ends it (`hostBlockedMessage`). */
  stopBlocked?(id: string, at: string): Promise<void>;
}

/** A job a website blocked (`HostBlocked`) stops its run and ends without a retry. */
const stoppingAtBlock = async (
  deps: AdmissionDeps,
  run: IngestionExecution,
  what: string,
  work: () => Promise<void>,
  othersWait = false,
) => {
  try {
    await work();
  } catch (error) {
    const blocked = hostBlockedOf(error);
    if (!blocked || !deps.records.stopBlocked) throw error;
    // The host, status and cf-mitigated only: never the page's path or query.
    deps.onRefused?.(`${what} for run ${run.id}: ${blocked.message}; the run stops`);
    await deps.records.stopBlocked(run.id, (deps.now?.() ?? new Date()).toISOString());
    // Other runs waiting on the same conversion keep the failure, so they count the file as failed.
    if (othersWait) throw error;
  }
};

export interface KnowledgeJob<T extends JobData> {
  job: Job<T>;
  /** The run as its record says, never as the job's data says. */
  run: IngestionExecution;
  /** Acts for the run's organisation, with model admission only once the run's admission held. */
  principal: Principal;
  /** Whether the run was cancelled; a handler checks it between documents. */
  cancelled(): Promise<boolean>;
}

export interface AdmissionDeps {
  records: RunRecords;
  platformTenant: string;
  lockdown: boolean;
  now?: () => Date;
  onRefused?: (message: string) => void;
}

/**
 * Wraps a handler of a run's job: it reads the run's record and refuses before any fetch,
 * conversion or model call unless the run is open and admitted, and in lockdown admitted within
 * 24 hours (ADR 0042, "Jobs"). Nothing in the job's data can admit it.
 */
export const admittedWork = <T extends JobData & { run: string }>(
  queue: QueueDefinition<T>,
  handler: (job: KnowledgeJob<T>) => Promise<void>,
  deps: AdmissionDeps,
): QueueWork<T> =>
  queueWork(queue, async (job) => {
    const now = deps.now?.() ?? new Date();
    const run = await deps.records.find(job.data.run);
    if (run && run.status !== 'running') return;
    const refused = admissionRefusal(run, now, deps.lockdown);
    if (refused || !run) {
      deps.onRefused?.(`${queue.name} ${job.id} for run ${job.data.run}: ${refused ?? ''}`);
      if (run)
        await deps.records.end(
          run,
          { status: 'failed', error: refused ?? notAdmittedMessage },
          now.toISOString(),
          queuedRunRules(now, deps.lockdown),
        );
      return;
    }
    const scope = executionScope(run.dataset);
    const system: Principal = {
      kind: 'agency-system',
      issuer: 'platform',
      subject: `knowledge-jobs:${run.id}`,
      tenant: scope === 'platform' ? deps.platformTenant : scope,
    };
    await stoppingAtBlock(deps, run, `${queue.name} ${job.id}`, () =>
      handler({
        job,
        run,
        principal: withModelAdmission(system),
        cancelled: async () => Boolean((await deps.records.find(run.id))?.cancelRequestedAt),
      }),
    );
  });

/** The waits of a run's records on conversions, as the reconciler counts and cancels them. */
export type ConversionWaits = Pick<
  StoredConversions,
  'waitKeys' | 'waitsSince' | 'release' | 'waitedKeys'
>;

/**
 * A run's jobs on the knowledge server with its records' waits (ADR 0042, "Jobs"): a record waiting
 * on a conversion is open work of its run while that conversion's job is waiting, retrying or
 * running. Cancelling a run ends its waits; under each key's lock, a conversion no one waits on any
 * more is cancelled, and one another run waits on is handed to that run, so the cancelled run ends.
 */
export const conversionRunJobs = (
  jobs: RunJobs,
  waits: ConversionWaits,
  convertQueue = 'knowledge.convert',
): RunJobs => ({
  open: async (run) => {
    const open = await jobs.open(run);
    if (open > 0 || !jobs.openKeys) return open;
    return jobs.openKeys(convertQueue, await waits.waitKeys(run));
  },
  // A conversion another run sent that its records waited on counts among its failed documents too.
  deadLetters: async (run) => {
    const dead = await jobs.deadLetters(run);
    if (!jobs.deadFiles) return dead;
    const shared = await jobs.deadFiles(convertQueue, await waits.waitsSince(run), run);
    return shared > 0 ? { ...dead, [convertQueue]: (dead[convertQueue] ?? 0) + shared } : dead;
  },
  cancel: async (run, options = {}) => {
    let cancelled = 0;
    await waits.release(run, async (transaction, freed, kept) => {
      cancelled += (await jobs.cancelKeys?.(convertQueue, freed, transaction)) ?? 0;
      for (const { key, ...to } of kept)
        await jobs.handOver?.(convertQueue, key, run, to, transaction);
    });
    return (
      cancelled +
      (await jobs.cancel(run, {
        ...options,
        keep: [...(options.keep ?? []), ...(await waits.waitedKeys())],
      }))
    );
  },
  redrive: (run) => jobs.redrive(run),
  runs: () => jobs.runs(),
  ...(jobs.openKeys ? { openKeys: jobs.openKeys.bind(jobs) } : {}),
  ...(jobs.deadLetterError ? { deadLetterError: jobs.deadLetterError.bind(jobs) } : {}),
});

/**
 * Wraps the handler of a convert job (ADR 0042, "Jobs"): the conversion runs while any run with a
 * record waiting on it, or the run that sent it, is running and admitted, and in lockdown admitted
 * within 24 hours. Without one, it converts nothing.
 */
export const admittedConversion = <T extends JobData & { run: string }>(
  queue: QueueDefinition<T>,
  handler: (
    job: KnowledgeJob<T> & { sender?: IngestionExecution; running: IngestionExecution[] },
  ) => Promise<void>,
  deps: AdmissionDeps & { waiting(job: Job<T>): Promise<string[]> },
): QueueWork<T> =>
  queueWork(queue, async (job) => {
    const now = deps.now?.() ?? new Date();
    const ids = [...new Set([job.data.run, ...(await deps.waiting(job))])];
    const runs = (await Promise.all(ids.map((id) => deps.records.find(id)))).filter(
      (r): r is IngestionExecution => r !== undefined,
    );
    const running = runs.filter((r) => r.status === 'running' && !r.cancelRequestedAt);
    const run = running.find((r) => !admissionRefusal(r, now, deps.lockdown));
    if (!run) {
      deps.onRefused?.(`${queue.name} ${job.id}: no run waiting on it is running and admitted`);
      return;
    }
    const scope = executionScope(run.dataset);
    const system: Principal = {
      kind: 'agency-system',
      issuer: 'platform',
      subject: `knowledge-jobs:${run.id}`,
      tenant: scope === 'platform' ? deps.platformTenant : scope,
    };
    const sender = runs.find((r) => r.id === job.data.run);
    await stoppingAtBlock(
      deps,
      run,
      `${queue.name} ${job.id}`,
      () =>
        handler({
          job,
          run,
          ...(sender ? { sender } : {}),
          running: running.filter((r) => !admissionRefusal(r, now, deps.lockdown)),
          principal: withModelAdmission(system),
          cancelled: async () => Boolean((await deps.records.find(run.id))?.cancelRequestedAt),
        }),
      running.length > 1,
    );
  });
