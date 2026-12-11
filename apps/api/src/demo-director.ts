import { hasher } from '@genai/crypto-policy/node';
import { isDeepStrictEqual } from 'node:util';
import { claimsWithoutSource } from '@genai/contracts';
import { filmFields, sceneFields, type DemoCheck } from '@genai/strategy-builder';
import { platformScope, type ConfigEntry, type ConfigEntryStore } from './config-store.js';
import { demoSpec, problemsOf, type DemoProblem, type DemoSpec } from './demos.js';
import { demoScreens, unspokenCues } from './demo-writer.js';

export const threadKind = 'demo-director-thread';
export const changeKind = 'demo-change';

export type DemoStep = DemoSpec['steps'][number];
export type SceneStep = DemoStep & { id: string };
export type SpecWithIds = Omit<DemoSpec, 'steps'> & { steps: SceneStep[] };

export const withSceneIds = (spec: DemoSpec): SpecWithIds => {
  const taken = new Set(spec.steps.flatMap((s) => (s.id ? [s.id] : [])));
  let next = 1;
  const fresh = (i: number) => {
    if (!taken.has(`s${i + 1}`)) return `s${i + 1}`;
    while (taken.has(`s${next}`)) next++;
    return `s${next}`;
  };
  return {
    ...spec,
    steps: spec.steps.map((step, i) => {
      if (step.id) return step as SceneStep;
      const id = fresh(i);
      taken.add(id);
      return { ...step, id };
    }),
  };
};

const withoutId = (step: DemoStep): Omit<DemoStep, 'id'> =>
  Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'id')) as Omit<DemoStep, 'id'>;

export const sceneTag = (step: DemoStep) =>
  `"${hasher('content')
    .update(JSON.stringify(withoutId(step)))
    .digest('hex')
    .slice(0, 16)}"`;

export const sceneTags = (spec: SpecWithIds) =>
  Object.fromEntries(spec.steps.map((s) => [s.id, sceneTag(s)]));

export const demoWarnings = (spec: DemoSpec, screens: readonly string[]): DemoProblem[] => {
  const known = new Set(screens);
  return [
    ...(known.has(spec.path)
      ? []
      : [{ path: 'path', message: 'not a known screen of the demo app' }]),
    ...spec.steps.flatMap((step, i) => [
      ...(step.page && !known.has(step.page)
        ? [{ path: `steps.${i}.page`, message: 'not a known screen of the demo app' }]
        : []),
      ...unspokenCues(step).map((cue) => ({
        path: `steps.${i}.scene.${cue.path}`,
        message: 'a cue word is a word the step says',
      })),
    ]),
    ...claimsWithoutSource(spec.claims).map((i) => ({
      path: `claims.${i}.source`,
      message: 'a claim needs a source',
    })),
  ];
};

export const checkDirectorDemo = (demo: unknown, screens: readonly string[]): DemoCheck => {
  const parsed = demoSpec.safeParse(demo);
  if (!parsed.success) return { errors: problemsOf(parsed.error), warnings: [] };
  const known = new Set(screens);
  const pages = parsed.data.steps.flatMap((s, i) =>
    s.page && !known.has(s.page)
      ? [{ path: `steps.${i}.page`, message: 'not a screen of the demo app' }]
      : [],
  );
  return { errors: pages, warnings: demoWarnings(parsed.data, screens) };
};

export const screensOf = (spec: DemoSpec) => [
  ...new Set([
    ...demoScreens[spec.app],
    spec.path,
    ...spec.steps.flatMap((s) => (s.page ? [s.page] : [])),
  ]),
];

export interface DemoChange {
  id: string;
  sceneId: string | null;
  field: string;
  before: unknown;
  after: unknown;
  position?: number;
  afterScene?: string | null;
}

export interface ChangeSpec extends DemoChange {
  demo: string;
  demoVersion: number;
  source: 'director' | 'scene';
  by: string;
  at: string;
  undone?: { by: string; at: string; demoVersion: number };
}

const valueOf = (record: Record<string, unknown>, field: string) => record[field] ?? null;

export const diffDemos = (
  before: SpecWithIds,
  after: SpecWithIds,
  newId: () => string,
): DemoChange[] => {
  const changes: DemoChange[] = [];
  for (const field of filmFields) {
    const was = valueOf(before, field);
    const now = valueOf(after, field);
    if (!isDeepStrictEqual(was, now))
      changes.push({ id: newId(), sceneId: null, field, before: was, after: now });
  }
  const afterIds = new Set(after.steps.map((s) => s.id));
  before.steps.forEach((step, position) => {
    if (!afterIds.has(step.id))
      changes.push({
        id: newId(),
        sceneId: step.id,
        field: 'step',
        before: step,
        after: null,
        position,
        afterScene: before.steps[position - 1]?.id ?? null,
      });
  });
  const beforeById = new Map(before.steps.map((s) => [s.id, s]));
  after.steps.forEach((step, position) => {
    const was = beforeById.get(step.id);
    if (!was) {
      changes.push({
        id: newId(),
        sceneId: step.id,
        field: 'step',
        before: null,
        after: step,
        position,
        afterScene: after.steps[position - 1]?.id ?? null,
      });
      return;
    }
    for (const field of sceneFields) {
      const old = valueOf(was, field);
      const now = valueOf(step, field);
      if (!isDeepStrictEqual(old, now))
        changes.push({ id: newId(), sceneId: step.id, field, before: old, after: now });
    }
  });
  return changes;
};

const setField = <T extends Record<string, unknown>>(record: T, field: string, value: unknown) => {
  const next = Object.fromEntries(Object.entries(record).filter(([key]) => key !== field));
  if (value !== null && value !== undefined) next[field] = value;
  return next as T;
};

export class ChangeRefused extends Error {}

const sceneValue = (spec: SpecWithIds, change: Pick<DemoChange, 'sceneId' | 'field'>) => {
  if (change.sceneId === null) return valueOf(spec, change.field);
  const step = spec.steps.find((s) => s.id === change.sceneId);
  if (change.field === 'step') return step ?? null;
  if (!step) throw new ChangeRefused('the scene is gone');
  return valueOf(step, change.field);
};

export const applyValue = (
  spec: SpecWithIds,
  change: Pick<DemoChange, 'sceneId' | 'field' | 'position' | 'afterScene'>,
  value: unknown,
): SpecWithIds => {
  if (change.sceneId === null) return setField(spec, change.field, value);
  if (change.field === 'step') {
    const steps = spec.steps.filter((s) => s.id !== change.sceneId);
    if (value === null) return { ...spec, steps };
    const anchor =
      change.afterScene === undefined
        ? -2
        : change.afterScene === null
          ? -1
          : steps.findIndex((s) => s.id === change.afterScene);
    const at = anchor >= -1 ? anchor + 1 : Math.min(change.position ?? steps.length, steps.length);
    return { ...spec, steps: [...steps.slice(0, at), value as SceneStep, ...steps.slice(at)] };
  }
  return {
    ...spec,
    steps: spec.steps.map((s) => (s.id === change.sceneId ? setField(s, change.field, value) : s)),
  };
};

export const rebase = (
  base: SpecWithIds,
  latest: SpecWithIds,
  changes: readonly DemoChange[],
): { spec: SpecWithIds; applied: DemoChange[]; skipped: DemoChange[] } => {
  let spec = latest;
  const applied: DemoChange[] = [];
  const skipped: DemoChange[] = [];
  for (const change of changes) {
    const untouched = (() => {
      try {
        return isDeepStrictEqual(sceneValue(latest, change), sceneValue(base, change));
      } catch {
        return false;
      }
    })();
    const sceneSame =
      change.sceneId === null ||
      change.field === 'step' ||
      isDeepStrictEqual(
        latest.steps.find((s) => s.id === change.sceneId),
        base.steps.find((s) => s.id === change.sceneId),
      );
    if (!untouched || !sceneSame) {
      skipped.push(change);
      continue;
    }
    spec = applyValue(spec, change, change.after);
    applied.push(change);
  }
  return { spec, applied, skipped };
};

export const undoChange = (spec: SpecWithIds, change: DemoChange): SpecWithIds => {
  if (!isDeepStrictEqual(sceneValue(spec, change), change.after))
    throw new ChangeRefused('the scene has changed since; undo the later change first');
  return applyValue(spec, change, change.before);
};

export interface ThreadMessage {
  id: string;
  role: 'user' | 'director';
  text: string;
  at: string;
  by?: string;
  sceneId?: string;
  runId?: string;
  costNok?: number;
  costUsd?: number | null;
  changes?: DemoChange[];
  proposals?: unknown[];
}

export interface ThreadSpec {
  threadId: string;
  demo: string;
  messages: ThreadMessage[];
}

export const threadLimit = 200;

export const latestThread = async (store: ConfigEntryStore, demo: string) =>
  (await store.history(threadKind, platformScope, demo)).at(-1) as
    ConfigEntry<ThreadSpec> | undefined;

export const latestChange = async (store: ConfigEntryStore, id: string) =>
  (await store.history(changeKind, platformScope, id)).at(-1) as
    ConfigEntry<ChangeSpec> | undefined;
