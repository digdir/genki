import {
  containsNodes,
  indexAfter,
  indexNodes,
  isNode,
  isRecord,
  nodeIdPattern,
  seqOfPlace,
  subtreeIds,
  subtreeNodes,
  templateOf,
  valueAt,
  type Path,
} from './tree.js';
import {
  OpError,
  type BlockDoc,
  type NodeId,
  type Op,
  type Place,
  type SpecNode,
} from './types.js';

const protectedFields = [
  ['apiVersion'],
  ['kind'],
  ['metadata', 'tenant'],
  ['metadata', 'id'],
  ['metadata', 'version'],
];

export const attrPath = (attr: string): string[] => attr.split('.');

const step = (container: unknown, key: string): unknown => {
  if (Array.isArray(container)) return /^\d+$/.test(key) ? container[Number(key)] : undefined;
  return isRecord(container) && Object.hasOwn(container, key) ? container[key] : undefined;
};

export const readAt = (root: unknown, path: string[]): unknown =>
  path.reduce<unknown>((inner, key) => step(inner, key), root);

const missingFrom = (root: unknown, path: string[]) => {
  let inner = root;
  for (const [i, key] of path.entries()) {
    inner = step(inner, key);
    if (inner === undefined) return i + 1;
  }
  return path.length;
};

const writeAt = (root: Record<string, unknown>, path: string[], value: unknown, set: boolean) => {
  let container: unknown = root;
  for (const [i, key] of path.slice(0, -1).entries()) {
    let next = step(container, key);
    if (next === undefined) {
      if (!set) return;
      if (!isRecord(container))
        throw new OpError('unknown-place', `${path.slice(0, i + 1).join('.')} is not a map`);
      next = {};
      container[key] = next;
    }
    container = next;
  }
  const last = path.at(-1) as string;
  if (Array.isArray(container)) {
    if (!/^\d+$/.test(last) || Number(last) >= container.length)
      throw new OpError('unknown-place', `${path.join('.')} is not in the list`);
    if (set) container[Number(last)] = value;
    else throw new OpError('unknown-place', `${path.join('.')} cannot be removed from a list`);
    return;
  }
  if (!isRecord(container)) throw new OpError('unknown-place', `${path.join('.')} is not a map`);
  if (set) container[last] = value;
  else Reflect.deleteProperty(container, last);
};

const withValue = <T extends Op>(op: T, value: unknown): T => {
  const rest = Object.fromEntries(Object.entries(op).filter(([key]) => key !== 'value'));
  return (value === undefined ? rest : { ...rest, value: structuredClone(value) }) as T;
};

const checkFresh = (definition: BlockDoc, node: SpecNode) => {
  const taken = new Set(indexNodes(definition).keys());
  const seen = new Set<string>();
  for (const inner of subtreeNodes(node)) {
    const id = inner.id;
    if (typeof id !== 'string' || !nodeIdPattern.test(id))
      throw new OpError('missing-id', 'every inserted node needs a valid id');
    if (taken.has(id) || seen.has(id))
      throw new OpError('duplicate-id', `${id} is already a node`, id);
    seen.add(id);
  }
};

const located = (definition: BlockDoc, id: NodeId) => {
  const found = indexNodes(definition).get(id);
  if (!found) throw new OpError('unknown-node', `${id} is not a node`, id);
  return found;
};

const statesOf = (definition: BlockDoc) => {
  const states = templateOf(definition)?.states;
  if (!isRecord(states)) throw new OpError('unknown-place', 'the template has no states');
  return states;
};

const placeNode = (definition: BlockDoc, place: Place, node: SpecNode) => {
  if ('state' in place) {
    const states = statesOf(definition);
    if (states[place.state] !== undefined)
      throw new OpError('state-taken', `the state ${place.state} already has a node`);
    states[place.state] = node;
    return;
  }
  const target = seqOfPlace(definition, place);
  if (!target || !('list' in target))
    throw new OpError(
      'unknown-place',
      'parent' in place ? `${place.parent} has no ${place.slot}` : 'no such slot default',
      'parent' in place ? place.parent : undefined,
    );
  target.list.splice(indexAfter(target.list, place.after), 0, node);
};

const unplace = (definition: BlockDoc, id: NodeId) => {
  const found = located(definition, id);
  if (!found.place) throw new OpError('root', `${id} cannot be taken out of its place`, id);
  if ('state' in found.place) Reflect.deleteProperty(statesOf(definition), found.place.state);
  else {
    const list = valueAt(definition, found.seq as Path) as unknown[];
    list.splice(found.index as number, 1);
  }
  return { node: found.node, place: found.place };
};

const applyOne = (definition: BlockDoc, op: Op): Op => {
  switch (op.op) {
    case 'set': {
      const found = located(definition, op.node);
      const path = attrPath(op.attr);
      if (path[0] === 'id' || path[0] === 'type' || path.some((key) => key === ''))
        throw new OpError('protected-attr', `${op.attr} cannot be set`, op.node);
      const old = readAt(found.node, path);
      if (containsNodes(old) || containsNodes(op.value))
        throw new OpError(
          'nodes-through-set',
          'nodes change through insert, move and remove',
          op.node,
        );
      const created = missingFrom(found.node, path);
      writeAt(found.node, path, structuredClone(op.value), op.value !== undefined);
      if (old === undefined)
        return { op: 'set', node: op.node, attr: path.slice(0, created).join('.') };
      return withValue(op, old);
    }
    case 'setText': {
      const path = ['spec', 'texts', op.lang, op.key];
      const old = readAt(definition, path);
      if (op.value !== undefined && typeof op.value !== 'string')
        throw new OpError('protected-field', 'a text is a string');
      const created = missingFrom(definition, path);
      writeAt(definition, path, op.value, op.value !== undefined);
      if (old === undefined && created < path.length)
        return { op: 'setField', path: path.slice(0, created) };
      return withValue(op, old);
    }
    case 'setField': {
      const { path } = op;
      const overlaps = (p: string[]) =>
        p.slice(0, path.length).every((key, i) => path[i] === key) ||
        p.every((key, i) => path[i] === key);
      if (path.length === 0 || protectedFields.some(overlaps))
        throw new OpError('protected-field', `${path.join('.')} cannot be set`);
      for (let i = 1; i < path.length; i += 1)
        if (isNode(readAt(definition, path.slice(0, i))))
          throw new OpError('protected-field', `${path.join('.')} is a node attribute; use set`);
      const old = readAt(definition, path);
      if (containsNodes(old) || containsNodes(op.value))
        throw new OpError('nodes-through-set', 'nodes change through insert, move and remove');
      const created = missingFrom(definition, path);
      writeAt(definition, path, structuredClone(op.value), op.value !== undefined);
      if (old === undefined) return { op: 'setField', path: path.slice(0, created) };
      return withValue(op, old);
    }
    case 'insert': {
      if (!isNode(op.node)) throw new OpError('missing-id', 'an inserted node needs a type');
      checkFresh(definition, op.node);
      placeNode(definition, op.at, structuredClone(op.node));
      return { op: 'remove', node: op.node.id as string };
    }
    case 'remove': {
      const { node, place } = unplace(definition, op.node);
      return { op: 'insert', at: place, node };
    }
    case 'move': {
      const found = located(definition, op.node);
      if (!found.place) throw new OpError('root', `${op.node} cannot be moved`, op.node);
      const inside = new Set(subtreeIds(found.node));
      if ('parent' in op.to && inside.has(op.to.parent))
        throw new OpError('into-itself', `${op.node} cannot move into itself`, op.node);
      if (!('state' in op.to) && op.to.after === op.node)
        throw new OpError('unknown-place', `${op.node} cannot follow itself`, op.node);
      const from = found.place;
      const { node } = unplace(definition, op.node);
      try {
        placeNode(definition, op.to, node);
      } catch (error) {
        placeNode(definition, from, node);
        throw error;
      }
      return { op: 'move', node: op.node, to: from };
    }
  }
};

export const applyToDefinition = (
  definition: BlockDoc,
  ops: readonly Op[],
): { definition: BlockDoc; inverse: Op[] } => {
  const next = structuredClone(definition);
  const inverse: Op[] = [];
  for (const op of ops) inverse.unshift(applyOne(next, op));
  return { definition: next, inverse };
};

export const applyInPlace = (definition: BlockDoc, op: Op): Op => applyOne(definition, op);
