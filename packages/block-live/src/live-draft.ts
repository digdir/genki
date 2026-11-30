import {
  liveDraftPath,
  parseLiveEvent,
  type LiveEntry,
  type LiveEvent,
  type LivePresence,
  type LiveProposal,
} from './protocol.js';
import { sseData } from './sse.js';

export type LiveApplied = { ok: true } | { ok: false; conflicts: unknown[] };

export interface LiveSession<Op> {
  readonly revision: number;
  receive(entries: LiveEntry<Op>[]): void;
  applyAt(baseRevision: number, ops: Op[]): Promise<LiveApplied>;
  subscribe?(listener: () => void): () => void;
}

export type LiveStatus = 'connecting' | 'live' | 'offline' | 'refused' | 'gone';

export interface LiveDraftState<Op> {
  status: LiveStatus;
  peer?: string;
  others: LivePresence[];
  proposals: LiveProposal<Op>[];
  refusal?: number;
}

export interface LiveDraftOptions<Op> {
  tenant: string;
  block: string;
  draft: string;
  session: LiveSession<Op>;
  fetch?: typeof fetch;
  baseUrl?: string;
  headers?: () => Record<string, string>;
  id?: () => string;
  retryMs?: (attempt: number) => number;
  presenceEveryMs?: number;
  setTimer?: (fn: () => void, ms: number) => () => void;
  onResync?: () => Promise<void>;
  onGone?: () => void;
}

export interface LiveDraft<Op> {
  getState(): LiveDraftState<Op>;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  select(nodes: string[]): void;
  accept(proposal: string, reason: string): Promise<LiveApplied>;
  dismiss(proposal: string, reason: string): Promise<boolean>;
}

const refusals = new Set([401, 403, 404]);

const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

const defaultTimer = (fn: () => void, ms: number) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

export const createLiveDraft = <Op>(options: LiveDraftOptions<Op>): LiveDraft<Op> => {
  const { session } = options;
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const setTimer = options.setTimer ?? defaultTimer;
  const retryMs = options.retryMs ?? ((attempt) => Math.min(30_000, 500 * 2 ** attempt));
  const presenceEveryMs = options.presenceEveryMs ?? 10_000;
  const tab = (options.id ?? randomId)();
  const base = `${options.baseUrl ?? ''}${liveDraftPath(options.tenant, options.block)}`;

  const listeners = new Set<() => void>();
  let state: LiveDraftState<Op> = { status: 'connecting', others: [], proposals: [] };
  let running = false;
  let generation = 0;
  let controller: AbortController | undefined;
  let cancelPresence: (() => void) | undefined;
  let cancelWait: (() => void) | undefined;
  let selection: string[] = [];
  let presenceBusy = false;
  let presenceAgain = false;
  const closed = new Set<string>();

  const publish = (patch: Partial<LiveDraftState<Op>>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const headers = (extra: Record<string, string> = {}) => ({
    ...extra,
    ...(options.headers?.() ?? {}),
  });

  const sendPresence = () => {
    if (!running || state.status !== 'live') return;
    cancelPresence?.();
    cancelPresence = setTimer(sendPresence, presenceEveryMs);
    if (presenceBusy) {
      presenceAgain = true;
      return;
    }
    presenceBusy = true;
    presenceAgain = false;
    void fetcher(`${base}/presence`, {
      method: 'PUT',
      credentials: 'include',
      headers: headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ tab, selection }),
    })
      .catch(() => undefined)
      .finally(() => {
        presenceBusy = false;
        if (presenceAgain) sendPresence();
      });
  };

  const restart = () => controller?.abort();

  let streamed = 0;
  let held: LiveEntry<Op>[] = [];
  let stopWatching: (() => void) | undefined;
  const handOver = () => {
    held = held.filter((entry) => entry.revision > session.revision);
    if (held.length === 0) return;
    session.receive(held);
    held = held.filter((entry) => entry.revision > session.revision);
  };

  const onEntry = (entry: LiveEntry<Op>) => {
    if (entry.revision <= streamed) return;
    if (entry.revision > streamed + 1) return restart();
    streamed = entry.revision;
    held.push(entry);
    handOver();
  };

  const onEvent = async (event: LiveEvent<Op>) => {
    switch (event.type) {
      case 'hello':
        publish({
          status: 'live',
          peer: event.peer,
          others: event.presence.filter((p) => p.peer !== event.peer),
          proposals: event.proposals.filter((p) => !closed.has(p.id)),
        });
        sendPresence();
        return;
      case 'entry':
        onEntry(event.entry);
        return;
      case 'resync':
        await options.onResync?.();
        restart();
        return;
      case 'gone':
        running = false;
        publish({ status: 'gone' });
        options.onGone?.();
        restart();
        return;
      case 'presence':
        if (event.presence.peer === state.peer) return;
        publish({
          others: [...state.others.filter((p) => p.peer !== event.presence.peer), event.presence],
        });
        return;
      case 'left':
        publish({ others: state.others.filter((p) => p.peer !== event.peer) });
        return;
      case 'proposal':
        if (closed.has(event.proposal.id)) return;
        publish({
          proposals: [...state.proposals.filter((p) => p.id !== event.proposal.id), event.proposal],
        });
        return;
      case 'proposal-closed':
        publish({ proposals: state.proposals.filter((p) => p.id !== event.id) });
        return;
      case 'end':
        return;
    }
  };

  const connect = async () => {
    const mine = generation;
    const current = () => running && generation === mine;
    let attempt = 0;
    while (current()) {
      controller = new AbortController();
      streamed = session.revision;
      held = [];
      let failed = false;
      try {
        const query = new URLSearchParams({
          draft: options.draft,
          since: String(session.revision),
          tab,
        });
        const response = await fetcher(`${base}/live?${query.toString()}`, {
          credentials: 'include',
          headers: headers({ accept: 'text/event-stream' }),
          signal: controller.signal,
        });
        if (!current()) return;
        if (refusals.has(response.status)) {
          running = false;
          publish({ status: 'refused', refusal: response.status });
          return;
        }
        if (!response.ok || !response.body) failed = true;
        else {
          attempt = 0;
          for await (const data of sseData(response.body, controller.signal)) {
            if (!current()) return;
            const event = parseLiveEvent<Op>(data);
            if (event) await onEvent(event);
          }
        }
      } catch {
        failed = !controller.signal.aborted;
      }
      if (!current()) return;
      publish({ status: 'offline' });
      if (failed) {
        attempt += 1;
        await new Promise<void>((resolve) => {
          cancelWait = setTimer(resolve, retryMs(attempt));
        });
      }
    }
  };

  const hide = (id: string) => {
    const proposal = state.proposals.find((p) => p.id === id);
    closed.add(id);
    publish({ proposals: state.proposals.filter((p) => p.id !== id) });
    return proposal;
  };

  const show = (id: string, proposal: LiveProposal<Op> | undefined) => {
    closed.delete(id);
    if (proposal && !state.proposals.some((p) => p.id === id))
      publish({ proposals: [...state.proposals, proposal] });
  };

  const close = async (id: string, outcome: 'accepted' | 'dismissed', reason: string) => {
    const response = await fetcher(`${base}/proposals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: headers({
        'content-type': 'application/json',
        'change-reason': encodeURIComponent(reason),
      }),
      body: JSON.stringify({ outcome }),
    }).catch(() => undefined);
    return response?.ok === true;
  };

  const notTaken: LiveApplied = { ok: false, conflicts: [] };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => {
      if (running) return;
      running = true;
      generation += 1;
      stopWatching ??= session.subscribe?.(handOver);
      publish({ status: 'connecting' });
      void connect();
    },
    stop: () => {
      running = false;
      stopWatching?.();
      stopWatching = undefined;
      controller?.abort();
      cancelPresence?.();
      cancelWait?.();
    },
    select: (nodes) => {
      selection = nodes.slice(0, 20);
      sendPresence();
    },
    accept: async (id, reason) => {
      const proposal = state.proposals.find((p) => p.id === id);
      if (!proposal) return notTaken;
      hide(id);
      const applied = await session
        .applyAt(proposal.baseRevision, proposal.ops)
        .catch(() => notTaken);
      if (!applied.ok || !(await close(id, 'accepted', reason))) show(id, proposal);
      return applied;
    },
    dismiss: async (id, reason) => {
      const proposal = hide(id);
      const done = await close(id, 'dismissed', reason);
      if (!done) show(id, proposal);
      return done;
    },
  };
};
