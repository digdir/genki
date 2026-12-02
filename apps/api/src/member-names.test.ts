import {
  createSigningKey,
  createTokenVerifier,
  memberEntraScope,
  trustedEntraScope,
  type ClientRegistry,
  type SigningKey,
  type TrustedEntra,
} from '@genai/identity';
import { createLocalJWKSet, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditEntry } from './admin.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import {
  fullNameOf,
  memberNameLoginAction,
  memberNameLogins,
  memberNames,
  memberNamesOn,
  type MemberNames,
} from './member-names.js';
import { bootPlatform, digdir, other } from './testkit.js';

const ISSUER = 'https://ansattporten.example';
const AUDIENCE = 'digdir:genai';
const PLATFORM = '991825827';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const OPERATORS = '76d10637-d517-413c-a10b-84675a3ed64b';
const MEMBERS = '789b5488-39ec-47b3-9217-840e5cd957fd';
const OPERATOR = 'operator:test:drift';
const PID = ['0101', '0112345'].join('');

let key: SigningKey;

beforeAll(async () => {
  key = await createSigningKey('test-member-names');
});

const trusted: TrustedEntra = {
  groups: [OPERATORS],
  userGroups: [MEMBERS],
  clientIds: [],
  emailDomain: 'digdir.no',
  tenant: PLATFORM,
  resource: RESOURCE,
};

const bankId = (overrides: Record<string, unknown> = {}, subject = 'bankid-subject-1') =>
  new SignJWT({
    acr: 'substantial',
    amr: ['BankID'],
    pid: PID,
    client_id: 'genki-portal',
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key.privateKey);

const setup = async (
  listed: string[],
  options: {
    sessionName?: () => string | undefined;
    appSession?: boolean;
    registeredClients?: ClientRegistry;
    audit?: (entry: AuditEntry) => Promise<void>;
  } = {},
) => {
  const store = new InMemoryConfigEntryStore();
  const names = memberNames(store, () => new Date('2026-12-02T09:00:00Z'));
  for (const name of listed) await names.add(name, OPERATOR, 'tester i genki-test');
  const audit: AuditEntry[] = [];
  const failures: unknown[] = [];
  let reads = 0;
  const counted: MemberNames = {
    ...names,
    find: async (name) => {
      reads++;
      return names.find(name);
    },
  };
  const verifier = createTokenVerifier({
    issuers: [
      {
        kind: 'ansattporten',
        issuer: ISSUER,
        audience: AUDIENCE,
        keys: createLocalJWKSet({ keys: [key.publicJwk] }),
        trustedEntra: trusted,
        memberNames: memberNameLogins({
          names: counted,
          tenant: PLATFORM,
          audit:
            options.audit ??
            (async (entry) => {
              audit.push(entry);
            }),
          now: () => new Date('2026-12-02T10:00:00Z'),
          newId: () => `task-${audit.length + 1}`,
          sessionName: options.sessionName ?? (() => 'Kari Nordmann'),
          onFailure: (error) => failures.push(error),
        }),
        platformLoginClients: ['genki-portal'],
        platformAppSession: () => options.appSession ?? true,
        platformLoginKey: new Uint8Array(32),
        ...(options.registeredClients ? { registeredClients: options.registeredClients } : {}),
      },
    ],
  });
  return { verifier, names, audit, failures, reads: () => reads };
};

describe('member rights by a name on the list', () => {
  it('a BankID login whose full name is on the list gets member rights', async () => {
    const { verifier } = await setup(['Kari Nordmann', 'Ola Nordmann']);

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

  it('a name on the list never gives operator rights', async () => {
    const { verifier } = await setup(['Nordmann, Kari']);

    const { principal } = await verifier.verify(await bankId());

    expect(principal.kind).toBe('employee');
    expect(principal.scopes).toEqual([memberEntraScope]);
    expect(principal.scopes).not.toContain(trustedEntraScope);
  });

  it('a second person with the same name is refused', async () => {
    const { verifier, names, audit } = await setup(['Kari Nordmann']);
    await verifier.verify(await bankId());

    await expect(verifier.verify(await bankId({}, 'bankid-subject-2'))).rejects.toMatchObject({
      code: 'entra_not_trusted',
      hint: 'use-entra',
    });
    const { principal } = await verifier.verify(await bankId());

    expect(principal.scopes).toEqual([memberEntraScope]);
    expect((await names.list())[0]).toMatchObject({ bound: true });
    expect(audit.map((e) => [e.actor, e.outcome])).toEqual([
      [`employee:${ISSUER}:bankid-subject-1`, 'applied'],
      [`employee:${ISSUER}:bankid-subject-2`, 'rejected'],
    ]);
  });

  it('a removed name gives no rights on the next login', async () => {
    const { verifier, names } = await setup(['Kari Nordmann']);
    await verifier.verify(await bankId());
    const [entry] = await names.list();

    await names.remove(entry?.id ?? '', OPERATOR, 'testen er ferdig');

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
  });

  it('removing and adding a name again lets a different person bind it', async () => {
    const { verifier, names } = await setup(['Kari Nordmann']);
    await verifier.verify(await bankId());
    const [entry] = await names.list();

    await names.remove(entry?.id ?? '', OPERATOR, 'feil Kari fikk tilgang');
    await names.add('Kari Nordmann', OPERATOR, 'riktig Kari skal teste');
    const { principal } = await verifier.verify(await bankId({}, 'bankid-subject-2'));

    expect(principal.scopes).toEqual([memberEntraScope]);
  });

  it('with an empty list a BankID login is refused as before', async () => {
    const { verifier, audit } = await setup([]);

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
      hint: 'use-entra',
    });
    expect(audit).toEqual([]);
  });

  it('needs the full name: a middle name missing on one side does not match', async () => {
    const { verifier } = await setup(['Kari Nordmann']);

    await expect(verifier.verify(await bankId())).resolves.toBeDefined();
    const other = await setup(['Kari Nordmann'], { sessionName: () => 'Kari Elise Nordmann' });
    await expect(other.verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
  });

  it('the session name wins over a name in the token', async () => {
    const { verifier } = await setup(['Kari Nordmann']);

    const { principal } = await verifier.verify(await bankId({ name: 'Ola Nordmann' }));

    expect(principal.name).toBe('Kari Nordmann');
  });

  it('a login with Altinn rights is left to Altinn', async () => {
    const { verifier, reads } = await setup(['Kari Nordmann']);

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
    expect(reads()).toBe(0);
  });

  it('a login outside a portal or console session gets no rights by name', async () => {
    const { verifier, reads } = await setup(['Kari Nordmann'], { appSession: false });

    const { principal } = await verifier.verify(await bankId({ client_id: 'genki-admin-mcp' }));

    expect(principal.scopes).toBeUndefined();
    expect(reads()).toBe(0);
  });

  it('a login through a client a tenant registered gets no rights by name', async () => {
    const registeredClients: ClientRegistry = {
      byClientId: async (clientId) =>
        clientId === 'tenant-frontend'
          ? { clientId, audience: AUDIENCE, tenant: '313000000', service: 'chat', client: 'web' }
          : undefined,
    };
    const { verifier, reads } = await setup(['Kari Nordmann'], { registeredClients });

    await expect(
      verifier.verify(await bankId({ client_id: 'tenant-frontend' })),
    ).rejects.toMatchObject({ code: 'not_authorized_for_org' });
    expect(reads()).toBe(0);
  });

  it('every grant by name is in the audit log once per token, without the national identity number', async () => {
    const { verifier, audit, names } = await setup(['Kari Nordmann']);
    const token = await bankId();

    await verifier.verify(token);
    await verifier.verify(token);

    const [entry] = await names.list();
    expect(audit).toEqual([
      {
        task: 'task-1',
        tenant: PLATFORM,
        action: memberNameLoginAction,
        actor: `employee:${ISSUER}:bankid-subject-1`,
        at: '2026-12-02T10:00:00.000Z',
        outcome: 'applied',
        target: `member-name:${entry?.id}`,
        reason:
          'Kari Nordmann got member rights by the name list, logged in with substantial BankID',
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain(PID);
  });

  it('a grant that cannot be audited refuses the login', async () => {
    const { verifier, failures } = await setup(['Kari Nordmann'], {
      audit: async () => {
        throw new Error('audit store down');
      },
    });

    await expect(verifier.verify(await bankId())).rejects.toMatchObject({
      code: 'entra_not_trusted',
    });
    expect(failures).toHaveLength(1);
  });
});

describe('the name list', () => {
  it('takes only a full name of at least two words', async () => {
    const names = memberNames(new InMemoryConfigEntryStore());

    expect(await names.add('Kari', OPERATOR, 'tester i genki-test')).toBe('not-a-full-name');
    expect(await names.add('x'.repeat(150) + ' ' + 'y'.repeat(60), OPERATOR, 'for lang')).toBe(
      'not-a-full-name',
    );
  });

  it('refuses a name already on the list, in any spelling of it', async () => {
    const names = memberNames(new InMemoryConfigEntryStore());
    await names.add('Kari Nordmann', OPERATOR, 'tester i genki-test');

    expect(await names.add('nordmann,  KARI', OPERATOR, 'tester i genki-test')).toBe(
      'already-listed',
    );
  });

  it('shows who added each name, when and why', async () => {
    const names = memberNames(
      new InMemoryConfigEntryStore(),
      () => new Date('2026-12-02T09:00:00Z'),
    );
    await names.add('Kari  Nordmann', OPERATOR, 'tester i genki-test');

    expect(await names.list()).toEqual([
      {
        id: expect.any(String),
        name: 'Kari Nordmann',
        addedBy: OPERATOR,
        addedAt: '2026-12-02T09:00:00.000Z',
        reason: 'tester i genki-test',
        bound: false,
      },
    ]);
  });

  it('runs logins by name only in the test tier', () => {
    expect(memberNamesOn({ GENAI_ENV: 'test' })).toBe(true);
    expect(memberNamesOn({ GENAI_ENV: 'prod' })).toBe(false);
    expect(memberNamesOn({})).toBe(false);
  });
});

describe('names', () => {
  it('matches across case, spacing and comma order', () => {
    expect(fullNameOf('Nordmann,  KARI')).toBe(fullNameOf('Kari Nordmann'));
    expect(fullNameOf('Kari Nordmann-Hansen')).toBe(fullNameOf('kari nordmann – hansen'));
  });

  it('keeps letters with diacritics apart from those without', () => {
    expect(fullNameOf('Åse Nordmann')).not.toBe(fullNameOf('Ase Nordmann'));
  });

  it('never matches on a single name', () => {
    expect(fullNameOf('Kari')).toBeUndefined();
  });
});

describe('the name list API', () => {
  const platform = () =>
    bootPlatform({
      people: {
        operator: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir },
        kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
        ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
      },
    });
  type Send = Awaited<ReturnType<typeof platform>>['send'];
  const add = (send: Send, who: string, name = 'Kari Nordmann') =>
    send('/operator/member-names', who, { body: { name }, reason: 'tester i genki-test' });

  it('only an operator can change the list', async () => {
    const { send } = await platform();
    const added = await add(send, 'operator');
    const { id } = (await added.json()) as { id: string };

    const refused = await Promise.all(
      ['kari', 'ola'].flatMap((who) => [
        add(send, who, 'Ola Nordmann'),
        send(`/operator/member-names/${id}`, who, { method: 'DELETE', reason: 'prøver å fjerne' }),
        send('/operator/member-names', who),
      ]),
    );

    expect(added.status).toBe(200);
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    const listed = (await (await send('/operator/member-names', 'operator')).json()) as {
      data: { name: string }[];
    };
    expect(listed.data.map((n) => n.name)).toEqual(['Kari Nordmann']);
  });

  it('every change to the list needs a reason and is in the audit log', async () => {
    const { send } = await platform();
    const unreasoned = await send('/operator/member-names', 'operator', {
      body: { name: 'Kari Nordmann' },
    });
    const { id } = (await (await add(send, 'operator')).json()) as { id: string };
    const removed = await send(`/operator/member-names/${id}`, 'operator', {
      method: 'DELETE',
      reason: 'testen er ferdig',
    });
    const again = await send(`/operator/member-names/${id}`, 'operator', {
      method: 'DELETE',
      reason: 'testen er ferdig',
    });

    const audit = (await (await send('/operator/audit', 'operator')).json()) as {
      data: { action: string; target: string; reason: string; outcome: string }[];
    };
    expect(unreasoned.status).toBe(400);
    expect(removed.status).toBe(200);
    expect(again.status).toBe(404);
    expect(
      audit.data
        .filter((e) => e.action.startsWith('platform.member-name.'))
        .map((e) => [e.action, e.outcome, e.target, e.reason])
        .sort(),
    ).toEqual([
      ['platform.member-name.add', 'applied', `member-name:${id}`, 'tester i genki-test'],
      ['platform.member-name.remove', 'applied', `member-name:${id}`, 'testen er ferdig'],
      ['platform.member-name.remove', 'rejected', `member-name:${id}`, 'testen er ferdig'],
    ]);
  });

  it('refuses a single word or a name already listed', async () => {
    const { send } = await platform();
    await add(send, 'operator');

    const single = await add(send, 'operator', 'Kari');
    const twice = await add(send, 'operator', 'NORDMANN, Kari');

    expect([single.status, twice.status]).toEqual([400, 400]);
  });
});
