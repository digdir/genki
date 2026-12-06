import {
  knowledgeIngestQueue,
  knowledgeKeys,
  type Job,
  type JobQueue,
  type QueueWork,
} from '@genai/jobs';
import type { IngestionExecution } from '@genai/providers-postgres';

/** How many times a run's ingest job is handed back on a shutdown before a stop fails it as before (Q9). */
export const handBackLimit = 10;

/** A job handed back, or one that gives way while the worker starts, starts again this much later. */
export const handBackDelayMs = 30_000;

type IngestJob = Job<{ run: string; tenant: string }>;

export interface HandBackDeps {
  /** Aborted when the worker is told to stop, before its queues stop (issue 1416). */
  shutdown: AbortSignal;
  /** Whether the worker is still starting: its catalog is not read yet. */
  starting(): boolean;
  /** The platform server's queue, where `knowledge.ingest` lives. */
  queue: Pick<JobQueue, 'sendAgain'>;
  /** The run as its record says: its dataset and pipeline name the job's key. */
  records: { find(id: string): Promise<IngestionExecution | undefined> };
  /** How often the run's job was handed back, and one more counted once it is. */
  handBacks: {
    handBacksOf(run: { id: string; dataset: string }): Promise<number>;
    handBack(run: { id: string; dataset: string }): Promise<number>;
  };
  log?: (msg: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
}

/** Ingest work that hands its job back on a shutdown, or while starting, using no retry (issue 1416). */
export const handingBack = (
  work: QueueWork<IngestJob['data']>,
  deps: HandBackDeps,
): QueueWork<IngestJob['data']> => {
  const now = () => deps.now?.() ?? new Date();
  const sendAgain = async (job: IngestJob, run: IngestionExecution | undefined) =>
    deps.queue.sendAgain(knowledgeIngestQueue, job, {
      ...(job.key
        ? { key: job.key }
        : run
          ? { key: knowledgeKeys.ingest({ dataset: run.dataset, id: run.pipeline }) }
          : {}),
      startAfter: new Date(now().getTime() + handBackDelayMs),
    });
  return {
    ...work,
    handler: async (job) => {
      if (deps.starting()) {
        await sendAgain(job, await deps.records.find(job.data.run));
        deps.log?.('knowledge job gives way while the worker starts', {
          queue: job.queue,
          job: job.id,
          run: job.data.run,
        });
        return;
      }
      try {
        await work.handler({ ...job, signal: AbortSignal.any([job.signal, deps.shutdown]) });
      } catch (error) {
        if (!deps.shutdown.aborted) throw error;
        const run = await deps.records.find(job.data.run);
        if (!run) throw error;
        const before = await deps.handBacks.handBacksOf(run);
        if (before >= handBackLimit) {
          deps.log?.('knowledge job not handed back', {
            job: job.id,
            run: run.id,
            handBacks: before,
            limit: handBackLimit,
          });
          throw error;
        }
        // Counted once sent: a job pg-boss already failed is not sent again, and uses its retry.
        await sendAgain(job, run);
        const handBacks = await deps.handBacks.handBack(run);
        deps.log?.('knowledge job handed back', {
          job: job.id,
          run: run.id,
          handBacks,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    },
  };
};

type SendAgain = Pick<JobQueue, 'sendAgain'>;

/** A queue whose sends wait until the platform queue is open: a job can come before openWorkerJobs returns. */
export const queueOnceOpen = (): { open(queue: SendAgain): void; queue: SendAgain } => {
  let open: (queue: SendAgain) => void = () => undefined;
  const opened = new Promise<SendAgain>((resolve) => {
    open = resolve;
  });
  return {
    open: (queue) => open(queue),
    queue: {
      sendAgain: async (queue, job, options) => (await opened).sendAgain(queue, job, options),
    },
  };
};
