import type { Principal, Ref } from '@genai/contracts';
import type { PolicyDecisionPoint } from '@genai/kernel';
import type { PersonKey } from './altinn-people.js';
import { platformRightsOf } from './platform-rights.js';
import type { IdentityLookup } from './policy.js';

/** Who a limited service lets in: people by their keyed person id, and Entra ID logins by group. */
export interface ServiceSelection {
  people: readonly string[];
  entraGroups: readonly string[];
}

export interface ServiceAccessOptions {
  /** The service's selection, or undefined when everyone with use-services may call it. */
  selectedFor(tenant: string, service: string): Promise<ServiceSelection | undefined>;
  identities: IdentityLookup;
  key: PersonKey;
  draftServiceOf?: (capability: string) => ServiceTarget | undefined;
}

export interface ServiceTarget {
  tenant: string;
  service: string;
}

const entraGroupId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An Entra ID group object id, the only form a service's access list takes a group in. */
export const isEntraGroupId = (value: string) => entraGroupId.test(value);

/** The most Entra groups one service's access list may name. */
export const maxServiceEntraGroups = 20;

/** True when an Entra ID login the verifier trusted is in one of the groups. */
const inGroups = (principal: Principal, groups: readonly string[]) => {
  if (groups.length === 0 || principal.assurance !== 'entraid' || !principal.entraGroups)
    return false;
  const wanted = new Set(groups.map((g) => g.toLowerCase()));
  return principal.entraGroups.some((g) => wanted.has(g.toLowerCase()));
};

export const serviceOfCapability = (resource: Ref) => {
  const [owner, service] = resource.id.split('/');
  if (resource.kind !== 'capability' || !owner || !service) return undefined;
  return { tenant: owner, service };
};

/**
 * Limits invoking a service to the people its tenant selected, by person or by Entra ID group;
 * machines and operators are not people and pass through. A group only narrows: the login must
 * already be one the verifier let in.
 */
export const serviceAccessPolicy = (
  inner: PolicyDecisionPoint,
  options: ServiceAccessOptions,
): PolicyDecisionPoint => ({
  decide: async (principal: Principal, action, resource) => {
    if (action !== 'invoke' || principal.kind !== 'employee')
      return inner.decide(principal, action, resource);
    const draft =
      resource.kind === 'capability' ? options.draftServiceOf?.(resource.id) : undefined;
    const target = draft ?? serviceOfCapability(resource);
    if (!target || principal.tenant !== target.tenant)
      return inner.decide(principal, action, resource);
    if (draft && platformRightsOf(principal, target.tenant).includes('manage-services'))
      return inner.decide(principal, action, resource);
    let selected: ServiceSelection | undefined;
    try {
      selected = await options.selectedFor(target.tenant, target.service);
    } catch {
      return { allow: false, reason: 'the access list for this service could not be read' };
    }
    if (selected === undefined) return inner.decide(principal, action, resource);
    if (inGroups(principal, selected.entraGroups)) return inner.decide(principal, action, resource);
    const personId =
      selected.people.length > 0
        ? await options.identities.personId(principal.issuer, principal.subject)
        : undefined;
    const ids = personId ? (options.key.all?.(personId) ?? [options.key(personId)]) : [];
    if (!ids.some((id) => selected.people.includes(id)))
      return {
        allow: false,
        reason: 'the organisation has limited this service to selected people',
      };
    return inner.decide(principal, action, resource);
  },
});
