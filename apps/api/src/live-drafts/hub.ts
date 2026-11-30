import type { LiveEntry, LiveEvent, LivePresence, LiveProposal } from '@genai/block-live';
import type { LiveBus } from './bus.js';

export interface DraftLog {
  get(tenant: string, block: string): Promise<{ draft: string; revision: number } | undefined>;
  since(tenant: string, block: string, draft: string, revision: number): Promise<LiveEntry[]>;
}

export interface ProposalSource {
  open(tenant: string, block: string): Promise<LiveProposal[]>;
}

export interface LiveLimits {
  perDraft: number;
  perOwner: number;
  total: number;
  queue: number;
  presenceMs: number;
  pollMs: number;
  presencePerWindow: number;
  presenceWindowMs: number;
}

export const defaultLiveLimits: LiveLimits = {
  perDraft: 50,
  perOwner: 8,
  total: 2000,
  queue: 256,
  presenceMs: 30_000,
  pollMs: 15_000,
  presencePerWindow: 20,
  presenceWindowMs: 10_000,
};

export interface LiveSubscription {
  readonly peer: string;
  events(): AsyncIterable<LiveEvent>;
  close(): void;
}

export type SubscribeResult =
  { ok: true; subscription: LiveSubscription } | { ok: false; reason: 'no-draft' | 'full' };

interface Sub {
  key: string;
  tenant: string;
  block: string;
  draft: string;
  since: number;
  peer: string;
  owner: string;
  queue: LiveEvent[];
  shown: Set<string>;
  ended: boolean;
  wake: (() => void) | undefined;
}

interface BusMessage {
  k: 'draft' | 'presence' | 'proposals';
  t: string;
  b: string;
  p?: LivePresence;
}

const keyOf = (tenant: string, block: string) => JSON.stringify([tenant, block]);

const shown = (entry: LiveEntry & { inverse?: unknown }): LiveEntry =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'inverse')) as LiveEntry;

const isMessage = (value: unknown): value is BusMessage => {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  return (
    (m.k === 'draft' || m.k === 'presence' || m.k === 'proposals') &&
    typeof m.t === 'string' &&
    typeof m.b === 'string'
  );
};

export interface LiveHub {
  subscribe(input: {
    tenant: string;
    block: string;
    draft: string;
    since: number;
    peer: string;
    owner: string;
  }): Promise<SubscribeResult>;
  present(tenant: string, block: string, presence: LivePresence): Promise<boolean>;
  announce(tenant: string, block: string): Promise<void>;
  proposalsChanged(tenant: string, block: string): Promise<void>;
  close(): void;
}

export const createLiveHub = (options: {
  bus: LiveBus;
  log: DraftLog;
  proposals: ProposalSource;
  now?: () => number;
  limits?: Partial<LiveLimits>;
  onError?: (error: unknown) => void;
}): LiveHub => {
  const { bus, log, proposals } = options;
  const now = options.now ?? Date.now;
  const limits = { ...defaultLiveLimits, ...options.limits };
  const onError = options.onError ?? (() => undefined);
  const subs = new Map<string, Set<Sub>>();
  const presence = new Map<string, Map<string, LivePresence>>();
  const presenceSent = new Map<string, number[]>();

  const push = (sub: Sub, event: LiveEvent) => {
    if (sub.ended) return;
    if (sub.queue.length >= limits.queue) {
      sub.queue.push({ type: 'end', reason: 'slow' });
      end(sub);
      return;
    }
    sub.queue.push(event);
    const wake = sub.wake;
    sub.wake = undefined;
    wake?.();
  };

  const end = (sub: Sub) => {
    if (sub.ended) return;
    sub.ended = true;
    const set = subs.get(sub.key);
    set?.delete(sub);
    if (set?.size === 0) subs.delete(sub.key);
    const wake = sub.wake;
    sub.wake = undefined;
    wake?.();
  };

  const pumpOnce = async (key: string) => {
    const set = subs.get(key);
    if (!set || set.size === 0) return;
    const first = [...set][0] as Sub;
    const head = await log.get(first.tenant, first.block);
    const byDraft = new Map<string, Sub[]>();
    for (const sub of set) {
      if (!head || head.draft !== sub.draft) {
        push(sub, { type: 'gone' });
        end(sub);
        continue;
      }
      if (head.revision <= sub.since) continue;
      byDraft.set(sub.draft, [...(byDraft.get(sub.draft) ?? []), sub]);
    }
    for (const [draft, waiting] of byDraft) {
      const from = Math.min(...waiting.map((s) => s.since));
      const entries = (await log.since(first.tenant, first.block, draft, from)).sort(
        (a, b) => a.revision - b.revision,
      );
      for (const sub of waiting)
        for (const entry of entries) {
          if (sub.ended) break;
          if (entry.revision <= sub.since) continue;
          if (entry.revision !== sub.since + 1) {
            push(sub, { type: 'resync' });
            end(sub);
            break;
          }
          sub.since = entry.revision;
          push(sub, { type: 'entry', entry: shown(entry) });
        }
    }
  };

  const serially = (work: (key: string) => Promise<void>) => {
    const running = new Map<string, Promise<void>>();
    const again = new Set<string>();
    return (key: string): Promise<void> => {
      const current = running.get(key);
      if (current) {
        again.add(key);
        return current;
      }
      const run = (async () => {
        try {
          do {
            again.delete(key);
            await work(key).catch(onError);
          } while (again.has(key));
        } finally {
          running.delete(key);
        }
      })();
      running.set(key, run);
      return run;
    };
  };

  const pump = serially(pumpOnce);

  const showProposalsOnce = async (key: string) => {
    const set = subs.get(key);
    if (!set || set.size === 0) return;
    const first = [...set][0] as Sub;
    const open = await proposals.open(first.tenant, first.block);
    const ids = new Set(open.map((p) => p.id));
    for (const sub of set) {
      for (const proposal of open)
        if (!sub.shown.has(proposal.id)) {
          sub.shown.add(proposal.id);
          push(sub, { type: 'proposal', proposal });
        }
      for (const id of [...sub.shown])
        if (!ids.has(id)) {
          sub.shown.delete(id);
          push(sub, { type: 'proposal-closed', id });
        }
    }
  };

  const showProposals = serially(showProposalsOnce);

  const present = (key: string, entry: LivePresence) => {
    const table = presence.get(key) ?? new Map<string, LivePresence>();
    table.set(entry.peer, entry);
    presence.set(key, table);
    for (const sub of subs.get(key) ?? []) push(sub, { type: 'presence', presence: entry });
  };

  const sweep = () => {
    const cutoff = now() - limits.presenceMs;
    for (const [key, table] of presence) {
      for (const [peer, entry] of table)
        if (entry.at < cutoff) {
          table.delete(peer);
          for (const sub of subs.get(key) ?? []) push(sub, { type: 'left', peer });
        }
      if (table.size === 0) presence.delete(key);
    }
    for (const [peer, times] of presenceSent) {
      const kept = times.filter((t) => t > now() - limits.presenceWindowMs);
      if (kept.length === 0) presenceSent.delete(peer);
      else presenceSent.set(peer, kept);
    }
  };

  const unsubscribe = bus.subscribe((text) => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!isMessage(message)) return;
    const key = keyOf(message.t, message.b);
    if (message.k === 'draft') void pump(key);
    else if (message.k === 'proposals') void showProposals(key);
    else if (message.p) present(key, message.p);
  });

  const everyKey = () => {
    for (const key of subs.keys()) {
      void pump(key);
      void showProposals(key);
    }
  };
  const unreconnect = bus.onReconnect(everyKey);
  const poll = setInterval(everyKey, limits.pollMs);
  poll.unref?.();
  const sweeper = setInterval(sweep, Math.max(50, Math.floor(limits.presenceMs / 3)));
  sweeper.unref?.();

  const count = () => [...subs.values()].reduce((n, set) => n + set.size, 0);

  return {
    subscribe: async (input) => {
      const head = await log.get(input.tenant, input.block);
      if (!head) return { ok: false, reason: 'no-draft' };
      const key = keyOf(input.tenant, input.block);
      const set = subs.get(key) ?? new Set<Sub>();
      const owned = [...subs.values()].reduce(
        (n, s) => n + [...s].filter((sub) => sub.owner === input.owner).length,
        0,
      );
      if (set.size >= limits.perDraft || owned >= limits.perOwner || count() >= limits.total)
        return { ok: false, reason: 'full' };
      const sub: Sub = {
        key,
        tenant: input.tenant,
        block: input.block,
        draft: input.draft,
        since: input.since,
        peer: input.peer,
        owner: input.owner,
        queue: [],
        shown: new Set(),
        ended: false,
        wake: undefined,
      };
      set.add(sub);
      subs.set(key, set);
      const open = await proposals.open(input.tenant, input.block).catch(() => []);
      for (const p of open) sub.shown.add(p.id);
      const here = [...(presence.get(key)?.values() ?? [])].filter(
        (p) => p.at >= now() - limits.presenceMs,
      );
      sub.queue.unshift({
        type: 'hello',
        peer: input.peer,
        ...(head.draft === input.draft ? { revision: head.revision } : {}),
        presence: here,
        proposals: open,
      });
      void pump(key);
      const subscription: LiveSubscription = {
        peer: input.peer,
        events: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<LiveEvent>> => {
              for (;;) {
                const event = sub.queue.shift();
                if (event) return { value: event, done: false };
                if (sub.ended) return { value: undefined, done: true };
                await new Promise<void>((resolve) => {
                  sub.wake = resolve;
                });
              }
            },
            return: async (): Promise<IteratorResult<LiveEvent>> => {
              end(sub);
              return { value: undefined, done: true };
            },
          }),
        }),
        close: () => end(sub),
      };
      return { ok: true, subscription };
    },
    present: async (tenant, block, entry) => {
      const times = (presenceSent.get(entry.peer) ?? []).filter(
        (t) => t > now() - limits.presenceWindowMs,
      );
      if (times.length >= limits.presencePerWindow) return false;
      presenceSent.set(entry.peer, [...times, now()]);
      await bus.publish(JSON.stringify({ k: 'presence', t: tenant, b: block, p: entry }));
      return true;
    },
    announce: (tenant, block) => bus.publish(JSON.stringify({ k: 'draft', t: tenant, b: block })),
    proposalsChanged: (tenant, block) =>
      bus.publish(JSON.stringify({ k: 'proposals', t: tenant, b: block })),
    close: () => {
      clearInterval(poll);
      clearInterval(sweeper);
      unsubscribe();
      unreconnect();
      for (const set of subs.values()) for (const sub of [...set]) end(sub);
    },
  };
};
