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

const boot = async (options: { limiter?: RateLimiter } = {}) => {
  const guests = new InMemoryAppGuests();
  const conversations = new InMemoryConversationStore();
  const configEntries = new InMemoryConfigEntryStore();
  const platform = await createPlatform({
    catalogs: {
      models: fakeModels,
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => new InMemoryDefinitionStore(p),
    policy: { decide: async () => ({ allow: true }) },
    configurables: { store: configEntries },
    apiKeys: new InMemoryTenantApiKeys(),
    appGuests: guests,
    conversations,
    ...(options.limiter ? { rateLimits: { limiter: options.limiter } } : {}),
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
  return { admin, call, login, guests, conversations, platform };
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
    const res = await login({ mode: 'invited', guestLimit: limit });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: 'invited', guestLimit: limit });
    expect(
      (await admin.audit(digdir))
        .filter((a) => a.action === 'platform.client.login')
        .map((a) => a.outcome),
    ).toEqual(['applied']);
  });

  it('refuses a guest mode without a limit per guest', async () => {
    const { login } = await boot();
    const res = await login({ mode: 'invited' });

    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('limit per guest');
  });

  it('refuses an owner who switches on anyone-with-id, which needs a platform operator', async () => {
    const { login } = await boot();
    const res = await login({ mode: 'anyone-with-id', guestLimit: limit });

    expect(res.status).toBe(403);
    expect(((await res.json()) as { type: string }).type).toBe(
      'urn:genai:problem:operator-approval-needed',
    );
  });

  it('lets a platform operator switch on anyone-with-id, with a reason in the audit log', async () => {
    const { admin, login } = await boot();
    const res = await login({ mode: 'anyone-with-id', guestLimit: limit }, 'operator');

    expect(res.status).toBe(200);
    const entry = (await admin.audit(digdir)).find((a) => a.action === 'platform.client.login');
    expect(entry).toMatchObject({ outcome: 'applied', reason: 'Slipper inn gjester til piloten' });
  });

  it('lets an owner change the limit of an app an operator already opened to anyone with ID', async () => {
    const { login } = await boot();
    expect((await login({ mode: 'anyone-with-id', guestLimit: limit }, 'operator')).status).toBe(
      200,
    );

    expect((await login({ mode: 'anyone-with-id', guestLimit: { krPerDay: 5 } })).status).toBe(200);
  });

  it('refuses mode open with the reason it is not offered', async () => {
    const { login } = await boot();
    const res = await login({ mode: 'open', guestLimit: limit }, 'operator');

    expect(res.status).toBe(400);
    expect(((await res.json()) as { type: string }).type).toBe(
      'urn:genai:problem:login-mode-not-offered',
    );
  });

  it('refuses an owner who switches on anyone-with-id by saving the whole client', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ login: { mode: 'anyone-with-id', guestLimit: limit } }),
    });

    expect(res.status).toBe(403);
    expect(((await res.json()) as { type: string }).type).toBe(
      'urn:genai:problem:operator-approval-needed',
    );
  });

  it('refuses mode open on the whole client with the reason it is not offered', async () => {
    const { call } = await boot();
    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'operator',
      body: app({ login: { mode: 'open', guestLimit: limit } }),
    });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { type: string }).type).toBe(
      'urn:genai:problem:login-mode-not-offered',
    );
  });

  it('refuses an owner who points an app open to anyone with ID at another service', async () => {
    const { call, login, platform } = await boot();
    expect(
      (await platform.definitions.publish(testService('annen', digdir), 'test', 'test', files)).ok,
    ).toBe(true);
    await login({ mode: 'anyone-with-id', guestLimit: limit }, 'operator');

    const res = await call(`/tenants/${digdir}/clients/klarsprak-host`, {
      method: 'PUT',
      as: 'kari',
      body: app({ service: 'annen' }),
    });

    expect(res.status).toBe(403);
    expect(((await res.json()) as { type: string }).type).toBe(
      'urn:genai:problem:operator-approval-needed',
    );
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
    await booted.login({ mode: 'anyone-with-id', guestLimit: limit }, 'operator');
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

  it('refuses a guest the datasets, their facets and their original files, even when its app has the facets channel', async () => {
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

    for (const path of [
      '/api/facets',
      '/api/datasets',
      '/api/datasets/regelverk',
      '/api/datasets/regelverk/documents/abc/file',
    ])
      expect(await admitConfined(store, confinedRequest(path), guest)).toBe(false);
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
