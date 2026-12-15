import { InMemoryHostnameClaims, type HostnameClaimStore } from '@genai/kernel';
import {
  type HostnameSetup,
  defaultHostnameLimit,
  defaultReservedLabels,
  releaseClientClaims,
  type ClaimDeps,
  type AddressOutcome,
  addressDecision,
  serviceAddressAction,
} from '../hostname-claims.js';
import { type HostingRules, defaultReservedDomains } from '../hosts.js';
import { type Admin, platformActor } from '../admin.js';
import { type ClientStore, InMemoryClients } from '@genai/identity';
import { notifyingClients } from '../frontends.js';
import { createWebhooks, egressSender } from '../webhooks.js';
import { trackTasks } from '../extensions.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { Principal } from '@genai/contracts';
import { serialized } from '../config-store.js';
import { isOperator } from '../rights.js';
import type { PublishingParts } from './publishing.js';

/** Hostnames, clients and the webhooks that watch the task log. */
export const setupHosting = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'eventLog' | 'taskStore' | 'vault'>,
) => {
  const { eventLog, taskStore, vault } = deps;
  const hostnameClaims =
    input.hostnames?.claims ?? input.hosting?.claims ?? new InMemoryHostnameClaims();
  const hostnameSetup: HostnameSetup = {
    target: {},
    limit: defaultHostnameLimit,
    reservedLabels: defaultReservedLabels,
    ...input.hostnames,
    claims: hostnameClaims as HostnameClaimStore,
  };
  const hosting: HostingRules = {
    ...(input.hosting ?? { hostnames: new Map(), reservedDomains: defaultReservedDomains }),
    claims: hostnameSetup.claims,
  };
  const claimHooks: { admin?: Admin } = {};
  const claimClock = input.now ? { now: () => new Date(input.now?.() ?? 0) } : {};
  const clients: ClientStore = notifyingClients(input.clients ?? new InMemoryClients(), {
    saved: (client, before) =>
      before?.spec.hosted === true && client.spec.hosted !== true
        ? releaseClientClaims(
            { setup: hostnameSetup, ...claimClock },
            client.metadata.tenant,
            client.metadata.id,
          )
        : undefined,
    removed: (client) =>
      releaseClientClaims(
        { setup: hostnameSetup, ...claimClock },
        client.metadata.tenant,
        client.metadata.id,
      ),
  });
  const webhooks = createWebhooks({
    clients,
    secrets: vault.resolver(input.secrets),
    send: input.webhookSend ?? egressSender(input.webhookEgress ?? input.egress ?? {}),
    ...(input.webhookDeliveries ? { deliveries: input.webhookDeliveries } : {}),
  });
  const tracker = trackTasks(webhooks.observe(eventLog, taskStore));
  const taskIndex = input.taskIndex ?? tracker;
  return {
    claimClock,
    claimHooks,
    clients,
    hosting,
    hostnameClaims,
    hostnameSetup,
    taskIndex,
    tracker,
    webhooks,
  };
};

export type HostingParts = ReturnType<typeof setupHosting>;

/** Hostname claims and service addresses, once definitions exist. */
export const setupAddresses = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries'> &
    Pick<HostingParts, 'claimHooks' | 'clients' | 'hosting' | 'hostnameSetup'> &
    Pick<PublishingParts, 'definitions'>,
) => {
  const { claimHooks, clients, configEntries, definitions, hosting, hostnameSetup } = deps;

  const claimDeps = (): ClaimDeps => ({
    setup: hostnameSetup,
    rules: hosting,
    clients,
    definitions,
    configEntries,
    locked: input.lockdown !== undefined,
    ...(input.reservedClientIds ? { reservedClientIds: input.reservedClientIds } : {}),
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  async function addressOnPublish(
    definition: { kind: string; metadata: unknown },
    by: string,
    publisher: Principal | undefined,
  ) {
    if (definition.kind !== 'Service' || !hostnameSetup.zone) return;
    const { tenant, id } = definition.metadata as { tenant: string; id: string };
    await serviceAddress(tenant, id, by, publisher, 'Adresse ved publisering');
  }

  const addressWrites = serialized();
  function serviceAddress(
    tenant: string,
    service: string,
    by: string,
    publisher: Principal | undefined,
    reason: string,
  ): Promise<AddressOutcome> {
    return addressWrites(() => assignServiceAddress(tenant, service, by, publisher, reason));
  }

  async function assignServiceAddress(
    tenant: string,
    service: string,
    by: string,
    publisher: Principal | undefined,
    reason: string,
  ): Promise<AddressOutcome> {
    const operator =
      by.startsWith('operator:') || (publisher !== undefined && isOperator(publisher));
    try {
      const admin = claimHooks.admin;
      const decided = await addressDecision(claimDeps(), tenant, service, { operator });
      if (decided.outcome !== 'assign') return decided;
      if (!admin) return { outcome: 'failed' };
      const result = await admin.perform(platformActor('hostnames', tenant), serviceAddressAction, {
        tenant,
        service,
        by,
        byOperator: operator,
        reason,
      });
      if (result.ok) {
        const now = await addressDecision(claimDeps(), tenant, service, { operator });
        if (now.outcome !== 'assign') return now;
      }
      input.logger?.('service address not assigned', { tenant, service });
      return { outcome: 'failed' };
    } catch (error) {
      input.logger?.('service address failed', {
        tenant,
        service,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { outcome: 'failed' };
    }
  }
  return { addressOnPublish, claimDeps, serviceAddress };
};

export type AddressesParts = ReturnType<typeof setupAddresses>;
