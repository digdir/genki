import {
  createSigningKey,
  createTokenVerifier,
  memberEntraScope,
  type ClientRegistry,
  type SigningKey,
  type TrustedEntra,
} from '@genai/identity';
import { createLocalJWKSet, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditEntry } from './admin.js';
import {
  cachedGroupMembers,
  entraNameMatch,
  entraNameMatchFrom,
  failureFields,
  graphGroupMembers,
  nameGrantAudit,
  nameMatchAction,
  sameName,
  type GroupMember,
} from './entra-name-match.js';

const ISSUER = 'https://ansattporten.example';
const AUDIENCE = 'digdir:genai';
const PLATFORM = '991825827';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const OPERATORS = '76d10637-d517-413c-a10b-84675a3ed64b';
const MEMBERS = '789b5488-39ec-47b3-9217-840e5cd957fd';
const TENANT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const APP = '11111111-2222-4333-8444-555555555555';

let key: SigningKey;

beforeAll(async () => {
  key = await createSigningKey('test-name-match');
});

const trusted: TrustedEntra = {
  groups: [OPERATORS],
  userGroups: [MEMBERS],
  clientIds: [],
  emailDomain: 'digdir.no',
  tenant: PLATFORM,
  resource: RESOURCE,
};

const bankId = (overrides: Record<string, unknown> = {}) =>
  new SignJWT({
    acr: 'substantial',
    amr: ['BankID'],
    pid: ['0101', '0112345'].join(''),
    client_id: 'genki-portal',
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject('bankid-subject-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key.privateKey);

let nextId = 0;
const user = (
  displayName: string,
  more: {
    id?: string;
    givenName?: string;
    surname?: string;
    accountEnabled?: boolean;
    userType?: string;
  } = {},
) => ({
  '@odata.type': '#microsoft.graph.user',
  id: more.id ?? `user-${++nextId}`,
  accountEnabled: more.accountEnabled ?? true,
  userType: more.userType ?? 'Member',
  displayName,
  givenName: more.givenName ?? null,
  surname: more.surname ?? null,
});

const graph =
  (groups: Record<string, unknown[]>, calls: string[] = []): typeof fetch =>
  async (input) => {
    const url = String(input);
    calls.push(url);
    const group = /groups\/([^/]+)\/members/.exec(url)?.[1] ?? '';
    return Response.json({ value: groups[group] ?? [] });
  };

const setup = (
  fetchFn: typeof fetch,
  options: {
    audit?: AuditEntry[];
    sessionName?: () => string | undefined;
    appSession?: boolean;
    registeredClients?: ClientRegistry;
  } = {},
) => {
  const audit = options.audit ?? [];
  const match = entraNameMatch({
    groups: { operator: trusted.groups, user: trusted.userGroups ?? [] },
    membersOf: cachedGroupMembers(graphGroupMembers(async () => 'graph-token', fetchFn)),
    onGrant: nameGrantAudit({
      tenant: PLATFORM,
      audit: async (entry) => {
        audit.push(entry);
      },
      now: () => new Date('2026-12-02T10:00:00Z'),
      newId: () => `task-${audit.length + 1}`,
    }),
    sessionName: options.sessionName ?? (() => 'Kari Nordmann'),
  });
  return createTokenVerifier({
    issuers: [
      {
        kind: 'ansattporten',
        issuer: ISSUER,
        audience: AUDIENCE,
        keys: createLocalJWKSet({ keys: [key.publicJwk] }),
        trustedEntra: trusted,
        entraNameMatch: match,
        platformLoginClients: ['genki-portal'],
        platformAppSession: () => options.appSession ?? true,
        platformLoginKey: new Uint8Array(32),
        ...(options.registeredClients ? { registeredClients: options.registeredClients } : {}),
      },
    ],
  });
};

describe('Entra group rights by name for logins without groups', () => {
  it('a BankID login gets member rights when exactly one group member has that name', async () => {
    const verifier = setup(
      graph({ [MEMBERS]: [user('Kari Nordmann'), user('Ola Nordmann')], [OPERATORS]: [] }),
    );

    const { principal } = await verifier.verify(await bankId());

    expect(principal).toMatchObject({
      kind: 'employee',
      assurance: 'substantial',
      tenant: PLATFORM,
      name: 'Kari Nordmann',
      scopes: [memberEntraScope],
    });
    expect(principal.authorizedFor?.map((a) => a.org)).toEqual([PLATFORM]);
  });

  it('a name match never gives operator rights', async () => {
    const verifier = setup(graph({ [OPERATORS]: [user('Nordmann, Kari')], [MEMBERS]: [] }));

    const { principal } = await verifier.verify(await bankId());

    expect(principal.scopes).toEqual([memberEntraScope]);
  });

  it('two people with the same name in different groups give no rights', async () => {
    const verifier = setup(
      graph({ [OPERATORS]: [user('Kari Nordmann')], [MEMBERS]: [user('Kari Nordmann')] }),
    );

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
  });

  it('one person in both groups gets member rights', async () => {
    const verifier = setup(
      graph({
        [OPERATORS]: [user('Kari Nordmann', { id: 'kari' })],
        [MEMBERS]: [user('Kari Nordmann', { id: 'kari' })],
      }),
    );

    const { principal } = await verifier.verify(await bankId());

    expect(principal.scopes).toEqual([memberEntraScope]);
  });

  it('a disabled account or a guest with the name gives no rights', async () => {
    for (const member of [
      user('Kari Nordmann', { accountEnabled: false }),
      user('Kari Nordmann', { userType: 'Guest' }),
    ]) {
      const verifier = setup(graph({ [MEMBERS]: [member], [OPERATORS]: [] }));

      await expect(verifier.verify(await bankId())).rejects.toMatchObject({
        code: 'entra_not_trusted',
      });
    }
  });

  it('the session name wins over a name in the token', async () => {
    const verifier = setup(graph({ [MEMBERS]: [user('Kari Nordmann')], [OPERATORS]: [] }));

    const { principal } = await verifier.verify(await bankId({ name: 'Ola Nordmann' }));

    expect(principal.name).toBe('Kari Nordmann');
  });

  it('two members with the same name give no rights', async () => {
    const verifier = setup(
      graph({
        [MEMBERS]: [
          user('Kari Nordmann'),
          user('Kari  NORDMANN', { givenName: 'Kari', surname: 'Nordmann' }),
        ],
        [OPERATORS]: [],
      }),
    );

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
      hint: 'use-entra',
    });
  });

  it('a name in no group gives no rights', async () => {
    const verifier = setup(graph({ [MEMBERS]: [user('Ola Nordmann')], [OPERATORS]: [] }));

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
  });

  it('a Graph failure refuses the login', async () => {
    const verifier = setup(async () => new Response('busy', { status: 503 }));

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
      hint: 'use-entra',
    });
  });

  it('a login with Altinn rights is left to Altinn', async () => {
    const calls: string[] = [];
    const verifier = setup(graph({ [MEMBERS]: [user('Kari Nordmann')] }, calls));

    const { principal } = await verifier.verify(
      await bankId({
        authorization_details: [
          {
            type: 'ansattporten:altinn:resource',
            resource: RESOURCE,
            authorized_parties: [{ orgno: { ID: '0192:313000000' }, actions: ['use-services'] }],
          },
        ],
      }),
    );

    expect(principal.scopes).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('a login outside a portal or console session gets no rights by name', async () => {
    const calls: string[] = [];
    const verifier = setup(graph({ [MEMBERS]: [user('Kari Nordmann')] }, calls), {
      appSession: false,
    });

    const { principal } = await verifier.verify(await bankId({ client_id: 'genki-admin-mcp' }));

    expect(principal.scopes).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('a login through a client a tenant registered gets no rights by name', async () => {
    const calls: string[] = [];
    const registeredClients: ClientRegistry = {
      byClientId: async (clientId) =>
        clientId === 'tenant-frontend'
          ? {
              clientId,
              audience: AUDIENCE,
              tenant: '313000000',
              service: 'chat',
              client: 'web',
            }
          : undefined,
    };
    const verifier = setup(graph({ [MEMBERS]: [user('Kari Nordmann')] }, calls), {
      registeredClients,
    });

    await expect(
      verifier.verify(await bankId({ client_id: 'tenant-frontend' })),
    ).rejects.toMatchObject({ code: 'not_authorized_for_org' });
    expect(calls).toEqual([]);
  });

  it('every grant by name is in the audit log', async () => {
    const audit: AuditEntry[] = [];
    const verifier = setup(graph({ [MEMBERS]: [user('Kari Nordmann')], [OPERATORS]: [] }), {
      audit,
    });
    const token = await bankId();

    await verifier.verify(token);
    await verifier.verify(token);

    expect(audit).toEqual([
      {
        task: 'task-1',
        tenant: PLATFORM,
        action: nameMatchAction,
        actor: `employee:${ISSUER}:bankid-subject-1`,
        at: '2026-12-02T10:00:00.000Z',
        outcome: 'applied',
        target: `entra-group:${MEMBERS}`,
        reason: `Kari Nordmann got member rights by name in Entra group ${MEMBERS}, logged in with substantial BankID`,
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain(['0101', '0112345'].join(''));
  });

  it('a grant that cannot be audited refuses the login', async () => {
    const failures: string[] = [];
    const match = entraNameMatch({
      groups: { operator: [], user: [MEMBERS] },
      membersOf: async () => [{ id: 'kari', displayName: 'Kari Nordmann' }],
      onGrant: async () => {
        throw new Error('audit store down');
      },
      onFailure: (step) => {
        failures.push(step);
      },
      sessionName: () => 'Kari Nordmann',
    });
    const verifier = createTokenVerifier({
      issuers: [
        {
          kind: 'ansattporten',
          issuer: ISSUER,
          audience: AUDIENCE,
          keys: createLocalJWKSet({ keys: [key.publicJwk] }),
          trustedEntra: trusted,
          entraNameMatch: match,
          platformLoginClients: ['genki-portal'],
          platformAppSession: () => true,
        },
      ],
    });

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
    expect(failures).toEqual(['audit']);
  });
});

describe('the name check settings', () => {
  const on = {
    ENTRA_GROUP_NAME_MATCH: 'on',
    ENTRA_GROUP_TENANT_ID: TENANT,
    ENTRA_GROUP_APP_CLIENT_ID: APP,
    GENAI_ENV: 'test',
  };

  it('the name check is off unless configured', () => {
    expect(entraNameMatchFrom({})).toEqual({ off: undefined });
    expect(entraNameMatchFrom({ ...on, ENTRA_GROUP_NAME_MATCH: 'true' })).toEqual({
      off: undefined,
    });
    expect(entraNameMatchFrom({ ...on, ENTRA_GROUP_TENANT_ID: '' })).toHaveProperty('off');
    expect(entraNameMatchFrom({ ...on, ENTRA_GROUP_APP_CLIENT_ID: 'app' })).toHaveProperty('off');
    expect(entraNameMatchFrom(on)).toEqual({
      settings: { tenantId: TENANT, appClientId: APP },
    });
  });

  it('the name check runs only in the test tier', () => {
    expect(entraNameMatchFrom({ ...on, GENAI_ENV: 'production' })).toHaveProperty('off');
  });
});

describe('names', () => {
  const member = (displayName: string, givenName?: string, surname?: string): GroupMember => ({
    id: 'm',
    displayName,
    givenName,
    surname,
  });

  it('matches across case, spacing and comma order', () => {
    expect(sameName('KARI  nordmann', member('Kari Nordmann'))).toBe(true);
    expect(sameName('Kari Nordmann', member('Nordmann, Kari'))).toBe(true);
    expect(sameName('Kari Nordmann', member('KN', 'Kari', 'Nordmann'))).toBe(true);
  });

  it('needs the full name: a middle name missing on one side does not match', () => {
    expect(sameName('Ola Kristian Nordmann', member('Ola Nordmann'))).toBe(false);
    expect(sameName('Ola Nordmann', member('Ola Kristian Nordmann'))).toBe(false);
    expect(sameName('Ola Kristian Nordmann', member('X', 'Ola Kristian', 'Nordmann'))).toBe(true);
  });

  it('keeps letters with diacritics apart from those without', () => {
    expect(sameName('Åse Ødegård', member('Åse Ødegård'))).toBe(true);
    expect(sameName('Åse Ødegård', member('Ase Odegard'))).toBe(false);
    expect(sameName('Åse Ødegård', member('Åse Ødegård'))).toBe(true);
  });

  it('never matches on a single name', () => {
    expect(sameName('Kari', member('Kari'))).toBe(false);
  });
});

describe('Graph group members', () => {
  it('follows every page and keeps only enabled member users', async () => {
    const calls: string[] = [];
    const next = `https://graph.microsoft.com/v1.0/groups/${MEMBERS}/members?$skiptoken=x`;
    const read = graphGroupMembers(
      async () => 'graph-token',
      async (input) => {
        calls.push(String(input));
        return calls.length === 1
          ? Response.json({
              value: [
                user('Kari Nordmann'),
                { '@odata.type': '#microsoft.graph.group', id: 'g' },
                user('Disabled Person', { accountEnabled: false }),
                user('Guest Person', { userType: 'Guest' }),
              ],
              '@odata.nextLink': next,
            })
          : Response.json({ value: [user('Ola Nordmann')] });
      },
    );

    const members = await read(MEMBERS);

    expect(members.map((m) => m.displayName)).toEqual(['Kari Nordmann', 'Ola Nordmann']);
    expect(calls[1]).toBe(next);
    expect(calls[0]).toContain('$select=id,accountEnabled,userType,displayName,givenName,surname');
  });

  it('refuses a next page off the Graph origin', async () => {
    const read = graphGroupMembers(
      async () => 'graph-token',
      async () => Response.json({ value: [], '@odata.nextLink': 'https://evil.example/next' }),
    );

    await expect(read(MEMBERS)).rejects.toThrow('origin');
  });

  it('keeps members for a short while and never keeps a failure', async () => {
    let now = 0;
    let reads = 0;
    let fail = true;
    const members = cachedGroupMembers(
      async () => {
        reads++;
        if (fail) throw new Error('Graph down');
        return [];
      },
      () => now,
    );

    await expect(members(MEMBERS)).rejects.toThrow('Graph down');
    fail = false;
    await members(MEMBERS);
    await members(MEMBERS);
    now = 2 * 60_000;
    await members(MEMBERS);

    expect(reads).toBe(3);
  });
});

describe('the log line of a failed check', () => {
  it('names the step, the kind and the HTTP status, never the token or the name', async () => {
    const failures: unknown[] = [];
    const read = graphGroupMembers(
      async () => 'graph-token',
      async () => new Response('busy', { status: 503 }),
    );
    const error = await read(MEMBERS).catch((e: unknown) => e);
    failures.push(failureFields('members', error));

    expect(failures).toEqual([{ step: 'members', kind: 'GraphReadError', status: 503 }]);
  });
});
