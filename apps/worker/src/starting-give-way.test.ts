import {
  knowledgeConvertQueue,
  knowledgeDropQueue,
  knowledgeFillQueue,
  knowledgeIndexQueue,
  knowledgeIngestQueue,
  knowledgePush2Queue,
  knowledgeReplaceQueue,
  type Job,
  type JobQueue,
  type QueueDefinition,
  type QueueWork,
} from '@genai/jobs';
import { describe, expect, it } from 'vitest';
import { handBackDelayMs } from './ingest-hand-back.js';
import { givingWayWhileStarting } from './starting-give-way.js';

const now = new Date('2026-11-15T06:57:32Z');
const signal = new AbortController().signal;

/** Work whose handler reads the catalog as the worker does: it throws while the worker starts. */
const reading = (queue: QueueDefinition, starting: { now: boolean }, done: string[]): QueueWork =>
  ({
    queue,
    handler: async (job: Job) => {
      if (starting.now)
        throw new Error('the worker is still starting, so it cannot read the catalog yet');
      done.push(job.id);
    },
  }) as QueueWork;

const harness = (starting: { now: boolean }) => {
  const sentAgain: { queue: string; job: string; key?: string; startAfter: Date }[] = [];
  const queue: Pick<JobQueue, 'sendAgain'> = {
    sendAgain: async (q, job, options) =>
      void sentAgain.push({
        queue: q.name,
        job: job.id,
        ...(options.key === undefined ? {} : { key: options.key }),
        startAfter: options.startAfter,
      }),
  };
  const done: string[] = [];
  const wrap = (q: QueueDefinition) =>
    givingWayWhileStarting(reading(q, starting, done), {
      starting: () => starting.now,
      queue,
      now: () => now,
    });
  return { sentAgain, done, wrap };
};

const jobOf = (queue: QueueDefinition, key: string): Job => ({
  id: `${queue.name}-job`,
  queue: queue.name,
  data: {},
  retryCount: 2,
  signal,
  key,
});

describe('givingWayWhileStarting', () => {
  it('a job of every queue that reads the catalog gives way while the worker starts, under its key', async () => {
    const starting = { now: true };
    const h = harness(starting);
    const queues = [
      knowledgePush2Queue,
      knowledgeIndexQueue,
      knowledgeFillQueue,
      knowledgeReplaceQueue,
      knowledgeDropQueue,
    ];
    for (const q of queues)
      await expect(h.wrap(q).handler(jobOf(q, `${q.name}#key`))).resolves.toBeUndefined();
    expect(h.sentAgain).toEqual(
      queues.map((q) => ({
        queue: q.name,
        job: `${q.name}-job`,
        key: `${q.name}#key`,
        startAfter: new Date(now.getTime() + handBackDelayMs),
      })),
    );
    expect(h.done).toEqual([]);

    starting.now = false;
    await h.wrap(knowledgeFillQueue).handler(jobOf(knowledgeFillQueue, 'k'));
    expect(h.done).toEqual([`${knowledgeFillQueue.name}-job`]);
    expect(h.sentAgain).toHaveLength(queues.length);
  });

  it('an ingest or convert job is left to its own handling', () => {
    const h = harness({ now: true });
    for (const q of [knowledgeIngestQueue, knowledgeConvertQueue(1)]) {
      const work = reading(q, { now: true }, []);
      expect(
        givingWayWhileStarting(work, {
          starting: () => true,
          queue: { sendAgain: async () => undefined },
        }),
      ).toBe(work);
    }
    expect(h.sentAgain).toEqual([]);
  });
});
