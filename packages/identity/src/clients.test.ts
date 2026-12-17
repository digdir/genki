import { beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { createLocalJWKSet } from 'jose';
import {
  apiKeyDigest,
  channelOf,
  checkClient,
  guestKeptCap,
  confinedPolicy,
  createAuthenticator,
  createMockAnsattporten,
  createSigningKey,
  createTokenVerifier,
  isHostname,
  InMemoryApiKeys,
  InMemoryClients,
  keyGrantPolicy,
  LEGACY_KEY_ISSUER,
  loginModeOf,
  oidcAudienceOf,
  originAllowed,
  verifyApiKey,
  type ClientDefinition,
  type RegisteredClient,
  type SigningKey,
  type StoredClient,
  usesPlatformLogin,
} from './index.js';

const ISSUER = 'http://ansattporten.test';
const PLATFORM = 'digdir:genai';
const RESOURCE = 'urn:altinn:resource:digdir-genai-platform';
const DIGDIR = '991825827';
const NAV = '889640782';

const ka = (overrides: Partial<ClientDefinition['spec']> = {}): Record<string, unknown> => ({
  apiVersion: 'genai/v1',
  kind: 'Client',
  metadata: { tenant: DIGDIR, id: 'ka-web', name: 'Kunnskapsassistenten' },
  spec: {
    service: 'kunnskapsassistenten',
    kind: 'browser',
    url: 'http://localhost:5177',
    channels: ['mcp', 'conversations'],
    allowedOrigins: ['http://localhost:5177'],
    oidc: { clientId: 'ka-local', redirectUris: ['http://localhost:5177/callback'] },
    ...overrides,
  },
});

const stored = (definition: unknown): StoredClient => {
  const checked = checkClient(definition, []);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return { definition: checked.definition, version: 1, updatedAt: '', updatedBy: 'test' };
};

describe('client definitions', () => {
  it('accepts a browser client with origins and an OIDC registration', () => {
    const checked = checkClient(ka(), []);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(oidcAudienceOf(checked.definition)).toBe('ka-local');
  });

  it('requires OIDC and origins for browser clients', () => {
    const checked = checkClient(ka({ oidc: undefined, allowedOrigins: [] }), []);
    expect(checked.ok ? [] : checked.errors.map((e) => e.path)).toEqual([
      'spec.oidc',
      'spec.allowedOrigins',
    ]);
  });

  it('binds a client to environments by name and refuses a name that is not one', () => {
    expect(checkClient(ka({ environments: ['test'] }), []).ok).toBe(true);
    const checked = checkClient(ka({ environments: ['Test env'] }), []);
    expect(checked.ok ? [] : checked.errors.map((e) => e.path)).toEqual(['spec.environments.0']);
  });

  it('lets a server client go without OIDC or origins', () => {
    expect(checkClient(ka({ kind: 'server', oidc: undefined, allowedOrigins: [] }), []).ok).toBe(
      true,
    );
  });

  it('refuses origins with paths, plain http outside localhost and unknown channels', () => {
    const checked = checkClient(
      ka({
        allowedOrigins: ['https://app.example.no/path', 'http://app.example.no'],
        channels: ['mcp', 'telepathy' as never],
      }),
      [],
    );
    expect(checked.ok ? [] : checked.errors.map((e) => e.path)).toEqual([
      'spec.channels.1',
      'spec.allowedOrigins.0',
      'spec.allowedOrigins.1',
    ]);
  });

  it('refuses an OIDC client id another client has registered', () => {
    const other = stored({ ...ka(), metadata: { tenant: NAV, id: 'nav-web' } });
    const checked = checkClient(ka(), [other]);
    expect(checked.ok ? [] : checked.errors).toEqual([
      { path: 'spec.oidc.clientId', message: 'client id ka-local is registered already' },
    ]);
    expect(checkClient(ka(), [stored(ka())]).ok).toBe(true);
  });

  it('maps request paths to channels', () => {
    expect(channelOf('/api/mcp')).toBe('mcp');
    expect(channelOf('/v1/chat/completions')).toBe('openai');
    expect(channelOf('/api/tools/call/search')).toBe('rest');
    expect(channelOf('/api/conversations/abc')).toBe('conversations');
    expect(channelOf('/api/conversations/abc/project')).toBe('conversations');
    expect(channelOf('/api/projects')).toBe('conversations');
    expect(channelOf('/api/projects/p1')).toBe('conversations');
    expect(channelOf('/api/memory')).toBe('conversations');
    expect(channelOf('/api/memory/m1')).toBe('conversations');
    expect(channelOf('/api/memoryx')).toBeUndefined();
    expect(channelOf('/api/kept-documents')).toBe('conversations');
    expect(channelOf('/api/kept-documents/d1/file')).toBe('conversations');
    expect(channelOf('/tasks/t1/feedback')).toBe('feedback');
    expect(channelOf('/api/facets')).toBe('facets');
    expect(channelOf('/api/documents')).toBe('facets');
    expect(channelOf('/tenants/991825827/overview')).toBeUndefined();
  });

  it('allows an origin only when a client lists it', async () => {
    const clients = new InMemoryClients();
    await clients.save(stored(ka()));
    const all = await clients.list();
    expect(originAllowed(all, 'http://localhost:5177')).toBe(true);
    expect(originAllowed(all, 'http://localhost:5178')).toBe(false);
  });
});

describe('hosted clients', () => {
  const hosted = (overrides: Partial<ClientDefinition['spec']> = {}) =>
    ka({
      hosted: true,
      environments: ['test', 'prod'],
      hostnames: [
        { hostname: 'test.kunnskap.digdir.cloud', environment: 'test' },
        { hostname: 'kunnskap.digdir.cloud', environment: 'prod' },
      ],
      allowedOrigins: [],
      ...overrides,
    });

  const errorsOf = (definition: unknown) => {
    const checked = checkClient(definition, []);
    return checked.ok ? [] : checked.errors.map((e) => e.message).join(' ');
  };
  const noOidc = (login: unknown) => {
    const d = hosted({ login } as Partial<ClientDefinition['spec']>);
    delete (d.spec as Record<string, unknown>).oidc;
    return d;
  };

  it('lets only people of the organisation log in when a hosted client names no login mode', () => {
    const checked = checkClient(noOidc(undefined), []);
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    expect(loginModeOf(checked.definition)).toBe('organisation');
  });

  it('refuses login mode open with the reason it is not offered', () => {
    expect(errorsOf(noOidc({ mode: 'open', guestLimit: { questionsPerDay: 5 } }))).toContain(
      'not offered',
    );
  });

  it('refuses a guest mode without a limit per guest', () => {
    expect(errorsOf(noOidc({ mode: 'invited' }))).toContain('limit per guest');
  });

  it('refuses a guest mode on a client with its own login', () => {
    expect(
      errorsOf(hosted({ login: { mode: 'invited', guestLimit: { questionsPerDay: 5 } } })),
    ).not.toEqual([]);
  });

  it('refuses a limit per guest above what genki allows', () => {
    expect(
      errorsOf(noOidc({ mode: 'invited', guestLimit: { questionsPerDay: 1001 } })),
    ).not.toEqual([]);
    expect(errorsOf(noOidc({ mode: 'invited', guestLimit: { krPerDay: 10_001 } }))).not.toEqual([]);
  });

  it('caps a guest’s kept documents at 500 documents and 2000 megabytes, 50 and 200 when left out', () => {
    for (const over of [{ keptDocuments: 501 }, { keptMegabytes: 2001 }, { keptDocuments: 0 }])
      expect(
        errorsOf(noOidc({ mode: 'invited', guestLimit: { questionsPerDay: 5, ...over } })),
      ).not.toEqual([]);
    expect(
      errorsOf(
        noOidc({
          mode: 'invited',
          guestLimit: { questionsPerDay: 5, keptDocuments: 500, keptMegabytes: 2000 },
        }),
      ),
    ).toEqual([]);
    expect(guestKeptCap(undefined)).toEqual({ documents: 50, bytes: 200 * 1024 * 1024 });
    expect(guestKeptCap({ questionsPerDay: 5, keptDocuments: 3, keptMegabytes: 1 })).toEqual({
      documents: 3,
      bytes: 1024 * 1024,
    });
  });

  it('accepts invited guests with a limit on a hosted client on the platform login', () => {
    expect(errorsOf(noOidc({ mode: 'invited', guestLimit: { krPerDay: 20 } }))).toEqual([]);
  });

  it('keeps a hosted client’s origins to its hostnames’ origins', () => {
    const checked = checkClient(hosted({ allowedOrigins: ['https://elsewhere.example.no'] }), []);
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    expect(checked.definition.spec.allowedOrigins).toEqual([
      'https://test.kunnskap.digdir.cloud',
      'https://kunnskap.digdir.cloud',
    ]);
  });

  it('names prod for a hostname that names no environment', () => {
    const checked = checkClient(
      hosted({ environments: undefined, hostnames: [{ hostname: 'ka.example.no' }] as never }),
      [],
    );
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    expect(checked.definition.spec.hostnames).toEqual([
      { hostname: 'ka.example.no', environment: 'prod' },
    ]);
  });

  it('lets a hosted client wait without hostnames for its claimed address to bind', () => {
    const checked = checkClient(hosted({ hostnames: [], oidc: undefined }), []);
    expect(checked.ok).toBe(true);
    expect(checked.ok && checked.definition.spec.allowedOrigins).toEqual([]);
  });

  it.each([
    ['a hosted server client', { kind: 'server' as const, oidc: undefined }],
    ['hostnames on a client that is not hosted', { hosted: false }],
    [
      'a hostname listed twice',
      {
        hostnames: [
          { hostname: 'ka.example.no', environment: 'prod' },
          { hostname: 'ka.example.no', environment: 'test' },
        ],
      },
    ],
    [
      'an environment the client may not use',
      { hostnames: [{ hostname: 'ka.example.no', environment: 'qa' }] },
    ],
    [
      'more than four hostnames',
      {
        hostnames: ['a', 'b', 'c', 'd', 'e'].map((x) => ({
          hostname: `${x}.example.no`,
          environment: 'prod',
        })),
      },
    ],
  ])('refuses %s', (_, overrides) => {
    expect(checkClient(hosted(overrides), []).ok).toBe(false);
  });

  it('lets a hosted client leave out oidc and log in through genki’s platform login', () => {
    const checked = checkClient(hosted({ oidc: undefined }), []);
    expect(checked.ok).toBe(true);
    expect(checked.ok && usesPlatformLogin(checked.definition)).toBe(true);
  });

  it('still needs oidc on a browser client that is not hosted', () => {
    expect(checkClient(ka({ oidc: undefined }), []).ok).toBe(false);
  });

  it('refuses an audience on a client that uses the platform login, and says it takes the platform login’s resource', () => {
    const checked = checkClient(hosted({ oidc: { audience: 'digdir:klarsprak' } } as never), []);
    expect(checked.ok).toBe(false);
    expect(!checked.ok && checked.errors).toContainEqual({
      path: 'spec.oidc.clientId',
      message: expect.stringContaining('platform login, whose resource it takes'),
    });
  });

  it('lets only a hosted client name a client secret for genki to log in with', () => {
    const oidc = {
      clientId: 'ka-local',
      redirectUris: ['https://ka.example.no/auth/callback'],
      secret: 'ka-login',
    };
    expect(checkClient(hosted({ oidc } as never), []).ok).toBe(true);
    expect(checkClient(ka({ oidc } as never), []).ok).toBe(false);
  });

  it.each([
    '*.example.no',
    '10.0.0.1',
    'KA.example.no',
    'ka.example.no:443',
    'localhost',
    'ka..example.no',
    '-ka.example.no',
    `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(60)}.no`,
  ])('refuses %s as a hostname', (name) => {
    expect(isHostname(name)).toBe(false);
  });

  it('refuses a hostname longer than 253 characters before reading its labels', () => {
    const name = (top: string) => `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${top}`;
    expect(name('d'.repeat(61))).toHaveLength(253);
    expect(isHostname(name('d'.repeat(61)))).toBe(true);
    expect(isHostname(name('d'.repeat(62)))).toBe(false);
  });

  it('reads the hardest 253-character hostname in linear time', () => {
    const dashes = `a${'-'.repeat(62)}`;
    const hard = `${[dashes, dashes, dashes].join('.')}.${'a'.repeat(61)}`;
    expect(hard).toHaveLength(253);
    const started = performance.now();
    expect(isHostname(hard)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('tokens issued to tenant-registered clients', () => {
  let key: SigningKey;
  let mock: ReturnType<typeof createMockAnsattporten>;
  const registered: RegisteredClient = {
    clientId: 'ka-local',
    audience: 'ka-local',
    tenant: DIGDIR,
    service: 'kunnskapsassistenten',
    client: 'ka-web',
  };

  beforeAll(async () => {
    key = await createSigningKey('mock-clients');
    mock = createMockAnsattporten({
      issuer: ISSUER,
      key,
      testData: {
        persons: [
          {
            pid: '01017012345',
            name: 'Kari Testansatt',
            parties: [{ orgno: DIGDIR, name: 'Digdir', resources: { [RESOURCE]: ['read'] } }],
          },
          {
            pid: '04047012345',
            name: 'Erik Larsen',
            parties: [{ orgno: NAV, name: 'NAV', resources: { [RESOURCE]: ['read'] } }],
          },
        ],
        clients: [
          {
            clientId: 'local-portal',
            redirectUris: ['http://localhost:5175/callback'],
            audience: PLATFORM,
          },
        ],
      },
    });
    mock.clients.register({
      clientId: 'ka-local',
      redirectUris: ['http://localhost:5177/callback'],
      audience: 'ka-local',
      audiences: [PLATFORM],
    });
  });

  const verifier = (clients: RegisteredClient[] = [registered]) =>
    createTokenVerifier({
      issuers: [
        {
          kind: 'ansattporten',
          issuer: ISSUER,
          audience: PLATFORM,
          keys: createLocalJWKSet({ keys: [key.publicJwk] }),
          registeredClients: {
            byClientId: async (id) => clients.find((c) => c.clientId === id),
          },
        },
      ],
    });

  it('trusts the registered audience and confines the person to the client service', async () => {
    const tokens = await mock.testTokens('01017012345', 'ka-local', [RESOURCE]);
    const { principal } = await verifier().verify(tokens.access_token);
    expect(principal).toMatchObject({
      kind: 'employee',
      tenant: DIGDIR,
      client: 'ka-local',
      confinedTo: { tenant: DIGDIR, service: 'kunnskapsassistenten', client: 'ka-web' },
    });
  });

  it('refuses the client audience once the registration is gone', async () => {
    const tokens = await mock.testTokens('01017012345', 'ka-local', [RESOURCE]);
    await expect(verifier([]).verify(tokens.access_token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('refuses a token whose client id does not own the audience', async () => {
    const tokens = await mock.testTokens('01017012345', 'ka-local', [RESOURCE]);
    const other = { ...registered, clientId: 'someone-else' };
    await expect(verifier([other]).verify(tokens.access_token)).rejects.toMatchObject({
      code: 'invalid_token',
    });
  });

  it('refuses a person without rights for the client tenant', async () => {
    const tokens = await mock.testTokens('04047012345', 'ka-local', [RESOURCE]);
    await expect(verifier().verify(tokens.access_token)).rejects.toMatchObject({
      code: 'not_authorized_for_org',
    });
  });

  it('still trusts the platform audience for platform clients, unconfined', async () => {
    const tokens = await mock.testTokens('01017012345', 'local-portal', [RESOURCE]);
    const { principal } = await verifier().verify(tokens.access_token);
    expect(principal.confinedTo).toBeUndefined();
  });

  it('keeps a confined login from switching organisation', async () => {
    const tokens = await mock.testTokens('01017012345', 'ka-local', [RESOURCE]);
    const auth = createAuthenticator({ verifier: verifier() });
    const result = await auth.check(
      new Request('http://api.test/api/mcp', {
        headers: { authorization: `Bearer ${tokens.access_token}`, 'genai-acting-for': NAV },
      }),
    );
    expect(result).toMatchObject({ ok: false, status: 403 });
  });
});

describe('service-scoped API keys', () => {
  const base = {
    name: 'KA backend',
    tenant: DIGDIR,
    scopes: ['query' as const],
    datasets: [],
  };

  it('confines a key bound to a service, and records when it was used', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      ...base,
      id: 'k1',
      digest: apiKeyDigest('gp_one'),
      agents: [],
      service: 'kunnskapsassistenten',
      clientId: 'ka-web',
      allowedOverrides: ['retrieve-top-k'],
    });
    const at = new Date('2026-10-07T10:00:00Z');
    const verified = await verifyApiKey(keys, 'gp_one', at);
    expect(verified.principal.confinedTo).toEqual({
      tenant: DIGDIR,
      service: 'kunnskapsassistenten',
      client: 'ka-web',
    });
    expect(verified.grants.allowedOverrides).toEqual(['retrieve-top-k']);
    expect((await keys.findByDigest(apiKeyDigest('gp_one')))?.lastUsedAt).toBe(at.toISOString());
  });

  it('carries the environments a service key may use into its confinement', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      ...base,
      id: 'k4',
      digest: apiKeyDigest('gp_four'),
      agents: [],
      service: 'kunnskapsassistenten',
      environments: ['prod', 'test'],
    });
    expect((await verifyApiKey(keys, 'gp_four')).principal.confinedTo).toEqual({
      tenant: DIGDIR,
      service: 'kunnskapsassistenten',
      environments: ['prod', 'test'],
    });
  });

  it('reads a service binding stored as a grant, and hides the grant', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({ ...base, id: 'k2', digest: apiKeyDigest('gp_two'), agents: ['service:nynorsk'] });
    const verified = await verifyApiKey(keys, 'gp_two');
    expect(verified.principal.confinedTo).toEqual({ tenant: DIGDIR, service: 'nynorsk' });
    expect(verified.grants.agents).toEqual([]);
  });

  it('leaves tenant keys unconfined', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({ ...base, id: 'k3', digest: apiKeyDigest('gp_three'), agents: [] });
    expect((await verifyApiKey(keys, 'gp_three')).principal.confinedTo).toBeUndefined();
  });
});

describe('confined policy', () => {
  const allowAll = confinedPolicy({ decide: async () => ({ allow: true }) });
  const confined: Principal = {
    kind: 'agency-system',
    issuer: 'urn:genai:legacy-api-key',
    subject: 'k1',
    tenant: DIGDIR,
    confinedTo: { tenant: DIGDIR, service: 'kunnskapsassistenten' },
  };
  const capability = (id: string) => ({ kind: 'capability', id, tenant: id.split('/')[0] ?? '' });

  it('lets a confined principal invoke only its own service', async () => {
    expect(
      await allowAll.decide(
        confined,
        'invoke',
        capability(`${DIGDIR}/kunnskapsassistenten/default`),
      ),
    ).toEqual({ allow: true });
    expect(
      (await allowAll.decide(confined, 'invoke', capability(`${DIGDIR}/nynorsk/default`))).allow,
    ).toBe(false);
    expect(
      (await allowAll.decide(confined, 'invoke', capability(`${NAV}/kunnskapsassistenten/default`)))
        .allow,
    ).toBe(false);
  });

  it('refuses a confined principal acting for another tenant', async () => {
    expect(
      (
        await allowAll.decide(
          { ...confined, tenant: NAV },
          'invoke',
          capability(`${DIGDIR}/kunnskapsassistenten/default`),
        )
      ).allow,
    ).toBe(false);
  });

  it('passes unconfined principals to the inner policy', async () => {
    const free: Principal = { ...confined };
    delete free.confinedTo;
    expect((await allowAll.decide(free, 'invoke', capability(`${NAV}/x/default`))).allow).toBe(
      true,
    );
  });
});

describe('key grant policy', () => {
  const allowAll = keyGrantPolicy({ decide: async () => ({ allow: true }) }, (ref) => [
    ref.id,
    `${ref.id.split('/')[1]}__default`,
  ]);
  const key = (scopes: string[]): Principal => ({
    kind: 'agency-system',
    issuer: LEGACY_KEY_ISSUER,
    subject: 'k1',
    tenant: DIGDIR,
    scopes: ['legacy:query', ...scopes],
  });
  const capability = (id: string) => ({ kind: 'capability', id, tenant: DIGDIR });

  it('refuses a key the services it is not granted', async () => {
    const scoped = key(['grant:agent:ki-veilederen__default']);
    expect(
      (await allowAll.decide(scoped, 'invoke', capability(`${DIGDIR}/ki-veilederen/default`)))
        .allow,
    ).toBe(true);
    expect(
      (await allowAll.decide(scoped, 'invoke', capability(`${DIGDIR}/klarsprak/default`))).allow,
    ).toBe(false);
  });

  it('refuses a key with no grants every service', async () => {
    expect(
      (await allowAll.decide(key([]), 'invoke', capability(`${DIGDIR}/klarsprak/default`))).allow,
    ).toBe(false);
  });

  it('leaves people and other actions to the inner policy', async () => {
    const person: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: DIGDIR };
    expect(
      (await allowAll.decide(person, 'invoke', capability(`${DIGDIR}/klarsprak/default`))).allow,
    ).toBe(true);
    expect(
      (await allowAll.decide(key([]), 'read', { kind: 'task', id: 't1', tenant: DIGDIR })).allow,
    ).toBe(true);
  });
});
