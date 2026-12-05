import { useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();

export const runChanged = () => {
  version += 1;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useRunChanges = () => useSyncExternalStore(subscribe, () => version);
