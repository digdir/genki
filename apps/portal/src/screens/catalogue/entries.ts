import type { BlockKind, CatalogItem } from '../../api/building-blocks';
import type { Recipe } from '../../api/recipes';
import type { StepBlockSchema } from '../../data/step-blocks';
import type { PlainKey } from '../../i18n';
import { firstReadyRecipe } from '../service-v3/recommended';

export const groups = ['recipe', 'model', 'tool', 'knowledge', 'skill', 'step', 'rule'] as const;
export type Group = (typeof groups)[number];

export type Origin = 'digdir' | 'own' | 'other';
export const origins: readonly Origin[] = ['digdir', 'own', 'other'];

export type EntryTag = 'outsideNorway' | 'needsApproval' | 'waitingApproval' | 'notAllowed';

export interface Entry {
  group: Group;
  kind: BlockKind | 'recipe' | 'step';
  id: string;
  name: string;
  line: string;
  origin: Origin;
  originName: string;
  usedBy: { id: string; name: string }[];
  tag?: EntryTag;
  recommended?: boolean;
  version?: string;
  steps?: string[];
  item?: CatalogItem;
  recipe?: Recipe;
  step?: StepBlockSchema;
}

export const groupNames: Record<Group, PlainKey> = {
  recipe: 'catalogue.groupRecipe',
  model: 'catalogue.groupModel',
  tool: 'catalogue.groupTool',
  knowledge: 'catalogue.groupKnowledge',
  skill: 'catalogue.groupSkill',
  step: 'catalogue.groupStep',
  rule: 'catalogue.groupRule',
};

export const tagTexts: Record<EntryTag, { label: PlainKey; color: 'warning' | 'neutral' }> = {
  outsideNorway: { label: 'catalogue.tagOutsideNorway', color: 'warning' },
  needsApproval: { label: 'catalogue.tagNeedsApproval', color: 'neutral' },
  waitingApproval: { label: 'catalogue.tagWaitingApproval', color: 'warning' },
  notAllowed: { label: 'catalogue.tagNotAllowed', color: 'neutral' },
};

const groupOfKind: Partial<Record<BlockKind, Group>> = {
  model: 'model',
  tool: 'tool',
  dataset: 'knowledge',
  search_engine: 'knowledge',
  skill: 'skill',
  guardrail: 'rule',
  judge: 'rule',
};

const originOf = (publisher: CatalogItem['publisher']): Origin =>
  publisher.type === 'digdir' ? 'digdir' : publisher.type === 'own' ? 'own' : 'other';

const tagOf = (item: CatalogItem): EntryTag | undefined => {
  if (item.status === 'not_allowed') return 'notAllowed';
  if (item.status === 'pending_approval') return 'waitingApproval';
  if (item.status === 'requires_approval') return 'needsApproval';
  if (item.dataLocation === 'eu' || item.dataLocation === 'global') return 'outsideNorway';
  return undefined;
};

const firstSentence = (text: string) => {
  const end = text.search(/[.!?](\s|$)/);
  return end > 0 ? text.slice(0, end + 1) : text;
};

const itemEntry = (item: CatalogItem): Entry | undefined => {
  const group = groupOfKind[item.kind];
  if (!group) return undefined;
  const tag = tagOf(item);
  return {
    group,
    kind: item.kind,
    id: item.id,
    name: item.name,
    line: firstSentence(item.description),
    origin: originOf(item.publisher),
    originName: item.publisher.name,
    usedBy: item.usedBy.map(({ id, name }) => ({ id, name })),
    ...(tag ? { tag } : {}),
    version: item.version,
    item,
  };
};

export const stepTitle = (steps: StepBlockSchema[], ref: string | undefined, locale: 'nb' | 'en') =>
  steps.find((s) => s.ref === ref)?.title[locale];

const recipeEntry = (
  recipe: Recipe,
  items: CatalogItem[],
  steps: StepBlockSchema[],
  locale: 'nb' | 'en',
  tenantName: string,
  recommended: boolean,
): Entry => {
  const flow = items.find((i) => i.kind === 'step_flow' && i.id === recipe.id);
  return {
    group: 'recipe',
    kind: 'recipe',
    id: recipe.id,
    name: recipe.title[locale],
    line: firstSentence(recipe.summary[locale]),
    origin: recipe.origin === 'own' ? 'own' : 'digdir',
    originName: recipe.origin === 'own' ? tenantName : 'Digdir',
    usedBy: (flow?.usedBy ?? []).map(({ id, name }) => ({ id, name })),
    ...(recommended ? { recommended } : {}),
    version: String(recipe.version),
    steps: recipe.steps.map((s) => {
      const block = typeof s.block === 'string' ? s.block : undefined;
      const name = typeof s.name === 'string' ? s.name : undefined;
      return stepTitle(steps, block, locale) ?? name ?? String(s.id ?? '');
    }),
    recipe,
  };
};

const stepEntry = (step: StepBlockSchema, locale: 'nb' | 'en'): Entry => ({
  group: 'step',
  kind: 'step',
  id: step.ref,
  name: step.title[locale],
  line: firstSentence(step.summary[locale]),
  origin: 'digdir',
  originName: 'Digdir',
  usedBy: [],
  version: step.version,
  step,
});

export const toEntries = ({
  items,
  recipes,
  steps,
  locale,
  tenantName,
}: {
  items: CatalogItem[];
  recipes: Recipe[];
  steps: StepBlockSchema[];
  locale: 'nb' | 'en';
  tenantName: string;
}): Entry[] => {
  const recommended = firstReadyRecipe(recipes)?.id;
  return [
    ...recipes.map((r) => recipeEntry(r, items, steps, locale, tenantName, r.id === recommended)),
    ...items.flatMap((i) => itemEntry(i) ?? []),
    ...steps.map((s) => stepEntry(s, locale)),
  ];
};

export interface Filters {
  group?: Group | undefined;
  q: string;
  from: readonly Origin[];
  mine: boolean;
  service?: string | undefined;
}

const haystack = (e: Entry) =>
  [e.name, e.line, e.id, e.item?.description ?? '', ...e.usedBy.map((u) => u.name)]
    .join(' ')
    .toLowerCase();

export const matches = (e: Entry, f: Omit<Filters, 'group'>) => {
  if (!f.from.includes(e.origin)) return false;
  if (f.mine && e.usedBy.length === 0) return false;
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = haystack(e);
  return words.every((w) => text.includes(w));
};

export const countsByGroup = (entries: Entry[], f: Omit<Filters, 'group'>) => {
  const counts = Object.fromEntries(groups.map((g) => [g, 0])) as Record<Group, number>;
  for (const e of entries) if (matches(e, f)) counts[e.group] += 1;
  return counts;
};

export const rowsAbove = 12;

const routeKinds: Partial<Record<string, string>> = { recipe: 'technique' };

export const kindOfRoute = (segment: string | undefined) =>
  segment === 'technique' ? 'recipe' : segment;

export const filtersFromQuery = (query: URLSearchParams): Filters => {
  const group = groups.find((g) => g === kindOfRoute(query.get('type') ?? undefined));
  const from = (query.get('from') ?? '')
    .split(',')
    .filter((o): o is Origin => origins.some((x) => x === o));
  return {
    group,
    q: query.get('q') ?? '',
    from: query.has('from') ? from : origins,
    mine: query.get('mine') === '1',
    service: query.get('service') || undefined,
  };
};

export const queryOf = (f: Filters) => {
  const query = new URLSearchParams();
  if (f.group) query.set('type', routeKinds[f.group] ?? f.group);
  if (f.q) query.set('q', f.q);
  if (f.from.length !== origins.length) query.set('from', f.from.join(','));
  if (f.mine) query.set('mine', '1');
  if (f.service) query.set('service', f.service);
  const text = query.toString();
  return `#/building-blocks${text ? `?${text}` : ''}`;
};

export const entryHref = (e: Pick<Entry, 'kind' | 'id'>, service?: string) =>
  `#/building-blocks/${routeKinds[e.kind] ?? e.kind}/${encodeURIComponent(e.id)}${
    service ? `?service=${encodeURIComponent(service)}` : ''
  }`;

export const recipesHref = (service?: string) =>
  queryOf({ group: 'recipe', q: '', from: origins, mine: false, service });
