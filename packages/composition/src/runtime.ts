import { AsyncLocalStorage } from 'node:async_hooks';
import { discoverWithRetry } from './discovery-retry.js';
import { withFollowUps } from './follow-ups.js';
import { heldBackBy, withGuarantees } from './guarantees.js';
import {
  unitPricesFor,
  type PriceSpec,
  type PriceUnit,
  type Principal,
  type Ref,
  type Usage,
} from '@genai/contracts';
import {
  platformSettings,
  SettingsRegistry,
  strategyKey,
  type CompiledCapability,
  type DefinitionStore,
  type InvalidStoredDefinition,
  type PluginSchemas,
  type Residency,
  type FlowFinder,
  type SkillFinder,
  type StepFlowDefinition,
  takesConversationFiles,
} from '@genai/definitions';
import {
  guardrailSchemas,
  guardStrategy,
  piiSafeEventLog,
  type CustomRuleHooks,
  type PiiCategory,
} from '@genai/guardrails';
import { withHooks } from '@genai/hooks';
import {
  batchCapabilityFor,
  batchStrategy,
  serviceLifecycleKind,
  type KeptDocumentStore,
  type KeptJob,
} from '@genai/jobs';
import {
  CapabilityRegistry,
  checkCapability,
  createGate,
  type CallScope,
  createKernel,
  InMemoryProviderObjects,
  type Capability as KernelCapability,
  type EventLog,
  type GateOptions,
  type Kernel,
  type KernelOptions,
  type MediaOutputConfig,
  type ProviderObjectStore,
  type PolicyDecisionPoint,
  type PortContext,
  type PortProvider,
  type SecretResolver,
  type StateStore,
  type Strategy,
  type TaskStore,
  type FederatedTokens,
  type TokenProviders,
} from '@genai/kernel';
import { BlobPortProvider, InMemoryBlobStore, type BlobStore } from '@genai/port-blob';
import { blobMediaInput, blobMediaOutput, mediaOutputConfigOf } from './media-output.js';
import { EmbeddingRouter, type EmbeddingAdapter } from '@genai/port-embedding';
import {
  IndexWriterRouter,
  parseKnowledgeCatalog,
  type DatasetConfig,
  type IndexWriterAdapter,
  type KnowledgeAdapter,
  type KnowledgePort,
} from '@genai/port-knowledge';
import {
  liveSession,
  liveSessionConfig,
  loadDescriptors,
  SessionChannels,
  type DescriptorRegistry,
} from '@genai/operations';
import { liveDescriptors } from './operation-descriptors.js';
import {
  migratedCatalog,
  migrateConnections,
  registryApiFor,
  withLegacyCatalogs,
} from './connection-migration.js';
import { migratePrices, perThousandPrices } from './prices.js';
import {
  apiRegistry,
  ModelError,
  ModelRouter,
  type LearnResult,
  type BuiltInApi,
  type OperationPort,
  type ProcessorRecordCheck,
  parseCatalog,
  type Capability,
  type ModelClassificationStore,
  type DiscoveredModelStore,
  defaultDiscoveryGraceMs,
  inMemoryDiscoveredModels,
  type ModelClassification,
} from '@genai/port-model';
import { parseRerankCatalog, type RerankAdapter, RerankRouter } from '@genai/port-rerank';
import {
  parseToolRef,
  refusingToolSource,
  sharedToolSource,
  textOf,
  ToolRegistry,
  type ToolSource,
} from '@genai/port-tools';
import { A2aToolSource } from '@genai/providers-a2a-client';
import { anthropicMessages } from '@genai/providers-anthropic';
import {
  ConnectionToolSources,
  EgressGuard,
  InMemoryConnections,
  McpToolSource,
  type ConnectionRegistry,
  type EgressOptions,
} from '@genai/providers-mcp-client';
import {
  azureDeployments,
  openAiChat,
  openAiEmbeddings,
  openAiModels,
} from '@genai/providers-openai';
import { OpenApiToolSource } from '@genai/providers-openapi-tools';
import { pgvectorEngine, privateSpaceReads, type KnowledgePools } from '@genai/providers-pgvector';
import {
  createAgentRetrieval,
  createRagRetrieval,
  retrievalConfig,
  sourceFacts,
} from '@genai/retrieval';
import { agentLoopConfig, createAgentLoop, type QueryVocabulary } from '@genai/strategy-agent-loop';
import { createRagSingleShot, ragConfig } from '@genai/strategy-rag';
import {
  createRemoteAgent,
  type RegisteredAgent,
  createRemoteTransport,
  remoteAgentConfig,
} from '@genai/strategy-remote';
import { singleCall, singleCallConfig } from '@genai/strategy-single-call';
import {
  builtinBlocks,
  createStepFlow,
  stepFlowConfig,
  withRefineTurn,
} from '@genai/strategy-step-flow';
import { z as zod, type z } from 'zod';
import {
  CatalogRegistry,
  type CatalogPolicy,
  type CatalogReferences,
  type EffectiveCatalogs,
} from './catalog-registry.js';
import {
  InMemoryConfigEntryStore,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';
import type { DatasetDrops } from './dataset-drops.js';
import { withDocumentScope } from './document-scope.js';
import { withLeftOutDocuments } from './left-out.js';
import { mayUseModels, withModelAdmission } from './lockdown.js';
import { outsideRun } from './outside-run.js';
import { operationGovernance } from './operation-governance.js';
import {
  operationTryPolicy,
  operationTryRunner,
  operationTryStrategy,
  type TryExchanges,
  type EnvironmentTier,
} from './operation-try.js';
import {
  failureLoggingEventLog,
  loggedEmbedders,
  loggedModels,
  throttleLoggedFetch,
  type ApiLog,
} from './failure-log.js';
import {
  guardedSend,
  httpSearchAdapter,
  mcpClientCall,
  mcpSearchAdapter,
} from './external-search.js';
import { skillDecorator, skillResolver } from './skills.js';
import { createHookRuntime, type HookSender } from './hook-runtime.js';
import {
  ContextualKnowledgeRouter,
  portContexts,
  routerCatalog,
  knowledgeServerEndpoints,
  withoutKnowledgeServer,
} from './knowledge-context.js';
import { sharedRecipeFinder } from './recipe-shares.js';
import {
  datasetPorts,
  narrowedKnowledge,
  openRetrievalPorts,
  runSourcesOf,
  nothingToSearch,
  searchesAnything,
  usingRetrievalPorts,
  type RuntimeConfig,
} from './retrieval-ports.js';
import type { KeptSearchDeps } from './kept-search.js';
import { embedOnRun, type ConversationFileDeps } from './conversation-files.js';
import { serviceFactsLookup, type ServiceFactsDeps } from './service-facts.js';
import { stateOrganisationTool } from './state-organisation-tool.js';
import { MemoryStateAccounts, type StateAccountsStore } from './state-accounts-store.js';
import { stateAccountsTool } from './state-accounts-tool.js';
import { MemoryStortinget, type StortingetStore } from './stortinget-store.js';
import { stortingetTool } from './stortinget-tool.js';
import { platformTools } from './platform-tools.js';
import { createGuardrailRuleRegistry, resolveRules } from './scoped-registry.js';
import {
  agentStepSettings,
  answerLanguageFor,
  houseStyleFor,
  withSettings,
  withSourcesSetting,
} from './settings-runtime.js';
import type { TenantSecretVault } from './tenant-secrets.js';
import { userPreferenceReader } from './user-preferences.js';

const tenantCallScope = (): CallScope => {
  const tenants = new AsyncLocalStorage<string>();
  return { run: (tenant, send) => tenants.run(tenant, send), tenant: () => tenants.getStore() };
};

export const defaultServiceLimits = { deadlineMs: 300_000, budget: { inputTokens: 2_000_000 } };

export const strategyModelNeeds = new Map<string, Capability[]>([
  [strategyKey('agent-loop', 1), ['tools', 'json-schema']],
  [strategyKey('rag-single-shot', 1), ['json-schema']],
  [strategyKey('single-call', 1), []],
  [strategyKey('remote-agent', 1), []],
  [strategyKey('step-flow', 1), ['json-schema']],
  [strategyKey('live-session', 1), []],
]);

export const strategyDatasetNeeds = new Set([strategyKey('rag-single-shot', 1)]);

export const inMemoryClassifications = (): ModelClassificationStore => {
  const saved: Record<string, ModelClassification> = {};
  return {
    load: async () => structuredClone(saved),
    save: async (id, c) => {
      saved[id] = structuredClone(c);
    },
  };
};

export interface ModelDiscoverySettings {
  graceMs?: number;
  relistMs?: number;
}

export const defaultModelDiscovery = {
  graceMs: defaultDiscoveryGraceMs,
  relistMs: 30 * 60 * 1000,
} satisfies Required<ModelDiscoverySettings>;

const relistClaim = 'model-relist';

export interface Catalogs {
  models: unknown;
  knowledge: unknown;
  /** Rerankers on engines without an API; a reranker whose engine has an API moves into the model catalogue. */
  rerank: unknown;
  /** An embedding catalogue from before ADR 0048; its embedders move into the model catalogue. */
  embeddings?: unknown;
}

export interface QuarantinedDefinition extends InvalidStoredDefinition {
  at: string;
}

export interface CapabilityContext {
  compiled: CompiledCapability;
  definition: unknown;
  origin: 'service';
}

export type CapabilityDecorator = (
  capability: KernelCapability,
  context: CapabilityContext,
) => Promise<KernelCapability>;

export interface PolicyParts {
  namesOf(ref: Ref): string[];
  catalog(): CatalogRegistry | undefined;
}

const draftRefusal =
  'a call-operation step runs only in a published service version, not in a draft';

/** The described port for published service versions only; a draft cannot run a call-operation step. */
export const publishedOnly = (
  provider: PortProvider<OperationPort>,
  published: (task: string) => Promise<boolean>,
): PortProvider<OperationPort> => ({
  open: (ref, ctx) => {
    const port = provider.open(ref, ctx);
    return {
      info: () => port.info(),
      call: async (descriptor, input) => {
        if (!(await published(ctx.task))) throw new ModelError('refused', draftRefusal);
        return port.call(descriptor, input);
      },
      ...(port.stream
        ? {
            stream: async function* (descriptor, input) {
              if (!(await published(ctx.task))) throw new ModelError('refused', draftRefusal);
              yield* (port.stream as NonNullable<OperationPort['stream']>)(descriptor, input);
            },
          }
        : {}),
      ...(port.session
        ? {
            session: async (descriptor, input, io) => {
              if (!(await published(ctx.task))) throw new ModelError('refused', draftRefusal);
              return (port.session as NonNullable<OperationPort['session']>)(descriptor, input, io);
            },
          }
        : {}),
    };
  },
});

export interface RuntimeInput {
  platformTenant: string;
  /** Keep the user's own text in what a run logs the model got: dev mode with content on only. */
  contextText?: boolean;
  catalogs: Catalogs;
  secrets: SecretResolver;
  vault: TenantSecretVault;
  configEntries?: ConfigEntryStore;
  /** Finished drops of deleted datasets on the knowledge database, which free their ids (issue 250). */
  datasetDrops?: Pick<DatasetDrops, 'dropped'>;
  settings?: SettingsRegistry;
  definitions: (
    plugins: PluginSchemas,
    sharedSkill?: SkillFinder,
    sharedFlow?: FlowFinder,
  ) => DefinitionStore;
  policy: PolicyDecisionPoint | ((parts: PolicyParts) => PolicyDecisionPoint);
  admitsModelUse?: (principal: Principal) => boolean;
  modelQuota?: GateOptions['quota'];
  modelQuotaReturned?: KernelOptions['quotaReturned'];
  environmentTier?: EnvironmentTier;
  descriptors?: DescriptorRegistry;
  published?: (capabilityId: string) => boolean;
  log: EventLog;
  tasks: TaskStore;
  state?: StateStore;
  observe?: (log: EventLog) => EventLog;
  tokenProviders?: TokenProviders;
  federatedTokens?: FederatedTokens;
  egress?: EgressOptions;
  blobStore?: BlobStore;
  mediaOutput?: MediaOutputConfig;
  connections?: ConnectionRegistry;
  modelClassifications?: ModelClassificationStore;
  discoveredModels?: DiscoveredModelStore;
  modelDiscovery?: ModelDiscoverySettings;
  knowledgeServer?: KnowledgePools;
  /** Each person's own kept documents, searched in their own chat turns (ADR 0077). */
  keptDocuments?: Pick<
    KeptDocumentStore,
    'userOf' | 'touch' | 'markTurn' | 'conversationFiles' | 'deleting' | 'list' | 'listProject'
  >;
  /** Sends `kept.read` for a conversation file its run embedded, so the worker writes it (#1170). */
  sendKeptRead?: (job: KeptJob) => Promise<unknown>;
  /** The stored copy of DFØ's state accounts that state-accounts@1 sums (ADR 0082); in memory when left out. */
  stateAccounts?: StateAccountsStore;
  /** The stored copy of Stortinget's cases and written questions that stortinget@1 reads (ADR 0082); in memory when left out. */
  stortinget?: StortingetStore;
  knowledgeGuard?: () => void;
  /** Search engines beside the built-in ones, such as a test's in-memory engine. */
  knowledgeEngines?: { adapter: KnowledgeAdapter; writer: IndexWriterAdapter }[];
  embeddingAdapters?: EmbeddingAdapter[];
  /** Rerank engines for rerankers without an API; none is built in (ADR 0048). */
  rerankAdapters?: RerankAdapter[];
  processorRecords?: ProcessorRecordCheck;
  catalogPolicy?: CatalogPolicy;
  prices?: Record<string, unknown>;
  ruleSeed?: { id: string; spec: unknown; mandatory?: boolean }[];
  hookSender?: HookSender;
  serviceLimits?: { deadlineMs?: number; budget?: Usage };
  decorate?: CapabilityDecorator;
  decorateAfter?: (store: DefinitionStore) => CapabilityDecorator;
  wrapStrategy?: (strategy: Strategy) => Strategy;
  extraStrategies?: (parts: ExtraStrategyParts) => Strategy[];
  extraStrategyConfigs?: [key: string, config: z.ZodType][];
  platformCapabilities?: KernelCapability[];
  now?: () => Date;
  onWarning?: (message: string) => void;
  logger?: ApiLog;
  logFailureMessages?: boolean;
  derivedCatalog?: (entries: ConfigEntry<unknown>[]) => ConfigEntry<unknown>[];
  sharedTools?: (connection: string) => string | undefined;
  toolCallRefusal?: (
    ctx: PortContext,
    connection: { tenant: string; id: string },
  ) => Promise<string | undefined>;
  lastImport?: (dataset: string) => Promise<string | undefined>;
  /** The owner organisation's name for the service-facts@1 tool (ADR 0068). */
  organisationName?: ServiceFactsDeps['organisationName'];
  agentVocabulary?: QueryVocabulary;
  endpointFetch?: (endpoint: string) => typeof fetch | undefined;
  foreignFetch?: (hosts: string[]) => typeof fetch;
  providerObjects?: ProviderObjectStore;
  liveSessions?: SessionChannels;
  agents?: (id: string) => RegisteredAgent | undefined;
}

export interface ExtraStrategyParts {
  models: ModelRouter;
  knowledge: ContextualKnowledgeRouter;
  plugins: () => PluginSchemas;
  kernel: () => Kernel;
}

const pinnedSuffix = /@\d+$/;

export const referencesOf = (configs: unknown[]): CatalogReferences => {
  const found: CatalogReferences = {
    models: new Set(),
    datasets: new Set(),
    rerankers: new Set(),
  };
  for (const raw of configs) {
    const config = (raw ?? {}) as {
      model?: Record<string, unknown>;
      knowledge?: { datasets?: { dataset?: string }[]; reranker?: string };
    };
    for (const [key, value] of Object.entries(config.model ?? {})) {
      if (key === 'tenant') continue;
      if (typeof value === 'string') found.models.add(value);
      else if (value && typeof value === 'object')
        for (const v of Object.values(value)) if (typeof v === 'string') found.models.add(v);
    }
    for (const d of config.knowledge?.datasets ?? []) if (d.dataset) found.datasets.add(d.dataset);
    if (config.knowledge?.reranker) {
      found.rerankers.add(config.knowledge.reranker);
      found.models.add(config.knowledge.reranker);
    }
  }
  return found;
};

export const liveServiceReferences = async (
  capabilities: CompiledCapability[],
  entries: Pick<ConfigEntryStore, 'latest'>,
): Promise<CatalogReferences> => {
  const archived = new Set(
    (await entries.latest({ kind: serviceLifecycleKind }))
      .filter((e) => !e.deleted && (e.spec as { state?: string } | null)?.state === 'archived')
      .map((e) => `${e.scope}/${e.id}`),
  );
  return referencesOf(
    capabilities
      .filter((c) => !archived.has(`${c.service.tenant}/${c.service.id}`))
      .map((c) => c.capability.config),
  );
};

/** The adapters every runtime has; `gate@1` needs a lane for each kind they implement. */
export const builtInModelAdapters = [openAiChat, anthropicMessages];
export const builtInEmbeddingAdapters = [openAiEmbeddings];

export const createRuntime = async (input: RuntimeInput) => {
  const { platformTenant, vault } = input;
  const configEntries = input.configEntries ?? new InMemoryConfigEntryStore();
  const settings = input.settings ?? new SettingsRegistry(platformSettings);
  const catalogSecrets = vault.resolver(input.secrets);

  const rules = createGuardrailRuleRegistry({
    store: configEntries,
    ...(input.ruleSeed ? { seed: input.ruleSeed } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
  const searchGuard = new EgressGuard(input.egress ?? {});
  const searchAdapters: KnowledgeAdapter[] = [
    httpSearchAdapter(guardedSend(searchGuard)) as KnowledgeAdapter,
    mcpSearchAdapter(mcpClientCall(searchGuard)) as KnowledgeAdapter,
  ];
  const late: {
    kernel?: Kernel;
    store?: DefinitionStore;
    mcp?: ConnectionToolSources;
    connectionTools?: ToolSource;
    registry?: CapabilityRegistry;
  } = {};
  const ruleHooks: CustomRuleHooks = {
    resolve: async (ctx, entries) =>
      (await resolveRules(rules, ctx.capability.tenant, entries)).map((r) => ({
        ...r,
        owner: r.owner ?? ctx.capability.tenant,
      })),
    external: async (ctx, rule, text) => {
      const { name, version } = parseToolRef(rule.tool);
      const owner = rule.owner ?? ctx.capability.tenant;
      const portContext: PortContext = {
        tenant: owner,
        principal: ctx.principal,
        task: ctx.task,
        capability: ctx.capability.id,
        signal: ctx.signal,
        meter: async () => undefined,
      };
      const tool = late.connectionTools?.resolve(name, version, portContext, owner);
      if (!tool) throw new Error(`no tool ${rule.tool} for ${owner}`);
      const result = await tool.call({ text });
      if (result.isError) throw new Error('the check failed');
      const verdict = JSON.parse(textOf(result)) as { allow?: unknown; message?: unknown };
      if (typeof verdict.allow !== 'boolean') throw new Error('the check gave no verdict');
      return {
        allow: verdict.allow,
        ...(typeof verdict.message === 'string' ? { message: verdict.message } : {}),
      };
    },
  };
  const hookRuntime = createHookRuntime({
    store: configEntries,
    secrets: catalogSecrets,
    ...(input.hookSender ? { send: input.hookSender } : {}),
  });

  const modelAdapters = builtInModelAdapters;
  const discoverySources = [azureDeployments, openAiModels];
  const embeddingAdapters = [...builtInEmbeddingAdapters, ...(input.embeddingAdapters ?? [])];
  const rerankAdapters = input.rerankAdapters ?? [];
  const portApis: BuiltInApi[] = [
    ...embeddingAdapters.map((a) => ({
      id: a.api.id,
      kind: 'embed',
      family: a.api.family,
      modelOptions: a.modelOptions as unknown as z.ZodObject,
      units: ['input-token', 'request'] as PriceUnit[],
    })),
    ...rerankAdapters.flatMap((a) =>
      a.api
        ? [
            {
              id: a.api.id,
              kind: 'rerank',
              family: a.api.family,
              modelOptions: a.rerankerOptions as unknown as z.ZodObject,
              units: ['request'] as PriceUnit[],
            },
          ]
        : [],
    ),
  ];
  const descriptors = liveDescriptors(input.descriptors ?? loadDescriptors(), configEntries);
  await descriptors.refresh();
  const folded = withLegacyCatalogs(
    input.catalogs.models,
    input.catalogs.embeddings,
    input.catalogs.rerank,
    Object.fromEntries(rerankAdapters.flatMap((a) => (a.api ? [[a.engine, a.api]] : []))),
  );
  const rerankSeed = folded.rerank;
  const modelSeed = migratedCatalog(
    folded.models,
    registryApiFor(apiRegistry(modelAdapters, descriptors, portApis)),
  );
  const typedCalls = input.processorRecords ?? 'warn';
  const prices: Record<string, unknown> = input.prices ?? {};
  const unitPrices: Record<string, unknown> = { ...prices };
  const priceSeed = { ...prices };
  const environmentTier = input.environmentTier ?? 'production';
  const governance = operationGovernance(configEntries, environmentTier);
  const blobStore = input.blobStore ?? new InMemoryBlobStore();
  const gate = createGate({
    tier: environmentTier,
    callScope: tenantCallScope(),
    media: blobMediaOutput(input.mediaOutput ?? mediaOutputConfigOf(process.env), blobStore),
    mediaInput: blobMediaInput(blobStore),
    ...(input.admitsModelUse ? { admits: input.admitsModelUse } : {}),
    ...(input.modelQuota ? { quota: input.modelQuota } : {}),
    ...(input.logger
      ? {
          egress: (endpoint: string) =>
            throttleLoggedFetch(
              endpoint,
              input.endpointFetch?.(endpoint) ?? globalThis.fetch,
              input.logger as ApiLog,
            ),
        }
      : input.endpointFetch
        ? { egress: input.endpointFetch }
        : {}),
    outside: outsideRun(input.log, input.now),
  });
  const embedders = new EmbeddingRouter({
    gate,
    descriptors,
    catalog: modelSeed,
    adapters: embeddingAdapters,
    secrets: catalogSecrets,
    priceOf: (id) => unitPricesFor(unitPrices[id], 'embed'),
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    ...(input.federatedTokens ? { federatedTokens: input.federatedTokens } : {}),
  });
  const loggedEmbedderRouter = input.logger
    ? loggedEmbedders(
        embedders,
        input.logger,
        async (task) => (await input.tasks.get(task))?.task.service.capability.id,
      )
    : embedders;
  const embeddingModels = new Set(embedders.describe().map((e) => e.id));
  const smallestEmbedder = () =>
    embedders.describe().sort((a, b) => a.dimensions - b.dimensions || a.id.localeCompare(b.id))[0];
  const embeddingResidency = (model: string) =>
    embedders.describe().find((e) => e.id === model)?.residency;
  const residencyOf = (dataset: string) => knowledge.datasets().get(dataset)?.residency;
  const queryEmbedder = (dataset: DatasetConfig) => ({
    embed: async (texts: string[]) => {
      const model = dataset.embedding?.model;
      if (!model) throw new Error(`dataset ${dataset.id} has no embedding model`);
      const residency = residencyOf(dataset.id);
      const ctx = portContexts.getStore() ?? {
        tenant: platformTenant,
        principal: { kind: 'agency-system' as const, issuer: 'platform', subject: 'search' },
        task: 'search',
        signal: new AbortController().signal,
        meter: async () => undefined,
      };
      const port = loggedEmbedderRouter.open({ kind: 'embedder', id: model }, ctx, {
        ...(residency ? { maxResidency: residency } : {}),
      });
      return (await port.embed(texts)).vectors;
    },
  });
  const pgvector = pgvectorEngine({
    ...(input.knowledgeServer ? { knowledge: input.knowledgeServer } : {}),
    ...(input.knowledgeGuard ? { knowledgeGuard: input.knowledgeGuard } : {}),
    ...(embeddingModels.size > 0 ? { embedder: queryEmbedder } : {}),
    onServerMigrated: (ms) => input.logger?.('knowledge server migrated', { ms }),
  });
  const knowledgeAdapters: KnowledgeAdapter[] = [
    pgvector.adapter as KnowledgeAdapter,
    ...searchAdapters,
    ...(input.knowledgeEngines ?? []).map((e) => e.adapter),
  ];
  const writerAdapters: IndexWriterAdapter[] = [
    pgvector.writer as IndexWriterAdapter,
    ...(input.knowledgeEngines ?? []).map((e) => e.writer),
  ];
  const knowledgeSeed = input.knowledgeServer
    ? input.catalogs.knowledge
    : withoutKnowledgeServer(input.catalogs.knowledge, input.onWarning);
  const providerObjects = input.providerObjects ?? new InMemoryProviderObjects(input.now);
  let followDiscovered = () => {};
  const discoveredModels = input.discoveredModels ?? inMemoryDiscoveredModels();
  const discoverySettings = { ...defaultModelDiscovery, ...input.modelDiscovery };
  const models = new ModelRouter({
    onChange: () => followDiscovered(),
    gate,
    descriptors,
    governance,
    objects: providerObjects,
    ...(input.foreignFetch ? { foreignFetch: input.foreignFetch } : {}),
    catalog: modelSeed,
    adapters: modelAdapters,
    portApis,
    typedCalls,
    onUnrecordedProcessor: (connection, kind) =>
      input.logger?.('model call on a connection without a processor record', {
        connection,
        kind,
        processorRecords: typedCalls,
      }),
    sources: discoverySources,
    ...(input.now ? { now: input.now } : {}),
    classifications: input.modelClassifications ?? inMemoryClassifications(),
    discovered: discoveredModels,
    discoveryGraceMs: discoverySettings.graceMs,
    priceOf: (id) => unitPrices[id] as PriceSpec | undefined,
    secrets: catalogSecrets,
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    ...(input.federatedTokens ? { federatedTokens: input.federatedTokens } : {}),
    onParameterDropped: (model, parameter) =>
      input.logger?.('model rejected a request parameter', { model, parameter }),
  });
  const kindsOf = (id: string) =>
    Object.keys(models.describe().find((m) => m.id === id)?.apis ?? {});
  const knowledge = new ContextualKnowledgeRouter({
    catalog: routerCatalog(knowledgeSeed),
    adapters: knowledgeAdapters,
    secrets: catalogSecrets,
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
  });
  const writers = new IndexWriterRouter({
    catalog: routerCatalog(knowledgeSeed),
    adapters: writerAdapters,
    knowledgeAdapters,
    secrets: catalogSecrets,
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
  });
  const rerank = new RerankRouter({
    gate,
    descriptors,
    catalog: rerankSeed,
    models: modelSeed,
    adapters: rerankAdapters,
    secrets: catalogSecrets,
    priceOf: (id) => unitPricesFor(unitPrices[id], 'rerank'),
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    ...(input.federatedTokens ? { federatedTokens: input.federatedTokens } : {}),
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
  });
  const migrated = await migrateConnections({
    store: configEntries,
    seed: modelSeed,
    apis: models.apis(),
    ...(input.modelClassifications ? { classifications: input.modelClassifications } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
  if (Object.values(migrated).some((n) => n > 0))
    input.logger?.('model connections moved to the shape of ADR 0048', { ...migrated });
  const learnModelCapabilities = async (actor?: Principal): Promise<LearnResult> => {
    const system: Principal = {
      kind: 'agency-system',
      issuer: 'platform',
      subject: 'capability-check',
      tenant: platformTenant,
      ...(actor ? { actor } : {}),
    };
    const result = await models
      .learn({
        tenant: platformTenant,
        principal: mayUseModels(actor) ? withModelAdmission(system) : system,
        task: 'capability-check',
        signal: new AbortController().signal,
        meter: async () => undefined,
      })
      .catch((error: unknown) => {
        input.logger?.('checking what discovered models can do failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return { checked: [], calls: 0, deferred: 0, usage: {} } satisfies LearnResult;
      });
    if (result.calls > 0)
      input.logger?.('checked what discovered models can do', {
        calls: result.calls,
        deferred: result.deferred,
        checked: result.checked.map((c) => `${c.model} ${c.capability} ${c.has ? 'yes' : 'no'}`),
        usage: result.usage,
      });
    return result;
  };
  const tools = new ToolRegistry();
  tools.register(
    stateOrganisationTool({
      configEntries,
      filterFields: async (capability) => {
        const config = late.registry?.all().find((c) => c.descriptor.id === capability)?.config as
          RuntimeConfig | undefined;
        return (config?.knowledge?.datasets ?? []).flatMap(({ dataset }) =>
          Object.keys(
            knowledge.datasets().get(knowledge.resolve(dataset) ?? dataset)?.filters ?? {},
          ),
        );
      },
    }),
  );
  tools.register(stateAccountsTool({ store: input.stateAccounts ?? new MemoryStateAccounts() }));
  tools.register(stortingetTool({ store: input.stortinget ?? new MemoryStortinget() }));
  const connections = input.connections ?? new InMemoryConnections();
  const toolSourceOptions = {
    registry: connections,
    secrets: catalogSecrets,
    guard: new EgressGuard(input.egress ?? {}),
  };
  const mcp = new ConnectionToolSources(connections, [
    new McpToolSource(toolSourceOptions),
    new A2aToolSource(toolSourceOptions),
    new OpenApiToolSource(toolSourceOptions),
  ]);
  late.mcp = mcp;
  const connectionTools: ToolSource = input.toolCallRefusal
    ? refusingToolSource(mcp, input.toolCallRefusal)
    : mcp;
  late.connectionTools = connectionTools;
  tools.addSource(connectionTools);
  const sharedTools = input.sharedTools;
  if (sharedTools)
    tools.addSource(
      sharedToolSource(connectionTools, (name) =>
        sharedTools(name.slice(0, Math.max(name.indexOf('.'), 0))),
      ),
    );
  const blob = new BlobPortProvider(blobStore);

  const factSources = (ports: Record<string, KnowledgePort>) =>
    Object.entries(ports).map(([dataset, port]) => {
      const id = knowledge.resolve(dataset) ?? dataset;
      const known = knowledge.datasets().get(id);
      const lastImport = input.lastImport;
      return {
        id: dataset,
        knowledge: port,
        ...(known?.name ? { name: known.name } : {}),
        ...(known?.description ? { description: known.description } : {}),
        ...(known?.valueTypes ? { valueTypes: known.valueTypes } : {}),
        ...(lastImport ? { lastImport: () => lastImport(id) } : {}),
      };
    });
  const keptReader = input.knowledgeServer?.read ?? input.knowledgeServer?.reader;
  const keptStore = input.keptDocuments;
  const keptSearch: KeptSearchDeps | undefined =
    keptStore && keptReader
      ? {
          reads: privateSpaceReads(keptReader),
          store: keptStore,
          embed: async (ctx, text) => {
            // The same embedder the worker embeds kept documents with; a vector of another is not compared.
            const model = smallestEmbedder()?.id;
            if (!model) return undefined;
            const port = loggedEmbedderRouter.open(
              { kind: 'embedder', id: model },
              {
                tenant: ctx.tenant,
                principal: ctx.principal,
                task: ctx.task,
                capability: ctx.capability.id,
                signal: ctx.signal,
                meter: async () => undefined,
              },
            );
            const [vector] = (await port.embed([text]).catch(() => ({ vectors: [] }))).vectors;
            return vector ? { model, vector } : undefined;
          },
          ...(input.now ? { now: input.now } : {}),
        }
      : undefined;
  // A conversation's files too big for the prompt: embedded on the run, searched in it (#1170).
  const conversationFiles: ConversationFileDeps | undefined =
    keptStore && keptReader && input.sendKeptRead
      ? {
          reads: privateSpaceReads(keptReader),
          store: keptStore,
          blobs: blobStore,
          write: input.sendKeptRead,
          embed: embedOnRun(
            (ref, ctx) => loggedEmbedderRouter.open(ref, ctx),
            () => smallestEmbedder()?.id,
            input.admitsModelUse,
          ),
          embedQuery: async (ctx, text) => {
            const embedded = await embedOnRun(
              (ref, portCtx) => loggedEmbedderRouter.open(ref, portCtx),
              () => smallestEmbedder()?.id,
              input.admitsModelUse,
            )(ctx, [text]).catch(() => undefined);
            const vector = embedded?.vectors[0];
            return embedded && vector ? { model: embedded.model, vector } : undefined;
          },
        }
      : undefined;
  const agentLoop = usingRetrievalPorts(
    createAgentLoop({
      ...(input.agentVocabulary ? { defaultVocabulary: input.agentVocabulary } : {}),
      serviceFacts: serviceFactsLookup({
        definitions: () => late.store,
        models: () => models.describe(),
        organisationName: input.organisationName,
      }),
      retrieval: async (ctx, config, request) => {
        if (
          !searchesAnything(config as RuntimeConfig) &&
          !takesConversationFiles(config as RuntimeConfig)
        )
          return undefined;
        const ports = await openRetrievalPorts(
          ctx,
          config as RuntimeConfig,
          request,
          keptSearch,
          conversationFiles,
        );
        if (nothingToSearch(config as RuntimeConfig, ports)) return undefined;
        return {
          ...createAgentRetrieval({ ...ports, narrow: (ids) => narrowedKnowledge(ports, ids) }),
          // The card's facts are the datasets'; the person's own files are listed per run (#1528).
          sourceFacts: (facts, signal) =>
            sourceFacts(
              factSources(datasetPorts(ports.sources)),
              ports.filters,
              facts,
              signal,
              input.now,
            ),
          runSources: (signal) => runSourcesOf(ports, signal),
        };
      },
    }),
  );
  const blocks = builtinBlocks();
  const keptRecipe = sharedRecipeFinder(
    configEntries,
    () => late.store,
    platformTenant,
    'shared-once',
  );
  /** A service's step flow by its reference, `<id>@<major>`, as its owner reaches it. */
  const stepFlowOf = async (ref: string, owner: string) => {
    const at = ref.lastIndexOf('@');
    const id = at < 0 ? ref : ref.slice(0, at);
    const major = at < 0 ? undefined : Number(ref.slice(at + 1).split('.')[0]);
    const found = await late.store?.get('StepFlow', owner, id, major);
    return (
      (found?.definition as StepFlowDefinition | undefined) ??
      (major === undefined ? undefined : await keptRecipe(owner, id, major))
    );
  };
  const stepFlow = usingRetrievalPorts(
    createStepFlow({
      blocks,
      flows: stepFlowOf,
      retrieval: async (ctx, config) =>
        createRagRetrieval(
          await openRetrievalPorts(ctx, config as RuntimeConfig, {}, keptSearch, conversationFiles),
        ),
      agent: agentLoop as Strategy<unknown>,
      agentSettings: agentStepSettings(settings),
      describedOperations: true,
    }),
  );
  const wrap = input.wrapStrategy ?? ((strategy: Strategy) => strategy);
  const preferences = userPreferenceReader(configEntries);
  const liveSessions = input.liveSessions ?? new SessionChannels();
  const refineTurn = { blocks, flows: stepFlowOf };
  const guarantees = { flows: stepFlowOf, prices: unitPrices };
  const heldBack = heldBackBy(guarantees);
  const serviceStrategies: Strategy[] = [
    withRefineTurn(singleCall as Strategy, refineTurn),
    withRefineTurn(agentLoop as Strategy, refineTurn),
    withRefineTurn(
      usingRetrievalPorts(
        createRagSingleShot({
          retrieval: async (ctx, config, request) =>
            createRagRetrieval(
              await openRetrievalPorts(
                ctx,
                config as RuntimeConfig,
                request,
                keptSearch,
                conversationFiles,
              ),
            ),
        }),
      ) as Strategy,
      refineTurn,
    ),
    stepFlow,
    liveSession(liveSessions) as Strategy,
    createRemoteAgent({
      transport: createRemoteTransport({ guard: toolSourceOptions.guard, secrets: catalogSecrets }),
      ...(input.agents ? { agents: input.agents } : {}),
    }),
  ].map((strategy) =>
    withLeftOutDocuments(
      (dataset) => knowledge.resolve(dataset),
      withDocumentScope(
        (dataset) => knowledge.resolve(dataset),
        wrap(
          withHooks(
            withSourcesSetting(
              settings,
              withGuarantees(
                guardStrategy(
                  withFollowUps(withSettings(settings, strategy), undefined, heldBack),
                  {
                    decisions: true,
                    ...(input.contextText ? { contextText: true } : {}),
                    rules: ruleHooks,
                    answerLanguage: async (ctx, request, config, question) =>
                      answerLanguageFor(
                        settings,
                        ctx,
                        request,
                        config,
                        question,
                        await preferences.of(ctx.tenant, ctx.principal),
                      ),
                    houseStyle: (ctx, _request, config, language) =>
                      houseStyleFor(settings, ctx, config, language),
                  },
                ),
                guarantees,
              ),
            ),
            { hooks: hookRuntime.forContext, invoke: hookRuntime.invoke },
          ),
        ),
      ),
    ),
  );
  const taskStore = input.tasks;
  const capabilityOf = async (task: string) =>
    (await taskStore.get(task))?.task.service.capability.id;
  /** The names a service can give a dataset: its id and its aliases (issue 1439). */
  const datasetNames = () =>
    [...knowledge.datasets()].flatMap(([id, { aliases }]) => [id, ...aliases]);
  const plugins: PluginSchemas = {
    strategies: new Map<string, z.ZodType>([
      [strategyKey('single-call', 1), singleCallConfig],
      [strategyKey('agent-loop', 1), agentLoopConfig],
      [strategyKey('rag-single-shot', 1), ragConfig],
      [strategyKey('step-flow', 1), stepFlowConfig],
      [strategyKey('live-session', 1), liveSessionConfig],
      [
        strategyKey('remote-agent', 1),
        input.egress?.testOverride?.allowHttp
          ? remoteAgentConfig
          : remoteAgentConfig.refine((c) => !c.endpoint || c.endpoint.url.startsWith('https://'), {
              message: 'the endpoint must use HTTPS',
              path: ['endpoint', 'url'],
            }),
      ],
      ...(input.extraStrategyConfigs ?? []),
    ]),
    tools: new Map<string, z.ZodType>(
      platformTools.map((tool) => [tool.ref, zod.strictObject({})]),
    ),
    guardrails: guardrailSchemas,
    blocks: new Set(blocks.refs()),
    models: models.models(),
    retrieval: retrievalConfig,
    rerankers: new Set(rerank.rerankers()),
    rerankerResidency: (id) => rerank.residency(id),
    datasets: new Set(datasetNames()),
    datasetFilters: (dataset) =>
      knowledge.datasets().get(knowledge.resolve(dataset) ?? dataset)?.filters,
    modelNeeds: strategyModelNeeds,
    datasetNeeds: strategyDatasetNeeds,
    strategyResidency: (id, config) =>
      id === strategyKey('remote-agent', 1)
        ? ((config as { endpoint?: { residency?: Residency } } | null)?.endpoint?.residency ??
          input.agents?.(String((config as { agent?: unknown } | null)?.agent ?? ''))?.endpoint
            .residency)
        : undefined,
  };
  const tryExchanges: TryExchanges = new Map();
  const strategies: Strategy[] = [
    ...serviceStrategies,
    batchStrategy as Strategy,
    operationTryStrategy(environmentTier, tryExchanges) as Strategy,
    ...(input.extraStrategies?.({
      models,
      knowledge,
      plugins: () => plugins,
      kernel: () => {
        if (!late.kernel) throw new Error('the kernel is not ready');
        return late.kernel;
      },
    }) ?? []),
  ];
  const ports = {
    model: input.logger ? loggedModels(models, input.logger, capabilityOf) : models,
    knowledge,
    rerank,
    tools,
    blob,
    decision: models.decisions(),
    operation: models.operations(),
    described: publishedOnly(models.described(), async (task) => {
      const capability = await capabilityOf(task);
      return capability !== undefined && (input.published?.(capability) ?? true);
    }),
  };
  const registry = new CapabilityRegistry({ strategies, ports });
  late.registry = registry;
  registry.replace(() => false, input.platformCapabilities ?? []);

  const refreshTools = async (tenant: string) => {
    for (const state of await connections.list(tenant))
      for (const tool of state.tools)
        plugins.tools.set(
          `${tool.name}@${state.connection.version}`,
          zod.record(zod.string(), zod.unknown()),
        );
  };

  const outOfLog = (config: unknown): PiiCategory[] =>
    ((config as { guardrails?: Record<string, { categories?: PiiCategory[] }> } | undefined)
      ?.guardrails?.['pii-out-of-log']?.categories ?? []) as PiiCategory[];
  const safeLog = piiSafeEventLog(input.log, {
    categoriesFor: async (task) => {
      const stored = await taskStore.get(task);
      if (!stored) return [...new Set(registry.all().flatMap((c) => outOfLog(c.config)))];
      const capability = registry
        .all()
        .find((c) => c.descriptor.id === stored.task.service.capability.id);
      return outOfLog(capability?.config);
    },
  });
  const observed = input.observe ? input.observe(safeLog) : safeLog;
  const log = input.logger
    ? failureLoggingEventLog(observed, input.logger, capabilityOf, {
        messages: input.logFailureMessages === true,
      })
    : observed;

  const released: { catalog?: CatalogRegistry } = {};
  const grantNames = new Map<string, string[]>();
  const namesOf = (ref: Ref) =>
    grantNames.get(
      ref.id
        .replace(pinnedSuffix, '')
        .replace(/\.(?:batch|research|mode\.[a-z][a-z0-9-]{0,31})$/, ''),
    ) ?? [ref.id];
  const policy =
    typeof input.policy === 'function'
      ? input.policy({ namesOf, catalog: () => released.catalog })
      : input.policy;
  const kernel = createKernel({
    strategies,
    capabilities: registry,
    ports,
    policy: operationTryPolicy(policy),
    ...(input.modelQuota ? { quota: input.modelQuota } : {}),
    ...(input.modelQuotaReturned ? { quotaReturned: input.modelQuotaReturned } : {}),
    log,
    tasks: taskStore,
    ...(input.state ? { state: input.state } : {}),
  });
  late.kernel = kernel;

  const skillLookup = skillResolver({
    definitions: { get: (...args) => store.get(...args) },
    configEntries,
  });
  const sharedSkill: SkillFinder = async (tenant, id, version) =>
    (await skillLookup.resolveShared(tenant, id, version))?.definition;
  const sharedRecipe = sharedRecipeFinder(
    configEntries,
    () => late.store,
    platformTenant,
    'shared-now',
  );
  const store = input.definitions(plugins, sharedSkill, sharedRecipe);
  late.store = store;

  let knowledgeCatalog: EffectiveCatalogs['knowledge'] | undefined;
  /** Brings the knowledge server's filter indexes in line with the current catalog. */
  const followKnowledge = () => {
    if (!knowledgeCatalog) return;
    const onKnowledgeServer = new Set(knowledgeServerEndpoints(knowledgeCatalog));
    pgvector
      .followCatalog(
        knowledge
          .datasetConfigs()
          .filter((d) => onKnowledgeServer.has(d.endpoint))
          .map((d) => d.config),
      )
      .catch((error: unknown) =>
        input.onWarning?.(`knowledge filter indexes not updated: ${String(error)}`),
      );
  };
  let modelCatalog: unknown = modelSeed;
  /** Serves discovered embedders and rerankers on their ports, next to the catalogue's own. */
  followDiscovered = () => {
    const merged = withDiscoveredModels(modelCatalog, models.discoveredForOtherPorts());
    try {
      embedders.reload(merged);
      rerank.reloadModels(merged);
    } catch (error) {
      input.onWarning?.(
        `discovered embedders and rerankers not served: ${error instanceof Error ? error.message : String(error)}`,
      );
      embedders.reload(modelCatalog);
      rerank.reloadModels(modelCatalog);
    }
    replaceSet(
      embeddingModels,
      embedders.describe().map((e) => e.id),
    );
    replaceSet(plugins.rerankers, rerank.rerankers());
  };
  const apply = (catalogs: EffectiveCatalogs) => {
    modelCatalog = catalogs.models;
    models.reload(catalogs.models);
    knowledge.reload(catalogs.knowledge);
    writers.reload(catalogs.knowledge);
    knowledgeCatalog = catalogs.knowledge;
    followKnowledge();
    rerank.reload(catalogs.rerank);
    replaceSet(plugins.datasets, datasetNames());
    replaceSet(plugins.rerankers, rerank.rerankers());
    replaceRecord(unitPrices, catalogs.prices);
    replaceRecord(prices, perThousandPrices(catalogs.prices));
  };
  const catalog = new CatalogRegistry({
    seed: {
      models: modelSeed,
      knowledge: knowledgeSeed,
      rerank: rerankSeed,
      prices: priceSeed,
    },
    store: configEntries,
    checks: {
      models: (c) => [
        ...problemsOf(
          parseCatalog(
            c,
            models.apis(),
            discoverySources.map((s) => s.kind),
          ),
        ),
        ...embedders.problems(c),
        ...rerank.problems(c),
      ],
      knowledge: (c) => problemsOf(parseKnowledgeCatalog(c, knowledgeAdapters)),
      rerank: (c) => problemsOf(parseRerankCatalog(c, rerankAdapters)),
    },
    apply,
    ...(input.catalogPolicy ? { policy: input.catalogPolicy } : {}),
    references: async () => liveServiceReferences(await store.capabilities(), configEntries),
    localEngines: () =>
      new Set(knowledgeAdapters.filter((a) => a.requiresBaseURL === false).map((a) => a.engine)),
    ...(input.derivedCatalog ? { derive: input.derivedCatalog } : {}),
    ...(input.datasetDrops ? { drops: input.datasetDrops } : {}),
    ...(input.logger ? { logger: input.logger } : {}),
    priceKinds: kindsOf,
    priceUnits: (id, kind) => {
      const api = models.describe().find((m) => m.id === id)?.apis[kind];
      return api ? (models.apis().get(api)?.units ?? []) : [];
    },
    ...(input.now ? { now: input.now } : {}),
  });
  await catalog.initialize();
  released.catalog = catalog;
  const relistDue = () =>
    discoveredModels
      .claim(relistClaim, input.now?.() ?? new Date(), discoverySettings.relistMs)
      .catch(() => true);
  await models
    .loadDiscovered()
    .catch((error: unknown) =>
      input.onWarning?.(
        `stored model listings not loaded: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  const retrying = await discoverWithRetry({
    refresh: () => models.refresh(),
    first: async () =>
      (await relistDue()) ? models.refresh() : { discovered: models.describe().length, failed: [] },
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
  });
  const modelDiscovery = {
    ...retrying,
    loadDiscovered: () => models.loadDiscovered(),
    connections: () => models.discoveryStatus(),
    relistIfDue: async () => ((await relistDue()) ? retrying.refresh() : undefined),
    relistMs: discoverySettings.relistMs,
  };
  const pricesMoved = await migratePrices({
    store: configEntries,
    kindsOf,
    ...(input.now ? { now: input.now } : {}),
  });
  if (pricesMoved > 0) {
    input.logger?.('model prices moved to prices per kind and unit', { prices: pricesMoved });
    await catalog.refresh();
  }
  const smallest = smallestEmbedder();
  const defaultEmbedding = smallest
    ? { model: smallest.id, dimensions: smallest.dimensions, residency: smallest.residency }
    : undefined;
  const unrecorded = await connectionsWithoutProcessorRecord(
    governance,
    new Set([
      ...models.describe().map((m) => m.endpoint),
      ...catalog.list({ kind: 'model-endpoint' }).map((e) => e.id),
    ]),
  );
  if (unrecorded.length > 0)
    input.logger?.('model connections without a processor record', {
      connections: unrecorded,
      processorRecords: typedCalls,
    });

  const serviceLimits = { ...defaultServiceLimits, ...input.serviceLimits };
  const limited = (capability: KernelCapability): KernelCapability => ({
    ...capability,
    deadlineMs: capability.deadlineMs ?? serviceLimits.deadlineMs,
    budget: capability.budget ?? serviceLimits.budget,
  });
  const baseDecorate: CapabilityDecorator = input.decorate ?? skillDecorator(skillLookup);
  const afterDecorate = input.decorateAfter?.(store);
  const decorate: CapabilityDecorator = afterDecorate
    ? async (capability, context) => afterDecorate(await baseDecorate(capability, context), context)
    : baseDecorate;
  const quarantine = new Map<string, QuarantinedDefinition>();
  const quarantineKey = (q: { tenant: string; kind: string; id: string; version: number }) =>
    `${q.kind}:${q.tenant}/${q.id}@${q.version}`;
  const sync = async () => {
    const found: QuarantinedDefinition[] = [];
    const at = new Date().toISOString();
    const reject = (invalid: InvalidStoredDefinition) => {
      const key = quarantineKey(invalid);
      found.push(quarantine.get(key) ?? { ...invalid, at });
    };
    const compiled = (await store.capabilities(reject)).filter(
      (c) => !found.some((q) => q.tenant === c.service.tenant && q.id === c.service.id),
    );
    const capabilities: KernelCapability[] = [];
    const companions: KernelCapability[] = [];
    grantNames.clear();
    for (const c of compiled)
      grantNames.set(c.capability.descriptor.id, [
        c.capability.descriptor.id,
        c.service.id,
        c.publicName,
        ...c.aliases,
        ...c.aliases.flatMap((a) => (a.includes('__') ? [a.slice(0, a.indexOf('__'))] : [])),
      ]);
    const failed = new Set<string>();
    for (const c of compiled) {
      const key = `${c.service.tenant}/${c.service.id}`;
      if (failed.has(key)) continue;
      try {
        const stored = await store.get('Service', c.service.tenant, c.service.id);
        const spec = (
          stored?.definition as { spec?: { batch?: { enabled?: boolean } } } | undefined
        )?.spec;
        const decorated = limited(
          await decorate(c.capability, {
            compiled: c,
            definition: stored?.definition,
            origin: 'service',
          }),
        );
        const companion = spec?.batch?.enabled ? [batchCapabilityFor(c)] : [];
        for (const capability of [decorated, ...companion])
          checkCapability({ strategies, ports }, capability);
        capabilities.push(decorated);
        companions.push(...companion);
      } catch (error) {
        failed.add(key);
        reject({
          kind: 'Service',
          tenant: c.service.tenant,
          id: c.service.id,
          version: c.service.version,
          errors: [{ path: '', message: error instanceof Error ? error.message : String(error) }],
        });
      }
    }
    const kept = (c: KernelCapability) =>
      !failed.has(`${c.descriptor.tenant}/${c.descriptor.id.split('/')[1] ?? ''}`);
    registry.replace(
      (c) => !c.descriptor.id.startsWith('platform/'),
      [...capabilities.filter(kept), ...companions.filter(kept)],
    );
    for (const q of found)
      if (!quarantine.has(quarantineKey(q)))
        input.logger?.('definition quarantined', {
          tenant: q.tenant,
          kind: q.kind,
          id: q.id,
          version: q.version,
          errors: q.errors,
        });
    quarantine.clear();
    for (const q of found) quarantine.set(quarantineKey(q), q);
  };
  await sync();

  return {
    kernel,
    gate,
    stepFlowOf,
    modelDiscovery,
    learnModelCapabilities,
    registry,
    ports,
    strategies,
    plugins,
    store,
    sharedRecipe,
    catalog,
    models,
    knowledge,
    rerank,
    embedders: loggedEmbedderRouter,
    writers,
    tools,
    mcp,
    connections,
    vault,
    blobStore,
    settings,
    configEntries,
    hookRuntime,
    rules,
    ruleHooks,
    prices,
    blocks,
    log,
    catalogSecrets,
    modelAdapters,
    knowledgeAdapters,
    writerAdapters,
    knowledgeSeed,
    embeddingModels,
    defaultEmbedding,
    embeddingResidency,
    residencyOf,
    limited,
    decorate,
    refreshTools,
    sync,
    followKnowledge,
    quarantined: () => [...quarantine.values()],
    descriptors,
    providerObjects,
    liveSessions,
    environmentTier,
    governance,
    processorRecords: typedCalls,
    unitPrices,
    tryOperation: operationTryRunner({
      kernel: () => kernel,
      registry,
      platformTenant,
      tier: environmentTier,
      exchanges: tryExchanges,
      ...(input.admitsModelUse ? { admits: input.admitsModelUse } : {}),
    }),
  };
};

export type Runtime = Awaited<ReturnType<typeof createRuntime>>;

const withDiscoveredModels = (catalog: unknown, discovered: readonly unknown[]): unknown => {
  const base =
    typeof catalog === 'object' && catalog !== null ? (catalog as Record<string, unknown>) : {};
  const own = Array.isArray(base.models) ? (base.models as unknown[]) : [];
  const ids = new Set(own.map((m) => (m as { id?: unknown }).id));
  return {
    ...base,
    models: [...own, ...discovered.filter((m) => !ids.has((m as { id?: unknown }).id))],
  };
};

const replaceSet = (target: Set<string> | undefined, values: Iterable<string>) => {
  if (!target) return;
  target.clear();
  for (const v of values) target.add(v);
};

const replaceRecord = (target: Record<string, unknown>, values: Record<string, unknown>) => {
  for (const key of Object.keys(target)) Reflect.deleteProperty(target, key);
  Object.assign(target, values);
};

const connectionsWithoutProcessorRecord = async (
  governance: { processorRecorded(endpoint: string): Promise<boolean> },
  connections: Set<string>,
) => {
  const checked = await Promise.all(
    [...connections].sort().map(async (c) => ((await governance.processorRecorded(c)) ? [] : [c])),
  );
  return checked.flat();
};

const problemsOf = (result: { ok: boolean; errors?: { path: string; message: string }[] }) =>
  result.ok ? [] : (result.errors ?? []);
