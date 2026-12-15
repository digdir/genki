import { useEffect, useSyncExternalStore } from 'react';
import type { ApiClient } from '../../api';
import type { TechniqueDetail } from '../../api/techniques';
import {
  guaranteeNames,
  prototypeRoleModels,
  prototypeServiceNames,
  prototypeSlotSpecs,
  seedAssignments,
  seedStepDefs,
} from '../../mock/techniques';
import { setting } from '../../runtime-config';
import { agentOutline, agentOutlineId, fromApi, slotSpecsFrom, toDefinition } from './convert';
import { plainDigdirTechnique } from './plain';
import type {
  Assignment,
  Baseline,
  Owner,
  Residency,
  SlotSpec,
  Step,
  StepDef,
  Technique,
  TechniqueState,
} from './model';

export * from './model';
export {
  authRefs,
  prototypeRoleModels as roleModels,
  prototypeRoles as roles,
} from '../../mock/techniques';

const empty = (prototype: boolean): TechniqueState => ({
  techniques: [],
  stepDefs: prototype ? seedStepDefs() : [],
  assignments: prototype ? seedAssignments() : {},
  slots: prototype ? prototypeSlotSpecs : {},
  guarantees: guaranteeNames,
  serviceNames: prototype ? prototypeServiceNames : {},
  status: 'idle',
  prototype,
});

const isPrototype = () => setting('API') === 'mock';

let state: TechniqueState = empty(isPrototype());
let source: { api: ApiClient; tenant: string; locale: 'nb' | 'en' } | undefined;
let loading: Promise<void> | undefined;
const outline = agentOutline();
const listeners = new Set<() => void>();
const emit = () => {
  state = { ...state };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const viewOf = (dto: TechniqueDetail, locale: 'nb' | 'en'): Technique => {
  const fromDefinition = fromApi(dto, locale);
  if (!state.prototype || !dto.prototype) return fromDefinition;
  const view = dto.prototype as Technique;
  const plain = view.owner === 'digdir' ? plainDigdirTechnique(view.id, locale) : undefined;
  const named = plain ? { ...view, ...plain } : view;
  return fromDefinition.api ? { ...named, api: fromDefinition.api } : named;
};

const fetchAll = async (api: ApiClient, tenant: string, locale: 'nb' | 'en') => {
  const [list, slots] = await Promise.all([
    api.techniques.list(tenant),
    api.techniques.slots(tenant),
  ]);
  const details = await Promise.all(
    list.map((t) => api.techniques.get(tenant, t.id, { owner: t.publisher })),
  );
  const techniques = details.map((d) => viewOf(d, locale));
  return {
    techniques,
    slots: state.prototype ? prototypeSlotSpecs : slotSpecsFrom(slots, details, locale),
    guarantees: slots.guarantees.map((id) => ({
      id,
      name: guaranteeNames.find((g) => g.id === id)?.name ?? id,
    })),
  };
};

export const loadTechniques = (api: ApiClient, tenant: string, locale: 'nb' | 'en' = 'nb') => {
  const same =
    source?.api === api && source.tenant === tenant && source.locale === locale && loading;
  if (same) return loading;
  source = { api, tenant, locale };
  state.status = 'loading';
  emit();
  const run = fetchAll(api, tenant, locale).then(
    (loaded) => {
      if (source?.api !== api || source.tenant !== tenant) return;
      state = { ...state, ...loaded, status: 'ready' };
      emit();
    },
    () => {
      if (source?.api !== api || source.tenant !== tenant) return;
      state.status = 'error';
      emit();
    },
  );
  loading = run;
  return run;
};

const reload = async () => {
  if (!source) return;
  loading = undefined;
  await loadTechniques(source.api, source.tenant, source.locale);
};

export const resetTechniques = () => {
  state = empty(isPrototype());
  source = undefined;
  loading = undefined;
  emit();
};

export const useTechniqueState = (from?: {
  api: ApiClient;
  tenant: string;
  locale?: 'nb' | 'en';
}) => {
  const api = from?.api;
  const tenant = from?.tenant;
  const locale = from?.locale ?? 'nb';
  useEffect(() => {
    if (!api || !tenant) return;
    if (state.prototype !== isPrototype()) state = empty(isPrototype());
    void loadTechniques(api, tenant, locale);
  }, [api, tenant, locale]);
  return useSyncExternalStore(subscribe, () => state);
};

export const techniqueById = (s: TechniqueState, id: string) =>
  s.techniques.find((x) => x.id === id) ?? (id === agentOutlineId ? outline : undefined);

export const stepDefById = (s: TechniqueState, id: string) => s.stepDefs.find((x) => x.id === id);

export const slotSpecOf = (slot: string): SlotSpec | undefined => state.slots[slot];

export const hasRunNumbers = (t: Technique) =>
  Object.keys(t.baseline).length > 0 || flatSteps(t.steps).some((s) => s.run);

const strategyDefault: Record<string, string> = {
  'agent-loop': 'agent',
  'rag-single-shot': 'svar-fra-dokumenter',
};

export const boundTechnique = (
  s: TechniqueState,
  strategy: { id?: string; config?: Record<string, unknown> } | undefined,
): Assignment | undefined => {
  if (strategy?.id !== 'step-flow') return undefined;
  const flow = strategy.config?.flow;
  if (typeof flow !== 'string') return undefined;
  const technique = techniqueById(s, flow.split('@')[0] ?? '');
  if (!technique || technique.id === agentOutlineId) return undefined;
  const preset = strategy.config?.preset;
  const fills = strategy.config?.fills as Record<string, string> | undefined;
  return {
    technique: technique.id,
    preset: typeof preset === 'string' ? preset : (technique.presets[0]?.id ?? ''),
    ...(fills ? { fills } : {}),
  };
};

export const assignmentOf = (
  s: TechniqueState,
  serviceId: string,
  strategy?: { id?: string; config?: Record<string, unknown> },
  fields?: boolean,
): Assignment | undefined => {
  if (!s.prototype) return boundTechnique(s, strategy);
  return (
    s.assignments[serviceId] ?? {
      technique: fields
        ? 'hent-ut-felter'
        : (strategyDefault[strategy?.id ?? ''] ?? 'svar-fra-dokumenter'),
      preset: 'standard',
    }
  );
};

export const bindingOf = (t: Technique, preset: string, fills?: Record<string, string>) => ({
  id: 'step-flow',
  version: 1,
  config: {
    flow: `${t.id}@${t.version}`,
    ...(preset ? { preset } : {}),
    ...(fills && Object.keys(fills).length ? { fills } : {}),
  },
});

export const flatSteps = (steps: Step[]): Step[] =>
  steps.flatMap((x) => [x, ...flatSteps(x.steps ?? [])]);

const refsOf = (steps: Step[]): string[] =>
  flatSteps(steps).flatMap((x) => (x.technique ? [x.technique] : []));

export const usedBy = (s: TechniqueState, id: string) => {
  const t = s.techniques.find((x) => x.id === id);
  const direct =
    !s.prototype && t?.api
      ? t.api.usedBy
      : Object.entries(s.assignments)
          .filter(([, a]) => a.technique === id)
          .map(([service]) => ({ id: service, name: s.serviceNames[service] ?? service }));
  const via = s.techniques
    .filter((x) => x.id !== id && refsOf(x.steps).includes(id))
    .map((x) => ({ id: x.id, name: x.name }));
  return { direct, via };
};

export const stepUsedBy = (s: TechniqueState, d: StepDef) =>
  s.techniques
    .filter((t) => flatSteps(t.steps).some((x) => x.stepRef === d.id || x.uses === d.uses))
    .map((t) => ({ id: t.id, name: t.name }));

export const roleModelOf = (
  s: TechniqueState,
  role: string | undefined,
  preset: string,
): [string, Residency] | undefined =>
  s.prototype && role ? prototypeRoleModels[role]?.(preset) : undefined;

export const residencies = (s: TechniqueState, t: Technique, preset: string): Residency[] => {
  const found = new Set<Residency>();
  const walk = (steps: Step[]) => {
    for (const x of steps) {
      const m = roleModelOf(s, x.role, preset);
      if (m) found.add(m[1]);
      if (x.technique && x.technique !== t.id) walk(techniqueById(s, x.technique)?.steps ?? []);
      if (x.steps) walk(x.steps);
    }
  };
  walk(t.steps);
  return (['norway', 'eu', 'global'] as Residency[]).filter((r) => found.has(r));
};

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[æ]/g, 'ae')
    .replace(/[ø]/g, 'o')
    .replace(/[å]/g, 'a')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'teknikk';

const uniqueId = (base: string, taken: (id: string) => boolean) => {
  let id = base;
  let n = 1;
  while (taken(id)) id = `${base}-${(n += 1)}`;
  return id;
};

const freshTechniqueId = (name: string) =>
  uniqueId(slug(name), (x) => state.techniques.some((t) => t.id === x));

const need = () => {
  if (!source) throw new Error('techniques are not loaded');
  return source;
};

const afterWrite = async (id: string) => {
  await reload();
  return techniqueById(state, id);
};

export const copyTechnique = async (
  fromId: string,
  name: string,
  reason: string,
  forService?: string,
) => {
  const from = techniqueById(state, fromId);
  if (!from) return undefined;
  const { api, tenant } = need();
  const id = freshTechniqueId(name);
  await api.techniques.copy(
    tenant,
    {
      id,
      name,
      from: `${from.id}@${from.version}`,
      owner: from.owner === 'digdir' ? 'digdir' : 'own',
    },
    reason,
  );
  if (forService && state.prototype) {
    const before = state.assignments[forService];
    state.assignments = {
      ...state.assignments,
      [forService]: { technique: id, preset: before?.preset ?? from.presets[0]?.id ?? 'standard' },
    };
  }
  return afterWrite(id);
};

export const blankTechnique = async (name: string, reason: string) => {
  const { api, tenant } = need();
  const id = freshTechniqueId(name);
  await api.techniques.copy(tenant, { id, name }, reason);
  return afterWrite(id);
};

export const saveVersion = async (
  draft: Technique,
  reason: string,
  baseline?: Record<string, Baseline>,
) => {
  const { api, tenant } = need();
  const definition = toDefinition(draft);
  const body = state.prototype
    ? {
        ...definition,
        prototype: {
          ...draft,
          ...(baseline ? { baseline: { ...draft.baseline, ...baseline } } : {}),
        },
      }
    : definition;
  const saved = await api.techniques.save(tenant, draft.id, body, draft.version, reason);
  await reload();
  return techniqueById(state, draft.id) ?? viewOf(saved, source?.locale ?? 'nb');
};

export const adoptOrigin = async (id: string, reason: string) => {
  const { api, tenant } = need();
  await api.techniques.updateFromOrigin(
    tenant,
    id,
    ['steps', 'presets', 'slots', 'settings'],
    reason,
  );
  return afterWrite(id);
};

export const rollbackTechnique = async (id: string, to: number, reason: string) => {
  const { api, tenant } = need();
  await api.techniques.rollback(tenant, id, to, reason);
  return afterWrite(id);
};

export const removeTechnique = async (id: string, reason: string) => {
  const { api, tenant } = need();
  await api.techniques.archive(tenant, id, reason);
  await reload();
};

export const techniqueVersions = (id: string, owner: Owner) => {
  const { api, tenant } = need();
  return api.techniques.versions(tenant, id, owner === 'digdir' ? 'digdir' : 'own');
};

export const assign = (serviceId: string, technique: string, preset?: string) => {
  const t = techniqueById(state, technique);
  state.assignments = {
    ...state.assignments,
    [serviceId]: { technique, preset: preset ?? t?.presets[0]?.id ?? 'standard' },
  };
  emit();
};

export const assignmentFor = (serviceId: string) => state.assignments[serviceId];

export const restoreAssignment = (
  serviceId: string,
  a: { technique: string; preset: string } | undefined,
) => {
  state.assignments = a
    ? { ...state.assignments, [serviceId]: a }
    : Object.fromEntries(Object.entries(state.assignments).filter(([id]) => id !== serviceId));
  emit();
};

let uidCounter = 0;
export const newUid = () => `s${(uidCounter += 1).toString(36)}${Date.now().toString(36)}`;

export const saveStepDef = (
  d: Omit<StepDef, 'id' | 'version' | 'versions' | 'owner'> & { id?: string },
  reason: string,
) => {
  const existing = d.id ? stepDefById(state, d.id) : undefined;
  if (existing) {
    const version = existing.version + 1;
    const next: StepDef = {
      ...existing,
      ...d,
      id: existing.id,
      owner: 'org',
      version,
      versions: [
        ...existing.versions,
        { version, at: new Date().toISOString(), by: 'Kari Nordmann', reason },
      ],
    };
    state.stepDefs = state.stepDefs.map((x) => (x.id === existing.id ? next : x));
    emit();
    return next;
  }
  const id = uniqueId(slug(d.name), (x) => state.stepDefs.some((s) => s.id === x));
  const made: StepDef = {
    ...d,
    id,
    uses: d.uses || `org/${id}@1`,
    owner: 'org',
    version: 1,
    versions: [{ version: 1, at: new Date().toISOString(), by: 'Kari Nordmann', reason }],
  };
  state.stepDefs = [...state.stepDefs, made];
  emit();
  return made;
};

export const copyStepDef = (fromId: string, name: string) => {
  const from = stepDefById(state, fromId);
  if (!from) return undefined;
  const rest: Partial<StepDef> = structuredClone(from);
  delete rest.id;
  delete rest.version;
  delete rest.versions;
  delete rest.owner;
  return saveStepDef(
    { ...(rest as Omit<StepDef, 'id' | 'version' | 'versions' | 'owner'>), name, uses: '' },
    `Kopi av ${from.name}, versjon ${from.version}`,
  );
};

export const removeStepDef = (id: string) => {
  state.stepDefs = state.stepDefs.filter((d) => d.id !== id);
  emit();
};

export const stepFromDef = (d: StepDef): Step => {
  const uid = newUid();
  return {
    uid,
    id: `${d.id}-${uid.slice(-4)}`,
    name: d.name,
    uses: d.uses,
    stepRef: d.id,
    kind:
      d.kind === 'model'
        ? 'model'
        : d.kind === 'code'
          ? 'ownCode'
          : d.kind === 'external'
            ? 'external'
            : d.kind === 'composite'
              ? 'technique'
              : d.group === 'find'
                ? 'search'
                : d.group === 'human'
                  ? 'human'
                  : d.group === 'remember'
                    ? 'memory'
                    : 'tool',
    ...(d.role ? { role: d.role } : {}),
    ...(d.tier !== undefined ? { tier: d.tier } : {}),
    ...(d.tierNote ? { tierNote: d.tierNote } : {}),
    ...(d.warn ? { warn: d.warn } : {}),
    line: d.line,
    run: d.run,
    added: d.effect,
  };
};

export const ownerName = (owner: Owner, tenantName: string) =>
  owner === 'digdir' ? 'Digdir' : tenantName;

export const parseOrigin = (origin: string | undefined) => {
  const m = origin ? /^(\w+)\/([^@]+)@(\d+)$/.exec(origin) : null;
  return m ? { owner: m[1] ?? '', id: m[2] ?? '', version: Number(m[3]) } : undefined;
};

export const originUpdate = (s: TechniqueState, t: Technique) => {
  const o = parseOrigin(t.origin);
  const from = o ? s.techniques.find((x) => x.id === o.id && x.owner === 'digdir') : undefined;
  if (!s.prototype) return t.api?.originUpdate && from ? from : undefined;
  return o && from && from.version > o.version ? from : undefined;
};
