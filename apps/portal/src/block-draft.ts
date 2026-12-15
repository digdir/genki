import {
  createDraftSession,
  type Conflict,
  type DraftEntry,
  type DraftSession,
  type Op,
} from '@genai/block-ops';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError } from './api/error';
import type { BlockDraftsApi, BlockDraftView, BlockEdition } from './api/block-drafts';

export interface BlockDraftOptions {
  reason: string;
  autosaveMs?: number;
  retryMs?: number;
  client?: string;
}

export type BlockDraftLoad =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'ready'; view: BlockDraftView }
  | { status: 'failed'; error: unknown };

const none = () => () => undefined;

export const useBlockDraft = (
  api: BlockDraftsApi,
  tenant: string,
  id: string,
  options: BlockDraftOptions,
) => {
  const { reason, autosaveMs = 800, retryMs = 5000, client } = options;
  const [load, setLoad] = useState<BlockDraftLoad>({ status: 'loading' });
  const [session, setSession] = useState<DraftSession | undefined>();
  const reasonRef = useRef(reason);
  reasonRef.current = reason;

  const open = useCallback(
    (view: BlockDraftView) => {
      setLoad({ status: 'ready', view });
      setSession(
        createDraftSession({
          draft: {
            id: view.draft,
            revision: view.revision,
            state: { definition: view.definition, source: view.source },
          },
          send: (request) => api.send(tenant, id, request),
          ...(client ? { client } : {}),
        }),
      );
    },
    [api, tenant, id, client],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: 'loading' });
    setSession(undefined);
    api.get(tenant, id, controller.signal).then(open, (error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) setLoad({ status: 'none' });
      else setLoad({ status: 'failed', error });
    });
    return () => controller.abort();
  }, [api, tenant, id, open]);

  const subscribe = session ? session.subscribe : none;
  const versionRef = useRef(0);
  useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        subscribe(() => {
          versionRef.current += 1;
          listener();
        }),
      [subscribe],
    ),
    () => versionRef.current,
  );

  useEffect(() => {
    if (!session) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer || session.status === 'gone') return;
      if (session.pending === 0 && session.status !== 'saving') return;
      timer = setTimeout(
        () => {
          timer = undefined;
          void session.flush().then(schedule);
        },
        session.status === 'offline' ? retryMs : autosaveMs,
      );
    };
    const stop = session.subscribe(schedule);
    return () => {
      stop();
      if (timer) clearTimeout(timer);
      void session.flush();
    };
  }, [session, autosaveMs, retryMs]);

  const start = useCallback(
    async (source?: string) => open(await api.start(tenant, id, reasonRef.current, source)),
    [api, tenant, id, open],
  );

  const catchUp = useCallback(
    async (entries?: DraftEntry[]) => {
      if (!session) return;
      const found = entries ?? (await api.since(tenant, id, session.draft, session.revision)).data;
      session.receive(found);
    },
    [api, tenant, id, session],
  );

  const publish = useCallback(async (): Promise<BlockEdition | undefined> => {
    if (!session) return undefined;
    await session.flush();
    if (session.status !== 'saved') return undefined;
    const edition = await api.publish(
      tenant,
      id,
      session.draft,
      session.revision,
      reasonRef.current,
    );
    setSession(undefined);
    setLoad({ status: 'none' });
    return edition;
  }, [api, tenant, id, session]);

  const discard = useCallback(async () => {
    if (!session) return;
    await api.discard(tenant, id, session.draft, reasonRef.current);
    setSession(undefined);
    setLoad({ status: 'none' });
  }, [api, tenant, id, session]);

  return {
    load,
    state: session?.state,
    status: session?.status,
    revision: session?.revision,
    conflicts: session?.conflicts ?? [],
    problems: session?.problems ?? [],
    canUndo: session?.canUndo ?? false,
    canRedo: session?.canRedo ?? false,
    apply: (ops: Op[], label?: string) => session?.apply(ops, label),
    setSource: (text: string) => session?.setSource(text) ?? [],
    undo: () => session?.undo(),
    redo: () => session?.redo(),
    resolve: (conflict: Conflict, choice: 'mine' | 'theirs') => session?.resolve(conflict, choice),
    flush: () => session?.flush() ?? Promise.resolve(),
    start,
    catchUp,
    publish,
    discard,
  };
};
