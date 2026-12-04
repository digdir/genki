import type { Principal } from '@genai/contracts';
import {
  clientDefinition,
  createAuthenticator,
  InMemoryApiKeys,
  InMemoryClients,
  serviceEntraScope,
} from '@genai/identity';
import { describe, expect, it } from 'vitest';
import { defaultReservedDomains } from '../hosts.js';
import { recorderSessionActing } from './acting.js';
import { createBff, sessionCookie, type BffDeps } from './bff.js';
import { recorderSessionPrincipal, type RecorderSession } from './recorder.js';
import { InMemoryBffSessions } from './sessions.js';

const KEY = 'k'.repeat(48);
const ORG_A = '991825827';
const ORG_B = '889640782';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const LOGIN_HOST = 'login.apps.genki-test.digdir.cloud';
const RECORDING = '00000000-0000-4000-8000-000000000001';
const start = Date.parse('2026-12-04T10:00:00Z');

const hosted = (tenant: string, id: string, hostname: string, service: string) =>
  clientDefinition.parse({
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant, id },
    spec: {
      service,
      kind: 'browser',
      channels: ['openai', 'conversations'],
      hosted: true,
      hostnames: [{ hostname }],
    },
  });

const setup = async (options: { noRecorder?: boolean } = {}) => {
  let clock = start;
  const now = () => clock;
  const open = new Set([RECORDING]);
  const clients = new InMemoryClients();
  for (const definition of [
    hosted(ORG_A, 'ka-host', 'ka.example.no', 'kunnskapsassistenten'),
    hosted(ORG_A, 'klar-host', 'klar.example.no', 'klarsprak'),
    hosted(ORG_B, 'ola-host', 'ola.example.no', 'kunnskapsassistenten'),
  ])
    await clients.save({ definition, version: 1, updatedAt: '', updatedBy: 'test' });
  const authenticator = createAuthenticator({
    apiKeys: new InMemoryApiKeys(),
    ambient: () => {
      const session = recorderSessionActing();
      return session && recorderSessionPrincipal(session, RESOURCE);
    },
  });
  const seen: { authorization: string | null; principal: Principal | undefined }[] = [];
  const api = async (request: Request) => {
    seen.push({
      authorization: request.headers.get('authorization'),
      principal: await authenticator.principalOf(request),
    });
    return Response.json({});
  };
  const deps: BffDeps = {
    proxyKey: KEY,
    sessions: new InMemoryBffSessions(now),
    clients,
    rules: {
      hostnames: new Map([
        ['ka.example.no', ORG_A],
        ['klar.example.no', ORG_A],
        ['ola.example.no', ORG_B],
      ]),
      reservedDomains: defaultReservedDomains,
    },
    hostActive: async () => true,
    issuer: 'https://login.test',
    platformLogin: {
      clientId: 'genki-platform-login',
      secret: 'platform-secret',
      hostname: LOGIN_HOST,
      audience: 'digdir:genai',
      apps: [
        { app: 'portal', hostname: 'portal.example.no', origin: 'https://portal.example.no' },
        { app: 'console', hostname: 'console.example.no', origin: 'https://console.example.no' },
      ],
    },
    platformTenant: ORG_A,
    secrets: { value: async () => undefined, hosts: async () => [] },
    organisations: async () => [],
    ...(options.noRecorder
      ? {}
      : { recorder: { live: async (s: RecorderSession) => open.has(s.recording) } }),
    now,
  };
  const bff = createBff(deps);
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
  const ask = (asked: Partial<Parameters<typeof bff.recorderSignIn>[0]> = {}) =>
    bff.recorderSignIn({
      tenant: ORG_A,
      service: 'kunnskapsassistenten',
      hostname: 'ka.example.no',
      recording: RECORDING,
      demo: 'ka-tour',
      next: '/innstillinger',
      ...asked,
    });
  const codeOf = (address: string | undefined) =>
    new URL(address ?? 'https://none.invalid/').searchParams.get('code') ?? '';
  const exchange = (code: string, host = 'ka.example.no') =>
    via(`/bff/auth/recorder?code=${encodeURIComponent(code)}`, host);
  const sessionOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${sessionCookie}=`))
      ?.split(';')[0];
  const signIn = async () => {
    const answer = await exchange(codeOf(await ask()));
    return { answer, cookie: sessionOf(answer) ?? '' };
  };
  return {
    bff,
    via,
    ask,
    codeOf,
    exchange,
    signIn,
    seen,
    authenticator,
    open,
    tick: (ms: number) => {
      clock += ms;
    },
  };
};

describe('recorder sessions on a hosted hostname', () => {
  it('gives no recorder sign-in for a hostname of another tenant', async () => {
    const { ask } = await setup();

    expect(await ask({ hostname: 'ola.example.no' })).toBeUndefined();
  });

  it('gives no recorder sign-in for a hostname that draws another service', async () => {
    const { ask } = await setup();

    expect(await ask({ hostname: 'klar.example.no' })).toBeUndefined();
  });

  it('gives no recorder sign-in for the portal, the console or the login host', async () => {
    const { ask } = await setup();

    for (const hostname of ['portal.example.no', 'console.example.no', LOGIN_HOST])
      expect(await ask({ hostname })).toBeUndefined();
  });

  it('gives no recorder sign-in, and takes no recorder code, where the API runs without a recorder', async () => {
    const withRecorder = await setup();
    const code = withRecorder.codeOf(await withRecorder.ask());
    const without = await setup({ noRecorder: true });

    expect(await without.ask()).toBeUndefined();
    expect((await without.exchange(code)).status).toBe(404);
  });

  it('gives no recorder sign-in for a recording that is not open', async () => {
    const { ask, open } = await setup();
    open.clear();

    expect(await ask()).toBeUndefined();
  });

  it('refuses a recorder code on any other hostname, and burns it there', async () => {
    const { ask, codeOf, exchange } = await setup();
    const code = codeOf(await ask());

    const elsewhere = await exchange(code, 'klar.example.no');
    const after = await exchange(code);

    expect(elsewhere.status).toBe(404);
    expect(elsewhere.headers.getSetCookie()).toEqual([]);
    expect(after.status).toBe(404);
  });

  it('takes a recorder code once', async () => {
    const { ask, codeOf, exchange } = await setup();
    const code = codeOf(await ask());

    const first = await exchange(code);
    const again = await exchange(code);

    expect(first.status).toBe(302);
    expect(again.status).toBe(404);
  });

  it('refuses a recorder code after a minute', async () => {
    const { ask, codeOf, exchange, tick } = await setup();
    const code = codeOf(await ask());
    tick(61_000);

    expect((await exchange(code)).status).toBe(404);
  });

  it('refuses a recorder session on any other hostname, the portal and the console', async () => {
    const { signIn, via, seen } = await setup();
    const { cookie } = await signIn();

    for (const host of ['klar.example.no', 'portal.example.no', 'console.example.no']) {
      expect((await via('/bff/auth/me', host, cookie)).status).toBe(401);
      await via('/api/v1/models', host, cookie);
    }

    expect(seen.map((s) => s.principal)).toEqual([undefined, undefined, undefined]);
  });

  it('refuses the recorder session id as a credential straight to the API', async () => {
    const { signIn, authenticator } = await setup();
    const { cookie } = await signIn();
    const id = cookie.slice(`${sessionCookie}=`.length);

    const asBearer = await authenticator.check(
      new Request('http://api.internal/v1/models', { headers: { authorization: `Bearer ${id}` } }),
    );
    const asKey = await authenticator.check(
      new Request('http://api.internal/v1/models', { headers: { 'x-api-key': id } }),
    );
    const asCookie = await authenticator.check(
      new Request('http://api.internal/v1/models', { headers: { cookie } }),
    );

    expect([asBearer.ok, asKey.ok, asCookie.ok]).toEqual([false, false, false]);
  });

  it('signs the recorder in on its hostname, to the path of the demo, for that Client and service only', async () => {
    const { signIn, via, seen } = await setup();
    const { answer, cookie } = await signIn();

    const me = await via('/bff/auth/me', 'ka.example.no', cookie);
    await via('/api/v1/models', 'ka.example.no', cookie);

    expect(answer.headers.get('location')).toBe('/innstillinger');
    expect(answer.headers.getSetCookie().join(';')).toContain('Max-Age=3600');
    expect(await me.json()).toMatchObject({ name: 'Demo', organisation: ORG_A });
    expect(seen).toEqual([
      {
        authorization: null,
        principal: expect.objectContaining({
          kind: 'employee',
          tenant: ORG_A,
          authorizedFor: [{ org: ORG_A, resource: RESOURCE, actions: ['use-services'] }],
          scopes: [serviceEntraScope],
          confinedTo: { tenant: ORG_A, service: 'kunnskapsassistenten', client: 'ka-host' },
        }),
      },
    ]);
  });

  it('ends a recorder session when its recording ends', async () => {
    const { signIn, via, seen, open } = await setup();
    const { cookie } = await signIn();
    open.clear();

    const me = await via('/bff/auth/me', 'ka.example.no', cookie);
    await via('/api/v1/models', 'ka.example.no', cookie);

    expect(me.status).toBe(401);
    expect(seen).toEqual([{ authorization: null, principal: undefined }]);
  });

  it('ends a recorder session after an hour', async () => {
    const { signIn, via, tick } = await setup();
    const { cookie } = await signIn();
    tick(3_600_001);

    expect((await via('/bff/auth/me', 'ka.example.no', cookie)).status).toBe(401);
  });
});
