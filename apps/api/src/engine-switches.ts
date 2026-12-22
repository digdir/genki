import type { Principal, Ref } from '@genai/contracts';
import {
  compareRetrieval,
  retrievalCases,
  type RetrievalCase,
  type RetrievalComparison,
  type RetrievalRun,
} from '@genai/eval';
import {
  copyOwner,
  embedIndexDocument,
  isPartsStrategy,
  knowledgeSourceRefusal,
  pipelineSpec,
  type PipelineSpec,
} from '@genai/ingest';
import { onKnowledgeServer } from '@genai/composition';
import { residencyAllows, type PortContext } from '@genai/kernel';
import {
  KnowledgeError,
  type DatasetEmbedding,
  type DatasetOverrides,
  type Hit,
  type IndexDocument,
  type IndexWriterRoute,
  type IndexWriterRouter,
  type KnowledgePort,
  type Residency,
} from '@genai/port-knowledge';
import type { Context } from 'hono';
import { AdminRefused, engineSwitchPublisher, refusedBy, routeOnlyActions } from './admin.js';
import type { CatalogItem } from './catalog-registry.js';
import { appendVersion, platformScope, type ConfigEntry } from './config-store.js';
import { indexIngestionBackend } from './index-ingestion.js';
import type { Execution, Pipeline } from './ingestion.js';
import {
  engineOf,
  problem,
  runsAtOf,
  searchExtras,
  summarizeCapabilities,
  type CapabilitySummary,
  type SearchModuleExtras,
} from './knowledge-endpoints.js';
import type { MountDeps, ModuleDeps, PlatformModule } from './platform-modules.js';
import { enterTenant } from './access.js';
import { t, translateRunError, translatorFor } from './i18n/index.js';
import { changeReasonOf, isReasonLongEnough, minimumReasonLength, reasonTooShort } from './http.js';

export const switchStates = [
  'running',
  'failed',
  'comparing',
  'ready',
  'activating',
  'active',
  'rolled_back',
  'cancelled',
] as const;
export type SwitchState = (typeof switchStates)[number];
export type SwitchMethod = 'copy' | 'reingest';

const openStates: SwitchState[] = ['running', 'failed', 'comparing', 'ready', 'activating'];
/** A switch into or out of the knowledge database holds its dataset's other runs while its own are open. */
const holdingStates: SwitchState[] = ['running', 'activating'];
const jobStates: SwitchState[] = ['running', 'comparing'];

export interface Range {
  min: number;
  max: number;
}

export interface MethodEstimate {
  available: boolean;
  reason?: string;
  costNok: Range;
  durationMinutes: Range;
}

export interface SwitchEstimate {
  dataset: string;
  from: string;
  to: string;
  estimate: true;
  /** For a copy, also the chunks and tokens scaled from the first documents the export hands over. */
  basis: { documents: number; counted: boolean; chunks?: number; tokens?: number };
  method?: SwitchMethod;
  copy: MethodEstimate;
  reingest: MethodEstimate;
  /** The embedding models the platform serves, for a switch of a dataset that has none. */
  embeddings?: { model: string; dimensions: number }[];
}

export interface SwitchProgress {
  percent: number;
  documents: number;
  total?: number;
  /** Listed documents the generation already held, so the run sent them no job (issue 592). */
  already?: number;
}

export interface SwitchDecision {
  action: 'activate' | 'rollback' | 'cancel';
  by: string;
  at: string;
  reason: string;
}

export interface GenerationCleanup {
  endpoint: string;
  generation: string;
  dropped?: string;
  failed?: string;
  /** When a `knowledge.drop` job was sent for it; the worker drops it (ADR 0025). */
  sent?: string;
}

export interface EngineSwitchSpec {
  dataset: string;
  from: string;
  to: string;
  method: SwitchMethod;
  state: SwitchState;
  reason?: string;
  embedding?: DatasetEmbedding;
  options?: Record<string, unknown>;
  /** A rebuild's chunking, saved on the pipelines when it is activated (issue 1237). */
  chunking?: PipelineSpec['chunking'];
  /** A rebuild: each pipeline's chunking when it started, which rolling back saves again. */
  replacedChunking?: { pipeline: string; chunking: PipelineSpec['chunking'] }[];
  estimate: { costNok: Range; durationMinutes: Range };
  progress: SwitchProgress;
  attempt: number;
  generation: string;
  startedAt: string;
  startedBy: string;
  updatedAt: string;
  heartbeatAt?: string;
  error?: { message: string; percent: number };
  comparison?: RetrievalComparison;
  comparisonNote?: string;
  datasetVersion: number;
  previous?: {
    endpoint: string;
    keptUntil: string;
    catalogVersion: number;
    spec: Record<string, unknown>;
    expired?: boolean;
  };
  activatedVersion?: number;
  decisions: SwitchDecision[];
  cleanup: GenerationCleanup[];
  modelsAdmitted?: boolean;
  /** Into the knowledge database: the ingestion runs it follows now, for its fill or its refresh. */
  runs?: string[];
  /** Into the knowledge database: its fill has ended, so a retry compares again. */
  filled?: boolean;
  /** Documents of its fill whose jobs ended as dead letters; the refresh writes them again. */
  failedDocuments?: number;
  /** A copy into the knowledge database: how its documents are named, and the ones it copies (#366). */
  copy?: { ids?: 'kudos'; documents?: string[] };
  /** A copy's documents once its fill has ended: copied, skipped by reason and failed. */
  copied?: CopyCounts;
  /** Fill runs a retry left behind, so a copy's counts keep what they wrote. */
  earlierRuns?: string[];
}

export interface EngineSwitchView {
  id: string;
  sid: string;
  version: number;
  dataset: string;
  from: string;
  to: string;
  method: SwitchMethod;
  state: SwitchState;
  reason?: string;
  embedding?: DatasetEmbedding;
  /** A rebuild on the dataset's own endpoint: the chunking its new generation is filled with. */
  chunking?: PipelineSpec['chunking'];
  estimate: { costNok: Range; durationMinutes: Range };
  progress: SwitchProgress;
  attempt: number;
  startedAt: string;
  startedBy: string;
  updatedAt: string;
  error?: { message: string; percent: number };
  comparison?: RetrievalComparison;
  comparisonNote?: string;
  generation: string;
  failedDocuments?: number;
  /** A copy's documents: copied, skipped by reason and failed (#366). */
  copy?: CopyCounts;
  /** A copy of named documents: how many it names; it compares but is never activated. */
  subset?: number;
  minimumReasonLength: number;
  previousKeptUntil?: string;
  canRollback: boolean;
  decision?: SwitchDecision;
  /** In lockdown, when the first of its open runs' admission runs out (ADR 0033). */
  admissionRunsOutAt?: string;
}

export interface CopyCounts {
  copied: number;
  skipped: Record<string, number>;
  failed: number;
}

/** Equal counts in any key order, since a spec read back from jsonb has its keys reordered. */
const sameCopyCounts = (a?: CopyCounts, b?: CopyCounts) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.copied === b.copied &&
    a.failed === b.failed &&
    Object.keys(a.skipped).length === Object.keys(b.skipped).length &&
    Object.entries(a.skipped).every(([reason, n]) => b.skipped[reason] === n));

export interface ServiceUse {
  tenant: string;
  id: string;
  name: string;
}

export interface DatasetEngineView {
  dataset: string;
  endpoint: string;
  engine: string;
  title: string;
  tech?: string;
  builtin: boolean;
  runsAt: string;
  dataLocation?: Residency;
  embedding: DatasetEmbedding | null;
  capabilities: CapabilitySummary;
  latencyMs?: number;
  usedBy: ServiceUse[];
  canSwitch: boolean;
  retentionDays: number;
  activeSwitch?: EngineSwitchView;
  previous?: { endpoint: string; title: string; keptUntil: string; switch: string };
}

export interface EngineSwitchesModule extends PlatformModule {
  sweep(): Promise<{ ran: boolean; stalled: number; dropped: number; expired: number }>;
  /** Follows the runs of switches into the knowledge database; the minute timer calls it. */
  follow(): Promise<void>;
}

export interface EngineSwitchOptions extends SearchModuleExtras {
  sweepIntervalMs?: number;
  heartbeatMs?: number;
  staleAfterMs?: number;
}

const kind = 'engine-switch';
const leaseKind = 'engine-switch-lease';
const stalledMessage = 'Overføringen stoppet. Start den på nytt.';
const systemActor = 'platform:engine-switch';

export const engineSwitchActions = [
  'platform.engine-switch.start',
  'platform.engine-switch.retry',
  'platform.engine-switch.cancel',
  'platform.engine-switch.activate',
  'platform.engine-switch.readmit',
] as const;

class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
    readonly path = 'to',
    readonly detail?: string,
  ) {
    super(message);
  }
}

class Stopped extends Error {}

type Guard = (
  c: Context,
  right?: 'manage-datasets',
) => Promise<{ response: Response } | { principal: Principal; tenant: string }>;

const actor = (p: Principal) => `${p.kind}:${p.issuer}:${p.subject}`;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const shortOf = (scope: string, id: string) =>
  id.startsWith(`${scope}/`) ? id.slice(scope.length + 1) : id;

const range = (value: number, unit: number): Range => ({
  min: Math.max(unit, Math.round((value * 0.8) / unit) * unit),
  max: Math.max(unit, Math.ceil((value * 1.3) / unit) * unit),
});

const chunksPerDocument = 8;
/** Characters per token for Norwegian text, for a copy's estimate. */
const charactersPerToken = 3.5;
/** The documents a copy's estimate reads to scale chunks and characters to the dataset. */
const estimateSample = 100;
const maxCopyDocuments = 1000;
const copiedChunksPerMinute = 80;
const tokensPerChunk = 300;
const defaultEmbeddingNokPerThousand = 0.0013;
const defaultModelPrice = { inputPerThousand: 0.025, outputPerThousand: 0.1 };

/** A hit's pages, which an engine with pages keeps in its fields, so a comparison holds it to them. */
const pagesOf = (hit: Hit) => {
  const { page, pageEnd } = (hit.fields as Record<string, unknown> | undefined) ?? {};
  return {
    ...(typeof page === 'number' ? { page } : {}),
    ...(typeof pageEnd === 'number' ? { pageEnd } : {}),
  };
};

const hasVectors = (doc: IndexDocument, dimensions: number) =>
  [...doc.chunks, ...doc.phrases].every((t) => t.vector?.length === dimensions);

const countOf = async (items: AsyncIterable<unknown>, cap: number) => {
  const iterator = items[Symbol.asyncIterator]();
  let count = 0;
  while (count < cap && !(await iterator.next()).done) count++;
  await iterator.return?.();
  return count;
};

const withoutVectors = (doc: IndexDocument): IndexDocument => ({
  ...doc,
  chunks: doc.chunks.map(({ vector: _vector, ...rest }) => rest),
  phrases: doc.phrases.map(({ vector: _vector, ...rest }) => rest),
});

export const createEngineSwitchesModule =
  (options: EngineSwitchOptions = {}) =>
  (deps: ModuleDeps): EngineSwitchesModule => {
    const extras = searchExtras(deps, options);
    const now = () => extras.now?.() ?? new Date();
    const store = deps.configEntries;
    const catalog = deps.catalog;
    const instance = crypto.randomUUID();
    const heartbeatMs = options.heartbeatMs ?? 30_000;
    const staleAfterMs = options.staleAfterMs ?? 2 * 60_000;
    const jobs = new Map<string, AbortController>();
    const probes = new Map<string, { at: number; ms?: number }>();
    let mounted: MountDeps | undefined;

    const systemPrincipal = (tenant: string): Principal => ({
      kind: 'agency-system',
      issuer: 'platform',
      subject: 'engine-switch',
      tenant,
    });
    const tenantOf = (scope: string) => (scope === platformScope ? deps.platformTenant : scope);
    const contextFor = (scope: string, task: string, signal: AbortSignal): PortContext => ({
      tenant: tenantOf(scope),
      principal: systemPrincipal(tenantOf(scope)),
      task,
      signal,
      meter: async () => undefined,
    });

    const retentionDays = (scope: string) => {
      const effective = deps.settings.effective(tenantOf(scope)) as Record<
        string,
        { value?: unknown }
      >;
      const days = effective['knowledge.switchRetentionDays']?.value;
      return typeof days === 'number' && days > 0 ? days : 14;
    };

    const endpointFor = (tenant: string, ref: string) =>
      catalog
        .visibleTo(tenant)
        .find(
          (i) =>
            i.kind === 'knowledge-endpoint' &&
            (i.id === catalog.qualify(tenant, ref) || i.id === ref),
        );

    /**
     * Whether a switch can go back to its previous endpoint: it is still in the catalog (platform-pg
     * went with issue 151) and still shared with the dataset's organisation.
     */
    const previousExists = (scope: string, from: string) => Boolean(endpointFor(scope, from));

    const ownDataset = (tenant: string, id: string) => {
      const item = catalog.get('dataset', catalog.qualify(tenant, id));
      return item?.scope === tenant ? item : undefined;
    };
    const visibleDataset = (tenant: string, id: string) =>
      catalog
        .visibleTo(tenant)
        .find((i) => i.kind === 'dataset' && (i.id === id || i.id === catalog.qualify(tenant, id)));

    const overridesOf = (
      spec: Pick<EngineSwitchSpec, 'embedding' | 'options'>,
    ): DatasetOverrides => ({
      ...(spec.embedding ? { embedding: spec.embedding } : {}),
      ...(spec.options ? { datasetOptions: spec.options } : {}),
    });

    const sourceEngine = (item: CatalogItem) =>
      catalog.get('knowledge-endpoint', String(item.spec.endpoint))?.spec.engine;
    /** A switch into the knowledge database fills its generation through ingestion runs (ADR 0025). */
    const onKnowledge = (endpoint: string) =>
      onKnowledgeServer(catalog.get('knowledge-endpoint', endpoint)?.spec);
    const intoKnowledge = (spec: Pick<EngineSwitchSpec, 'to'>) => onKnowledge(spec.to);
    const sameRun = (a: EngineSwitchSpec, b: EngineSwitchSpec) =>
      a.generation === b.generation && a.attempt === b.attempt;

    /** What a dataset on the knowledge database does not take yet (#139), as the switch's reason. */
    const knowledgeProblem = async (tenant: string, item: CatalogItem) => {
      const pipelines = await deps.ingestion.list(tenant, item.id);
      if (pipelines.length > 1)
        return t('operations.switchKnowledgeOnePipeline', {
          pipelines: pipelines.map((p) => p.id).join(', '),
        });
      for (const pipeline of pipelines) {
        const source = knowledgeSourceRefusal(pipeline.spec.source.kind);
        if (source) return source;
        if (pipeline.spec.phrases)
          return t('operations.switchKnowledgePhrases', { pipeline: pipeline.id });
      }
      return undefined;
    };

    /**
     * What keeps a pipeline from filling a dataset off the knowledge database: a parts chunking reads
     * conversion parts only it stores (issue 635), and a cellar source fills only it (issue 1376).
     */
    const offKnowledgeProblem = (pipelines: { id: string; spec: PipelineSpec }[]) => {
      const parts = pipelines.find((p) => isPartsStrategy(p.spec.chunking.strategy));
      if (parts) return t('operations.switchPartsPipeline', { pipeline: parts.id });
      // A cellar source fills only a dataset on the knowledge database (issue 1376).
      const cellar = pipelines.find((p) => p.spec.source.kind === 'cellar');
      if (cellar) return t('operations.switchCellarPipeline', { pipeline: cellar.id });
      // So does a stortinget source (issue 1322).
      const stortinget = pipelines.find((p) => p.spec.source.kind === 'stortinget');
      return stortinget
        ? t('operations.switchStortingetPipeline', { pipeline: stortinget.id })
        : undefined;
    };

    const exporterOf = (item: CatalogItem, signal: AbortSignal) => {
      try {
        return deps.knowledge.open(
          { kind: 'dataset', id: item.id, tenant: tenantOf(item.scope) },
          contextFor(item.scope, `engine-switch:${item.id}`, signal),
        ).export;
      } catch {
        return undefined;
      }
    };

    const sourceDocuments = (
      item: CatalogItem,
      signal: AbortSignal,
    ): AsyncIterable<IndexDocument> => {
      const exporter = exporterOf(item, signal);
      if (exporter) return exporter.documents();
      const route = deps.writers.open(item.id, { signal });
      if (!route.writer.read)
        throw new KnowledgeError('unsupported', `${route.engine} cannot hand over its documents`);
      return route.writer.read(route.dataset);
    };

    const readable = (item: CatalogItem) => {
      if (exporterOf(item, AbortSignal.timeout(1000))) return true;
      try {
        return Boolean(
          deps.writers.open(item.id, { signal: AbortSignal.timeout(1000) }).writer.read,
        );
      } catch {
        return false;
      }
    };

    /** The embedding models a dataset may be embedded with: none wider than its residency. */
    const modelsFor = (item: CatalogItem) => {
      const residency = item.spec.residency as Residency | undefined;
      return (extras.embedders?.models?.() ?? []).filter(
        (m) => !residency || !m.residency || residencyAllows(residency, m.residency),
      );
    };
    const modelAllowed = (item: CatalogItem, model: string) => {
      const known = extras.embedders?.models?.().find((m) => m.model === model);
      return !known || modelsFor(item).some((m) => m.model === model);
    };

    /** A copy into the knowledge database reads each document again in its index job (#366). */
    const copyable = (item: CatalogItem) => {
      const exporter = exporterOf(item, AbortSignal.timeout(1000));
      return Boolean(exporter?.list && exporter.document);
    };

    /** The first documents the export hands over: their chunks and characters, per document. */
    const sampleOf = async (item: CatalogItem) => {
      const exporter = exporterOf(item, AbortSignal.timeout(60_000));
      if (!exporter) return undefined;
      let documents = 0;
      let chunks = 0;
      let characters = 0;
      const iterator = exporter.documents()[Symbol.asyncIterator]();
      try {
        while (documents < estimateSample) {
          const next = await iterator.next();
          if (next.done) break;
          documents++;
          chunks += next.value.chunks.length;
          characters += next.value.chunks.reduce((n, c) => n + c.text.length, 0);
        }
      } finally {
        await iterator.return?.();
      }
      return documents === 0
        ? undefined
        : {
            chunksPerDocument: chunks / documents,
            charactersPerChunk: characters / Math.max(1, chunks),
          };
    };

    const exportedWithoutVectors = (item: CatalogItem) =>
      exporterOf(item, AbortSignal.timeout(1000))?.vectors === false;

    const countDocuments = async (item: CatalogItem, cap = 100_000) => {
      const signal = AbortSignal.timeout(60_000);
      const exporter = exporterOf(item, signal);
      if (exporter) return exporter.count(cap);
      return countOf(sourceDocuments(item, signal), cap);
    };

    interface Plan {
      target: CatalogItem;
      engine: string;
      embedding?: DatasetEmbedding;
      needsVectors: boolean;
      copyProblem?: string;
      reingestProblem?: string;
    }

    const planFor = async (
      tenant: string,
      item: CatalogItem,
      to: string,
      body: { embedding?: DatasetEmbedding; chunking?: PipelineSpec['chunking'] },
    ): Promise<Plan> => {
      if (!to) throw new Refusal(400, t('operations.switchChooseEngine'));
      const target = endpointFor(tenant, to);
      if (!target) throw new Refusal(404, t('operations.switchUnknownEngine', { to }));
      const own = target.id === item.spec.endpoint;
      // A rebuild stays on its own endpoint on the knowledge database (issue 1237).
      if (body.chunking && !(own && onKnowledge(target.id)))
        throw new Refusal(409, t('operations.switchChunkingOwnEngine'), 'to');
      if (own && !body.chunking) throw new Refusal(409, t('operations.switchSameEngine'));
      const engine = String(target.spec.engine);
      if (!deps.writers.engines().includes(engine))
        throw new Refusal(409, t('operations.switchCannotWrite'));
      // A built-in engine keeps one store: two pgvector endpoints share the knowledge server.
      if (!own && engine === sourceEngine(item) && engineOf(deps, engine)?.builtin)
        throw new Refusal(409, t('operations.switchSharedStorage'));
      const description = engineOf(deps, engine);
      const needsVectors = description?.writer?.needsVectors ?? false;
      const current = item.spec.embedding as DatasetEmbedding | undefined;
      const embedding = body.embedding ?? current;
      const missingModel =
        needsVectors && embedding && !extras.embedders?.has(embedding.model)
          ? t('operations.switchMissingModel', { model: embedding.model })
          : undefined;
      const knowledge = onKnowledge(target.id);
      const pipelines = (await deps.ingestion.list(tenant, item.id)).filter((p) => p.spec.enabled);
      // A parts pipeline reads parts only the knowledge database has: neither a copy nor a
      // re-ingestion off it leaves a dataset its pipeline can fill (issue 635).
      const parts = knowledge ? undefined : offKnowledgeProblem(pipelines);
      const copyProblem = body.chunking
        ? t('operations.switchChunkingByPipeline')
        : knowledge
          ? (missingModel ??
            (embedding && !modelAllowed(item, embedding.model)
              ? t('operations.switchModelResidency', { model: embedding.model })
              : undefined) ??
            (!embedding && extras.embedders?.models && modelsFor(item).length === 0
              ? t('operations.switchNoModelForResidency')
              : undefined) ??
            (!copyable(item) ? t('operations.switchKnowledgeCopyExport') : undefined))
          : (missingModel ??
            parts ??
            (current && embedding && current.model !== embedding.model
              ? t('operations.switchCopyNeedsSameModel', {
                  current: current.model,
                  wanted: embedding.model,
                })
              : !readable(item)
                ? t('operations.switchCannotRead')
                : undefined));
      const reingestProblem =
        missingModel ??
        (pipelines.length === 0
          ? t('operations.switchNoPipeline')
          : knowledge
            ? await knowledgeProblem(tenant, item)
            : parts);
      return {
        target,
        engine,
        ...(embedding ? { embedding } : {}),
        needsVectors,
        ...(copyProblem ? { copyProblem } : {}),
        ...(reingestProblem ? { reingestProblem } : {}),
      };
    };

    const estimateFor = async (
      tenant: string,
      item: CatalogItem,
      plan: Plan,
      model?: string,
    ): Promise<Omit<SwitchEstimate, 'method'>> => {
      const { documents, counted } = await countDocuments(item, 20_000).then(
        (found) => ({ documents: found, counted: true }),
        () => ({ documents: 1000, counted: false }),
      );
      const chunks = documents * chunksPerDocument;
      const priced = model ?? plan.embedding?.model;
      const embeddingPrice = priced
        ? (deps.prices[priced]?.inputPerThousand ?? defaultEmbeddingNokPerThousand)
        : 0;
      const sourceHasVectors = !exportedWithoutVectors(item) && Boolean(item.spec.embedding);
      const reembeds = plan.needsVectors && Boolean(priced) && !sourceHasVectors;
      const embedCost =
        plan.needsVectors && priced ? (chunks * tokensPerChunk * embeddingPrice) / 1000 : 0;
      // A copy into the knowledge database embeds the source's own chunks, scaled from a sample.
      const sample =
        onKnowledge(plan.target.id) && !plan.copyProblem
          ? await sampleOf(item).catch(() => undefined)
          : undefined;
      const copied = sample
        ? {
            chunks: Math.round(documents * sample.chunksPerDocument),
            tokens: Math.round(
              (documents * sample.chunksPerDocument * sample.charactersPerChunk) /
                charactersPerToken,
            ),
          }
        : undefined;
      const copyCost = copied ? (copied.tokens * embeddingPrice) / 1000 : reembeds ? embedCost : 0;
      // A copy into the knowledge database runs at about 80 chunks a minute (a local copy of
      // digdir/public-docs: 5,766 chunks in 73 minutes), bounded by its index jobs' embedding.
      const copyMinutes = copied
        ? 2 + copied.chunks / copiedChunksPerMinute
        : 2 + documents * (reembeds ? 0.01 : 0.002);
      const pipelines = (await deps.ingestion.list(tenant, item.id)).filter((p) => p.spec.enabled);
      const phraseCost = pipelines.reduce((sum, p) => {
        if (!p.spec.phrases) return sum;
        const price = deps.prices[p.spec.phrases.model] ?? defaultModelPrice;
        return (
          sum + (chunks * (1000 * price.inputPerThousand + 100 * price.outputPerThousand)) / 1000
        );
      }, 0);
      const parallelism = Math.max(1, ...pipelines.map((p) => p.spec.parallelism));
      const reingestMinutes =
        5 + (documents * 4 * Math.max(1, pipelines.length)) / parallelism / 60;
      const method = (
        problemText: string | undefined,
        cost: number,
        minutes: number,
      ): MethodEstimate => ({
        available: problemText === undefined,
        ...(problemText ? { reason: problemText } : {}),
        costNok: range(cost, 1),
        durationMinutes: range(minutes, 1),
      });
      return {
        dataset: item.id,
        from: String(item.spec.endpoint),
        to: plan.target.id,
        estimate: true,
        basis: { documents, counted, ...(copied ?? {}) },
        copy: method(plan.copyProblem, copyCost, copyMinutes),
        reingest: method(plan.reingestProblem, embedCost + phraseCost, reingestMinutes),
      };
    };

    const minimumReason = (spec: EngineSwitchSpec) =>
      spec.comparison?.verdict === 'worse' ? 20 : minimumReasonLength;

    const viewOf = (entry: ConfigEntry<unknown>): EngineSwitchView => {
      const spec = entry.spec as EngineSwitchSpec;
      const keptUntil = spec.previous?.keptUntil;
      const decision = spec.decisions.at(-1);
      return {
        id: entry.id,
        sid: entry.id.slice(entry.id.lastIndexOf(':') + 1),
        version: entry.version,
        dataset: spec.dataset,
        from: spec.from,
        to: spec.to,
        method: spec.method,
        state: spec.state,
        ...(spec.reason ? { reason: spec.reason } : {}),
        ...(spec.embedding ? { embedding: spec.embedding } : {}),
        ...(spec.chunking ? { chunking: spec.chunking } : {}),
        estimate: spec.estimate,
        progress: spec.progress,
        attempt: spec.attempt,
        startedAt: spec.startedAt,
        startedBy: spec.startedBy,
        updatedAt: spec.updatedAt,
        ...(spec.error ? { error: spec.error } : {}),
        ...(spec.comparison ? { comparison: spec.comparison } : {}),
        ...(spec.comparisonNote ? { comparisonNote: spec.comparisonNote } : {}),
        generation: spec.generation,
        ...(spec.failedDocuments ? { failedDocuments: spec.failedDocuments } : {}),
        ...(spec.copied ? { copy: spec.copied } : {}),
        ...(spec.copy?.documents ? { subset: spec.copy.documents.length } : {}),
        minimumReasonLength: minimumReason(spec),
        ...(keptUntil ? { previousKeptUntil: keptUntil } : {}),
        canRollback:
          spec.state === 'active' &&
          keptUntil !== undefined &&
          new Date(keptUntil).getTime() > now().getTime() &&
          previousExists(entry.scope, spec.from),
        ...(decision ? { decision } : {}),
      };
    };

    /** The switch's open runs, as the API shows them: in lockdown with when admission runs out. */
    const openRunsOf = async (spec: EngineSwitchSpec) =>
      (await Promise.all((spec.runs ?? []).map((id) => deps.ingestion.execution(id))))
        .filter(
          (r): r is Execution =>
            (r?.status === 'queued' || r?.status === 'running') && !r.cancelRequestedAt,
        )
        .map((r) => deps.ingestion.admission(r));

    const withAdmission = async (entry: ConfigEntry<unknown>): Promise<EngineSwitchView> => {
      const view = viewOf(entry);
      const [first] = (await openRunsOf(entry.spec as EngineSwitchSpec))
        .flatMap((r) => (r.admissionRunsOutAt ? [r.admissionRunsOutAt] : []))
        .sort();
      return first ? { ...view, admissionRunsOutAt: first } : view;
    };

    const switchesOf = async (tenant: string, dataset: string) =>
      (await store.latest({ kind, scope: tenant }))
        .filter((e) => !e.deleted && (e.spec as EngineSwitchSpec).dataset === dataset)
        .sort((a, b) => Number(a.id.split(':').pop()) - Number(b.id.split(':').pop()));

    const entryOf = async (tenant: string, item: CatalogItem, sid: string) => {
      const id = sid.includes(':') ? sid : `${shortOf(tenant, item.id)}:${sid}`;
      const entry = (await store.history(kind, tenant, id)).at(-1);
      return entry && (entry.spec as EngineSwitchSpec).dataset === item.id ? entry : undefined;
    };

    const update = async (
      scope: string,
      id: string,
      change: (spec: EngineSwitchSpec) => EngineSwitchSpec | undefined,
      by: string,
      reason: string,
    ): Promise<ConfigEntry<unknown> | undefined> => {
      for (let attempt = 0; ; attempt++) {
        const last = (await store.history(kind, scope, id)).at(-1);
        if (!last) return undefined;
        const next = change(structuredClone(last.spec as EngineSwitchSpec));
        if (!next) return undefined;
        try {
          return await appendVersion(store, {
            kind,
            scope,
            id,
            spec: { ...next, updatedAt: now().toISOString() },
            deleted: false,
            by,
            reason,
            at: now().toISOString(),
            ifVersion: last.version,
          });
        } catch (error) {
          if (attempt >= 4) throw error;
        }
      }
    };

    const timedSearch = async (
      port: () => KnowledgePort,
      question: string,
    ): Promise<RetrievalRun> => {
      const started = performance.now();
      try {
        const result = await port().search({ query: question, limit: 10 });
        return {
          hits: result.hits.map((hit) => ({
            chunkId: hit.id,
            ...(hit.document !== undefined ? { document: hit.document } : {}),
            ...(hit.position !== undefined ? { position: hit.position } : {}),
            ...pagesOf(hit),
            ...(hit.title !== undefined ? { title: hit.title } : {}),
          })),
          latencyMs: performance.now() - started,
        };
      } catch (error) {
        return {
          hits: [],
          latencyMs: performance.now() - started,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    };

    const compare = async (
      scope: string,
      item: CatalogItem,
      spec: EngineSwitchSpec,
      signal: AbortSignal,
    ) => {
      const short = shortOf(scope, item.id);
      // A platform dataset's test sets are the platform organisation's, as the seed stores them.
      const sets = (await deps.evalStores.testSets.list(tenantOf(scope))).filter(
        (s) => s.spec.corpus === short || s.spec.corpus === item.id,
      );
      const cases: RetrievalCase[] = sets.flatMap((s) =>
        retrievalCases(s.spec.cases).map((c) => ({ ...c, id: `${s.metadata.id}/${c.id}` })),
      );
      if (cases.length === 0)
        return { note: 'Datasettet har ikke noe testsett med forventede kilder.' };
      const ctx = contextFor(scope, `engine-switch:${item.id}`, signal);
      const ref: Ref = { kind: 'dataset', id: item.id, tenant: tenantOf(scope) };
      const old: Record<string, RetrievalRun> = {};
      const next: Record<string, RetrievalRun> = {};
      for (const c of cases) {
        if (signal.aborted) throw new Stopped();
        old[c.id] = await timedSearch(() => deps.knowledge.open(ref, ctx), c.question);
        // Into the knowledge database, the switch's generation is read by name once it is attached.
        next[c.id] = await timedSearch(
          () =>
            deps.knowledge.openAt(ref, spec.to, ctx, {
              ...overridesOf(spec),
              ...(intoKnowledge(spec) ? { generation: spec.generation } : {}),
            }),
          c.question,
        );
      }
      return {
        comparison: compareRetrieval({
          cases,
          old,
          new: next,
          testSets: sets.map((s) => s.metadata.id),
        }),
      };
    };

    const retargeted = (spec: EngineSwitchSpec): IndexWriterRouter =>
      Object.assign(Object.create(deps.writers) as IndexWriterRouter, {
        supports: () => true,
        open: (_id: string, context: { signal: AbortSignal }) =>
          deps.writers.openAt(spec.dataset, spec.to, context, overridesOf(spec)),
      });

    const copyInto = async (
      scope: string,
      item: CatalogItem,
      route: IndexWriterRoute,
      spec: EngineSwitchSpec,
      signal: AbortSignal,
      report: (done: number, total: number) => Promise<void>,
    ) => {
      const total = await countDocuments(item);
      const embedding = route.needs.vectors ? route.dataset.embedding : undefined;
      const embedder =
        embedding && extras.embedders
          ? extras.embedders.open(
              { kind: 'embedder', id: embedding.model },
              contextFor(scope, `engine-switch:${item.id}`, signal),
            )
          : undefined;
      await route.writer.prepare(route.dataset, spec.generation);
      let done = 0;
      for await (const doc of sourceDocuments(item, signal)) {
        if (signal.aborted) throw new Stopped();
        let stored = withoutVectors(doc);
        if (embedding) {
          if (hasVectors(doc, embedding.dimensions)) stored = doc;
          else if (embedder) stored = await embedIndexDocument(stored, embedder);
          else throw new Error(`no embedder for ${embedding.model}`);
        }
        await route.writer.store(route.dataset, spec.generation, stored);
        await report(++done, total);
      }
      return route.writer.promote(route.dataset, spec.generation);
    };

    const reingestInto = async (
      scope: string,
      item: CatalogItem,
      spec: EngineSwitchSpec,
      signal: AbortSignal,
      report: (done: number, total: number) => Promise<void>,
    ) => {
      const pipelines = (await deps.ingestion.list(scope, item.id)).filter((p) => p.spec.enabled);
      const backend = indexIngestionBackend({
        writers: retargeted(spec),
        residencyOf: (dataset) => deps.knowledge.datasets().get(dataset)?.residency,
        ...(extras.embedders ? { embedders: extras.embedders } : {}),
        models: deps.models,
        catalog: deps.catalog,
        platformTenant: deps.platformTenant,
        ...deps.ingestSources,
        ...(extras.ingestFolderRoot ? { folderRoot: extras.ingestFolderRoot } : {}),
      });
      const target = { dataset: item.id, endpoint: spec.to, collections: {} };
      const replaced: string[] = [];
      for (const [index, pipeline] of pipelines.entries()) {
        const unavailable = backend.unavailableFor?.(target, pipeline);
        if (unavailable) throw new Error(unavailable);
        const result = await backend.run(
          {
            execution: spec.generation,
            pipeline,
            target,
            ...(scope === platformScope ? {} : { tenant: scope }),
            ...(spec.modelsAdmitted ? { admitted: true } : {}),
          },
          signal,
        );
        if (result.stored === 0 && result.failed.length > 0)
          throw new Error(`the pipeline ${pipeline.id} stored nothing`);
        if (result.previous && result.previous !== spec.generation) replaced.push(result.previous);
        await report(index + 1, pipelines.length);
      }
      return replaced[0];
    };

    const run = async (scope: string, id: string, signal: AbortSignal) => {
      const start = (await store.history(kind, scope, id)).at(-1);
      if (!start) return;
      const spec = start.spec as EngineSwitchSpec;
      let percent = 0;
      const report = async (done: number, total: number) => {
        const next = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
        if (Math.floor(next / 10) === Math.floor(percent / 10) && next < 100) return;
        percent = next;
        const saved = await update(
          scope,
          id,
          (s) =>
            s.state === 'running' && sameRun(s, spec)
              ? { ...s, progress: { percent: next, documents: done, total } }
              : undefined,
          systemActor,
          `${next} prosent overført`,
        );
        if (!saved) throw new Stopped();
      };
      try {
        const item = catalog.get('dataset', spec.dataset);
        if (!item) throw new Error(`the dataset ${spec.dataset} no longer exists`);
        // A switch into the knowledge database is filled by its runs; this instance only compares.
        if (spec.state === 'running') {
          let replaced: string | undefined;
          if (spec.method === 'copy') {
            const route = deps.writers.openAt(spec.dataset, spec.to, { signal }, overridesOf(spec));
            replaced = await copyInto(scope, item, route, spec, signal, report);
          } else replaced = await reingestInto(scope, item, spec, signal, report);
          const comparing = await update(
            scope,
            id,
            (s) =>
              s.state === 'running' && sameRun(s, spec)
                ? {
                    ...s,
                    state: 'comparing',
                    progress: { ...s.progress, percent: 100 },
                    cleanup:
                      replaced && replaced !== spec.generation
                        ? [...s.cleanup, { endpoint: spec.to, generation: replaced }]
                        : s.cleanup,
                  }
                : undefined,
            systemActor,
            'Overføringen er ferdig',
          );
          if (!comparing) throw new Stopped();
        }
        const result = await compare(scope, item, spec, signal);
        await update(
          scope,
          id,
          (s) =>
            s.state === 'comparing' && sameRun(s, spec)
              ? {
                  ...s,
                  state: 'ready',
                  ...(result.comparison ? { comparison: result.comparison } : {}),
                  ...(result.note ? { comparisonNote: result.note } : {}),
                }
              : undefined,
          systemActor,
          'Sammenligningen er ferdig',
        );
      } catch (error) {
        if (error instanceof Stopped || signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        await update(
          scope,
          id,
          (s) =>
            (s.state === 'running' || s.state === 'comparing') && sameRun(s, spec)
              ? { ...s, state: 'failed', error: { message, percent: s.progress.percent } }
              : undefined,
          systemActor,
          'Byttet stoppet',
        ).catch(() => undefined);
      }
    };

    const keyOf = (scope: string, id: string) => `${scope}\u0000${id}`;
    const heartbeat = async (scope: string, id: string, generation: string, attempt: number) =>
      Boolean(
        await update(
          scope,
          id,
          (s) =>
            jobStates.includes(s.state) && s.generation === generation && s.attempt === attempt
              ? { ...s, heartbeatAt: now().toISOString() }
              : undefined,
          systemActor,
          'Overføringen pågår',
        ),
      );
    const launch = (scope: string, id: string, generation: string, attempt: number) => {
      const controller = new AbortController();
      const key = keyOf(scope, id);
      jobs.set(key, controller);
      const beat = setInterval(() => {
        void heartbeat(scope, id, generation, attempt).then(
          (alive) => {
            if (!alive) controller.abort();
          },
          () => undefined,
        );
      }, heartbeatMs);
      beat.unref?.();
      void run(scope, id, controller.signal).finally(() => {
        clearInterval(beat);
        if (jobs.get(key) === controller) jobs.delete(key);
      });
    };

    // A switch into the knowledge database has no heartbeat while its runs fill it.
    const stale = (spec: EngineSwitchSpec) =>
      jobStates.includes(spec.state) &&
      !(spec.state === 'running' && intoKnowledge(spec)) &&
      now().getTime() - new Date(spec.heartbeatAt ?? spec.updatedAt).getTime() > staleAfterMs;

    const markStalled = async () => {
      let stalled = 0;
      for (const entry of await store.latest({ kind })) {
        if (entry.deleted || jobs.has(keyOf(entry.scope, entry.id))) continue;
        if (!stale(entry.spec as EngineSwitchSpec)) continue;
        const saved = await update(
          entry.scope,
          entry.id,
          (s) =>
            stale(s)
              ? {
                  ...s,
                  state: 'failed',
                  error: { message: stalledMessage, percent: s.progress.percent },
                }
              : undefined,
          systemActor,
          stalledMessage,
        ).catch(() => undefined);
        if (saved) stalled++;
      }
      return stalled;
    };
    const stop = (scope: string, id: string) => jobs.get(keyOf(scope, id))?.abort();

    const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

    /**
     * Starts one ingestion run per enabled pipeline into the switch's generation, for its fill or its
     * refresh, and records them on the switch; a run that cannot start fails the fill or the refresh.
     */
    const startRuns = async (scope: string, id: string, by: string, principal?: Principal) => {
      const entry = (await store.history(kind, scope, id)).at(-1);
      if (!entry) return;
      const spec = entry.spec as EngineSwitchSpec;
      // A copy fills and refreshes with one run of its own, which no pipeline config names (#366).
      const pipelines: Pick<Pipeline, 'dataset' | 'id' | 'version'>[] =
        spec.method === 'copy'
          ? [{ dataset: spec.dataset, id: copyOwner, version: 0 }]
          : (await deps.ingestion.list(scope, spec.dataset)).filter((p) => p.spec.enabled);
      const runs: string[] = [];
      let refused: string | undefined;
      for (const pipeline of pipelines) {
        const started = await deps.ingestion
          .startSwitchRun({
            pipeline: pipeline as Pipeline,
            generation: spec.generation,
            engineSwitch: id,
            by,
            ...(principal ? { principal } : {}),
          })
          .catch((error: unknown) => ({ ok: false as const, message: failure(error) }));
        if (started.ok) runs.push(started.value.id);
        else refused = started.message;
      }
      if (pipelines.length === 0) refused = t('operations.switchNoPipeline');
      const saved = await update(
        scope,
        id,
        (s) =>
          sameRun(s, spec) && s.state === spec.state
            ? {
                ...s,
                runs,
                ...(refused ? ended(s, refused) : {}),
              }
            : undefined,
        systemActor,
        refused ? 'Kjøringen kunne ikke starte' : 'Kjøringene er startet',
      );
      // The switch was cancelled or changed while they started: nothing would follow them.
      if (!saved)
        for (const run of runs)
          await deps.ingestion
            .cancel({ dataset: spec.dataset, execution: run, by: systemActor })
            .catch(() => undefined);
    };

    /** A fill that fails fails the switch; a refresh that fails puts it back to ready (ADR 0025). */
    const ended = (s: EngineSwitchSpec, message: string): Partial<EngineSwitchSpec> =>
      s.state === 'activating'
        ? { state: 'ready', error: { message, percent: s.progress.percent } }
        : { state: 'failed', error: { message, percent: s.progress.percent } };

    type Count =
      | 'new'
      | 'changed'
      | 'held'
      | 'unchanged'
      | 'deleted'
      | 'stored'
      | 'skipped'
      | 'failedDocuments'
      | 'sent'
      | 'checked'
      | 'removed';
    // A held change is written into a new generation, which lacks it, so it counts as listed (issue 1656).
    const listedCounts: Count[] = ['new', 'changed', 'held', 'unchanged', 'deleted'];
    const countOfReports = (runs: Execution[], keys: Count[]) =>
      runs.reduce((sum, r) => sum + keys.reduce((n, k) => n + (r.report?.[k] ?? 0), 0), 0);
    // A fill counts over the documents its runs sent jobs for, or all they listed before issue 592.
    const totalOf = (runs: Execution[]) => {
      let total = 0;
      let already = 0;
      for (const r of runs) {
        const listed = countOfReports([r], listedCounts);
        const sent = r.report?.sent;
        if (sent === undefined) total += listed;
        else {
          total += sent;
          already += Math.max(0, listed - sent);
        }
      }
      return { total, already };
    };
    // A re-check or a removal is a job the run sent, done once it ends (issue 592).
    const doneKeys: Count[] = ['stored', 'skipped', 'failedDocuments', 'checked', 'removed'];
    // A redelivered listing can miss a job that ended as it started, so done may pass sent.
    const doneOf = (runs: Execution[], total: number) => {
      const done = countOfReports(runs, doneKeys);
      return total > 0 ? Math.min(done, total) : done;
    };

    /**
     * A copy's documents from its runs' reports: stored ones are copied, the index jobs' skips have
     * no text, and the listing's skips are reported as `skipped.<reason>` (#366).
     */
    const copyCountsOf = (runs: Execution[], earlier: Execution[] = []): CopyCounts => {
      const skipped: Record<string, number> = {};
      const add = (reason: string, n: number) => {
        if (n > 0) skipped[reason] = (skipped[reason] ?? 0) + n;
      };
      // Documents are copied once, by whichever run wrote them; the last listing says what it
      // skipped and the last runs which documents still failed.
      for (const r of [...earlier, ...runs])
        add('no_text', typeof r.report?.skipped === 'number' ? r.report.skipped : 0);
      for (const r of runs) {
        const report = (r.report ?? {}) as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(report))
          if (key.startsWith('skipped.') && typeof value === 'number') add(key.slice(8), value);
      }
      return {
        copied: countOfReports([...earlier, ...runs], ['stored']),
        skipped,
        failed: countOfReports(runs, ['failedDocuments']),
      };
    };

    /** Saves each pipeline with the chunking its active generation keeps (issue 1237). */
    const rechunk = async (
      scope: string,
      spec: EngineSwitchSpec,
      chunkings: { pipeline: string; chunking: PipelineSpec['chunking'] }[],
      reason: string,
    ) => {
      for (const { pipeline, chunking } of chunkings) {
        const found = await deps.ingestion.get(scope, spec.dataset, pipeline);
        if (!found || JSON.stringify(found.spec.chunking) === JSON.stringify(chunking)) continue;
        const saved = await deps.ingestion.save({
          scope,
          dataset: spec.dataset,
          id: pipeline,
          spec: { ...found.spec, chunking },
          by: systemActor,
          reason,
          ifVersion: found.version,
          rechunk: true,
        });
        if (!saved.ok) throw new Error(saved.errors.map((e) => e.message).join('; '));
      }
    };
    const rebuiltChunkings = (spec: EngineSwitchSpec) =>
      spec.chunking
        ? (spec.replacedChunking ?? []).map((r) => ({
            pipeline: r.pipeline,
            chunking: spec.chunking as PipelineSpec['chunking'],
          }))
        : [];

    /**
     * Publishes the catalog version that names the switch's generation, as the platform with the
     * reason of the person who activated it, once the refresh has run (ADR 0025).
     */
    const publishSwitch = async (entry: ConfigEntry<unknown>) => {
      const scope = entry.scope;
      const spec = entry.spec as EngineSwitchSpec;
      const decision = spec.decisions.findLast((d) => d.action === 'activate');
      const item = catalog.get('dataset', spec.dataset);
      if (!item || !decision) return;
      const activated = async (published: CatalogItem, before: Record<string, unknown>) => {
        // Before the switch is active, so a save that fails is tried again by the next follow.
        await rechunk(scope, spec, rebuiltChunkings(spec), decision.reason);
        return update(
          scope,
          entry.id,
          (s) =>
            s.state === 'activating' && sameRun(s, spec)
              ? {
                  ...s,
                  state: 'active',
                  previous: {
                    endpoint: s.from,
                    keptUntil: new Date(
                      now().getTime() + retentionDays(scope) * 86_400_000,
                    ).toISOString(),
                    catalogVersion: s.datasetVersion,
                    spec: before,
                  },
                  activatedVersion: published.version,
                }
              : undefined,
          systemActor,
          decision.reason,
        );
      };
      // Another instance, or one that stopped after publishing, may have published already: the
      // stored catalog, not this instance's copy, says whether it names the generation.
      const publishedBefore = async () => {
        const history = await catalog.history('dataset', item.id);
        const latest = history.at(-1);
        const named = latest?.spec as Record<string, unknown> | undefined;
        if (!latest || named?.endpoint !== spec.to || named.generation !== spec.generation)
          return false;
        await activated(
          { ...item, spec: named, version: latest.version },
          (history.find((v) => v.version === spec.datasetVersion)?.spec as
            Record<string, unknown> | undefined) ?? {},
        );
        return true;
      };
      if (await publishedBefore()) return;
      const sameEngine =
        sourceEngine(item) === catalog.get('knowledge-endpoint', spec.to)?.spec.engine;
      const next: Record<string, unknown> = {
        ...item.spec,
        endpoint: spec.to,
        options: spec.options ?? (sameEngine ? record(item.spec.options) : {}),
        ...(spec.embedding ? { embedding: spec.embedding } : {}),
        generation: spec.generation,
      };
      const result = await publish(
        engineSwitchPublisher(scope, tenantOf(scope)),
        scope,
        item,
        next,
        decision.reason,
        spec.datasetVersion,
        async (published) => {
          await activated(published, item.spec);
        },
        { engineSwitch: true },
      );
      if (!result.ok && !(await publishedBefore()))
        await update(
          scope,
          entry.id,
          (s) =>
            s.state === 'activating' && sameRun(s, spec)
              ? {
                  ...s,
                  state: 'ready',
                  error: {
                    message: result.errors.map((e) => e.message).join('; '),
                    percent: s.progress.percent,
                  },
                }
              : undefined,
          systemActor,
          'Søkemotoren kunne ikke tas i bruk',
        );
    };

    /**
     * The minute timer's part for switches into the knowledge database, on any instance: progress
     * from the runs' counts, failure from a run that failed or was cancelled, the comparison once
     * every fill run has succeeded, and the publish once every refresh run has.
     */
    const followRuns = async () => {
      for (const entry of await store.latest({ kind })) {
        if (entry.deleted) continue;
        const spec = entry.spec as EngineSwitchSpec;
        // A ready switch whose runs are still its fill's is followed to count a sent-back run.
        const filledReady =
          spec.state === 'ready' && !spec.decisions.some((d) => d.action === 'activate');
        if (!(holdingStates.includes(spec.state) || filledReady) || !intoKnowledge(spec)) continue;
        const scope = entry.scope;
        const ids = spec.runs ?? [];
        if (spec.state === 'ready') {
          await recount(entry, spec).catch(() => undefined);
          continue;
        }
        if (ids.length === 0) {
          // Runs that never started: the instance stopped between saving the switch and starting them.
          if (now().getTime() - new Date(spec.updatedAt).getTime() > staleAfterMs)
            await update(
              scope,
              entry.id,
              (s) =>
                sameRun(s, spec) && s.state === spec.state && !s.runs?.length
                  ? { ...s, ...ended(s, stalledMessage) }
                  : undefined,
              systemActor,
              stalledMessage,
            ).catch(() => undefined);
          continue;
        }
        const runs = (await Promise.all(ids.map((id) => deps.ingestion.execution(id)))).filter(
          (r) => r !== undefined,
        );
        const stopped = runs.find((r) => r.status === 'failed' || r.status === 'cancelled');
        if (stopped || runs.length < ids.length) {
          const message = stopped?.error
            ? translateRunError(stopped.error, 'nb')
            : translatorFor('nb')('operations.switchRunCancelled', {
                run: stopped?.id ?? ids[0] ?? '',
              });
          await update(
            scope,
            entry.id,
            (s) =>
              sameRun(s, spec) && s.state === spec.state
                ? { ...s, ...ended(s, message) }
                : undefined,
            systemActor,
            'Byttet stoppet',
          ).catch(() => undefined);
          continue;
        }
        if (runs.every((r) => r.status === 'succeeded')) {
          if (spec.state === 'activating') {
            await publishSwitch(entry).catch(() => undefined);
            continue;
          }
          const failedDocuments = countOfReports(runs, ['failedDocuments']);
          const copied =
            spec.method === 'copy'
              ? copyCountsOf(
                  runs,
                  (
                    await Promise.all(
                      (spec.earlierRuns ?? []).map((id) => deps.ingestion.execution(id)),
                    )
                  ).filter((r) => r !== undefined),
                )
              : undefined;
          const { total, already } = totalOf(runs);
          const written = doneOf(runs, total);
          const comparing = await update(
            scope,
            entry.id,
            (s) =>
              s.state === 'running' && sameRun(s, spec)
                ? {
                    ...s,
                    state: 'comparing',
                    filled: true,
                    heartbeatAt: now().toISOString(),
                    progress: {
                      percent: 100,
                      documents: written,
                      ...(total > 0 ? { total } : {}),
                      ...(already > 0 ? { already } : {}),
                    },
                    ...(failedDocuments > 0 ? { failedDocuments } : {}),
                    ...(copied ? { copied } : {}),
                  }
                : undefined,
            systemActor,
            'Overføringen er ferdig',
          ).catch(() => undefined);
          if (comparing) launch(scope, entry.id, spec.generation, spec.attempt);
          continue;
        }
        if (spec.state !== 'running') continue;
        const { total, already } = totalOf(runs);
        const documents = doneOf(runs, total);
        const percent = total > 0 ? Math.min(99, Math.floor((documents / total) * 100)) : 0;
        if (
          percent === spec.progress.percent &&
          documents === spec.progress.documents &&
          total === (spec.progress.total ?? 0) &&
          already === (spec.progress.already ?? 0)
        )
          continue;
        await update(
          scope,
          entry.id,
          (s) =>
            s.state === 'running' && sameRun(s, spec)
              ? {
                  ...s,
                  progress: {
                    percent,
                    documents,
                    ...(total > 0 ? { total } : {}),
                    ...(already > 0 ? { already } : {}),
                  },
                }
              : undefined,
          systemActor,
          `${percent} prosent overført`,
        ).catch(() => undefined);
      }
    };

    /** A ready switch's counts once its fill runs have all succeeded again after a send-back. */
    const recount = async (entry: { scope: string; id: string }, spec: EngineSwitchSpec) => {
      const ids = spec.runs ?? [];
      const runs = (await Promise.all(ids.map((id) => deps.ingestion.execution(id)))).filter(
        (r) => r !== undefined,
      );
      if (ids.length === 0 || runs.length < ids.length) return;
      if (!runs.every((r) => r.status === 'succeeded')) return;
      const failedDocuments = countOfReports(runs, ['failedDocuments']);
      const documents = doneOf(runs, totalOf(runs).total);
      const copied =
        spec.method === 'copy'
          ? copyCountsOf(
              runs,
              (
                await Promise.all(
                  (spec.earlierRuns ?? []).map((id) => deps.ingestion.execution(id)),
                )
              ).filter((r) => r !== undefined),
            )
          : undefined;
      if (
        documents === spec.progress.documents &&
        failedDocuments === (spec.failedDocuments ?? 0) &&
        sameCopyCounts(copied, spec.copied)
      )
        return;
      await update(
        entry.scope,
        entry.id,
        (s) => {
          if (s.state !== 'ready' || !sameRun(s, spec) || s.runs?.join() !== ids.join())
            return undefined;
          const counted = { ...s, progress: { ...s.progress, documents } };
          delete counted.failedDocuments;
          if (copied) counted.copied = copied;
          return failedDocuments > 0 ? { ...counted, failedDocuments } : counted;
        },
        systemActor,
        'Overføringen er telt på nytt',
      );
    };

    /** The minute timer: switches that stopped answering, then the runs of switches into the knowledge database. */
    const follow = async () => {
      await markStalled().catch(() => undefined);
      await followRuns();
    };

    const takeLease = async () => {
      const last = (await store.history(leaseKind, platformScope, 'sweep')).at(-1);
      const held = last?.spec as { holder?: string; until?: string } | undefined;
      if (held?.holder !== instance && held?.until && new Date(held.until) > now()) return false;
      try {
        await appendVersion(store, {
          kind: leaseKind,
          scope: platformScope,
          id: 'sweep',
          spec: { holder: instance, until: new Date(now().getTime() + 55 * 60_000).toISOString() },
          deleted: false,
          by: systemActor,
          reason: 'Rydder gamle søkemotorkopier',
          at: now().toISOString(),
          ifVersion: last?.version ?? 0,
        });
        return true;
      } catch {
        return false;
      }
    };

    const drop = async (
      scope: string,
      spec: EngineSwitchSpec,
      cleanup: GenerationCleanup,
    ): Promise<GenerationCleanup> => {
      // On the knowledge database only the worker drops a generation, by a `knowledge.drop` job.
      if (onKnowledge(cleanup.endpoint))
        try {
          await deps.ingestion.dropGeneration({
            tenant: scope === platformScope ? 'platform' : scope,
            dataset: spec.dataset,
            generation: cleanup.generation,
          });
          return { ...cleanup, sent: now().toISOString() };
        } catch (error) {
          return { ...cleanup, failed: failure(error) };
        }
      try {
        const route = deps.writers.openAt(
          spec.dataset,
          cleanup.endpoint,
          { signal: AbortSignal.timeout(60_000) },
          overridesOf(spec),
        );
        await route.writer.drop(route.dataset, cleanup.generation, { force: true });
        return { ...cleanup, dropped: now().toISOString() };
      } catch (error) {
        return { ...cleanup, failed: failure(error) };
      }
    };

    const releasable = (spec: EngineSwitchSpec, endpoint: string) => {
      const engine = String(catalog.get('knowledge-endpoint', endpoint)?.spec.engine ?? '');
      return (
        catalog.get('dataset', spec.dataset)?.spec.endpoint !== endpoint &&
        deps.writers.engines().includes(engine)
      );
    };

    const dropPrevious = async (spec: EngineSwitchSpec): Promise<GenerationCleanup | undefined> => {
      const previous = spec.previous;
      if (!previous || !releasable(spec, previous.endpoint)) return undefined;
      const options = previous.spec.options;
      const embedding = previous.spec.embedding as DatasetEmbedding | undefined;
      let generation: string | undefined;
      try {
        const route = deps.writers.openAt(
          spec.dataset,
          previous.endpoint,
          { signal: AbortSignal.timeout(60_000) },
          {
            datasetOptions: record(options),
            ...(embedding ? { embedding } : {}),
          },
        );
        generation = await route.writer.active(route.dataset);
        if (generation === undefined) return undefined;
        await route.writer.drop(route.dataset, generation, { force: true });
        return { endpoint: previous.endpoint, generation, dropped: now().toISOString() };
      } catch (error) {
        return {
          endpoint: previous.endpoint,
          generation: generation ?? 'active',
          failed: failure(error),
        };
      }
    };

    /** A rebuild's replaced generation, on the same endpoint, once it is no longer kept (issue 1237). */
    const dropReplaced = async (scope: string, spec: EngineSwitchSpec) => {
      const generation = spec.previous?.spec.generation;
      // Never the generation the catalog names, as after a rollback that did not finish.
      const named = catalog.get('dataset', spec.dataset)?.spec.generation;
      return typeof generation === 'string' &&
        generation !== spec.generation &&
        generation !== named
        ? drop(scope, spec, { endpoint: spec.from, generation })
        : undefined;
    };

    const sweep = async () => {
      const stalled = await markStalled();
      if (!(await takeLease())) return { ran: false, stalled, dropped: 0, expired: 0 };
      let dropped = 0;
      let expired = 0;
      for (const entry of await store.latest({ kind })) {
        if (entry.deleted) continue;
        const spec = entry.spec as EngineSwitchSpec;
        const pending = spec.cleanup.filter((c) => !c.dropped && !c.failed && !c.sent);
        const lapsed =
          spec.state === 'active' &&
          spec.previous !== undefined &&
          !spec.previous.expired &&
          new Date(spec.previous.keptUntil).getTime() <= now().getTime();
        if (pending.length === 0 && !lapsed) continue;
        const done = await Promise.all(pending.map((c) => drop(entry.scope, spec, c)));
        const released = lapsed
          ? spec.chunking
            ? await dropReplaced(entry.scope, spec)
            : await dropPrevious(spec)
          : undefined;
        dropped += [...done, ...(released ? [released] : [])].filter(
          (c) => c.dropped || c.sent,
        ).length;
        if (lapsed) expired++;
        await update(
          entry.scope,
          entry.id,
          (s) => ({
            ...s,
            cleanup: [
              ...s.cleanup.map(
                (c) =>
                  done.find((d) => d.endpoint === c.endpoint && d.generation === c.generation) ?? c,
              ),
              ...(released ? [released] : []),
            ],
            ...(lapsed && s.previous ? { previous: { ...s.previous, expired: true } } : {}),
          }),
          systemActor,
          'Oppbevaringstiden er ute',
        ).catch(() => undefined);
      }
      return { ran: true, stalled, dropped, expired };
    };

    const publish = async (
      principal: Principal,
      scope: string,
      item: CatalogItem,
      spec: Record<string, unknown>,
      reason: string,
      ifVersion: number,
      then?: (published: CatalogItem) => Promise<void>,
      extra: Record<string, unknown> = {},
    ) => {
      if (!mounted) throw new Error('the module is not mounted');
      const acting =
        scope === platformScope ? { ...principal, tenant: deps.platformTenant } : principal;
      const input = {
        kind: 'dataset',
        id: shortOf(scope, item.id),
        spec,
        scope,
        tenant: tenantOf(scope),
        reason,
        ifVersion,
        ...extra,
      };
      return then
        ? mounted.admin.performThen<CatalogItem>(acting, 'platform.catalog.publish', input, then)
        : mounted.admin.perform<CatalogItem>(acting, 'platform.catalog.publish', input);
    };

    const inTask = async <T>(
      c: Context,
      principal: Principal,
      scope: string,
      action: (typeof engineSwitchActions)[number],
      target: string,
      reason: string,
      work: () => Promise<T>,
    ) => {
      if (!mounted) throw new Error('the module is not mounted');
      const acting =
        scope === platformScope ? { ...principal, tenant: deps.platformTenant } : principal;
      const done = await mounted.admin.within(
        acting,
        action,
        { tenant: tenantOf(scope), reason, scope },
        async () => ({ value: await work(), target }),
      );
      c.header('genai-task', done.task);
      return done.value;
    };

    const usedBy = async (item: CatalogItem): Promise<ServiceUse[]> => {
      const names = new Set([item.id, ...((item.spec.aliases as string[] | undefined) ?? [])]);
      const seen = new Map<string, ServiceUse>();
      for (const compiled of await deps.definitions.capabilities()) {
        const config = record(compiled.capability.config);
        const datasets = (record(config.knowledge).datasets ?? []) as { dataset?: string }[];
        if (!datasets.some((d) => d.dataset && names.has(d.dataset))) continue;
        const key = `${compiled.service.tenant}/${compiled.service.id}`;
        if (!seen.has(key))
          seen.set(key, {
            tenant: compiled.service.tenant,
            id: compiled.service.id,
            name: compiled.capability.descriptor.title || compiled.service.id,
          });
      }
      return [...seen.values()];
    };

    const latencyOf = async (endpoint: string, engine: string) => {
      if (!engineOf(deps, engine)?.probe) return undefined;
      const cached = probes.get(endpoint);
      if (cached && now().getTime() - cached.at < 60_000) return cached.ms;
      const result = await deps.knowledge.probe(endpoint, AbortSignal.timeout(2000));
      const ms = result.ok ? result.ms : undefined;
      probes.set(endpoint, { at: now().getTime(), ...(ms === undefined ? {} : { ms }) });
      return ms;
    };

    const titleOf = (endpoint: string) => {
      const engine = catalog.get('knowledge-endpoint', endpoint)?.spec.engine;
      return engineOf(deps, engine)?.title ?? String(engine ?? endpoint);
    };

    const engineView = async (tenant: string, item: CatalogItem): Promise<DatasetEngineView> => {
      const endpoint = String(item.spec.endpoint);
      const endpointItem = catalog.get('knowledge-endpoint', endpoint);
      const engine = String(endpointItem?.spec.engine ?? 'unknown');
      const description = engineOf(deps, engine);
      const builtin = description?.builtin ?? false;
      let capabilities = description?.capabilities ?? [];
      try {
        capabilities =
          deps.knowledge
            .open(
              { kind: 'dataset', id: item.id, tenant: tenantOf(tenant) },
              contextFor(tenant, 'engine-view', AbortSignal.timeout(1000)),
            )
            .info().capabilities ?? capabilities;
      } catch {
        capabilities = description?.capabilities ?? [];
      }
      const switches = item.scope === tenant ? await switchesOf(tenant, item.id) : [];
      const open = switches.findLast((e) =>
        openStates.includes((e.spec as EngineSwitchSpec).state),
      );
      const last = switches.at(-1);
      const lastSpec = last?.spec as EngineSwitchSpec | undefined;
      const keptUntil = lastSpec?.state === 'active' ? lastSpec.previous?.keptUntil : undefined;
      const latencyMs = await latencyOf(endpoint, engine).catch(() => undefined);
      return {
        dataset: item.id,
        endpoint,
        engine,
        title: description?.title ?? engine,
        ...(description?.tech ? { tech: description.tech } : {}),
        builtin,
        runsAt: runsAtOf(endpointItem?.spec ?? {}, builtin),
        dataLocation: description?.dataLocation ?? (item.spec.residency as Residency),
        embedding: (item.spec.embedding as DatasetEmbedding | undefined) ?? null,
        capabilities: summarizeCapabilities(capabilities),
        ...(latencyMs === undefined ? {} : { latencyMs }),
        usedBy: await usedBy(item),
        canSwitch: item.scope === tenant,
        retentionDays: retentionDays(tenant),
        ...(open ? { activeSwitch: await withAdmission(open) } : {}),
        // A previous engine whose endpoint is gone, such as platform-pg (issue 151), has nothing to roll back to.
        ...(last &&
        lastSpec &&
        keptUntil &&
        new Date(keptUntil).getTime() > now().getTime() &&
        previousExists(tenant, lastSpec.from)
          ? {
              previous: {
                endpoint: lastSpec.from,
                title: titleOf(lastSpec.from),
                keptUntil,
                switch: last.id,
              },
            }
          : {}),
      };
    };

    const refusalResponse = (c: Context, error: unknown) => {
      if (error instanceof Refusal)
        return problem(c, error.status, error.message, [
          { path: error.path, message: error.detail ?? error.message },
        ]);
      if (error instanceof AdminRefused) return refusedBy(c, error);
      throw error;
    };

    const reasonFrom = (c: Context) => (changeReasonOf(c) ?? '').trim();

    const embeddingFrom = (raw: unknown): DatasetEmbedding | undefined => {
      const value = record(raw);
      return typeof value.model === 'string' &&
        Number.isInteger(value.dimensions) &&
        (value.dimensions as number) > 0
        ? { model: value.model, dimensions: value.dimensions as number }
        : undefined;
    };

    deps.ingestion.refuseSendBackWith(async (run) => {
      if (!run.engineSwitch || !run.generation) return undefined;
      for (const entry of await store.latest({ kind })) {
        const spec = entry.spec as EngineSwitchSpec;
        if (entry.id !== run.engineSwitch || spec.dataset !== run.dataset) continue;
        if (spec.cleanup.some((c) => c.generation === run.generation))
          return 'Kjøringen skrev til en generasjon byttet har forkastet.';
      }
      return undefined;
    });

    deps.ingestion.holdWith(async (dataset) => {
      for (const entry of await store.latest({ kind })) {
        const spec = entry.spec as EngineSwitchSpec;
        if (
          !entry.deleted &&
          spec.dataset === dataset &&
          holdingStates.includes(spec.state) &&
          // Into it or out of it (ADR 0042); runs between two other engines stay in the API.
          (intoKnowledge(spec) || onKnowledge(spec.from))
        )
          return entry.id;
      }
      return undefined;
    });

    return {
      id: 'engine-switches',
      handlers: routeOnlyActions(engineSwitchActions),
      sweep,
      follow,
      mount: (app, mountDeps) => {
        mounted = mountDeps;
        const tenantGuard: Guard = async (c, right) => {
          const principal = await mountDeps.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, 'Unauthorized') };
          const tenant = c.req.param('tenant') ?? '';
          const entered = enterTenant(c, mountDeps.access, principal, tenant, right);
          if ('response' in entered) return entered;
          return { principal: entered.principal, tenant };
        };
        const operatorGuard: Guard = async (c) => {
          const principal = await mountDeps.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, 'Unauthorized') };
          if (principal.kind !== 'operator') return { response: problem(c, 403, 'Forbidden') };
          return { principal, tenant: platformScope };
        };
        const body = async (c: Context) => record(await c.req.json().catch(() => ({})));
        const register = (base: string, guard: Guard) => {
          app.get(`${base}/engine`, async (c) => {
            const g = await guard(c);
            if ('response' in g) return g.response;
            const item = visibleDataset(g.tenant, c.req.param('id') ?? '');
            if (!item) return problem(c, 404, 'Not found');
            return c.json(await engineView(g.tenant, item));
          });

          app.get(`${base}/engine-switches`, async (c) => {
            const g = await guard(c);
            if ('response' in g) return g.response;
            const item = ownDataset(g.tenant, c.req.param('id') ?? '');
            if (!item) return problem(c, 404, 'Not found');
            const switches = await switchesOf(g.tenant, item.id);
            return c.json({ data: (await Promise.all(switches.map(withAdmission))).reverse() });
          });

          app.get(`${base}/engine-switches/estimate`, async (c) => {
            const g = await guard(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const item = ownDataset(g.tenant, c.req.param('id') ?? '');
            if (!item) return problem(c, 404, 'Not found');
            const method = c.req.query('method');
            if (method !== undefined && method !== 'copy' && method !== 'reingest')
              return problem(c, 400, 'Invalid request', [
                { path: 'method', message: 'method is copy or reingest' },
              ]);
            try {
              const plan = await planFor(g.tenant, item, c.req.query('to') ?? '', {});
              const model = c.req.query('model') || undefined;
              const estimate = await estimateFor(g.tenant, item, plan, model);
              return c.json({
                ...estimate,
                ...(method ? { method } : {}),
                // The models a switch may embed with, for a dataset that has none of its own.
                embeddings: modelsFor(item).map(({ model, dimensions }) => ({ model, dimensions })),
              } satisfies SwitchEstimate);
            } catch (error) {
              return refusalResponse(c, error);
            }
          });

          app.post(`${base}/engine-switches`, async (c) => {
            const g = await guard(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const item = ownDataset(g.tenant, c.req.param('id') ?? '');
            if (!item) return problem(c, 404, 'Not found');
            const input = await body(c);
            const method = input.method;
            if (method !== 'copy' && method !== 'reingest')
              return problem(c, 400, 'Invalid request', [
                { path: 'method', message: 'method is copy or reingest' },
              ]);
            const embedding = embeddingFrom(input.embedding);
            const datasetOptions = input.options === undefined ? undefined : record(input.options);
            const named = input.documents;
            const documents =
              Array.isArray(named) &&
              named.length > 0 &&
              named.length <= maxCopyDocuments &&
              named.every((d) => typeof d === 'string' && d.length > 0)
                ? (named as string[])
                : undefined;
            if (named !== undefined && (!documents || method !== 'copy'))
              return problem(c, 400, 'Invalid request', [
                { path: 'documents', message: t('operations.switchCopyDocuments') },
              ]);
            const parsedChunking =
              input.chunking === undefined
                ? undefined
                : pipelineSpec.shape.chunking.safeParse(input.chunking);
            if (parsedChunking && !parsedChunking.success)
              return problem(
                c,
                400,
                'Invalid request',
                parsedChunking.error.issues.map((i) => ({
                  path: ['chunking', ...i.path.map(String)].join('.'),
                  message: i.message,
                })),
              );
            const chunking = parsedChunking?.data;
            // A copy keeps the chunks its engine holds: only the pipelines chunk anew.
            if (chunking && method !== 'reingest')
              return problem(c, 400, 'Invalid request', [
                { path: 'method', message: t('operations.switchChunkingByPipeline') },
              ]);
            try {
              const plan = await planFor(g.tenant, item, String(input.to ?? ''), {
                ...(embedding ? { embedding } : {}),
                ...(chunking ? { chunking } : {}),
              });
              const problemText = method === 'copy' ? plan.copyProblem : plan.reingestProblem;
              if (problemText) throw new Refusal(409, problemText, 'method');
              const existing = await switchesOf(g.tenant, item.id);
              const busy = existing.find((e) =>
                openStates.includes((e.spec as EngineSwitchSpec).state),
              );
              if (busy)
                throw new Refusal(409, t('operations.switchBusy', { id: busy.id }), 'dataset');
              const knowledge = onKnowledge(plan.target.id);
              if (documents && !knowledge)
                throw new Refusal(400, t('operations.switchCopyDocuments'), 'documents');
              if (knowledge && method === 'copy' && !plan.embedding)
                throw new Refusal(409, t('operations.switchKnowledgeNeedsModel'), 'embedding');
              // A dataset a Kudos pipeline fills is named as that pipeline names it, on or off (#366).
              const kudos =
                knowledge &&
                method === 'copy' &&
                (await deps.ingestion.list(g.tenant, item.id)).some(
                  (p) => p.spec.source.kind === 'kudos',
                );
              const copy =
                knowledge && method === 'copy'
                  ? {
                      ...(kudos ? { ids: 'kudos' as const } : {}),
                      ...(documents ? { documents } : {}),
                    }
                  : undefined;
              const overrides = {
                ...(plan.embedding ? { embedding: plan.embedding } : {}),
                ...(datasetOptions ? { datasetOptions } : {}),
              };
              try {
                // Only the worker writes the knowledge database: its target is checked from its configuration.
                if (knowledge)
                  deps.knowledge.openAt(
                    { kind: 'dataset', id: item.id, tenant: tenantOf(g.tenant) },
                    plan.target.id,
                    contextFor(g.tenant, `engine-switch:${item.id}`, AbortSignal.timeout(1000)),
                    overrides,
                  );
                else
                  deps.writers.openAt(
                    item.id,
                    plan.target.id,
                    { signal: AbortSignal.timeout(1000) },
                    overrides,
                  );
              } catch (error) {
                throw new Refusal(409, error instanceof Error ? error.message : String(error));
              }
              const estimate = await estimateFor(g.tenant, item, plan);
              const replacedChunking = chunking
                ? (await deps.ingestion.list(g.tenant, item.id))
                    .filter((p) => p.spec.enabled)
                    .map((p) => ({ pipeline: p.id, chunking: p.spec.chunking }))
                : undefined;
              // A rebuild with the chunking every pipeline already has would build the same chunks.
              if (
                replacedChunking?.every(
                  (r) => JSON.stringify(r.chunking) === JSON.stringify(chunking),
                )
              )
                throw new Refusal(409, t('operations.switchSameChunking'), 'chunking');
              const n =
                existing.reduce((max, e) => Math.max(max, Number(e.id.split(':').pop()) || 0), 0) +
                1;
              const id = `${shortOf(g.tenant, item.id)}:${n}`;
              const at = now().toISOString();
              const reason = reasonFrom(c);
              const spec: EngineSwitchSpec = {
                dataset: item.id,
                from: String(item.spec.endpoint),
                to: plan.target.id,
                method,
                state: 'running',
                reason,
                ...(plan.embedding ? { embedding: plan.embedding } : {}),
                ...(datasetOptions ? { options: datasetOptions } : {}),
                ...(chunking && replacedChunking ? { chunking, replacedChunking } : {}),
                ...(copy ? { copy } : {}),
                estimate: {
                  costNok: estimate[method].costNok,
                  durationMinutes: estimate[method].durationMinutes,
                },
                progress: { percent: 0, documents: 0 },
                attempt: 1,
                // Generations on the knowledge server are its partitions, unique across datasets.
                generation: knowledge ? catalog.newGeneration() : `switch-${n}-1`,
                startedAt: at,
                startedBy: actor(g.principal.actor ?? g.principal),
                updatedAt: at,
                ...(knowledge ? { runs: [] } : { heartbeatAt: at }),
                datasetVersion: item.version,
                decisions: [],
                cleanup: [],
                ...(deps.modelAdmission?.(g.principal) ? { modelsAdmitted: true } : {}),
              };
              const saved = await inTask(
                c,
                g.principal,
                g.tenant,
                'platform.engine-switch.start',
                `engine-switch:${id}`,
                reason,
                () =>
                  appendVersion(store, {
                    kind,
                    scope: g.tenant,
                    id,
                    spec,
                    deleted: false,
                    by: actor(g.principal.actor ?? g.principal),
                    reason,
                    at,
                    ifVersion: 0,
                  }),
              );
              if (!knowledge) {
                launch(g.tenant, id, spec.generation, spec.attempt);
                return c.json(viewOf(saved), 202);
              }
              await startRuns(g.tenant, id, actor(g.principal.actor ?? g.principal), g.principal);
              const latest = (await store.history(kind, g.tenant, id)).at(-1) ?? saved;
              return c.json(viewOf(latest), 202);
            } catch (error) {
              return refusalResponse(c, error);
            }
          });

          const withSwitch = async (
            c: Context,
            right?: 'manage-datasets',
          ): Promise<
            | { response: Response }
            | {
                principal: Principal;
                tenant: string;
                item: CatalogItem;
                entry: ConfigEntry<unknown>;
              }
          > => {
            const g = await guard(c, right);
            if ('response' in g) return g;
            const item = ownDataset(g.tenant, c.req.param('id') ?? '');
            const entry = item && (await entryOf(g.tenant, item, c.req.param('sid') ?? ''));
            if (!item || !entry) return { response: problem(c, 404, 'Not found') };
            return { ...g, item, entry };
          };

          app.get(`${base}/engine-switches/:sid`, async (c) => {
            const g = await withSwitch(c);
            if ('response' in g) return g.response;
            return c.json(await withAdmission(g.entry));
          });

          // Admits the switch's open runs again from now, so a fill longer than a day goes on (ADR 0033).
          app.post(`${base}/engine-switches/:sid/readmit`, async (c) => {
            const g = await withSwitch(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const reason = reasonFrom(c);
            if (!isReasonLongEnough(reason))
              return problem(c, 400, 'Begrunnelsen er for kort', [
                { path: 'change-reason', message: reasonTooShort },
              ]);
            const by = actor(g.principal.actor ?? g.principal);
            const state = (g.entry.spec as EngineSwitchSpec).state;
            const done = await inTask(
              c,
              g.principal,
              g.tenant,
              'platform.engine-switch.readmit',
              `engine-switch:${g.entry.id}`,
              reason,
              async () => {
                const open = await openRunsOf(g.entry.spec as EngineSwitchSpec);
                if (open.length === 0)
                  throw new Refusal(409, 'Byttet har ingen åpne kjøringer.', 'state', state);
                for (const run of open) {
                  const admitted = await deps.ingestion.readmit({
                    dataset: g.item.id,
                    execution: run.id,
                    by,
                    principal: g.principal,
                  });
                  if (!admitted.ok)
                    throw new Refusal(
                      admitted.errors.some((e) => e.path === 'principal') ? 403 : 409,
                      admitted.errors[0]?.message ?? 'Kjøringen kunne ikke slippes inn igjen.',
                      'state',
                      state,
                    );
                }
                return g.entry;
              },
            ).catch((error: unknown) => refusalResponse(c, error));
            if (done instanceof Response) return done;
            return c.json(await withAdmission(done));
          });

          app.post(`${base}/engine-switches/:sid/retry`, async (c) => {
            const g = await withSwitch(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const state = (g.entry.spec as EngineSwitchSpec).state;
            const retried = reasonFrom(c);
            const saved = await inTask(
              c,
              g.principal,
              g.tenant,
              'platform.engine-switch.retry',
              `engine-switch:${g.entry.id}`,
              retried,
              async () => {
                const done = await update(
                  g.tenant,
                  g.entry.id,
                  (s) => {
                    if (s.state !== 'failed') return undefined;
                    const attempt = s.attempt + 1;
                    const rest = { ...s };
                    delete rest.error;
                    delete rest.modelsAdmitted;
                    // Into the knowledge database the generation is kept: a failed fill writes on
                    // into it, and a failed comparison compares again (ADR 0025).
                    if (intoKnowledge(s))
                      return {
                        ...rest,
                        attempt,
                        ...(s.filled
                          ? { state: 'comparing', heartbeatAt: now().toISOString() }
                          : {
                              state: 'running',
                              runs: [],
                              earlierRuns: [...(s.earlierRuns ?? []), ...(s.runs ?? [])],
                            }),
                      };
                    return {
                      ...rest,
                      ...(deps.modelAdmission?.(g.principal) ? { modelsAdmitted: true } : {}),
                      state: 'running',
                      attempt,
                      generation: `switch-${g.entry.id.split(':').pop()}-${attempt}`,
                      progress: { percent: 0, documents: 0 },
                      heartbeatAt: now().toISOString(),
                      cleanup: [...s.cleanup, { endpoint: s.to, generation: s.generation }],
                    };
                  },
                  actor(g.principal.actor ?? g.principal),
                  retried,
                );
                if (!done)
                  throw new Refusal(
                    409,
                    'Bare et bytte som har stoppet kan prøves på nytt.',
                    'state',
                    state,
                  );
                return done;
              },
            ).catch((error: unknown) => refusalResponse(c, error));
            if (saved instanceof Response) return saved;
            const retriedSpec = saved.spec as EngineSwitchSpec;
            if (intoKnowledge(retriedSpec) && retriedSpec.state === 'running') {
              await startRuns(
                g.tenant,
                g.entry.id,
                actor(g.principal.actor ?? g.principal),
                g.principal,
              );
              const latest = (await store.history(kind, g.tenant, g.entry.id)).at(-1) ?? saved;
              return c.json(viewOf(latest), 202);
            }
            launch(g.tenant, g.entry.id, retriedSpec.generation, retriedSpec.attempt);
            return c.json(viewOf(saved), 202);
          });

          app.post(`${base}/engine-switches/:sid/cancel`, async (c) => {
            const g = await withSwitch(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const reason = reasonFrom(c);
            const by = actor(g.principal.actor ?? g.principal);
            const state = (g.entry.spec as EngineSwitchSpec).state;
            const saved = await inTask(
              c,
              g.principal,
              g.tenant,
              'platform.engine-switch.cancel',
              `engine-switch:${g.entry.id}`,
              reason,
              async () => {
                const done = await update(
                  g.tenant,
                  g.entry.id,
                  (s) =>
                    openStates.includes(s.state)
                      ? {
                          ...s,
                          state: 'cancelled',
                          decisions: [
                            ...s.decisions,
                            { action: 'cancel', by, at: now().toISOString(), reason },
                          ],
                          cleanup: [...s.cleanup, { endpoint: s.to, generation: s.generation }],
                        }
                      : undefined,
                  by,
                  reason,
                );
                if (!done) throw new Refusal(409, 'Byttet er allerede avsluttet.', 'state', state);
                return done;
              },
            ).catch((error: unknown) => refusalResponse(c, error));
            if (saved instanceof Response) return saved;
            stop(g.tenant, g.entry.id);
            for (const run of (g.entry.spec as EngineSwitchSpec).runs ?? [])
              await deps.ingestion
                .cancel({ dataset: g.item.id, execution: run, by })
                .catch(() => undefined);
            return c.json(viewOf(saved));
          });

          app.post(`${base}/engine-switches/:sid/activate`, async (c) => {
            const g = await withSwitch(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const spec = g.entry.spec as EngineSwitchSpec;
            const reason = reasonFrom(c);
            if (spec.state !== 'ready')
              return problem(c, 409, 'Byttet er ikke klart til å tas i bruk.', [
                { path: 'state', message: spec.state },
              ]);
            const minimum = minimumReason(spec);
            if (reason.length < minimum)
              return problem(c, 400, 'Begrunnelsen er for kort', [
                { path: 'change-reason', message: `Begrunnelsen må ha minst ${minimum} tegn.` },
              ]);
            // A sent-back fill run still open would be forgotten by activating (issue 598).
            const runs = await Promise.all(
              (spec.runs ?? []).map((id) => deps.ingestion.execution(id)),
            );
            if (runs.some((r) => r?.status === 'queued' || r?.status === 'running'))
              return problem(c, 409, 'En kjøring i byttet går fortsatt.', [
                { path: 'runs', message: 'En kjøring i byttet går fortsatt.' },
              ]);
            if (g.item.version !== spec.datasetVersion)
              return problem(c, 409, 'Datasettet er endret siden byttet startet.', [
                { path: 'dataset', message: `version ${g.item.version}` },
              ]);
            if (intoKnowledge(spec)) {
              if (spec.copy?.documents)
                return problem(c, 409, t('operations.switchCopySubset'), [
                  { path: 'documents', message: t('operations.switchCopySubset') },
                ]);
              // What the start refused, such as a second pipeline, is refused again before the
              // refresh; a copy's refresh is a copy again, so the dataset's pipelines do not run.
              const refused =
                spec.method === 'copy' ? undefined : await knowledgeProblem(g.tenant, g.item);
              if (refused) return problem(c, 409, refused, [{ path: 'method', message: refused }]);
              const by = actor(g.principal.actor ?? g.principal);
              const saved = await inTask(
                c,
                g.principal,
                g.tenant,
                'platform.engine-switch.activate',
                `engine-switch:${g.entry.id}`,
                reason,
                async () => {
                  const done = await update(
                    g.tenant,
                    g.entry.id,
                    (s) => {
                      if (s.state !== 'ready') return undefined;
                      const rest = { ...s };
                      delete rest.error;
                      return {
                        ...rest,
                        state: 'activating',
                        runs: [],
                        decisions: [
                          ...s.decisions,
                          { action: 'activate', by, at: now().toISOString(), reason },
                        ],
                      };
                    },
                    by,
                    reason,
                  );
                  if (!done)
                    throw new Refusal(
                      409,
                      'Byttet er ikke klart til å tas i bruk.',
                      'state',
                      spec.state,
                    );
                  return done;
                },
              ).catch((error: unknown) => refusalResponse(c, error));
              if (saved instanceof Response) return saved;
              // The refresh writes what changed in the source since the fill; the minute timer publishes after it.
              await startRuns(g.tenant, g.entry.id, by, g.principal);
              const latest = (await store.history(kind, g.tenant, g.entry.id)).at(-1) ?? saved;
              return c.json(viewOf(latest), 202);
            }
            let route: IndexWriterRoute;
            try {
              route = deps.writers.openAt(
                spec.dataset,
                spec.to,
                { signal: AbortSignal.timeout(1000) },
                overridesOf(spec),
              );
            } catch (error) {
              return problem(c, 409, error instanceof Error ? error.message : String(error));
            }
            const next: Record<string, unknown> = {
              ...g.item.spec,
              endpoint: spec.to,
              options: route.dataset.options,
              ...(route.dataset.embedding ? { embedding: route.dataset.embedding } : {}),
            };
            const by = actor(g.principal.actor ?? g.principal);
            const at = now();
            const keptUntil = new Date(
              at.getTime() + retentionDays(g.tenant) * 86_400_000,
            ).toISOString();
            let saved: ConfigEntry<unknown> | undefined;
            const result = await publish(
              g.principal,
              g.tenant,
              g.item,
              next,
              reason,
              spec.datasetVersion,
              async (published) => {
                saved = await update(
                  g.tenant,
                  g.entry.id,
                  (s) => ({
                    ...s,
                    state: 'active',
                    previous: {
                      endpoint: s.from,
                      keptUntil,
                      catalogVersion: s.datasetVersion,
                      spec: g.item.spec,
                    },
                    activatedVersion: published.version,
                    decisions: [
                      ...s.decisions,
                      { action: 'activate', by, at: at.toISOString(), reason },
                    ],
                  }),
                  by,
                  reason,
                );
              },
            );
            c.header('genai-task', result.task);
            if (!result.ok)
              return problem(
                c,
                result.errors.some((e) => e.path === 'if-match')
                  ? 409
                  : result.errors.some((e) => e.path === 'principal')
                    ? 403
                    : 400,
                'Søkemotoren kunne ikke tas i bruk',
                result.errors.map((e) => ({ path: e.path, message: e.message })),
              );
            return c.json(viewOf(saved ?? g.entry));
          });

          app.post(`${base}/engine-switches/:sid/rollback`, async (c) => {
            const g = await withSwitch(c, 'manage-datasets');
            if ('response' in g) return g.response;
            const spec = g.entry.spec as EngineSwitchSpec;
            const reason = reasonFrom(c);
            if (spec.state !== 'active' || !spec.previous)
              return problem(c, 409, 'Bare en søkemotor som er tatt i bruk kan byttes tilbake.', [
                { path: 'state', message: spec.state },
              ]);
            if (new Date(spec.previous.keptUntil).getTime() <= now().getTime())
              return problem(c, 409, 'Den forrige søkemotoren er ikke lenger beholdt.', [
                { path: 'keptUntil', message: spec.previous.keptUntil },
              ]);
            if (!previousExists(g.tenant, spec.from))
              return problem(c, 409, 'Den forrige søkemotoren finnes ikke lenger.', [
                { path: 'from', message: spec.from },
              ]);
            if (!isReasonLongEnough(reason))
              return problem(c, 400, 'Begrunnelsen er for kort', [
                { path: 'change-reason', message: reasonTooShort },
              ]);
            if (g.item.version !== spec.activatedVersion)
              return problem(c, 409, 'Datasettet er endret siden søkemotoren ble tatt i bruk.', [
                { path: 'dataset', message: `version ${g.item.version}` },
              ]);
            const history = await catalog.history('dataset', g.item.id);
            const before =
              (history.find((v) => v.version === spec.previous?.catalogVersion)?.spec as
                Record<string, unknown> | undefined) ?? spec.previous.spec;
            const by = actor(g.principal.actor ?? g.principal);
            // Pipelines first: a failed save leaves the rebuild active, to roll back again.
            const rechunked = await rechunk(
              g.tenant,
              spec,
              spec.replacedChunking ?? [],
              reason,
            ).then(
              () => undefined,
              (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            if (rechunked !== undefined)
              return problem(c, 409, t('operations.switchRechunkFailed'), [
                { path: 'pipelines', message: rechunked },
              ]);
            let saved: ConfigEntry<unknown> | undefined;
            const result = await publish(
              g.principal,
              g.tenant,
              g.item,
              before,
              reason,
              spec.activatedVersion ?? g.item.version,
              async () => {
                saved = await update(
                  g.tenant,
                  g.entry.id,
                  (s) => ({
                    ...s,
                    state: 'rolled_back',
                    decisions: [
                      ...s.decisions,
                      { action: 'rollback', by, at: now().toISOString(), reason },
                    ],
                    cleanup: [...s.cleanup, { endpoint: s.to, generation: s.generation }],
                  }),
                  by,
                  reason,
                );
              },
            );
            c.header('genai-task', result.task);
            if (!result.ok) {
              // The rebuild stays active, so its pipelines chunk as it was filled again.
              await rechunk(g.tenant, spec, rebuiltChunkings(spec), reason).catch(() => undefined);
              return problem(
                c,
                result.errors.some((e) => e.path === 'if-match') ? 409 : 400,
                'Den forrige søkemotoren kunne ikke tas i bruk igjen',
                result.errors.map((e) => ({ path: e.path, message: e.message })),
              );
            }
            return c.json(viewOf(saved ?? g.entry));
          });
        };
        register('/tenants/:tenant/datasets/:id', tenantGuard);
        register('/operator/datasets/:id', operatorGuard);

        const interval = options.sweepIntervalMs ?? 60 * 60_000;
        void sweep().catch(() => undefined);
        if (interval > 0) {
          const timer = setInterval(() => void sweep().catch(() => undefined), interval);
          timer.unref?.();
          const watch = setInterval(
            () => void follow().catch(() => undefined),
            Math.max(heartbeatMs, staleAfterMs / 2),
          );
          watch.unref?.();
        }
      },
    };
  };

export const engineSwitchesModule = createEngineSwitchesModule();
