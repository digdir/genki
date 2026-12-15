import {
  type CompiledCapability,
  toCapabilities,
  type ServiceDefinition,
  type PromptFiles,
  modeCapabilityOf,
  variantId,
  flowUsesOf,
  variantStrategyOf,
} from '@genai/definitions';
import { modeTurn } from '../research-turns.js';
import { serviceHealth, type ServiceModels } from '../service-health.js';
import { lifecycleOf, pausedMessage } from '../service-lifecycle.js';
import type { Principal } from '@genai/contracts';
import { t } from '../i18n/index.js';
import { chooseEnvironment, allowedEnvironments } from '../service-environments.js';
import { seeingInternalServices } from '../internal-services.js';
import { guestUnfitness } from '../app-guests.js';
import { runtimeDocumentTypes, runtimeMediaTypes, runtimeFileTypes } from '../runtime-documents.js';
import { stepMediaTypes } from '../operation-governance.js';
import { type OptionCache, capabilityResolver, facetOptions, serviceDatasets } from './resolver.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { UsageParts } from './usage.js';
import type { RuntimeParts } from './runtime.js';
import type { IngestionParts } from './ingestion.js';
import type { PublishingParts } from './publishing.js';

/** Pinned capabilities, modes and the capability resolver over the published definitions. */
export const setupCapabilities = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries'> &
    Pick<HostingParts, 'clients'> &
    Pick<UsageParts, 'researchSpend'> &
    Pick<
      RuntimeParts,
      'decorate' | 'kernel' | 'knowledge' | 'limited' | 'models' | 'registry' | 'runtime' | 'store'
    > &
    Pick<IngestionParts, 'flowIn'> &
    Pick<PublishingParts, 'definitions'>,
) => {
  const {
    clients,
    configEntries,
    decorate,
    definitions,
    flowIn,
    kernel,
    knowledge,
    limited,
    models,
    registry,
    researchSpend,
    runtime,
    store,
  } = deps;

  const pin = async (compiled: CompiledCapability, version: number) => {
    const found = await store.get('Service', compiled.service.tenant, compiled.service.id, version);
    if (!found || found.version !== version || found.definition.kind !== 'Service')
      return undefined;
    const variant = toCapabilities(found.definition, found.version, found.files).find(
      (c) => c.variant === compiled.variant,
    );
    if (!variant) return undefined;
    const id = `${variant.capability.descriptor.id}@${version}`;
    const shared = compiled.capability.descriptor.availableTo;
    const descriptor = { ...variant.capability.descriptor, id };
    if (shared === undefined) delete descriptor.availableTo;
    else descriptor.availableTo = shared;
    const pinned: CompiledCapability = {
      ...variant,
      capability: { ...variant.capability, descriptor },
    };
    const registered = registry.all().find((c) => c.descriptor.id === id);
    if (
      !registered ||
      JSON.stringify(registered.descriptor.availableTo) !== JSON.stringify(shared)
    ) {
      const decorated = limited(
        await decorate(pinned.capability, {
          compiled: pinned,
          definition: found.definition,
          origin: 'service',
        }),
      );
      registry.replace((c) => c.descriptor.id === id, [decorated]);
    }
    return pinned;
  };
  const registerMode = async (
    found: { definition: ServiceDefinition; version: number; files?: PromptFiles },
    base: string,
    mode: string,
  ) => {
    const compiled = (await definitions.capabilities()).find(
      (c) => c.capability.descriptor.id === base,
    );
    const own = modeCapabilityOf(found.definition, found.version, base, mode, found.files);
    if (!own || !compiled) return undefined;
    const shared = compiled.capability.descriptor.availableTo;
    const descriptor = { ...own.descriptor };
    if (shared === undefined) delete descriptor.availableTo;
    else descriptor.availableTo = shared;
    const capability = { ...own, descriptor };
    const id = descriptor.id;
    if (!registry.all().some((c) => c.descriptor.id === id)) {
      const decorated = limited(
        await decorate(capability, {
          compiled: { ...compiled, capability, variant: mode, chat: false },
          definition: found.definition,
          origin: 'service',
        }),
      );
      registry.replace((c) => c.descriptor.id === id, [decorated]);
    }
    return id;
  };
  const modeLookup = modeTurn({
    definition: async (tenant, service, version) => {
      const found = await definitions.get('Service', tenant, service, version);
      return found?.definition.kind === 'Service' && found.definition.metadata.tenant === tenant
        ? { definition: found.definition, version: found.version, files: found.files }
        : undefined;
    },
    register: registerMode,
    spend: researchSpend,
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  const healthOf = (compiled: CompiledCapability) =>
    serviceHealth(
      (compiled.capability.config as { model?: ServiceModels } | undefined)?.model,
      models.describe(),
    );
  const lifecycleFor = (compiled: CompiledCapability) =>
    lifecycleOf(configEntries, compiled.service.tenant, compiled.service.id);
  const optionCache: OptionCache = new Map();
  const datasetsOf = (compiled: CompiledCapability) => {
    const known = knowledge.datasets();
    return compiled.capability.grants.flatMap((g) => {
      if (g.port !== 'knowledge') return [];
      const id = knowledge.resolve(g.ref.id) ?? g.ref.id;
      return [id, ...(known.get(id)?.aliases ?? [])];
    });
  };
  const boundServiceReads = async (principal: Principal, names: string[]) => {
    const bound = principal.confinedTo;
    if (!bound) return true;
    const used = new Set(
      (await definitions.capabilities())
        .filter((c) => c.service.tenant === bound.tenant && c.service.id === bound.service)
        .flatMap(datasetsOf),
    );
    return names.some((name) => used.has(name));
  };
  const resolver = capabilityResolver(definitions, kernel, {
    pin,
    environment: async (principal, compiled, requested, version) =>
      principal.kind === 'guest' && version !== undefined
        ? {
            ok: false,
            code: 'environment_not_authorized',
            message: t('services.environmentPinNotAllowed', { version }),
          }
        : chooseEnvironment(
            configEntries,
            compiled.service,
            requested,
            await allowedEnvironments(principal, clients),
            version === undefined ? undefined : { version, latest: compiled.service.version },
          ),
    unfitForGuests: async (compiled) => {
      const { tenant, id, version } = compiled.service;
      const found = await seeingInternalServices(() =>
        definitions.get('Service', tenant, id, version),
      );
      return !found || guestUnfitness(found.definition).length > 0;
    },
    fieldOptions: (principal, tenant, from) =>
      facetOptions(knowledge, optionCache, principal, tenant, from),
    paused: async (compiled) =>
      healthOf(compiled).status === 'paused' || (await lifecycleFor(compiled)).state === 'paused',
    pauseReason: async (compiled) => {
      const lifecycle = await lifecycleFor(compiled);
      return lifecycle.state === 'paused' ? pausedMessage(lifecycle) : healthOf(compiled).reason;
    },
    pausedByTenant: async (compiled) => {
      const lifecycle = await lifecycleFor(compiled);
      return lifecycle.state === 'paused' ? pausedMessage(lifecycle) : undefined;
    },
    archived: async (compiled) => (await lifecycleFor(compiled)).state === 'archived',
    chat: async (compiled) => {
      const found = await definitions.get('Service', compiled.service.tenant, compiled.service.id);
      return (
        (found?.definition as { spec?: { exposure?: { chat?: boolean } } } | undefined)?.spec
          ?.exposure?.chat === true
      );
    },
    documents: async (compiled) =>
      runtimeDocumentTypes(
        (await definitions.get('Service', compiled.service.tenant, compiled.service.id))?.definition
          .spec,
        { converted: Boolean(input.uploadConvert) },
      ),
    media: async (compiled) =>
      runtimeMediaTypes(
        (await definitions.get('Service', compiled.service.tenant, compiled.service.id))?.definition
          .spec,
      ),
    files: async (compiled) => {
      const spec = (await definitions.get('Service', compiled.service.tenant, compiled.service.id))
        ?.definition.spec;
      if (!spec) return [];
      const typed = spec as ServiceDefinition['spec'];
      const variant = typed.variants?.find((v) => variantId(v) === compiled.variant);
      const uses = flowUsesOf(typed);
      const own = uses.filter((u) => u.variant === compiled.variant);
      const runsService = !variant || variantStrategyOf(typed, variant) === typed.strategy;
      const refs = (own.length ? own : runsService ? uses.filter((u) => !u.variant) : []).map(
        (u) => u.flow,
      );
      if (refs.length === 0) return [];
      const stepTypes = await stepMediaTypes(refs, {
        descriptors: runtime.descriptors,
        flow: (ref) => flowIn(compiled.service.tenant, ref),
      });
      return runtimeFileTypes(spec, stepTypes);
    },
    batch: async (compiled) => {
      const found = await definitions.get('Service', compiled.service.tenant, compiled.service.id);
      return (
        (found?.definition as { spec?: { batch?: { enabled?: boolean } } } | undefined)?.spec?.batch
          ?.enabled === true
      );
    },
    searches: (principal, compiled) => serviceDatasets(knowledge, principal, compiled),
    datasets: datasetsOf,
  });
  return { boundServiceReads, healthOf, lifecycleFor, modeLookup, optionCache, pin, resolver };
};

export type CapabilitiesParts = ReturnType<typeof setupCapabilities>;
