import type { Principal } from '@genai/contracts';
import {
  clientDefinition,
  createMockAnsattporten,
  createSigningKey,
  createTokenVerifier,
  InMemoryClients,
} from '@genai/identity';
import { createLocalJWKSet } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditEntry } from '../admin.js';
import { guestDirectory, InMemoryAppGuests, inviteCodeHash, newInviteCode } from '../app-guests.js';
import { clientRegistry } from '../frontends.js';
import { defaultReservedDomains } from '../hosts.js';
import { actingClient, redeemingInvite, signedInName } from './acting.js';
import {
  createBff,
  guestAcrValues,
  handoffCookie,
  loginCookie,
  organisationsOf,
  sessionCookie,
} from './bff.js';
import { InMemoryBffSessions } from './sessions.js';

const ISSUER = 'https://login.test';
const KEY = 'k'.repeat(48);
const AUDIENCE = 'digdir:genai';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const OWNER = '991825827';
const EMPLOYEE_PID = '12345678901';
const GUEST_PID = '24681357913';
const OTHER_GUEST_PID = '13579246801';
const PLATFORM_CLIENT = 'genki-platform-login';
const PLATFORM_SECRET = ['platform', 'secret', 'value'].join('-');
const LOGIN_HOST = 'login.apps.genki-test.digdir.cloud';
const GUEST_HOST = 'gjest.example.no';
const PLAIN_HOST = 'ka.example.no';
const start = Date.parse('2026-12-04T10:00:00Z');

let key: Awaited<ReturnType<typeof createSigningKey>>;
beforeAll(async () => {
  key = await createSigningKey('guest-login');
});

const hosted = (id: string, hostname: string, login?: Record<string, unknown>) =>
  clientDefinition.parse({
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant: OWNER, id },
    spec: {
      service: 'kunnskapsassistenten',
      kind: 'browser',
      channels: ['openai', 'conversations'],
      hosted: true,
      hostnames: [{ hostname }],
      ...(login ? { login } : {}),
    },
  });

const setup = async (mode: 'invited' | 'anyone-with-id' = 'invited') => {
  let clock = start;
  const now = () => clock;
  const mock = createMockAnsattporten({
    issuer: ISSUER,
    key,
    testData: {
      persons: [
        {
          pid: EMPLOYEE_PID,
          name: 'Kari Nordmann',
          parties: [{ orgno: OWNER, name: 'Digdir', resources: { [RESOURCE]: ['read'] } }],
        },
        { pid: GUEST_PID, name: 'Gina Gjest', parties: [] },
        { pid: OTHER_GUEST_PID, name: 'Per Annen', parties: [] },
      ],
    },
    tokenLifetimeSeconds: 300,
    now,
  });
  mock.clients.register({
    clientId: PLATFORM_CLIENT,
    redirectUris: [`https://${LOGIN_HOST}/auth/callback`],
    postLogoutRedirectUris: [`https://${LOGIN_HOST}/auth/logged-out`],
    audience: AUDIENCE,
    tokenEndpointAuthMethod: 'client_secret_basic',
    clientSecret: PLATFORM_SECRET,
  });
  const clients = new InMemoryClients();
  for (const definition of [
    hosted('guest-app', GUEST_HOST, { mode, guestLimit: { questionsPerDay: 5 } }),
    hosted('plain-app', PLAIN_HOST),
  ])
    await clients.save({ definition, version: 1, updatedAt: '', updatedBy: 'test' });
  const guests = new InMemoryAppGuests();
  const audit: AuditEntry[] = [];
  const verifier = createTokenVerifier({
    issuers: [
      {
        kind: 'ansattporten',
        issuer: ISSUER,
        audience: AUDIENCE,
        keys: createLocalJWKSet({ keys: [key.publicJwk] }),
        registeredClients: clientRegistry(
          clients,
          { clientId: PLATFORM_CLIENT, audience: AUDIENCE, current: actingClient },
          guestDirectory({
            store: guests,
            redeeming: redeemingInvite,
            signedInName,
            audit: async (entry) => {
              audit.push(entry);
            },
            now: () => new Date(clock),
          }),
        ),
        platformLoginClients: [PLATFORM_CLIENT],
        platformLoginKey: new Uint8Array(32).fill(7),
      },
    ],
    now: () => new Date(clock),
  });
  const principals: (Principal | Error)[] = [];
  const api = async (request: Request) => {
    const bearer = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (bearer)
      principals.push(
        await verifier.verify(bearer).then(
          (v) => v.principal,
          (e: Error) => e,
        ),
      );
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  };
  const bff = createBff({
    proxyKey: KEY,
    sessions: new InMemoryBffSessions(now),
    clients,
    rules: {
      hostnames: new Map([
        [GUEST_HOST, OWNER],
        [PLAIN_HOST, OWNER],
      ]),
      reservedDomains: defaultReservedDomains,
    },
    hostActive: async () => true,
    issuer: ISSUER,
    altinnResource: RESOURCE,
    platformLogin: {
      clientId: PLATFORM_CLIENT,
      secret: PLATFORM_SECRET,
      hostname: LOGIN_HOST,
      audience: AUDIENCE,
    },
    secrets: { value: async () => undefined, hosts: async () => [ISSUER] },
    organisations: async (accessToken) =>
      organisationsOf((await verifier.verify(accessToken)).principal, {
        tenantDirectory: async () => [],
      }),
    guestOf: async (accessToken) => {
      const { principal } = await verifier.verify(accessToken);
      return principal.kind === 'guest' ? { owner: 'Digdir' } : undefined;
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== ISSUER) throw new Error(`no fetch to ${url.origin}`);
      return mock.app.request(`${url.pathname}${url.search}`, init);
    }) as typeof fetch,
    now,
  });
  const via = (path: string, host: string, cookie?: string) =>
    bff.handle(
      new Request(`http://api.internal${path}`, {
        headers: {
          'genai-proxy-key': KEY,
          'x-forwarded-host': host,
          ...(cookie ? { cookie } : {}),
        },
      }),
      api,
    );
  const cookieValue = (response: Response, name: string) =>
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${name}=`))
      ?.split(';')[0]
      ?.slice(name.length + 1);
  const atLocation = (response: Response) => new URL(response.headers.get('location') ?? '');
  const ansattporten = async (authorize: URL, pid: string) => {
    const page = await mock.app.request(`${authorize.pathname}${authorize.search}`);
    const loginId = /name="login" value="([^"]+)"/.exec(await page.text())?.[1] ?? '';
    const chosen = await mock.app.request('/authorize', {
      method: 'POST',
      body: new URLSearchParams({
        login: loginId,
        pid,
        ...(pid === EMPLOYEE_PID ? { step: 'organisation', org: OWNER } : {}),
      }),
    });
    return atLocation(chosen);
  };
  const login = async (
    host: string,
    pid: string,
    query = '',
  ): Promise<{ started: Response; callback: Response; id?: string }> => {
    const begin = await via(`/bff/auth/login${query}`, host);
    const handoff = cookieValue(begin, handoffCookie) ?? '';
    const atLoginHost = atLocation(begin);
    const started = await via(`/bff/auth/login${atLoginHost.search}`, atLoginHost.hostname);
    const pending = cookieValue(started, loginCookie) ?? '';
    const back = await ansattporten(atLocation(started), pid);
    const callback = await via(
      `/bff/auth/callback${back.search}`,
      back.hostname,
      `${loginCookie}=${pending}`,
    );
    if (callback.status !== 302) return { started, callback };
    const target = atLocation(callback);
    const code = target.searchParams.get('code') ?? '';
    const exchanged = await via(
      `/bff/auth/handoff?code=${encodeURIComponent(code)}`,
      host,
      `${handoffCookie}=${handoff}`,
    );
    const id = cookieValue(exchanged, sessionCookie);
    return { started, callback, ...(id ? { id } : {}) };
  };
  const invite = async (over: { expiresAt?: string; client?: string } = {}) => {
    const code = newInviteCode();
    await guests.addInvite({
      id: `invite-${code.slice(0, 6)}`,
      tenant: OWNER,
      client: over.client ?? 'guest-app',
      codeHash: inviteCodeHash(code),
      reason: 'Pilot med kommunen',
      createdBy: 'employee:test:kari',
      createdAt: new Date(clock).toISOString(),
      expiresAt: over.expiresAt ?? new Date(clock + 7 * 86_400_000).toISOString(),
    });
    return code;
  };
  const me = async (host: string, id: string) =>
    (await (await via('/bff/auth/me', host, `${sessionCookie}=${id}`)).json()) as Record<
      string,
      unknown
    >;
  const callApi = async (host: string, id: string) => {
    principals.length = 0;
    await via('/bff/api/v1/models', host, `${sessionCookie}=${id}`);
    return principals[0];
  };
  return {
    via,
    login,
    invite,
    me,
    callApi,
    guests,
    audit,
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

describe('a guest logs in to a hosted app', () => {
  it('lets a person with no organisation in Altinn in through an invite, as a guest of that app', async () => {
    const s = await setup();
    const code = await s.invite();

    const { id } = await s.login(GUEST_HOST, GUEST_PID, `?invite=${code}`);

    expect(id).toBeDefined();
    expect(await s.me(GUEST_HOST, id ?? '')).toMatchObject({
      name: 'Gina Gjest',
      organisations: [],
      guest: { owner: 'Digdir' },
    });
    expect(await s.callApi(GUEST_HOST, id ?? '')).toMatchObject({
      kind: 'guest',
      name: 'Gina Gjest',
      confinedTo: { tenant: OWNER, client: 'guest-app' },
    });
    expect(s.audit.map((a) => [a.action, a.outcome])).toEqual([
      ['platform.client.guest.join', 'applied'],
    ]);
  });

  it('lets a bound guest in again later without an invite', async () => {
    const s = await setup();
    await s.login(GUEST_HOST, GUEST_PID, `?invite=${await s.invite()}`);

    const { id } = await s.login(GUEST_HOST, GUEST_PID);

    expect((await s.callApi(GUEST_HOST, id ?? '')) as Principal).toMatchObject({ kind: 'guest' });
  });

  it('shows a page that the invite does not work, with no session, for a used invite', async () => {
    const s = await setup();
    const code = await s.invite();
    await s.login(GUEST_HOST, GUEST_PID, `?invite=${code}`);

    const second = await s.login(GUEST_HOST, OTHER_GUEST_PID, `?invite=${code}`);

    expect(second.callback.status).toBe(403);
    expect(second.id).toBeUndefined();
    expect(await second.callback.text()).toContain('Invitasjonen');
  });

  it('refuses an expired invite', async () => {
    const s = await setup();
    const code = await s.invite();
    s.advance(8 * 86_400_000);

    const late = await s.login(GUEST_HOST, GUEST_PID, `?invite=${code}`);

    expect(late.callback.status).toBe(403);
    expect(await s.guests.guests(OWNER, 'guest-app')).toEqual([]);
  });

  it('refuses a person with no invite on an app in mode invited', async () => {
    const s = await setup();

    const { callback, id } = await s.login(GUEST_HOST, GUEST_PID);

    expect(callback.status).toBe(403);
    expect(id).toBeUndefined();
  });

  it('refuses a removed guest on the next call, even with a live session', async () => {
    const s = await setup();
    const { id } = await s.login(GUEST_HOST, GUEST_PID, `?invite=${await s.invite()}`);
    const [bound] = await s.guests.guests(OWNER, 'guest-app');
    await s.guests.removeGuest(OWNER, 'guest-app', bound?.id ?? '', new Date(start));

    expect(await s.callApi(GUEST_HOST, id ?? '')).toBeInstanceOf(Error);
  });

  it('never forwards an invite from an app in mode organisation to the login host', async () => {
    const s = await setup();
    const code = await s.invite({ client: 'plain-app' });

    const begin = await s.via(`/bff/auth/login?invite=${code}`, PLAIN_HOST);

    expect(new URL(begin.headers.get('location') ?? '').searchParams.get('invite')).toBeNull();
  });

  it('refuses a guest on another app of the same organisation', async () => {
    const s = await setup();
    await s.login(GUEST_HOST, GUEST_PID, `?invite=${await s.invite()}`);

    const other = await s.login(PLAIN_HOST, GUEST_PID);

    expect(other.id).toBeUndefined();
  });

  it('keeps an employee of the organisation an employee on an app with guests', async () => {
    const s = await setup();

    const { id } = await s.login(GUEST_HOST, EMPLOYEE_PID);

    expect(await s.callApi(GUEST_HOST, id ?? '')).toMatchObject({ kind: 'employee' });
    expect((await s.me(GUEST_HOST, id ?? '')).guest).toBeUndefined();
  });

  it('refuses a removed anyone-with-id guest on the next call and at the next login', async () => {
    const s = await setup('anyone-with-id');
    const { id } = await s.login(GUEST_HOST, GUEST_PID);
    const [joined] = await s.guests.guests(OWNER, 'guest-app');
    await s.guests.removeGuest(OWNER, 'guest-app', joined?.id ?? '', new Date(start));

    expect(await s.callApi(GUEST_HOST, id ?? '')).toBeInstanceOf(Error);
    expect((await s.login(GUEST_HOST, GUEST_PID)).id).toBeUndefined();
  });

  it('lets anyone with BankID or MinID in on an app in mode anyone-with-id', async () => {
    const s = await setup('anyone-with-id');

    const { id } = await s.login(GUEST_HOST, GUEST_PID);

    expect(await s.callApi(GUEST_HOST, id ?? '')).toMatchObject({ kind: 'guest' });
  });
});

describe('the login methods of an app with guests', () => {
  it('adds BankID and MinID to an Entra-only login', () => {
    expect(guestAcrValues('entraid')).toBe('substantial entraid');
  });

  it('keeps the login methods it already offers', () => {
    expect(guestAcrValues(undefined)).toBeUndefined();
    expect(guestAcrValues('entraid substantial')).toBe('entraid substantial');
  });
});
