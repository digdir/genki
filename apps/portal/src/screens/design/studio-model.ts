import { isMap, isSeq, parseDocument, stringify } from 'yaml';

export type Doc = Record<string, unknown>;
export type Path = (string | number)[];
export type Origin = 'stage' | 'panel' | 'code' | 'claude' | 'keyboard' | 'check';

export type Op =
  | { op: 'setField'; path: Path; value?: unknown }
  | { op: 'setText'; lang: string; key: string; value?: string };

export interface Draft {
  definition: Doc;
  source: string;
}

export interface Entry {
  label: string;
  origin: Origin;
  before: Draft;
  after: Draft;
}

export interface History {
  draft: Draft;
  past: Entry[];
  future: Entry[];
}

export interface SourceProblem {
  line: number;
  message: string;
}

const isRecord = (value: unknown): value is Doc =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const getIn = (doc: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (at, key) =>
      Array.isArray(at) ? at[Number(key)] : isRecord(at) ? (at as Doc)[String(key)] : undefined,
    doc,
  );

export const setIn = (doc: unknown, path: Path, value: unknown): unknown => {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(doc)) {
    const index = Number(head);
    const next = [...doc];
    if (rest.length === 0 && value === undefined) next.splice(index, 1);
    else next[index] = setIn(doc[index], rest, value);
    return next;
  }
  const record: Doc = isRecord(doc) ? doc : {};
  const key = String(head);
  if (rest.length === 0 && value === undefined)
    return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
  return { ...record, [key]: setIn(record[key], rest, value) };
};

const textPath = (lang: string, key: string): Path => ['spec', 'texts', lang, key];

export const pathOf = (op: Op): Path => (op.op === 'setText' ? textPath(op.lang, op.key) : op.path);

export const applyOps = (doc: Doc, ops: readonly Op[]): Doc =>
  ops.reduce<Doc>((at, op) => setIn(at, pathOf(op), op.value) as Doc, doc);

export const emitSource = (doc: Doc) => stringify(doc, { lineWidth: 0 });

const toYamlPath = (path: Path) => path.map((p) => (typeof p === 'number' ? p : String(p)));

export const sourceAfter = (source: string, doc: Doc, ops: readonly Op[]) => {
  const parsed = parseDocument(source);
  if (parsed.errors.length > 0 || !isMap(parsed.contents)) return emitSource(doc);
  for (const op of ops) {
    const path = toYamlPath(pathOf(op));
    if (op.value === undefined) parsed.deleteIn(path);
    else if (path.length > 1 && isSeq(parsed.getIn(path.slice(0, -1), true)))
      parsed.setIn(path, parsed.createNode(op.value));
    else parsed.setIn(path, parsed.createNode(op.value));
  }
  const text = parsed.toString({ lineWidth: 0 });
  const back = parseDocument(text).toJS() as unknown;
  return JSON.stringify(back) === JSON.stringify(doc) ? text : emitSource(doc);
};

const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

export const parseSource = (
  text: string,
): { ok: true; definition: Doc } | { ok: false; problems: SourceProblem[] } => {
  const tab = text.split('\n').findIndex((l) => /^\s*\t/.test(l));
  if (tab >= 0) return { ok: false, problems: [{ line: tab + 1, message: 'tab' }] };
  const parsed = parseDocument(text, { uniqueKeys: true });
  if (parsed.errors.length > 0)
    return {
      ok: false,
      problems: parsed.errors.map((e) => ({
        line: lineOf(text, e.pos[0]),
        message: e.message.split('\n')[0] ?? e.message,
      })),
    };
  const definition = parsed.toJS() as unknown;
  if (!isRecord(definition)) return { ok: false, problems: [{ line: 1, message: 'not-a-map' }] };
  return { ok: true, definition };
};

export const lineWith = (text: string, needle: string) => {
  const at = text.split('\n').findIndex((l) => l.includes(needle));
  return at >= 0 ? at + 1 : 1;
};

export const startHistory = (definition: Doc, source?: string): History => ({
  draft: { definition, source: source ?? emitSource(definition) },
  past: [],
  future: [],
});

export const applyToHistory = (
  history: History,
  ops: readonly Op[],
  label: string,
  origin: Origin,
): History => {
  if (ops.length === 0) return history;
  const definition = applyOps(history.draft.definition, ops);
  if (JSON.stringify(definition) === JSON.stringify(history.draft.definition)) return history;
  const after = { definition, source: sourceAfter(history.draft.source, definition, ops) };
  return {
    draft: after,
    past: [...history.past, { label, origin, before: history.draft, after }],
    future: [],
  };
};

export const replaceInHistory = (
  history: History,
  draft: Draft,
  label: string,
  origin: Origin,
): History =>
  draft.source === history.draft.source
    ? history
    : {
        draft,
        past: [...history.past, { label, origin, before: history.draft, after: draft }],
        future: [],
      };

export const undoHistory = (history: History): History => {
  const last = history.past.at(-1);
  if (!last) return history;
  return { draft: last.before, past: history.past.slice(0, -1), future: [last, ...history.future] };
};

export const redoHistory = (history: History): History => {
  const next = history.future[0];
  if (!next) return history;
  return { draft: next.after, past: [...history.past, next], future: history.future.slice(1) };
};

export interface Change {
  path: string;
  change: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

const escape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const unescape = (key: string) => key.replace(/~1/g, '/').replace(/~0/g, '~');

export const pointerPath = (pointer: string): Path =>
  pointer
    .split('/')
    .slice(1)
    .map((p) => unescape(p));

export const diffDocs = (before: unknown, after: unknown, at = ''): Change[] => {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const bothRecords = isRecord(before) && isRecord(after);
  const bothArrays = Array.isArray(before) && Array.isArray(after);
  if (!bothRecords && !bothArrays) return [{ path: at, change: 'changed', before, after }];
  const keys = bothRecords
    ? [...new Set([...Object.keys(before), ...Object.keys(after)])]
    : Array.from(
        { length: Math.max((before as unknown[]).length, (after as unknown[]).length) },
        (_, i) => String(i),
      );
  return keys.flatMap((key) => {
    const left = (before as Doc)[key];
    const right = (after as Doc)[key];
    const here = `${at}/${escape(key)}`;
    const had = Object.hasOwn(before as object, key);
    const has = Object.hasOwn(after as object, key);
    if (had && !has) return [{ path: here, change: 'removed' as const, before: left }];
    if (!had && has) return [{ path: here, change: 'added' as const, after: right }];
    return diffDocs(left, right, here);
  });
};

export const applyChanges = (doc: Doc, changes: readonly Change[]): Op[] => {
  const ops = changes
    .filter((c) => c.path.startsWith('/'))
    .map((c) => ({
      op: 'setField' as const,
      path: pointerPath(c.path).map((p, i, all) =>
        Array.isArray(getIn(doc, all.slice(0, i))) ? Number(p) : p,
      ),
      ...(c.change === 'removed' ? {} : { value: c.after }),
    }));
  const index = (op: { path: Path }) => {
    const last = op.path.at(-1);
    return typeof last === 'number' ? last : -1;
  };
  return [
    ...ops.filter((op) => 'value' in op),
    ...ops.filter((op) => !('value' in op)).sort((x, y) => index(y) - index(x)),
  ];
};

export interface NodeRef {
  id: string;
  type: string;
  path: Path;
}

const nodeSlots = ['children', 'items', 'then', 'else'] as const;

export const templateNodes = (definition: Doc): NodeRef[] => {
  const template = getIn(definition, ['spec', 'template']);
  if (!isRecord(template)) return [];
  const found: NodeRef[] = [];
  const walk = (node: unknown, path: Path) => {
    if (!isRecord(node)) return;
    if (typeof node.id === 'string' && typeof node.type === 'string')
      found.push({ id: node.id, type: node.type, path });
    for (const slot of nodeSlots) {
      const list = node[slot];
      if (Array.isArray(list)) list.forEach((child, i) => walk(child, [...path, slot, i]));
    }
  };
  const base: Path = ['spec', 'template'];
  walk(template.root, [...base, 'root']);
  if (isRecord(template.states))
    for (const [name, node] of Object.entries(template.states))
      walk(node, [...base, 'states', name]);
  if (isRecord(template.slots))
    for (const [name, slot] of Object.entries(template.slots)) {
      const list = isRecord(slot) ? slot.default : undefined;
      if (Array.isArray(list))
        list.forEach((child, i) => walk(child, [...base, 'slots', name, 'default', i]));
    }
  return found;
};

export const findNode = (definition: Doc, id: string) =>
  templateNodes(definition).find((n) => n.id === id);

export const nodeAt = (definition: Doc, pointer: string) => {
  const path = pointerPath(pointer);
  const nodes = templateNodes(definition);
  let best: NodeRef | undefined;
  for (const node of nodes) {
    const head = node.path.map(String);
    if (head.length <= path.length && head.every((p, i) => p === path[i]))
      if (!best || head.length > best.path.length) best = node;
  }
  return best;
};

export const toPointer = (path: Path) => path.map((p) => `/${escape(String(p))}`).join('');

export interface Hunk {
  key: string;
  node?: NodeRef | undefined;
  changes: Change[];
}

export const hunksOf = (base: Doc, after: Doc, changes: readonly Change[]): Hunk[] => {
  const groups = new Map<string, Hunk>();
  for (const change of changes) {
    const node = nodeAt(after, change.path) ?? nodeAt(base, change.path);
    const key = node ? node.id : pointerPath(change.path).slice(0, 3).join('.');
    const hunk = groups.get(key) ?? { key, node, changes: [] };
    hunk.changes.push(change);
    groups.set(key, hunk);
  }
  return [...groups.values()];
};

export interface DiffLine {
  sign: ' ' | '+' | '-';
  text: string;
}

export const lineDiff = (before: string, after: string): DiffLine[] => {
  const a = before.split('\n');
  const b = after.split('\n');
  const width = b.length + 1;
  const table = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number) => table[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ sign: ' ', text: a[i] ?? '' });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) out.push({ sign: '-', text: a[i++] ?? '' });
    else out.push({ sign: '+', text: b[j++] ?? '' });
  }
  while (i < a.length) out.push({ sign: '-', text: a[i++] ?? '' });
  while (j < b.length) out.push({ sign: '+', text: b[j++] ?? '' });
  return out;
};

export const changedOnly = (lines: readonly DiffLine[], context = 2) =>
  lines.filter((line, i) =>
    lines.slice(Math.max(0, i - context), i + context + 1).some((near) => near.sign !== ' '),
  );

export const issueUrl = (title: string, body: string) =>
  `https://github.com/digdir/genki/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;

const longestQuery = 8000;

export const claudeUrl = (prompt: string) => {
  const query = encodeURIComponent(prompt);
  return query.length > longestQuery ? 'https://claude.ai/new' : `https://claude.ai/new?q=${query}`;
};
