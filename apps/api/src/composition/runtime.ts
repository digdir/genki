import { decorateWith } from '../platform-modules.js';
import { type OwnHostDeps, guestRunNotStarted, guestOwnHostCall } from '../app-guests.js';
import type { RegisteredAgent } from '@genai/strategy-remote';
import { type AllowedHost, EgressGuard } from '@genai/providers-mcp-client';
import { createRuntime } from '@genai/composition';
import { platformVocabulary } from '../vocabulary.js';
import { lastImportAt } from '../dataset-status.js';
import { releaseGate } from '../model-matrix.js';
import { keyGrantPolicy, confinedPolicy } from '@genai/identity';
import { mayInvokeServices } from '../lockdown.js';
import { originOf, usageSummaryOf } from '../draft-runner.js';
import { withBlockSettings } from '../building-blocks.js';
import { evalRunStrategy } from '@genai/eval';
import { runJudges } from '../eval-judges.js';
import { modelChoice } from '../model-choice.js';
import { connectionOf } from '../trace-connections.js';
import { type LangfuseJudge, observedEventLog } from '@genai/providers-langfuse';
import type { Strategy, EventLog } from '@genai/kernel';
import {
  createBuilderAssistant,
  createOptimiser,
  createDemoWriter,
  createDemoDirector,
  createDemoCut,
  builderStrategyId,
  optimiserStrategyId,
  demoWriterStrategyId,
  demoDirectorStrategyId,
  platformServiceConfig,
  demoCutConfig,
  demoCutStrategyId,
} from '@genai/strategy-builder';
import { checkDirectorDemo } from '../demo-director.js';
import {
  strategyKey,
  flowSearchesFiles,
  flowSubflows,
  strategySearchesFiles,
  takesConversationFiles,
} from '@genai/definitions';
import { pluginEndpointHosts, pluginCatalogEntries } from '../external-plugins.js';
import { runtimeDocumentStore } from '../runtime-documents.js';
import { wholeFileBudget } from '@genai/jobs';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { TracingParts } from './tracing.js';
import type { UsageParts } from './usage.js';
import type { Later } from './later.js';

/** The runtime with its plugins, and uploads. */
export const setupRuntime = async (
  input: PlatformInput,
  deps: Pick<
    StoresParts,
    'configEntries' | 'platformTenant' | 'prices' | 'settings' | 'taskStore' | 'vault'
  > &
    Pick<HostingParts, 'clients'> &
    Pick<
      TracingParts,
      | 'datasetSearchWork'
      | 'enrichmentWork'
      | 'evalCapability'
      | 'evaluators'
      | 'experiments'
      | 'langfuseOf'
    > &
    Pick<UsageParts, 'costCapQuota' | 'guestSlots' | 'quota' | 'usageLog'>,
  later: Pick<Later, 'caseSlots' | 'config' | 'directory' | 'moduleDeps' | 'modules'>,
) => {
  const {
    clients,
    configEntries,
    costCapQuota,
    datasetSearchWork,
    enrichmentWork,
    evalCapability,
    evaluators,
    experiments,
    guestSlots,
    langfuseOf,
    platformTenant,
    prices,
    quota,
    settings,
    taskStore,
    usageLog,
    vault,
  } = deps;
  const decorate = decorateWith(() => later.modules());
  const sharedTools = new Map<string, string>();
  const ownHostDeps = (): OwnHostDeps => ({
    clients,
    connection: async (tenant, id) => (await runtime.connections.get(tenant, id))?.connection,
    ownHosts: input.ownHosts ?? [],
    sharedFrom: (connection) => sharedTools.get(connection),
  });
  const agentPlugins = new Map<string, RegisteredAgent>();
  const pluginHosts = new Map<string, AllowedHost[]>();
  const pluginEgress = new EgressGuard(input.egress ?? {});

  const runtime = await createRuntime({
    agentVocabulary: platformVocabulary,
    ...(input.contextText ? { contextText: true } : {}),
    organisationName: async (tenant) =>
      (await later.directory().list()).find((t) => t.orgNumber === tenant)?.name,
    lastImport: async (dataset) => {
      const item = runtime.catalog.get('dataset', dataset);
      return item ? lastImportAt(later.config().ingestion, item) : undefined;
    },
    modelQuota: costCapQuota,
    modelQuotaReturned: (run) => guestRunNotStarted(guestSlots, run),
    platformTenant,
    catalogs: input.catalogs,
    secrets: input.secrets,
    vault,
    configEntries,
    ...(input.datasetDrops ? { datasetDrops: input.datasetDrops } : {}),
    ...(input.stateAccounts ? { stateAccounts: input.stateAccounts } : {}),
    ...(input.stortinget ? { stortinget: input.stortinget } : {}),
    settings,
    definitions: input.definitions,
    policy: ({ namesOf, catalog }) =>
      releaseGate(keyGrantPolicy(confinedPolicy(input.policy), namesOf), catalog),
    ...(input.lockdown ? { admitsModelUse: mayInvokeServices } : {}),
    ...(input.environmentTier ? { environmentTier: input.environmentTier } : {}),
    ...(input.processorRecords ? { processorRecords: input.processorRecords } : {}),
    published: (capability) => originOf(capability) === 'service',
    ...(input.descriptors ? { descriptors: input.descriptors } : {}),
    log: usageLog,
    tasks: taskStore,
    prices,
    decorate: (capability, context) => decorate(capability, context),
    wrapStrategy: (strategy) => withBlockSettings(configEntries, strategy),
    extraStrategies: ({ knowledge, plugins, kernel }) => [
      evalRunStrategy({
        kernel,
        evaluators,
        forRun: async (principal, run) => {
          const own = runJudges(() => modelChoice(later.moduleDeps()))(principal, run);
          const tenant = principal.tenant;
          if (!tenant || !run.sink || !run.sinkJudges?.length) return own;
          const connection = await connectionOf(configEntries, tenant, run.sink);
          if (!connection) return own;
          const judges = await langfuseOf(tenant, connection);
          // A run starts only when every judge reaching it is in use: those judge, and bill, each case it sends.
          judges.expectJudges((run.sinkJudges as LangfuseJudge[]).map((j) => j.rule.id));
          for (const snapshot of run.sinkJudges as LangfuseJudge[])
            own.set(
              snapshot.id,
              judges.evaluator(snapshot, { tenant, content: connection.content }),
            );
          return own;
        },
        ...(input.evalWait ? { wait: input.evalWait } : {}),
        modelFamily: (model) => modelChoice(later.moduleDeps()).familyOf(model),
        meterAnswers: (events) => usageSummaryOf(events, prices),
        admit: async (tenant) => !(await quota(tenant, { fresh: true })).exhausted,
        slots: (tenant, run, onQueue) => {
          const session = later.caseSlots().session(run, tenant, onQueue);
          return {
            perRun: later.caseSlots().limits.perRun,
            acquire: session.acquire,
            end: session.end,
          };
        },
      }) as Strategy,
      createBuilderAssistant({ plugins, knowledge }) as Strategy,
      createOptimiser() as Strategy,
      createDemoWriter() as Strategy,
      createDemoDirector({ checkDemo: checkDirectorDemo }) as Strategy,
      createDemoCut() as Strategy,
      enrichmentWork.strategy,
      datasetSearchWork.strategy,
    ],
    extraStrategyConfigs: [
      ...[builderStrategyId, optimiserStrategyId, demoWriterStrategyId, demoDirectorStrategyId].map(
        (id): [string, typeof platformServiceConfig | typeof demoCutConfig] => [
          strategyKey(id, 1),
          platformServiceConfig,
        ],
      ),
      [strategyKey(demoCutStrategyId, 1), demoCutConfig],
    ],
    platformCapabilities: [evalCapability, enrichmentWork.capability, datasetSearchWork.capability],
    ...(input.state ? { state: input.state } : {}),
    observe: (log: EventLog) =>
      observedEventLog(input.observe ? input.observe(log) : log, experiments),
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    ...(input.federatedTokens ? { federatedTokens: input.federatedTokens } : {}),
    ...(input.egress ? { egress: input.egress } : {}),
    ...(input.blobStore ? { blobStore: input.blobStore } : {}),
    ...(input.mediaOutput ? { mediaOutput: input.mediaOutput } : {}),
    ...(input.connections ? { connections: input.connections } : {}),
    ...(input.modelClassifications ? { modelClassifications: input.modelClassifications } : {}),
    ...(input.discoveredModels ? { discoveredModels: input.discoveredModels } : {}),
    ...(input.modelDiscovery ? { modelDiscovery: input.modelDiscovery } : {}),
    ...(input.providerObjects ? { providerObjects: input.providerObjects } : {}),
    foreignFetch: (hosts) =>
      pluginEgress.fetch(
        hosts.map((h) => {
          const [host = '', port] = h.split(':');
          return { host, port: port ? Number(port) : 443 };
        }),
      ),
    ...(input.knowledgeServer ? { knowledgeServer: input.knowledgeServer } : {}),
    ...(input.kept
      ? {
          keptDocuments: input.kept.store,
          sendKeptRead: input.kept.sendRead.bind(input.kept),
        }
      : {}),
    ...(input.knowledgeEngines ? { knowledgeEngines: input.knowledgeEngines } : {}),
    ...(input.embeddingAdapters ? { embeddingAdapters: input.embeddingAdapters } : {}),
    ...(input.rerankAdapters ? { rerankAdapters: input.rerankAdapters } : {}),
    ...(input.configurables?.catalogPolicy
      ? { catalogPolicy: input.configurables.catalogPolicy }
      : {}),
    ...(input.configurables?.ruleSeed ? { ruleSeed: input.configurables.ruleSeed } : {}),
    ...(input.configurables?.now ? { now: input.configurables.now } : {}),
    ...(input.hookSender ? { hookSender: input.hookSender } : {}),
    ...(input.serviceLimits ? { serviceLimits: input.serviceLimits } : {}),
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
    ...(input.logger ? { logger: input.logger } : {}),
    ...(input.logFailureMessages ? { logFailureMessages: input.logFailureMessages } : {}),
    derivedCatalog: (entries) => {
      pluginHosts.clear();
      for (const [id, allow] of pluginEndpointHosts(entries)) pluginHosts.set(id, allow);
      return pluginCatalogEntries(entries);
    },
    agents: (id) => agentPlugins.get(id),
    endpointFetch: (endpoint) => {
      const allow = pluginHosts.get(endpoint);
      return allow ? pluginEgress.fetch(allow) : undefined;
    },
    sharedTools: (connection) => sharedTools.get(connection),
    toolCallRefusal: (ctx, connection) => guestOwnHostCall(ownHostDeps())(ctx, connection),
  });
  const {
    models,
    knowledge,
    rerank,
    embedders,
    writers,
    mcp,
    connections,
    blocks,
    plugins,
    store,
    registry,
    kernel,
    log,
    hookRuntime,
    catalogSecrets,
    modelAdapters,
    knowledgeAdapters,
    writerAdapters,
    embeddingModels,
    defaultEmbedding,
    embeddingResidency,
    residencyOf,
    limited,
    refreshTools,
    sync,
    blobStore,
  } = runtime;
  // The one intake for files a person sends with a question or in the playground (ADR 0077).
  const uploads = runtimeDocumentStore(
    blobStore,
    input.uploadConvert ? { convert: input.uploadConvert } : {},
    input.kept
      ? {
          store: input.kept.store,
          sendDelete: input.kept.sendDelete,
          // The model's window sets the whole-file budget; the strategy, whether a file is searched (#1170).
          serviceOf: async (capability) => {
            const registered = registry.all().find((c) => c.descriptor.id === capability);
            const config = registered?.config as
              { model?: { primary?: string }; uploads?: unknown; knowledge?: unknown } | undefined;
            const model = config?.model?.primary;
            const window = model
              ? models.describe().find((m) => m.id === model)?.contextWindow
              : undefined;
            const strategy = registered?.strategy.id;
            // A step flow searches only through a step that does (#1170).
            const flowRef = (config as { strategy?: { flow?: unknown } } | undefined)?.strategy
              ?.flow;
            const owner = capability.split('/')[0] ?? '';
            // Its own steps, then its subflows' steps, a few levels deep.
            const searchesIn = async (ref: string, depth: number): Promise<boolean> => {
              const steps = (await runtime.stepFlowOf(ref, owner))?.spec.steps;
              if (flowSearchesFiles(steps)) return true;
              if (depth >= 3) return false;
              for (const sub of flowSubflows(steps))
                if (await searchesIn(sub, depth + 1)) return true;
              return false;
            };
            const flowSearches =
              strategy !== 'step-flow' ||
              (typeof flowRef === 'string' && (await searchesIn(flowRef, 0)));
            return {
              budget: wholeFileBudget(window),
              searches:
                strategySearchesFiles(strategy) &&
                flowSearches &&
                takesConversationFiles({ uploads: config?.uploads, knowledge: config?.knowledge }),
            };
          },
        }
      : undefined,
  );
  return {
    agentPlugins,
    blobStore,
    blocks,
    catalogSecrets,
    connections,
    decorate,
    defaultEmbedding,
    embedders,
    embeddingModels,
    embeddingResidency,
    hookRuntime,
    kernel,
    knowledge,
    knowledgeAdapters,
    limited,
    log,
    mcp,
    modelAdapters,
    models,
    ownHostDeps,
    plugins,
    refreshTools,
    registry,
    rerank,
    residencyOf,
    runtime,
    sharedTools,
    store,
    sync,
    uploads,
    writerAdapters,
    writers,
  };
};

export type RuntimeParts = Awaited<ReturnType<typeof setupRuntime>>;
