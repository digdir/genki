import { z } from 'zod';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryConversationStore, InMemoryUserProjectStore } from '@genai/conversations';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { envSecrets } from '@genai/kernel';
import { actorNames } from './actor-names.js';
import { createAdmin, type AuditEntry } from './admin.js';
import {
  endGuestsOnModeChange,
  eraseGuest,
  guestDirectory,
  guestBusy,
  guestLimitReached,
  guestModelUnpriced,
  guestQuota,
  guestRunEnded,
  guestRunKey,
  guestRunNotStarted,
  guestUnfitness,
  guestOwnHostCall,
  guestOwnHostProblems,
  guestOwnHostRefused,
  guestPublishProblems,
  ownHostsFrom,
  reachesOwnHost,
  cleanInviteName,
  GuestRunSlots,
  InMemoryAppGuests,
  inviteCodeHash,
  newInviteCode,
  sweepGuests,
  type InviteRecord,
} from './app-guests.js';
import { admitConfined } from './frontends.js';
import { createPlatform } from './composition.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import { defaultReservedDomains } from './hosts.js';
import type { RateLimiter } from './rate-limit.js';
import type { ApiLog } from './failure-log.js';
import { InMemoryTenantApiKeys } from './routes/portal-routes.js';
import { digdir, fakeModels, files, other, principals, testService } from './testkit.js';
import { InMemoryClients, maxGuestRunsAtOnce, type ClientDefinition } from '@genai/identity';

const app = (spec: Record<string, unknown> = {}) => ({
  metadata: { name: 'Klarspråk' },
  spec: {
    service: 'klarsprak',
    kind: 'browser',
    channels: ['openai', 'conversations', 'mcp'],
    allowedOrigins: [],
    hosted: true,
    hostnames: [{ hostname: 'ka.example.no' }],
    ...spec,
  },
});

const usesOnly: Principal = {
  kind: 'employee',
  issuer: 'test',
  subject: 'lise',
  tenant: digdir,
  authorizedFor: [{ org: digdir, actions: ['use-services'] }],
};

const guest: Principal = {
  kind: 'guest',
  issuer: 'test',
  subject: 'guest-key',
  tenant: digdir,
  confinedTo: { tenant: digdir, service: 'klarsprak', client: 'klarsprak-host' },
};

const people: Record<string, Principal> = { ...principals, lise: usesOnly, guest };

class PatchedDefinitions extends InMemoryDefinitionStore {
  patch: Record<string, unknown> = {};
  onlyVersion: number | undefined;

  override async get(...args: Parameters<InMemoryDefinitionStore['get']>) {
    const found = await super.get(...args);
    if (!found || args[0] !== 'Service') return found;
    if (this.onlyVersion !== undefined && found.version !== this.onlyVersion) return found;
    const definition = found.definition as unknown as { spec: Record<string, unknown> };
    return {
      ...found,
      definition: {
        ...definition,
        spec: { ...definition.spec, ...this.patch },
      } as unknown as typeof found.definition,
    };
  }
}

const boot = async (
  options: { limiter?: RateLimiter; ownHosts?: string[]; logger?: ApiLog } = {},
) => {
  const guests = new InMemoryAppGuests();
  let store: PatchedDefinitions | undefined;
  const conversations = new InMemoryConversationStore();
  const configEntries = new InMemoryConfigEntryStore();
  const platform = await createPlatform({
    catalogs: {
      models: {
        ...fakeModels,
        models: fakeModels.models.map((m) => ({
          ...m,
          capabilities: [...m.capabilities, ...(options.ownHosts ? ['tools'] : [])],
        })),
      },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => (store = new PatchedDefinitions(p)),
    policy: { decide: async () => ({ allow: true }) },
    configurables: { store: configEntries },
    apiKeys: new InMemoryTenantApiKeys(),
    appGuests: guests,
    conversations,
    ...(options.limiter ? { rateLimits: { limiter: options.limiter } } : {}),
    ...(options.ownHosts ? { ownHosts: options.ownHosts } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    hosting: {
      hostnames: new Map([['ka.example.no', digdir]]),
      reservedDomains: defaultReservedDomains,
    },
    authenticate: async (request) => {
      const person = people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
      return person && { principal: person };
    },
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
    names: actorNames(configEntries),
  });
  const hono = new Hono();
  platform.mount(hono, admin);
  const call = (
    path: string,
    init: { method?: string; as?: string; body?: unknown; reason?: string } = {},
  ) =>
    hono.request(path, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        'change-reason': init.reason ?? 'Slipper inn gjester til piloten',
        ...(init.as ? { authorization: `Bearer ${init.as}` } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  expect(
    (await platform.definitions.publish(testService('klarsprak', digdir), 'test', 'test', files))
      .ok,
  ).toBe(true);
  expect(
    (
      await call(`/tenants/${digdir}/clients/klarsprak-host`, {
        method: 'PUT',
        as: 'kari',
        body: app(),
      })
    ).status,
  ).toBe(200);
  const login = (body: unknown, as = 'kari') =>
    call(`/tenants/${digdir}/clients/klarsprak-host/login`, { method: 'PUT', as, body });
  const patchService = (spec: Record<string, unknown>, version?: number) => {
    if (!store) return;
    store.patch = spec;
    store.onlyVersion = version;
  };
  return {
    admin,
    call,
    login,
    guests,
    conversations,
    platform,
    patchService,
    configEntries,
  };
};

const limit = { questionsPerDay: 2 };

describe('choosing how people log in to a hosted app', () => {
  it('starts in mode organisation and lists no guests', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mode: 'organisation',
      guestLimit: null,
      guests: [],
      invites: [],
    });
  });

  it('lets an owner with manage-services let invited guests in, with a limit per guest, audited', async () => {
    const { admin, login } = await boot();
    const start = (await loginEntries(admin)).length;
    const res = await login({ mode: 'invited', guestLimit: limit });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: 'invited', guestLimit: limit });
    expect((await loginEntries(admin)).slice(start).map((a) => a.outcome)).toEqual(['applied']);
  });

  it('refuses a guest mode without a limit per guest', async () => {
    const { login } = await boot();
    const res = await login({ mode: 'invited' });

    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('limit per guest');
  });

  it('lets an owner with manage-services open the app to anyone with ID, with a reason in the audit log', async () => {
    const { admin, login } = await boot();
    const res = await login({ mode: 'anyone-with-id', guestLimit: limit });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: 'anyone-with-id', guestLimit: limit });
    const entry = (await admin.audit(digdir)).find((a) => a.action === 'platform.client.login');
    expect(entry).toMatchObject({ outcome: 'applied', reason: 'Slipper inn gjester til piloten' });
  });

  it('lets an owner open the app to anyone with ID by saving the whole client', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'anyone-with-id', guestLimit: limit } }),
    });

    expect(res.status).toBe(200);
    const listed = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });
    expect(((await listed.json()) as { mode: string }).mode).toBe('anyone-with-id');
  });

  it('lets an owner point an app open to anyone with ID at another service', async () => {
    const { call, login, platform } = await boot();
    expect(
      (await platform.definitions.publish(testService('annen', digdir), 'test', 'test', files)).ok,
    ).toBe(true);
    expect((await login({ mode: 'anyone-with-id', guestLimit: limit })).status).toBe(200);

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ service: 'annen' }),
    });

    expect(res.status).toBe(200);
  });

  it('refuses every login mode to a member who holds only use-services, unaudited as applied', async () => {
    const { admin, login } = await boot();
    const start = (await loginEntries(admin)).length;

    for (const mode of ['organisation', 'invited', 'anyone-with-id'])
      expect((await login({ mode, guestLimit: limit }, 'lise')).status).toBe(403);
    expect((await loginEntries(admin)).slice(start).filter((a) => a.outcome === 'applied')).toEqual(
      [],
    );
  });

  it('refuses another organisation and a guest every login mode', async () => {
    const { login } = await boot();

    for (const mode of ['organisation', 'invited', 'anyone-with-id']) {
      expect((await login({ mode, guestLimit: limit }, 'ola')).status).toBe(404);
      expect([401, 404]).toContain((await login({ mode, guestLimit: limit }, 'guest')).status);
    }
  });

  it('refuses mode open with the reason it is not offered, also to an operator', async () => {
    const { login } = await boot();

    for (const as of ['kari', 'operator']) {
      const res = await login({ mode: 'open', guestLimit: limit }, as);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { type: string }).type).toBe(
        'urn:genai:problem:login-mode-not-offered',
      );
    }
  });

  it('refuses mode open on the whole client with the reason it is not offered', async () => {
    const { call } = await boot();

    for (const as of ['kari', 'operator']) {
      const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
        method: 'PUT',
        as,
        body: app({ login: { mode: 'open', guestLimit: limit } }),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { type: string }).type).toBe(
        'urn:genai:problem:login-mode-not-offered',
      );
    }
  });

  it('sets 50 questions per guest a day when the limit names only kroner', async () => {
    const { login } = await boot();
    const res = await login({ mode: 'invited', guestLimit: { krPerDay: 5 } });

    expect(await res.json()).toEqual({
      mode: 'invited',
      guestLimit: { questionsPerDay: 50, krPerDay: 5 },
    });
  });

  it('keeps the login mode when the client is saved without it', async () => {
    const { call, login } = await boot();
    await login({ mode: 'invited', guestLimit: limit });
    await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ channels: ['openai'] }),
    });

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });
    expect(((await res.json()) as { mode: string }).mode).toBe('invited');
  });

  it('refuses a member who holds only use-services to see or change the guests', async () => {
    const { call, login } = await boot();

    expect(
      (await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'lise' })).status,
    ).toBe(403);
    expect((await login({ mode: 'invited', guestLimit: limit }, 'lise')).status).toBe(403);
  });

  it('answers 404 to another organisation and to a guest on every guest route', async () => {
    const { call } = await boot();

    expect(
      (await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'ola' })).status,
    ).toBe(404);
    const asGuest = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'guest' });
    expect([401, 404]).toContain(asGuest.status);
  });
});

const loginEntries = async (admin: Awaited<ReturnType<typeof boot>>['admin']) =>
  (await admin.audit(digdir)).filter((a) => a.action === 'platform.client.login');

const problemType = async (res: Response) => ((await res.json()) as { type: string }).type;

describe('which services guests may use', () => {
  it('refuses guest modes for a service with high risk, on the login route and the whole client', async () => {
    const { call, login, patchService } = await boot();
    patchService({ riskClass: 'high' });

    for (const mode of ['invited', 'anyone-with-id']) {
      const res = await login({ mode, guestLimit: limit });
      expect(res.status).toBe(400);
      expect(await problemType(res)).toBe('urn:genai:problem:service-not-for-guests');
    }
    const whole = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'invited', guestLimit: limit } }),
    });
    expect(whole.status).toBe(400);
    expect(await problemType(whole)).toBe('urn:genai:problem:service-not-for-guests');
  });

  it('refuses guest modes for a service that decides about people', async () => {
    const { login, patchService } = await boot();
    patchService({ riskClass: 'high', decidesAboutPeople: true });

    const res = await login({ mode: 'anyone-with-id', guestLimit: limit });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('decides about people');
  });

  it('still lets an unfit service stay in mode organisation', async () => {
    const { login, patchService } = await boot();
    patchService({ riskClass: 'high' });

    expect((await login({ mode: 'organisation' })).status).toBe(200);
  });

  it('refuses to publish a service an app lets guests in to once it has high risk or decides about people', async () => {
    const clients = new InMemoryClients();
    const service = { metadata: { tenant: digdir, id: 'klarsprak' } };
    const client = (mode: string): ClientDefinition => ({
      apiVersion: 'genai/v1',
      kind: 'Client',
      metadata: { tenant: digdir, id: 'klarsprak-host' },
      spec: {
        ...(app().spec as unknown as ClientDefinition['spec']),
        login: { mode, guestLimit: limit } as ClientDefinition['spec']['login'],
      },
    });
    await clients.save({ definition: client('invited'), version: 1, updatedAt: '', updatedBy: '' });

    const risky = await guestPublishProblems(clients, {
      ...service,
      spec: { riskClass: 'high', decidesAboutPeople: true },
    } as never);
    const fit = await guestPublishProblems(clients, {
      ...service,
      spec: { riskClass: 'limited' },
    } as never);

    expect(risky.map((e) => e.path)).toEqual(['spec.riskClass', 'spec.decidesAboutPeople']);
    expect(fit).toEqual([]);
  });

  it('refuses to publish an internal version of a service an app lets guests in to', async () => {
    const { login, platform } = await boot();
    const service = testService('klarsprak', digdir);
    const internal = { ...service, spec: { ...service.spec, visibility: 'internal' } };
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);

    const refused = await platform.definitions.publish(internal, 'test', 'test', files);
    expect((await login({ mode: 'organisation' })).status).toBe(200);
    const allowed = await platform.definitions.publish(internal, 'test', 'test', files);

    expect(refused.ok ? [] : refused.errors.map((e) => e.path)).toEqual(['spec.visibility']);
    expect(allowed.ok).toBe(true);
  });

  it('lets a service with high risk be published when no app lets guests in to it', async () => {
    const service = { metadata: { tenant: digdir, id: 'klarsprak' }, spec: { riskClass: 'high' } };
    expect(await guestPublishProblems(new InMemoryClients(), service as never)).toEqual([]);
  });

  it('names an internal, high-risk or deciding service unfit for guests, and a limited one fit', () => {
    expect(guestUnfitness({ kind: 'Service', spec: { riskClass: 'limited' } })).toEqual([]);
    expect(
      guestUnfitness({ kind: 'Service', spec: { visibility: 'internal' } }).map((e) => e.path),
    ).toEqual(['spec.visibility']);
    expect(guestUnfitness({ kind: 'Service', spec: {} }, true).map((e) => e.path)).toEqual([
      'spec.visibility',
    ]);
    expect(
      guestUnfitness({
        kind: 'Service',
        spec: { riskClass: 'limited', riskConfirmation: { riskClass: 'high' } },
      }).map((e) => e.path),
    ).toEqual(['spec.riskClass']);
  });
});

const publishAgain = async (platform: Awaited<ReturnType<typeof boot>>['platform']) =>
  expect(
    (await platform.definitions.publish(testService('klarsprak', digdir), 'test', 'test', files))
      .ok,
  ).toBe(true);

const publicNameOf = async (platform: Awaited<ReturnType<typeof boot>>['platform']) =>
  (await platform.definitions.capabilities()).find((c) => c.service.id === 'klarsprak')
    ?.publicName ?? '';

const environments = (
  admin: Awaited<ReturnType<typeof boot>>['admin'],
  action: 'add' | 'promote' | 'rollback',
  data: Record<string, unknown>,
) =>
  admin.perform(principals.kari as Principal, `platform.service.environments.${action}`, {
    tenant: digdir,
    id: 'klarsprak',
    reason: 'Prøver en annen utgave',
    ...data,
  });

describe('the versions guests may reach', () => {
  it('refuses a guest mode while an environment points at an unfit version', async () => {
    const { admin, login, platform, patchService } = await boot();
    await publishAgain(platform);
    expect((await environments(admin, 'add', { environment: 'test' })).ok).toBe(true);
    expect((await environments(admin, 'rollback', { environment: 'test', version: 1 })).ok).toBe(
      true,
    );
    patchService({ riskClass: 'high' }, 1);

    const res = await login({ mode: 'invited', guestLimit: limit });

    expect(res.status).toBe(400);
    expect(await problemType(res)).toBe('urn:genai:problem:service-not-for-guests');
  });

  it('refuses to roll back or promote to an unfit version while an app lets guests in', async () => {
    const { admin, login, platform, patchService } = await boot();
    await publishAgain(platform);
    expect((await environments(admin, 'add', { environment: 'test' })).ok).toBe(true);
    expect((await environments(admin, 'rollback', { environment: 'test', version: 1 })).ok).toBe(
      true,
    );
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    patchService({ riskClass: 'high' }, 1);

    const promoted = await environments(admin, 'promote', { environment: 'prod', from: 'test' });
    const rolledBack = await environments(admin, 'rollback', { environment: 'prod', version: 1 });

    expect(promoted.ok).toBe(false);
    expect(JSON.stringify(promoted)).toContain('high risk');
    expect(rolledBack.ok).toBe(false);
  });

  it('lets an owner roll back to a fit version while an app lets guests in', async () => {
    const { admin, login, platform } = await boot();
    await publishAgain(platform);
    expect((await environments(admin, 'add', { environment: 'test' })).ok).toBe(true);
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);

    expect((await environments(admin, 'rollback', { environment: 'prod', version: 1 })).ok).toBe(
      true,
    );
  });

  it('refuses a guest a pinned version and any environment but the one its app serves', async () => {
    const { login, platform } = await boot();
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    const name = await publicNameOf(platform);

    const pinned = await platform.resolver.resolve(guest, name, { version: 1 });
    const elsewhere = await platform.resolver.resolve(guest, name, { environment: 'test' });

    expect(pinned).toMatchObject({ ok: false, code: 'environment_not_authorized' });
    expect(elsewhere).toMatchObject({ ok: false, code: 'environment_not_authorized' });
  });

  it('refuses a guest an unfit version at run time', async () => {
    const { login, platform, patchService } = await boot();
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    const name = await publicNameOf(platform);
    const fit = await platform.resolver.resolve(guest, name);
    patchService({ riskClass: 'high' });

    const unfit = await platform.resolver.resolve(guest, name);

    expect(fit.ok).toBe(true);
    expect(unfit).toMatchObject({ ok: false, code: 'agent_not_authorized' });
  });
});

describe('auditing who logs in through the whole client', () => {
  it('writes a login entry with mode and service before and after when the whole client changes them', async () => {
    const { admin, call, platform } = await boot();
    expect(
      (await platform.definitions.publish(testService('annen', digdir), 'test', 'test', files)).ok,
    ).toBe(true);
    const start = (await loginEntries(admin)).length;

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ service: 'annen', login: { mode: 'invited', guestLimit: limit } }),
    });

    expect(res.status).toBe(200);
    expect((await loginEntries(admin)).slice(start)).toMatchObject([
      { outcome: 'applied', target: `client:${digdir}/klarsprak-host` },
    ]);
  });

  it('writes no login entry when the whole client keeps mode and service', async () => {
    const { admin, call } = await boot();
    const start = (await loginEntries(admin)).length;
    await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ channels: ['openai'] }),
    });

    expect((await loginEntries(admin)).slice(start)).toEqual([]);
  });

  it('writes a login entry when a client is created, counting the mode before as organisation', async () => {
    const { admin } = await boot();

    expect(await loginEntries(admin)).toMatchObject([
      { outcome: 'applied', target: `client:${digdir}/klarsprak-host` },
    ]);
  });

  it('keeps a saved client when its login audit entry cannot be written', async () => {
    const { admin, call } = await boot();
    const within = admin.within;
    admin.within = () => Promise.reject(new Error('audit store down'));
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'invited', guestLimit: limit } }),
    });
    admin.within = within;

    expect(res.status).toBe(200);
    const listed = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });
    expect(((await listed.json()) as { mode: string }).mode).toBe('invited');
  });

  it('logs a login entry that cannot be written, with the client it was for, instead of dropping it', async () => {
    const logged: { message: string; fields: Record<string, unknown> }[] = [];
    const { admin, call } = await boot({
      logger: (message, fields) => logged.push({ message, fields }),
    });
    const within = admin.within;
    admin.within = () => Promise.reject(new Error('audit store down'));
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'invited', guestLimit: limit } }),
    });
    admin.within = within;

    expect(res.status).toBe(200);
    expect(logged.filter((l) => l.message === 'login audit not written')).toEqual([
      {
        message: 'login audit not written',
        fields: {
          target: `client:${digdir}/klarsprak-host`,
          error: expect.stringContaining('audit store down') as unknown,
        },
      },
    ]);
  });
});

describe("genki's own API behind a guest app", () => {
  const own = ['genki.digdir.cloud'];
  const genkiApi = {
    endpoint: 'https://api.genki.digdir.cloud/mcp',
    allow: [{ host: 'api.genki.digdir.cloud' }],
  };
  const elsewhere = {
    endpoint: 'https://saker.example.no/mcp',
    allow: [{ host: 'saker.example.no' }],
  };
  const guestApp = (service: string, mode: string): ClientDefinition =>
    ({
      apiVersion: 'genai/v1',
      kind: 'Client',
      metadata: { tenant: digdir, id: `${service}-host`, name: service },
      spec: { service, kind: 'browser', hosted: true, login: { mode, guestLimit: limit } },
    }) as unknown as ClientDefinition;
  const check = (mode: string, connection: typeof genkiApi) =>
    guestOwnHostCall({
      clients: { list: async () => [{ definition: guestApp('klarsprak', mode) }] as never },
      connection: async () => connection,
      ownHosts: own,
    });

  it("refuses a call to a connection that reaches genki's own API on a service an app lets guests in to", async () => {
    expect(
      await check('invited', genkiApi)(
        { capability: `${digdir}/klarsprak/default` },
        {
          tenant: digdir,
          id: 'genki',
        },
      ),
    ).toBe(guestOwnHostRefused);
  });

  it("lets a service no app lets guests in to call genki's own API", async () => {
    expect(
      await check('organisation', genkiApi)(
        { capability: `${digdir}/klarsprak/default` },
        {
          tenant: digdir,
          id: 'genki',
        },
      ),
    ).toBeUndefined();
  });

  it('lets a service with a guest app call a connection elsewhere', async () => {
    expect(
      await check('invited', elsewhere)(
        { capability: `${digdir}/klarsprak/default` },
        {
          tenant: digdir,
          id: 'saker',
        },
      ),
    ).toBeUndefined();
  });

  it("counts every host under genki's zone, and a connection's allowlist, document and token addresses, as genki's own", () => {
    expect(
      reachesOwnHost({ ...elsewhere, allow: [{ host: 'API.genki.digdir.cloud.' }] }, own),
    ).toBe(true);
    expect(
      reachesOwnHost({ ...elsewhere, documentUrl: 'https://genki.digdir.cloud/openapi.json' }, own),
    ).toBe(true);
    expect(
      reachesOwnHost(
        { ...elsewhere, auth: { tokenUrl: 'https://ka.apps.genki.digdir.cloud/token' } },
        own,
      ),
    ).toBe(true);
    expect(reachesOwnHost({ ...elsewhere, allow: [{ host: 'notgenki.digdir.cloud' }] }, own)).toBe(
      false,
    );
  });

  it("knows genki's own hosts from the public API address, the DNS zones, the container apps environment and genki's reserved domains", () => {
    expect(
      ownHostsFrom(
        {
          GENAI_PUBLIC_API_URL: 'https://api.genki.digdir.cloud',
          GENAI_DNS_ZONE: 'Apps.Genki.Digdir.Cloud',
          CONTAINER_APP_ENV_DNS_SUFFIX: 'calm-sea-1.norwayeast.azurecontainerapps.io',
        },
        defaultReservedDomains,
      ),
    ).toEqual([
      'api.genki.digdir.cloud',
      'apps.genki.digdir.cloud',
      'calm-sea-1.norwayeast.azurecontainerapps.io',
      'genki.digdir.cloud',
      'genki-test.digdir.cloud',
    ]);
    expect(ownHostsFrom({}, defaultReservedDomains)).toEqual([
      'genki.digdir.cloud',
      'genki-test.digdir.cloud',
    ]);
  });

  it("refuses to publish a service an app lets guests in to when it uses a connection to genki's own API", async () => {
    const { platform, login } = await boot({ ownHosts: own });
    await platform.connections.register({
      tenant: digdir,
      id: 'genki',
      name: 'genki',
      version: '1',
      ...genkiApi,
    });
    const state = await platform.connections.get(digdir, 'genki');
    if (!state) throw new Error('no connection');
    await platform.connections.save({
      ...state,
      tools: [{ remoteName: 'search', name: 'search', description: 'search', input: {} }],
    });
    platform.plugins.tools.set('genki.search@1', z.record(z.string(), z.unknown()));
    expect((await login({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    const service = testService('klarsprak', digdir);

    const result = await platform.definitions.publish(
      { ...service, spec: { ...service.spec, tools: ['genki.search@1'] } },
      'test',
      'test',
      files,
    );

    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.errors).toContainEqual({
      path: 'spec.tools',
      message: guestOwnHostRefused,
    });
  });

  it("refuses to publish a service an app lets guests in to when one of its tools reaches genki's own API, also through a shared connection", async () => {
    const deps = (shared: boolean) => ({
      clients: { list: async () => [{ definition: guestApp('klarsprak', 'invited') }] as never },
      connection: async (tenant: string) =>
        tenant === (shared ? other : digdir) ? genkiApi : undefined,
      ownHosts: own,
      sharedFrom: () => (shared ? other : undefined),
    });
    const service = {
      metadata: { tenant: digdir, id: 'klarsprak' },
      spec: { tools: ['genki.search@1', { use: 'saker.find@1' }] },
    };

    for (const shared of [false, true])
      expect(await guestOwnHostProblems(deps(shared), service)).toEqual([
        { path: 'spec.tools', message: guestOwnHostRefused },
      ]);
    expect(
      await guestOwnHostProblems(
        { ...deps(false), clients: { list: async () => [] as never } },
        service,
      ),
    ).toEqual([]);
  });
});

describe('invites', () => {
  const invited = async () => {
    const booted = await boot();
    expect((await booted.login({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    return booted;
  };

  it('refuses an invite while the app lets no guests in', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: {},
    });

    expect(res.status).toBe(409);
  });

  it('shows the invite link once and keeps only a hash of its code', async () => {
    const { call, guests } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: { expiresInDays: 3 },
    });

    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    const code = new URL(url).searchParams.get('invite') ?? '';
    expect(url.startsWith('https://ka.example.no/auth/login?invite=')).toBe(true);
    const [stored] = await guests.invites(digdir, 'klarsprak-host');
    expect(stored?.codeHash).toBe(inviteCodeHash(code));
    expect(JSON.stringify(stored)).not.toContain(code);
    const listed = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });
    expect(JSON.stringify(await listed.json())).not.toContain(code);
  });

  it('keeps who an invite is for apart from its reason, and lists it', async () => {
    const { call } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: { name: '  Ola Konsulent ' },
    });

    expect(res.status).toBe(201);
    const listed = await call(`/tenants/${digdir}/clients/klarsprak-host/guests`, { as: 'kari' });
    const { invites } = (await listed.json()) as { invites: { name: string; reason: string }[] };
    expect(invites).toMatchObject([
      { name: 'Ola Konsulent', reason: 'Slipper inn gjester til piloten' },
    ]);
  });

  it('keeps the invite name and the code hash out of the task that made the invite', async () => {
    const { admin, call } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: { name: 'Ola Konsulent' },
    });

    expect(res.status).toBe(201);
    const task = await admin.kernel.task(
      principals.kari as Principal,
      res.headers.get('genai-task') ?? '',
    );
    expect(JSON.stringify(task)).not.toContain('Ola Konsulent');
    expect(JSON.stringify(task)).not.toContain('codeHash');
    expect(JSON.stringify(await admin.audit(digdir))).not.toContain('Ola Konsulent');
  });

  it('strips control and bidi characters from an invite name', () => {
    expect(cleanInviteName(' Ola\u202E\u0000 Kon\u200Bsulent\n')).toBe('Ola Konsulent');
  });

  it('refuses an invite name longer than 100 characters', async () => {
    const { call } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: { name: 'x'.repeat(101) },
    });

    expect(res.status).toBe(400);
  });

  it('refuses an invite that lives longer than 30 days', async () => {
    const { call } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: { expiresInDays: 31 },
    });

    expect(res.status).toBe(400);
  });

  it('needs a change reason for an invite', async () => {
    const { call } = await invited();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/invites`, {
      method: 'POST',
      as: 'kari',
      body: {},
      reason: 'kort',
    });

    expect(res.status).toBe(400);
  });
});

const at = new Date('2026-12-04T10:00:00Z');
const day = 86_400_000;

const invite = (code: string, over: Partial<InviteRecord> = {}): InviteRecord => ({
  id: 'invite-1',
  tenant: digdir,
  client: 'klarsprak-host',
  codeHash: inviteCodeHash(code),
  reason: 'Pilot med kommunen',
  createdBy: 'employee:test:kari',
  createdAt: at.toISOString(),
  expiresAt: new Date(at.getTime() + 7 * day).toISOString(),
  ...over,
});

const definition = (mode: string, client = 'klarsprak-host') =>
  ({
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant: digdir, id: client },
    spec: { ...app().spec, login: { mode, guestLimit: limit } },
  }) as unknown as ClientDefinition;

const directoryWith = (
  store: InMemoryAppGuests,
  redeeming?: string,
  now = at,
  erase: (guest: { tenant: string; client: string; id: string }) => Promise<unknown> = (g) =>
    eraseGuest({ store, now: () => now }, g.tenant, g.client, g.id),
) => {
  const audit: AuditEntry[] = [];
  const access = guestDirectory({
    store,
    redeeming: () => redeeming,
    signedInName: () => 'Gina Gjest',
    erase,
    audit: async (entry) => {
      audit.push(entry);
    },
    now: () => now,
    newId: () => `id-${audit.length}`,
  });
  return { access, audit };
};

const login = {
  issuer: 'https://ansattporten.no',
  personKey: 'person-a',
  assurance: 'high' as const,
  nationalId: false,
};

describe('redeeming an invite at login', () => {
  it('binds the first login through an invite to that person, by name, and audits it', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    const { access, audit } = directoryWith(store, code);

    expect(await access(definition('invited'))?.find(login)).toEqual({ name: 'Gina Gjest' });
    expect((await store.guests(digdir, 'klarsprak-host')).map((g) => g.personKey)).toEqual([
      'person-a',
    ]);
    expect(audit.map((a) => [a.action, a.outcome])).toEqual([
      ['platform.client.guest.join', 'applied'],
    ]);
    expect(JSON.stringify(audit)).not.toContain('Gina');
  });

  it('drops who an invite is for once it is used', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code, { name: 'Ola Konsulent' }));
    await directoryWith(store, code).access(definition('invited'))?.find(login);

    expect(JSON.stringify(await store.invites(digdir, 'klarsprak-host'))).not.toContain('Ola');
  });

  it('refuses an invite that was used already, also for the same code from another person', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);

    const second = directoryWith(store, code).access(definition('invited'));
    expect(await second?.find({ ...login, personKey: 'person-b' })).toBeUndefined();
  });

  it('refuses an expired invite', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    const late = directoryWith(store, code, new Date(at.getTime() + 8 * day));

    expect(await late.access(definition('invited'))?.find(login)).toBeUndefined();
    expect(late.audit[0]?.reason).toContain('expired');
  });

  it('refuses an invite of another app', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code, { client: 'other-app' }));

    expect(
      await directoryWith(store, code).access(definition('invited'))?.find(login),
    ).toBeUndefined();
  });

  it('refuses a revoked invite', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    expect(await store.removeInvite(digdir, 'klarsprak-host', 'invite-1')).toBe(true);

    expect(
      await directoryWith(store, code).access(definition('invited'))?.find(login),
    ).toBeUndefined();
  });

  it('finds a bound guest only in the app that invited it', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);

    expect(
      await directoryWith(store).access(definition('invited', 'other-app'))?.find(login),
    ).toBeUndefined();
  });

  it('refuses a removed guest at the next login', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', bound?.id ?? '', at);

    expect(await directoryWith(store).access(definition('invited'))?.find(login)).toBeUndefined();
  });

  it('refuses a guest whose end date has passed', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(
      invite(code, { guestEndsAt: new Date(at.getTime() + day).toISOString() }),
    );
    await directoryWith(store, code).access(definition('invited'))?.find(login);

    const later = directoryWith(store, undefined, new Date(at.getTime() + 2 * day));
    expect(await later.access(definition('invited'))?.find(login)).toBeUndefined();
  });

  it('adds an anyone-with-id guest at its first login, so the owner sees it', async () => {
    const store = new InMemoryAppGuests();
    const { access, audit } = directoryWith(store);

    expect(
      await access(definition('anyone-with-id'))?.find({ ...login, nationalId: true }),
    ).toEqual({
      name: 'Gina Gjest',
    });
    expect((await store.guests(digdir, 'klarsprak-host')).map((g) => g.personKey)).toEqual([
      'person-a',
    ]);
    expect(audit.map((a) => a.action)).toEqual(['platform.client.guest.join']);
  });

  it('refuses a login without a national identity number in mode anyone-with-id', async () => {
    const { access } = directoryWith(new InMemoryAppGuests());

    expect(await access(definition('anyone-with-id'))?.find(login)).toBeUndefined();
  });

  it('keeps a removed anyone-with-id guest out at the next login', async () => {
    const store = new InMemoryAppGuests();
    const anyone = { ...login, nationalId: true };
    await directoryWith(store).access(definition('anyone-with-id'))?.find(anyone);
    const [joined] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', joined?.id ?? '', at);

    expect(
      await directoryWith(store).access(definition('anyone-with-id'))?.find(anyone),
    ).toBeUndefined();
    expect(await store.guests(digdir, 'klarsprak-host')).toEqual([]);
  });

  it('refuses a guest who joined with ID once the app lets only invited guests in, before any sweep', async () => {
    const store = new InMemoryAppGuests();
    const anyone = { ...login, nationalId: true };
    await directoryWith(store).access(definition('anyone-with-id'))?.find(anyone);

    expect(await directoryWith(store).access(definition('invited'))?.find(anyone)).toBeUndefined();
  });

  it('keeps an anyone-with-id guest past its end date out', async () => {
    const store = new InMemoryAppGuests();
    const anyone = { ...login, nationalId: true };
    await directoryWith(store).access(definition('anyone-with-id'))?.find(anyone);
    const [joined] = await store.guests(digdir, 'klarsprak-host');
    await store.setEnd(
      digdir,
      'klarsprak-host',
      joined?.id ?? '',
      new Date(at.getTime() + 1000).toISOString(),
    );

    const later = directoryWith(store, undefined, new Date(at.getTime() + day));
    expect(await later.access(definition('anyone-with-id'))?.find(anyone)).toBeUndefined();
  });

  it('lets a removed guest in again through a new invite', async () => {
    const store = new InMemoryAppGuests();
    const first = newInviteCode();
    await store.addInvite(invite(first));
    await directoryWith(store, first).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', bound?.id ?? '', at);
    const second = newInviteCode();
    await store.addInvite(invite(second, { id: 'invite-2' }));

    expect(await directoryWith(store, second).access(definition('invited'))?.find(login)).toEqual({
      name: 'Gina Gjest',
    });
  });

  it('erases an earlier guest’s conversations before a new invite binds the same person', async () => {
    const store = new InMemoryAppGuests();
    const conversations = new InMemoryConversationStore();
    const first = newInviteCode();
    await store.addInvite(invite(first));
    await directoryWith(store, first).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.setEnd(digdir, 'klarsprak-host', bound?.id ?? '', '2026-12-01T00:00:00.000Z');
    const owner = { tenant: digdir, user: `${login.issuer}|${login.personKey}` };
    await conversations.create(owner, {
      agentId: 'klarsprak',
      userId: owner.user,
      topic: 'Gammel',
    });
    const second = newInviteCode();
    await store.addInvite(invite(second, { id: 'invite-2' }));

    const found = await directoryWith(store, second, at, (g) =>
      eraseGuest({ store, conversations }, g.tenant, g.client, g.id),
    )
      .access(definition('invited'))
      ?.find(login);

    expect(found).toEqual({ name: 'Gina Gjest' });
    expect((await conversations.list(owner, { pageSize: 10, pageIndex: 0 })).total).toBe(0);
  });

  it('erases nothing of an earlier guest for an invite code that does not work', async () => {
    const store = new InMemoryAppGuests();
    const first = newInviteCode();
    await store.addInvite(invite(first));
    await directoryWith(store, first).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.setEnd(digdir, 'klarsprak-host', bound?.id ?? '', '2026-12-01T00:00:00.000Z');
    const erased: string[] = [];

    for (const code of [first, newInviteCode()])
      expect(
        await directoryWith(store, code, at, async (g) => erased.push(g.id))
          .access(definition('invited'))
          ?.find(login),
      ).toBeUndefined();

    expect(erased).toEqual([]);
  });

  it('refuses a new invite while the person’s earlier guest cannot be erased, and leaves the invite unused', async () => {
    const store = new InMemoryAppGuests();
    const first = newInviteCode();
    await store.addInvite(invite(first));
    await directoryWith(store, first).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', bound?.id ?? '', at);
    const second = newInviteCode();
    await store.addInvite(invite(second, { id: 'invite-2' }));

    const found = await directoryWith(store, second, at, () => Promise.reject(new Error('down')))
      .access(definition('invited'))
      ?.find(login);

    expect(found).toBeUndefined();
    expect(
      (await store.invites(digdir, 'klarsprak-host')).find((i) => i.id === 'invite-2')?.usedAt,
    ).toBeUndefined();
  });

  it('never binds an invite over a guest of the same person that is not erased', async () => {
    const store = new InMemoryAppGuests();
    const first = newInviteCode();
    await store.addInvite(invite(first));
    await directoryWith(store, first).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', bound?.id ?? '', at);
    const second = newInviteCode();
    await store.addInvite(invite(second, { id: 'invite-2' }));

    const outcome = await store.redeem(
      inviteCodeHash(second),
      {
        id: 'again',
        tenant: digdir,
        client: 'klarsprak-host',
        personKey: login.personKey,
        issuer: login.issuer,
        addedAt: at.toISOString(),
        addedBy: 'invite',
      },
      at,
    );

    expect(outcome).toEqual({ refused: 'not-erased' });
  });

  it('keeps only the key of a removed guest, not its name', async () => {
    const store = new InMemoryAppGuests();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    await store.removeGuest(digdir, 'klarsprak-host', bound?.id ?? '', at);

    expect(JSON.stringify(await store.guest(digdir, 'klarsprak-host', 'person-a'))).not.toContain(
      'Gina',
    );
  });

  it('gives an app in mode organisation no guests at all', () => {
    expect(
      directoryWith(new InMemoryAppGuests()).access(definition('organisation')),
    ).toBeUndefined();
  });
});

describe('deleting guests', () => {
  it('deletes a guest whose end date passed, with its conversations, and expired invites', async () => {
    const store = new InMemoryAppGuests();
    const conversations = new InMemoryConversationStore();
    const code = newInviteCode();
    await store.addInvite(
      invite(code, { guestEndsAt: new Date(at.getTime() + day).toISOString() }),
    );
    await store.addInvite(invite(newInviteCode(), { id: 'unused' }));
    await directoryWith(store, code).access(definition('invited'))?.find(login);
    const owner = { tenant: digdir, user: `${login.issuer}|${login.personKey}` };
    await conversations.create(owner, {
      agentId: 'klarsprak',
      userId: owner.user,
      topic: 'Spørsmål om byggesak',
    });

    const swept = await sweepGuests({ store, conversations }, new Date(at.getTime() + 8 * day));

    expect(swept).toEqual({ erased: 1, failed: 0, invites: 1 });
    expect(await store.guests(digdir, 'klarsprak-host')).toEqual([]);
    expect((await conversations.list(owner, { pageSize: 10, pageIndex: 0 })).total).toBe(0);
  });

  it('deletes a removed guest’s conversations with their files, and its projects', async () => {
    const store = new InMemoryAppGuests();
    const conversations = new InMemoryConversationStore();
    const projects = new InMemoryUserProjectStore();
    const deleted: string[] = [];
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);
    const owner = { tenant: digdir, user: `${login.issuer}|${login.personKey}` };
    const thread = await conversations.create(owner, { agentId: 'klarsprak', userId: owner.user });
    await projects.create(owner, { name: 'Byggesak', goal: '' });
    const [bound] = await store.guests(digdir, 'klarsprak-host');

    await eraseGuest(
      {
        store,
        conversations,
        projects,
        conversationDeleted: async (_, id) => {
          deleted.push(id);
        },
      },
      digdir,
      'klarsprak-host',
      bound?.id ?? '',
    );

    expect(deleted).toEqual([thread.id]);
    expect(await projects.list(owner)).toEqual([]);
  });

  it('finishes erasing a removed guest in the next sweep when its erasure failed', async () => {
    const store = new InMemoryAppGuests();
    const conversations = new InMemoryConversationStore();
    const code = newInviteCode();
    await store.addInvite(invite(code));
    await directoryWith(store, code).access(definition('invited'))?.find(login);
    const owner = { tenant: digdir, user: `${login.issuer}|${login.personKey}` };
    await conversations.create(owner, { agentId: 'klarsprak', userId: owner.user });
    const [bound] = await store.guests(digdir, 'klarsprak-host');
    let fail = true;
    const erasure = {
      store,
      conversations,
      conversationDeleted: async () => {
        if (fail) throw new Error('blob store down');
      },
    };

    await expect(eraseGuest(erasure, digdir, 'klarsprak-host', bound?.id ?? '')).rejects.toThrow();
    expect(await directoryWith(store).access(definition('invited'))?.find(login)).toBeUndefined();
    fail = false;
    const swept = await sweepGuests(erasure, at);

    expect(swept).toMatchObject({ erased: 1, failed: 0 });
    expect((await conversations.list(owner, { pageSize: 10, pageIndex: 0 })).total).toBe(0);
    expect(await sweepGuests(erasure, at)).toMatchObject({ erased: 0 });
  });

  it('removes a guest through the API and deletes its conversations', async () => {
    const { call, login: setMode, guests, conversations } = await boot();
    await setMode({ mode: 'invited', guestLimit: limit });
    const code = newInviteCode();
    await guests.addInvite(invite(code));
    await directoryWith(guests, code).access(definition('invited'))?.find(login);
    const owner = { tenant: digdir, user: `${login.issuer}|${login.personKey}` };
    await conversations.create(owner, { agentId: 'klarsprak', userId: owner.user, topic: 'Hei' });
    const [bound] = await guests.guests(digdir, 'klarsprak-host');

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host/guests/${bound?.id ?? ''}`, {
      method: 'DELETE',
      as: 'kari',
    });

    expect(res.status).toBe(200);
    expect(await guests.guests(digdir, 'klarsprak-host')).toEqual([]);
    expect((await conversations.list(owner, { pageSize: 10, pageIndex: 0 })).total).toBe(0);
  });

  const withGuests = async () => {
    const booted = await boot();
    await booted.login({ mode: 'anyone-with-id', guestLimit: limit });
    const code = newInviteCode();
    await booted.guests.addInvite(invite(code));
    await directoryWith(booted.guests, code).access(definition('invited'))?.find(login);
    await booted.guests.addInvite(invite(newInviteCode(), { id: 'invite-2' }));
    await booted.guests.join({
      id: 'joined',
      tenant: digdir,
      client: 'klarsprak-host',
      personKey: 'person-b',
      issuer: login.issuer,
      addedAt: at.toISOString(),
      addedBy: 'anyone-with-id',
    });
    return booted;
  };
  const left = async (guests: InMemoryAppGuests) =>
    (await guests.guests(digdir, 'klarsprak-host')).map((g) => g.addedBy);

  it('erases the guests who joined with ID when the app leaves anyone-with-id, and keeps the invited', async () => {
    const { login: setMode, guests } = await withGuests();

    expect((await setMode({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    expect(await left(guests)).toEqual(['invite']);
    expect(await guests.invites(digdir, 'klarsprak-host')).toHaveLength(2);
  });

  it('erases every guest and invite when the app goes back to the organisation', async () => {
    const { login: setMode, guests } = await withGuests();

    expect((await setMode({ mode: 'organisation' })).status).toBe(200);
    expect(await left(guests)).toEqual([]);
    expect(await guests.invites(digdir, 'klarsprak-host')).toEqual([]);
  });

  it('erases every guest and invite when the whole client is saved back to the organisation', async () => {
    const { call, guests } = await withGuests();

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'organisation' } }),
    });

    expect(res.status).toBe(200);
    expect(await left(guests)).toEqual([]);
    expect(await guests.invites(digdir, 'klarsprak-host')).toEqual([]);
  });

  it('keeps the old login mode when ending the guests fails on a whole-client save, so a retry ends them', async () => {
    const { call, guests } = await withGuests();
    const removeGuests = guests.removeGuests.bind(guests);
    guests.removeGuests = async () => {
      throw new Error('database down');
    };
    const save = () =>
      call(`/tenants/${digdir}/clients/klarsprak-host`, {
        method: 'PUT',
        as: 'kari',
        body: app({ login: { mode: 'invited', guestLimit: limit } }),
      });

    expect((await save()).status).toBeGreaterThanOrEqual(500);
    expect((await left(guests)).sort()).toEqual(['anyone-with-id', 'invite']);
    guests.removeGuests = removeGuests;
    expect((await save()).status).toBe(200);
    expect(await left(guests)).toEqual(['invite']);
  });

  it('keeps the old login mode when ending the guests fails on a mode change, so a retry ends them', async () => {
    const { login: setMode, guests } = await withGuests();
    const removeGuests = guests.removeGuests.bind(guests);
    guests.removeGuests = async () => {
      throw new Error('database down');
    };

    expect((await setMode({ mode: 'invited', guestLimit: limit })).status).toBeGreaterThanOrEqual(
      500,
    );
    guests.removeGuests = removeGuests;
    expect((await setMode({ mode: 'invited', guestLimit: limit })).status).toBe(200);
    expect(await left(guests)).toEqual(['invite']);
  });

  it('ends a guest who joins with ID during the switch to invited once the switch completes', async () => {
    const { call, guests } = await withGuests();
    const removeGuests = guests.removeGuests.bind(guests);
    let first = true;
    guests.removeGuests = async (...args) => {
      const removed = await removeGuests(...args);
      if (first) {
        first = false;
        await guests.join({
          id: 'in-the-window',
          tenant: digdir,
          client: 'klarsprak-host',
          personKey: 'person-c',
          issuer: login.issuer,
          addedAt: at.toISOString(),
          addedBy: 'anyone-with-id',
        });
      }
      return removed;
    };

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'invited', guestLimit: limit } }),
    });

    expect(res.status).toBe(200);
    expect(await left(guests)).toEqual(['invite']);
  });

  it('ends in the sweep any guest the Client’s current mode no longer lets in', async () => {
    const store = new InMemoryAppGuests();
    const add = (id: string, client: string, addedBy: string) =>
      store.join({
        id,
        tenant: digdir,
        client,
        personKey: `person-${id}`,
        issuer: login.issuer,
        addedAt: at.toISOString(),
        addedBy,
      });
    await add('joined', 'invited-app', 'anyone-with-id');
    await add('invited', 'invited-app', 'invite');
    await add('org', 'org-app', 'invite');
    await add('open', 'open-app', 'anyone-with-id');

    const swept = await sweepGuests({ store, now: () => at }, at, async () => [
      { tenant: digdir, client: 'invited-app', mode: 'invited' },
      { tenant: digdir, client: 'org-app', mode: 'organisation' },
      { tenant: digdir, client: 'open-app', mode: 'anyone-with-id' },
    ]);

    expect(swept.erased).toBe(2);
    expect((await store.guests(digdir, 'invited-app')).map((g) => g.id)).toEqual(['invited']);
    expect(await store.guests(digdir, 'org-app')).toEqual([]);
    expect((await store.guests(digdir, 'open-app')).map((g) => g.id)).toEqual(['open']);
  });

  const joinAt = (store: InMemoryAppGuests, id: string, client: string, addedAt = at) =>
    store.join({
      id,
      tenant: digdir,
      client,
      personKey: `person-${id}`,
      issuer: login.issuer,
      addedAt: addedAt.toISOString(),
      addedBy: 'anyone-with-id',
    });

  it('spares in the sweep a guest who joined after the app list was read', async () => {
    const store = new InMemoryAppGuests();
    await joinAt(store, 'before', 'switched-app');

    await sweepGuests({ store, now: () => at }, at, async () => {
      await joinAt(store, 'after', 'switched-app', new Date(at.getTime() + 1000));
      return [{ tenant: digdir, client: 'switched-app', mode: 'invited' }];
    });

    expect((await store.guests(digdir, 'switched-app')).map((g) => g.id)).toEqual(['after']);
  });

  it('drops in the sweep the invites of an app that lets no guests in', async () => {
    const store = new InMemoryAppGuests();
    await store.addInvite(invite(newInviteCode(), { client: 'org-app' }));
    await store.addInvite(invite(newInviteCode(), { id: 'invite-2', client: 'invited-app' }));

    await sweepGuests({ store, now: () => at }, at, async () => [
      { tenant: digdir, client: 'org-app', mode: 'organisation' },
      { tenant: digdir, client: 'invited-app', mode: 'invited' },
    ]);

    expect(await store.invites(digdir, 'org-app')).toEqual([]);
    expect(await store.invites(digdir, 'invited-app')).toHaveLength(1);
  });

  it('still erases ended guests in the sweep when the hosted apps cannot be listed, and warns', async () => {
    const store = new InMemoryAppGuests();
    await joinAt(store, 'removed', 'any-app');
    await store.removeGuest(digdir, 'any-app', 'removed', at);
    const warnings: string[] = [];

    const swept = await sweepGuests(
      { store, now: () => at, warn: (message) => warnings.push(message) },
      at,
      async () => {
        throw new Error('database down');
      },
    );

    expect(swept).toMatchObject({ erased: 1, failed: 1 });
    expect(warnings).toHaveLength(1);
  });

  it('warns with only the app when guests who joined during a mode change cannot be marked removed', async () => {
    const store = new InMemoryAppGuests();
    await joinAt(store, 'joined', 'klarsprak-host');
    const removeGuests = store.removeGuests.bind(store);
    let calls = 0;
    store.removeGuests = async (...args) => {
      calls += 1;
      if (calls > 1) throw new Error('database down');
      return removeGuests(...args);
    };
    const warned: unknown[] = [];

    const finish = await endGuestsOnModeChange(
      { store, now: () => at, warn: (message, fields) => warned.push({ message, fields }) },
      digdir,
      'klarsprak-host',
      'anyone-with-id',
      'invited',
    );
    await finish?.();

    expect(warned).toEqual([
      {
        message: expect.any(String) as string,
        fields: { tenant: digdir, client: 'klarsprak-host' },
      },
    ]);
    expect((await store.ended(at, 10)).filter((g) => !g.erasedAt)).toEqual([]);
  });

  it('cuts every guest off when the app leaves the guest modes even when erasing fails, and leaves the rest to the sweep', async () => {
    const store = new InMemoryAppGuests();
    for (const id of ['g1', 'g2'])
      await store.join({
        id,
        tenant: digdir,
        client: 'klarsprak-host',
        personKey: `person-${id}`,
        issuer: login.issuer,
        addedAt: at.toISOString(),
        addedBy: 'anyone-with-id',
      });
    const failing = {
      list: async () => {
        throw new Error('down');
      },
    } as unknown as InMemoryConversationStore;

    await endGuestsOnModeChange(
      { store, conversations: failing, now: () => at },
      digdir,
      'klarsprak-host',
      'anyone-with-id',
      'organisation',
    );

    expect(await store.guests(digdir, 'klarsprak-host')).toEqual([]);
    expect((await store.ended(at, 10)).map((g) => g.id).sort()).toEqual(['g1', 'g2']);
  });

  it('erases every guest and invite when the client is removed', async () => {
    const { call, guests } = await withGuests();

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'DELETE',
      as: 'kari',
    });

    expect(res.status).toBeLessThan(300);
    expect(await left(guests)).toEqual([]);
    expect(await guests.invites(digdir, 'klarsprak-host')).toEqual([]);
  });

  it('sets and clears a guest’s end date', async () => {
    const { call, login: setMode, guests } = await boot();
    await setMode({ mode: 'invited', guestLimit: limit });
    const code = newInviteCode();
    await guests.addInvite(invite(code, { expiresAt: '2999-01-01T00:00:00.000Z' }));
    await directoryWith(guests, code).access(definition('invited'))?.find(login);
    const [bound] = await guests.guests(digdir, 'klarsprak-host');
    const path = `/tenants/${digdir}/clients/klarsprak-host/guests/${bound?.id ?? ''}`;

    const set = await call(path, { method: 'PUT', as: 'kari', body: { endsAt: '2999-06-01' } });
    expect(await set.json()).toMatchObject({ endsAt: '2999-06-01T23:59:59.000Z' });
    const cleared = await call(path, { method: 'PUT', as: 'kari', body: { endsAt: null } });
    expect(await cleared.json()).toMatchObject({ endsAt: null });
  });
});

describe('limits per guest', () => {
  const quota = (
    store: InMemoryAppGuests,
    guestLimit: { questionsPerDay: number; krPerDay?: number } | null = limit,
    slots = new GuestRunSlots(10),
  ) =>
    guestQuota(async () => undefined, {
      store,
      limitOf: async () => guestLimit ?? undefined,
      priced: (model) => model === 'priced-model',
      slots,
      now: () => at,
    });
  const start = { tenant: digdir, capability: `${digdir}/klarsprak`, principal: guest, run: true };

  it('refuses a guest’s question past the questions per day', async () => {
    const check = quota(new InMemoryAppGuests());

    expect(await check(start)).toBeUndefined();
    expect(await check(start)).toBeUndefined();
    expect(await check(start)).toBe(guestLimitReached);
  });

  it('counts a question once per run, not once per model call in it', async () => {
    const check = quota(new InMemoryAppGuests(), { questionsPerDay: 1 });
    const modelCall = { tenant: digdir, principal: guest, model: 'priced-model' };

    expect(await check(start)).toBeUndefined();
    for (let i = 0; i < 3; i += 1) expect(await check(modelCall)).toBeUndefined();
    expect(await check(start)).toBe(guestLimitReached);
  });

  it('refuses a guest’s question once the kroner per day are spent', async () => {
    const store = new InMemoryAppGuests();
    const check = quota(store, { questionsPerDay: 10, krPerDay: 1 });
    await store.addCost(digdir, 'klarsprak-host', 'guest-key', '2026-12-04', 1_000_000);

    expect(await check(start)).toBe(guestLimitReached);
  });

  it('stops a running guest’s next model call once the kroner per day are spent', async () => {
    const store = new InMemoryAppGuests();
    const check = quota(store, { questionsPerDay: 10, krPerDay: 1 });
    const modelCall = { tenant: digdir, principal: guest, model: 'priced-model' };
    expect(await check(start)).toBeUndefined();
    await store.addCost(digdir, 'klarsprak-host', 'guest-key', '2026-12-04', 1_000_000);

    expect(await check(modelCall)).toBe(guestLimitReached);
  });

  it('refuses a guest a model that has no price', async () => {
    const check = quota(new InMemoryAppGuests());

    expect(
      await check({ tenant: digdir, principal: guest, model: 'free-model', operation: 'chat' }),
    ).toBe(guestModelUnpriced);
    expect(
      await check({ tenant: digdir, principal: principals.kari as Principal, model: 'free-model' }),
    ).toBeUndefined();
  });

  it('lets a guest’s run embed and rerank with a model that has no price', async () => {
    const check = quota(new InMemoryAppGuests());

    for (const operation of ['embed', 'rerank'])
      expect(
        await check({ tenant: digdir, principal: guest, model: 'free-model', operation }),
      ).toBeUndefined();
  });

  const guestKey = guestRunKey({
    tenant: digdir,
    client: 'klarsprak-host',
    personKey: 'guest-key',
  });
  const run = (task: string) => ({ ...start, task });

  it('refuses a guest a third question while two of its runs are going, and admits one when a run ends', async () => {
    const slots = new GuestRunSlots(maxGuestRunsAtOnce);
    const check = quota(new InMemoryAppGuests(), { questionsPerDay: 10 }, slots);

    expect(await check(run('r1'))).toBeUndefined();
    expect(await check(run('r2'))).toBeUndefined();
    expect(await check(run('r3'))).toBe(guestBusy);
    guestRunEnded(
      slots,
      { id: 'r1' },
      { tenant: digdir, client: 'klarsprak-host', personKey: 'guest-key' },
    );
    expect(await check(run('r4'))).toBeUndefined();
  });

  it('keeps a guest at two runs at once when a finished sub-run ends, which held no slot', async () => {
    const slots = new GuestRunSlots(maxGuestRunsAtOnce);
    const check = quota(new InMemoryAppGuests(), { questionsPerDay: 10 }, slots);
    const guestRef = { tenant: digdir, client: 'klarsprak-host', personKey: 'guest-key' };

    expect(await check(run('r1'))).toBeUndefined();
    expect(await check(run('r2'))).toBeUndefined();
    guestRunEnded(slots, { id: 'sub-of-r1', parent: 'r1' }, guestRef);
    guestRunEnded(slots, { id: 'sub-of-r2', parent: 'r2' }, guestRef);

    expect(await check(run('r3'))).toBe(guestBusy);
  });

  it('gives back only the slot of the run that ended', () => {
    const slots = new GuestRunSlots(2);
    slots.take(guestKey, 'r1');
    slots.take(guestKey, 'r2');

    slots.release(guestKey, 'r9');
    expect(slots.take(guestKey, 'r3')).toBe(false);
    slots.release(guestKey, 'r2');
    expect(slots.take(guestKey, 'r3')).toBe(true);
  });

  it('frees a guest’s run slot that was never given back after its hold time', () => {
    let now = 0;
    const slots = new GuestRunSlots(1, 1000, () => now);

    expect(slots.take('g', 'r1')).toBe(true);
    expect(slots.take('g', 'r2')).toBe(false);
    now = 1001;
    expect(slots.take('g', 'r2')).toBe(true);
  });

  it('gives a run slot back when the day’s limit refuses the question', async () => {
    const slots = new GuestRunSlots(1);
    const check = quota(new InMemoryAppGuests(), { questionsPerDay: 1 }, slots);

    expect(await check(run('r1'))).toBeUndefined();
    slots.release(guestKey, 'r1');
    expect(await check(run('r2'))).toBe(guestLimitReached);
    expect(slots.take(guestKey, 'r3')).toBe(true);
  });

  it('gives a run slot back when counting the question fails', async () => {
    const slots = new GuestRunSlots(1);
    const store = new InMemoryAppGuests();
    store.admitQuestion = async () => {
      throw new Error('database down');
    };
    const check = quota(store, { questionsPerDay: 10 }, slots);

    await expect(check(run('r1'))).rejects.toThrow('database down');
    expect(slots.take(guestKey, 'r2')).toBe(true);
  });

  it('gives a run slot back when the admitted run fails to start', async () => {
    const slots = new GuestRunSlots(1);
    const check = quota(new InMemoryAppGuests(), { questionsPerDay: 10 }, slots);
    expect(await check(run('r1'))).toBeUndefined();

    guestRunNotStarted(slots, { tenant: digdir, task: 'r1', principal: guest });

    expect(slots.take(guestKey, 'r2')).toBe(true);
  });

  it('refuses every guest once the app no longer lets guests in', async () => {
    const check = quota(new InMemoryAppGuests(), null);

    expect(await check(start)).toBe(guestLimitReached);
  });

  it('counts nothing for someone of the organisation', async () => {
    const store = new InMemoryAppGuests();
    const check = quota(store);
    for (let i = 0; i < 5; i += 1)
      expect(await check({ ...start, principal: principals.kari as Principal })).toBeUndefined();
  });
});

describe('where a guest is let in', () => {
  const confinedRequest = (path: string) => new Request(`https://api.example${path}`);
  const clients = async () => {
    const store = new InMemoryClients();
    await store.save({
      definition: {
        ...definition('invited'),
        spec: {
          ...definition('invited').spec,
          channels: ['openai', 'mcp', 'rest', 'conversations'],
        },
      } as ClientDefinition,
      version: 1,
      updatedAt: at.toISOString(),
      updatedBy: 'test',
    });
    return store;
  };

  it('refuses a guest MCP and REST tools even when its app has those channels', async () => {
    const store = await clients();

    expect(await admitConfined(store, confinedRequest('/api/mcp'), guest)).toBe(false);
    expect(await admitConfined(store, confinedRequest('/api/tools/call/x'), guest)).toBe(false);
    expect(await admitConfined(store, confinedRequest('/v1/chat/completions'), guest)).toBe(true);
  });

  it('refuses a guest every portal and console route', async () => {
    const store = await clients();

    for (const path of [
      `/tenants/${digdir}/services`,
      `/tenants/${digdir}/definitions/Service/klarsprak`,
      `/tenants/${digdir}/api-keys`,
      `/tenants/${digdir}/tasks`,
      '/operator/tenants',
    ])
      expect(await admitConfined(store, confinedRequest(path), guest)).toBe(false);
  });

  const datasetPaths = [
    '/api/facets',
    '/api/documents',
    '/api/datasets',
    '/api/datasets/regelverk',
    '/api/datasets/regelverk/documents/abc/file',
  ];

  it('lets a guest reach the datasets, their facets, their document lists and their original files only through an app with the facets channel', async () => {
    const withFacets = new InMemoryClients();
    await withFacets.save({
      definition: {
        ...definition('invited'),
        spec: { ...definition('invited').spec, channels: ['openai', 'conversations', 'facets'] },
      } as ClientDefinition,
      version: 1,
      updatedAt: at.toISOString(),
      updatedBy: 'test',
    });
    const without = await clients();

    for (const path of datasetPaths) {
      expect(await admitConfined(withFacets, confinedRequest(path), guest), path).toBe(true);
      expect(await admitConfined(without, confinedRequest(path), guest), path).toBe(false);
    }
  });

  it('refuses a guest whose tenant is not the one its app confines it to, or that names no app', async () => {
    const store = new InMemoryClients();
    await store.save({
      definition: {
        ...definition('invited'),
        spec: { ...definition('invited').spec, channels: ['openai', 'conversations', 'facets'] },
      } as ClientDefinition,
      version: 1,
      updatedAt: at.toISOString(),
      updatedBy: 'test',
    });
    const elsewhere: Principal = { ...guest, tenant: other };
    const appless: Principal = { ...guest, confinedTo: { tenant: digdir, service: 'klarsprak' } };

    for (const path of [...datasetPaths, '/v1/chat/completions']) {
      expect(await admitConfined(store, confinedRequest(path), elsewhere), path).toBe(false);
      expect(await admitConfined(store, confinedRequest(path), appless), path).toBe(false);
    }
  });

  it('counts a guest’s calls in a bucket of its own as well as its organisation’s', async () => {
    const buckets: string[] = [];
    let guestFull = false;
    const limiter: RateLimiter = {
      take: async (bucket) => {
        buckets.push(bucket);
        return guestFull && bucket.startsWith('guest:')
          ? { ok: false, retryAfterSeconds: 30 }
          : { ok: true };
      },
    };
    const { call } = await boot({ limiter });

    await call('/api/conversations', { as: 'guest' });
    expect(buckets.slice(0, 2)).toEqual([
      `guest:${digdir}:klarsprak-host:guest-key`,
      `tenant:${digdir}`,
    ]);
    guestFull = true;
    expect((await call('/api/conversations', { as: 'guest' })).status).toBe(429);
    expect((await call('/api/conversations', { as: 'kari' })).status).not.toBe(429);
  });

  it('refuses a guest the routes of another organisation', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${other}/clients/x/guests`, { as: 'guest' });

    expect(res.status).not.toBe(200);
  });
});
