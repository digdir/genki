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
import type { ConversationsParts, MemoryWriterParts } from './conversations.js';
import type { ConsoleParts } from './console.js';
import type { ModuleDepsParts } from './assembly.js';
import type { ExtensionsParts } from './extensions.js';
import type { Later } from './later.js';
import type { Hono, Env, Schema } from 'hono';
import type { Admin } from '../admin.js';
import { mountAdminRoutes } from './mount/admin.js';
import { mountProtocols } from './mount/protocols.js';
import { mountUserRoutes } from './mount/user.js';

/** mount(app, admin) adds every route, in today's order. */
export const setupMount = (
  input: PlatformInput,
  deps: Pick<
    StoresParts,
    | 'configEntries'
    | 'overridePolicy'
    | 'platformTenant'
    | 'prices'
    | 'settings'
    | 'taskStore'
    | 'vault'
  > &
    Pick<
      HostingParts,
      'claimHooks' | 'clients' | 'hosting' | 'hostnameSetup' | 'taskIndex' | 'webhooks'
    > &
    Pick<TracingParts, 'evalCapability' | 'evalStores'> &
    Pick<UsageParts, 'appGuests' | 'quota'> &
    Pick<
      RuntimeParts,
      | 'blobStore'
      | 'connections'
      | 'kernel'
      | 'knowledge'
      | 'knowledgeAdapters'
      | 'log'
      | 'models'
      | 'plugins'
      | 'registry'
      | 'runtime'
      | 'uploads'
      | 'writerAdapters'
    > &
    Pick<IngestionParts, 'config' | 'configurables' | 'ingestionUsage'> &
    Pick<PublishingParts, 'definitions'> &
    Pick<AddressesParts, 'claimDeps'> &
    Pick<
      CapabilitiesParts,
      'boundServiceReads' | 'healthOf' | 'lifecycleFor' | 'modeLookup' | 'resolver'
    > &
    Pick<
      CallersParts,
      | 'answersInFlight'
      | 'apiKeys'
      | 'callerOf'
      | 'directory'
      | 'limiter'
      | 'modelsOf'
      | 'principalAuth'
      | 'serviceLimitsGate'
      | 'testRunnerOperator'
      | 'testRunnersAllowed'
    > &
    Pick<
      ConversationsParts,
      | 'conversationDeleted'
      | 'conversations'
      | 'guestEnded'
      | 'guestErasure'
      | 'memoryPlace'
      | 'memorySettingOf'
      | 'projectDocuments'
      | 'recordMemory'
      | 'userMemory'
      | 'userProjects'
    > &
    Pick<ConsoleParts, 'consoleDeps' | 'consoleOperator' | 'drafts' | 'flags'> &
    Pick<ModuleDepsParts, 'moduleDeps'> &
    Pick<MemoryWriterParts, 'turnMemory'> &
    Pick<ExtensionsParts, 'hostThemes'>,
  later: Pick<Later, 'modules'>,
) => {
  const mount = <E extends Env, S extends Schema, B extends string>(
    app: Hono<E, S, B>,
    admin?: Admin,
  ) => {
    mountAdminRoutes(app, admin, input, deps, later);
    const protocols = mountProtocols(app, admin, input, deps);
    mountUserRoutes(app, admin, input, { ...deps, ...protocols });
  };
  return { mount };
};

export type MountParts = ReturnType<typeof setupMount>;
