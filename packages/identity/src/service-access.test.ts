import type { Principal, Ref } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import {
  personKeys,
  PLATFORM_RESOURCE,
  serviceAccessPolicy,
  type IdentityLookup,
  type ServiceSelection,
} from './index.js';

const ORG = '991825827';
const key = personKeys('test-secret');
const kari: Principal = { kind: 'employee', issuer: 'ap', subject: 'kari', tenant: ORG };
const per: Principal = { kind: 'employee', issuer: 'ap', subject: 'per', tenant: ORG };
const entra: Principal = { kind: 'employee', issuer: 'entra', subject: 'x', tenant: ORG };
const pids: Record<string, string> = { kari: '01017012345', per: '02027012345' };
const identities: IdentityLookup = { personId: async (_issuer, subject) => pids[subject] };
const service = (id: string, tenant = ORG): Ref => ({
  kind: 'capability',
  id: `${tenant}/${id}/default`,
  tenant,
});

const selection = (value: string[] | ServiceSelection | undefined) =>
  Array.isArray(value) ? { people: value, entraGroups: [] } : value;

const policy = (selected: Record<string, string[] | ServiceSelection>, fail = false) =>
  serviceAccessPolicy(
    { decide: async () => ({ allow: true }) },
    {
      identities,
      key,
      selectedFor: async (tenant, id) => {
        if (fail) throw new Error('store down');
        return tenant === ORG ? selection(selected[id]) : undefined;
      },
    },
  );

describe('access to a service limited to selected people', () => {
  it('lets anyone the inner policy allows invoke a service with no selection', async () => {
    expect((await policy({}).decide(per, 'invoke', service('rapport'))).allow).toBe(true);
  });

  it('leaves a service with no limit open to a login with no known person', async () => {
    const decision = await policy({ rapport: [key(pids.kari as string)] }).decide(
      entra,
      'invoke',
      service('oversetter'),
    );
    expect(decision.allow).toBe(true);
  });

  it('lets a person through a limit saved under an older version of the person key', async () => {
    const rotated = personKeys([
      { version: 1, secret: 'test-secret' },
      { version: 2, secret: 'newer-secret' },
    ]);
    const limited = serviceAccessPolicy(
      { decide: async () => ({ allow: true }) },
      {
        identities,
        key: rotated,
        selectedFor: async () => selection([key(pids.kari as string)]),
      },
    );
    expect((await limited.decide(kari, 'invoke', service('rapport'))).allow).toBe(true);
    expect((await limited.decide(per, 'invoke', service('rapport'))).allow).toBe(false);
  });

  it('lets a selected person invoke the service', async () => {
    const decision = await policy({ rapport: [key(pids.kari as string)] }).decide(
      kari,
      'invoke',
      service('rapport'),
    );
    expect(decision.allow).toBe(true);
  });

  it('refuses a person who is not selected', async () => {
    const decision = await policy({ rapport: [key(pids.kari as string)] }).decide(
      per,
      'invoke',
      service('rapport'),
    );
    expect(decision).toMatchObject({ allow: false });
  });

  it('refuses a login with no known person when the service is limited', async () => {
    const decision = await policy({ rapport: [key(pids.kari as string)] }).decide(
      entra,
      'invoke',
      service('rapport'),
    );
    expect(decision.allow).toBe(false);
  });

  it('refuses when the selection cannot be read', async () => {
    expect((await policy({}, true).decide(kari, 'invoke', service('rapport'))).allow).toBe(false);
  });

  it('leaves API keys and machine clients to their own grants', async () => {
    const system: Principal = { kind: 'agency-system', issuer: 'mp', subject: 'c', tenant: ORG };
    const decision = await policy({ rapport: [] }).decide(system, 'invoke', service('rapport'));
    expect(decision.allow).toBe(true);
  });

  it('lets operators through a limited service', async () => {
    const operator: Principal = { kind: 'operator', issuer: 'entra', subject: 'o', tenant: ORG };
    const decision = await policy({ rapport: [] }).decide(operator, 'invoke', service('rapport'));
    expect(decision.allow).toBe(true);
  });

  it('limits a draft run of a limited service like the service itself, except for people who manage services', async () => {
    const draft: Ref = {
      kind: 'capability',
      id: 'platform/draft/playground/abc',
      tenant: 'platform',
    };
    const drafts = serviceAccessPolicy(
      { decide: async () => ({ allow: true }) },
      {
        identities,
        key,
        selectedFor: async (_tenant, id) =>
          id === 'rapport' ? selection([key(pids.kari as string)]) : undefined,
        draftServiceOf: (id) => (id === draft.id ? { tenant: ORG, service: 'rapport' } : undefined),
      },
    );
    const datasetsOnly: Principal = {
      ...per,
      authorizedFor: [{ org: ORG, resource: PLATFORM_RESOURCE, actions: ['manage-datasets'] }],
    };
    const manager: Principal = {
      ...per,
      authorizedFor: [{ org: ORG, resource: PLATFORM_RESOURCE, actions: ['manage-services'] }],
    };
    expect((await drafts.decide(datasetsOnly, 'invoke', draft)).allow).toBe(false);
    expect((await drafts.decide(manager, 'invoke', draft)).allow).toBe(true);
    expect((await drafts.decide(kari, 'invoke', draft)).allow).toBe(true);
  });

  it('does not limit other actions than invoking', async () => {
    expect((await policy({ rapport: [] }).decide(per, 'read', service('rapport'))).allow).toBe(
      true,
    );
  });
});

describe('access to a service limited to Entra ID groups', () => {
  const PILOTS = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const OTHERS = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const entraIn = (...groups: string[]): Principal => ({
    kind: 'employee',
    issuer: 'ansattporten',
    subject: 'entra-1',
    tenant: ORG,
    assurance: 'entraid',
    entraGroups: groups,
  });
  const pilotsOnly = { rapport: { people: [], entraGroups: [PILOTS] } };

  it('lets an Entra login in a chosen group invoke the service', async () => {
    const decision = await policy(pilotsOnly).decide(
      entraIn(OTHERS, PILOTS),
      'invoke',
      service('rapport'),
    );
    expect(decision.allow).toBe(true);
  });

  it('refuses an Entra login in none of the chosen groups', async () => {
    const decision = await policy(pilotsOnly).decide(entraIn(OTHERS), 'invoke', service('rapport'));
    expect(decision).toMatchObject({
      allow: false,
      reason: 'the organisation has limited this service to selected people',
    });
  });

  it('matches a group without regard to case', async () => {
    const upper = { rapport: { people: [], entraGroups: [PILOTS.toUpperCase()] } };
    expect((await policy(upper).decide(entraIn(PILOTS), 'invoke', service('rapport'))).allow).toBe(
      true,
    );
  });

  it("matches an upper-case group on the login's own list", async () => {
    const decision = await policy(pilotsOnly).decide(
      entraIn(PILOTS.toUpperCase()),
      'invoke',
      service('rapport'),
    );
    expect(decision.allow).toBe(true);
  });

  it('refuses an Entra login that carries no groups', async () => {
    const noGroups: Principal = {
      kind: 'employee',
      issuer: 'ansattporten',
      subject: 'entra-2',
      tenant: ORG,
      assurance: 'entraid',
    };
    expect((await policy(pilotsOnly).decide(noGroups, 'invoke', service('rapport'))).allow).toBe(
      false,
    );
  });

  it('refuses a person with no groups on a service limited to groups only', async () => {
    expect((await policy(pilotsOnly).decide(kari, 'invoke', service('rapport'))).allow).toBe(false);
  });

  it('lets chosen people and members of chosen groups in when the list has both', async () => {
    const both = { rapport: { people: [key(pids.kari as string)], entraGroups: [PILOTS] } };
    const decide = (who: Principal) => policy(both).decide(who, 'invoke', service('rapport'));
    expect((await decide(kari)).allow).toBe(true);
    expect((await decide(entraIn(PILOTS))).allow).toBe(true);
    expect((await decide(per)).allow).toBe(false);
    expect((await decide(entraIn(OTHERS))).allow).toBe(false);
  });

  it('counts groups only on an Entra login', async () => {
    const claimed: Principal = { ...kari, entraGroups: [PILOTS] };
    expect((await policy(pilotsOnly).decide(claimed, 'invoke', service('rapport'))).allow).toBe(
      false,
    );
  });

  it('still asks the inner policy about a group member', async () => {
    const refusing = serviceAccessPolicy(
      { decide: async () => ({ allow: false, reason: 'no use-services' }) },
      {
        identities,
        key,
        selectedFor: async () => ({ people: [], entraGroups: [PILOTS] }),
      },
    );
    expect(await refusing.decide(entraIn(PILOTS), 'invoke', service('rapport'))).toMatchObject({
      allow: false,
      reason: 'no use-services',
    });
  });
});
