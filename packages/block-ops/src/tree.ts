import {
  nodeSlots,
  type BlockDoc,
  type NodeId,
  type Place,
  type Slot,
  type SpecNode,
} from './types.js';

export type Path = (string | number)[];

export const nodeIdPattern = /^[a-z][a-z0-9-]{0,31}$/;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isNode = (value: unknown): value is SpecNode =>
  isRecord(value) && typeof value.type === 'string';

export const structuralKeys = new Set<string>([...nodeSlots, 'columns']);

export interface Located {
  node: SpecNode;
  path: Path;
  place?: Place;
  parent?: NodeId;
  seq?: Path;
  index?: number;
}

const templatePath = ['spec', 'template'];

const at = (value: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (inner, key) =>
      Array.isArray(inner) && typeof key === 'number'
        ? inner[key]
        : isRecord(inner) && typeof key === 'string' && Object.hasOwn(inner, key)
          ? inner[key]
          : undefined,
    value,
  );

export const valueAt = at;

export const templateOf = (definition: BlockDoc) => {
  const template = at(definition, templatePath);
  return isRecord(template) ? template : undefined;
};

export interface Visit {
  node: SpecNode;
  path: Path;
  place?: Place;
  parent?: NodeId | undefined;
  seq?: Path;
  index?: number;
}

const visitNode = (visit: Visit, out: Visit[]) => {
  out.push(visit);
  const { node, path } = visit;
  for (const slot of nodeSlots) {
    const list = node[slot];
    if (!Array.isArray(list)) continue;
    list.forEach((child, index) => {
      if (!isNode(child)) return;
      const previous = index > 0 ? list[index - 1] : undefined;
      visitNode(
        {
          node: child,
          path: [...path, slot, index],
          seq: [...path, slot],
          index,
          parent: node.id,
          ...(node.id
            ? {
                place: {
                  parent: node.id,
                  slot,
                  after: isNode(previous) ? (previous.id ?? null) : null,
                },
              }
            : {}),
        },
        out,
      );
    });
  }
  if (Array.isArray(node.columns))
    node.columns.forEach((column, index) => {
      if (isRecord(column) && isNode(column.cell))
        visitNode(
          { node: column.cell, path: [...path, 'columns', index, 'cell'], parent: node.id },
          out,
        );
    });
};

export const walk = (definition: BlockDoc): Visit[] => {
  const template = templateOf(definition);
  if (!template) return [];
  const out: Visit[] = [];
  if (isNode(template.root))
    visitNode({ node: template.root, path: [...templatePath, 'root'] }, out);
  if (isRecord(template.states))
    for (const [state, node] of Object.entries(template.states))
      if (isNode(node))
        visitNode({ node, path: [...templatePath, 'states', state], place: { state } }, out);
  if (isRecord(template.slots))
    for (const [name, slot] of Object.entries(template.slots)) {
      const list = isRecord(slot) ? slot.default : undefined;
      if (!Array.isArray(list)) continue;
      list.forEach((node, index) => {
        if (!isNode(node)) return;
        const previous = index > 0 ? list[index - 1] : undefined;
        const seq = [...templatePath, 'slots', name, 'default'];
        visitNode(
          {
            node,
            path: [...seq, index],
            seq,
            index,
            place: { slotDefault: name, after: isNode(previous) ? (previous.id ?? null) : null },
          },
          out,
        );
      });
    }
  return out;
};

export const indexNodes = (definition: BlockDoc) => {
  const byId = new Map<NodeId, Visit>();
  for (const visit of walk(definition)) if (visit.node.id) byId.set(visit.node.id, visit);
  return byId;
};

export const findNode = (definition: BlockDoc, id: NodeId) => {
  const found = indexNodes(definition).get(id);
  return found ? { node: found.node, path: found.path, place: found.place } : undefined;
};

export const subtreeIds = (node: SpecNode): NodeId[] => {
  const ids: NodeId[] = [];
  const out: Visit[] = [];
  visitNode({ node, path: [] }, out);
  for (const visit of out) if (visit.node.id) ids.push(visit.node.id);
  return ids;
};

export const subtreeNodes = (node: SpecNode): SpecNode[] => {
  const out: Visit[] = [];
  visitNode({ node, path: [] }, out);
  return out.map((visit) => visit.node);
};

export const containsNodes = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(containsNodes);
  if (!isRecord(value)) return false;
  if (isNode(value)) return true;
  return Object.values(value).some(containsNodes);
};

export const placeOf = (definition: BlockDoc, id: NodeId): Place | undefined =>
  indexNodes(definition).get(id)?.place;

export const seqOfPlace = (
  definition: BlockDoc,
  place: Place,
): { seq: Path; list: unknown[] } | { state: string } | undefined => {
  if ('state' in place) return { state: place.state };
  if ('slotDefault' in place) {
    const seq = [...templatePath, 'slots', place.slotDefault, 'default'];
    const list = at(definition, seq);
    return Array.isArray(list) ? { seq, list } : undefined;
  }
  const parent = indexNodes(definition).get(place.parent);
  if (!parent) return undefined;
  const list = parent.node[place.slot as Slot];
  return Array.isArray(list) ? { seq: [...parent.path, place.slot], list } : undefined;
};

export const indexAfter = (list: unknown[], after: NodeId | null) => {
  if (after === null) return 0;
  const found = list.findIndex((item) => isNode(item) && item.id === after);
  return found < 0 ? list.length : found + 1;
};

export const allIds = (definition: BlockDoc) =>
  walk(definition).flatMap((visit) => (visit.node.id ? [visit.node.id] : []));

export const idProblems = (definition: BlockDoc): { path: string; message: string }[] => {
  const seen = new Set<string>();
  const problems: { path: string; message: string }[] = [];
  for (const visit of walk(definition)) {
    const id = visit.node.id;
    const where = visit.path.join('.');
    if (id === undefined) {
      problems.push({ path: where, message: 'every node needs an id' });
      continue;
    }
    if (typeof id !== 'string' || !nodeIdPattern.test(id))
      problems.push({ path: `${where}.id`, message: `${String(id)} is not a node id` });
    else if (seen.has(id)) problems.push({ path: `${where}.id`, message: `${id} is used twice` });
    seen.add(String(id));
  }
  return problems;
};

const mint = (nodes: SpecNode[], used: Set<string>) => {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const base = node.type.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'node';
    let n = (counts.get(base) ?? 0) + 1;
    while (used.has(`${base}-${n}`)) n += 1;
    const id = `${base}-${n}`;
    counts.set(base, n);
    used.add(id);
    node.id = id;
  }
};

export const withIds = (definition: BlockDoc): BlockDoc => {
  const seen = new Set<string>();
  const sound = walk(definition).every((visit) => {
    const id = visit.node.id;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (sound) return definition;
  const next = structuredClone(definition);
  const visits = walk(next);
  const first = new Set<string>();
  for (const visit of visits) {
    const id = visit.node.id;
    if (!id) continue;
    if (first.has(id)) delete visit.node.id;
    else first.add(id);
  }
  const used = new Set(visits.flatMap((visit) => (visit.node.id ? [visit.node.id] : [])));
  mint(
    visits.map((visit) => visit.node).filter((node) => !node.id),
    used,
  );
  return next;
};

export const mintIds = (node: SpecNode, taken: Iterable<string>): SpecNode => {
  const copy = structuredClone(node);
  const used = new Set(taken);
  const seen = new Set<string>();
  const clashing = subtreeNodes(copy).filter((candidate) => {
    const id = candidate.id;
    if (!id || used.has(id) || seen.has(id)) return true;
    seen.add(id);
    return false;
  });
  for (const id of seen) used.add(id);
  mint(clashing, used);
  return copy;
};
