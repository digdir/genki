import type { Principal } from '@genai/contracts';
import { createLocalJWKSet, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  AuthenticationError,
  createSigningKey,
  createTokenVerifier,
  guestPersonKey,
  guestPolicy,
  platformRightsOf,
  type ClientRegistry,
  type GuestAccess,
  type GuestLogin,
  type RegisteredClient,
  type SigningKey,
} from './index.js';

const ISSUER = 'https://ansattporten.no';
const AUDIENCE = 'digdir:genai';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const OWNER = '991825827';
const OTHER_ORG = '889640782';
const LOGIN_CLIENT = 'platform-login-client';
const OWN_CLIENT = 'own-ansattporten-client';
const PID = ['0505', '7012345'].join('');

let key: SigningKey;
const subjectKey = new Uint8Array(32).fill(7);

beforeAll(async () => {
  key = await createSigningKey('guest-tests');
});

const sign = (claims: Record<string, unknown>) =>
  new SignJWT({ client_id: LOGIN_CLIENT, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: key.kid })
    .setIssuer(ISSUER)
    .setSubject('pairwise-subject')
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(key.privateKey);

const parties = (org: string, actions?: string[]) => ({
  authorization_details: [
    {
      type: 'ansattporten:altinn:resource',
      resource: RESOURCE,
      authorized_parties: [{ orgno: { ID: `0192:${org}` }, ...(actions ? { actions } : {}) }],
    },
  ],
});

const bankId = { acr: 'idporten-loa-substantial', pid: PID, name: 'Gina Gjest' };

const directory = (mode: GuestAccess['mode'], bound: Set<string> = new Set()) => {
  const asked: GuestLogin[] = [];
  const access: GuestAccess = {
    mode,
    find: async (login) => {
      asked.push(login);
      if (bound.has(login.personKey)) return { name: 'Gina Gjest' };
      return mode === 'anyone-with-id' && login.nationalId ? { name: 'Gina Gjest' } : undefined;
    },
  };
  return { access, asked };
};

const app = (guests?: GuestAccess, over: Partial<RegisteredClient> = {}): RegisteredClient => ({
  clientId: LOGIN_CLIENT,
  audience: AUDIENCE,
  tenant: OWNER,
  service: 'assistant',
  client: 'assistant-app',
  hosted: true,
  platformLogin: true,
  ...(guests ? { guests } : {}),
  ...over,
});

const verifierFor = (
  registered: RegisteredClient | undefined,
  appSession = false,
  minAssurance?: 'high',
) => {
  const registry: ClientRegistry = {
    byClientId: async (id) => (registered && id === registered.clientId ? registered : undefined),
  };
  return createTokenVerifier({
    issuers: [
      {
        kind: 'ansattporten',
        issuer: ISSUER,
        audience: AUDIENCE,
        keys: createLocalJWKSet({ keys: [key.publicJwk] }),
        registeredClients: registry,
        platformLoginClients: [LOGIN_CLIENT],
        platformLoginKey: subjectKey,
        platformAppSession: () => appSession,
        ...(minAssurance ? { minAssurance } : {}),
      },
    ],
  });
};

const refusedCode = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof AuthenticationError ? error.code : 'other';
  }
  return 'admitted';
};

const keyOf = (client = 'assistant-app') =>
  guestPersonKey(subjectKey, OWNER, client, ISSUER, { pid: PID, sub: 'pairwise-subject' });

describe('who logs in to a hosted app', () => {
  it('refuses someone outside the organisation on an app in mode organisation, as before', async () => {
    const verify = verifierFor(app()).verify(await sign({ ...bankId, ...parties(OTHER_ORG) }));

    expect(await refusedCode(verify)).toBe('not_authorized_for_org');
  });

  it('keeps someone of the organisation an employee on an app that lets guests in', async () => {
    const { access, asked } = directory('anyone-with-id');
    const { principal } = await verifierFor(app(access)).verify(
      await sign({ ...bankId, ...parties(OWNER, ['use-services']) }),
    );

    expect(principal.kind).toBe('employee');
    expect(asked).toHaveLength(0);
  });

  it('refuses a person who is no guest of an app in mode invited', async () => {
    const { access } = directory('invited');
    const verify = verifierFor(app(access)).verify(await sign(bankId));

    expect(await refusedCode(verify)).toBe('not_authorized_for_org');
  });

  it('admits a bound guest of an invited app as a guest of that one service, with no right', async () => {
    const { access } = directory('invited', new Set([keyOf()]));
    const verified = await verifierFor(app(access)).verify(await sign(bankId));

    expect(verified.principal).toMatchObject({
      kind: 'guest',
      tenant: OWNER,
      name: 'Gina Gjest',
      confinedTo: { tenant: OWNER, service: 'assistant', client: 'assistant-app' },
    });
    expect(verified.principal.authorizedFor).toBeUndefined();
    expect(verified.personId).toBeUndefined();
    expect(platformRightsOf(verified.principal, OWNER)).toEqual([]);
  });

  it('tells the directory whether the login carries a national identity number, never the number', async () => {
    const { access, asked } = directory('invited', new Set([keyOf()]));
    await verifierFor(app(access)).verify(await sign(bankId));

    expect(asked[0]?.nationalId).toBe(true);
  });

  it('never puts the national identity number in a guest’s subject or in what the directory is told', async () => {
    const { access, asked } = directory('invited', new Set([keyOf()]));
    const { principal } = await verifierFor(app(access)).verify(await sign(bankId));

    expect(JSON.stringify(principal)).not.toContain(PID);
    expect(JSON.stringify(asked)).not.toContain(PID);
  });

  it('binds one person to a different key in each app, so guests of two apps cannot be matched', () => {
    expect(keyOf('assistant-app')).not.toBe(keyOf('other-app'));
  });

  it('admits anyone with BankID or MinID as a guest of an app in mode anyone-with-id', async () => {
    const { access } = directory('anyone-with-id');
    const { principal } = await verifierFor(app(access)).verify(await sign(bankId));

    expect(principal).toMatchObject({ kind: 'guest', subject: keyOf(), name: 'Gina Gjest' });
  });

  it('refuses a Microsoft login without an invite on an app in mode anyone-with-id', async () => {
    const { access } = directory('anyone-with-id');
    const verify = verifierFor(app(access)).verify(
      await sign({ acr: 'entraid', name: 'Gina Gjest' }),
    );

    expect(await refusedCode(verify)).toBe('insufficient_assurance');
  });

  it('refuses a login with a lower level than substantial in mode anyone-with-id', async () => {
    const { access } = directory('anyone-with-id');
    const verify = verifierFor(app(access)).verify(
      await sign({ ...bankId, acr: 'idporten-loa-low' }),
    );

    expect(await refusedCode(verify)).toBe('insufficient_assurance');
  });

  it('refuses a guest below the level the login requires, as it refuses an employee', async () => {
    const { access } = directory('invited', new Set([keyOf()]));
    const verify = verifierFor(app(access), false, 'high').verify(await sign(bankId));

    expect(await refusedCode(verify)).toBe('insufficient_assurance');
  });

  it('admits no guest through a Client’s own Ansattporten client, only through the platform login', async () => {
    const { access } = directory('anyone-with-id');
    const verify = verifierFor(app(access, { clientId: OWN_CLIENT, platformLogin: false })).verify(
      await sign({ ...bankId, client_id: OWN_CLIENT }),
    );

    expect(await refusedCode(verify)).toBe('not_authorized_for_org');
  });

  it('never makes a guest in a portal or console session, which has no app', async () => {
    const { principal } = await verifierFor(undefined, true).verify(await sign(bankId));

    expect(principal.kind).toBe('employee');
    expect(principal.tenant).toBeUndefined();
    expect(platformRightsOf(principal, OWNER)).toEqual([]);
  });

  it('refuses a platform login sent straight to the API, with no app it was made for', async () => {
    const verify = verifierFor(undefined).verify(await sign(bankId));

    expect(await refusedCode(verify)).toBe('invalid_token');
  });
});

describe('what a guest may invoke', () => {
  const guest: Principal = {
    kind: 'guest',
    issuer: ISSUER,
    subject: 'key',
    tenant: OWNER,
    confinedTo: { tenant: OWNER, service: 'assistant', client: 'assistant-app' },
  };
  const allowAll = guestPolicy({ decide: async () => ({ allow: true }) });
  const denyAll = guestPolicy({ decide: async () => ({ allow: false, reason: 'inner' }) });
  const capability = (id: string) => ({ kind: 'capability', id, tenant: OWNER });

  it('lets a guest invoke the one service its app draws without asking Altinn', async () => {
    expect(await denyAll.decide(guest, 'invoke', capability(`${OWNER}/assistant`))).toEqual({
      allow: true,
    });
  });

  it('refuses a guest any other service of the organisation', async () => {
    expect((await allowAll.decide(guest, 'invoke', capability(`${OWNER}/other`))).allow).toBe(
      false,
    );
  });

  it('refuses a guest a service of another organisation with the same id', async () => {
    expect(
      (await allowAll.decide(guest, 'invoke', capability(`${OTHER_ORG}/assistant`))).allow,
    ).toBe(false);
  });

  it('refuses a guest that is not confined to an app', async () => {
    const loose = { ...guest };
    delete loose.confinedTo;
    expect((await allowAll.decide(loose, 'invoke', capability(`${OWNER}/assistant`))).allow).toBe(
      false,
    );
  });

  it('refuses a guest the audit of a run', async () => {
    expect(
      (await allowAll.decide(guest, 'read-audit', { kind: 'task', id: 't', tenant: OWNER })).allow,
    ).toBe(false);
  });

  it('leaves everyone but guests to the inner policy', async () => {
    const employee: Principal = { kind: 'employee', issuer: ISSUER, subject: 's', tenant: OWNER };
    expect((await denyAll.decide(employee, 'invoke', capability(`${OWNER}/assistant`))).allow).toBe(
      false,
    );
  });
});
