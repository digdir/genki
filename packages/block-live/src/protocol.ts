export type LiveActorKind = 'person' | 'claude';

export interface LiveEntry<Op = unknown> {
  revision: number;
  ops: Op[];
  sourceReplaced: boolean;
  client?: string;
  by: string;
  at: string;
  source?: string;
}

export interface LivePresence {
  peer: string;
  name?: string;
  kind: LiveActorKind;
  selection: string[];
  at: number;
}

export interface LiveProposal<Op = unknown> {
  id: string;
  baseRevision: number;
  ops: Op[];
  kind: LiveActorKind;
  name?: string;
  summary?: string;
  at: string;
}

export type LiveEvent<Op = unknown> =
  | {
      type: 'hello';
      peer: string;
      revision?: number;
      presence: LivePresence[];
      proposals: LiveProposal<Op>[];
    }
  | { type: 'entry'; entry: LiveEntry<Op> }
  | { type: 'resync' }
  | { type: 'gone' }
  | { type: 'presence'; presence: LivePresence }
  | { type: 'left'; peer: string }
  | { type: 'proposal'; proposal: LiveProposal<Op> }
  | { type: 'proposal-closed'; id: string }
  | { type: 'end'; reason: 'longest' | 'slow' };

export const liveLimits = {
  selection: 20,
  proposalOps: 200,
  proposalBytes: 65_536,
  summary: 200,
} as const;

export const tabPattern = /^[A-Za-z0-9_-]{8,64}$/;
export const nodeIdPattern = /^[a-z][a-z0-9-]{0,31}$/;

export const liveDraftPath = (tenant: string, block: string) =>
  `/tenants/${encodeURIComponent(tenant)}/blocks/${encodeURIComponent(tenant)}/${encodeURIComponent(block)}/draft`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const eventTypes = new Set([
  'hello',
  'entry',
  'resync',
  'gone',
  'presence',
  'left',
  'proposal',
  'proposal-closed',
  'end',
]);

export const parseLiveEvent = <Op>(text: string): LiveEvent<Op> | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.type !== 'string' || !eventTypes.has(value.type))
    return undefined;
  if (value.type === 'entry') {
    const entry = value.entry;
    if (!isRecord(entry) || !Number.isInteger(entry.revision) || !Array.isArray(entry.ops))
      return undefined;
  }
  return value as unknown as LiveEvent<Op>;
};
