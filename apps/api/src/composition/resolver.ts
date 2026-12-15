import { strategyKey, type CompiledCapability, type DefinitionStore } from '@genai/definitions';
import type { ModelEntry, ServiceDataset, CapabilityResolver } from '@genai/adapter-openai';
import { requestLocale, t } from '../i18n/index.js';
import { type Principal, inputFieldsSchema } from '@genai/contracts';
import type { EnvironmentChoice } from '../service-environments.js';
import type { FieldOptionsLookup } from '../draft-runner.js';
import type { Kernel } from '@genai/kernel';
import { withFieldOptions, type FacetCount } from '../input-options.js';
import { isBoundToServices, keyReachesMode, capabilityModes } from '@genai/identity';
import { retiredModelMessage } from '../service-health.js';
import { KnowledgeRouter, type FieldFilter, kindsOf } from '@genai/port-knowledge';
import { filterMapErrors } from '@genai/adapter-rest';

const retrievalInput = {
  type: 'object',
  properties: {
    'user-query': { type: 'string', minLength: 1 },
    claim: { type: 'string' },
    'conversation-history': { type: 'array', items: { type: 'object' } },
    model: { type: 'string' },
    temperature: { type: 'number' },
  },
  required: ['user-query'],
};

export const strategyInputSchemas = new Map<string, Record<string, unknown>>([
  [strategyKey('agent-loop', 1), retrievalInput],
  [strategyKey('rag-single-shot', 1), retrievalInput],
]);

export const entryOf = (compiled: CompiledCapability, name: string): ModelEntry => {
  const d = compiled.capability.descriptor;
  const strategy = compiled.capability.strategy;
  const fields = d.inputFields?.length ? { inputFields: d.inputFields } : {};
  const inputSchema = fields.inputFields
    ? d.input
    : (strategyInputSchemas.get(strategyKey(strategy.id, Number(strategy.version))) ?? d.input);
  const base = { id: name, capability: d.id, inputSchema, ...fields };
  const service = compiled.serviceName ?? compiled.service.id;
  const labels = compiled.variantTitle &&
    compiled.variant !== 'default' && {
      nb: `${service} (${compiled.variantTitle.nb})`,
      en: `${service} (${compiled.variantTitle.en})`,
    };
  return {
    ...base,
    title: labels ? labels[requestLocale()] : d.title,
    ...(labels ? { labels } : {}),
    description: d.description,
    agentId: compiled.service.id,
    mode: compiled.variant,
    serviceTitle: service,
    variantTitle: variantDisplayName(compiled),
    ...(name === compiled.publicName ? {} : { aliasOf: compiled.publicName }),
    ...(compiled.chat === false ? { chat: false } : {}),
    ...(strategy.id === 'live-session' ? { live: true } : {}),
  };
};

export interface ResolverHooks {
  pin?(compiled: CompiledCapability, version: number): Promise<CompiledCapability | undefined>;
  environment?(
    principal: Principal,
    compiled: CompiledCapability,
    requested: string | undefined,
    version: number | undefined,
  ): Promise<EnvironmentChoice>;
  fieldOptions?: FieldOptionsLookup;
  paused?(compiled: CompiledCapability): boolean | Promise<boolean>;
  pauseReason?(compiled: CompiledCapability): string | undefined | Promise<string | undefined>;
  pausedByTenant?(compiled: CompiledCapability): Promise<string | undefined>;
  archived?(compiled: CompiledCapability): Promise<boolean>;
  unfitForGuests?(compiled: CompiledCapability): Promise<boolean>;
  datasets?(compiled: CompiledCapability): string[];
  searches?(principal: Principal, compiled: CompiledCapability): ServiceDataset[];
  chat?(compiled: CompiledCapability): Promise<boolean>;
  batch?(compiled: CompiledCapability): Promise<boolean>;
  documents?(compiled: CompiledCapability): Promise<string[]>;
  media?(compiled: CompiledCapability): Promise<string[]>;
  files?(compiled: CompiledCapability): Promise<string[]>;
}

const humanized = (id: string) => {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
};

export const variantDisplayName = (c: CompiledCapability) => {
  if (c.variantTitle) return c.variantTitle[requestLocale()];
  if (c.variant === 'retrieve-only') return t('services.variantRetrieveOnly');
  if (c.variant !== 'default') return humanized(c.variant);
  const output = (c.capability.config as { output?: { kind?: string; withSources?: boolean } })
    ?.output;
  return output?.kind === 'answer' && output.withSources
    ? t('services.variantAnswer')
    : t('services.variantDefault');
};

const agentOf = (name: string) =>
  name.includes('__') ? name.slice(0, name.indexOf('__')) : undefined;

export const capabilityResolver = (
  store: DefinitionStore,
  kernel: Kernel,
  hooks: ResolverHooks = {},
): CapabilityResolver => {
  const visible = async (principal: Principal) => {
    const allowed = new Set((await kernel.describe(principal)).map((d) => d.id));
    const caps = (await store.capabilities()).filter((c) =>
      allowed.has(c.capability.descriptor.id),
    );
    const archived = await Promise.all(caps.map((c) => hooks.archived?.(c) ?? false));
    return caps.filter((_, i) => !archived[i]);
  };
  const withOptions = async (
    principal: Principal,
    compiled: CompiledCapability,
    entry: ModelEntry,
  ): Promise<ModelEntry> => {
    const documents = (await hooks.documents?.(compiled)) ?? [];
    if (documents.length) entry = { ...entry, documents };
    const media = (await hooks.media?.(compiled)) ?? [];
    if (media.length) entry = { ...entry, media };
    const files = (await hooks.files?.(compiled)) ?? [];
    if (files.length) entry = { ...entry, files };
    const searches = hooks.searches?.(principal, compiled) ?? [];
    if (searches.length) entry = { ...entry, searches };
    const fields = entry.inputFields;
    if (!fields?.some((f) => f.optionsFrom) || !hooks.fieldOptions) return entry;
    const lookup = hooks.fieldOptions;
    const resolved = await withFieldOptions(fields, (from) =>
      lookup(principal, compiled.service.tenant, from),
    );
    return { ...entry, inputFields: resolved, inputSchema: inputFieldsSchema(resolved) };
  };
  return {
    list: async (principal) => {
      const caps = await visible(principal);
      if (isBoundToServices(principal)) {
        const seen = new Set<string>();
        const ordered = caps.map((c) => {
          const key = `${c.service.tenant}/${c.service.id}`;
          const first = !seen.has(key);
          seen.add(key);
          return { c, first };
        });
        const entries = await Promise.all(
          ordered.map(async ({ c, first }) => {
            const reason = (await hooks.paused?.(c))
              ? ((await hooks.pauseReason?.(c)) ?? retiredModelMessage)
              : undefined;
            const status = reason ? { status: 'paused' as const, statusReason: reason } : {};
            const inChat = (await hooks.chat?.(c)) === true;
            const chat = first && inChat;
            const pickable = !reason && inChat && c.chat !== false;
            const own = {
              title: variantDisplayName(c),
              description: c.capability.descriptor.description,
              ...status,
            };
            const primary = await withOptions(principal, c, {
              ...entryOf(c, c.publicName),
              ...own,
              ...(chat ? { title: c.capability.descriptor.title, chat: true } : {}),
              ...(first ? { default: true } : {}),
              ...(pickable ? { pickable } : {}),
            });
            const aliases = await Promise.all(
              c.aliases.map((name) =>
                withOptions(principal, c, {
                  ...entryOf(c, name),
                  ...own,
                  default: false,
                }),
              ),
            );
            return { primary, aliases };
          }),
        );
        return [...entries.map((e) => e.primary), ...entries.flatMap((e) => e.aliases)];
      }
      const firstVariant = new Set(
        caps
          .filter(
            (c, i) =>
              caps.findIndex(
                (o) => o.service.tenant === c.service.tenant && o.service.id === c.service.id,
              ) === i,
          )
          .map((c) => c.capability.descriptor.id),
      );
      return (
        await Promise.all(
          caps.map(async (c) => {
            const reason = (await hooks.paused?.(c))
              ? ((await hooks.pauseReason?.(c)) ?? retiredModelMessage)
              : undefined;
            const status = reason ? { status: 'paused' as const, statusReason: reason } : {};
            const inChat = (await hooks.chat?.(c)) === true;
            const chat = firstVariant.has(c.capability.descriptor.id) && inChat;
            const batch = chat && (await hooks.batch?.(c)) === true;
            const pickable = !reason && inChat && c.chat !== false;
            return Promise.all(
              [c.publicName, ...c.aliases].map((name) =>
                withOptions(principal, c, {
                  ...entryOf(c, name),
                  ...status,
                  ...(firstVariant.has(c.capability.descriptor.id) && name === c.publicName
                    ? { default: true }
                    : {}),
                  ...(chat && name === c.publicName ? { chat: true } : {}),
                  ...(batch && name === c.publicName ? { batch: true } : {}),
                  ...(pickable && name === c.publicName ? { pickable } : {}),
                }),
              ),
            );
          }),
        )
      ).flat();
    },
    resolve: async (principal, name, options = {}) => {
      const found = await store.resolve(name);
      const compiled = found && !(await hooks.archived?.(found)) ? found : undefined;
      if (!compiled) {
        const agent = name.includes('__')
          ? name.slice(0, name.indexOf('__')).replace(/\./g, '/')
          : undefined;
        return agent
          ? { ok: false, code: 'agent_not_found', message: `Agent not found: ${agent}` }
          : { ok: false, code: 'model_not_found', message: `Model not found: ${name}` };
      }
      const reachable = await visible(principal);
      const allowed = reachable.some(
        (c) => c.capability.descriptor.id === compiled.capability.descriptor.id,
      );
      const agent = agentOf(name);
      if (!allowed && isBoundToServices(principal))
        return {
          ok: false,
          code: 'agent_not_authorized',
          message: t('services.boundOutside', {
            service: [...new Set(reachable.map((c) => c.service.id))].join(', '),
            name,
          }),
        };
      if (!allowed)
        return (agent &&
          reachable.some((c) => [c.publicName, ...c.aliases].some((n) => agentOf(n) === agent))) ||
          !keyReachesMode(principal, capabilityModes(compiled.capability.descriptor.id, [name]))
          ? { ok: false, code: 'mode_not_authorized', message: `API key cannot use mode: ${name}` }
          : { ok: false, code: 'agent_not_authorized', message: `not authorized for ${name}` };
      const environment = await hooks.environment?.(
        principal,
        compiled,
        options.environment,
        options.version,
      );
      if (environment && !environment.ok) return environment;
      const wanted = options.version ?? (environment?.ok ? environment.version : undefined);
      const chosen =
        wanted === undefined || wanted === compiled.service.version
          ? compiled
          : await hooks.pin?.(compiled, wanted);
      if (!chosen)
        return {
          ok: false,
          code: 'version_not_found',
          message: t('services.environmentNoVersion', { version: wanted ?? '' }),
        };
      if (principal.kind === 'guest' && (await hooks.unfitForGuests?.(chosen)))
        return { ok: false, code: 'agent_not_authorized', message: t('services.notForGuests') };
      if (await hooks.paused?.(chosen))
        return {
          ok: false,
          code: 'service_paused',
          message: (await hooks.pausedByTenant?.(chosen)) ?? retiredModelMessage,
        };
      return {
        ok: true,
        entry: await withOptions(principal, chosen, {
          ...entryOf(chosen, name),
          version: chosen.service.version,
          ...(environment?.ok && environment.name ? { environment: environment.name } : {}),
          ...(hooks.datasets ? { datasets: hooks.datasets(chosen) } : {}),
        }),
      };
    },
  };
};

export const resolvesTo = async (
  resolver: CapabilityResolver,
  principal: Principal,
  capability: string,
) => {
  const at = capability.lastIndexOf('@');
  const version = at > 0 ? Number(capability.slice(at + 1)) : NaN;
  const pinned = Number.isInteger(version) && version > 0;
  const name = pinned ? capability.slice(0, at) : capability;
  const resolved = await resolver.resolve(principal, name, pinned ? { version } : {});
  if (!resolved.ok) return false;
  const served = resolved.entry.capability;
  return served === name || served === `${name}@${resolved.entry.version}`;
};

export type OptionCache = Map<string, { at: number; options: Promise<FacetCount[]> }>;

export const facetOptions = (
  knowledge: KnowledgeRouter,
  cache: OptionCache,
  principal: Principal,
  tenant: string,
  from: { dataset: string; facet: string },
): Promise<FacetCount[]> => {
  const key = `${tenant}|${from.dataset}|${from.facet}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.options;
  const options = (async () => {
    const port = knowledge.open(
      { kind: 'dataset', id: from.dataset, tenant },
      {
        tenant,
        principal,
        task: `input-options-${crypto.randomUUID()}`,
        signal: AbortSignal.timeout(5_000),
        meter: async () => undefined,
      },
    );
    return ((await port.facets([from.facet]))[from.facet] ?? []).map((v) => ({
      value: String(v.value),
      count: v.count,
    }));
  })();
  const entry = { at: Date.now(), options };
  cache.set(key, entry);
  options.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return options;
};

const datasetFilters = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  id: string,
): Record<string, FieldFilter> | undefined => {
  try {
    return knowledge
      .open(
        { kind: 'dataset', id, tenant: principal.tenant ?? '' },
        {
          tenant: principal.tenant ?? '',
          principal,
          task: `ask-filters-${crypto.randomUUID()}`,
          signal: AbortSignal.timeout(5_000),
          meter: async () => undefined,
        },
      )
      .info().filters;
  } catch {
    return undefined;
  }
};

const declaredFilterFields = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  datasets: string[],
): Set<string> | undefined => {
  const ids = [...new Set(datasets.map((d) => knowledge.resolve(d) ?? d))];
  const fields = new Set<string>();
  for (const id of ids) {
    const filters = datasetFilters(knowledge, principal, id);
    if (!filters) return undefined;
    for (const field of Object.keys(filters)) fields.add(field);
  }
  return fields;
};

export const serviceDatasets = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  compiled: CompiledCapability,
): ServiceDataset[] => {
  const known = knowledge.datasets();
  const ids = new Set(
    compiled.capability.grants.flatMap((g) =>
      g.port === 'knowledge' ? [knowledge.resolve(g.ref.id) ?? g.ref.id] : [],
    ),
  );
  return [...ids].flatMap((id) => {
    const filters = known.has(id) ? datasetFilters(knowledge, principal, id) : undefined;
    if (!filters) return [];
    const slash = id.lastIndexOf('/');
    const key = id.slice(slash + 1);
    const valueTypes = known.get(id)?.valueTypes ?? {};
    return [
      {
        id: key,
        tenant: slash > 0 ? id.slice(0, slash) : compiled.service.tenant,
        datasetConfigKey: key,
        filters: Object.entries(filters).map(([field, kind]) => ({
          field,
          kinds: kindsOf(kind),
          valueType: valueTypes[field] ?? 'string',
        })),
      },
    ];
  });
};

export const askFilterIssues = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  entry: ModelEntry,
  filters: unknown,
) => {
  const shape = filterMapErrors(filters);
  if (shape.length > 0) return shape.map((message) => ({ path: 'filters', message }));
  const declared = declaredFilterFields(knowledge, principal, entry.datasets ?? []);
  if (!declared) return [];
  if (declared.size === 0) return [{ path: 'filters', message: t('adapterErrors.noFilterFields') }];
  return (filters as { fields: { field: string }[] }).fields.flatMap((spec, i) =>
    declared.has(spec.field)
      ? []
      : [
          {
            path: `filters.fields[${i}].field`,
            message: t('adapterErrors.unknownFilterField', {
              field: spec.field,
              declared: [...declared].sort().join(', '),
            }),
          },
        ],
  );
};
