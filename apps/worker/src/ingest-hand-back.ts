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
  /** Counts one more hand-back of the run's job, and gives the count with it. */
  handBacks: { handBack(run: { id: string; dataset: string }): Promise<number> };
  log?: (msg: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
}

/**
 * The `knowledge.ingest` work of a worker that hands its running job back when it is told to stop,
 * and gives way to a job that comes while it is still starting, each without using one of the job's
 * retries (issue 1416): a shutdown is not a failure. The handler sees the shutdown in its job's
 * signal, so a listing stops at once, inside the queue's own grace before it fails what still runs.
 * A run handed back more than `handBackLimit` times fails on the next stop as before; a crash, which
 * runs nothing here, ends in the queue's heartbeat and a retry.
 */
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
        const handBacks = await deps.handBacks.handBack(run);
        if (handBacks > handBackLimit) {
          deps.log?.('knowledge job not handed back', {
            job: job.id,
            run: run.id,
            handBacks,
            limit: handBackLimit,
          });
          throw error;
        }
        await sendAgain(job, run);
        deps.log?.('knowledge job handed back', { job: job.id, run: run.id, handBacks });
      }
    },
  };
};
