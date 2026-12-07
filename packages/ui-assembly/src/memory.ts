import { useCallback, useEffect, useRef, useState } from 'react';

export interface AboutYouFields {
  role?: string | undefined;
  subjects?: string[] | undefined;
  note?: string | undefined;
}

export interface RememberedItem {
  id: string;
  text: string;
  project: string | null;
  thread: string | null;
  task: string | null;
  created: number;
}

export interface MemoryView {
  offers: { about: boolean; learn: boolean };
  about: AboutYouFields;
  remember: boolean;
  memories: RememberedItem[];
  retentionDays?: number | undefined;
}

/** `/api/memory` for one service; `load` gives undefined when the service has memory off. */
export interface MemoryApi {
  load(service: string): Promise<MemoryView | undefined>;
  saveAbout(service: string, about: AboutYouFields): Promise<void>;
  setRemember(service: string, remember: boolean): Promise<void>;
  edit(service: string, id: string, text: string): Promise<void>;
  forget(service: string, id: string): Promise<void>;
  forgetAll(service: string): Promise<void>;
}

const saveDelayMs = 600;

/** The reader's memory in the service, kept on screen and saved as they change it. */
export const useUserMemory = (api: MemoryApi | undefined, service: string) => {
  const [view, setView] = useState<MemoryView>();
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<AboutYouFields>({});
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const given = await api.load(service);
      const loaded = given?.offers && Array.isArray(given.memories) ? given : undefined;
      setView(loaded);
      if (loaded) latest.current = loaded.about;
    } catch {
      setView(undefined);
    }
  }, [api, service]);

  useEffect(() => {
    setView(undefined);
    void refresh();
    return () => clearTimeout(pending.current);
  }, [refresh]);

  const changeAbout = useCallback(
    (changes: AboutYouFields, at = saveDelayMs) => {
      if (!api) return;
      latest.current = { ...latest.current, ...changes };
      const next = latest.current;
      setView((was) => was && { ...was, about: next });
      clearTimeout(pending.current);
      pending.current = setTimeout(() => {
        saving.current = api.saveAbout(service, next).catch(() => undefined);
      }, at);
    },
    [api, service],
  );

  const without = (id: string) =>
    setView((was) => was && { ...was, memories: was.memories.filter((m) => m.id !== id) });

  if (!api || !view) return undefined;
  return {
    ...view,
    refresh,
    changeAbout,
    setRemember: (remember: boolean) => {
      setView((was) => was && { ...was, remember });
      void api.setRemember(service, remember).catch(() => refresh());
    },
    edit: (id: string, text: string) => {
      setView(
        (was) =>
          was && { ...was, memories: was.memories.map((m) => (m.id === id ? { ...m, text } : m)) },
      );
      void api.edit(service, id, text).catch(() => refresh());
    },
    forget: async (id: string) => {
      without(id);
      await api.forget(service, id).catch(() => refresh());
    },
    forgetAll: () => {
      clearTimeout(pending.current);
      latest.current = {};
      setView((was) => was && { ...was, about: {}, memories: [] });
      // After a save already sent, so it cannot bring «Om deg» back.
      void saving.current.then(() => api.forgetAll(service)).catch(() => refresh());
    },
  };
};

export type UserMemoryState = ReturnType<typeof useUserMemory>;
