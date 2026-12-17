import { documentDatasetRoutes } from '../../openapi/datasets.js';
import { problem } from '../../http.js';
import {
  type Residency,
  type Capability,
  residencies,
  servesModelPort,
  residencyAllows,
} from '@genai/port-model';
import {
  strategyModelNeeds,
  identityOf,
  type ConnectionFacts,
  blobMediaReader,
} from '@genai/composition';
import { modelsForTenant, modelDisplayNames, isCandidate } from '../../model-access.js';
import { readBlockPolicy } from '../../building-blocks.js';
import { recommendedModels, unavailableReason, publicPrice } from '../../public-models.js';
import { contentGatedKernel } from '../../content-reason.js';
import { createMcpApp } from '@genai/adapter-mcp';
import {
  conversationTurns,
  nanoId as conversationId,
  type AgentSelector,
} from '@genai/conversations';
import {
  createOpenAiAdapter,
  uploadLimits,
  datasetOf,
  type ModelEntry,
} from '@genai/adapter-openai';
import {
  type ServiceDefinition,
  strategySearchesFiles,
  keepsOwnDocuments,
  projectDocumentsOn,
  type CompiledCapability,
} from '@genai/definitions';
import { resolveInterfaceBlocks, resolveInterfaceLooks } from '../../interface-blocks.js';
import { blockFrameUrl } from '../../block-origin.js';
import { onForTenant } from '../../feature-flags.js';
import { interfaceLooksOf, lookStylesheetsOf } from '../../look-stylesheets.js';
import { productionEnvironment } from '../../service-environments.js';
import { assemblyAnswer } from '../../assembly.js';
import { serviceSchemaOf } from '../../service-schema.js';
import { createA2aApp } from '@genai/adapter-a2a';
import { clientAddress, publicCardsPerMinute } from '../../rate-limit.js';
import { createRestAdapter } from '@genai/adapter-rest';
import { keyReaches, configKeyAllows, grantsOf } from '@genai/identity';
import { holdsAnyRight, datasetContentReaders } from '../../rights.js';
import { documentOriginals } from '../../document-originals.js';
import { describeEngines } from '../../knowledge-engines.js';
import { publicDatasetState } from '../../dataset-status.js';
import { askFilterIssues, entryOf } from '../resolver.js';
import type { Hono, Env, Schema } from 'hono';
import type { Admin } from '../../admin.js';
import type { PlatformInput } from '../input.js';
import type { StoresParts } from '../stores.js';
import type { HostingParts } from '../hosting.js';
import type { RuntimeParts } from '../runtime.js';
import type { IngestionParts } from '../ingestion.js';
import type { PublishingParts } from '../publishing.js';
import type { CapabilitiesParts } from '../capabilities.js';
import type { CallersParts } from '../callers.js';
import type { ConversationsParts, MemoryWriterParts } from '../conversations.js';
import type { ConsoleParts } from '../console.js';
import type { ExtensionsParts } from '../extensions.js';

/** Models, then the MCP, OpenAI, A2A and REST adapters. */
export const mountProtocols = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  admin: Admin | undefined,
  input: PlatformInput,
  deps: Pick<
    StoresParts,
    'configEntries' | 'overridePolicy' | 'platformTenant' | 'prices' | 'settings'
  > &
    Pick<HostingParts, 'taskIndex'> &
    Pick<
      RuntimeParts,
      | 'blobStore'
      | 'kernel'
      | 'knowledge'
      | 'knowledgeAdapters'
      | 'models'
      | 'runtime'
      | 'uploads'
      | 'writerAdapters'
    > &
    Pick<IngestionParts, 'config'> &
    Pick<PublishingParts, 'definitions'> &
    Pick<
      CapabilitiesParts,
      'boundServiceReads' | 'healthOf' | 'lifecycleFor' | 'modeLookup' | 'resolver'
    > &
    Pick<
      CallersParts,
      'answersInFlight' | 'callerOf' | 'directory' | 'limiter' | 'modelsOf' | 'principalAuth'
    > &
    Pick<ConversationsParts, 'conversations' | 'userProjects'> &
    Pick<ConsoleParts, 'consoleOperator' | 'flags'> &
    Pick<MemoryWriterParts, 'turnMemory'> &
    Pick<ExtensionsParts, 'hostThemes'>,
) => {
  const {
    answersInFlight,
    blobStore,
    boundServiceReads,
    callerOf,
    config,
    configEntries,
    consoleOperator,
    conversations,
    definitions,
    directory,
    flags,
    healthOf,
    hostThemes,
    kernel,
    knowledge,
    knowledgeAdapters,
    lifecycleFor,
    limiter,
    modeLookup,
    models,
    modelsOf,
    overridePolicy,
    platformTenant,
    prices,
    principalAuth,
    resolver,
    runtime,
    settings,
    taskIndex,
    turnMemory,
    uploads,
    userProjects,
    writerAdapters,
  } = deps;
  const caller = async (request: Request) => principalAuth.authenticate(request);
  documentDatasetRoutes(app, ['models']);
  app.get('/models', async (c) => {
    const principal = await caller(c.req.raw);
    if (!principal) return problem(c, 401, 'Invalid or missing API key');
    const residency = c.req.query('residency') as Residency | undefined;
    const strategy = c.req.query('strategy');
    const all = c.req.query('all') === 'true';
    const wanted = [
      ...((c.req.queries('capability') ?? []) as Capability[]),
      ...(strategy ? (strategyModelNeeds.get(strategy) ?? []) : []),
    ];
    if (residency && !residencies.includes(residency))
      return problem(c, 400, 'Invalid request', {
        errors: [{ path: 'residency', message: `unknown residency ${residency}` }],
      });
    const visible = principal.tenant
      ? modelsForTenant(
          { catalog: config.catalog, models },
          principal.tenant,
          principal.kind === 'operator',
        )
      : models.describe().filter((m) => m.enabled && servesModelPort(m));
    const displayNames = modelDisplayNames(visible);
    const { endpoints } = runtime.catalog.effective().models;
    const policy = principal.tenant
      ? await readBlockPolicy(configEntries, principal.tenant)
      : undefined;
    const recommended = recommendedModels(settings, principal.tenant ?? platformTenant);
    const data = visible
      .filter((m) => !residency || residencyAllows(residency, m.residency))
      .filter((m) => wanted.every((w) => m.capabilities.includes(w)))
      .map((m) => ({ model: m, reason: unavailableReason(policy, m) }))
      .filter(({ reason }) => all || reason === undefined)
      .map(
        ({
          model: {
            id,
            family,
            deployment,
            endpoint,
            maker,
            operator,
            residency: r,
            capabilities,
            operations,
            parameters,
            contextWindow,
            releaseDate,
          },
          reason,
        }) => ({
          id,
          name: displayNames.get(id) ?? id,
          ...(family ? { family } : {}),
          ...identityOf(
            { family, deployment, maker, operator },
            endpoints[endpoint] as ConnectionFacts | undefined,
          ),
          residency: r,
          capabilities,
          operations,
          parameters,
          price: publicPrice(prices, id),
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(releaseDate === undefined ? {} : { releaseDate }),
          recommended: recommended.has(id),
          ...(isCandidate(config.catalog, id) ? { candidate: true } : {}),
          available: reason === undefined,
          ...(reason ? { reason } : {}),
        }),
      );
    return c.json({ data });
  });
  const edgeKernel = contentGatedKernel(
    kernel,
    admin,
    consoleOperator,
    input.kept
      ? (tenant, tasks) => input.kept?.store.keptTurns(tenant, tasks) ?? Promise.resolve(new Set())
      : undefined,
  );
  app.route(
    '/',
    createMcpApp({
      kernel: edgeKernel,
      resolver,
      auth: principalAuth,
      overridePolicy,
      modelsOf,
      mode: modeLookup,
      conversations: conversationTurns(
        conversations,
        callerOf,
        conversationId,
        userProjects,
        turnMemory,
      ),
    }),
  );
  app.route(
    '/',
    createOpenAiAdapter({
      kernel: edgeKernel,
      resolver,
      auth: principalAuth,
      overridePolicy,
      modelsOf,
      conversations: conversationTurns(
        conversations,
        callerOf,
        conversationId,
        userProjects,
        turnMemory,
      ),
      answering: answersInFlight.hold,
      ...(blobStore ? { documents: uploads } : {}),
      media: {
        get: (tenant, path, sha256) => blobMediaReader(blobStore)({ tenant, path, sha256 }),
      },
      filterIssues: async (principal, entry, filters) =>
        askFilterIssues(knowledge, principal, entry, filters),
      mode: modeLookup,
      serviceInterface: async (entry) => {
        const [tenant, service] = entry.capability.split('/');
        const found =
          tenant && service
            ? await definitions.get('Service', tenant, service, entry.version)
            : undefined;
        const shown = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec
          .interface;
        if (!tenant || !shown?.layout) return undefined;
        const blocks = await resolveInterfaceBlocks(
          definitions,
          tenant,
          shown.layout,
          blockFrameUrl(
            (await onForTenant(flags, tenant, 'blockStudio')) ? input.blockOrigin : undefined,
          ),
          async (publisher) =>
            (await directory.list()).find((t) => t.orgNumber === publisher)?.name,
        );
        const looks = await interfaceLooksOf(
          lookStylesheetsOf(configEntries),
          await resolveInterfaceLooks(definitions, tenant, shown.layout),
        );
        const theme = await hostThemes.hostTheme(
          tenant,
          shown.theme,
          entry.environment ?? productionEnvironment,
        );
        const spec = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec;
        const keptSearched = strategySearchesFiles(spec?.strategy.id);
        return {
          ...shown,
          theme,
          blocks,
          looks,
          ...(input.assembly ? { assembly: assemblyAnswer(input.assembly) } : {}),
          // «Dine dokumenter» if kept, project «Egne dokumenter» if searched, neither if nothing is (#1188, #1374 Q2).
          ...(input.kept && keptSearched && keepsOwnDocuments(spec)
            ? { ownDocuments: { maxBytes: uploadLimits.maxBytes } }
            : {}),
          ...(input.kept && keptSearched && projectDocumentsOn(spec)
            ? { projectDocuments: { maxBytes: uploadLimits.maxBytes } }
            : {}),
        };
      },
      serviceSchema: async (entry) => {
        const [tenant, service] = entry.capability.split('/');
        const found =
          tenant && service ? await definitions.get('Service', tenant, service) : undefined;
        const spec = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec;
        return serviceSchemaOf({
          id: entry.id,
          title: entry.title,
          labels: entry.labels,
          datasets: entry.searches?.map(datasetOf),
          description: entry.description,
          inputFields: entry.inputFields,
          output: spec?.output,
        });
      },
    }),
  );
  const a2aExposure = async (capability: string) => {
    const [tenant, service] = capability.split('/');
    const found = tenant && service ? await definitions.get('Service', tenant, service) : undefined;
    return (
      found?.definition as
        { spec?: { exposure?: { a2a?: boolean; a2aPublicCard?: boolean } } } | undefined
    )?.spec?.exposure;
  };
  const publicAgent = async (compiled: CompiledCapability, name: string) => {
    const exposure = await a2aExposure(compiled.capability.descriptor.id);
    if (exposure?.a2a !== true || exposure.a2aPublicCard !== true) return undefined;
    if (healthOf(compiled).status === 'paused') return undefined;
    const lifecycle = await lifecycleFor(compiled);
    if (lifecycle.state !== 'active') return undefined;
    const agency = (await directory.list()).find((t) => t.orgNumber === compiled.service.tenant);
    return {
      entry: { ...entryOf(compiled, name), version: compiled.service.version },
      provider: { organization: agency?.name ?? compiled.service.tenant },
    };
  };
  app.route(
    '/',
    createA2aApp({
      kernel: edgeKernel,
      resolver,
      auth: principalAuth,
      modelsOf,
      mode: modeLookup,
      taskIds: async (principal) => (await taskIndex.all(principal.tenant)).map((t) => t.task),
      exposed: async (entry) => (await a2aExposure(entry.capability))?.a2a === true,
      publicDiscovery: {
        list: async () => {
          const seen = new Set<string>();
          const out = [];
          for (const compiled of await definitions.capabilities()) {
            const id = compiled.capability.descriptor.id;
            if (seen.has(id)) continue;
            seen.add(id);
            const agent = await publicAgent(compiled, compiled.publicName);
            if (agent) out.push(agent);
          }
          return out;
        },
        resolve: async (name) => {
          const compiled = await definitions.resolve(name);
          return compiled ? publicAgent(compiled, name) : undefined;
        },
        limit: (c) => limiter.take(`a2a-public:${clientAddress(c)}`, publicCardsPerMinute),
      },
      baseUrl: (request) => {
        const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
        const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
        return proto && host ? `${proto}://${host}` : new URL(request.url).origin;
      },
      provider: { organization: 'Digitaliseringsdirektoratet', url: 'https://www.digdir.no' },
    }),
  );
  app.route(
    '/',
    createRestAdapter({
      knowledge,
      auth: principalAuth,
      mayRead: async (principal, dataset) => {
        const names = [dataset, dataset.slice(dataset.lastIndexOf('/') + 1)];
        return (
          keyReaches(principal, 'query', { datasets: names }) &&
          configKeyAllows(principal, 'dataset', names) &&
          (await boundServiceReads(principal, names))
        );
      },
      mayOpenDocuments: async (principal, dataset) =>
        principal.kind === 'guest'
          ? principal.confinedTo !== undefined &&
            principal.confinedTo.tenant === principal.tenant &&
            (await boundServiceReads(principal, [
              dataset,
              dataset.slice(dataset.lastIndexOf('/') + 1),
            ]))
          : principal.confinedTo !== undefined ||
            (principal.kind !== 'employee' && principal.kind !== 'operator') ||
            holdsAnyRight(
              principal,
              principal.tenant ?? config.catalog.get('dataset', dataset)?.scope ?? '',
              datasetContentReaders,
            ),
      remoteFile: { origins: input.documentFileOrigins ?? [] },
      originalFile: documentOriginals(
        blobStore,
        (dataset) => config.catalog.get('dataset', dataset)?.scope,
      ),
      status: async (dataset) => {
        const item = config.catalog.get('dataset', dataset);
        if (!item) return 'configured';
        const endpoint = String(item.spec.endpoint ?? '');
        const engine = (
          config.catalog.get('knowledge-endpoint', config.catalog.qualify(item.scope, endpoint)) ??
          config.catalog.get('knowledge-endpoint', endpoint)
        )?.spec.engine;
        const builtin = describeEngines(knowledgeAdapters, writerAdapters).some(
          (e) => e.engine === engine && e.builtin,
        );
        return publicDatasetState(
          config.ingestion,
          item.scope,
          item.id,
          typeof engine === 'string' && !builtin,
        );
      },
    }),
  );
  const selectAgent: AgentSelector = async (caller, requested) => {
    const entries = await resolver.list(caller.principal);
    if (requested) {
      const chosen = entries.find((e) => e.id === requested || e.agentId === requested);
      if (chosen?.status === 'paused')
        return { ok: false, status: 403, error: `Agent is disabled: ${requested}` };
      if (chosen) return { ok: true, agentId: requested };
      const owners = (await definitions.capabilities()).filter((c) =>
        [c.publicName, ...c.aliases].some((name) => {
          const entry = entryOf(c, name);
          return entry.id === requested || entry.agentId === requested;
        }),
      );
      const own = owners.find((c) =>
        entries.some((e) => e.capability === c.capability.descriptor.id && e.status !== 'paused'),
      );
      if (own) return { ok: true, agentId: requested };
      return owners.length > 0
        ? {
            ok: false,
            status: 403,
            error: 'API key is not allowed to access the selected agent',
          }
        : { ok: false, status: 404, error: `Agent not found: ${requested}` };
    }
    const candidates = new Map<string, ModelEntry>();
    for (const entry of entries) {
      if (entry.status === 'paused') continue;
      const service = entry.capability.split('/').slice(0, 2).join('/');
      const seen = candidates.get(service);
      if (!seen || (entry.default && !seen.default)) candidates.set(service, entry);
    }
    const [only, ...more] = [...candidates.values()];
    if (only && more.length === 0) return { ok: true, agentId: only.agentId ?? only.id };
    if (only)
      return {
        ok: false,
        status: 400,
        error: 'Multiple agents are available; specify agent-id',
        available: entries.map((e) => e.id),
      };
    return {
      ok: false,
      status: 503,
      error: grantsOf(caller.principal)
        ? "None of this API key's granted agents are available"
        : 'No agents are available',
    };
  };
  return { selectAgent };
};

export type ProtocolsParts = ReturnType<typeof mountProtocols>;
