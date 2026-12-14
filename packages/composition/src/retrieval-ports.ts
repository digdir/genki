import type { Input, Ref } from '@genai/contracts';
import type { InvocationContext, Strategy } from '@genai/kernel';
import { combineKnowledge, type KnowledgePort } from '@genai/port-knowledge';
import type { ModelPort } from '@genai/port-model';
import type { RerankPort } from '@genai/port-rerank';
import { fromFilterMap } from '@genai/retrieval';
import { takesConversationFiles } from '@genai/definitions';
import {
  conversationKnowledge,
  conversationSource,
  type ConversationFileDeps,
} from './conversation-files.js';
import { keptKnowledge, keptSource, searchesKept, type KeptSearchDeps } from './kept-search.js';

interface KnowledgeConfig {
  datasets?: { dataset: string }[];
  filters?: { fields?: unknown[] };
  reranker?: string;
  retrieval?: unknown;
  planner?: unknown;
}

export interface RuntimeConfig {
  model?: { primary?: string; tenant?: string; roles?: { planner?: string } };
  knowledge?: KnowledgeConfig;
  uploads?: { kept?: boolean; projectDocuments?: boolean; conversation?: boolean };
}

export const hasDataset = (config: RuntimeConfig) => (config.knowledge?.datasets ?? []).length > 0;

/** The service searches something: its datasets, or each person's own kept documents (ADR 0077). */
export const searchesAnything = (config: RuntimeConfig) =>
  hasDataset(config) || searchesKept(config);

/**
 * True when the ports searched only conversation files and found none: a service that takes files
 * but has no dataset searches nothing until a file of its conversation is too big (#1170).
 */
export const nothingToSearch = (config: RuntimeConfig, ports: { sources: object }) =>
  !searchesAnything(config) && Object.keys(ports.sources).length === 0;

/** What a service with kept documents and no dataset searches when the caller has none it may read. */
const nothing: KnowledgePort = {
  info: () => ({ id: keptSource, residency: 'norway', filters: {}, profiles: ['content'] }),
  search: async () => ({ hits: [], found: 0 }),
  searchMany: async (requests) => requests.map(() => ({ hits: [], found: 0 })),
  fetch: async () => [],
  range: async () => [],
  facets: async () => ({}),
};

export const openRetrievalPorts = async (
  ctx: InvocationContext,
  config: RuntimeConfig,
  request: { overrides?: Record<string, unknown> } = {},
  kept?: KeptSearchDeps,
  conversationFiles?: ConversationFileDeps,
) => {
  const tenant = config.model?.tenant;
  const scoped = (kind: string, id: string): Ref => ({ kind, id, ...(tenant ? { tenant } : {}) });
  const datasets = [...new Set((config.knowledge?.datasets ?? []).map((d) => d.dataset))];
  if (datasets.length === 0 && !searchesKept(config) && !takesConversationFiles(config))
    throw new Error('the service has no dataset to search');
  const own = await keptKnowledge(ctx, config, kept);
  const attached = await conversationKnowledge(ctx, config, conversationFiles);
  const sources: Record<string, KnowledgePort> = Object.fromEntries(
    await Promise.all(
      datasets.map(
        async (d) => [d, await ctx.use<KnowledgePort>('knowledge', scoped('dataset', d))] as const,
      ),
    ),
  );
  // The person's own documents are searched beside the service's datasets, under their own name.
  // A dataset that happens to have the same id keeps it: the kept documents are then not searched.
  if (own && !(keptSource in sources)) sources[keptSource] = own;
  // The conversation's own files too big for the prompt, likewise (#1170).
  if (attached && !(conversationSource in sources)) sources[conversationSource] = attached;
  const knowledge = Object.keys(sources).length > 0 ? combineKnowledge(sources) : nothing;
  const rerank = config.knowledge?.reranker
    ? await ctx.use<RerankPort>('rerank', scoped('reranker', config.knowledge.reranker))
    : undefined;
  const plannerModel = config.model?.roles?.planner ?? config.model?.primary;
  const model = plannerModel
    ? await ctx.use<ModelPort>('model', scoped('model', plannerModel))
    : undefined;
  return {
    knowledge,
    sources,
    // With one dataset, the combined port tags no hit, so the retrieval names it on each.
    ...(datasets.length === 1 ? { dataset: datasets[0] } : {}),
    ...(rerank ? { rerank } : {}),
    ...(model ? { model } : {}),
    config: config.knowledge?.retrieval ?? {},
    ...(config.knowledge?.planner ? { planner: config.knowledge.planner } : {}),
    ...optionalFilters(
      fromFilterMap(withFixedFields(request.overrides?.['retrieve-filter-by'], config)),
    ),
  };
};

const optionalFilters = (filters: ReturnType<typeof fromFilterMap>) => (filters ? { filters } : {});

const fieldsOf = (map: unknown): unknown[] => {
  const fields = (map as { fields?: unknown } | undefined)?.fields;
  return Array.isArray(fields) ? fields : [];
};

const withFixedFields = (map: unknown, config: unknown): unknown => {
  const fixed = fieldsOf((config as RuntimeConfig | undefined)?.knowledge?.filters);
  const caller = fieldsOf(map);
  // A nested strategy (a step flow's agent) is wrapped too; add each fixed field once.
  const present = new Set(caller.map((f) => JSON.stringify(f)));
  const added = fixed.filter((f) => !present.has(JSON.stringify(f)));
  return added.length === 0 ? map : { fields: [...added, ...caller] };
};

/** Adds a variant's fixed filter to the caller's, so a caller can narrow it but never widen it. */
export const withFixedFilters = (input: Input, config: unknown): Input => {
  const data = (input.data && typeof input.data === 'object' ? input.data : {}) as Record<
    string,
    unknown
  >;
  const overrides = (
    data.overrides && typeof data.overrides === 'object' ? data.overrides : {}
  ) as Record<string, unknown>;
  const map = overrides['retrieve-filter-by'];
  const merged = withFixedFields(map, config);
  if (merged === map) return input;
  return {
    ...input,
    data: { ...data, overrides: { ...overrides, 'retrieve-filter-by': merged } },
  };
};

export const usingRetrievalPorts = <C>(strategy: Strategy<C>): Strategy<C> => ({
  ...strategy,
  requires: {
    ...strategy.requires,
    ports: [...new Set([...strategy.requires.ports, 'model', 'knowledge', 'rerank'])],
  },
  run: (ctx, input, config) => strategy.run(ctx, withFixedFilters(input, config), config),
});
