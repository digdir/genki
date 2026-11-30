import { applyToDefinition } from './apply.js';
import { sameData } from './source.js';
import { containsNodes, isNode, isRecord, subtreeNodes, walk, type Visit } from './tree.js';
import {
  nodeSlots,
  OpError,
  type BlockDoc,
  type NodeId,
  type Op,
  type Place,
  type SpecNode,
} from './types.js';

const isTreeLocation = (path: string[]) =>
  (path.length === 3 && path[0] === 'spec' && path[1] === 'template' && path[2] === 'root') ||
  (path.length === 4 && path[0] === 'spec' && path[1] === 'template' && path[2] === 'states') ||
  (path.length === 5 &&
    path[0] === 'spec' &&
    path[1] === 'template' &&
    path[2] === 'slots' &&
    path[4] === 'default');

interface Emit {
  early: Op[];
  late: Op[];
}

const fieldOp = (path: string[], value: unknown): Op => {
  if (
    path.length === 4 &&
    path[0] === 'spec' &&
    path[1] === 'texts' &&
    (value === undefined || typeof value === 'string')
  )
    return {
      op: 'setText',
      lang: path[2] as string,
      key: path[3] as string,
      ...(value === undefined ? {} : { value }),
    };
  return {
    op: 'setField',
    path,
    ...(value === undefined ? {} : { value: structuredClone(value) }),
  };
};

const diffFields = (a: unknown, b: unknown, path: string[], emit: Emit) => {
  if (sameData(a, b)) return;
  if (isTreeLocation(path)) {
    if (path[2] === 'slots') {
      if (Array.isArray(a) && !Array.isArray(b)) emit.late.push(fieldOp(path, b));
      if (!Array.isArray(a) && Array.isArray(b)) emit.early.push(fieldOp(path, []));
    }
    return;
  }
  if (isRecord(a) && isRecord(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      diffFields(a[key], b[key], [...path, key], emit);
    return;
  }
  if (isRecord(a) && containsNodes(a)) {
    diffFields(a, {}, path, emit);
    emit.late.push(fieldOp(path, b));
    return;
  }
  if (isRecord(b) && containsNodes(b)) {
    emit.early.push(fieldOp(path, {}));
    diffFields({}, b, path, emit);
    return;
  }
  emit.early.push(fieldOp(path, b));
};

const attrKeys = (node: SpecNode) =>
  Object.keys(node).filter(
    (key) =>
      key !== 'id' &&
      key !== 'type' &&
      key !== 'columns' &&
      !(nodeSlots as readonly string[]).includes(key),
  );

const diffAttr = (id: NodeId, a: unknown, b: unknown, path: string[], emit: Emit) => {
  if (sameData(a, b)) return;
  if (isRecord(a) && isRecord(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      diffAttr(id, a[key], b[key], [...path, key], emit);
    return;
  }
  emit.early.push({
    op: 'set',
    node: id,
    attr: path.join('.'),
    ...(b === undefined ? {} : { value: structuredClone(b) }),
  });
};

const cellIds = (node: SpecNode) =>
  Array.isArray(node.columns)
    ? node.columns.map((column) =>
        isRecord(column) && isNode(column.cell) ? (column.cell.id ?? '') : '',
      )
    : [];

const diffNode = (a: SpecNode, b: SpecNode, emit: Emit) => {
  const id = a.id as NodeId;
  for (const key of new Set([...attrKeys(a), ...attrKeys(b)]))
    diffAttr(id, a[key], b[key], [key], emit);
  for (const slot of nodeSlots) {
    const had = Array.isArray(a[slot]);
    const has = Array.isArray(b[slot]);
    if (had && !has)
      emit.late.push({
        op: 'set',
        node: id,
        attr: slot,
        ...(b[slot] === undefined ? {} : { value: b[slot] }),
      });
    if (!had && has) emit.early.push({ op: 'set', node: id, attr: slot, value: [] });
    if (!had && !has && !sameData(a[slot], b[slot])) diffAttr(id, a[slot], b[slot], [slot], emit);
  }
  if (Array.isArray(a.columns) && Array.isArray(b.columns))
    b.columns.forEach((column, index) => {
      const before = (a.columns as unknown[])[index];
      if (!isRecord(column) || !isRecord(before)) return;
      const left = withoutCell(before);
      const right = withoutCell(column);
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
        diffAttr(id, left[key], right[key], ['columns', String(index), key], emit);
    });
};

const lcs = (a: string[], b: string[]) => {
  const table = a.map(() => new Array<number>(b.length + 1).fill(0));
  table.push(new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      (table[i] as number[])[j] =
        a[i] === b[j]
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max(
              (table[i + 1] as number[])[j] as number,
              (table[i] as number[])[j + 1] as number,
            );
  const kept = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      kept.add(a[i] as string);
      i += 1;
      j += 1;
    } else if (
      ((table[i + 1] as number[])[j] as number) >= ((table[i] as number[])[j + 1] as number)
    )
      i += 1;
    else j += 1;
  }
  return kept;
};

const placeKey = (place: Place | undefined) =>
  place === undefined
    ? 'cell'
    : 'state' in place
      ? `state:${place.state}`
      : 'slotDefault' in place
        ? `slot:${place.slotDefault}`
        : `${place.parent}:${place.slot}`;

const requireIds = (visits: Visit[]) => {
  const seen = new Set<string>();
  for (const visit of visits) {
    const id = visit.node.id;
    if (!id) throw new OpError('missing-id', 'every node needs an id before a diff');
    if (seen.has(id)) throw new OpError('duplicate-id', `${id} is used twice`, id);
    seen.add(id);
  }
};

const withoutKnown = (node: SpecNode, keep: (id: string) => boolean): SpecNode => {
  const out: Record<string, unknown> = { ...node };
  for (const slot of nodeSlots)
    if (Array.isArray(node[slot]))
      out[slot] = (node[slot] as unknown[])
        .filter((child) => !isNode(child) || keep(child.id as string))
        .map((child) => (isNode(child) ? withoutKnown(child, keep) : child));
  if (Array.isArray(node.columns))
    out.columns = node.columns.map((column) =>
      isRecord(column) && isNode(column.cell)
        ? { ...column, cell: withoutKnown(column.cell, keep) }
        : column,
    );
  return structuredClone(out) as SpecNode;
};

const withoutCell = (column: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(column).filter(([key]) => key !== 'cell'));

export const diffDefinitions = (before: BlockDoc, after: BlockDoc): Op[] => {
  const fromVisits = walk(before);
  const toVisits = walk(after);
  requireIds(fromVisits);
  requireIds(toVisits);
  const from = new Map(fromVisits.map((visit) => [visit.node.id as string, visit]));
  const to = new Map(toVisits.map((visit) => [visit.node.id as string, visit]));

  const gone = new Set<string>();
  const markGone = (visit: Visit | undefined) => {
    if (!visit) return;
    for (const node of subtreeNodes(visit.node)) gone.add(node.id as string);
  };
  for (const [id, visit] of from) {
    const next = to.get(id);
    if (!next) continue;
    const cellBefore = visit.place === undefined;
    const cellAfter = next.place === undefined;
    if (
      visit.node.type !== next.node.type ||
      cellBefore !== cellAfter ||
      (cellBefore && placeKey(visit.place) === 'cell' && visit.parent !== next.parent) ||
      !sameData(cellIds(visit.node), cellIds(next.node))
    ) {
      markGone(visit);
      if (cellBefore && visit.parent) markGone(from.get(visit.parent));
      if (cellAfter && next.parent && from.has(next.parent)) markGone(from.get(next.parent));
    }
  }
  if (gone.has(fromVisits[0]?.node.id as string))
    throw new OpError('root', 'the root keeps its id and type');
  const kept = (id: string) => from.has(id) && !gone.has(id);

  const emit: Emit = { early: [], late: [] };
  const replaced: Op[] = [];
  for (const id of gone)
    if (from.get(id)?.place && !gone.has(from.get(id)?.parent ?? ''))
      replaced.push({ op: 'remove', node: id });
  for (const [id, visit] of from) {
    const next = to.get(id);
    if (next && kept(id)) diffNode(visit.node, next.node, emit);
  }
  diffFields(before, after, [], emit);

  const sequences = (visits: Visit[]) => {
    const lists = new Map<string, string[]>();
    for (const visit of visits) {
      const id = visit.node.id as string;
      if (!kept(id) || !to.has(id) || visit.place === undefined) continue;
      const key = placeKey(visit.place);
      lists.set(key, [...(lists.get(key) ?? []), id]);
    }
    return lists;
  };
  const beforeLists = sequences(fromVisits);
  const afterLists = sequences(toVisits);
  const stays = new Set<string>();
  for (const [key, list] of afterLists)
    for (const id of lcs(beforeLists.get(key) ?? [], list)) stays.add(id);

  const placed: Op[] = [];
  const inState = (visit: Visit) => visit.path[2] === 'states';
  for (const visit of [...toVisits.filter((v) => !inState(v)), ...toVisits.filter(inState)]) {
    const id = visit.node.id as string;
    if (visit.place === undefined) continue;
    if (!kept(id)) {
      if (visit.parent !== undefined && !kept(visit.parent)) continue;
      placed.push({
        op: 'insert',
        at: visit.place,
        node: withoutKnown(visit.node, (child) => !kept(child)),
      });
      continue;
    }
    const old = from.get(id) as Visit;
    if (placeKey(old.place) !== placeKey(visit.place) || !stays.has(id))
      placed.push({ op: 'move', node: id, to: visit.place });
  }

  const removed: Op[] = [];
  const freed: Op[] = [];
  for (const visit of fromVisits) {
    const id = visit.node.id as string;
    if (to.has(id) || gone.has(id) || !visit.place) continue;
    ('state' in visit.place ? freed : removed).push({ op: 'remove', node: id });
  }

  const draft = [...replaced, ...freed, ...emit.early, ...placed];
  let state = applyToDefinition(before, draft).definition;
  const removals: Op[] = [];
  for (const op of removed) {
    if (op.op !== 'remove') continue;
    if (!walk(state).some((visit) => visit.node.id === op.node)) continue;
    state = applyToDefinition(state, [op]).definition;
    removals.push(op);
  }
  const ops = [...draft, ...removals, ...emit.late];
  if (!sameData(applyToDefinition(state, emit.late).definition, after))
    throw new Error('the diff does not reproduce the edited definition');
  return ops;
};
