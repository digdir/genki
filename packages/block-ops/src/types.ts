export type NodeId = string;

export const nodeSlots = ['children', 'items', 'then', 'else'] as const;

export type Slot = (typeof nodeSlots)[number];

export interface SpecNode {
  type: string;
  id?: string;
  [key: string]: unknown;
}

export type BlockDoc = Record<string, unknown>;

export interface DraftState {
  definition: BlockDoc;
  source: string;
}

export type Place =
  | { parent: NodeId; slot: Slot; after: NodeId | null }
  | { slotDefault: string; after: NodeId | null }
  | { state: string };

export type Op =
  | { op: 'set'; node: NodeId; attr: string; value?: unknown }
  | { op: 'setText'; lang: string; key: string; value?: string }
  | { op: 'insert'; at: Place; node: SpecNode }
  | { op: 'move'; node: NodeId; to: Place }
  | { op: 'remove'; node: NodeId }
  | { op: 'setField'; path: string[]; value?: unknown };

export type OpErrorCode =
  | 'unknown-node'
  | 'unknown-place'
  | 'protected-attr'
  | 'nodes-through-set'
  | 'duplicate-id'
  | 'missing-id'
  | 'into-itself'
  | 'protected-field'
  | 'state-taken'
  | 'root'
  | 'not-a-block';

export class OpError extends Error {
  constructor(
    readonly code: OpErrorCode,
    message: string,
    readonly node?: NodeId,
  ) {
    super(message);
    this.name = 'OpError';
  }
}

export type SourceProblemCode =
  'syntax' | 'tab' | 'anchor' | 'alias' | 'tag' | 'duplicate-key' | 'not-a-mapping' | 'too-large';

export interface SourceProblem {
  line: number;
  column: number;
  code: SourceProblemCode;
  message: string;
}

export type ConflictReason = 'same-attr' | 'removed' | 'moved' | 'invalid';

export interface Conflict {
  node?: NodeId;
  key: string;
  mine: Op[];
  theirs: Op[];
  reason: ConflictReason;
  restore?: Op;
}

export interface DraftEntry {
  revision: number;
  ops: Op[];
  sourceReplaced: boolean;
  client?: string;
  by: string;
  at: string;
  source?: string;
  inverse?: Op[];
}

export interface OpsRequest {
  draft: string;
  revision: number;
  ops: Op[];
  source?: string;
  client?: string;
}

export type OpsResponse =
  | {
      ok: true;
      draft: string;
      revision: number;
      source: string;
      definition: BlockDoc;
      missed: DraftEntry[];
    }
  | {
      ok: false;
      reason: 'conflict';
      revision: number;
      source: string;
      definition: BlockDoc;
      conflicts: Conflict[];
      missed: DraftEntry[];
    }
  | { ok: false; reason: 'gone' };
