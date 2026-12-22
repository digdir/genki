import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal, Ref } from '@genai/contracts';
import { INTERNAL_GRANT_PREFIX } from '@genai/identity';
import type { PortContext } from '@genai/kernel';
import { KnowledgeRouter, type DatasetEmbedding, type KnowledgePort } from '@genai/port-knowledge';

export const portContexts = new AsyncLocalStorage<PortContext>();

export const withinContext = (port: KnowledgePort, ctx: PortContext): KnowledgePort => {
  const within =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    (...args: A) =>
      portContexts.run(ctx, () => run(...args));
  // Every method by name: one the port gains does not compile until it is forwarded here.
  const forwarded: { [K in keyof Required<KnowledgePort>]: KnowledgePort[K] | undefined } = {
    info: () => port.info(),
    search: within((request) => port.search(request)),
    searchMany: within((requests) => port.searchMany(requests)),
    fetch: within((ids) => port.fetch(ids)),
    range: within((document, from, to) => port.range(document, from, to)),
    facets: within((fields, filters) => port.facets(fields, filters)),
    parts: port.parts && within(port.parts.bind(port)),
    documentParts: port.documentParts && within(port.documentParts.bind(port)),
    documents: port.documents && within(port.documents.bind(port)),
    resolveCitations: port.resolveCitations && within(port.resolveCitations.bind(port)),
    conversionState: port.conversionState && within(port.conversionState.bind(port)),
    export: port.export,
  };
  return Object.fromEntries(
    Object.entries(forwarded).filter(([, method]) => method !== undefined),
  ) as unknown as KnowledgePort;
};

/** A generation a run reads in place of the active one, with its embedding (ADR 0042). */
export interface GenerationRead {
  dataset: string;
  /** The endpoint the generation is on, such as an engine switch's; the dataset's own when left out. */
  endpoint?: string;
  generation: string;
  embedding?: DatasetEmbedding;
  options?: Record<string, unknown>;
}

const generationReadPrefix = `${INTERNAL_GRANT_PREFIX}read-generation:`;

/** Grants reading a generation; tokens and API keys never carry `grant:` scopes. */
export const withGenerationRead = (principal: Principal, read: GenerationRead): Principal => ({
  ...principal,
  scopes: [
    ...(principal.scopes ?? []),
    `${generationReadPrefix}${Buffer.from(JSON.stringify(read)).toString('base64url')}`,
  ],
});

const isRead = (value: unknown): value is GenerationRead => {
  const read = value as Partial<GenerationRead> | null;
  return (
    typeof read === 'object' &&
    read !== null &&
    typeof read.dataset === 'string' &&
    typeof read.generation === 'string' &&
    read.generation.length > 0
  );
};

/** The generations a principal's grants name, in the order granted; a malformed grant names none. */
export const generationReadsOf = (principal: Principal): GenerationRead[] =>
  (principal.scopes ?? []).flatMap((scope) => {
    if (!scope.startsWith(generationReadPrefix)) return [];
    try {
      const read: unknown = JSON.parse(
        Buffer.from(scope.slice(generationReadPrefix.length), 'base64url').toString(),
      );
      return isRead(read) ? [read] : [];
    } catch {
      return [];
    }
  });

export class ContextualKnowledgeRouter extends KnowledgeRouter {
  override open(ref: Ref, ctx: PortContext): KnowledgePort {
    const id = this.resolve(ref.id) ?? ref.id;
    const read = generationReadsOf(ctx.principal).find((r) => r.dataset === id);
    const endpoint =
      read && (read.endpoint ?? this.datasetConfigs().find((d) => d.config.id === id)?.endpoint);
    if (read && endpoint)
      return this.openAt(ref, endpoint, ctx, {
        generation: read.generation,
        ...(read.embedding ? { embedding: read.embedding } : {}),
        ...(read.options ? { datasetOptions: read.options } : {}),
      });
    return withinContext(super.open(ref, ctx), ctx);
  }

  override openAt(
    ref: Ref,
    endpointId: string,
    ctx: PortContext,
    overrides?: Parameters<KnowledgeRouter['openAt']>[3],
  ): KnowledgePort {
    return withinContext(super.openAt(ref, endpointId, ctx, overrides), ctx);
  }
}

type RawCatalog = {
  endpoints?: Record<string, { engine?: string; options?: { connection?: unknown } }>;
  datasets?: { id?: string; endpoint?: string }[];
};

const withoutEndpoints = (
  catalog: unknown,
  drop: (endpoint: { engine?: string; options?: { connection?: unknown } }) => boolean,
  warning: string,
  warn?: (message: string) => void,
) => {
  const raw = (catalog ?? {}) as RawCatalog;
  const dropped = Object.entries(raw.endpoints ?? {})
    .filter(([, e]) => drop(e))
    .map(([name]) => name);
  if (dropped.length === 0) return catalog;
  warn?.(`${warning}: ${dropped.join(', ')}`);
  return {
    ...raw,
    endpoints: Object.fromEntries(
      Object.entries(raw.endpoints ?? {}).filter(([name]) => !dropped.includes(name)),
    ),
    datasets: (raw.datasets ?? []).filter((d) => !dropped.includes(String(d.endpoint))),
  };
};

/** Every pgvector endpoint is on the knowledge server: `connection` takes only `knowledge` (issue 151). */
export const onKnowledgeServer = (endpoint: { engine?: unknown } | undefined) =>
  endpoint?.engine === 'pgvector';

export const knowledgeServerEndpoints = (catalog: unknown) =>
  Object.entries((catalog as RawCatalog | undefined)?.endpoints ?? {})
    .filter(([, e]) => onKnowledgeServer(e))
    .map(([name]) => name);

export const withoutKnowledgeServer = (catalog: unknown, warn?: (message: string) => void) =>
  withoutEndpoints(
    catalog,
    (e) => onKnowledgeServer(e),
    'knowledge endpoints skipped, no knowledge server is configured',
    warn,
  );

export const routerCatalog = (catalog: unknown) => {
  const raw = (catalog ?? {}) as { endpoints?: Record<string, Record<string, unknown>> };
  return {
    ...raw,
    endpoints: Object.fromEntries(
      Object.entries(raw.endpoints ?? {}).map(([name, e]) => [
        name,
        Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'sharing')),
      ]),
    ),
  };
};

export const databaseHosts = (env: Record<string, string | undefined>): string[] =>
  [
    env.DATABASE_URL,
    env.DATABASE_RUNTIME_URL,
    env.PGHOST,
    env.KNOWLEDGE_DATABASE_URL,
    env.KNOWLEDGE_PGHOST,
    env.KNOWLEDGE_READ_PGHOST,
  ].flatMap((value) => {
    if (!value) return [];
    if (!value.includes('://')) return [value];
    try {
      return [new URL(value).hostname.replace(/^\[|\]$/g, '')];
    } catch {
      return [];
    }
  });

/** Knowledge endpoints saved through the API, which the catalog registry skips when they fail its checks. */
export const savedKnowledgeCatalog = (
  entries: { id: string; spec: unknown; deleted?: boolean }[],
) => ({
  endpoints: Object.fromEntries(entries.filter((e) => !e.deleted).map((e) => [e.id, e.spec])),
  datasets: [],
});
