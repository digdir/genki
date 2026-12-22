import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { PriceSpec } from '@genai/contracts';
import {
  allowedHostPattern,
  connectionKeys,
  connectionSettings,
  firstIssue,
  residencies,
  type Residency,
} from '@genai/port-model';
import { catalogDatasetFields, datasetLicence, datasetSourceOwner } from '@genai/port-knowledge';
import { z } from 'zod';
import {
  appendVersion,
  platformScope,
  serialized,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';
import type { DatasetDrops } from './dataset-drops.js';
import { onKnowledgeServer } from './knowledge-context.js';
import { checkedPrice } from './prices.js';

export const catalogKinds = [
  'model-endpoint',
  'model',
  'knowledge-endpoint',
  'dataset',
  'rerank-endpoint',
  'reranker',
  'price',
] as const;
export type CatalogKind = (typeof catalogKinds)[number];

export const defaultTenantKinds: CatalogKind[] = [
  'model-endpoint',
  'model',
  'knowledge-endpoint',
  'dataset',
];

type Group = 'models' | 'knowledge' | 'rerank' | 'prices';

const groupOf: Record<CatalogKind, Group> = {
  'model-endpoint': 'models',
  model: 'models',
  'knowledge-endpoint': 'knowledge',
  dataset: 'knowledge',
  'rerank-endpoint': 'rerank',
  reranker: 'rerank',
  price: 'prices',
};

const listKeyOf: Partial<Record<CatalogKind, string>> = {
  model: 'models',
  dataset: 'datasets',
  reranker: 'rerankers',
};

const isEndpoint = (kind: CatalogKind) => kind.endsWith('-endpoint');

const withoutConnectionInputs = (item: CatalogItem): CatalogItem => {
  if (!isEndpoint(item.kind)) return item;
  const spec = { ...item.spec };
  delete spec.settings;
  delete spec.keys;
  return { ...item, spec };
};

export interface CatalogProblem {
  path: string;
  message: string;
}

export interface SkippedCatalogEntry {
  kind: CatalogKind;
  id: string;
  problems: CatalogProblem[];
  unused?: true;
}

export interface CatalogSeed {
  models: unknown;
  knowledge: unknown;
  rerank: unknown;
  prices?: Record<string, unknown>;
}

export interface CatalogChecks {
  models(catalog: unknown): CatalogProblem[];
  knowledge(catalog: unknown): CatalogProblem[];
  rerank(catalog: unknown): CatalogProblem[];
}

export interface EffectiveCatalogs {
  models: { endpoints: Record<string, unknown>; models: Record<string, unknown>[] };
  knowledge: { endpoints: Record<string, unknown>; datasets: Record<string, unknown>[] };
  rerank: { endpoints: Record<string, unknown>; rerankers: Record<string, unknown>[] };
  prices: Record<string, PriceSpec>;
}

export interface CatalogPolicy {
  tenantKinds?: CatalogKind[];
  tenantResidencies?: Residency[];
}

export interface CatalogItem {
  kind: CatalogKind;
  id: string;
  scope: string;
  origin: 'seed' | 'api';
  version: number;
  spec: Record<string, unknown>;
  by?: string;
  at?: string;
  reason?: string;
}

export interface CatalogReferences {
  models: Set<string>;
  datasets: Set<string>;
  rerankers: Set<string>;
}

export interface CatalogRegistryOptions {
  seed: CatalogSeed;
  store: ConfigEntryStore;
  checks: CatalogChecks;
  apply(catalogs: EffectiveCatalogs): void | Promise<void>;
  policy?: CatalogPolicy;
  references?: () => Promise<CatalogReferences>;
  localEngines?: () => ReadonlySet<string>;
  derive?: (entries: ConfigEntry<unknown>[]) => ConfigEntry<unknown>[];
  /** Finished drops of deleted datasets on the knowledge database, which free their ids (issue 250). */
  drops?: Pick<DatasetDrops, 'dropped'>;
  logger?: (msg: string, fields: Record<string, unknown>) => void;
  /** The operation kinds a model binds, which a price in the shape before ADR 0048 is set for. */
  priceKinds?: (model: string) => string[];
  /** The open units a model's API for a kind reports, so a price cannot name a unit by mistake. */
  priceUnits?: (model: string, kind: string) => readonly string[];
  now?: () => Date;
}

export const datasetEditsKind = 'dataset-edits';

export type DatasetDriftState = 'in-sync' | 'drifted' | 'removed';

export interface DatasetDriftItem {
  id: string;
  state: DatasetDriftState;
  published?: { version: number; by: string; at: string; reason: string };
  differences?: { field: string; git?: unknown; live?: unknown }[];
}

export type CatalogResult =
  { ok: true; item: CatalogItem } | { ok: false; errors: CatalogProblem[]; conflict?: boolean };

const shortId = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const fullId = /^[a-z0-9][a-z0-9._/-]{0,199}$/;
const tenantIdPrefix = /^\d{9}\//;
const fieldName = /^[A-Za-z0-9_.]+$/;
const tenantSecret = /^secret:\/\/tenant(?:\/|-)(\d{9})\/([a-z0-9][a-z0-9._-]*)$/;

export const catalogSecretRef = (tenant: string, name: string) =>
  `secret://tenant-${tenant}/${name}`;

const sharing = z.strictObject({
  tenants: z.union([z.literal('*'), z.array(z.string().regex(/^\d{9}$/)).min(1)]),
});
// Stored entries may still carry fields this schema dropped.
const storedSharing = sharing.strip();

type Sharing = z.infer<typeof sharing>;

const registryOnly: Partial<Record<CatalogKind, string[]>> = {
  'model-endpoint': ['sharing'],
  'knowledge-endpoint': ['sharing'],
  'rerank-endpoint': ['sharing'],
  dataset: ['facets', 'searchScope'],
  model: ['release'],
};

const knownDatasetFields = new Set([...catalogDatasetFields, ...(registryOnly.dataset ?? [])]);

const aliasesIn = (spec: Record<string, unknown> | undefined): string[] =>
  Array.isArray(spec?.aliases) ? spec.aliases.map(String) : [];

/** Stored dataset fields a later version added: kept in the entry, left out of the run catalog. */
export const unknownDatasetFields = (spec: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(spec).filter(([k]) => !knownDatasetFields.has(k)));

export const datasetSearchScopes = ['tenant', 'all'] as const;
export type DatasetSearchScope = (typeof datasetSearchScopes)[number];

const openToAll = (kind: CatalogKind, spec: Record<string, unknown>) =>
  kind === 'dataset' && spec.searchScope === 'all';

const omit = (spec: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(spec).filter(([k]) => !keys.includes(k)));

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const publicHost = (raw: unknown): string | undefined => {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return 'baseURL is not a URL';
  }
  if (url.protocol !== 'https:') return 'a tenant endpoint must use HTTPS';
  if (url.username || url.password) return 'credentials in the URL are not allowed';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (/^(localhost|.*\.localhost|.*\.internal|.*\.local)$/.test(host))
    return `${host} is not a public host`;
  if (isIP(host)) return 'use a host name, not an IP address';
  return undefined;
};

const keyOf = (kind: string, id: string) => `${kind}\u0000${id}`;

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.length === 0 ? undefined : value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => [k, canonical(v)] as const)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const fieldsOf = (...specs: Record<string, unknown>[]) => [
  ...new Set(specs.flatMap((spec) => Object.keys(spec))),
];

const differing = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  fieldsOf(a, b).filter((field) => !same(a[field], b[field]));

const overlay = (git: Record<string, unknown>, own: Record<string, unknown>, fields: string[]) => ({
  ...omit(git, fields),
  ...Object.fromEntries(fields.filter((f) => f in own).map((f) => [f, own[f]])),
});

const timeOf = (entry: ConfigEntry<unknown>) => new Date(entry.at).getTime();

const endpointsFirst = (a: ConfigEntry<unknown>, b: ConfigEntry<unknown>) =>
  Number(!isEndpoint(a.kind as CatalogKind)) - Number(!isEndpoint(b.kind as CatalogKind)) ||
  timeOf(a) - timeOf(b);

interface Slot {
  kind: CatalogKind;
  id: string;
  scope: string;
  spec: Record<string, unknown>;
  origin: 'seed' | 'api';
  version: number;
  entry?: ConfigEntry<unknown>;
}

const editedFields = (spec: unknown) => {
  const fields = record(spec).fields;
  return Array.isArray(fields) ? fields.map(String) : [];
};

const seedSlots = (seed: CatalogSeed): Map<string, Slot> => {
  const slots = new Map<string, Slot>();
  const add = (kind: CatalogKind, id: string, spec: unknown) => {
    const rest = omit(record(spec), ['id']);
    slots.set(keyOf(kind, id), {
      kind,
      id,
      scope: platformScope,
      spec: rest,
      origin: 'seed',
      version: 0,
    });
  };
  const groups: [CatalogKind, CatalogKind, unknown][] = [
    ['model-endpoint', 'model', seed.models],
    ['knowledge-endpoint', 'dataset', seed.knowledge],
    ['rerank-endpoint', 'reranker', seed.rerank],
  ];
  for (const [endpointKind, itemKind, raw] of groups) {
    const catalog = record(raw);
    for (const [name, endpoint] of Object.entries(record(catalog.endpoints)))
      add(endpointKind, name, endpoint);
    for (const item of (catalog[listKeyOf[itemKind] as string] ?? []) as Record<string, unknown>[])
      add(itemKind, String(item.id), item);
  }
  for (const [model, p] of Object.entries(seed.prices ?? {})) add('price', model, p);
  return slots;
};

export class CatalogRegistry {
  readonly #options: CatalogRegistryOptions;
  readonly #serial = serialized();
  #slots = new Map<string, Slot>();
  #skipped: SkippedCatalogEntry[] = [];
  #derived = new Map<string, string>();
  #seed: Map<string, Slot>;
  #edits = new Map<string, string[]>();

  constructor(options: CatalogRegistryOptions) {
    this.#options = options;
    this.#seed = seedSlots(options.seed);
    this.#slots = seedSlots(options.seed);
  }

  get tenantKinds() {
    return this.#options.policy?.tenantKinds ?? defaultTenantKinds;
  }

  skipped(): SkippedCatalogEntry[] {
    return structuredClone(this.#skipped);
  }

  async initialize() {
    const slots = seedSlots(this.#options.seed);
    const latest = await this.#options.store.latest();
    const derived = this.#options.derive?.(latest) ?? [];
    const entries = [
      ...latest.filter((e) => !derived.some((d) => d.kind === e.kind && d.id === e.id)),
      ...derived,
    ]
      .filter((e) => catalogKinds.includes(e.kind as CatalogKind))
      .sort(endpointsFirst);
    this.#derived = new Map(derived.map((d) => [keyOf(d.kind, d.id), d.reason] as const));
    this.#edits = new Map(
      latest
        .filter((e) => e.kind === datasetEditsKind && e.scope === platformScope && !e.deleted)
        .map((e) => [keyOf('dataset', e.id), editedFields(e.spec)] as const),
    );
    this.#skipped = await this.#markUnused(this.#replay(slots, entries), slots);
    this.#slots = slots;
    this.#report();
    await this.#options.apply(this.effective());
  }

  /** Marks a skipped model or reranker that no published service and no dataset uses. */
  async #markUnused(
    skipped: SkippedCatalogEntry[],
    slots: Map<string, Slot>,
  ): Promise<SkippedCatalogEntry[]> {
    const references = this.#options.references;
    if (!references || !skipped.some((s) => s.kind === 'model' || s.kind === 'reranker'))
      return skipped;
    const used = await references().catch(() => undefined);
    if (!used) return skipped;
    const embedders = new Set(
      [...slots.values()]
        .filter((slot) => slot.kind === 'dataset')
        .map((slot) => record(slot.spec.embedding).model),
    );
    const unused = (entry: SkippedCatalogEntry) =>
      (entry.kind === 'model' && !used.models.has(entry.id) && !embedders.has(entry.id)) ||
      (entry.kind === 'reranker' && !used.rerankers.has(entry.id) && !used.models.has(entry.id));
    return skipped.map((entry) => (unused(entry) ? { ...entry, unused: true } : entry));
  }

  /** Places entries pass after pass until a pass places none; returns those left out. */
  #replay(slots: Map<string, Slot>, entries: ConfigEntry<unknown>[]): SkippedCatalogEntry[] {
    let pending = entries;
    for (;;) {
      const left: { entry: ConfigEntry<unknown>; problems: CatalogProblem[] }[] = [];
      for (const entry of pending) {
        const next = new Map(slots);
        this.#place(next, entry);
        const problems = this.#check(next, groupOf[entry.kind as CatalogKind]);
        if (problems.length > 0) left.push({ entry, problems });
        else this.#place(slots, entry);
      }
      if (left.length === pending.length)
        return left.map(({ entry, problems }) => ({
          kind: entry.kind as CatalogKind,
          id: entry.id,
          problems,
        }));
      pending = left.map((l) => l.entry);
    }
  }

  #report() {
    const log = this.#options.logger;
    if (!log) return;
    for (const { kind, id, problems } of this.#skipped)
      log('catalog entry skipped', {
        level: 'error',
        kind,
        id,
        reason: problems.map((p) => `${p.path}: ${p.message}`).join('; '),
      });
    for (const slot of this.#slots.values()) {
      if (slot.kind !== 'dataset') continue;
      const git = this.#gitSpec(slot.kind, slot.scope, slot.id);
      const kept = git && slot.entry ? differing(slot.spec, git) : [];
      if (kept.length > 0)
        log('catalog dataset kept', { level: 'info', dataset: slot.id, fields: kept.sort() });
      const endpoint = String(slot.spec.endpoint ?? '');
      const engine = this.#slots.get(keyOf('knowledge-endpoint', endpoint))?.spec.engine;
      log('catalog dataset endpoint', {
        level: 'info',
        dataset: slot.id,
        endpoint,
        engine,
        ...(slot.spec.generation !== undefined ? { generation: slot.spec.generation } : {}),
      });
    }
  }

  refresh(): Promise<void> {
    return this.#serial(() => this.initialize());
  }

  #place(slots: Map<string, Slot>, entry: ConfigEntry<unknown>) {
    const key = keyOf(entry.kind, entry.id);
    if (entry.deleted) {
      slots.delete(key);
      return;
    }
    slots.set(key, {
      kind: entry.kind as CatalogKind,
      id: entry.id,
      scope: entry.scope,
      spec: this.#followingGit(
        entry.kind as CatalogKind,
        entry.scope,
        entry.id,
        record(entry.spec),
      ),
      origin: 'api',
      version: entry.version,
      entry,
    });
  }

  #gitSpec(kind: CatalogKind, scope: string, id: string) {
    if (kind !== 'dataset' || scope !== platformScope) return undefined;
    return this.#seed.get(keyOf(kind, id))?.spec;
  }

  #followingGit(kind: CatalogKind, scope: string, id: string, spec: Record<string, unknown>) {
    const git = this.#gitSpec(kind, scope, id);
    const fields = this.#edits.get(keyOf(kind, id));
    return git && fields ? { ...overlay(git, spec, fields), ...unknownDatasetFields(spec) } : spec;
  }

  #editedAfter(
    kind: CatalogKind,
    scope: string,
    id: string,
    spec: Record<string, unknown>,
    fields: string[] | undefined,
  ) {
    const git = this.#gitSpec(kind, scope, id);
    if (!git) return undefined;
    const existing = this.#slots.get(keyOf(kind, id));
    const before = existing?.spec ?? git;
    const earlier =
      this.#edits.get(keyOf(kind, id)) ?? (existing?.entry ? differing(before, git) : []);
    const changed = differing(spec, before).filter(
      (f) => !fields || fields.includes(f) || f === 'generation',
    );
    return [...new Set([...earlier, ...changed])].filter((f) => !same(spec[f], git[f])).sort();
  }

  async datasetDrift(): Promise<DatasetDriftItem[]> {
    const items: DatasetDriftItem[] = [];
    for (const git of this.#seed.values()) {
      if (git.kind !== 'dataset') continue;
      const slot = this.#slots.get(keyOf(git.kind, git.id));
      const entry =
        slot?.entry ?? (slot ? undefined : (await this.history('dataset', git.id)).at(-1));
      const published = entry
        ? { version: entry.version, by: entry.by, at: entry.at, reason: entry.reason }
        : undefined;
      if (!slot) {
        items.push({ id: git.id, state: 'removed', ...(published ? { published } : {}) });
        continue;
      }
      const differences = differing(slot.spec, git.spec)
        .sort()
        .map((field) => ({ field, git: git.spec[field], live: slot.spec[field] }));
      items.push({
        id: git.id,
        state: differences.length === 0 ? 'in-sync' : 'drifted',
        ...(published ? { published } : {}),
        ...(differences.length > 0 ? { differences } : {}),
      });
    }
    return items.sort((a, b) => a.id.localeCompare(b.id));
  }

  #compose(slots: Map<string, Slot>): EffectiveCatalogs {
    const out: EffectiveCatalogs = {
      models: { endpoints: {}, models: [] },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
      prices: {},
    };
    for (const slot of slots.values()) {
      const stored =
        slot.kind === 'dataset' && slot.origin === 'api'
          ? Object.keys(unknownDatasetFields(slot.spec))
          : [];
      const spec = omit(slot.spec, [...(registryOnly[slot.kind] ?? []), ...stored]);
      const group = groupOf[slot.kind];
      if (group === 'prices') {
        out.prices[slot.id] = spec as EffectiveCatalogs['prices'][string];
        continue;
      }
      if (isEndpoint(slot.kind)) {
        out[group].endpoints[slot.id] = spec;
        continue;
      }
      const tenantScoped = slot.scope !== platformScope;
      const ownOnly = tenantScoped && !openToAll(slot.kind, slot.spec);
      const item = { id: slot.id, ...spec, ...(ownOnly ? { tenants: [slot.scope] } : {}) };
      if (group === 'models') out.models.models.push(item);
      else if (group === 'knowledge') out.knowledge.datasets.push(item);
      else out.rerank.rerankers.push(item);
    }
    return out;
  }

  #check(slots: Map<string, Slot>, group: Group): CatalogProblem[] {
    if (group === 'prices') return [];
    return this.#options.checks[group](this.#compose(slots)[group]);
  }

  effective(): EffectiveCatalogs {
    return this.#compose(this.#slots);
  }

  #item(slot: Slot): CatalogItem {
    return {
      kind: slot.kind,
      id: slot.id,
      scope: slot.scope,
      origin: slot.origin,
      version: slot.version,
      spec: structuredClone(slot.spec),
      ...(slot.entry ? { by: slot.entry.by, at: slot.entry.at, reason: slot.entry.reason } : {}),
    };
  }

  list(filter: { kind?: CatalogKind; scope?: string } = {}): CatalogItem[] {
    return [...this.#slots.values()]
      .filter(
        (s) =>
          (filter.kind === undefined || s.kind === filter.kind) &&
          (filter.scope === undefined || s.scope === filter.scope),
      )
      .map((s) => this.#item(s))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }

  get(kind: CatalogKind, id: string): CatalogItem | undefined {
    const slot = this.#slots.get(keyOf(kind, id));
    return slot && this.#item(slot);
  }

  async history(kind: CatalogKind, id: string): Promise<ConfigEntry<unknown>[]> {
    const scope = this.#slots.get(keyOf(kind, id))?.scope ?? /^(\d{9})\//.exec(id)?.[1];
    return this.#options.store.history(kind, scope ?? platformScope, id);
  }

  sharingOf(kind: CatalogKind, id: string): Sharing | undefined {
    const slot = this.#slots.get(keyOf(kind, id));
    if (!slot || slot.scope !== platformScope) return undefined;
    const parsed = storedSharing.safeParse(slot.spec.sharing);
    return parsed.success ? parsed.data : undefined;
  }

  sharedWith(sharingRule: Sharing | undefined, tenant: string) {
    return Boolean(
      sharingRule && (sharingRule.tenants === '*' || sharingRule.tenants.includes(tenant)),
    );
  }

  visibleTo(tenant: string): CatalogItem[] {
    return this.list()
      .filter((item) => {
        if (item.scope === tenant) return true;
        if (item.scope !== platformScope) return openToAll(item.kind, item.spec);
        if (isEndpoint(item.kind))
          return this.sharedWith(this.sharingOf(item.kind, item.id), tenant);
        if (item.kind === 'dataset') {
          const tenants = item.spec.tenants as string[] | undefined;
          return !tenants || tenants.includes(tenant);
        }
        if (item.kind === 'model') return item.spec.release !== 'candidate';
        return item.kind !== 'price';
      })
      .map((item) => {
        if (item.scope === platformScope) return withoutConnectionInputs(item);
        if (item.scope === tenant) return item;
        const { kind, id, scope, origin, version, spec } = item;
        return { kind, id, scope, origin, version, spec };
      });
  }

  qualify(scope: string, id: string) {
    if (scope === platformScope) return id;
    return id.startsWith(`${scope}/`) ? id : `${scope}/${id}`;
  }

  #normalize(
    kind: CatalogKind,
    scope: string,
    spec: Record<string, unknown>,
    slots: Map<string, Slot>,
    id = '',
  ): { spec: Record<string, unknown>; errors: CatalogProblem[] } {
    const errors: CatalogProblem[] = [];
    const out = structuredClone(spec);
    delete out.id;
    if (scope !== platformScope && !this.tenantKinds.includes(kind)) {
      errors.push({ path: 'kind', message: `tenants cannot register ${kind}` });
      return { spec: out, errors };
    }
    if (kind === 'price') {
      const priceUnits = this.#options.priceUnits;
      const checked = checkedPrice(
        out,
        this.#options.priceKinds?.(id) ?? ['chat'],
        priceUnits ? (kind) => priceUnits(id, kind) : undefined,
      );
      return checked.ok ? { spec: checked.spec, errors } : { spec: out, errors: checked.errors };
    }
    if (kind === 'dataset') {
      if (out.licence === null) delete out.licence;
      if (out.sourceOwner === null) delete out.sourceOwner;
    }
    if (kind === 'dataset')
      for (const [field, schema] of [
        ['licence', datasetLicence],
        ['sourceOwner', datasetSourceOwner],
      ] as const) {
        if (out[field] === undefined) continue;
        const parsed = schema.safeParse(out[field]);
        if (parsed.success) out[field] = parsed.data;
        else
          errors.push(
            ...parsed.error.issues.map((i) => ({
              path: ['spec', field, ...i.path.map(String)].join('.'),
              message: i.message,
            })),
          );
      }
    if (kind === 'dataset' && out.facets !== undefined) {
      const facets = out.facets;
      if (!Array.isArray(facets) || facets.some((f) => typeof f !== 'string' || !fieldName.test(f)))
        errors.push({ path: 'spec.facets', message: 'facets are a list of field names' });
      else {
        const filters = record(out.filters);
        const missing = facets.filter((f) => !(f in filters));
        if (missing.length > 0)
          errors.push({
            path: 'spec.facets',
            message: `facets must be filter fields too: ${missing.join(', ')}`,
          });
      }
    }
    if (
      out.searchScope !== undefined &&
      (kind !== 'dataset' ||
        scope === platformScope ||
        !(datasetSearchScopes as readonly unknown[]).includes(out.searchScope))
    )
      errors.push({
        path: 'spec.searchScope',
        message: "searchScope is 'tenant' or 'all', and only on an organisation's own dataset",
      });
    if (out.allowedHosts !== undefined) {
      if (kind !== 'model-endpoint' || scope !== platformScope)
        errors.push({
          path: 'spec.allowedHosts',
          message: 'only the operator sets allowedHosts, and only on a model connection',
        });
      else if (
        !Array.isArray(out.allowedHosts) ||
        out.allowedHosts.length > 20 ||
        out.allowedHosts.some((h) => typeof h !== 'string' || !allowedHostPattern.test(h))
      )
        errors.push({
          path: 'spec.allowedHosts',
          message: 'a list of at most 20 host names, each with an optional port',
        });
    }
    if (out.gateway !== undefined) {
      if (kind !== 'model-endpoint' || scope !== platformScope)
        errors.push({
          path: 'spec.gateway',
          message: 'only the operator sets gateway, and only on a model connection',
        });
      else if (typeof out.gateway !== 'boolean')
        errors.push({ path: 'spec.gateway', message: 'gateway must be true or false' });
    }
    for (const [field, schema] of [
      ['settings', connectionSettings],
      ['keys', connectionKeys],
    ] as const) {
      if (out[field] === undefined) continue;
      if (kind !== 'model-endpoint' || scope !== platformScope) {
        errors.push({
          path: `spec.${field}`,
          message: `only the operator sets ${field}, and only on a model connection`,
        });
        continue;
      }
      const parsed = schema.safeParse(out[field]);
      if (!parsed.success) errors.push(firstIssue(parsed.error, [`spec.${field}`]));
      else if (field === 'keys')
        for (const [name, ref] of Object.entries(parsed.data as Record<string, string>))
          if (!ref.startsWith('secret://platform/'))
            errors.push({
              path: `spec.keys.${name}`,
              message: 'use a platform secret: secret://platform/<name>',
            });
    }
    if (scope === platformScope) {
      if (isEndpoint(kind) && out.sharing !== undefined) {
        const parsed = sharing.safeParse(out.sharing);
        if (!parsed.success)
          errors.push({
            path: 'spec.sharing',
            message: parsed.error.issues[0]?.message ?? 'invalid',
          });
      }
      return { spec: out, errors };
    }

    if (!this.tenantKinds.includes(kind)) {
      errors.push({ path: 'kind', message: `tenants cannot register ${kind}` });
      return { spec: out, errors };
    }
    if (kind === 'knowledge-endpoint' && this.#options.localEngines?.().has(String(out.engine))) {
      for (const key of ['baseURL', 'auth', 'sharing'])
        if (out[key] !== undefined)
          errors.push({
            path: `spec.${key}`,
            message: `${String(out.engine)} runs inside the platform and takes no ${key}`,
          });
      return { spec: out, errors };
    }
    if (isEndpoint(kind)) {
      if (out.sharing !== undefined)
        errors.push({ path: 'spec.sharing', message: 'only platform endpoints are shared' });
      if (out.discovery !== undefined)
        errors.push({
          path: 'spec.discovery',
          message: 'tenant endpoints list their models explicitly',
        });
      const hostProblem = publicHost(out.baseURL);
      if (hostProblem) errors.push({ path: 'spec.baseURL', message: hostProblem });
      const auth = record(out.auth);
      if (kind === 'knowledge-endpoint' && out.auth === undefined) return { spec: out, errors };
      if (auth.kind !== 'api-key' && auth.kind !== 'bearer')
        errors.push({ path: 'spec.auth.kind', message: 'tenant endpoints use api-key or bearer' });
      else {
        const match = tenantSecret.exec(String(auth.secret ?? ''));
        if (!match)
          errors.push({
            path: 'spec.auth.secret',
            message: 'use a tenant secret: secret://tenant/<orgnr>/<name>',
          });
        else if (match[1] !== scope)
          errors.push({
            path: 'spec.auth.secret',
            message: 'the secret belongs to another tenant',
          });
        else out.auth = { ...auth, secret: catalogSecretRef(scope, match[2] as string) };
      }
      return { spec: out, errors };
    }

    const allowed = this.#options.policy?.tenantResidencies ?? [...residencies];
    if (!allowed.includes(out.residency as Residency))
      errors.push({
        path: 'spec.residency',
        message: `tenant entries may declare ${allowed.join(', ')}`,
      });
    if (out.tenants !== undefined)
      errors.push({
        path: 'spec.tenants',
        message: 'a tenant entry is always private to the tenant',
      });
    if (kind === 'dataset' && Array.isArray(out.aliases))
      out.aliases = (out.aliases as unknown[]).map((a) => this.qualify(scope, String(a)));

    const endpointKind: CatalogKind = kind === 'model' ? 'model-endpoint' : 'knowledge-endpoint';
    const ref = String(out.endpoint ?? '');
    const own = this.qualify(scope, ref);
    if (slots.has(keyOf(endpointKind, own))) out.endpoint = own;
    else {
      const rule = this.sharingOf(endpointKind, ref);
      if (!slots.has(keyOf(endpointKind, ref)))
        errors.push({ path: 'spec.endpoint', message: `unknown endpoint ${ref}` });
      else if (!this.sharedWith(rule, scope))
        errors.push({
          path: 'spec.endpoint',
          message: `endpoint ${ref} is not shared with ${scope}`,
        });
    }
    return { spec: out, errors };
  }

  async publish(input: {
    kind: CatalogKind;
    scope: string;
    id: string;
    spec: unknown;
    by: string;
    reason: string;
    ifVersion?: number;
    /** Only an engine switch's activation moves a dataset onto the knowledge server (ADR 0025). */
    movedBySwitch?: boolean;
    fields?: string[];
  }): Promise<CatalogResult> {
    return this.#serial(async () => {
      const id = this.qualify(input.scope, input.id);
      const idOk =
        input.scope === platformScope
          ? fullId.test(id)
          : shortId.test(id.slice(input.scope.length + 1));
      if (!idOk) return { ok: false, errors: [{ path: 'id', message: 'not a valid id' }] };
      // An organisation's dataset ids begin with its number, and a drop removes every dataset with
      // its id from the knowledge database: a platform dataset with such an id would be dropped too.
      if (input.kind === 'dataset' && input.scope === platformScope && tenantIdPrefix.test(id))
        return {
          ok: false,
          errors: [
            {
              path: 'id',
              message: 'a platform dataset id cannot begin with an organisation number',
            },
          ],
        };
      const existing = this.#slots.get(keyOf(input.kind, id));
      if (existing && existing.scope !== input.scope)
        return { ok: false, errors: [{ path: 'id', message: `${id} belongs to another scope` }] };
      if (this.#derived.has(keyOf(input.kind, id)))
        return {
          ok: false,
          errors: [{ path: 'id', message: `${id} comes from a registered plug-in` }],
          conflict: true,
        };
      if (input.kind === 'dataset' && !existing && (await this.#heldAfterDeletion(input.scope, id)))
        return {
          ok: false,
          conflict: true,
          errors: [
            {
              path: 'id',
              message: `${id} was deleted, and its records on the knowledge database are not dropped yet; the id can be used again once they are`,
            },
          ],
        };
      const stored =
        input.kind === 'dataset' && existing ? unknownDatasetFields(existing.spec) : {};
      const { spec, errors } = this.#normalize(
        input.kind,
        input.scope,
        { ...stored, ...record(input.spec) },
        this.#slots,
        id,
      );
      if (errors.length > 0) return { ok: false, errors };
      if (input.kind === 'dataset') {
        // Only a field the entry already stores, with the value it stores, may be one this version does not know.
        const refused = Object.entries(unknownDatasetFields(spec)).flatMap(([field, value]) =>
          !Object.hasOwn(stored, field)
            ? [{ path: `spec.${field}`, message: `unknown dataset field ${field}` }]
            : same(value, stored[field])
              ? []
              : [
                  {
                    path: `spec.${field}`,
                    message: `${field} is not a field this version can change`,
                  },
                ],
        );
        if (refused.length > 0) return { ok: false, errors: refused };
        const problem = this.#nameGeneration(spec, existing?.spec, input.movedBySwitch === true);
        if (problem) return { ok: false, errors: [problem] };
      }
      const edited = this.#editedAfter(input.kind, input.scope, id, spec, input.fields);
      const git = this.#gitSpec(input.kind, input.scope, id);
      const candidate = new Map(this.#slots);
      candidate.set(keyOf(input.kind, id), {
        kind: input.kind,
        id,
        scope: input.scope,
        spec: git && edited ? overlay(git, spec, edited) : spec,
        origin: 'api',
        version: (existing?.version ?? 0) + 1,
      });
      const problems = this.#check(candidate, groupOf[input.kind]);
      if (problems.length > 0) return { ok: false, errors: problems };
      if (input.kind === 'dataset') {
        const kept = aliasesIn(candidate.get(keyOf(input.kind, id))?.spec);
        const gone = aliasesIn(existing?.spec).filter((alias) => !kept.includes(alias));
        // A service that names a removed alias would lose its dataset without a word (issue 1439).
        const used = gone.length > 0 ? (await this.#options.references?.())?.datasets : undefined;
        const errors = gone
          .filter((alias) => used?.has(alias))
          .map((alias) => ({
            path: 'spec.aliases',
            message: `${alias} is used by a published service`,
          }));
        if (errors.length > 0) return { ok: false, errors };
      }
      return this.#commit(input, id, spec, false, edited);
    });
  }

  /** Whether a dataset's entry is on a pgvector endpoint, on the knowledge server: its runs run as jobs (ADR 0042). */
  datasetOnKnowledgeServer(id: string) {
    return this.#onKnowledgeServer(this.#slots.get(keyOf('dataset', id))?.spec.endpoint);
  }

  #onKnowledgeServer(endpoint: unknown) {
    const slot = this.#slots.get(keyOf('knowledge-endpoint', String(endpoint ?? '')));
    return onKnowledgeServer(slot?.spec);
  }

  async #heldAfterDeletion(scope: string, id: string) {
    const last = (await this.#options.store.history('dataset', scope, id)).at(-1);
    if (last?.deleted !== true || !this.#onKnowledgeServer(record(last.spec).endpoint))
      return false;
    return !(await this.#options.drops?.dropped(scope, id, last.version));
  }

  /** Datasets whose latest catalog version deletes them on the knowledge database, with that version. */
  async deletedOnKnowledgeServer() {
    return (await this.#options.store.latest({ kind: 'dataset' }))
      .filter((e) => e.deleted && this.#onKnowledgeServer(record(e.spec).endpoint))
      .map((e) => ({ scope: e.scope, id: e.id, version: e.version }));
  }

  /** A new generation id, `g-<yyyymmdd>-<6 hex>`, that no dataset's entry names. */
  newGeneration(): string {
    const day = (this.#options.now?.() ?? new Date())
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '');
    for (;;) {
      const generation = `g-${day}-${randomBytes(3).toString('hex')}`;
      if (!this.generationTaken(generation)) return generation;
    }
  }

  /** Whether a dataset's entry names this generation, which is then no one else's to fill. */
  generationTaken(generation: string, except?: string) {
    return [...this.#slots.values()].some(
      (slot) =>
        slot.kind === 'dataset' && slot.id !== except && slot.spec.generation === generation,
    );
  }

  /** A dataset on the knowledge server is read by the generation its entry names. */
  #nameGeneration(
    spec: Record<string, unknown>,
    previous: Record<string, unknown> | undefined,
    movedBySwitch = false,
  ): CatalogProblem | undefined {
    if (!this.#onKnowledgeServer(spec.endpoint)) return undefined;
    // A moved dataset would go live on a generation nothing has filled, named or not; only an
    // engine switch fills one first, and its activation names it (ADR 0025).
    if (previous && previous.endpoint !== spec.endpoint && !(movedBySwitch && spec.generation))
      return {
        path: 'spec.endpoint',
        message:
          'move a dataset onto the knowledge database with an engine switch, which fills a generation first',
      };
    if (spec.generation !== undefined) {
      const taken = [...this.#slots.values()].some(
        (slot) =>
          slot.kind === 'dataset' &&
          slot.spec !== previous &&
          slot.spec.generation === spec.generation,
      );
      return taken
        ? {
            path: 'spec.generation',
            message: `${String(spec.generation)} is the generation of another dataset`,
          }
        : undefined;
    }
    if (previous && previous.generation !== undefined) {
      spec.generation = previous.generation;
      return undefined;
    }
    spec.generation = this.newGeneration();
    return undefined;
  }

  async remove(input: {
    kind: CatalogKind;
    scope: string;
    id: string;
    by: string;
    reason: string;
    ifVersion?: number;
  }): Promise<CatalogResult> {
    return this.#serial(async () => {
      const id = this.qualify(input.scope, input.id);
      const slot = this.#slots.get(keyOf(input.kind, id));
      const existing = slot?.scope === input.scope ? slot : undefined;
      const left = existing ? undefined : await this.#skippedEntry(input.kind, input.scope, id);
      if (!existing && !left)
        return { ok: false, errors: [{ path: 'id', message: `no ${input.kind} ${id}` }] };
      if (this.#derived.has(keyOf(input.kind, id)))
        return {
          ok: false,
          errors: [{ path: 'id', message: `${id} comes from a registered plug-in` }],
          conflict: true,
        };
      const listKey = listKeyOf[input.kind] as keyof CatalogReferences | undefined;
      if (listKey && this.#options.references) {
        const used = (await this.#options.references())[listKey];
        const names = input.kind === 'dataset' ? [id, ...aliasesIn(existing?.spec)] : [id];
        if (names.some((name) => used.has(name)))
          return {
            ok: false,
            errors: [{ path: 'id', message: `${id} is used by a published service` }],
          };
      }
      if (existing) {
        const candidate = new Map(this.#slots);
        candidate.delete(keyOf(input.kind, id));
        const problems = this.#check(candidate, groupOf[input.kind]);
        if (problems.length > 0) return { ok: false, errors: problems };
      }
      const result = await this.#commit(input, id, existing?.spec ?? record(left?.spec), true);
      if (result.ok)
        this.#skipped = this.#skipped.filter((s) => !(s.kind === input.kind && s.id === id));
      return result;
    });
  }

  async #skippedEntry(kind: CatalogKind, scope: string, id: string) {
    if (!this.#skipped.some((s) => s.kind === kind && s.id === id)) return undefined;
    const last = (await this.#options.store.history(kind, scope, id)).at(-1);
    return last && !last.deleted ? last : undefined;
  }

  async #commit(
    input: { kind: CatalogKind; scope: string; by: string; reason: string; ifVersion?: number },
    id: string,
    spec: Record<string, unknown>,
    deleted: boolean,
    edited?: string[],
  ): Promise<CatalogResult> {
    const history = await this.#options.store.history(input.kind, input.scope, id);
    const current = history.at(-1)?.version ?? 0;
    if (input.ifVersion !== undefined && input.ifVersion !== current)
      return {
        ok: false,
        conflict: true,
        errors: [{ path: 'if-match', message: `the entry is at version ${current}` }],
      };
    const saved = await appendVersion(this.#options.store, {
      kind: input.kind,
      scope: input.scope,
      id,
      spec,
      deleted,
      by: input.by,
      reason: input.reason,
      at: (this.#options.now?.() ?? new Date()).toISOString(),
    });
    if (edited && !same(edited, this.#edits.get(keyOf(input.kind, id)) ?? null)) {
      await appendVersion(this.#options.store, {
        kind: datasetEditsKind,
        scope: input.scope,
        id,
        spec: { fields: edited },
        deleted: false,
        by: input.by,
        reason: input.reason,
        at: saved.at,
      });
      this.#edits.set(keyOf(input.kind, id), edited);
    }
    this.#place(this.#slots, saved);
    await this.#options.apply(this.effective());
    const slot = this.#slots.get(keyOf(input.kind, id));
    return {
      ok: true,
      item: slot
        ? this.#item(slot)
        : {
            kind: input.kind,
            id,
            scope: input.scope,
            origin: 'api',
            version: saved.version,
            spec: {},
            by: saved.by,
            at: saved.at,
            reason: saved.reason,
          },
    };
  }
}
