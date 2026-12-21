import { createConfigurables } from '../configurables.js';
import { mayUseModels } from '../lockdown.js';
import { EgressGuard } from '@genai/providers-mcp-client';
import { type IngestSourceConfig, indexIngestionBackend } from '../index-ingestion.js';
import { parquetReader } from '@genai/providers-parquet';
import { postgresRowReader } from '@genai/providers-postgres-source';
import { privateNetworkRegistry } from '../connectors.js';
import { describeEngines } from '../knowledge-engines.js';
import { datasetReaders, datasetReaderCounts } from '../dataset-readers.js';
import { actorNames } from '../actor-names.js';
import { logFailedIngestion } from '../ingestion-failure-log.js';
import { locationOf } from '../residency.js';
import { type Definition, type ValidationError, flowUsesOf } from '@genai/definitions';
import { type UnmaskedInputUse, unmaskedInputIn } from '../operation-governance.js';
import { platformScope } from '../config-store.js';
import type { Usage } from '@genai/contracts';
import type { PipelineRuns } from '../operations.js';
import { defaultGates, advisoryGate } from './gates.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { TracingParts } from './tracing.js';
import type { RuntimeParts } from './runtime.js';
import type { Later } from './later.js';

/** Configurables, ingestion sources and the catalog config. */
export const setupIngestion = async (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'platformTenant' | 'vault'> &
    Pick<TracingParts, 'baseEvalStores' | 'evalStores'> &
    Pick<
      RuntimeParts,
      | 'blobStore'
      | 'embedders'
      | 'embeddingModels'
      | 'embeddingResidency'
      | 'knowledge'
      | 'knowledgeAdapters'
      | 'models'
      | 'plugins'
      | 'residencyOf'
      | 'runtime'
      | 'store'
      | 'writerAdapters'
      | 'writers'
    >,
  later: Pick<Later, 'definitions'>,
) => {
  const {
    baseEvalStores,
    blobStore,
    configEntries,
    embedders,
    embeddingModels,
    embeddingResidency,
    evalStores,
    knowledge,
    knowledgeAdapters,
    models,
    platformTenant,
    plugins,
    residencyOf,
    runtime,
    store,
    vault,
    writerAdapters,
    writers,
  } = deps;
  const jobRuns = input.configurables?.jobRuns;
  const configurables = createConfigurables({
    ...input.configurables,
    // Runs of datasets on the knowledge database run as jobs (issue 139); others stay in the API.
    ...(jobRuns
      ? {
          jobRuns: {
            ...jobRuns,
            runsAsJobs: (dataset: string) =>
              runtime.catalog.datasetOnKnowledgeServer(dataset) || jobRuns.runsAsJobs(dataset),
          },
        }
      : {}),
    ...(input.lockdown ? { admitsIngestion: mayUseModels } : {}),
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
    store: configEntries,
    rules: runtime.rules,
    ...(input.ingestionExecutions ? { executions: input.ingestionExecutions } : {}),
    builtinGates: new Map([...defaultGates, ...(input.gates ?? [])]),
    platformTenant,
    gateProblem: advisoryGate,
  });
  const databaseGuard = new EgressGuard(input.egress ?? {});
  const ingestSources: IngestSourceConfig = {
    uploads: blobStore,
    phrases: {
      ...(blobStore ? { blobs: blobStore } : {}),
      ...(input.phraseArchive ? { archive: input.phraseArchive } : {}),
    },
    ...(input.ingestFolderRoot ? { folderRoot: input.ingestFolderRoot } : {}),
    ...(input.documentConverter ? { converter: input.documentConverter } : {}),
    ...(input.kudos ? { kudos: input.kudos } : {}),
    parquet: {
      reader: parquetReader(),
      ...(input.ingestWorkingDirectory ? { workingDirectory: input.ingestWorkingDirectory } : {}),
      ...(input.ingestParquetMaxBytes ? { maxBytes: input.ingestParquetMaxBytes } : {}),
    },
    jsonl: {
      ...(input.ingestWorkingDirectory ? { workingDirectory: input.ingestWorkingDirectory } : {}),
      ...(input.ingestParquetMaxBytes ? { maxBytes: input.ingestParquetMaxBytes } : {}),
    },
    database: {
      reader: postgresRowReader({
        resolveHost: (host, allowed) => databaseGuard.address(host, allowed),
      }),
      secrets: vault.resolver(input.secrets),
      privateNetworks: async (tenant) =>
        (await privateNetworkRegistry(configurables.store).get(tenant)).entries,
      network: (host, allowed) => databaseGuard.network(host, allowed),
    },
  };

  const config = await configurables.attach({
    endpointSources: {
      network: (host) => databaseGuard.network(host),
      setSecret: async (tenant, name, value, hosts) => {
        await vault.set(tenant, name, value, hosts);
      },
      deleteSecret: (tenant, name) => vault.delete(tenant, name),
      secretNames: (tenant) => vault.names(tenant),
    },
    catalog: runtime.catalog,
    routers: { knowledge, writers },
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    ingestion: indexIngestionBackend({
      writers,
      residencyOf,
      embedders: {
        has: (model) => embeddingModels.has(model),
        open: (...args) => embedders.open(...args),
      },
      models,
      catalog: runtime.catalog,
      platformTenant,
      ...ingestSources,
    }),
    adapters: { knowledge: knowledgeAdapters },
    embeddingResidency,
    testSets: evalStores.testSets,
    testSetTaken: async (tenant, id) =>
      (await baseEvalStores.testSets.get(tenant, id)) !== undefined,
    usedBy: (dataset) =>
      datasetReaders(
        {
          definitions: later.definitions(),
          configEntries: configurables.store,
          resolve: (id) => knowledge.resolve(id),
          names: actorNames(configEntries),
        },
        dataset,
      ),
    usedByCounts: (tenant) =>
      datasetReaderCounts(
        {
          definitions: later.definitions(),
          configEntries: configurables.store,
          resolve: (id) => knowledge.resolve(id),
        },
        tenant,
      ),
  });
  if (input.logger) logFailedIngestion(config.ingestion, input.logger);
  const locationDeps = {
    catalog: config.catalog,
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    embeddingResidency,
  };
  plugins.datasetLocation = (dataset) => {
    const item = config.catalog.get('dataset', knowledge.resolve(dataset) ?? dataset);
    return item ? locationOf(locationDeps, item) : undefined;
  };
  plugins.traceSink = () => {
    const traces = input.traces?.();
    return traces
      ? { residency: traces.residency ?? 'global', content: traces.content }
      : undefined;
  };

  const flowIn = async (tenant: string, flowRef: string) => {
    const at = flowRef.lastIndexOf('@');
    const id = flowRef.slice(0, at);
    const version = Number(flowRef.slice(at + 1));
    const flow =
      (await store.get('StepFlow', tenant, id, version))?.definition ??
      (await runtime.sharedRecipe(tenant, id, version));
    return flow?.kind === 'StepFlow' ? flow : undefined;
  };
  const missingFlows = async (d: Definition): Promise<ValidationError[]> => {
    if (d.kind !== 'Service') return [];
    const problems: ValidationError[] = [];
    for (const { flow, path } of flowUsesOf(d.spec))
      if (!(await flowIn(d.metadata.tenant, flow)))
        problems.push({ path, message: `no published step flow ${flow}` });
    return problems;
  };
  const unmaskedInput = async (d: Definition): Promise<UnmaskedInputUse[]> => {
    if (d.kind !== 'Service') return [];
    const flowOf = (flowRef: string) => flowIn(d.metadata.tenant, flowRef);
    const uses: UnmaskedInputUse[] = [];
    for (const flowRef of new Set(flowUsesOf(d.spec).map((u) => u.flow))) {
      const flow = await flowOf(flowRef);
      if (flow)
        uses.push(
          ...(await unmaskedInputIn(d, flow, flowRef, {
            descriptors: runtime.descriptors,
            flow: flowOf,
          })),
        );
    }
    return uses;
  };
  const ingestionUsage = async (tenant: string) => {
    const scopes = tenant === platformTenant ? [tenant, platformScope] : [tenant];
    const runs: { at: string; dataset: string; model: string; usage: Usage }[] = [];
    for (const item of config.catalog.list({ kind: 'dataset' })) {
      if (!scopes.includes(item.scope)) continue;
      for (const pipeline of await config.ingestion.list(item.scope, item.id))
        for (const execution of await config.ingestion.executions(item.id, pipeline.id))
          for (const [key, usage] of Object.entries(execution.report?.usage ?? {}))
            runs.push({
              at: execution.startedAt,
              dataset: item.id,
              model: key.slice(key.indexOf(':') + 1),
              usage,
            });
    }
    return runs;
  };
  const pipelineRuns = async (tenant?: string) => {
    const runs: PipelineRuns[] = [];
    for (const item of config.catalog.list({ kind: 'dataset' })) {
      const owner = item.scope === platformScope ? platformTenant : item.scope;
      if (tenant !== undefined && owner !== tenant) continue;
      for (const pipeline of await config.ingestion.list(item.scope, item.id))
        runs.push({
          tenant: owner,
          dataset: item.id,
          pipeline: pipeline.spec.name,
          scheduled: pipeline.spec.enabled && pipeline.spec.schedule !== 'none',
          executions: await config.ingestion.executions(item.id, pipeline.id),
        });
    }
    return runs;
  };
  return {
    config,
    configurables,
    flowIn,
    ingestSources,
    ingestionUsage,
    missingFlows,
    pipelineRuns,
    unmaskedInput,
  };
};

export type IngestionParts = Awaited<ReturnType<typeof setupIngestion>>;
