import { InMemoryTenantApiKeys, portalAdminHandlers } from '../routes/portal-routes.js';
import { createKeyPoliciesModule } from '../key-policies.js';
import { createServiceRequestsModule } from '../service-requests.js';
import { createServiceMemoryModule } from '../memory-routes.js';
import { createServiceDeleteModule } from '../service-delete.js';
import { adminExtensions } from '../extensions.js';
import { TenantSecrets } from '@genai/providers-mcp-client';
import { hostnameAdminHandlers, releaseEnvironmentClaims } from '../hostname-claims.js';
import { guestAdminHandlers } from '../app-guest-routes.js';
import { environmentsOf } from '../service-environments.js';
import { frontendAdminHandlers } from '../frontends.js';
import { consoleAdminExtensions } from '../routes/console-routes.js';
import { themeChecks } from '../themes.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts, AddressesParts } from './hosting.js';
import type { UsageParts } from './usage.js';
import type { RuntimeParts } from './runtime.js';
import type { IngestionParts } from './ingestion.js';
import type { PublishingParts } from './publishing.js';
import type { CallersParts } from './callers.js';
import type { ConversationsParts } from './conversations.js';
import type { ConsoleParts } from './console.js';
import type { ModuleDepsParts, ModuleListParts } from './assembly.js';
import type { Later } from './later.js';

/** Key policies and the extensions the platform API mounts. */
export const setupExtensions = async (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'vault'> &
    Pick<HostingParts, 'claimClock' | 'claimHooks' | 'clients' | 'hosting' | 'hostnameSetup'> &
    Pick<UsageParts, 'appGuests'> &
    Pick<RuntimeParts, 'connections' | 'mcp' | 'refreshTools'> &
    Pick<IngestionParts, 'config'> &
    Pick<PublishingParts, 'definitions' | 'resync'> &
    Pick<AddressesParts, 'claimDeps'> &
    Pick<CallersParts, 'apiKeys' | 'directory' | 'testRunnerOperator' | 'testRunnersAllowed'> &
    Pick<ConversationsParts, 'guestErasure' | 'guestsLeft' | 'userMemory'> &
    Pick<ConsoleParts, 'consoleDeps' | 'pluginRegistry'> &
    Pick<ModuleDepsParts, 'moduleDeps'> &
    Pick<ModuleListParts, 'clock'>,
  later: Pick<Later, 'modules'>,
) => {
  const {
    apiKeys,
    appGuests,
    claimClock,
    claimDeps,
    claimHooks,
    clients,
    clock,
    config,
    configEntries,
    connections,
    consoleDeps,
    definitions,
    directory,
    guestErasure,
    guestsLeft,
    hosting,
    hostnameSetup,
    mcp,
    moduleDeps,
    pluginRegistry,
    refreshTools,
    resync,
    testRunnerOperator,
    testRunnersAllowed,
    userMemory,
    vault,
  } = deps;
  const keyPolicies =
    input.keyPolicies ??
    (apiKeys instanceof InMemoryTenantApiKeys ? apiKeys : new InMemoryTenantApiKeys());
  later.modules().push(
    createKeyPoliciesModule({
      policies: keyPolicies,
      keys: apiKeys,
    })(moduleDeps),
    createServiceRequestsModule({
      locked: input.lockdown !== undefined,
      claims: hostnameSetup.claims,
      clients,
      ...(clock ? { now: () => new Date(clock()) } : {}),
    })(moduleDeps),
    createServiceMemoryModule({ store: userMemory })(moduleDeps),
    createServiceDeleteModule({
      clients,
      apiKeys,
      claims: hostnameSetup.claims,
      removeClient: async (principal, tenant, id, reason) =>
        Boolean(
          (
            await claimHooks.admin?.perform(principal, 'platform.clients.remove', {
              tenant,
              id,
              reason,
            })
          )?.ok,
        ),
      onDeleted: async (tenant, id) => {
        await userMemory.clearService(tenant, id);
      },
      ...(input.now ? { now: input.now } : {}),
    })(moduleDeps),
  );
  if (input.verifyPluginsOnBoot)
    void pluginRegistry.verifyUnverified('boot').catch(() => undefined);
  if (later.modules().some((m) => m.decorateCapability)) await resync();

  const extensions = {
    ...adminExtensions({
      tools: {
        connections,
        source: mcp,
        secrets: new TenantSecrets(vault.resolver(input.secrets)),
        onToolsChanged: refreshTools,
        ...(input.logger ? { log: input.logger } : {}),
      },
      directory,
    }),
    ...portalAdminHandlers({
      apiKeys,
      policies: keyPolicies,
      testRunnerKeys: testRunnersAllowed,
      ...(testRunnerOperator ? { isOperator: testRunnerOperator } : {}),
    }),
    ...hostnameAdminHandlers(claimDeps()),
    ...guestAdminHandlers({
      clients,
      definitions,
      hosting,
      environments: (tenant, service) => environmentsOf(configEntries, tenant, service),
      guests: appGuests,
      erasure: guestErasure,
      loginChanged: guestsLeft,
    }),
    ...frontendAdminHandlers({
      clients,
      definitions,
      hosting,
      environments: (tenant, service) => environmentsOf(configEntries, tenant, service),
      loginChanged: guestsLeft,
      locked: input.lockdown !== undefined,
      ...(input.reservedClientIds ? { reservedClientIds: input.reservedClientIds } : {}),
    }),
    ...consoleAdminExtensions(consoleDeps),
    ...config.extensions,
    ...Object.fromEntries(later.modules().flatMap((m) => Object.entries(m.handlers ?? {}))),
  };
  const removeEnvironment = extensions['platform.service.environments.remove'];
  if (removeEnvironment)
    extensions['platform.service.environments.remove'] = async (input, principal) => {
      const outcome = await removeEnvironment(input, principal);
      if (outcome.ok)
        await releaseEnvironmentClaims(
          { setup: hostnameSetup, ...claimClock },
          String(input.tenant),
          String(input.id),
          String(input.environment),
        );
      return outcome;
    };

  const hostThemes = themeChecks(configEntries);
  return { extensions, hostThemes };
};

export type ExtensionsParts = Awaited<ReturnType<typeof setupExtensions>>;
