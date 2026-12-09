import { registerHostRoutes } from '../../hosts.js';
import { clientCors, registerFrontendRoutes } from '../../frontends.js';
import { mountExtensions } from '../../extensions.js';
import { isHiddenService, hidingInternalTasks } from '../../internal-services.js';
import type { Principal, Task } from '@genai/contracts';
import { hiddenKeptTurns, keptTurnsIn } from '../../kept-turns.js';
import { actorNames } from '../../actor-names.js';
import { secretUses, platformSecretUses } from '../../secret-uses.js';
import { platformScope } from '../../config-store.js';
import { registerPortalRoutes } from '../../routes/portal-routes.js';
import { retentionFor } from '@genai/jobs';
import { withoutFeedback } from '../../timeline.js';
import { serviceDataLocation } from '@genai/definitions';
import { throughGatewayConnections } from '@genai/port-usage';
import { projectTasks } from '../../project-usage.js';
import { type ServiceModels, serviceHealth } from '../../service-health.js';
import { batchTasksOf } from '../../batch-runs.js';
import { lifecycleOf } from '../../service-lifecycle.js';
import { collectInbox } from '../../operator-inbox.js';
import { registerConsoleRoutes } from '../../routes/console-routes.js';
import { registerGuestRoutes } from '../../app-guest-routes.js';
import { registerHostnameRoutes } from '../../hostname-claims.js';
import { tenantAccess } from '../../access.js';
import { documentAccessRoutes } from '../../openapi/access.js';
import { documentDatasetRoutes } from '../../openapi/datasets.js';
import { problem } from '../../http.js';
import { resolvesTo } from '../resolver.js';
import type { Hono, Env, Schema } from 'hono';
import type { Admin } from '../../admin.js';
import type { PlatformInput } from '../input.js';
import type { StoresParts } from '../stores.js';
import type { HostingParts, AddressesParts } from '../hosting.js';
import type { TracingParts } from '../tracing.js';
import type { UsageParts } from '../usage.js';
import type { RuntimeParts } from '../runtime.js';
import type { IngestionParts } from '../ingestion.js';
import type { PublishingParts } from '../publishing.js';
import type { CapabilitiesParts } from '../capabilities.js';
import type { CallersParts } from '../callers.js';
import type { ConversationsParts } from '../conversations.js';
import type { ConsoleParts } from '../console.js';
import type { ModuleDepsParts } from '../assembly.js';
import type { ExtensionsParts } from '../extensions.js';
import type { Later } from '../later.js';

/** Host routes, CORS, the extensions, admin and operator routes. */
export const mountAdminRoutes = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  admin: Admin | undefined,
  input: PlatformInput,
  deps: Pick<
    StoresParts,
    'configEntries' | 'platformTenant' | 'prices' | 'settings' | 'taskStore' | 'vault'
  > &
    Pick<
      HostingParts,
      'claimHooks' | 'clients' | 'hosting' | 'hostnameSetup' | 'taskIndex' | 'webhooks'
    > &
    Pick<TracingParts, 'evalCapability' | 'evalStores'> &
    Pick<UsageParts, 'appGuests' | 'quota'> &
    Pick<RuntimeParts, 'connections' | 'kernel' | 'log' | 'models' | 'plugins' | 'runtime'> &
    Pick<IngestionParts, 'config' | 'configurables' | 'ingestionUsage'> &
    Pick<PublishingParts, 'definitions'> &
    Pick<AddressesParts, 'claimDeps'> &
    Pick<CapabilitiesParts, 'resolver'> &
    Pick<
      CallersParts,
      | 'apiKeys'
      | 'callerOf'
      | 'directory'
      | 'serviceLimitsGate'
      | 'testRunnerOperator'
      | 'testRunnersAllowed'
    > &
    Pick<ConversationsParts, 'guestErasure'> &
    Pick<ConsoleParts, 'consoleDeps' | 'drafts'> &
    Pick<ModuleDepsParts, 'moduleDeps'> &
    Pick<ExtensionsParts, 'hostThemes'>,
  later: Pick<Later, 'modules'>,
) => {
  const {
    apiKeys,
    appGuests,
    callerOf,
    claimDeps,
    claimHooks,
    clients,
    config,
    configEntries,
    configurables,
    connections,
    consoleDeps,
    definitions,
    directory,
    drafts,
    evalCapability,
    evalStores,
    guestErasure,
    hostThemes,
    hosting,
    hostnameSetup,
    ingestionUsage,
    kernel,
    log,
    models,
    moduleDeps,
    platformTenant,
    plugins,
    prices,
    quota,
    resolver,
    runtime,
    serviceLimitsGate,
    settings,
    taskIndex,
    taskStore,
    testRunnerOperator,
    testRunnersAllowed,
    vault,
    webhooks,
  } = deps;
  registerHostRoutes(app, {
    clients,
    definitions,
    configEntries,
    rules: hosting,
    issuer: input.endpoints?.issuer,
    altinnResource: input.endpoints?.altinnResource,
    platformLogin: input.platformLogin,
    theme: hostThemes.hostTheme,
  });
  app.use('*', clientCors(clients));
  for (const path of [
    '/v1/*',
    '/api/tools/*',
    '/api/mcp',
    '/a2a',
    '/a2a/*',
    '/api/datasets',
    '/api/datasets/*',
    '/api/facets',
    '/api/conversations',
    '/api/conversations/*',
    '/api/projects',
    '/api/projects/*',
    '/api/memory',
    '/api/memory/*',
    '/tenants/:tenant/datasets/:id/enrichment/hypothetical-questions/proposals',
  ])
    app.use(path, serviceLimitsGate);
  if (admin)
    mountExtensions(app, {
      platformTenant,
      admin,
      authenticate: async (request) => (await callerOf(request))?.principal,
      vault,
      connections,
      directory,
      tasks: () => taskIndex.running(),
      allTasks: () => taskIndex.all(),
      catalogSkips: input.catalogSkips ?? [],
      hiddenService: (tenant, id) => isHiddenService(definitions, tenant, id),
      // The feedback list shows a question only to whom may read its run (ADR 0077).
      ...(input.kept
        ? {
            hiddenKept: async (viewer: Principal, runs: Task[]) => {
              const capabilities = await definitions.capabilities();
              return hiddenKeptTurns(keptTurnsIn(input.kept), viewer, runs, {
                managesServices: true,
                configOf: (id) =>
                  capabilities.find((x) => x.capability.descriptor.id === id)?.capability.config,
              });
            },
          }
        : {}),
      names: actorNames(configEntries),
      secretUses: secretUses({
        configEntries,
        catalog: config.catalog,
        connections,
        definitions,
      }),
      platformSecretUses: platformSecretUses({
        configEntries,
        catalog: config.catalog,
        definitions,
        platformTenant,
        platformScope,
      }),
      eval: {
        kernel,
        evalCapability: evalCapability.descriptor.id,
        ...evalStores,
        runnable: (principal, capability) => resolvesTo(resolver, principal, capability),
        runOf: async (id) => (await taskStore.get(id))?.task,
        runEvents: (id) => log.read(id, 0, () => false),
      },
    });
  if (admin) {
    claimHooks.admin = admin;
    const authenticate = async (request: Request) => (await callerOf(request))?.principal;
    registerPortalRoutes(app, {
      admin,
      authenticate,
      definitions,
      tasks: (tenant) => taskIndex.all(tenant),
      retentionOf: (capability) => retentionFor(settings, capability.service.tenant, capability),
      task: hidingInternalTasks(definitions, async (id) => (await taskStore.get(id))?.task),
      ...(taskIndex.envelopes ? { taskEnvelopes: taskIndex.envelopes } : {}),
      events: (id) => withoutFeedback(log.read(id, 0, () => false)),
      ...(taskIndex.usageEvents ? { usageEvents: taskIndex.usageEvents } : {}),
      ...(taskIndex.eventsOfType ? { eventsOfType: taskIndex.eventsOfType } : {}),
      ...(taskStore.erasures
        ? {
            erasures: (tenant: string, ids: string[]) =>
              taskStore.erasures?.(tenant, ids) ?? Promise.resolve([]),
          }
        : {}),
      ...(input.kept ? { keptTurns: input.kept.store.keptTurns.bind(input.kept.store) } : {}),
      apiKeys,
      connections,
      requirementFor:
        input.serviceRequirement ??
        (() => ({
          resource: 'urn:altinn:resource:digdir-genai-platform',
          action: 'use-services',
        })),
      prices,
      modelResidency: (id) => models.describe().find((m) => m.id === id)?.residency,
      serviceDataLocation: (spec) => serviceDataLocation(spec, plugins),
      ingestionUsage,
      ...(input.gatewayUsage ? { gatewayUsage: input.gatewayUsage } : {}),
      countingRule: () => {
        const { endpoints } = runtime.catalog.effective().models;
        return throughGatewayConnections(
          models.describe(),
          (endpoint) =>
            (endpoints[endpoint] as { gateway?: unknown } | undefined)?.gateway === true,
        );
      },
      projectTasks: (tenant) => projectTasks(configurables.store, tenant),
      quota,
      serviceHealth: async (tenant, service) => {
        const found = await definitions.get('Service', tenant, service);
        const spec = (found?.definition as { spec?: { model?: ServiceModels } } | undefined)?.spec;
        return spec ? serviceHealth(spec.model, models.describe()) : undefined;
      },
      traces: { enabled: Boolean(input.traces?.()), content: Boolean(input.traces?.()?.content) },
      drafts,
      convertsUploads: Boolean(input.uploadConvert),
      names: actorNames(configEntries),
      guestName: async (tenant, client, personKey) =>
        (await appGuests.guest(tenant, client, personKey))?.name,
      batchTasks: (tenant) => batchTasksOf(configurables.store, tenant),
      ...(input.lockdown ? { lockdown: input.lockdown } : {}),
      lifecycle: (tenant, service) => lifecycleOf(configEntries, tenant, service),
      testRunnerKeys: testRunnersAllowed,
      ...(testRunnerOperator ? { isOperator: testRunnerOperator } : {}),
      directory: () => directory.list(),
      inbox: (viewer) => collectInbox(later.modules(), viewer),
    });
    registerConsoleRoutes(app, { ...consoleDeps, admin, authenticate });
    config.mount(app, admin, authenticate);
    registerFrontendRoutes(app, {
      admin,
      authenticate,
      clients,
      definitions,
      apiKeys,
      webhooks,
      names: actorNames(configEntries),
      ...(input.lockdown ? { lockdown: input.lockdown } : {}),
      ...(input.endpoints ? { endpoints: input.endpoints } : {}),
      ...(input.logger ? { logger: input.logger } : {}),
    });
    registerGuestRoutes(app, {
      admin,
      authenticate,
      clients,
      definitions,
      hosting,
      guests: appGuests,
      erasure: guestErasure,
      claims: hostnameSetup.claims,
    });
    registerHostnameRoutes(app, {
      ...claimDeps(),
      admin,
      authenticate,
      ...(input.binder ? { binder: input.binder } : {}),
    });
    const mountDeps = { ...moduleDeps, admin, authenticate, access: tenantAccess };
    for (const m of later.modules()) m.mount(app, mountDeps);
    documentAccessRoutes(app);
    documentDatasetRoutes(app, ['config', 'operator-catalog', ...later.modules().map((m) => m.id)]);
  }
  app.get('/operator/definitions/quarantine', async (c) => {
    const principal = (await callerOf(c.req.raw))?.principal;
    if (!principal) return problem(c, 401, 'Du er ikke logget inn');
    if (principal.kind !== 'operator') return problem(c, 403, 'Ikke tillatt');
    return c.json({ data: runtime.quarantined() });
  });
  // Data on the knowledge server for a dataset the catalog has never known, which the nightly
  // knowledge.check lists and nothing deletes (issue 250). It names datasets of every organisation.
  app.get('/operator/knowledge/orphans', async (c) => {
    const principal = (await callerOf(c.req.raw))?.principal;
    if (!principal) return problem(c, 401, 'Du er ikke logget inn');
    if (principal.kind !== 'operator') return problem(c, 403, 'Ikke tillatt');
    return c.json({ data: (await input.knowledgeOrphans?.list()) ?? [] });
  });
};
