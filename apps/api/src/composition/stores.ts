import { defaultPlatformTenant, InMemoryConfigEntryStore } from '@genai/composition';
import { TenantSecretVault } from '../extensions.js';
import { TenantSecrets } from '@genai/providers-mcp-client';
import { SettingsRegistry, platformSettings } from '@genai/definitions';
import type { Principal } from '@genai/contracts';
import { checkOverrides, serviceOverridesOf } from '../settings-runtime.js';
import {
  InMemoryTaskStore,
  InMemoryEventLog,
  InMemoryThreadErasure,
  InMemoryTaskContentErasure,
} from '@genai/kernel';
import type { ModelPrice } from '../draft-runner.js';
import type { PlatformInput } from './input.js';
import type { Later } from './later.js';

/** The stores every other area builds on: config entries, secrets, settings, tasks and the event log. */
export const setupStores = (input: PlatformInput, later: Pick<Later, 'definitions'>) => {
  const platformTenant = input.platformTenant ?? defaultPlatformTenant;
  const configEntries = input.configurables?.store ?? new InMemoryConfigEntryStore();
  const vault = new TenantSecretVault(input.tenantSecrets);
  const tenantSecrets = new TenantSecrets(vault.resolver(input.secrets));
  const settings = input.settings ?? new SettingsRegistry(platformSettings);
  const overridePolicy = {
    check: async (
      principal: Principal,
      overrides?: Record<string, unknown>,
      target?: { capability: string; entryPoint: string },
    ) => {
      const compiled = target
        ? (await later.definitions().capabilities()).find(
            (c) => c.capability.descriptor.id === target.capability,
          )
        : undefined;
      return checkOverrides(
        settings,
        principal,
        overrides,
        serviceOverridesOf(compiled?.capability.config, target?.entryPoint),
      );
    },
  };
  const taskStore = input.tasks ?? new InMemoryTaskStore();
  const eventLog = input.log ?? new InMemoryEventLog();
  const threadErasure =
    input.threadErasure ??
    (eventLog instanceof InMemoryEventLog && taskStore instanceof InMemoryTaskStore
      ? new InMemoryThreadErasure(eventLog, taskStore)
      : undefined);
  const taskErasure =
    input.taskErasure ??
    (eventLog instanceof InMemoryEventLog && taskStore instanceof InMemoryTaskStore
      ? new InMemoryTaskContentErasure(eventLog, taskStore)
      : undefined);
  // The runtime keeps this record as the per-1,000-token view of the catalogue's prices.
  const prices = { ...(input.prices ?? {}) } as Record<string, ModelPrice>;
  return {
    configEntries,
    eventLog,
    overridePolicy,
    platformTenant,
    prices,
    settings,
    taskErasure,
    taskStore,
    tenantSecrets,
    threadErasure,
    vault,
  };
};

export type StoresParts = ReturnType<typeof setupStores>;
