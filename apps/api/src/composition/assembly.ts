import type { ModuleDeps } from '../platform-modules.js';
import { InMemoryBlockDrafts } from '@genai/block-ops';
import { describeEngines } from '../knowledge-engines.js';
import { mayUseModels, readOnlyInLockdown } from '../lockdown.js';
import type { Principal } from '@genai/contracts';
import { isTestRunnerKey } from '@genai/identity';
import { demoServiceApps } from '../demo-service-apps.js';
import { actorOf } from '../admin.js';
import { validateDefinition } from '@genai/definitions';
import { archivedPublishRefusal } from '../archived-services.js';
import { collectInbox } from '../operator-inbox.js';
import { hidingInternalTasks } from '../internal-services.js';
import { withoutFeedback } from '../timeline.js';
import { externalProtocols, externalTarget, judgeSender } from '../external-plugins.js';
import { httpJudge } from '../plugin-contracts.js';
import { EgressGuard } from '@genai/providers-mcp-client';
import { declaredSecrets } from '@genai/plugins';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts, AddressesParts } from './hosting.js';
import type { TracingParts } from './tracing.js';
import type { UsageParts } from './usage.js';
import type { RuntimeParts } from './runtime.js';
import type { IngestionParts } from './ingestion.js';
import type { PublishingParts } from './publishing.js';
import type { CapabilitiesParts } from './capabilities.js';
import type { CallersParts } from './callers.js';
import type { ConversationsParts } from './conversations.js';
import type { ConsoleParts } from './console.js';
import type { Later } from './later.js';
import { createBuildingBlocksModule, buildingBlocksModule } from '../building-blocks.js';
import { createDiagnosticsModule, diagnosticsModule } from '../diagnostics.js';
import { createBlockReviewsModule, blockReviewsModule } from '../block-reviews.js';
import { createQuotaRequestsModule, quotaRequestsModule } from '../quota-requests.js';
import { platformModules } from './modules.js';

/** What every platform module gets. */
export const setupModuleDeps = (
  input: PlatformInput,
  deps: Pick<
    StoresParts,
    | 'configEntries'
    | 'platformTenant'
    | 'prices'
    | 'settings'
    | 'taskStore'
    | 'tenantSecrets'
    | 'vault'
  > &
    Pick<HostingParts, 'clients' | 'hosting' | 'taskIndex' | 'webhooks'> &
    Pick<
      TracingParts,
      | 'datasetSearchWork'
      | 'enrichmentWork'
      | 'evalCapability'
      | 'evalStores'
      | 'evaluators'
      | 'traceDeliveries'
      | 'traceSinks'
    > &
    Pick<UsageParts, 'appGuests' | 'guestLimitOf' | 'quota' | 'serviceSpend'> &
    Pick<
      RuntimeParts,
      | 'agentPlugins'
      | 'blobStore'
      | 'catalogSecrets'
      | 'connections'
      | 'defaultEmbedding'
      | 'embedders'
      | 'embeddingModels'
      | 'hookRuntime'
      | 'kernel'
      | 'knowledge'
      | 'knowledgeAdapters'
      | 'log'
      | 'mcp'
      | 'models'
      | 'plugins'
      | 'refreshTools'
      | 'runtime'
      | 'sharedTools'
      | 'uploads'
      | 'writerAdapters'
      | 'writers'
    > &
    Pick<IngestionParts, 'config' | 'configurables' | 'ingestSources'> &
    Pick<
      PublishingParts,
      'checkBeforePublish' | 'definitions' | 'resync' | 'serviceLifecycle' | 'sideEffectModules'
    > &
    Pick<AddressesParts, 'serviceAddress'> &
    Pick<CapabilitiesParts, 'pin'> &
    Pick<CallersParts, 'caseSlots'> &
    Pick<ConversationsParts, 'answerOf' | 'guestEnded' | 'ownProject'> &
    Pick<
      ConsoleParts,
      | 'drafts'
      | 'externalTargets'
      | 'flags'
      | 'liveDrafts'
      | 'pluginRegistry'
      | 'sinkLabelService'
      | 'tenantOperations'
    >,
  later: Pick<Later, 'modules'>,
) => {
  const {
    agentPlugins,
    answerOf,
    appGuests,
    blobStore,
    caseSlots,
    catalogSecrets,
    checkBeforePublish,
    clients,
    config,
    configEntries,
    configurables,
    connections,
    datasetSearchWork,
    defaultEmbedding,
    definitions,
    drafts,
    embedders,
    embeddingModels,
    enrichmentWork,
    evalCapability,
    evalStores,
    evaluators,
    externalTargets,
    flags,
    guestEnded,
    guestLimitOf,
    hookRuntime,
    hosting,
    ingestSources,
    kernel,
    knowledge,
    knowledgeAdapters,
    liveDrafts,
    log,
    mcp,
    models,
    ownProject,
    pin,
    platformTenant,
    pluginRegistry,
    plugins,
    prices,
    quota,
    refreshTools,
    resync,
    runtime,
    serviceAddress,
    serviceLifecycle,
    serviceSpend,
    settings,
    sharedTools,
    sideEffectModules,
    sinkLabelService,
    taskIndex,
    taskStore,
    tenantOperations,
    tenantSecrets,
    traceDeliveries,
    traceSinks,
    uploads,
    vault,
    webhooks,
    writerAdapters,
    writers,
  } = deps;
  const moduleDeps: ModuleDeps = {
    platformTenant,
    clients,
    ...(input.blockOrigin ? { blockOrigin: input.blockOrigin } : {}),
    ...(input.assembly ? { assembly: input.assembly } : {}),
    ...(input.logger ? { logger: input.logger } : {}),
    catalog: config.catalog,
    definitions,
    plugins,
    settings,
    configEntries: configurables.store,
    ...(input.datasetDrops ? { datasetDrops: input.datasetDrops } : {}),
    blockDrafts: input.blockDrafts ?? new InMemoryBlockDrafts(),
    flags,
    models,
    knowledge,
    writers,
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    ingestion: config.ingestion,
    ...(input.lockdown
      ? {
          modelAdmission: mayUseModels,
          readOnly: (p: Principal) => readOnlyInLockdown(p) || isTestRunnerKey(p),
        }
      : { readOnly: isTestRunnerKey }),
    evalStores,
    evalCapability: evalCapability.descriptor.id,
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
    ...(input.demoRecorderKeyDigest ? { demoRecorderKeyDigest: input.demoRecorderKeyDigest } : {}),
    ...(input.demoRecorder ? { demoRecorder: input.demoRecorder } : {}),
    ...(input.demoRecorderTrust ? { demoRecorderTrust: input.demoRecorderTrust } : {}),
    ...(input.demoRecorderJob ? { demoRecorderJob: input.demoRecorderJob } : {}),
    demoServiceApps: demoServiceApps(
      {
        clients,
        definitions,
        configEntries,
        rules: hosting,
        issuer: input.endpoints?.issuer,
        platformLogin: input.platformLogin,
      },
      input.demoRecorderSignIn,
    ),
    tenantSecrets,
    traceSinks,
    sinkLabels: sinkLabelService,
    traceDeliveries,
    egressOptions: input.egress ?? {},
    ...(input.tracing ? { tracing: input.tracing } : {}),
    connections,
    blobs: blobStore,
    ...(input.documentFileOrigins ? { documentFileOrigins: input.documentFileOrigins } : {}),
    uploads,
    ...(input.kept ? { kept: input.kept } : {}),
    ownProject,
    answerOf,
    guestLimitOf,
    appGuests,
    guestEnded,
    prices,
    quota,
    serviceSpend,
    ...(input.now ? { costCapClock: () => new Date(input.now?.() ?? 0) } : {}),
    tenantOperations,
    drafts,
    evalSlots: caseSlots,
    serviceAddress: (tenant, service, principal, reason) =>
      serviceAddress(tenant, service, actorOf(principal.actor ?? principal), principal, reason),
    pinService: async (tenant, service, version) => {
      const compiled = (await definitions.capabilities()).find(
        (c) => c.service.tenant === tenant && c.service.id === service,
      );
      if (!compiled) return undefined;
      if (compiled.service.version === version) return compiled.capability.descriptor.id;
      return (await pin(compiled, version))?.capability.descriptor.id;
    },
    kernel,
    operations: {
      tier: runtime.environmentTier,
      descriptors: runtime.descriptors,
      governance: runtime.governance,
      processorRecords: runtime.processorRecords,
      try: runtime.tryOperation,
    },
    enrichmentTask: enrichmentWork.run(() => kernel),
    datasetSearchTask: datasetSearchWork.run(() => kernel),
    publishCheck: async (definition, publisher, files) => {
      const validated = validateDefinition(definition, plugins);
      if (!validated.ok) return validated.errors;
      const archived = await archivedPublishRefusal(definition, serviceLifecycle);
      if (archived) return archived.errors;
      return (
        (await checkBeforePublish(definition, publisher, sideEffectModules, files ?? {})) ?? []
      );
    },
    tasks: taskIndex,
    inbox: (viewer) => collectInbox(later.modules(), viewer),
    task: hidingInternalTasks(definitions, async (id) => (await taskStore.get(id))?.task),
    events: (task) => withoutFeedback(log.read(task, 0, () => false)),
    webhooks,
    sync: resync,
    onChange: (topic, listener) => input.changes?.on(topic, listener) ?? (() => undefined),
    ...(liveDrafts ? { liveDrafts } : {}),
    knowledgeAdapters,
    secrets: catalogSecrets,
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    embedders: {
      has: (model) => embeddingModels.has(model),
      open: (...args) => embedders.open(...args),
      models: () =>
        embedders
          .describe()
          .map((e) => ({ model: e.id, dimensions: e.dimensions, residency: e.residency })),
    },
    ...(input.ingestFolderRoot ? { ingestFolderRoot: input.ingestFolderRoot } : {}),
    ingestSources,
    vault,
    ...(defaultEmbedding ? { defaultEmbedding } : {}),
    hookRuntime,
    ...(input.triggerRuns ? { triggerRuns: input.triggerRuns } : {}),
    pluginRegistry,
    externalPlugins: {
      protocols: externalProtocols(externalTargets),
      target: externalTarget(externalTargets),
      runtime: {
        sharedTools,
        agents: agentPlugins,
        evaluators,
        judge: (plugin) =>
          plugin.endpoint
            ? httpJudge(
                plugin.manifest,
                judgeSender(
                  new EgressGuard(input.egress ?? {}),
                  plugin.manifest,
                  plugin.endpoint,
                  declaredSecrets(plugin.manifest, catalogSecrets),
                ),
              )
            : undefined,
      },
      tools: { source: mcp, changed: refreshTools },
    },
  };
  return { moduleDeps };
};

export type ModuleDepsParts = ReturnType<typeof setupModuleDeps>;

/** The platform modules, built on moduleDeps. */
export const assembleModules = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'vault'> &
    Pick<RuntimeParts, 'catalogSecrets' | 'rerank'> &
    Pick<ModuleDepsParts, 'moduleDeps'>,
) => {
  const { catalogSecrets, moduleDeps, rerank, vault } = deps;
  const configuredBlocks = createBuildingBlocksModule({
    guard: new EgressGuard(input.egress ?? {}),
    secrets: catalogSecrets,
    secretNames: (tenant) => vault.names(tenant),
  });
  const configuredDiagnostics = createDiagnosticsModule({ rerank });
  const clock = input.now;
  const configuredReviews = clock
    ? createBlockReviewsModule({ now: () => new Date(clock()) })
    : blockReviewsModule;
  const configuredQuotaRequests = clock
    ? createQuotaRequestsModule({ now: () => new Date(clock()) })
    : quotaRequestsModule;
  const modules = (input.modules ?? platformModules).map((create) =>
    (create === buildingBlocksModule
      ? configuredBlocks
      : create === diagnosticsModule
        ? configuredDiagnostics
        : create === blockReviewsModule
          ? configuredReviews
          : create === quotaRequestsModule
            ? configuredQuotaRequests
            : create)(moduleDeps),
  );
  return { clock, modules };
};

export type ModuleListParts = ReturnType<typeof assembleModules>;
