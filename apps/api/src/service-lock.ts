import type { ConfigEntryStore } from './config-store.js';

interface Held {
  tail: Promise<unknown>;
  holders: number;
}

const locksByStore = new WeakMap<ConfigEntryStore, Map<string, Held>>();

export const serviceLock = (entries: ConfigEntryStore) => {
  let locks = locksByStore.get(entries);
  if (!locks) {
    locks = new Map();
    locksByStore.set(entries, locks);
  }
  const held = locks;
  return async <T>(tenant: string, service: string, work: () => Promise<T>): Promise<T> => {
    const key = `${tenant}\u0000${service}`;
    const lock = held.get(key) ?? { tail: Promise.resolve(), holders: 0 };
    lock.holders += 1;
    held.set(key, lock);
    const exclusive = entries.exclusive?.bind(entries);
    const guarded = exclusive ? () => exclusive(`service:${tenant}/${service}`, work) : work;
    const next = lock.tail.then(guarded, guarded);
    lock.tail = next.catch(() => undefined);
    try {
      return await next;
    } finally {
      lock.holders -= 1;
      if (lock.holders === 0) held.delete(key);
    }
  };
};
