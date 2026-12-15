import { createDraftRunner } from '../draft-runner.js';
import { InMemoryLabelStore, InMemorySinkLabelStore } from '@genai/eval';
import { sinkLabels } from '../sink-labels.js';
import { connectionOf, type TraceConnection } from '../trace-connections.js';
import { traceConnectionKind, createFlags } from '@genai/composition';
import { cachedOrganizationLookup, organizationLookup } from '../organizations.js';
import { type OperationsDeps, operationsOverview, forTenant } from '../operations.js';
import type { Principal } from '@genai/contracts';
import type { ConsoleDeps } from '../routes/console-routes.js';
import { actorNames } from '../actor-names.js';
import { memberNames } from '../member-names.js';
import { lifecycleOf } from '../service-lifecycle.js';
import { pluginUsage } from '../plugin-usage.js';
import { openIncidentsFor } from '../platform-status.js';
import { PluginRegistry } from '@genai/plugins';
import { configContractRuns, builtinPlugins } from '../plugins.js';
import { openAiPlugins } from '@genai/providers-openai/contract';
import { anthropicPlugins } from '@genai/providers-anthropic/contract';
import { compatibleRerankPlugins } from '@genai/port-rerank/contract';
import { mcpPlugins } from '@genai/providers-mcp-client/contract';
import { a2aPlugins } from '@genai/providers-a2a-client/contract';
import { openApiPlugins } from '@genai/providers-openapi-tools/contract';
import { describeEngines } from '../knowledge-engines.js';
import { createLiveDrafts } from '../live-drafts/module.js';
import { memoryLiveBus } from '../live-drafts/bus.js';
import { facetOptions } from './resolver.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { TracingParts } from './tracing.js';
import type { RuntimeParts } from './runtime.js';
import type { IngestionParts } from './ingestion.js';
import type { PublishingParts } from './publishing.js';
import type { CapabilitiesParts } from './capabilities.js';
import type { CallersParts } from './callers.js';
import type { Later } from './later.js';

/** Drafts, operations, plugins and what the console reads. */
export const setupConsole = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'platformTenant' | 'prices' | 'taskStore'> &
    Pick<HostingParts, 'taskIndex'> &
    Pick<TracingParts, 'evalStores' | 'traceSinks'> &
    Pick<
      RuntimeParts,
      | 'blobStore'
      | 'blocks'
      | 'catalogSecrets'
      | 'decorate'
      | 'kernel'
      | 'knowledge'
      | 'knowledgeAdapters'
      | 'log'
      | 'modelAdapters'
      | 'models'
      | 'plugins'
      | 'registry'
      | 'runtime'
      | 'writerAdapters'
    > &
    Pick<IngestionParts, 'config' | 'configurables' | 'pipelineRuns'> &
    Pick<PublishingParts, 'definitions'> &
    Pick<CapabilitiesParts, 'optionCache'> &
    Pick<CallersParts, 'directory'>,
  later: Pick<Later, 'modules'>,
) => {
  const {
    blobStore,
    blocks,
    catalogSecrets,
    config,
    configEntries,
    configurables,
    decorate,
    definitions,
    directory,
    evalStores,
    kernel,
    knowledge,
    knowledgeAdapters,
    log,
    modelAdapters,
    models,
    optionCache,
    pipelineRuns,
    platformTenant,
    plugins,
    prices,
    registry,
    runtime,
    taskIndex,
    taskStore,
    traceSinks,
    writerAdapters,
  } = deps;

  const drafts = createDraftRunner({
    kernel,
    registry,
    plugins,
    blobs: blobStore,
    prices,
    residencyOf: (model) => models.models().get(model)?.residency,
    events: (task, isLive) => log.read(task, 0, isLive ?? (() => false)),
    wake: (task) => log.wake(task),
    decorate,
    fieldOptions: (principal, tenant, from) =>
      facetOptions(knowledge, optionCache, principal, tenant, from),
  });
  const labels = input.labels ?? new InMemoryLabelStore();
  const sinkLabelService = sinkLabels({
    store: input.sinkLabels ?? new InMemorySinkLabelStore(),
    runs: evalStores.runs,
    connection: (tenant, id) => connectionOf(configEntries, tenant, id),
    connections: async (tenant) =>
      (await configEntries.latest({ kind: traceConnectionKind, scope: tenant }))
        .filter((e) => !e.deleted)
        .map((e) => e.spec as TraceConnection),
    sinks: traceSinks,
  });
  const organization = cachedOrganizationLookup(
    organizationLookup({
      tenants: () => directory.list(),
      ...(input.organizationRegistry
        ? {
            registryUrl: input.organizationRegistry.url,
            ...(input.organizationRegistry.fetch
              ? { fetch: input.organizationRegistry.fetch }
              : {}),
          }
        : {}),
    }),
  );
  const operationsDeps: OperationsDeps = {
    now: () => new Date(),
    models: () => models.describe(),
    ingestion: () => config.ingestion.backend,
    pipelines: () => pipelineRuns(),
    tasks: () => taskIndex.all(),
    tenantNames: async () => new Map((await directory.list()).map((t) => [t.orgNumber, t.name])),
    ...(input.databasePing ? { database: input.databasePing } : {}),
  };
  const tenantOperations = (tenant: string) =>
    operationsOverview(
      forTenant(
        {
          ...operationsDeps,
          pipelines: () => pipelineRuns(tenant),
          tasks: () => taskIndex.all(tenant),
        },
        tenant,
      ),
    );
  const consoleOperator: Principal = { kind: 'operator', issuer: 'platform', subject: 'console' };
  const consoleDeps: ConsoleDeps = {
    names: actorNames(configEntries),
    memberNames: memberNames(configEntries),
    store: definitions,
    lifecycle: (tenant, service) => lifecycleOf(configEntries, tenant, service),
    pluginUsage: async () =>
      pluginUsage({
        store: definitions,
        tenants: async () => (await directory.list()).map((t) => t.orgNumber),
        modelApis: (model) => models.describe().find((m) => m.id === model)?.apis,
        datasetEndpoint: (dataset) =>
          config.catalog.get('dataset', knowledge.resolve(dataset) ?? dataset)?.spec.endpoint as
            string | undefined,
        endpoint: (kind, id) => config.catalog.get(kind, id),
      }),
    plugins,
    blocks: { describe: () => blocks.refs().map((ref) => ({ ref })) },
    tenants: async () => (await directory.list()).map((t) => t.orgNumber),
    runs: evalStores.runs,
    labels,
    sinkLabels: sinkLabelService,
    traces: () => input.traces?.(),
    tasks: () => taskIndex.running(),
    quality: async () =>
      Object.assign(
        {},
        ...(await Promise.all(later.modules().map((m) => m.qualityOverview?.() ?? {}))),
      ),
    taskDetails: async (task) => {
      const stored = await taskStore.get(task);
      return stored
        ? {
            service:
              stored.task.service.capability.id.split('/')[1] ?? stored.task.service.capability.id,
            capability: stored.task.service.capability.id,
          }
        : undefined;
    },
    cancel: (task) => kernel.cancel(consoleOperator, task),
    operations: async () => ({
      ...(await operationsOverview(operationsDeps)),
      incidents: await openIncidentsFor(configurables.store),
    }),
    organization,
  };
  const pluginRegistry = new PluginRegistry({ runs: configContractRuns(configurables.store) });
  const externalTargets = {
    models: modelAdapters,
    rerank: input.rerankAdapters ?? [],
    knowledge: knowledgeAdapters,
    secrets: catalogSecrets,
    tenant: platformTenant,
    gate: runtime.gate,
    ...(input.egress ? { egress: input.egress } : {}),
  };
  for (const plugin of [
    ...openAiPlugins,
    ...anthropicPlugins,
    ...compatibleRerankPlugins(runtime.descriptors),
    ...mcpPlugins,
    ...a2aPlugins,
    ...openApiPlugins,
    ...builtinPlugins(blocks, describeEngines(knowledgeAdapters, writerAdapters)),
  ])
    if (!pluginRegistry.get(plugin.manifest.id)) pluginRegistry.register(plugin);
  const flags = createFlags({
    store: configurables.store,
    envOn: input.envFlags ?? [],
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  const liveDraftLog = input.liveDrafts?.log;
  const liveDrafts =
    input.liveDrafts && liveDraftLog
      ? createLiveDrafts({
          bus: input.liveDrafts.bus ?? memoryLiveBus(),
          log: liveDraftLog,
          configEntries: configurables.store,
          ...(input.now ? { now: input.now } : {}),
          ...(input.liveDrafts.limits ? { limits: input.liveDrafts.limits } : {}),
          ...(input.liveDrafts.streamMs ? { streamMs: input.liveDrafts.streamMs } : {}),
          ...(input.liveDrafts.heartbeatMs ? { heartbeatMs: input.liveDrafts.heartbeatMs } : {}),
          ...(input.liveDrafts.onError ? { onError: input.liveDrafts.onError } : {}),
        })
      : undefined;
  return {
    consoleDeps,
    consoleOperator,
    drafts,
    externalTargets,
    flags,
    labels,
    liveDrafts,
    organization,
    pluginRegistry,
    sinkLabelService,
    tenantOperations,
  };
};

export type ConsoleParts = ReturnType<typeof setupConsole>;
