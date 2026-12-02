import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryHostnameClaims, type HostnameClaim } from '@genai/kernel';
import { defaultReservedLabels } from './hostname-claims.js';
import { bootPlatform, digdir, files, other, readJson, testService } from './testkit.js';

const zone = 'genki-test.digdir.cloud';
const third = '889640782';

const member = (subject: string, tenant: string, actions: string[]): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  tenant,
  authorizedFor: [{ org: tenant, actions }],
});

const people: Record<string, Principal> = {
  kari: member('kari', digdir, ['manage-services', 'use-services']),
  per: member('per', digdir, ['use-services']),
  ola: member('ola', other, ['manage-services', 'use-services']),
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  gjest: {
    ...member('gjest', digdir, ['use-services']),
    confinedTo: { tenant: digdir, service: 'klarsprak', client: 'klarsprak-host' },
  },
};

const layout = {
  version: 1,
  zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
  profile: { assistantName: 'Klarspråkassistenten' },
};

interface Request {
  id: string;
  type: string;
  service: string;
  state: string;
  availableTo?: unknown;
  decision?: { reason: string; hostname?: string; version?: number };
}

const claimed = (fields: Partial<HostnameClaim>): HostnameClaim => ({
  id: 'c1',
  tenant: digdir,
  client: 'klarsprak-host',
  service: 'klarsprak',
  hostname: 'klarsprak.example.no',
  environment: 'prod',
  apex: false,
  assigned: true,
  token: 'dns-check',
  state: 'active',
  step: 'done',
  stateSince: '2026-11-30T10:00:00Z',
  createdAt: '2026-11-30T10:00:00Z',
  createdBy: 'employee:test:kari',
  updatedAt: '2026-11-30T10:00:00Z',
  version: 1,
  ...fields,
});

const asking = 'Tjenesten trenger en adresse for testerne';
const deciding = 'Godkjent etter samtale med eier';

const boot = async (options: { lockdown?: boolean } = {}) => {
  const claims = new InMemoryHostnameClaims();
  const booted = await bootPlatform({
    people,
    lockdown: options.lockdown ?? true,
    hostnames: {
      claims,
      zone,
      target: { fqdn: 'genki-assistant.example.azurecontainerapps.io' },
      limit: 200,
      reservedLabels: [...defaultReservedLabels],
    },
  });
  const publish = async (id: string, tenant = digdir) => {
    const d = testService(id, tenant);
    const published = await booted.platform.definitions.publish(
      { ...d, spec: { ...d.spec, interface: { layout } } },
      'employee:test:kari',
      'Publiserer tjenesten',
      files,
    );
    expect(published.ok).toBe(true);
  };
  await publish('klarsprak');
  const askAddress = (who = 'kari', tenant = digdir, reason: string | undefined = asking) =>
    booted.send(`/tenants/${tenant}/services/klarsprak/address-requests`, who, {
      method: 'POST',
      body: {},
      ...(reason ? { reason } : {}),
    });
  const askShare = (availableTo: unknown, who = 'kari', tenant = digdir) =>
    booted.send(`/tenants/${tenant}/services/klarsprak/share-requests`, who, {
      body: { availableTo },
      reason: 'Andre virksomheter vil bruke tjenesten',
    });
  const decide = (
    id: string,
    outcome: 'approve' | 'decline',
    who = 'drift',
    reason: string | undefined = deciding,
  ) =>
    booted.send(`/operator/service-requests/${digdir}/${id}/${outcome}`, who, {
      method: 'POST',
      ...(reason ? { reason } : {}),
    });
  const sharing = async () =>
    (
      (await booted.platform.definitions.get('Service', digdir, 'klarsprak'))?.definition as {
        spec: { availableTo?: unknown };
      }
    ).spec.availableTo;
  const actions = async (tenant = digdir) =>
    (await booted.admin.audit(tenant)).map((e) => [e.action, e.outcome, e.reason]);
  const hostClient = async (hostnames: { hostname: string }[] = []) => {
    await booted.send(`/operator/tenants/${digdir}/content-reason`, 'drift', {
      body: { reason: 'Setter opp vertsklient for testerne' },
    });
    return booted.send(`/tenants/${digdir}/clients/klarsprak-host`, 'drift', {
      method: 'PUT',
      reason: 'Vertsklient for testerne',
      body: {
        metadata: { name: 'Vert' },
        spec: {
          service: 'klarsprak',
          kind: 'browser',
          channels: ['openai'],
          allowedOrigins: [],
          hosted: true,
          hostnames,
        },
      },
    });
  };
  const requestHistory = async (id: string) =>
    (await booted.configEntries.history('service-request', digdir, id)).map(
      (e) => (e.spec as Request).state,
    );
  return {
    ...booted,
    claims,
    publish,
    askAddress,
    askShare,
    decide,
    sharing,
    actions,
    hostClient,
    requestHistory,
  };
};

describe('address requests in lockdown', () => {
  it('turns an owner’s refused address into a request that waits in the operator inbox', async () => {
    const { send, askAddress, actions } = await boot();

    const direct = await send(`/tenants/${digdir}/services/klarsprak/address`, 'kari', {
      method: 'POST',
      reason: asking,
    });
    const asked = await askAddress();
    const { id } = await readJson<Request>(asked);
    const seen = await readJson<{ operatorOnly: boolean; data: Request[] }>(
      await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'per'),
    );
    const inbox = await readJson<{ data: { type: string; id: string; action: unknown }[] }>(
      await send('/operator/inbox?type=service', 'drift'),
    );

    expect(direct.status).toBe(403);
    expect(asked.status).toBe(201);
    expect(seen).toMatchObject({ operatorOnly: true, data: [{ id, state: 'pending' }] });
    expect(inbox.data).toMatchObject([
      {
        type: 'service',
        id,
        action: {
          method: 'POST',
          path: `/operator/service-requests/${digdir}/${id}/approve`,
        },
      },
    ]);
    expect(await actions()).toContainEqual(['platform.service.address.request', 'applied', asking]);
  });

  it('returns the waiting request when the owner asks again, instead of a second one', async () => {
    const { askAddress } = await boot();

    const first = await readJson<Request>(await askAddress());
    const again = await askAddress();

    expect(again.status).toBe(200);
    expect(await readJson<Request>(again)).toMatchObject({ id: first.id, state: 'pending' });
  });

  it('gives the address through the address action when an operator approves, audited on both sides', async () => {
    const { send, askAddress, decide, actions } = await boot();
    const { id } = await readJson<Request>(await askAddress());

    const approved = await decide(id, 'approve');
    const again = await decide(id, 'decline');
    const hostnames = await readJson<{ hostnames: { hostname: string }[] }>(
      await send(`/tenants/${digdir}/services/klarsprak/hostnames`, 'kari'),
    );

    expect(approved.status).toBe(200);
    expect(await readJson<Request>(approved)).toMatchObject({
      state: 'approved',
      decision: { reason: deciding, hostname: `klarsprak.apps.${zone}` },
    });
    expect(again.status).toBe(409);
    expect(hostnames.hostnames.map((h) => h.hostname)).toEqual([`klarsprak.apps.${zone}`]);
    expect(await actions()).toEqual(
      expect.arrayContaining([
        ['platform.service.address.request', 'applied', asking],
        ['platform.service.address', 'applied', deciding],
        ['platform.service.request.decide', 'applied', deciding],
      ]),
    );
  });

  it('keeps the service without an address on a decline, and shows the owner the reason', async () => {
    const { send, askAddress, decide, claims } = await boot();
    const { id } = await readJson<Request>(await askAddress());

    expect((await decide(id, 'decline')).status).toBe(200);
    const seen = await readJson<{ data: Request[] }>(
      await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'kari'),
    );

    expect(seen.data).toMatchObject([{ id, state: 'rejected', decision: { reason: deciding } }]);
    expect(await claims.list(digdir)).toEqual([]);
  });

  it('tells an operator in lockdown to give the address directly instead of asking', async () => {
    const { send } = await boot();

    const seen = await readJson<{ operatorOnly: boolean }>(
      await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'drift'),
    );
    const asked = await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'drift', {
      body: {},
      reason: asking,
    });

    expect(seen.operatorOnly).toBe(false);
    expect(asked.status).toBe(409);
  });

  it('keeps the requests from a login confined to the hosted assistant', async () => {
    const { send, askAddress } = await boot();
    await askAddress();

    const seen = await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'gjest');
    const shared = await send(`/tenants/${digdir}/services/klarsprak/share-requests`, 'gjest');

    expect([401, 404]).toContain(seen.status);
    expect([401, 404]).toContain(shared.status);
  });

  it('lets the owner give the address directly once a hosted client exists, even in lockdown', async () => {
    const { send, askAddress, hostClient } = await boot();
    expect((await hostClient()).status).toBe(200);

    const seen = await readJson<{ operatorOnly: boolean }>(
      await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'kari'),
    );
    const asked = await askAddress();

    expect(seen.operatorOnly).toBe(false);
    expect(asked.status).toBe(409);
  });

  it('counts a custom domain the platform did not assign as no address', async () => {
    const { askAddress, claims } = await boot();
    await claims.create(claimed({ assigned: false, state: 'pending-dns' }));

    expect((await askAddress()).status).toBe(201);
  });

  it('keeps the request waiting when the address action refuses the approval', async () => {
    const { send, decide, platform, requestHistory } = await boot();
    const plain = testService('notater', digdir);
    expect(
      (await platform.definitions.publish(plain, 'employee:test:kari', 'Publiserer', files)).ok,
    ).toBe(true);
    const { id } = await readJson<Request>(
      await send(`/tenants/${digdir}/services/notater/address-requests`, 'kari', {
        method: 'POST',
        body: {},
        reason: asking,
      }),
    );

    const refused = await decide(id, 'approve');
    const inbox = await readJson<{ data: { id: string }[] }>(
      await send('/operator/inbox?type=service', 'drift'),
    );

    expect(refused.ok).toBe(false);
    expect((await requestHistory(id)).at(-1)).toBe('pending');
    expect(inbox.data.map((i) => i.id)).toContain(id);
  });

  it('gives the address when an operator approves again a request a crash left approved without it', async () => {
    const { askAddress, decide, configEntries } = await boot();
    const { id } = await readJson<Request>(await askAddress());
    const last = (await configEntries.history('service-request', digdir, id)).at(-1);
    if (!last) throw new Error('the request was not stored');
    await configEntries.append({
      ...last,
      spec: {
        ...(last.spec as Request),
        state: 'approved',
        decision: { by: 'operator:test:drift', at: '2026-11-30T12:00:00Z', reason: deciding },
      },
      version: last.version + 1,
    });

    const approved = await decide(id, 'approve');
    const declined = await decide(id, 'decline');

    expect(approved.status).toBe(200);
    expect((await readJson<Request>(approved)).decision?.hostname).toBe(`klarsprak.apps.${zone}`);
    expect(declined.status).toBe(409);
  });

  it('refuses a request outside lockdown, where the owner takes the address directly', async () => {
    const { askAddress, send } = await boot({ lockdown: false });

    const refused = await askAddress();
    const seen = await readJson<{ operatorOnly: boolean }>(
      await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'kari'),
    );

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      type: 'urn:genai:problem:address-request-not-needed',
    });
    expect(seen.operatorOnly).toBe(false);
  });

  it('refuses a request for a service that has an address already', async () => {
    const { askAddress, claims } = await boot();
    await claims.create(claimed({ hostname: `klarsprak.apps.${zone}` }));

    const refused = await askAddress();

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      type: 'urn:genai:problem:service-has-address',
    });
  });

  it('refuses a request without manage-services or without a change reason', async () => {
    const { askAddress } = await boot();

    expect((await askAddress('per')).status).toBe(403);
    expect((await askAddress('kari', digdir, '')).status).toBe(400);
  });

  it('refuses a request for a service that does not exist', async () => {
    const { send } = await boot();

    const refused = await send(`/tenants/${digdir}/services/finnes-ikke/address-requests`, 'kari', {
      body: {},
      reason: asking,
    });

    expect(refused.status).toBe(404);
  });

  it('keeps an organisation’s requests out of another organisation’s reach', async () => {
    const { send, askAddress } = await boot();
    await askAddress();

    expect(
      (await send(`/tenants/${digdir}/services/klarsprak/address-requests`, 'ola')).status,
    ).toBe(404);
    expect((await askAddress('ola', digdir)).status).toBe(404);
  });

  it('lets only an operator list or decide a request', async () => {
    const { send, askAddress, decide } = await boot();
    const { id } = await readJson<Request>(await askAddress());

    expect((await decide(id, 'approve', 'kari')).status).toBe(403);
    expect((await decide(id, 'decline', 'ola')).status).toBe(403);
    expect((await send('/operator/service-requests', 'kari')).status).toBe(403);
    expect((await decide(id, 'approve', 'drift', '')).status).toBe(400);
    const listed = await readJson<{ data: Request[] }>(
      await send('/operator/service-requests?state=pending', 'drift'),
    );
    expect(listed.data).toMatchObject([{ id, state: 'pending', type: 'address' }]);
  });

  it('finds no request under another organisation’s number', async () => {
    const { send, askAddress } = await boot();
    const { id } = await readJson<Request>(await askAddress());

    const wrong = await send(`/operator/service-requests/${other}/${id}/approve`, 'drift', {
      method: 'POST',
      reason: deciding,
    });

    expect(wrong.status).toBe(404);
  });
});

describe('share requests', () => {
  it('shares the service with everyone through the existing sharing when an operator approves', async () => {
    const { send, askShare, decide, sharing, actions } = await boot({ lockdown: false });

    const asked = await askShare('*');
    const { id } = await readJson<Request>(asked);
    const approved = await decide(id, 'approve');
    const seen = await readJson<{ availableTo: unknown; data: Request[] }>(
      await send(`/tenants/${digdir}/services/klarsprak/share-requests`, 'per'),
    );

    expect(asked.status).toBe(201);
    expect(approved.status).toBe(200);
    expect(await sharing()).toBe('*');
    expect(seen).toMatchObject({ availableTo: '*', data: [{ id, state: 'approved' }] });
    expect(await actions()).toEqual(
      expect.arrayContaining([
        ['platform.service.share.request', 'applied', 'Andre virksomheter vil bruke tjenesten'],
        ['platform.service.request.decide', 'applied', deciding],
      ]),
    );
  });

  it('adds named organisations to those the service is shared with already', async () => {
    const { askShare, decide, sharing } = await boot({ lockdown: false });
    const first = await readJson<Request>(await askShare([other]));
    await decide(first.id, 'approve');

    const second = await readJson<Request>(await askShare([third]));
    await decide(second.id, 'approve');

    expect(await sharing()).toEqual([third, other].sort());
  });

  it('refuses a share the service has already', async () => {
    const { askShare, decide } = await boot({ lockdown: false });
    const { id } = await readJson<Request>(await askShare('*'));
    await decide(id, 'approve');

    const again = await askShare([other]);

    expect(again.status).toBe(409);
    expect(await readJson(again)).toMatchObject({
      type: 'urn:genai:problem:service-already-shared',
    });
  });

  it('returns the waiting request for the same share, and refuses a different one while it waits', async () => {
    const { askShare } = await boot({ lockdown: false });
    const first = await readJson<Request>(await askShare([other, third]));

    const same = await askShare([third, other]);
    const different = await askShare('*');

    expect(same.status).toBe(200);
    expect(await readJson<Request>(same)).toMatchObject({ id: first.id });
    expect(different.status).toBe(409);
    expect(await readJson(different)).toMatchObject({
      type: 'urn:genai:problem:service-request-pending',
    });
  });

  it('refuses a share with the organisation itself or with something that is no org number', async () => {
    const { askShare } = await boot({ lockdown: false });

    expect((await askShare([digdir])).status).toBe(400);
    expect((await askShare(['alle'])).status).toBe(400);
    expect((await askShare(null)).status).toBe(400);
  });

  it('leaves the sharing as it was on a decline', async () => {
    const { askShare, decide, sharing } = await boot({ lockdown: false });
    const { id } = await readJson<Request>(await askShare('*'));

    const declined = await decide(id, 'decline');

    expect(await readJson<Request>(declined)).toMatchObject({ state: 'rejected' });
    expect(await sharing()).toBeUndefined();
  });

  it('refuses an approval once another operator has decided the request, and leaves the sharing as it was', async () => {
    const { askShare, decide, sharing, configEntries, requestHistory } = await boot({
      lockdown: false,
    });
    const { id } = await readJson<Request>(await askShare('*'));
    const history = configEntries.history.bind(configEntries);
    let raced = false;
    configEntries.history = async (kind, scope, entry) => {
      const seen = await history(kind, scope, entry);
      const last = seen.at(-1);
      if (kind === 'service-request' && !raced && last) {
        raced = true;
        await configEntries.append({
          ...last,
          spec: { ...(last.spec as Request), state: 'rejected' },
          version: last.version + 1,
          by: 'operator:test:annen',
          reason: 'Avslått på en annen instans',
        });
      }
      return seen;
    };

    const refused = await decide(id, 'approve');

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      type: 'urn:genai:problem:service-request-decided',
    });
    expect(await sharing()).toBeUndefined();
    expect(await requestHistory(id)).toEqual(['pending', 'rejected']);
  });

  it('keeps an approval approved when its outcome cannot be saved, and a second approval records it', async () => {
    const { askShare, decide, sharing, configEntries } = await boot({ lockdown: false });
    const { id } = await readJson<Request>(await askShare('*'));
    const append = configEntries.append.bind(configEntries);
    const failing = vi.spyOn(configEntries, 'append').mockImplementation(async (entry) => {
      if ((entry.spec as Request).decision?.version !== undefined) throw new Error('disk full');
      return append(entry);
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const first = await decide(id, 'approve');
    const left = (await configEntries.history('service-request', digdir, id)).at(-1)
      ?.spec as Request;
    failing.mockRestore();
    logged.mockRestore();
    const second = await decide(id, 'approve');

    expect(first.status).toBe(200);
    expect(await sharing()).toBe('*');
    expect(left.state).toBe('approved');
    expect(left.decision?.version).toBeUndefined();
    expect(second.status).toBe(200);
    expect((await readJson<Request>(second)).decision?.version).toEqual(expect.any(Number));
    expect((await decide(id, 'approve')).status).toBe(409);
  });

  it('never reopens an approval whose share was already made, even when the audit fails after it', async () => {
    const { askShare, decide, sharing, admin, configEntries } = await boot({ lockdown: false });
    const { id } = await readJson<Request>(await askShare('*'));
    const within = admin.within.bind(admin);
    vi.spyOn(admin, 'within').mockImplementation(async (principal, action, data, work) => {
      const done = await within(principal, action, data, work);
      if (action === 'platform.service.request.decide') throw new Error('audit store down');
      return done;
    });

    const failed = await decide(id, 'approve');

    expect(failed.status).toBe(500);
    expect(await sharing()).toBe('*');
    expect(
      ((await configEntries.history('service-request', digdir, id)).at(-1)?.spec as Request).state,
    ).toBe('approved');
  });

  it('refuses a share request without manage-services or from another organisation', async () => {
    const { askShare } = await boot({ lockdown: false });

    expect((await askShare('*', 'per')).status).toBe(403);
    expect((await askShare('*', 'ola')).status).toBe(404);
  });

  it('refuses to approve a share once the service is archived', async () => {
    const { send, askShare, decide, sharing } = await boot({ lockdown: false });
    const { id } = await readJson<Request>(await askShare('*'));
    await send(`/tenants/${digdir}/services/klarsprak/lifecycle`, 'kari', {
      method: 'PUT',
      body: { state: 'archived' },
      reason: 'Tjenesten er tatt ut av bruk',
    });

    const refused = await decide(id, 'approve');

    expect(refused.status).toBe(422);
    expect(await sharing()).toBeUndefined();
  });
});
