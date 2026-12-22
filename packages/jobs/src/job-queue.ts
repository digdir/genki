import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { nextRun, parseCron, type Cron } from './cron.js';

export type JobData = Readonly<Record<string, string | number | boolean>>;

export type QueuePolicy = 'standard' | 'short' | 'singleton' | 'stately' | 'exclusive';

export interface QueueDefinition<T extends JobData = JobData> {
  name: string;
  policy: QueuePolicy;
  /** Keys only. A job that serves an organisation names it under `tenant`, the only key dead letters are filtered on. */
  payload: z.ZodType<T>;
  expireInSeconds: number;
  heartbeatSeconds: number;
  retryLimit: number;
  retryDelaySeconds?: number;
  retryBackoff?: boolean;
  deadLetter: boolean;
}

export interface JobTransaction {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface SendOptions {
  key?: string;
  priority?: number;
  startAfter?: Date;
  transaction?: JobTransaction;
}

export interface Job<T extends JobData = JobData> {
  id: string;
  queue: string;
  data: T;
  retryCount: number;
  signal: AbortSignal;
  /**
   * The key the job was sent with, kept through its retries, its dead letter and a redrive: a
   * convert job ends the waits its key names, not a key rebuilt from today's settings (issue 945).
   */
  key?: string;
}

export type JobHandler<T extends JobData = JobData> = (job: Job<T>) => Promise<void>;

export interface DeadJob<T extends JobData = JobData> {
  id: string;
  queue: string;
  data: T;
  error?: string;
  failedAt: Date;
}

export interface ReadOptions {
  transaction?: JobTransaction;
}

export interface DeadLetterFilter extends ReadOptions {
  tenant?: string;
  limit?: number;
}

export interface QueueCounts {
  queue: string;
  queued: number;
  active: number;
  failed: number;
  deadLetters: number;
}

export interface QueueBacklog {
  queue: string;
  queued: number;
  /** How long the oldest job that may start now has waited; deferred jobs do not count. */
  oldestQueuedSeconds: number;
}

export interface ScheduleOptions {
  tz: string;
  key?: string;
}

/** What the console reads: it needs no right on the job tables, only on the read functions. */
export interface JobReads {
  deadLetters(queue: QueueDefinition, filter?: DeadLetterFilter): Promise<DeadJob[]>;
  counts(queues: QueueDefinition[], options?: ReadOptions): Promise<QueueCounts[]>;
}

export interface JobQueue extends JobReads {
  /**
   * Adds an organisation to the job waiting or running under a key, under `tenants`, so its dead
   * letter is shown to that organisation too. A job that already serves it is left as it is.
   */
  serveAlso?(
    queue: QueueDefinition,
    key: string,
    tenant: string,
    options?: { transaction?: JobTransaction },
  ): Promise<void>;
  send<T extends JobData>(
    queue: QueueDefinition<T>,
    data: T,
    options?: SendOptions,
  ): Promise<string | null>;
  work<T extends JobData>(
    queue: QueueDefinition<T>,
    handler: JobHandler<T>,
    options?: WorkOptions,
  ): Promise<() => Promise<void>>;
  schedule<T extends JobData>(
    queue: QueueDefinition<T>,
    cron: string,
    data: T,
    options: ScheduleOptions,
  ): Promise<void>;
  unschedule(queue: QueueDefinition, key?: string): Promise<void>;
  /**
   * Completes a running job and sends it again under its key, to start later, in one transaction:
   * a job that gives way (to VACUUM, to the night window) uses none of its retries.
   */
  sendAgain<T extends JobData>(
    queue: QueueDefinition<T>,
    job: Job<T>,
    options: { key?: string; startAfter: Date; priority?: number },
  ): Promise<void>;
  /**
   * Moves the start of every job waiting in these queues, as when the night window changes; with a
   * priority, only the jobs sent at it, such as a replacement run's convert jobs.
   */
  retime(
    queues: QueueDefinition[],
    startAfter: Date,
    options?: { priority?: number },
  ): Promise<number>;
  cancel(queue: QueueDefinition, id: string): Promise<void>;
  redrive(queue: QueueDefinition, ids: string[]): Promise<number>;
  /** Every queue on the server with jobs waiting, dead letters left out. */
  backlog?(now?: Date): Promise<QueueBacklog[]>;
  stop(): Promise<void>;
}

/** An attempt the queue failed itself, such as past its expiry: no handler threw its error. */
export interface LostAttempt {
  queue: string;
  job: string;
  attempt: number;
  next: 'retry' | 'dead letter' | 'none';
  /** The queue's own fixed text, never a handler's error. */
  message: string;
}

/**
 * A run's jobs on one server, found by the run id in their data (ADR 0042, "Jobs"). Only the
 * worker's role can use it: it reads the job tables, which the API's roles cannot.
 */
export interface RunJobs {
  /** Jobs of the run that are waiting, retrying or running. */
  open(run: string): Promise<number>;
  /** The run's dead letters, counted by the queue they failed in. */
  deadLetters(run: string): Promise<Record<string, number>>;
  /** The stored error of the run's newest dead letter in a queue; the caller decides what to show. */
  deadLetterError?(run: string, queue: string): Promise<Record<string, unknown> | undefined>;
  /**
   * Cancels the run's jobs that have not started, except in the named queues and those whose key
   * is in `keep`, such as a conversion another run waits on.
   */
  cancel(run: string, options?: { except?: string[]; keep?: string[] }): Promise<number>;
  /** How many jobs of a queue under these keys are waiting, retrying or running. */
  openKeys?(queue: string, keys: string[]): Promise<number>;
  /**
   * A queue's dead letters for these files that another run sent, counted: only those that failed
   * after the file's first wait began, for a file with no job waiting, retrying or running.
   */
  deadFiles?(queue: string, files: { sha256: string; since: Date }[], run: string): Promise<number>;
  /** Cancels a queue's jobs under these keys that have not started, inside the caller's transaction. */
  cancelKeys?(queue: string, keys: string[], transaction?: JobTransaction): Promise<number>;
  /**
   * Makes a job under a key serve another run's record: its run, organisation, dataset and record,
   * inside the caller's transaction.
   */
  handOver?(
    queue: string,
    key: string,
    from: string,
    to: { run: string; tenant: string; dataset: string; record: string },
    transaction?: JobTransaction,
  ): Promise<void>;
  /** Sends the run's dead letters back to their queues. */
  redrive(run: string): Promise<number>;
  /** Every run with a job that is waiting, retrying or running. */
  runs(): Promise<string[]>;
  /** The attempts the queue failed itself, each given once, whoever asks. */
  takeLostAttempts?(): Promise<LostAttempt[]>;
}

export class JobQueueError extends Error {}

/** Thrown by a handler for an `error` no retry can change: the job stores it and is dead-lettered at once. */
export class FailedForGood extends Error {
  constructor(readonly error: unknown) {
    super(error instanceof Error ? error.message : String(error));
  }
}

export const minimumHeartbeatSeconds = 10;

export const maximumExpireInSeconds = 24 * 60 * 60;

export const defineQueue = <T extends JobData>(queue: QueueDefinition<T>): QueueDefinition<T> => {
  if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/.test(queue.name) || queue.name.endsWith('.dead'))
    throw new JobQueueError(`invalid queue name ${queue.name}`);
  if (queue.heartbeatSeconds < minimumHeartbeatSeconds)
    throw new JobQueueError(
      `queue ${queue.name} needs a heartbeat of at least ${minimumHeartbeatSeconds} seconds`,
    );
  if (queue.heartbeatSeconds >= queue.expireInSeconds)
    throw new JobQueueError(`queue ${queue.name} must expire later than its heartbeat`);
  if (queue.expireInSeconds > maximumExpireInSeconds)
    throw new JobQueueError(`queue ${queue.name} cannot expire later than 24 hours`);
  return queue;
};

export const deadLetterQueue = (queue: string) => `${queue}.dead`;

export const jobTenant = (data: JobData) =>
  typeof data.tenant === 'string' ? data.tenant : undefined;

/** A queue with the handler that works it. */
/** How a process works a queue. */
export interface WorkOptions {
  /** How many of the queue's jobs this process works at once; 1 when left out. */
  concurrency?: number;
}

export interface QueueWork<T extends JobData = JobData> {
  queue: QueueDefinition<T>;
  handler(job: Job<T>): Promise<void>;
  options?: WorkOptions;
}

/** Pairs a queue with its handler, so the handler gets the queue's payload type. */
export const queueWork = <T extends JobData>(
  queue: QueueDefinition<T>,
  handler: JobHandler<T>,
  options?: WorkOptions,
): QueueWork<T> => ({ queue, handler, ...(options ? { options } : {}) });

export const workQueues = async (jobs: JobQueue, work: QueueWork[]) => {
  for (const entry of work)
    await jobs.work(entry.queue, (job) => entry.handler(job), entry.options);
};

const keyLike = /^[^\s]{1,128}$/;

export const admitPayload = <T extends JobData>(queue: QueueDefinition<T>, data: unknown): T => {
  const parsed = queue.payload.safeParse(data);
  if (!parsed.success)
    throw new JobQueueError(
      `queue ${queue.name} refuses the payload: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  const content = Object.entries(parsed.data).find(
    ([, value]) => typeof value === 'string' && !keyLike.test(value),
  );
  if (content)
    throw new JobQueueError(
      `queue ${queue.name} refuses ${content[0]}: job data carries keys, never content`,
    );
  return parsed.data;
};

export const retryDelayMs = (queue: QueueDefinition, retryCount: number) => {
  const base = (queue.retryDelaySeconds ?? 0) * 1000;
  return queue.retryBackoff ? Math.max(base, 1000) * 2 ** Math.min(16, retryCount - 1) : base;
};

type State = 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed';

interface StoredJob {
  id: string;
  queue: string;
  data: JobData;
  key?: string;
  priority: number;
  startAfter: number;
  state: State;
  retryCount: number;
  createdAt: number;
  error?: string;
  source?: string;
  abort?: AbortController;
}

interface Worker {
  queue: QueueDefinition;
  handler: JobHandler;
  /** Jobs it works now, at most `concurrency`. */
  running: number;
  concurrency: number;
}

interface StoredSchedule {
  queue: QueueDefinition;
  cron: Cron;
  data: JobData;
  tz: string;
  next: number;
}

export interface InMemoryJobQueueOptions {
  now?: () => Date;
  pollMs?: number;
}

interface PendingJob {
  queue: QueueDefinition;
  job: StoredJob;
}

const queued = (job: StoredJob) => job.state === 'created' || job.state === 'retry';

// pg-boss counts a job sent without a key under the empty key.
const keyOf = (job: { key?: string }) => job.key ?? '';

export class InMemoryJobQueue implements JobQueue {
  readonly #jobs = new Map<string, StoredJob>();
  readonly #workers = new Map<string, Worker>();
  readonly #schedules = new Map<string, StoredSchedule>();
  readonly #openTransactions = new Map<JobTransaction, PendingJob[]>();
  readonly #now: () => Date;
  readonly #timer: NodeJS.Timeout;
  #ticking = false;
  #stopped = false;

  constructor(options: InMemoryJobQueueOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#timer = setInterval(() => void this.#tick(), options.pollMs ?? 50);
    this.#timer.unref?.();
  }

  transaction() {
    const transaction: JobTransaction = {
      query: () => Promise.reject(new JobQueueError('an in-memory transaction runs no SQL')),
    };
    this.#openTransactions.set(transaction, []);
    const close = () => {
      const jobs = this.#openTransactions.get(transaction) ?? [];
      this.#openTransactions.delete(transaction);
      return jobs;
    };
    return {
      transaction,
      commit: async () => {
        for (const { queue, job } of close())
          if (!this.#refusesKey(queue, job.key)) this.#jobs.set(job.id, job);
        void this.#tick();
      },
      rollback: async () => {
        close();
      },
    };
  }

  async send<T extends JobData>(queue: QueueDefinition<T>, data: T, options: SendOptions = {}) {
    const admitted = admitPayload(queue, data);
    const pending = options.transaction && this.#openTransactions.get(options.transaction);
    if (options.transaction && !pending)
      throw new JobQueueError('the in-memory job queue only joins transactions it opened');
    if (this.#refusesKey(queue, options.key, pending || [])) return null;
    const job: StoredJob = {
      id: randomUUID(),
      queue: queue.name,
      data: admitted,
      ...(options.key === undefined ? {} : { key: options.key }),
      priority: options.priority ?? 0,
      startAfter: options.startAfter?.getTime() ?? 0,
      state: 'created',
      retryCount: 0,
      createdAt: this.#now().getTime(),
    };
    if (pending) {
      pending.push({ queue, job });
      return job.id;
    }
    this.#jobs.set(job.id, job);
    void this.#tick();
    return job.id;
  }

  async work<T extends JobData>(
    queue: QueueDefinition<T>,
    handler: JobHandler<T>,
    options: WorkOptions = {},
  ) {
    if (this.#workers.has(queue.name))
      throw new JobQueueError(`queue ${queue.name} already has a worker`);
    this.#workers.set(queue.name, {
      queue,
      handler: handler as JobHandler,
      running: 0,
      concurrency: options.concurrency ?? 1,
    });
    void this.#tick();
    return async () => {
      this.#workers.delete(queue.name);
    };
  }

  async schedule<T extends JobData>(
    queue: QueueDefinition<T>,
    cron: string,
    data: T,
    options: ScheduleOptions,
  ) {
    const admitted = admitPayload(queue, data);
    const parsed = parseCron(cron);
    this.#schedules.set(`${queue.name}/${options.key ?? ''}`, {
      queue,
      cron: parsed,
      data: admitted,
      tz: options.tz,
      next: nextRun(parsed, this.#now(), options.tz).getTime(),
    });
  }

  async unschedule(queue: QueueDefinition, key?: string) {
    this.#schedules.delete(`${queue.name}/${key ?? ''}`);
  }

  async sendAgain<T extends JobData>(
    queue: QueueDefinition<T>,
    job: Job<T>,
    options: { key?: string; startAfter: Date; priority?: number },
  ) {
    const stored = this.#jobs.get(job.id);
    if (!stored || stored.state !== 'active')
      throw new JobQueueError(`job ${job.id} is not running`);
    stored.state = 'completed';
    await this.send(queue, job.data, {
      ...(options.key === undefined ? {} : { key: options.key }),
      ...(options.priority === undefined ? {} : { priority: options.priority }),
      startAfter: options.startAfter,
    });
  }

  async retime(queues: QueueDefinition[], startAfter: Date, options: { priority?: number } = {}) {
    const names = new Set(queues.map((q) => q.name));
    let moved = 0;
    for (const job of this.#jobs.values())
      if (
        names.has(job.queue) &&
        queued(job) &&
        (options.priority === undefined || job.priority === options.priority)
      ) {
        job.startAfter = startAfter.getTime();
        moved += 1;
      }
    void this.#tick();
    return moved;
  }

  async cancel(queue: QueueDefinition, id: string) {
    const job = this.#jobs.get(id);
    if (!job || job.queue !== queue.name || !(queued(job) || job.state === 'active')) return;
    job.abort?.abort();
    job.state = 'cancelled';
  }

  async deadLetters(queue: QueueDefinition, filter: DeadLetterFilter = {}) {
    return [...this.#jobs.values()]
      .filter(
        (job) =>
          job.queue === deadLetterQueue(queue.name) &&
          queued(job) &&
          (filter.tenant === undefined || jobTenant(job.data) === filter.tenant),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, filter.limit ?? 100)
      .map((job) => ({
        id: job.id,
        queue: job.source ?? queue.name,
        data: job.data,
        ...(job.error === undefined ? {} : { error: job.error }),
        failedAt: new Date(job.createdAt),
      }));
  }

  async redrive(queue: QueueDefinition, ids: string[]) {
    let moved = 0;
    for (const id of ids) {
      const dead = this.#jobs.get(id);
      if (!dead || dead.queue !== deadLetterQueue(queue.name) || !queued(dead)) continue;
      if (this.#refusesKey(queue, dead.key)) {
        dead.state = 'failed';
        continue;
      }
      this.#jobs.delete(id);
      const job: StoredJob = {
        id: randomUUID(),
        queue: queue.name,
        data: dead.data,
        ...(dead.key === undefined ? {} : { key: dead.key }),
        priority: dead.priority,
        startAfter: 0,
        state: 'created',
        retryCount: 0,
        createdAt: this.#now().getTime(),
      };
      this.#jobs.set(job.id, job);
      moved += 1;
    }
    void this.#tick();
    return moved;
  }

  async counts(queues: QueueDefinition[]) {
    const jobs = [...this.#jobs.values()];
    const count = (queue: string, match: (job: StoredJob) => boolean) =>
      jobs.filter((job) => job.queue === queue && match(job)).length;
    return queues.map((queue) => ({
      queue: queue.name,
      queued: count(queue.name, queued),
      active: count(queue.name, (job) => job.state === 'active'),
      failed: count(queue.name, (job) => job.state === 'failed'),
      deadLetters: count(deadLetterQueue(queue.name), queued),
    }));
  }

  async stop() {
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#workers.clear();
    for (const job of this.#jobs.values()) job.abort?.abort();
  }

  #refusesKey(queue: QueueDefinition, key: string | undefined, pending: PendingJob[] = []) {
    const same = [...this.#jobs.values(), ...pending.map((p) => p.job)].filter(
      (job) => job.queue === queue.name && keyOf(job) === (key ?? ''),
    );
    if (queue.policy === 'short' || queue.policy === 'stately')
      return same.some((job) => job.state === 'created');
    if (queue.policy === 'exclusive')
      return same.some((job) => queued(job) || job.state === 'active');
    return false;
  }

  #next(queue: QueueDefinition) {
    const now = this.#now().getTime();
    const jobs = [...this.#jobs.values()].filter((job) => job.queue === queue.name);
    const activeKeys = new Set(jobs.filter((job) => job.state === 'active').map(keyOf));
    const oneActivePerKey = queue.policy !== 'standard' && queue.policy !== 'short';
    return jobs
      .filter(
        (job) =>
          queued(job) && job.startAfter <= now && !(oneActivePerKey && activeKeys.has(keyOf(job))),
      )
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)[0];
  }

  async #fireSchedules() {
    const now = this.#now();
    for (const schedule of this.#schedules.values()) {
      if (schedule.next > now.getTime()) continue;
      schedule.next = nextRun(schedule.cron, now, schedule.tz).getTime();
      await this.send(schedule.queue, schedule.data);
    }
  }

  // Like pg-boss, an attempt that outlives its expiry is failed and its signal aborted, and the
  // worker's slot stays taken until the handler returns.
  async #run(worker: Worker, job: StoredJob) {
    const { queue } = worker;
    const abort = new AbortController();
    worker.running += 1;
    job.state = 'active';
    job.abort = abort;
    const current = () => job.abort === abort && job.state === 'active';
    const expiry = setTimeout(() => {
      if (!current()) return;
      delete job.abort;
      abort.abort();
      this.#fail(queue, job, `handler execution exceeded ${queue.expireInSeconds}s`);
    }, queue.expireInSeconds * 1000);
    expiry.unref?.();
    try {
      const data = admitPayload(queue, job.data);
      await worker.handler({
        id: job.id,
        queue: job.queue,
        data,
        retryCount: job.retryCount,
        signal: abort.signal,
        ...(job.key === undefined ? {} : { key: job.key }),
      });
      if (current()) job.state = 'completed';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (current()) this.#fail(queue, job, message, error instanceof FailedForGood);
    } finally {
      clearTimeout(expiry);
      if (job.abort === abort) delete job.abort;
      worker.running -= 1;
      void this.#tick();
    }
  }

  #fail(queue: QueueDefinition, job: StoredJob, error: string, forGood = false) {
    job.error = error;
    if (!forGood && job.retryCount < queue.retryLimit) {
      job.retryCount += 1;
      job.state = 'retry';
      job.startAfter = this.#now().getTime() + retryDelayMs(queue, job.retryCount);
      return;
    }
    job.state = 'failed';
    if (!queue.deadLetter) return;
    const dead: StoredJob = {
      id: randomUUID(),
      queue: deadLetterQueue(queue.name),
      data: job.data,
      ...(job.key === undefined ? {} : { key: job.key }),
      priority: job.priority,
      startAfter: 0,
      state: 'created',
      retryCount: 0,
      createdAt: this.#now().getTime(),
      error,
      source: queue.name,
    };
    this.#jobs.set(dead.id, dead);
  }

  async #tick() {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      await this.#fireSchedules();
      for (const worker of this.#workers.values()) {
        while (worker.running < worker.concurrency) {
          const job = this.#next(worker.queue);
          if (!job) break;
          void this.#run(worker, job);
        }
      }
    } finally {
      this.#ticking = false;
    }
  }
}
