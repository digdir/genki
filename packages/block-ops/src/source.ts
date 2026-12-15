import {
  Document,
  isAlias,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  Scalar,
  visit,
  type Node as YamlNode,
  type Pair,
  type ToStringOptions,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';
import { applyInPlace, attrPath } from './apply.js';
import { mergeText } from './merge.js';
import { indexNodes, isNode, isRecord, walk, withIds, type Path, type Visit } from './tree.js';
import { nodeSlots } from './types.js';
import type { BlockDoc, DraftState, NodeId, Op, SourceProblem, SpecNode } from './types.js';

export const blockSourceMaxBytes = 64 * 1024;

const errorCodes: Record<string, SourceProblem['code']> = {
  DUPLICATE_KEY: 'duplicate-key',
  TAB_AS_INDENT: 'tab',
};

const readOptions = { uniqueKeys: true, maxAliasCount: 0, prettyErrors: true } as const;

export type ParsedSource =
  { ok: true; definition: BlockDoc } | { ok: false; problems: SourceProblem[] };

export const parseSource = (text: string): ParsedSource => {
  if (new TextEncoder().encode(text).length > blockSourceMaxBytes)
    return {
      ok: false,
      problems: [
        {
          line: 1,
          column: 1,
          code: 'too-large',
          message: `at most ${blockSourceMaxBytes} bytes`,
        },
      ],
    };
  const lines = new LineCounter();
  const doc = parseDocument(text, { ...readOptions, lineCounter: lines });
  const tab = text.split('\n').findIndex((line) => /^\s*\t/.test(line));
  if (tab >= 0)
    return {
      ok: false,
      problems: [
        { line: tab + 1, column: 1, code: 'tab', message: 'indent with spaces, not tabs' },
      ],
    };
  if (doc.errors.length > 0)
    return {
      ok: false,
      problems: doc.errors.map((error) => ({
        line: error.linePos?.[0].line ?? 1,
        column: error.linePos?.[0].col ?? 1,
        code: errorCodes[error.code] ?? 'syntax',
        message: error.message.split('\n')[0] ?? error.message,
      })),
    };
  const problems: SourceProblem[] = [];
  const report = (
    node: { range?: [number, number, number] | null },
    code: SourceProblem['code'],
    message: string,
  ) => {
    const position = lines.linePos(node.range?.[0] ?? 0);
    problems.push({ line: position.line, column: position.col, code, message });
  };
  visit(doc, {
    Node: (_key, node) => {
      if (isAlias(node)) report(node, 'alias', 'aliases are not allowed in a design element');
      else {
        if (node.anchor) report(node, 'anchor', 'anchors are not allowed in a design element');
        if (node.tag) report(node, 'tag', 'tags are not allowed in a design element');
      }
    },
  });
  if (problems.length > 0) return { ok: false, problems };
  if (!isMap(doc.contents))
    return {
      ok: false,
      problems: [
        { line: 1, column: 1, code: 'not-a-mapping', message: 'a design element is a mapping' },
      ],
    };
  return { ok: true, definition: doc.toJS() as BlockDoc };
};

const canonicalJson = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonicalJson)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort()
            .map((key) => [key, canonicalJson(value[key])]),
        )
      : value;

export const sameData = (a: unknown, b: unknown) =>
  JSON.stringify(canonicalJson(a)) === JSON.stringify(canonicalJson(b));

const orders: Record<string, string[]> = {
  top: ['apiVersion', 'kind', 'metadata', 'spec'],
  metadata: ['tenant', 'id', 'name'],
  spec: [
    'tier',
    'builtIn',
    'title',
    'summary',
    'zones',
    'sharing',
    'events',
    'states',
    'props',
    'texts',
    'template',
    'code',
  ],
  template: ['version', 'tokens', 'variants', 'slots', 'responsive', 'states', 'root'],
};

const ordered = (value: Record<string, unknown>, first: string[], last: string[] = []) => {
  const keys = Object.keys(value);
  const head = first.filter((key) => keys.includes(key));
  const tail = last.filter((key) => keys.includes(key));
  const middle = keys.filter((key) => !head.includes(key) && !tail.includes(key));
  const extensions = middle.filter((key) => key.startsWith('x-'));
  const plain = middle.filter((key) => !key.startsWith('x-'));
  return [...head, ...plain, ...extensions, ...tail];
};

const structural = new Set<string>([...nodeSlots, 'columns']);

export const canonicalNode = (node: SpecNode): SpecNode => {
  const out: Record<string, unknown> = {};
  const rest = Object.keys(node).filter((key) => key !== 'id' && key !== 'type');
  const keys = [
    ...['id', 'type'].filter((key) => Object.hasOwn(node, key)),
    ...rest.filter((key) => key !== 'look' && !key.startsWith('x-') && !structural.has(key)),
    ...rest.filter((key) => key === 'look'),
    ...rest.filter((key) => key.startsWith('x-')),
    ...rest.filter((key) => structural.has(key)),
  ];
  for (const key of keys) {
    const value = node[key];
    if ((nodeSlots as readonly string[]).includes(key) && Array.isArray(value))
      out[key] = value.map((child) => (isNode(child) ? canonicalNode(child) : child));
    else if (key === 'columns' && Array.isArray(value))
      out[key] = value.map((column) =>
        isRecord(column) && isNode(column.cell)
          ? { ...column, cell: canonicalNode(column.cell) }
          : column,
      );
    else out[key] = value;
  }
  return out as SpecNode;
};

const reorder = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.map((key) => [key, value[key]]));

const canonicalDefinition = (definition: BlockDoc): BlockDoc => {
  const top = reorder(definition, ordered(definition, orders.top as string[]));
  if (isRecord(top.metadata))
    top.metadata = reorder(top.metadata, ordered(top.metadata, orders.metadata as string[]));
  if (isRecord(top.spec)) {
    const spec = reorder(top.spec, ordered(top.spec, orders.spec as string[]));
    if (isRecord(spec.template)) {
      const template = reorder(spec.template, ordered(spec.template, orders.template as string[]));
      if (isNode(template.root)) template.root = canonicalNode(template.root);
      if (isRecord(template.states))
        template.states = Object.fromEntries(
          Object.entries(template.states).map(([state, node]) => [
            state,
            isNode(node) ? canonicalNode(node) : node,
          ]),
        );
      if (isRecord(template.slots))
        template.slots = Object.fromEntries(
          Object.entries(template.slots).map(([name, slot]) => [
            name,
            isRecord(slot) && Array.isArray(slot.default)
              ? {
                  ...slot,
                  default: slot.default.map((node) => (isNode(node) ? canonicalNode(node) : node)),
                }
              : slot,
          ]),
        );
      spec.template = template;
    }
    top.spec = spec;
  }
  return top;
};

const writeOptions = (source?: string): ToStringOptions => {
  const lines = source?.split('\n') ?? [];
  let indentSeq = true;
  for (let i = 1; i < lines.length; i += 1) {
    const before = /^(\s*)[^\s#-][^#]*:\s*$/.exec(lines[i - 1] as string);
    const item = /^(\s*)- /.exec(lines[i] as string);
    if (before && item && before[1] === item[1]) {
      indentSeq = false;
      break;
    }
  }
  const indents = lines.map((line) => /^( +)\S/.exec(line)?.[1]?.length ?? 0).filter((n) => n > 0);
  const indent = indents.length > 0 ? Math.min(...indents) : 2;
  return { lineWidth: 0, indentSeq, indent: indent >= 2 && indent <= 8 ? indent : 2 };
};

export const emitSource = (definition: BlockDoc): string =>
  new Document(canonicalDefinition(definition), { aliasDuplicateObjects: false }).toString(
    writeOptions(),
  );

const yamlPath = (data: unknown, path: (string | number)[]): (string | number)[] => {
  const out: (string | number)[] = [];
  let inner: unknown = data;
  for (const key of path) {
    const index = Array.isArray(inner) && /^\d+$/.test(String(key)) ? Number(key) : String(key);
    out.push(index);
    inner = Array.isArray(inner)
      ? inner[index as number]
      : isRecord(inner)
        ? inner[index as string]
        : undefined;
  }
  return out;
};

const isPrimitive = (value: unknown) =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

const keyOf = (pair: Pair) => (isScalar(pair.key) ? pair.key.value : pair.key);

const commentsOf = (pair: Pair) => {
  const key = pair.key as { commentBefore?: string | null; comment?: string | null } | null;
  const value = pair.value as { commentBefore?: string | null; comment?: string | null } | null;
  return [key?.commentBefore, key?.comment, value?.commentBefore, value?.comment].filter(
    (text): text is string => typeof text === 'string' && text.length > 0,
  );
};

const removePair = (doc: Document, path: (string | number)[]) => {
  const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : doc.contents;
  const key = path.at(-1);
  if (!isMap(parent)) {
    doc.deleteIn(path);
    return;
  }
  const at = parent.items.findIndex((pair) => keyOf(pair) === key);
  const pair = parent.items[at];
  if (!pair) return;
  const kept = commentsOf(pair);
  parent.items.splice(at, 1);
  if (kept.length === 0) return;
  const next = parent.items[at]?.key;
  if (isScalar(next)) next.commentBefore = [...kept, next.commentBefore].filter(Boolean).join('\n');
  else parent.comment = [parent.comment, ...kept].filter(Boolean).join('\n');
};

const setValue = (doc: Document, path: (string | number)[], value: unknown) => {
  if (value === undefined) {
    if (doc.hasIn(path)) removePair(doc, path);
    return;
  }
  const existing = doc.getIn(path, true);
  if (isScalar(existing) && isPrimitive(value)) {
    if (typeof existing.value !== typeof value && existing.type !== Scalar.PLAIN)
      existing.type = Scalar.PLAIN;
    existing.value = value;
    return;
  }
  const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : doc.contents;
  if (parent !== undefined && !isCollection(parent)) doc.deleteIn(path.slice(0, -1));
  doc.setIn(path, doc.createNode(value, { aliasDuplicateObjects: false }));
};

const seqAt = (doc: Document, path: Path): YAMLSeq => {
  const found = doc.getIn(path, true);
  if (!isSeq(found)) throw new Error(`no list at ${path.join('.')}`);
  return found;
};

const takeNode = (doc: Document, visit: Visit): YamlNode => {
  if (visit.seq !== undefined && visit.index !== undefined) {
    const seq = seqAt(doc, visit.seq);
    return seq.items.splice(visit.index, 1)[0] as YamlNode;
  }
  const node = doc.getIn(visit.path, true) as YamlNode;
  doc.deleteIn(visit.path);
  return node;
};

const putNode = (doc: Document, visit: Visit, node: YamlNode) => {
  if (visit.seq !== undefined && visit.index !== undefined)
    seqAt(doc, visit.seq).items.splice(visit.index, 0, node);
  else doc.setIn(visit.path, node);
};

const editDocument = (doc: Document, data: BlockDoc, op: Op) => {
  const before = (id: NodeId) => indexNodes(data).get(id);
  switch (op.op) {
    case 'set': {
      const found = before(op.node) as Visit;
      const segments = attrPath(op.attr);
      const nodePath = yamlPath(data, found.path);
      const target = yamlPath(data, [...found.path, ...segments]);
      const fresh = !Object.hasOwn(found.node, segments[0] as string);
      applyInPlace(data, op);
      const map = doc.getIn(nodePath, true);
      if (fresh && op.value !== undefined && isMap(map)) {
        const [head, ...rest] = segments as [string, ...string[]];
        const nested = rest.reduceRight<unknown>((inner, key) => ({ [key]: inner }), op.value);
        const at = map.items.findIndex((pair) => structural.has(String(keyOf(pair))));
        map.items.splice(
          at < 0 ? map.items.length : at,
          0,
          doc.createPair(head, nested, { aliasDuplicateObjects: false }),
        );
        return;
      }
      setValue(doc, target, op.value);
      return;
    }
    case 'setText':
    case 'setField': {
      const path = op.op === 'setText' ? ['spec', 'texts', op.lang, op.key] : op.path;
      const target = yamlPath(data, path);
      applyInPlace(data, op);
      setValue(doc, target, op.value);
      return;
    }
    case 'insert': {
      applyInPlace(data, op);
      const placed = indexNodes(data).get(op.node.id as string) as Visit;
      putNode(
        doc,
        placed,
        doc.createNode(canonicalNode(op.node), { aliasDuplicateObjects: false }) as YamlNode,
      );
      return;
    }
    case 'remove': {
      const found = before(op.node) as Visit;
      applyInPlace(data, op);
      takeNode(doc, found);
      return;
    }
    case 'move': {
      const found = before(op.node) as Visit;
      applyInPlace(data, op);
      const moved = takeNode(doc, found);
      putNode(doc, indexNodes(data).get(op.node) as Visit, moved);
      return;
    }
  }
};

const finish = (doc: Document, before: string, data: BlockDoc): DraftState => {
  const options = writeOptions(before);
  const edited = doc.toString(options);
  const normalized = parseDocument(before, readOptions).toString(options);
  const merged = normalized === before ? edited : mergeText(normalized, before, edited);
  const parsed = parseSource(merged);
  return {
    definition: data,
    source: parsed.ok && sameData(parsed.definition, data) ? merged : edited,
  };
};

export const applySourceOps = (state: DraftState, ops: readonly Op[]): DraftState => {
  if (ops.length === 0) return state;
  const data = structuredClone(state.definition);
  const doc = parseDocument(state.source, readOptions);
  for (const op of ops) editDocument(doc, data, op);
  return finish(doc, state.source, data);
};

export const sourceWithIds = (state: DraftState): DraftState => {
  const next = withIds(state.definition);
  if (next === state.definition) return state;
  const doc = parseDocument(state.source, readOptions);
  const before = walk(state.definition);
  walk(next).forEach((visit, i) => {
    if (before[i]?.node.id === visit.node.id) return;
    const map = doc.getIn(yamlPath(next, visit.path), true) as YAMLMap;
    if (map.has('id')) {
      map.set('id', visit.node.id);
      return;
    }
    const typeAt = map.items.findIndex((pair) => keyOf(pair) === 'type');
    map.items.splice(typeAt + 1, 0, doc.createPair('id', visit.node.id));
  });
  return finish(doc, state.source, next);
};
