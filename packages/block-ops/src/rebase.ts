import { applyInPlace, applyToDefinition, attrPath } from './apply.js';
import { sameData } from './source.js';
import { indexNodes, subtreeIds } from './tree.js';
import type { BlockDoc, Conflict, NodeId, Op } from './types.js';

const fieldPath = (op: Op): string[] | undefined =>
  op.op === 'setText'
    ? ['spec', 'texts', op.lang, op.key]
    : op.op === 'setField'
      ? op.path
      : undefined;

const overlaps = (a: string[], b: string[]) => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

export const opKey = (op: Op): string => {
  switch (op.op) {
    case 'set':
      return `node:${op.node}:${op.attr}`;
    case 'setText':
    case 'setField':
      return `field:${(fieldPath(op) as string[]).join('.')}`;
    case 'move':
      return `place:${op.node}`;
    case 'remove':
      return `exists:${op.node}`;
    case 'insert':
      return `exists:${op.node.id ?? ''}`;
  }
};

const targetOf = (op: Op): NodeId | undefined =>
  op.op === 'set' || op.op === 'move' || op.op === 'remove'
    ? op.node
    : op.op === 'insert'
      ? op.node.id
      : undefined;

const touches = (op: Op): NodeId[] => {
  switch (op.op) {
    case 'set':
    case 'remove':
      return [op.node];
    case 'move':
      return [op.node, ...('parent' in op.to ? [op.to.parent] : [])];
    case 'insert':
      return 'parent' in op.at ? [op.at.parent] : [];
    default:
      return [];
  }
};

const sameKey = (a: Op, b: Op) => {
  if (a.op === 'set' && b.op === 'set')
    return a.node === b.node && overlaps(attrPath(a.attr), attrPath(b.attr));
  const pa = fieldPath(a);
  const pb = fieldPath(b);
  if (pa && pb) return overlaps(pa, pb);
  if (a.op === 'move' && b.op === 'move') return a.node === b.node;
  if (a.op === 'insert' && b.op === 'insert') return a.node.id === b.node.id;
  return false;
};

const sameEffect = (a: Op, b: Op) => sameData(a, b);

const removedBy = (base: BlockDoc, ops: Op[]) => {
  const index = indexNodes(base);
  const removed = new Map<NodeId, NodeId>();
  for (const op of ops) {
    if (op.op !== 'remove') continue;
    const found = index.get(op.node);
    for (const id of found ? subtreeIds(found.node) : [op.node]) removed.set(id, op.node);
  }
  return removed;
};

export interface Rebased {
  ops: Op[];
  conflicts: Conflict[];
  definition: BlockDoc;
}

export const rebase = (base: BlockDoc, mine: readonly Op[], theirs: readonly Op[]): Rebased => {
  const current = applyToDefinition(base, theirs).definition;
  const mineState = structuredClone(base);
  const theirRemoved = removedBy(base, [...theirs]);
  const myRemoved = removedBy(base, [...mine]);
  const conflicts = new Map<string, Conflict>();
  const add = (key: string, conflict: Omit<Conflict, 'key' | 'mine'>, op: Op) => {
    const known = conflicts.get(key);
    if (known) {
      known.mine.push(op);
      for (const t of conflict.theirs) if (!known.theirs.includes(t)) known.theirs.push(t);
    } else conflicts.set(key, { key, ...conflict, mine: [op] });
  };
  const applied: Op[] = [];
  const restores = new Set<NodeId>();

  for (const op of mine) {
    let mineOk = true;
    try {
      applyInPlace(mineState, op);
    } catch {
      mineOk = false;
    }
    const clashing = theirs.filter((t) => sameKey(op, t));
    if (clashing.length > 0) {
      if (clashing.every((t) => sameEffect(op, t))) continue;
      const node = targetOf(op);
      add(
        opKey(op),
        {
          ...(node ? { node } : {}),
          theirs: clashing,
          reason: op.op === 'move' ? 'moved' : 'same-attr',
        },
        op,
      );
      continue;
    }
    if (op.op === 'remove' && theirRemoved.has(op.node)) continue;
    const gone = touches(op)
      .map((id) => theirRemoved.get(id))
      .find((id) => id !== undefined);
    if (gone !== undefined) {
      const theirOp = theirs.filter((t) => t.op === 'remove' && t.node === gone);
      add(`removed:${gone}`, { node: gone, theirs: theirOp, reason: 'removed' }, op);
      if (mineOk) restores.add(gone);
      continue;
    }
    if (op.op === 'remove') {
      const inside = new Set([...myRemoved].filter(([, top]) => top === op.node).map(([id]) => id));
      const edited = theirs.filter((t) => touches(t).some((id) => inside.has(id)));
      if (edited.length > 0) {
        add(`removed:${op.node}`, { node: op.node, theirs: edited, reason: 'removed' }, op);
        continue;
      }
    }
    try {
      applyInPlace(current, op);
      applied.push(op);
    } catch {
      const node = targetOf(op);
      add(
        `invalid:${node ?? opKey(op)}`,
        { ...(node ? { node } : {}), theirs: [], reason: 'invalid' },
        op,
      );
    }
  }

  const baseIndex = indexNodes(base);
  const mineIndex = indexNodes(mineState);
  for (const gone of restores) {
    const conflict = conflicts.get(`removed:${gone}`);
    const place = baseIndex.get(gone)?.place;
    const node = mineIndex.get(gone)?.node;
    if (conflict && place && node)
      conflict.restore = { op: 'insert', at: place, node: structuredClone(node) };
  }
  return { ops: applied, conflicts: [...conflicts.values()], definition: current };
};

export const resolution = (conflict: Conflict, choice: 'mine' | 'theirs'): Op[] =>
  choice === 'theirs' ? [] : conflict.restore ? [conflict.restore] : conflict.mine;
