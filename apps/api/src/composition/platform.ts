import { sweepGuests, eraseGuest } from '../app-guests.js';
import { loginModeOf } from '@genai/identity';
import { serviceDrafts } from '../service-drafts.js';
import { lifecycleOf } from '../service-lifecycle.js';
import type { Principal } from '@genai/contracts';
import { actorOf } from '../admin.js';
import type { Definition } from '@genai/definitions';
import { collectInbox } from '../operator-inbox.js';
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
import type { ModuleDepsParts } from './assembly.js';
import type { ExtensionsParts } from './extensions.js';
import type { MountParts } from './mount.js';
import type { Later } from './later.js';

/** The object createPlatform returns. */
export const platformOf = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'prices' | 'settings' | 'vault'> &
    Pick<HostingParts, 'clients' | 'webhooks'> &
    Pick<TracingParts, 'evalStores' | 'evaluators'> &
    Pick<UsageParts, 'appGuests' | 'quota'> &
    Pick<
      RuntimeParts,
      | 'connections'
      | 'embedders'
      | 'kernel'
      | 'knowledge'
      | 'mcp'
      | 'models'
      | 'plugins'
      | 'registry'
      | 'rerank'
      | 'runtime'
      | 'writers'
    > &
    Pick<IngestionParts, 'config' | 'configurables' | 'missingFlows' | 'unmaskedInput'> &
    Pick<PublishingParts, 'definitions' | 'resync'> &
    Pick<AddressesParts, 'serviceAddress'> &
    Pick<CapabilitiesParts, 'resolver'> &
    Pick<
      CallersParts,
      | 'answersInFlight'
      | 'apiKeys'
      | 'caseSlots'
      | 'directory'
      | 'gate'
      | 'principalAuth'
      | 'registered'
      | 'toolConnections'
    > &
    Pick<ConversationsParts, 'guestErasure'> &
    Pick<ConsoleParts, 'drafts' | 'flags' | 'labels' | 'organization'> &
    Pick<ModuleDepsParts, 'moduleDeps'> &
    Pick<ExtensionsParts, 'extensions'> &
    Pick<MountParts, 'mount'>,
  later: Pick<Later, 'modules'>,
) => {
  const {
    answersInFlight,
    apiKeys,
    appGuests,
    caseSlots,
    clients,
    config,
    configEntries,
    configurables,
    connections,
    definitions,
    directory,
    drafts,
    embedders,
    evalStores,
    evaluators,
    extensions,
    flags,
    gate,
    guestErasure,
    kernel,
    knowledge,
    labels,
    mcp,
    missingFlows,
    models,
    moduleDeps,
    mount,
    organization,
    plugins,
    prices,
    principalAuth,
    quota,
    registered,
    registry,
    rerank,
    resolver,
    resync,
    runtime,
    serviceAddress,
    settings,
    toolConnections,
    unmaskedInput,
    vault,
    webhooks,
    writers,
  } = deps;

  return {
    sweepGuests: () =>
      sweepGuests({ ...guestErasure, store: appGuests }, new Date(), async () =>
        (await clients.list())
          .filter((c) => c.definition.spec.hosted === true)
          .map((c) => ({
            tenant: c.definition.metadata.tenant,
            client: c.definition.metadata.id,
            mode: loginModeOf(c.definition),
          })),
      ),
    eraseGuest: (guest: { tenant: string; client: string; id: string }) =>
      eraseGuest({ ...guestErasure, store: appGuests }, guest.tenant, guest.client, guest.id),
    kernel,
    settings,
    registry,
    tenantGate: gate,
    caller: principalAuth.authenticate,
    registered,
    quota,
    plugins,
    extensions,
    directory,
    organization,
    modelDiscovery: runtime.modelDiscovery,
    learnModelCapabilities: runtime.learnModelCapabilities,
    labels,
    apiKeys,
    clients,
    webhooks,
    evalStores,
    evaluators,
    connections,
    mcp,
    vault,
    definitions,
    quarantined: () => runtime.quarantined(),
    toolConnections,
    serviceDrafts: serviceDrafts(configurables.store, definitions),
    lifecycle: (tenant: string, service: string) => lifecycleOf(configEntries, tenant, service),
    resolver,
    models,
    knowledge,
    rerank,
    embedders,
    writers,
    catalog: config.catalog,
    descriptors: runtime.descriptors,
    unmaskedInput,
    missingFlows,
    serviceAddress: (tenant: string, service: string, principal: Principal) =>
      serviceAddress(
        tenant,
        service,
        actorOf(principal.actor ?? principal),
        principal,
        'Adresse ved publisering',
      ),
    themeProblems: async (d: Definition) =>
      (await later
        .modules()
        .find((m) => m.id === 'themes')
        ?.checkPublish?.(d, d.metadata.tenant)) ?? [],
    liveSessions: runtime.liveSessions,
    liveDrafts: moduleDeps.liveDrafts,
    ingestion: config.ingestion,
    gates: configurables.gates,
    guardrailRules: configurables.rules,
    configEntries: configurables.store,
    prices,
    drafts,
    modules: later.modules(),
    inbox: (viewer: Principal) => collectInbox(later.modules(), viewer),
    evalSlots: caseSlots,
    answers: answersInFlight,
    blockOrigin: input.blockOrigin,
    flags,
    sync: resync,
    mount,
  };
};
