import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore, type ConfigEntryStore } from './config-store.js';
import { serviceLock } from './service-lock.js';

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

describe('the per-service lock', () => {
  it('work on one service waits for earlier work on the same service', async () => {
    const lock = serviceLock(new InMemoryConfigEntryStore());
    const first = gate();
    const order: string[] = [];
    const a = lock('t', 's', async () => {
      await first.opened;
      order.push('publish');
    });
    const b = lock('t', 's', async () => {
      order.push('rollback');
    });
    await Promise.resolve();
    first.open();
    await Promise.all([a, b]);

    expect(order).toEqual(['publish', 'rollback']);
  });

  it('work on another service does not wait', async () => {
    const lock = serviceLock(new InMemoryConfigEntryStore());
    const first = gate();
    const held = lock('t', 's', () => first.opened);

    await expect(lock('t', 'other', async () => 'done')).resolves.toBe('done');
    first.open();
    await held;
  });

  it('every place that locks a service on the same store shares the lock', async () => {
    const store = new InMemoryConfigEntryStore();
    const first = gate();
    const order: string[] = [];
    const a = serviceLock(store)('t', 's', async () => {
      await first.opened;
      order.push('publish');
    });
    const b = serviceLock(store)('t', 's', async () => {
      order.push('rollback');
    });
    first.open();
    await Promise.all([a, b]);

    expect(order).toEqual(['publish', 'rollback']);
  });

  it('a failed holder releases the lock for the next', async () => {
    const lock = serviceLock(new InMemoryConfigEntryStore());
    const failed = lock('t', 's', async () => {
      throw new Error('gate check failed');
    });

    await expect(failed).rejects.toThrow('gate check failed');
    await expect(lock('t', 's', async () => 'next')).resolves.toBe('next');
  });

  it("holds the store's cross-replica lock for the service around the work", async () => {
    const taken: string[] = [];
    const store: ConfigEntryStore = Object.assign(new InMemoryConfigEntryStore(), {
      exclusive: async <T>(key: string, work: () => Promise<T>) => {
        taken.push(key);
        return work();
      },
    });

    await expect(serviceLock(store)('t', 's', async () => 'done')).resolves.toBe('done');
    expect(taken).toEqual(['service:t/s']);
  });
});
