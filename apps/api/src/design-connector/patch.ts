import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

export const maxPatchOperations = 100;
export const maxDiffEntries = 200;

const pointer = z
  .string()
  .max(512)
  .regex(/^(\/([^~/]|~[01])*)+$/, 'a JSON Pointer such as /spec/template/root/children/0');

export const patchOperation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), path: pointer, value: z.unknown() }),
  z.strictObject({ op: z.literal('replace'), path: pointer, value: z.unknown() }),
  z.strictObject({ op: z.literal('remove'), path: pointer }),
  z.strictObject({ op: z.literal('test'), path: pointer, value: z.unknown() }),
  z.strictObject({ op: z.literal('move'), from: pointer, path: pointer }),
  z.strictObject({ op: z.literal('copy'), from: pointer, path: pointer }),
]);

export type PatchOperation = z.infer<typeof patchOperation>;

export const designPatch = z.array(patchOperation).min(1).max(maxPatchOperations);

const reservedSpec = new Set(['tier', 'sharing', 'code', 'builtIn']);

const segmentsOf = (path: string) =>
  path
    .slice(1)
    .split('/')
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));

export const pathProblem = (path: string): string | undefined => {
  const [root, field] = segmentsOf(path);
  if (root !== 'spec' || field === undefined)
    return `${path}: a patch changes the design under /spec only`;
  if (reservedSpec.has(field)) return `${path}: /spec/${field} is not Claude's to change`;
  return undefined;
};

const lookVariable = /^--genai-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const languages = new Set(['nb', 'en']);

type Tree = Record<string, unknown>;

const treeOr = (value: unknown): Tree =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Tree) : {};

export const withLookRoom = <D extends { spec?: Tree }>(definition: D): D => {
  const spec = treeOr(definition.spec);
  const texts = treeOr(spec.texts);
  return {
    ...definition,
    spec: {
      ...spec,
      look: treeOr(spec.look),
      texts: { ...texts, nb: treeOr(texts.nb), en: treeOr(texts.en) },
    },
  };
};

export const withoutLookRoom = <D extends { spec?: Tree }>(definition: D): D => {
  const spec = { ...treeOr(definition.spec) };
  const texts = Object.fromEntries(
    Object.entries(treeOr(spec.texts)).filter(([, words]) => Object.keys(treeOr(words)).length > 0),
  );
  if (Object.keys(texts).length > 0) spec.texts = texts;
  else delete spec.texts;
  if (Object.keys(treeOr(spec.look)).length === 0) delete spec.look;
  return { ...definition, spec };
};

export const lookPathProblem = (path: string): string | undefined => {
  const problem = pathProblem(path);
  if (problem) return problem;
  const [, field, name = '', key, ...rest] = segmentsOf(path);
  const fits =
    rest.length === 0 &&
    ((field === 'look' && lookVariable.test(name) && key === undefined) ||
      (field === 'texts' && languages.has(name) && key !== undefined && key !== ''));
  return fits
    ? undefined
    : `${path}: a look changes only /spec/look/--genai-<name> and /spec/texts/<nb|en>/<key>`;
};

type Json = unknown;

const isRecord = (value: Json): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class PatchFailed extends Error {}

const indexOf = (key: string, length: number, adding: boolean) => {
  if (adding && key === '-') return length;
  if (!/^(0|[1-9]\d*)$/.test(key)) throw new PatchFailed(`${key} is not an array index`);
  const index = Number(key);
  if (index > length || (!adding && index === length))
    throw new PatchFailed(`index ${key} is out of range`);
  return index;
};

const parentOf = (document: Json, path: string) => {
  const segments = segmentsOf(path);
  const last = segments.pop() as string;
  let parent: Json = document;
  for (const key of segments) {
    if (Array.isArray(parent)) parent = parent[indexOf(key, parent.length, false)];
    else if (isRecord(parent) && Object.hasOwn(parent, key)) parent = parent[key];
    else throw new PatchFailed(`${path} does not exist`);
  }
  if (!Array.isArray(parent) && !isRecord(parent)) throw new PatchFailed(`${path} does not exist`);
  return { parent, last };
};

const read = (document: Json, path: string): Json => {
  const { parent, last } = parentOf(document, path);
  if (Array.isArray(parent)) return parent[indexOf(last, parent.length, false)];
  if (!Object.hasOwn(parent, last)) throw new PatchFailed(`${path} does not exist`);
  return parent[last];
};

const add = (document: Json, path: string, value: Json) => {
  const { parent, last } = parentOf(document, path);
  if (Array.isArray(parent)) parent.splice(indexOf(last, parent.length, true), 0, value);
  else parent[last] = value;
};

const remove = (document: Json, path: string) => {
  const { parent, last } = parentOf(document, path);
  if (Array.isArray(parent)) parent.splice(indexOf(last, parent.length, false), 1);
  else if (Object.hasOwn(parent, last)) Reflect.deleteProperty(parent, last);
  else throw new PatchFailed(`${path} does not exist`);
};

export const applyPatch = (
  document: Json,
  operations: PatchOperation[],
  allowed: (path: string) => string | undefined = pathProblem,
): { ok: true; value: Json } | { ok: false; problem: string } => {
  const target = structuredClone(document);
  for (const [i, operation] of operations.entries()) {
    const refused =
      allowed(operation.path) ?? ('from' in operation ? allowed(operation.from) : undefined);
    if (refused) return { ok: false, problem: `patch[${i}]: ${refused}` };
    try {
      switch (operation.op) {
        case 'add':
          add(target, operation.path, structuredClone(operation.value));
          break;
        case 'replace':
          read(target, operation.path);
          remove(target, operation.path);
          add(target, operation.path, structuredClone(operation.value));
          break;
        case 'remove':
          remove(target, operation.path);
          break;
        case 'test':
          if (!isDeepStrictEqual(read(target, operation.path), operation.value))
            throw new PatchFailed(`${operation.path} does not hold the value the test expects`);
          break;
        case 'move': {
          if (operation.path.startsWith(`${operation.from}/`))
            throw new PatchFailed(`${operation.from} cannot move into itself`);
          const value = read(target, operation.from);
          remove(target, operation.from);
          add(target, operation.path, value);
          break;
        }
        case 'copy':
          add(target, operation.path, structuredClone(read(target, operation.from)));
          break;
      }
    } catch (error) {
      if (error instanceof PatchFailed)
        return { ok: false, problem: `patch[${i}] ${operation.op}: ${error.message}` };
      throw error;
    }
  }
  return { ok: true, value: target };
};

export interface DiffEntry {
  path: string;
  change: 'added' | 'removed' | 'changed';
  before?: Json;
  after?: Json;
}

const escape = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

export const diffOf = (before: Json, after: Json, path = ''): DiffEntry[] => {
  const entries: DiffEntry[] = [];
  const walk = (a: Json, b: Json, at: string) => {
    if (entries.length >= maxDiffEntries || isDeepStrictEqual(a, b)) return;
    const keys =
      isRecord(a) && isRecord(b)
        ? [...new Set([...Object.keys(a), ...Object.keys(b)])]
        : Array.isArray(a) && Array.isArray(b)
          ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => String(i))
          : undefined;
    if (!keys) {
      entries.push({ path: at, change: 'changed', before: a, after: b });
      return;
    }
    for (const key of keys) {
      const left = (a as Record<string, Json>)[key];
      const right = (b as Record<string, Json>)[key];
      const here = `${at}/${escape(key)}`;
      const had = Object.hasOwn(a as object, key);
      const has = Object.hasOwn(b as object, key);
      if (entries.length >= maxDiffEntries) return;
      if (had && !has) entries.push({ path: here, change: 'removed', before: left });
      else if (!had && has) entries.push({ path: here, change: 'added', after: right });
      else walk(left, right, here);
    }
  };
  walk(before, after, path);
  return entries;
};

const shown = (value: Json) => {
  const text = JSON.stringify(value) ?? 'undefined';
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
};

export const diffText = (entries: DiffEntry[]) =>
  entries
    .map((e) =>
      e.change === 'added'
        ? `+ ${e.path}: ${shown(e.after)}`
        : e.change === 'removed'
          ? `- ${e.path}: ${shown(e.before)}`
          : `~ ${e.path}: ${shown(e.before)} -> ${shown(e.after)}`,
    )
    .join('\n');
