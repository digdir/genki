// Where an assistant remembers the reader's choices, as kunnskapsassistenten does in its own keys:
// the panels' layout, the filter, the collection, the display level and the experiments. The host
// gives the storage; without one, nothing is kept past the page.
import { useCallback, useEffect, useState } from 'react';

export interface AssistantStorage {
  read(key: string): unknown;
  write(key: string, value: unknown): void;
  remove(key: string): void;
  /** Another tab changed `key`. Returns the unsubscribe. */
  subscribe?(key: string, change: () => void): () => void;
}

/** The browser's localStorage under a prefix, followed across tabs. Silent where it is closed. */
export const browserStorage = (prefix: string): AssistantStorage => ({
  read: (key) => {
    try {
      const raw = localStorage.getItem(`${prefix}${key}`);
      return raw === null ? undefined : (JSON.parse(raw) as unknown);
    } catch {
      return undefined;
    }
  },
  write: (key, value) => {
    try {
      localStorage.setItem(`${prefix}${key}`, JSON.stringify(value));
    } catch {
      // A private window: the choice lasts for the page.
    }
  },
  remove: (key) => {
    try {
      localStorage.removeItem(`${prefix}${key}`);
    } catch {
      // Not writable.
    }
  },
  subscribe: (key, change) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === `${prefix}${key}`) change();
    };
    addEventListener('storage', onStorage);
    return () => removeEventListener('storage', onStorage);
  },
});

/**
 * A value kept in the storage under `key`, read once and again when another tab changes it.
 * `parse` turns what is stored into the value, or the fallback for anything else; `store` turns the
 * value into what is stored, for a value JSON cannot hold as it is, such as a Map.
 */
export const useStoredValue = <T>(
  storage: AssistantStorage | undefined,
  key: string,
  parse: (stored: unknown) => T,
  store?: (value: T) => unknown,
  // Starts from the fallback, leaving what is stored as it is until the value is set.
  fresh = false,
) => {
  const [value, setValue] = useState<T>(() => parse(fresh ? undefined : storage?.read(key)));
  useEffect(
    () => storage?.subscribe?.(key, () => setValue(parse(storage.read(key)))),
    // `parse` is the caller's constant.
    [storage, key],
  );
  const set = useCallback(
    (next: T) => {
      setValue(next);
      storage?.write(key, store ? store(next) : next);
    },
    [storage, key],
  );
  return [value, set] as const;
};

/**
 * Where the reader's note is kept: under the signed-in person's own key, so another person in the
 * same browser never reads it. With no person known, nowhere: the note lasts for the page.
 */
export const noteStorage = (
  storage: AssistantStorage | undefined,
  person: string | undefined,
): { storage: AssistantStorage | undefined; key: string } =>
  person ? { storage, key: `notes.${person}` } : { storage: undefined, key: 'notes' };

const draftKey = (service: string) => `assistant.${service}.signedOutDraft`;
const draftLifeMs = 30 * 60_000;

/** The unsent question, kept in the tab for the same person while they sign in again. */
export const signedOutDraft = {
  read: (service: string, owner: string | undefined, now = Date.now()) => {
    try {
      const raw = sessionStorage.getItem(draftKey(service));
      if (!raw || !owner) return '';
      const kept = JSON.parse(raw) as { owner?: unknown; savedAt?: unknown; text?: unknown };
      const age = typeof kept.savedAt === 'number' ? now - kept.savedAt : -1;
      return kept.owner === owner && age >= 0 && age <= draftLifeMs && typeof kept.text === 'string'
        ? kept.text
        : '';
    } catch {
      return '';
    }
  },
  write: (service: string, owner: string, text: string, now = Date.now()) => {
    try {
      if (text.trim())
        sessionStorage.setItem(draftKey(service), JSON.stringify({ owner, savedAt: now, text }));
      else sessionStorage.removeItem(draftKey(service));
    } catch {
      return;
    }
  },
  remove: (service: string) => {
    try {
      sessionStorage.removeItem(draftKey(service));
    } catch {
      return;
    }
  },
};
