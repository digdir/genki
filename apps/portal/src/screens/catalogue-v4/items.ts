import type { DatasetDetailView } from '../../api/datasets';
import { sharedCapabilities } from '../../data/shared-services';
import type { Entry } from '../catalogue/entries';
import { versionsOf } from '../../mock/catalogue-v4-fakes';
import {
  applyPatches,
  seedItems,
  serviceHref,
  type CatItem,
  type Setting,
  type Status,
  type Sub,
} from '../../mock/catalogue-v4';
import { prototypeServiceNames } from '../../mock/techniques';
import {
  originUpdate,
  parseOrigin,
  stepUsedBy,
  techniqueById,
  usedBy,
  type TechniqueState,
} from '../techniques/store';

const num = (v: string | undefined) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

const areaOf: Record<string, string> = {
  model: 'omrade-model',
  tool: 'omrade-tools',
  knowledge: 'omrade-sources',
  instruction: 'omrade-instructions',
  rule: 'omrade-rules',
  technique: 'omrade-how',
  design: 'omrade-design',
};

const statusOf = (e: Entry): Pick<CatItem, 'status' | 'gated' | 'blocked'> =>
  e.tag === 'needsApproval'
    ? { status: 'needsApproval', gated: true }
    : e.tag === 'waitingApproval'
      ? { status: 'waiting', gated: true }
      : e.tag === 'notAllowed'
        ? { status: 'notAllowed', blocked: true }
        : e.tag === 'outsideNorway'
          ? { status: 'outsideNorway' }
          : {};

const entryRoute = (e: Entry): { route: string; kind: CatItem['kind']; sub?: Sub } | undefined => {
  if (e.group === 'model') return { route: 'model', kind: 'model' };
  if (e.group === 'tool') return { route: 'tool', kind: 'tool' };
  if (e.group === 'knowledge' && e.kind === 'dataset')
    return { route: 'knowledge', kind: 'knowledge' };
  if (e.group === 'skill') return { route: 'instruction', kind: 'instruction' };
  if (e.group === 'step') return { route: 'step', kind: 'technique', sub: 'step' };
  if (e.group === 'rule')
    return { route: 'rule', kind: 'rule', sub: e.kind === 'judge' ? 'evaluation' : 'safety' };
  return undefined;
};

const settingsOf = (e: Entry, engines: string[]): Setting[] => {
  const schema = e.item?.settingsSchema?.properties ?? {};
  const overrides = e.item?.tenantOverrides ?? {};
  const out: Setting[] = Object.entries(schema).map(([key, p]) => ({
    key,
    label: p.title,
    value: String(overrides[key] ?? p.default ?? ''),
    ...(p.enum ? { options: p.enum } : {}),
  }));
  if (e.kind === 'dataset' && engines.length)
    out.unshift({
      key: 'searchEngine',
      label: 'Søkemotor',
      value: engines[0] ?? '',
      options: engines,
    });
  if (e.step)
    for (const [key, p] of Object.entries(
      (e.step.params as { properties?: Record<string, { title?: string; default?: unknown }> })
        .properties ?? {},
    ))
      out.push({
        key,
        label: p.title ?? key,
        value: p.default === undefined ? '' : String(p.default),
      });
  out.push({ key: 'id', label: 'id', value: e.step?.ref ?? e.id, advanced: true });
  if (e.item?.dataLocation)
    out.push({ key: 'dataLocation', label: 'Data', value: e.item.dataLocation, advanced: true });
  return out;
};

const sourceLabel: Record<string, string> = {
  website: 'Nettsider',
  upload: 'Opplasting',
  endpoint: 'Eget søk',
  kudos: 'Kudos',
};

const datasetItems = (
  datasets: DatasetDetailView[],
  engines: string[],
  tenantName: string,
  proto: boolean,
): CatItem[] =>
  datasets.map((d) => {
    const own = !d.owner || d.owner.name === null || d.owner.tenant === d.scope;
    const digdir = !own && /Digdir|Digitaliseringsdirektoratet/.test(d.owner?.name ?? '');
    return {
      key: `knowledge:${d.id}`,
      route: 'knowledge',
      kind: 'knowledge',
      id: d.id,
      name: d.name,
      line: d.description ?? '',
      owner: own ? 'own' : digdir ? 'digdir' : 'other',
      ownerName: own ? tenantName : digdir ? 'Digdir' : (d.owner?.name ?? ''),
      version: 1,
      ...(d.state === 'paused' ? { status: 'paused' as Status } : {}),
      usedIn: (d.usedBy ?? [])
        .filter((u) => u.kind === 'service')
        .map((u) => ({ id: u.id, name: u.name, href: serviceHref(u.id, 'omrade-sources') })),
      settings: [
        { key: 'source', label: 'Kilde', value: sourceLabel[d.source] ?? d.source },
        ...(engines.length
          ? [
              {
                key: 'searchEngine',
                label: 'Søkemotor',
                value:
                  d.index?.endpoint === 'kunnskapsserveren'
                    ? (engines[0] ?? '')
                    : (engines[1] ?? engines[0] ?? ''),
                options: engines,
              },
            ]
          : []),
        { key: 'id', label: 'id', value: d.fullId, advanced: true },
        {
          key: 'residency',
          label: 'Data',
          value: d.effectiveResidency ?? d.residency ?? 'global',
          advanced: true,
        },
      ],
      versions: proto ? versionsOf(1, own ? 'Kari Nordmann' : (d.owner?.name ?? '')) : [],
      sharing: own ? 'us' : 'all',
      source: 'entry' as const,
      datasetSource: d.source,
      dataset: {
        documents: d.documents ?? 0,
        chunks: d.chunks ?? 0,
        lastRun: d.lastExecution?.status ?? null,
        lastRunAt: d.lastExecution?.endedAt ?? d.lastExecution?.startedAt ?? null,
        nextRunAt: d.nextRunAt,
        usedByCount: d.usedByCount ?? 0,
      },
    };
  });

const sharedItems = (): CatItem[] =>
  sharedCapabilities.map((c) => ({
    key: `shared:${c.id}`,
    route: 'shared',
    kind: 'tool',
    sub: 'shared',
    id: c.id,
    name: c.name,
    line: c.does,
    owner: 'digdir',
    ownerName: 'Digdir',
    version: num(c.version),
    usedIn: [],
    settings: [
      { key: 'input', label: 'Inn', value: c.input },
      { key: 'output', label: 'Ut', value: c.output },
      { key: 'price', label: 'Pris', value: c.price },
      { key: 'tool', label: 'id', value: c.tool, advanced: true },
      { key: 'model', label: 'Modell', value: c.model, advanced: true },
    ],
    versions: versionsOf(num(c.version), 'Digdir'),
    sharing: 'all',
    source: 'seed' as const,
  }));

export const buildItems = (
  entries: Entry[],
  store: TechniqueState,
  tenantName: string,
  datasets?: DatasetDetailView[],
  proto = true,
  techniquesOn = proto,
): CatItem[] => {
  const engines = entries.filter((e) => e.kind === 'search_engine').map((e) => e.name);
  const fromEntries: CatItem[] = entries.flatMap((e) => {
    if (datasets && e.kind === 'dataset') return [];
    const r = entryRoute(e);
    if (!r) return [];
    const version = num(e.version);
    const latest = num(e.item?.latestVersion);
    const own = e.origin === 'own';
    return [
      {
        key: `${r.route}:${e.id}`,
        ...r,
        id: e.id,
        name: e.name,
        line: e.line,
        owner: e.origin,
        ownerName: own ? tenantName : e.originName,
        version,
        ...(latest > version ? { latest } : {}),
        usedIn: e.usedBy.map((u) => ({
          id: u.id,
          name: u.name,
          href: serviceHref(u.id, areaOf[r.kind] ?? 'omrade-how'),
        })),
        ...statusOf(e),
        ...(latest > version && !e.tag ? { status: 'update' as Status } : {}),
        settings: settingsOf(e, engines),
        versions: proto
          ? versionsOf(version, own ? 'Kari Nordmann' : e.originName, e.item?.versionAt)
          : [],
        sharing: own ? 'us' : 'all',
        source: 'entry' as const,
        ...(e.item
          ? {
              ref: { kind: e.item.kind, id: e.item.id, settingsVersion: e.item.settingsVersion },
              schema: e.item.settingsSchema?.properties ?? {},
            }
          : {}),
      },
    ];
  });

  const techniques: CatItem[] = store.techniques.map((t) => {
    const u = usedBy(store, t.id);
    const o = parseOrigin(t.origin);
    const from = o ? techniqueById(store, o.id) : undefined;
    const update = originUpdate(store, t);
    return {
      key: `technique:${t.id}`,
      route: 'technique',
      kind: 'technique',
      sub: 'technique',
      id: t.id,
      name: t.name,
      line: t.line,
      owner: t.owner === 'digdir' ? 'digdir' : 'own',
      ownerName: t.owner === 'digdir' ? 'Digdir' : tenantName,
      version: t.version,
      usedIn: [
        ...u.direct.map((s) => ({ id: s.id, name: s.name, href: serviceHref(s.id, 'omrade-how') })),
        ...u.via.map((s) => ({
          id: s.id,
          name: s.name,
          href: `#/building-blocks/technique/${s.id}`,
        })),
      ],
      ...(update
        ? { status: 'update' as Status }
        : t.version === 0
          ? { status: 'draft' as Status }
          : {}),
      settings: [],
      versions: t.versions,
      sharing: t.owner === 'digdir' ? 'all' : 'us',
      ...(o && from
        ? { basedOn: { key: `technique:${from.id}`, name: from.name, version: o.version } }
        : {}),
      ...(update ? { latest: update.version } : {}),
      source: 'technique',
    };
  });

  const stepDefs: CatItem[] = store.stepDefs.map((d) => ({
    key: `stepdef:${d.id}`,
    route: 'stepdef',
    kind: 'technique',
    sub: 'step',
    id: d.id,
    name: d.name,
    line: d.line,
    owner: d.owner === 'digdir' ? 'digdir' : 'own',
    ownerName: d.owner === 'digdir' ? 'Digdir' : tenantName,
    version: d.version,
    usedIn: stepUsedBy(store, d).map((t) => ({
      id: t.id,
      name: t.name,
      href: `#/building-blocks/technique/${t.id}`,
    })),
    settings: [],
    versions: d.versions,
    sharing: d.owner === 'digdir' ? 'all' : 'us',
    source: 'stepdef',
  }));

  const sets = new Map<string, { cases: number; users: { id: string; name: string }[] }>();
  for (const t of store.techniques) {
    const s = sets.get(t.testSet) ?? { cases: t.testCases, users: [] };
    s.users.push({ id: t.id, name: t.name });
    sets.set(t.testSet, s);
  }
  const testsets: CatItem[] = [...sets.entries()]
    .filter(([id]) => id.includes('@'))
    .map(([id, s]) => {
      const own = !id.startsWith('digdir/');
      const version = num(id.split('@')[1]);
      return {
        key: `testset:${id}`,
        route: 'testset',
        kind: 'testset',
        id,
        name: id.replace(/^digdir\//, '').replace(/@\d+$/, ''),
        line: own
          ? 'Spørsmål og fasit fra fagfolk i organisasjonen.'
          : 'Digdirs faste spørsmål med fasit.',
        owner: own ? 'own' : 'digdir',
        ownerName: own ? tenantName : 'Digdir',
        version,
        usedIn: s.users.map((u) => ({
          id: u.id,
          name: u.name,
          href: `#/building-blocks/technique/${u.id}`,
        })),
        settings: [
          { key: 'cases', label: 'Spørsmål', value: String(s.cases) },
          { key: 'repeats', label: 'Gjentakelser', value: '3' },
          { key: 'gate', label: 'Port', value: 'Støtte i kildene synker ikke' },
          { key: 'id', label: 'id', value: id, advanced: true },
        ],
        versions: versionsOf(version, own ? 'Kari Nordmann' : 'Digdir'),
        sharing: own ? 'us' : 'all',
        source: 'seed' as const,
      };
    });

  const real = [
    ...fromEntries,
    ...(datasets ? datasetItems(datasets, engines, tenantName, proto) : []),
    ...(proto ? sharedItems() : []),
  ];
  if (!proto)
    return [...(techniquesOn ? techniques : []), ...real.filter((i) => i.kind !== 'technique')];
  return applyPatches([...techniques, ...stepDefs, ...real, ...seedItems(tenantName), ...testsets]);
};

export const resolveUpdate = (items: CatItem[], i: CatItem) => {
  if (i.latest && i.latest > (i.basedOn?.version ?? i.version)) return i.latest;
  if (i.basedOn) {
    const src = items.find((x) => x.key === i.basedOn?.key);
    if (src && src.version > i.basedOn.version) return src.version;
  }
  return undefined;
};

export const serviceList = () =>
  Object.entries(prototypeServiceNames).map(([id, name]) => ({ id, name }));

export const itemHref = (i: Pick<CatItem, 'route' | 'id'>) =>
  `#/building-blocks/${i.route}/${encodeURIComponent(i.id)}`;
