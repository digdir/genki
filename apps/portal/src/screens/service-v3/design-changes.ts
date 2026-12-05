import {
  fromTemplate,
  isAssistantLayout,
  isBlockId,
  nameKey,
  zones,
  type AssistantLayout,
  type PlacedBlock,
  type Zone,
} from '@genai/ui-blocks/builder';
import type { ServiceSpec } from '../../data/service-definition';
import {
  instructionsByLanguageOf,
  languageInstructionsOf,
  sharedInstructionsOf,
} from '../../data/service-languages';
import type { PlainKey, T } from '../../i18n';
import { sameValue, type DraftChange } from '../services/setup-diff';
import { startTemplate } from '../services/blocks/layoutStore';
import type { CatalogModel } from '../../api/models';
import { modelKey, modelRows } from './setup-models';

const refPrefix = 'ref:';

const storedOf = (definition: { spec: unknown } | undefined) =>
  (definition?.spec as { interface?: { layout?: unknown } } | undefined)?.interface?.layout;

const layoutOf = (definition: { spec: unknown } | undefined): AssistantLayout | undefined => {
  const layout = storedOf(definition);
  if (layout === undefined) return fromTemplate(startTemplate).layout;
  return isAssistantLayout(layout) ? layout : undefined;
};

const keyOf = (placed: PlacedBlock) =>
  placed.ref ? `${refPrefix}${placed.ref.replace(/@.*$/, '')}` : placed.block;

const elementsOf = (layout: AssistantLayout) => {
  const found = new Map<string, { zone: string; placed: PlacedBlock }[]>();
  for (const zone of zones)
    for (const placed of layout.zones[zone]) {
      const key = keyOf(placed);
      found.set(key, [...(found.get(key) ?? []), { zone, placed }]);
    }
  return found;
};

const zoneKeys: Record<Zone, PlainKey> = {
  primary: 'builderBlocks.panelLeft',
  main: 'builderBlocks.panelMain',
  secondary: 'builderBlocks.panelRight',
};

const orderPrefix = 'order:';

const design = (
  kind: DraftChange['kind'],
  subject: string,
  zonesOf: { before?: string[]; after?: string[] } = {},
): DraftChange => ({
  area: 'other',
  topic: 'design',
  kind,
  subject,
  ...(zonesOf.before?.length ? { before: zonesOf.before.join(',') } : {}),
  ...(zonesOf.after?.length ? { after: zonesOf.after.join(',') } : {}),
});

const zoneChange = (key: string, was: { zone: string }[], now: { zone: string }[]) => {
  const before = new Set(was.map((e) => e.zone));
  const after = new Set(now.map((e) => e.zone));
  const gone = [...before].filter((z) => !after.has(z));
  const came = [...after].filter((z) => !before.has(z));
  if (!gone.length && !came.length) return design('changed', key);
  if (!gone.length) return design('added', key, { after: came });
  if (!came.length) return design('removed', key, { before: gone });
  return design('changed', key, { before: gone, after: came });
};

const reordered = (was: AssistantLayout, now: AssistantLayout) =>
  zones
    .filter((zone) => {
      const a = was.zones[zone].map(keyOf);
      const b = now.zones[zone].map(keyOf);
      return !sameValue(a, b) && sameValue([...a].sort(), [...b].sort());
    })
    .map((zone) => design('changed', `${orderPrefix}${zone}`));

/** Each design element turned on, off, moved or changed between two editions, by name. */
export const designChanges = (
  before: { spec: unknown } | undefined,
  after: { spec: unknown } | undefined,
): DraftChange[] => {
  const was = layoutOf(before);
  const now = layoutOf(after);
  if (!was || !now) return [design('changed', 'layout')];
  const wasElements = elementsOf(was);
  const nowElements = elementsOf(now);
  const out: DraftChange[] = [
    ...[...nowElements.keys()].filter((k) => !wasElements.has(k)).map((k) => design('added', k)),
    ...[...wasElements.keys()].filter((k) => !nowElements.has(k)).map((k) => design('removed', k)),
    ...[...nowElements.keys()]
      .filter((k) => wasElements.has(k) && !sameValue(wasElements.get(k), nowElements.get(k)))
      .map((k) => zoneChange(k, wasElements.get(k) ?? [], nowElements.get(k) ?? [])),
  ];
  if (out.length === 0) out.push(...reordered(was, now));
  if (!sameValue(was.look, now.look)) out.push(design('changed', 'look'));
  if (!sameValue(was.profile, now.profile)) out.push(design('changed', 'profile'));
  if (out.length === 0 && !sameValue(was, now)) out.push(design('changed', 'layout'));
  return out;
};

const isInterfaceChange = (c: DraftChange) => c.topic === 'other' && c.subject === 'interface';

/** The changes with «interface» replaced by the design elements it is made of. */
export const withDesignChanges = (
  changes: DraftChange[],
  before: { spec: unknown } | undefined,
  after: { spec: unknown } | undefined,
): DraftChange[] =>
  changes.some(isInterfaceChange)
    ? [...changes.filter((c) => !isInterfaceChange(c)), ...designChanges(before, after)]
    : changes;

const gatesOf = (definition: { spec: unknown } | undefined) =>
  (definition?.spec as { evaluation?: { gates?: string[] } } | undefined)?.evaluation?.gates ?? [];

const testSetsOf = (definition: { spec: unknown } | undefined) =>
  (definition?.spec as { evaluation?: { testSets?: string[] } } | undefined)?.evaluation
    ?.testSets ?? [];

const gateChanges = (
  before: { spec: unknown } | undefined,
  after: { spec: unknown } | undefined,
): DraftChange[] => {
  const was = gatesOf(before);
  const now = gatesOf(after);
  const gate = (kind: DraftChange['kind'], subject: string): DraftChange => ({
    area: 'quality',
    topic: 'gate',
    kind,
    subject,
  });
  return [
    ...now.filter((g) => !was.includes(g)).map((g) => gate('added', g)),
    ...was.filter((g) => !now.includes(g)).map((g) => gate('removed', g)),
    ...(sameValue(testSetsOf(before), testSetsOf(after))
      ? []
      : [{ area: 'quality' as const, topic: 'quality' as const, kind: 'changed' as const }]),
  ];
};

const isSourceRule = (c: DraftChange) => c.topic === 'guard' && c.subject === 'require-sources';

const specOf = (definition: { spec: unknown } | undefined) =>
  definition?.spec as ServiceSpec | undefined;

export const ownInstructionsOf = (spec: ServiceSpec | undefined) =>
  spec
    ? [
        sharedInstructionsOf(spec),
        ...Object.values(instructionsByLanguageOf(spec)),
        ...Object.values(languageInstructionsOf(spec)),
      ]
        .filter(Boolean)
        .join('\n\n')
    : '';

const instructionKeys = new Set(['instructions', 'examples', 'languageInstructions']);

const techniqueOf = (spec: ServiceSpec | undefined) => {
  if (!spec?.strategy) return undefined;
  const config = Object.fromEntries(
    Object.entries(spec.strategy.config).filter(([k]) => !instructionKeys.has(k)),
  );
  return { ...spec.strategy, config };
};

const withInstructionChanges = (
  changes: DraftChange[],
  before: { spec: unknown } | undefined,
  after: { spec: unknown } | undefined,
): DraftChange[] => {
  const was = specOf(before);
  const now = specOf(after);
  if (!was?.strategy || !now?.strategy) return changes;
  const techniqueChanged = !sameValue(techniqueOf(was), techniqueOf(now));
  const ownChanged = !sameValue(languageInstructionsOf(was), languageInstructionsOf(now));
  const kept = changes.filter((c) => c.topic !== 'strategy' || techniqueChanged);
  const listed =
    ownChanged && !kept.some((c) => c.topic === 'instructions')
      ? [
          ...kept,
          { area: 'purpose' as const, topic: 'instructions' as const, kind: 'changed' as const },
        ]
      : kept;
  return listed.map((c) =>
    c.topic === 'instructions'
      ? { ...c, before: ownInstructionsOf(was), after: ownInstructionsOf(now) }
      : c,
  );
};

/** The v3 change list: design elements, quality requirements and the source rule by name. */
export const v3Changes = (
  changes: DraftChange[],
  before: { spec: unknown } | undefined,
  after: { spec: unknown } | undefined,
): DraftChange[] =>
  withDesignChanges(withInstructionChanges(changes, before, after), before, after).flatMap(
    (c): DraftChange[] =>
      c.topic === 'quality'
        ? (() => {
            const named = gateChanges(before, after);
            return named.length ? named : [c];
          })()
        : isSourceRule(c)
          ? [
              {
                area: 'guards',
                topic: 'sourceRule',
                kind: c.kind,
                before: c.kind === 'added' ? 'off' : 'on',
                after: c.kind === 'removed' ? 'off' : 'on',
              },
            ]
          : [c],
  );

export const sourceRuleValue = (t: T, value: string | undefined) =>
  t(value === 'on' ? 'v3Setup.claimOn' : 'v3Setup.claimOff');

const elementName = (t: T, subject: string) =>
  subject.startsWith(refPrefix)
    ? (subject.slice(refPrefix.length).split('/').at(-1) ?? subject)
    : isBlockId(subject)
      ? t(nameKey(subject))
      : subject;

const zoneNames = (t: T, zonesOf: string | undefined) =>
  (zonesOf ?? '')
    .split(',')
    .map((z) => zoneKeys[z as Zone])
    .filter((key): key is PlainKey => key !== undefined)
    .map((key) => t(key))
    .join(', ');

export const designChangeText = (t: T, c: DraftChange): string => {
  const subject = c.subject ?? 'layout';
  if (subject === 'look') return t('v3Frame.designLook');
  if (subject === 'profile') return t('v3Frame.designWords');
  if (subject === 'layout') return t('v3Frame.designLayout');
  if (subject.startsWith(orderPrefix))
    return t('v3Frame.designOrder', { zone: zoneNames(t, subject.slice(orderPrefix.length)) });
  const name = elementName(t, subject);
  const from = zoneNames(t, c.before);
  const to = zoneNames(t, c.after);
  if (c.kind === 'added')
    return to ? t('v3Frame.designOnIn', { name, zone: to }) : t('v3Frame.designOn', { name });
  if (c.kind === 'removed')
    return from ? t('v3Frame.designOffIn', { name, zone: from }) : t('v3Frame.designOff', { name });
  return from && to
    ? t('v3Frame.designMoved', { name, from, to })
    : t('v3Frame.designChanged', { name });
};

export const catalogName = (catalog: CatalogModel[], id: string) =>
  modelRows(catalog, id).find((r) => r.key === modelKey(id))?.name;
