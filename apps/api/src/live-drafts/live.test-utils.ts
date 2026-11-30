import type { LiveEntry, LiveEvent, LiveProposal } from '@genai/block-live';
import type { DraftLog, LiveSubscription, ProposalSource } from './hub.js';

export type FakeOp =
  { op: 'set'; node: string; attr: string; value?: unknown } | { op: 'remove'; node: string };

interface Held {
  draft: string;
  entries: LiveEntry<FakeOp>[];
}

const keyOf = (tenant: string, block: string) => JSON.stringify([tenant, block]);

export const fakeDraftLog = () => {
  const drafts = new Map<string, Held>();
  const log: DraftLog & {
    start(tenant: string, block: string, draft: string): void;
    advance(
      tenant: string,
      block: string,
      ops: FakeOp[],
      extra?: Partial<LiveEntry<FakeOp>>,
    ): LiveEntry<FakeOp>;
    drop(tenant: string, block: string, revision: number): void;
    remove(tenant: string, block: string): void;
  } = {
    get: async (tenant, block) => {
      const held = drafts.get(keyOf(tenant, block));
      return held ? { draft: held.draft, revision: held.entries.at(-1)?.revision ?? 0 } : undefined;
    },
    since: async (tenant, block, draft, revision) => {
      const held = drafts.get(keyOf(tenant, block));
      if (!held || held.draft !== draft) return [];
      return held.entries.filter((e) => e.revision > revision).map((e) => structuredClone(e));
    },
    start: (tenant, block, draft) => {
      drafts.set(keyOf(tenant, block), { draft, entries: [] });
    },
    advance: (tenant, block, ops, extra = {}) => {
      const held = drafts.get(keyOf(tenant, block));
      if (!held) throw new Error('no draft');
      const entry: LiveEntry<FakeOp> = {
        revision: (held.entries.at(-1)?.revision ?? 0) + 1,
        ops,
        by: 'employee:test:kari',
        at: '2026-11-29T10:00:00.000Z',
        ...extra,
        sourceReplaced: extra.sourceReplaced ?? false,
      };
      held.entries.push(entry);
      return entry;
    },
    drop: (tenant, block, revision) => {
      const held = drafts.get(keyOf(tenant, block));
      if (held) held.entries = held.entries.filter((e) => e.revision !== revision);
    },
    remove: (tenant, block) => {
      drafts.delete(keyOf(tenant, block));
    },
  };
  return log;
};

export const fakeProposals = (): ProposalSource & { list: LiveProposal[] } => {
  const list: LiveProposal[] = [];
  return { list, open: async () => [...list] };
};

export const reader = (subscription: LiveSubscription) => {
  const iterator = subscription.events()[Symbol.asyncIterator]();
  const seen: LiveEvent[] = [];
  let pending: Promise<IteratorResult<LiveEvent>> | undefined;
  const next = async (ms = 1000): Promise<LiveEvent | 'timeout' | 'done'> => {
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), ms));
    pending ??= iterator.next();
    const result = await Promise.race([pending, timeout]);
    if (result === 'timeout') return 'timeout';
    pending = undefined;
    if (result.done) return 'done';
    seen.push(result.value);
    return result.value;
  };
  const until = async (type: LiveEvent['type'], ms = 1000) => {
    for (;;) {
      const event = await next(ms);
      if (event === 'timeout' || event === 'done') return event;
      if (event.type === type) return event;
    }
  };
  return { next, until, seen };
};
