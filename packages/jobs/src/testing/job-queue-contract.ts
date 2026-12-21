import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defineQueue,
  FailedForGood,
  JobQueueError,
  queueWork,
  workQueues,
  type DeadLetterFilter,
  type JobQueue,
  type JobTransaction,
  type QueueDefinition,
} from '../job-queue.js';

export interface OpenTransaction {
  transaction: JobTransaction;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export interface JobQueueTarget {
  queue: JobQueue;
  transaction(): Promise<OpenTransaction>;
  withPlatformAccess<T>(read: (transaction?: JobTransaction) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

const payload = z.strictObject({ tenant: z.string().regex(/^\d{9}$/), item: z.string() });

type Payload = z.infer<typeof payload>;

const contractQueue = (name: string, overrides: Partial<QueueDefinition<Payload>> = {}) =>
  defineQueue<Payload>({
    name: `contract.${name}`,
    policy: 'standard',
    payload,
    expireInSeconds: 60,
    heartbeatSeconds: 10,
    retryLimit: 0,
    deadLetter: true,
    ...overrides,
  });

export const contractQueues = {
  plain: contractQueue('plain'),
  transactional: contractQueue('transactional'),
  failing: contractQueue('failing', { retryLimit: 1 }),
  failedForGood: contractQueue('failed-for-good', { retryLimit: 2 }),
  redriven: contractQueue('redriven'),
  tenants: contractQueue('tenants'),
  cancelled: contractQueue('cancelled'),
  keyed: contractQueue('keyed', { policy: 'short' }),
  rekeyed: contractQueue('rekeyed', { policy: 'short' }),
  carried: contractQueue('carried'),
  prioritised: contractQueue('prioritised'),
  expiring: contractQueue('expiring', { expireInSeconds: 11, retryLimit: 1 }),
  listed: contractQueue('listed'),
  alsoListed: contractQueue('also-listed'),
  givingWay: contractQueue('giving-way', { policy: 'exclusive', retryLimit: 2 }),
  retimed: contractQueue('retimed'),
  retimedByPriority: contractQueue('retimed-by-priority'),
  concurrent: contractQueue('concurrent', { policy: 'exclusive' }),
};

export const waitFor = async <T>(
  read: () => Promise<T> | T,
  timeoutMs = 15_000,
): Promise<NonNullable<T>> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ORG_A = '991825827';
const ORG_B = '889640782';

export const describeJobQueueContract = (
  name: string,
  open: (queues: QueueDefinition[]) => Promise<JobQueueTarget>,
) =>
  describe(`job queue contract: ${name}`, () => {
    let target: JobQueueTarget;
    const q = contractQueues;

    const deadLetters = (queue: QueueDefinition, filter: DeadLetterFilter = {}) =>
      target.withPlatformAccess((transaction) =>
        target.queue.deadLetters(queue, { ...filter, ...(transaction ? { transaction } : {}) }),
      );
    const counts = (queues: QueueDefinition[]) =>
      target.withPlatformAccess((transaction) =>
        target.queue.counts(queues, transaction ? { transaction } : {}),
      );

    beforeAll(async () => {
      target = await open(Object.values(contractQueues));
    }, 60_000);

    afterAll(async () => {
      await target?.queue.stop();
      await target?.close?.();
    });

    it('a queue refuses a payload its schema does not admit', async () => {
      await expect(
        target.queue.send(q.plain, {
          tenant: ORG_A,
          item: 'a',
          text: 'the whole document',
        } as Payload),
      ).rejects.toThrow(JobQueueError);
      await expect(target.queue.send(q.plain, { tenant: 'acme', item: 'a' })).rejects.toThrow(
        JobQueueError,
      );
    });

    it('job payloads hold no content', async () => {
      const title = { tenant: ORG_A, item: 'Årsrapport 2023 for Digitaliseringsdirektoratet' };
      await expect(target.queue.send(q.plain, title)).rejects.toThrow(/keys, never content/);
      await expect(
        target.queue.send(q.plain, { tenant: ORG_A, item: 'x'.repeat(129) }),
      ).rejects.toThrow(/keys, never content/);
    });

    it('works a sent job once with its data', async () => {
      const seen: string[] = [];
      await target.queue.work(q.plain, async (job) => {
        seen.push(`${job.data.tenant}/${job.data.item}`);
      });
      await target.queue.send(q.plain, { tenant: ORG_A, item: 'once' });
      await waitFor(() => seen.length === 1);
      await pause(1_000);
      expect(seen).toEqual([`${ORG_A}/once`]);
    });

    it('a queue worked eight at a time runs eight jobs at once, each under its own key', async () => {
      let running = 0;
      let most = 0;
      let done = 0;
      await workQueues(target.queue, [
        queueWork(
          q.concurrent,
          async () => {
            running += 1;
            most = Math.max(most, running);
            await pause(1_500);
            running -= 1;
            done += 1;
          },
          { concurrency: 8 },
        ),
      ]);
      for (let i = 0; i < 16; i += 1)
        await target.queue.send(
          q.concurrent,
          { tenant: ORG_A, item: `doc-${i}` },
          { key: `doc-${i}` },
        );
      await waitFor(() => done === 16, 30_000);
      expect(most).toBe(8);
    }, 40_000);

    it("works every queue on the worker's list with its own handler", async () => {
      const seen: string[] = [];
      await workQueues(target.queue, [
        queueWork(q.listed, async (job) => {
          seen.push(`listed/${job.data.item}`);
        }),
        queueWork(q.alsoListed, async (job) => {
          seen.push(`also-listed/${job.data.item}`);
        }),
      ]);
      await target.queue.send(q.listed, { tenant: ORG_A, item: 'a' });
      await target.queue.send(q.alsoListed, { tenant: ORG_A, item: 'b' });
      await waitFor(() => seen.length === 2);
      expect(seen.sort()).toEqual(['also-listed/b', 'listed/a']);
    });

    it('a job sent in a rolled-back transaction does not exist', async () => {
      const rolledBack = await target.transaction();
      await target.queue.send(
        q.transactional,
        { tenant: ORG_A, item: 'rolled-back' },
        { transaction: rolledBack.transaction },
      );
      await rolledBack.rollback();
      const committed = await target.transaction();
      await target.queue.send(
        q.transactional,
        { tenant: ORG_A, item: 'committed' },
        { transaction: committed.transaction },
      );
      await committed.commit();
      const seen: string[] = [];
      await target.queue.work(q.transactional, async (job) => {
        seen.push(job.data.item);
      });
      await waitFor(() => seen.length === 1);
      await pause(1_000);
      expect(seen).toEqual(['committed']);
    });

    it('a job that keeps failing ends in the dead-letter queue', async () => {
      let attempts = 0;
      await target.queue.work(q.failing, async () => {
        attempts += 1;
        throw new Error('the source answered 503');
      });
      await target.queue.send(q.failing, { tenant: ORG_A, item: 'broken' });
      const [dead] = await waitFor(async () => {
        const letters = await deadLetters(q.failing);
        return letters.length ? letters : undefined;
      });
      expect(attempts).toBe(2);
      expect(dead).toMatchObject({
        queue: q.failing.name,
        data: { tenant: ORG_A, item: 'broken' },
        error: expect.stringContaining('the source answered 503'),
      });
      const [failing] = await counts([q.failing]);
      expect(failing).toMatchObject({ queue: q.failing.name, deadLetters: 1 });
    });

    it('a job that failed for good goes to the dead-letter queue without its retries', async () => {
      let attempts = 0;
      await target.queue.work(q.failedForGood, async () => {
        attempts += 1;
        throw new FailedForGood(new Error('the source refused the listing'));
      });
      await target.queue.send(q.failedForGood, { tenant: ORG_A, item: 'refused' });
      const [dead] = await waitFor(async () => {
        const letters = await deadLetters(q.failedForGood);
        return letters.length ? letters : undefined;
      });
      expect(attempts).toBe(1);
      expect(dead).toMatchObject({
        queue: q.failedForGood.name,
        data: { tenant: ORG_A, item: 'refused' },
        error: expect.stringContaining('the source refused the listing'),
      });
    });

    it('sending a dead letter back works the job again', async () => {
      let fixed = false;
      const done: string[] = [];
      await target.queue.work(q.redriven, async (job) => {
        if (!fixed) throw new Error('not yet');
        done.push(job.data.item);
      });
      await target.queue.send(q.redriven, { tenant: ORG_A, item: 'later' });
      const letters = await waitFor(async () => {
        const found = await deadLetters(q.redriven);
        return found.length ? found : undefined;
      });
      fixed = true;
      expect(
        await target.queue.redrive(
          q.redriven,
          letters.map((l) => l.id),
        ),
      ).toBe(1);
      await waitFor(() => done.length === 1);
      expect(done).toEqual(['later']);
      expect(await deadLetters(q.redriven)).toEqual([]);
    });

    it('lists dead letters per organisation', async () => {
      await target.queue.work(q.tenants, async () => {
        throw new Error('failed');
      });
      await target.queue.send(q.tenants, { tenant: ORG_A, item: 'a' });
      await target.queue.send(q.tenants, { tenant: ORG_B, item: 'b' });
      await waitFor(async () => (await deadLetters(q.tenants)).length === 2);
      const forB = await deadLetters(q.tenants, { tenant: ORG_B });
      expect(forB.map((letter) => letter.data)).toEqual([{ tenant: ORG_B, item: 'b' }]);
    });

    it('never works a cancelled job', async () => {
      const id = await target.queue.send(q.cancelled, { tenant: ORG_A, item: 'stop' });
      expect(id).toEqual(expect.any(String));
      await target.queue.cancel(q.cancelled, String(id));
      const seen: string[] = [];
      await target.queue.work(q.cancelled, async (job) => {
        seen.push(job.data.item);
      });
      await target.queue.send(q.cancelled, { tenant: ORG_A, item: 'go' });
      await waitFor(() => seen.length === 1);
      await pause(1_000);
      expect(seen).toEqual(['go']);
    });

    it('holds one queued job per key on a short queue', async () => {
      const first = await target.queue.send(q.keyed, { tenant: ORG_A, item: '1' }, { key: 'f' });
      const second = await target.queue.send(q.keyed, { tenant: ORG_A, item: '2' }, { key: 'f' });
      const other = await target.queue.send(q.keyed, { tenant: ORG_A, item: '3' }, { key: 'g' });
      expect(first).toEqual(expect.any(String));
      expect(second).toBeNull();
      expect(other).toEqual(expect.any(String));
    });

    it('holds one queued job per key inside a transaction', async () => {
      const open = await target.transaction();
      const first = await target.queue.send(
        q.keyed,
        { tenant: ORG_A, item: '4' },
        { key: 'h', transaction: open.transaction },
      );
      const second = await target.queue.send(
        q.keyed,
        { tenant: ORG_A, item: '5' },
        { key: 'h', transaction: open.transaction },
      );
      await open.commit();
      expect(first).toEqual(expect.any(String));
      expect(second).toBeNull();
      expect(
        await target.queue.send(q.keyed, { tenant: ORG_A, item: '6' }, { key: 'h' }),
      ).toBeNull();
    });

    it('sending a dead letter back keeps its key, and leaves it while another job holds the key', async () => {
      let fixed = false;
      const done: string[] = [];
      await target.queue.work(q.rekeyed, async (job) => {
        if (!fixed) throw new Error('not yet');
        done.push(job.data.item);
      });
      await target.queue.send(q.rekeyed, { tenant: ORG_A, item: 'held' }, { key: 'k1' });
      await target.queue.send(q.rekeyed, { tenant: ORG_A, item: 'free' }, { key: 'k2' });
      const letters = await waitFor(async () => {
        const found = await deadLetters(q.rekeyed);
        return found.length === 2 ? found : undefined;
      });
      const holder = await target.queue.send(
        q.rekeyed,
        { tenant: ORG_A, item: 'holder' },
        { key: 'k1', startAfter: new Date(Date.now() + 60 * 60_000) },
      );
      expect(holder).toEqual(expect.any(String));
      fixed = true;
      expect(
        await target.queue.redrive(
          q.rekeyed,
          letters.map((l) => l.id),
        ),
      ).toBe(1);
      await waitFor(() => done.length === 1);
      await pause(1_000);
      expect(done).toEqual(['free']);
    });

    it('a worked job carries the key it was sent with, also after a dead letter and a redrive', async () => {
      let fixed = false;
      const keys: (string | undefined)[] = [];
      await target.queue.work(q.carried, async (job) => {
        keys.push(job.key);
        if (!fixed) throw new Error('not yet');
      });
      await target.queue.send(q.carried, { tenant: ORG_A, item: 'keyed' }, { key: 'k:a:1' });
      const letters = await waitFor(async () => {
        const found = await deadLetters(q.carried);
        return found.length ? found : undefined;
      });
      fixed = true;
      await target.queue.redrive(
        q.carried,
        letters.map((l) => l.id),
      );
      await waitFor(() => keys.length === 2);
      expect(keys).toEqual(['k:a:1', 'k:a:1']);
    });

    it('takes jobs in priority order', async () => {
      for (const priority of [1, 10, 5])
        await target.queue.send(
          q.prioritised,
          { tenant: ORG_A, item: String(priority) },
          { priority },
        );
      const order: string[] = [];
      await target.queue.work(q.prioritised, async (job) => {
        order.push(job.data.item);
      });
      await waitFor(() => order.length === 3);
      expect(order).toEqual(['10', '5', '1']);
    });

    it('a writer sent again later uses none of its retries', async () => {
      const attempts: { retryCount: number; at: number }[] = [];
      const key = 'g-1#7';
      await target.queue.work(q.givingWay, async (job) => {
        attempts.push({ retryCount: job.retryCount, at: Date.now() });
        if (attempts.length === 1)
          await target.queue.sendAgain(q.givingWay, job, {
            key,
            startAfter: new Date(Date.now() + 1_500),
          });
      });
      await target.queue.send(q.givingWay, { tenant: ORG_A, item: 'busy' }, { key });
      await waitFor(() => attempts.length === 2, 20_000);
      expect(attempts.map((a) => a.retryCount)).toEqual([0, 0]);
      expect((attempts[1]?.at ?? 0) - (attempts[0]?.at ?? 0)).toBeGreaterThanOrEqual(1_000);
      expect(await deadLetters(q.givingWay)).toEqual([]);
    }, 30_000);

    it('moving the start of waiting jobs lets them start then', async () => {
      const seen: string[] = [];
      await target.queue.send(
        q.retimed,
        { tenant: ORG_A, item: 'tonight' },
        { startAfter: new Date(Date.now() + 3_600_000) },
      );
      await target.queue.work(q.retimed, async (job) => {
        seen.push(job.data.item);
      });
      await pause(1_000);
      expect(seen).toEqual([]);
      expect(await target.queue.retime([q.retimed], new Date())).toBe(1);
      await waitFor(() => seen.length === 1);
      expect(seen).toEqual(['tonight']);
    }, 30_000);

    it('moving the start of waiting jobs of one priority leaves the others where they are', async () => {
      const seen: string[] = [];
      const later = new Date(Date.now() + 3_600_000);
      await target.queue.send(
        q.retimedByPriority,
        { tenant: ORG_A, item: 'replacement' },
        { startAfter: later, priority: 0 },
      );
      await target.queue.send(
        q.retimedByPriority,
        { tenant: ORG_A, item: 'run' },
        { startAfter: later, priority: 2 },
      );
      await target.queue.work(q.retimedByPriority, async (job) => {
        seen.push(job.data.item);
      });
      expect(await target.queue.retime([q.retimedByPriority], new Date(), { priority: 0 })).toBe(1);
      await waitFor(() => seen.length === 1);
      await pause(1_000);
      expect(seen).toEqual(['replacement']);
    }, 30_000);

    it('an attempt that runs past its expiry is aborted and retried', async () => {
      const attempts: string[] = [];
      await target.queue.work(q.expiring, async (job) => {
        if (job.retryCount > 0) {
          attempts.push(`done#${job.retryCount}`);
          return;
        }
        if (!job.signal.aborted)
          await new Promise((resolve) =>
            job.signal.addEventListener('abort', resolve, { once: true }),
          );
        attempts.push('aborted#0');
      });
      await target.queue.send(q.expiring, { tenant: ORG_A, item: 'slow' });
      await waitFor(() => attempts.length === 2, 30_000);
      expect(attempts).toEqual(['aborted#0', 'done#1']);
    }, 40_000);
  });
