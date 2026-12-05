import type {
  LocalText,
  SlotCatalogue,
  TechniqueDetail,
  TechniquePresetView,
} from '../../api/techniques';
import {
  outputs,
  triggers,
  type Output,
  type Preset,
  type SlotSpec,
  type Step,
  type Technique,
  type Trigger,
} from './model';
import { plainDigdirTechnique } from './plain';

export const agentSlots: Record<string, string> = {
  verifier: 'Verifier@1',
  roundCheck: 'RoundCheck@1',
  stopRule: 'StopRule@1',
  context: 'ContextPolicy@1',
  afterTools: 'ToolResultFilter@1',
  reranker: 'Reranker@1',
};

export const classicFills: Record<string, string> = {
  verifier: 'cascade-classic@1',
  roundCheck: 'cascade-classic@1',
  stopRule: 'model-answers@1',
  context: 'keep-all@1',
  afterTools: 'untrusted-note@1',
  reranker: 'service-reranker@1',
};

export const agentBlock = 'agent@2';
export const agentOutlineId = 'agent@2';

type Locale = 'nb' | 'en';
type FlowStep = Record<string, unknown> & { id: string };

const textOf = (v: LocalText | undefined, locale: Locale) => v?.[locale] ?? v?.nb;

let uid = 0;
const nextUid = () => `a${(uid += 1).toString(36)}`;

const outlineStep = (s: Omit<Step, 'uid'>): Step => ({ ...s, uid: nextUid() });

export const agentOutline = (): Technique => ({
  id: agentOutlineId,
  name: 'Agent',
  line: '',
  owner: 'digdir',
  version: 2,
  purpose: 'part',
  trigger: 'question',
  output: 'answer',
  presets: [],
  steps: [
    outlineStep({ id: 'setup', name: 'Gjør klar samtalen', kind: 'code' }),
    outlineStep({
      id: 'rounds',
      name: 'Gjenta til agenten er ferdig',
      kind: 'repeat',
      control: 'repeat',
      steps: [
        outlineStep({ id: 'think', name: 'Velg neste steg eller skriv svaret', kind: 'model' }),
        outlineStep({ id: 'act', name: 'Kjør verktøyene modellen valgte, samtidig', kind: 'tool' }),
        outlineStep({
          id: 'filter',
          name: 'Sjekk verktøysvarene',
          kind: 'slot',
          slot: 'afterTools',
        }),
        outlineStep({
          id: 'check',
          name: 'Vurder om grunnlaget holder',
          kind: 'slot',
          slot: 'roundCheck',
        }),
        outlineStep({
          id: 'tidy',
          name: 'Flytt brukte verktøysvar til kildelisten',
          kind: 'slot',
          slot: 'context',
        }),
        outlineStep({ id: 'stop', name: 'Er vi ferdige?', kind: 'slot', slot: 'stopRule' }),
      ],
    }),
    outlineStep({ id: 'final', name: 'Skriv svaret med det som er funnet', kind: 'model' }),
    outlineStep({
      id: 'verify',
      name: 'Kontroller påstandene mot kildene',
      kind: 'slot',
      slot: 'verifier',
    }),
  ],
  testSet: '',
  testCases: 0,
  versions: [],
  baseline: {},
});

const blockKinds: Record<string, string> = {
  model: 'model',
  extract: 'model',
  classify: 'model',
  synthesize: 'model',
  'overview-finalize': 'model',
  'source-check': 'model',
  'evidence-gate': 'model',
  retrieve: 'search',
  rerank: 'search',
  documents: 'search',
  'read-document': 'search',
  tool: 'tool',
  'call-operation': 'tool',
  approval: 'human',
  answer: 'emit',
  template: 'emit',
  route: 'tool',
  table: 'tool',
  agent: 'technique',
};

const kindOfBlock = (block: string) => blockKinds[block.split('@')[0] ?? ''] ?? 'tool';

const refId = (ref: string) => ref.split('@')[0] ?? ref;

const stepFrom = (raw: FlowStep, offIn: (id: string) => string[]): Step => {
  const base = {
    uid: nextUid(),
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
    source: raw,
    ...(offIn(raw.id).length ? { offIn: offIn(raw.id) } : {}),
  };
  const fills = raw.fills as Record<string, string> | undefined;
  const children = (steps: unknown) =>
    Array.isArray(steps) ? (steps as FlowStep[]).map((s) => stepFrom(s, offIn)) : [];
  if (typeof raw.block === 'string') {
    if (raw.block === agentBlock)
      return {
        ...base,
        kind: 'technique',
        uses: raw.block,
        technique: agentOutlineId,
        fills: { ...classicFills, ...fills },
      };
    return { ...base, kind: kindOfBlock(raw.block), uses: raw.block };
  }
  if (typeof raw.subflow === 'string')
    return {
      ...base,
      kind: 'technique',
      uses: raw.subflow,
      technique: refId(raw.subflow),
      ...(fills ? { fills } : {}),
    };
  const slot = raw.slot as { id: string; iface: string; default: string } | undefined;
  if (slot) return { ...base, kind: 'slot', slot: slot.id };
  const repeat = raw.repeat as { steps?: unknown } | undefined;
  if (repeat) return { ...base, kind: 'repeat', control: 'repeat', steps: children(repeat.steps) };
  const forEach = raw.forEach as { steps?: unknown } | undefined;
  if (forEach)
    return { ...base, kind: 'forEach', control: 'forEach', steps: children(forEach.steps) };
  const cases = (raw.cases as { when: unknown; steps: FlowStep[] }[] | undefined) ?? [];
  const names = (steps: FlowStep[] | undefined) =>
    (steps ?? []).map((s) => (typeof s.name === 'string' && s.name ? s.name : s.id)).join(', ');
  return {
    ...base,
    kind: 'branch',
    control: 'branch',
    cases: cases.map((c) => ({ when: String(c.when), does: names(c.steps) })),
    ...(Array.isArray(raw.else) ? { elseLine: names(raw.else as FlowStep[]) } : {}),
  };
};

const budgetText = (b: TechniquePresetView['budget']) =>
  [b?.seconds ? `${b.seconds} s` : '', b?.kr ? `${b.kr} kr` : ''].filter(Boolean).join(', ');

const presetFrom = (p: TechniquePresetView, locale: Locale): Preset => ({
  id: p.id,
  name: textOf(p.title, locale) ?? p.id,
  line: '',
  budget: budgetText(p.budget),
});

const pick = <T extends string>(list: readonly T[], v: string | undefined, fallback: T) =>
  (list as readonly string[]).includes(v ?? '') ? (v as T) : fallback;

export const fromApi = (dto: TechniqueDetail, locale: Locale): Technique => {
  const spec = (dto.definition.spec ?? {}) as { steps?: FlowStep[] };
  const offIn = (id: string) => dto.presets.filter((p) => p.off?.includes(id)).map((p) => p.id);
  const digdir = dto.publisher === 'digdir';
  const plain = digdir ? plainDigdirTechnique(dto.id, locale) : undefined;
  return {
    id: dto.id,
    name: plain?.name ?? dto.name,
    line: plain?.line ?? dto.description,
    owner: digdir ? 'digdir' : 'org',
    version: dto.version,
    ...(dto.origin ? { origin: `digdir/${dto.origin.id}@${dto.origin.version}` } : {}),
    purpose: dto.purpose,
    trigger: pick<Trigger>(triggers, dto.trigger, 'question'),
    output: pick<Output>(outputs, dto.output, 'answer'),
    presets: [...dto.presets]
      .sort((a, b) => Number(b.default ?? false) - Number(a.default ?? false))
      .map((p) => presetFrom(p, locale)),
    slots: dto.slots,
    steps: (spec.steps ?? []).map((s) => stepFrom(s, offIn)),
    testSet: dto.testSets.join(', '),
    testCases: 0,
    versions: [],
    baseline: {},
    api: {
      publisher: dto.publisher,
      definition: dto.definition,
      ...(dto.origin?.update ? { originUpdate: dto.origin.update.version } : {}),
      usedBy: dto.usedBy.map((u) => ({ id: u.service, name: u.name })),
    },
  };
};

export const slotSpecsFrom = (
  catalogue: SlotCatalogue,
  details: TechniqueDetail[],
  locale: Locale,
): Record<string, SlotSpec> => {
  const ifaceOf: Record<string, { iface: string; default?: string }> = Object.fromEntries(
    Object.entries(agentSlots).map(([id, iface]) => [
      id,
      { iface, ...(classicFills[id] ? { default: classicFills[id] } : {}) },
    ]),
  );
  for (const d of details)
    for (const s of d.slotDetails)
      ifaceOf[s.id] = { iface: s.iface, ...(s.default ? { default: s.default } : {}) };
  const out: Record<string, SlotSpec> = {};
  for (const [id, { iface, default: recommended }] of Object.entries(ifaceOf)) {
    const known = catalogue.data.find((i) => i.id === iface);
    if (!known) continue;
    out[id] = {
      id,
      label: textOf(known.title, locale) ?? iface,
      iface,
      recommended: recommended ?? known.options[0]?.ref ?? '',
      options: known.options.map((o) => ({
        key: o.ref,
        name: textOf(o.title, locale) ?? o.ref,
        line: '',
        ...(o.honoured ? {} : { unavailable: true }),
      })),
    };
  }
  return out;
};

const stepBack = (s: Step): Record<string, unknown> | undefined => {
  const source = s.source;
  if (!source) return undefined;
  const next: Record<string, unknown> = { ...source };
  if (s.fills && (source.block === agentBlock || source.subflow !== undefined)) {
    const fills =
      source.block === agentBlock
        ? Object.fromEntries(Object.entries(s.fills).filter(([k]) => k in agentSlots))
        : s.fills;
    next.fills = fills;
  }
  const kids = (steps: Step[] | undefined) =>
    (steps ?? []).flatMap((c) => {
      const back = stepBack(c);
      return back ? [back] : [];
    });
  if (source.repeat && s.steps)
    next.repeat = { ...(source.repeat as object), steps: kids(s.steps) };
  if (source.forEach && s.steps)
    next.forEach = { ...(source.forEach as object), steps: kids(s.steps) };
  return next;
};

export const toDefinition = (draft: Technique): Record<string, unknown> => {
  const base = structuredClone(draft.api?.definition ?? {}) as {
    spec?: Record<string, unknown>;
  };
  const steps = draft.steps.flatMap((s) => {
    const back = stepBack(s);
    return back ? [back] : [];
  });
  return { ...base, spec: { ...(base.spec ?? {}), steps } };
};
