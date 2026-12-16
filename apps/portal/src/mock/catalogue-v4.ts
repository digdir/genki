import type { BlockKind, SettingProperty } from '../api/building-blocks';
import { useSyncExternalStore } from 'react';

export type Kind =
  'technique' | 'model' | 'tool' | 'knowledge' | 'instruction' | 'rule' | 'design' | 'testset';

export const kinds: Kind[] = [
  'technique',
  'model',
  'tool',
  'knowledge',
  'instruction',
  'rule',
  'design',
  'testset',
];

export type Sub = 'technique' | 'step' | 'safety' | 'evaluation' | 'hook' | 'shared';
export type Owner = 'own' | 'digdir' | 'other';
export type Status =
  'needsApproval' | 'waiting' | 'notAllowed' | 'update' | 'draft' | 'outsideNorway' | 'paused';
export type Sharing = 'us' | 'selected' | 'all';

export type Creatable =
  | 'technique'
  | 'step'
  | 'instruction'
  | 'knowledge'
  | 'tool'
  | 'model'
  | 'rule'
  | 'design'
  | 'testset';

export const creatables: Creatable[] = [
  'technique',
  'step',
  'instruction',
  'knowledge',
  'tool',
  'model',
  'rule',
  'design',
  'testset',
];

export interface Setting {
  key: string;
  label: string;
  value: string;
  options?: string[];
  long?: boolean;
  advanced?: boolean;
}

export interface Version {
  version: number;
  at: string;
  by: string;
  reason: string;
  snapshot?: Snapshot;
}

export interface Case {
  question: string;
  expected: string;
}

export interface Source {
  type: 'upload' | 'folder' | 'url' | 'sync';
  value: string;
}

export interface Snapshot {
  name: string;
  line: string;
  settings: Setting[];
  cases?: Case[] | undefined;
  sources?: Source[] | undefined;
  docs?: string[] | undefined;
}

export interface UsedIn {
  id: string;
  name: string;
  href: string;
}

export interface CatItem {
  key: string;
  route: string;
  kind: Kind;
  sub?: Sub;
  id: string;
  name: string;
  line: string;
  owner: Owner;
  ownerName: string;
  version: number;
  latest?: number;
  usedIn: UsedIn[];
  status?: Status;
  gated?: boolean;
  blocked?: boolean;
  settings: Setting[];
  versions: Version[];
  sharing: Sharing;
  sharedWith?: string;
  askedDigdir?: boolean;
  basedOn?: { key: string; name: string; version: number };
  cases?: Case[];
  sources?: Source[];
  docs?: string[];
  source: 'entry' | 'technique' | 'stepdef' | 'seed' | 'created';
  ref?: { kind: BlockKind; id: string; settingsVersion: number };
  schema?: Record<string, SettingProperty>;
  datasetSource?: string;
  dataset?: {
    documents: number;
    chunks: number;
    lastRun: string | null;
    lastRunAt: string | null;
    nextRunAt: string | null;
    usedByCount: number;
  };
}

export interface Use {
  key: string;
  service: string;
  serviceName: string;
  href: string;
  before?: { technique: string; preset: string } | undefined;
}

type Patch = { [K in keyof CatItem]?: CatItem[K] | undefined };

interface State {
  created: CatItem[];
  patches: Record<string, Patch>;
  removed: string[];
  uses: Use[];
}

const now = Date.now();
const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();

const seedItem = (i: Omit<CatItem, 'key' | 'source' | 'versions'> & { versions?: Version[] }) => ({
  ...i,
  key: `${i.route}:${i.id}`,
  source: 'seed' as const,
  versions: i.versions ?? [
    {
      version: i.version,
      at: daysAgo(20),
      by: i.owner === 'own' ? 'Kari Nordmann' : i.ownerName,
      reason: 'Første versjon',
    },
  ],
});

const anchors: Record<string, string> = {
  'omrade-sources': 'sources',
  'omrade-tools': 'tool-use',
  'omrade-how': 'way-of-working',
  'omrade-model': 'model',
  'omrade-instructions': 'instructions',
  'omrade-rules': 'way-of-working',
};

const serviceHref = (id: string, area: string) => {
  if (area === 'omrade-design') return `#/services/${encodeURIComponent(id)}/interface`;
  const anchor = anchors[area] ?? '';
  return `#/services/${encodeURIComponent(id)}/setup${anchor ? `/${anchor}` : ''}`;
};

export const seedItems = (tenantName: string): CatItem[] => [
  seedItem({
    route: 'design',
    kind: 'design',
    id: 'svarboble',
    name: 'Svarboble med kilder',
    line: 'Svaret med nummererte kilder under.',
    owner: 'digdir',
    ownerName: 'Digdir',
    version: 4,
    usedIn: [
      {
        id: 'kunnskapsassistenten',
        name: 'Kunnskapsassistenten',
        href: serviceHref('kunnskapsassistenten', 'omrade-design'),
      },
      {
        id: 'personalhandboka',
        name: 'Personalhåndboka',
        href: serviceHref('personalhandboka', 'omrade-design'),
      },
    ],
    settings: [
      { key: 'template', label: 'Mal', value: 'Svarboble' },
      { key: 'theme', label: 'Tema', value: 'Digdir' },
    ],
    sharing: 'all',
  }),
  seedItem({
    route: 'design',
    kind: 'design',
    id: 'kildeliste-kort',
    name: 'Kildeliste som kort',
    line: 'Kildene som kort med utdrag og dato.',
    owner: 'own',
    ownerName: tenantName,
    version: 2,
    usedIn: [
      {
        id: 'kunnskapsassistenten',
        name: 'Kunnskapsassistenten',
        href: serviceHref('kunnskapsassistenten', 'omrade-design'),
      },
    ],
    settings: [
      { key: 'template', label: 'Mal', value: 'Kildeliste' },
      { key: 'theme', label: 'Tema', value: 'Testetaten' },
    ],
    sharing: 'selected',
    sharedWith: 'Statens eksempelverk',
  }),
  seedItem({
    route: 'design',
    kind: 'design',
    id: 'skjema-oppsummering',
    name: 'Oppsummering av felter',
    line: 'Viser feltene som er hentet ut, med kilde per felt.',
    owner: 'digdir',
    ownerName: 'Digdir',
    version: 1,
    usedIn: [],
    settings: [
      { key: 'template', label: 'Mal', value: 'Tabell' },
      { key: 'theme', label: 'Tema', value: 'Digdir' },
    ],
    sharing: 'all',
  }),
  seedItem({
    route: 'rule',
    kind: 'rule',
    sub: 'hook',
    id: 'logg-til-arkiv',
    name: 'Logg svar til arkivet',
    line: 'Sender hvert publisert svar til arkivet etter kjøringen.',
    owner: 'own',
    ownerName: tenantName,
    version: 1,
    usedIn: [
      {
        id: 'vedtaksutkast',
        name: 'Vedtaksutkast',
        href: serviceHref('vedtaksutkast', 'omrade-rules'),
      },
    ],
    settings: [
      { key: 'when', label: 'Når', value: 'Etter svaret' },
      { key: 'action', label: 'Gjør', value: 'Sender til arkivet' },
      {
        key: 'endpoint',
        label: 'Adresse',
        value: 'https://arkiv.testetaten.example.no/api/genki/v1/',
        advanced: true,
      },
    ],
    sharing: 'us',
  }),
  seedItem({
    route: 'rule',
    kind: 'rule',
    sub: 'hook',
    id: 'personvern-skjul',
    name: 'Skjul fødselsnummer før modellen',
    line: 'Bytter fødselsnummer med en merkelapp før modellen ser teksten.',
    owner: 'digdir',
    ownerName: 'Digdir',
    version: 2,
    usedIn: [],
    settings: [
      { key: 'when', label: 'Når', value: 'Før modellen' },
      { key: 'action', label: 'Gjør', value: 'Skjuler fødselsnummer' },
    ],
    sharing: 'all',
  }),
];

let state: State = { created: [], patches: {}, removed: [], uses: [] };
const listeners = new Set<() => void>();
const emit = () => {
  state = { ...state };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useCatalogueV4State = () => useSyncExternalStore(subscribe, () => state);

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/æ/g, 'ae')
    .replace(/ø/g, 'o')
    .replace(/å/g, 'a')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'utkast';

export const patch = (key: string, p: Patch) => {
  const created = state.created.find((c) => c.key === key);
  if (created)
    state.created = state.created.map((c) => (c.key === key ? ({ ...c, ...p } as CatItem) : c));
  else state.patches = { ...state.patches, [key]: { ...state.patches[key], ...p } };
  emit();
};

export const applyPatches = (items: CatItem[]) =>
  [...items, ...state.created]
    .filter((i) => !state.removed.includes(i.key))
    .map((i) => {
      const p = state.patches[i.key];
      const merged = (p ? { ...i, ...p } : i) as CatItem;
      const extra = state.uses
        .filter((u) => u.key === i.key && !merged.usedIn.some((x) => x.id === u.service))
        .map((u) => ({ id: u.service, name: u.serviceName, href: u.href }));
      return extra.length ? { ...merged, usedIn: [...merged.usedIn, ...extra] } : merged;
    });

const by = 'Kari Nordmann';

export const createItem = (
  base: Omit<
    CatItem,
    'key' | 'id' | 'route' | 'source' | 'versions' | 'version' | 'owner' | 'usedIn' | 'sharing'
  >,
  route: string,
  reason: string,
  basedOn?: CatItem['basedOn'],
) => {
  let id = slug(base.name);
  let n = 1;
  while (state.created.some((c) => c.id === id && c.route === route))
    id = `${slug(base.name)}-${(n += 1)}`;
  const item: CatItem = {
    ...base,
    id,
    route,
    key: `${route}:${id}`,
    owner: 'own',
    version: 1,
    usedIn: [],
    sharing: 'us',
    source: 'created',
    ...(basedOn ? { basedOn } : {}),
    versions: [
      {
        version: 1,
        at: new Date().toISOString(),
        by,
        reason,
        snapshot: { name: base.name, line: base.line, settings: base.settings },
      },
    ],
  };
  state.created = [...state.created, item];
  emit();
  return item;
};

const snapshotOf = (i: CatItem): Snapshot => ({
  name: i.name,
  line: i.line,
  settings: i.settings,
  cases: i.cases,
  sources: i.sources,
  docs: i.docs,
});

export const saveEdit = (item: CatItem, next: Snapshot, reason: string) => {
  const version = item.version + 1;
  const versions = item.versions.map((v, n) =>
    n === item.versions.length - 1 && !v.snapshot ? { ...v, snapshot: snapshotOf(item) } : v,
  );
  patch(item.key, {
    ...next,
    version,
    ...(item.status === 'draft' ? { status: undefined } : {}),
    versions: [...versions, { version, at: new Date().toISOString(), by, reason, snapshot: next }],
  });
};

export const rollback = (item: CatItem, to: Version, reason: string) => {
  const snap = to.snapshot ?? snapshotOf(item);
  saveEdit(item, snap, reason);
};

export const adoptUpdate = (item: CatItem, latest: number, reason: string) => {
  const version = item.version + 1;
  patch(item.key, {
    version,
    ...(item.basedOn ? { basedOn: { ...item.basedOn, version: latest } } : {}),
    ...(item.latest ? { latest: undefined } : {}),
    status: undefined,
    versions: [...item.versions, { version, at: new Date().toISOString(), by, reason }],
  });
};

export const removeItem = (key: string) => {
  state.created = state.created.filter((c) => c.key !== key);
  state.removed = [...state.removed, key];
  emit();
};

export const addUse = (u: Use) => {
  state.uses = [...state.uses.filter((x) => !(x.key === u.key && x.service === u.service)), u];
  emit();
};

export const undoUse = (key: string, service: string) => {
  state.uses = state.uses.filter((x) => !(x.key === key && x.service === service));
  emit();
};

export const useOf = (key: string, service: string) =>
  state.uses.find((x) => x.key === key && x.service === service);

export { serviceHref };
