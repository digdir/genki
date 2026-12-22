import {
  knowledgeDropQueue,
  knowledgeFillQueue,
  knowledgeIndexQueue,
  knowledgePush2Queue,
  knowledgeReplaceQueue,
  type JobQueue,
  type QueueWork,
} from '@genai/jobs';
import { handBackDelayMs } from './ingest-hand-back.js';

// Catalog readers (issue 583); ingest gives way in its hand-back, convert would lose its priority.
const catalogReaders = new Set(
  [
    knowledgePush2Queue,
    knowledgeIndexQueue,
    knowledgeFillQueue,
    knowledgeReplaceQueue,
    knowledgeDropQueue,
  ].map((queue) => queue.name),
);

export interface GiveWayDeps {
  /** Whether the worker is still starting: its catalog is not read yet. */
  starting(): boolean;
  /** The queue the work is on, as soon as it opens. */
  queue: Pick<JobQueue, 'sendAgain'>;
  log?: (msg: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
}

/** Work that, while the worker starts, sends its job again under its key, using no retry (issue 583). */
export const givingWayWhileStarting = (work: QueueWork, deps: GiveWayDeps): QueueWork =>
  catalogReaders.has(work.queue.name)
    ? {
        ...work,
        handler: async (job) => {
          if (!deps.starting()) return work.handler(job);
          await deps.queue.sendAgain(work.queue, job, {
            ...(job.key === undefined ? {} : { key: job.key }),
            startAfter: new Date((deps.now?.() ?? new Date()).getTime() + handBackDelayMs),
          });
          deps.log?.('knowledge job gives way while the worker starts', {
            queue: job.queue,
            job: job.id,
          });
        },
      }
    : work;
