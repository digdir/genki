import { createHash, randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPostgresStores,
  LocalKeyWrapper,
  type AppGuestRow,
  type AppInviteRow,
} from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
let owner: pg.Pool;
let stores: Awaited<ReturnType<typeof createPostgresStores>>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  owner = new pg.Pool({ connectionString: container.getConnectionUri() });
  stores = await createPostgresStores(owner, new LocalKeyWrapper(randomBytes(32)));
}, 120_000);

afterAll(async () => {
  await stores?.close();
  await stopPostgres(container, [stores?.runtimePool, owner].filter(Boolean) as pg.Pool[]);
});

const TENANT = '991825827';
const OTHER = '889640782';
const at = new Date('2026-12-04T10:00:00Z');
const hash = (code: string) => createHash('sha256').update(code).digest('base64url');
let next = 0;

const invite = (over: Partial<AppInviteRow> = {}): AppInviteRow => {
  next += 1;
  return {
    id: `invite-${next}`,
    tenant: TENANT,
    client: 'app',
    codeHash: hash(`code-${next}`),
    reason: 'Pilot med kommunen',
    createdBy: 'employee:test:kari',
    createdAt: at.toISOString(),
    expiresAt: new Date(at.getTime() + 86_400_000).toISOString(),
    ...over,
  };
};

const guest = (over: Partial<AppGuestRow> = {}): AppGuestRow => {
  next += 1;
  return {
    id: `guest-${next}`,
    tenant: TENANT,
    client: 'app',
    personKey: `person-${next}`,
    issuer: 'https://ansattporten.no',
    name: 'Gina Gjest',
    addedAt: at.toISOString(),
    addedBy: 'guest:invite',
    ...over,
  };
};

describe('guests of hosted apps in Postgres', () => {
  it('binds a guest through an invite once, and refuses the invite the second time', async () => {
    const store = stores.appGuests;
    const made = invite();
    await store.addInvite(made);

    const first = await store.redeem(made.codeHash, guest(), at);
    const second = await store.redeem(made.codeHash, guest(), at);

    expect(first).toMatchObject({ bound: { name: 'Gina Gjest', invite: made.id } });
    expect(second).toEqual({ refused: 'used' });
  });

  it('keeps who an invite is for until it is used, then drops it', async () => {
    const store = stores.appGuests;
    const made = invite({ client: 'named-app', name: 'Ola Konsulent' });
    await store.addInvite(made);

    expect((await store.invites(TENANT, 'named-app'))[0]?.name).toBe('Ola Konsulent');
    await store.redeem(made.codeHash, guest({ client: 'named-app' }), at);
    expect((await store.invites(TENANT, 'named-app'))[0]?.name).toBeUndefined();
  });

  it('lets only one of two logins at the same time use an invite', async () => {
    const store = stores.appGuests;
    const made = invite();
    await store.addInvite(made);

    const results = await Promise.all([
      store.redeem(made.codeHash, guest(), at),
      store.redeem(made.codeHash, guest(), at),
    ]);

    expect(results.filter((r) => 'bound' in r)).toHaveLength(1);
  });

  it('refuses an expired invite', async () => {
    const store = stores.appGuests;
    const made = invite({ expiresAt: at.toISOString() });
    await store.addInvite(made);

    expect(await store.redeem(made.codeHash, guest(), at)).toEqual({ refused: 'expired' });
  });

  it('refuses an invite of another app', async () => {
    const store = stores.appGuests;
    const made = invite({ client: 'other-app' });
    await store.addInvite(made);

    expect(await store.redeem(made.codeHash, guest(), at)).toEqual({ refused: 'unknown' });
  });

  it('keeps the guests of one organisation out of another’s reads', async () => {
    const store = stores.appGuests;
    const made = invite();
    await store.addInvite(made);
    const bound = guest();
    await store.redeem(made.codeHash, bound, at);

    expect(await store.guest(OTHER, 'app', bound.personKey)).toBeUndefined();
    expect(await store.guests(OTHER, 'app')).toEqual([]);
    expect(await store.removeGuest(OTHER, 'app', bound.id, at)).toBeUndefined();
  });

  it('counts questions per guest per day up to the limit, also under load', async () => {
    const store = stores.appGuests;
    const admitted = await Promise.all(
      Array.from({ length: 10 }, () =>
        store.admitQuestion(TENANT, 'app', 'busy-guest', '2026-12-04', { questions: 3 }),
      ),
    );

    expect(admitted.filter(Boolean)).toHaveLength(3);
    expect(
      await store.admitQuestion(TENANT, 'app', 'busy-guest', '2026-12-05', { questions: 3 }),
    ).toBe(true);
  });

  it('refuses a question once the day’s cost limit is spent', async () => {
    const store = stores.appGuests;
    await store.addCost(TENANT, 'app', 'costly-guest', '2026-12-04', 2_000_000);

    expect(
      await store.admitQuestion(TENANT, 'app', 'costly-guest', '2026-12-04', {
        costMicroNok: 1_000_000,
      }),
    ).toBe(false);
  });

  it('removes a guest’s usage and marks it removed, and finds guests past their end date', async () => {
    const store = stores.appGuests;
    const made = invite({ guestEndsAt: new Date(at.getTime() + 1000).toISOString() });
    await store.addInvite(made);
    const bound = guest();
    await store.redeem(made.codeHash, bound, at);
    await store.addCost(TENANT, 'app', bound.personKey, '2026-12-04', 5);

    const ended = await store.ended(new Date(at.getTime() + 2000), 100);
    expect(ended.map((g) => g.id)).toContain(bound.id);
    expect(await store.removeGuest(TENANT, 'app', bound.id, at)).toMatchObject({ id: bound.id });
    expect((await store.guest(TENANT, 'app', bound.personKey))?.removedAt).toBeDefined();
    expect(
      await store.admitQuestion(TENANT, 'app', bound.personKey, '2026-12-04', {
        costMicroNok: 6,
      }),
    ).toBe(true);
  });

  it('adds a guest at its first login once, and keeps the first', async () => {
    const store = stores.appGuests;
    const first = guest({ client: 'join-app' });

    const results = await Promise.all([
      store.join(first),
      store.join({ ...first, id: 'other-id', name: 'Annen' }),
    ]);

    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await store.guests(TENANT, 'join-app')).toHaveLength(1);
  });

  it('keeps a removed guest as a key without a name, out of the list', async () => {
    const store = stores.appGuests;
    const joined = await store.join(guest({ client: 'removed-app' }));
    await store.removeGuest(TENANT, 'removed-app', joined.id, at);

    const kept = await store.guest(TENANT, 'removed-app', joined.personKey);
    expect(kept?.removedAt).toBeDefined();
    expect(kept?.name).toBeUndefined();
    expect(kept?.assurance).toBeUndefined();
    expect((await store.join({ ...joined, id: 'again' })).id).toBe(joined.id);
    expect(await store.guests(TENANT, 'removed-app')).toEqual([]);
  });

  it('keeps a removed guest in the sweep until its erasure is recorded', async () => {
    const store = stores.appGuests;
    const joined = await store.join(guest({ client: 'erase-app' }));
    await store.removeGuest(TENANT, 'erase-app', joined.id, at);

    expect((await store.ended(at, 1000)).map((g) => g.id)).toContain(joined.id);
    expect(await store.removeGuest(TENANT, 'erase-app', joined.id, at)).toMatchObject({
      id: joined.id,
    });
    await store.erased(TENANT, 'erase-app', joined.id, at);
    expect((await store.ended(at, 1000)).map((g) => g.id)).not.toContain(joined.id);
    expect(await store.removeGuest(TENANT, 'erase-app', joined.id, at)).toBeUndefined();
  });

  it('deletes what a guest spent on deep research when the guest is removed, one by one or all at once', async () => {
    const store = stores.appGuests;
    const spendKey = (g: { issuer: string; personKey: string }) =>
      JSON.stringify(['guest', g.issuer, g.personKey]);
    const one = await store.join(guest({ client: 'research-app' }));
    const two = await store.join(guest({ client: 'research-app' }));
    const three = await store.join(guest({ client: 'research-app' }));
    for (const g of [one, two, three])
      await stores.researchSpend.add(TENANT, 'ka', spendKey(g), '2026-12-01', 2_000_000);

    await store.removeGuest(TENANT, 'research-app', one.id, at);
    expect(await stores.researchSpend.spent(TENANT, 'ka', spendKey(one), '2026-12-01')).toBe(0);
    expect(await stores.researchSpend.spent(TENANT, 'ka', spendKey(two), '2026-12-01')).toBe(
      2_000_000,
    );

    await store.removeGuests(TENANT, 'research-app', at);
    for (const g of [two, three])
      expect(await stores.researchSpend.spent(TENANT, 'ka', spendKey(g), '2026-12-01')).toBe(0);
  });

  it('deletes invites that expired unused', async () => {
    const store = stores.appGuests;
    const made = invite({ client: 'sweep-app' });
    await store.addInvite(made);

    expect(await store.dropExpiredInvites(new Date(at.getTime() + 2 * 86_400_000))).toBeGreaterThan(
      0,
    );
    expect(await store.invites(TENANT, 'sweep-app')).toEqual([]);
  });

  it('binds a new invite over a person’s earlier guest only once that guest is erased', async () => {
    const store = stores.appGuests;
    const first = invite({ client: 'again-app' });
    await store.addInvite(first);
    const earlier = guest({ client: 'again-app' });
    await store.redeem(first.codeHash, earlier, at);
    await store.removeGuest(TENANT, 'again-app', earlier.id, at);
    const second = invite({ client: 'again-app' });
    await store.addInvite(second);
    const again = guest({ client: 'again-app', personKey: earlier.personKey });

    expect(await store.redeem(second.codeHash, again, at)).toEqual({ refused: 'not-erased' });
    expect(
      (await store.invites(TENANT, 'again-app')).find((i) => i.id === second.id)?.usedAt,
    ).toBeUndefined();
    await store.erased(TENANT, 'again-app', earlier.id, at);
    expect(await store.redeem(second.codeHash, again, at)).toMatchObject({
      bound: { id: again.id },
    });
  });

  it('marks every guest of an app removed in one go, or only those added the given way', async () => {
    const store = stores.appGuests;
    await store.join(guest({ client: 'mode-app', addedBy: 'anyone-with-id' }));
    const invited = invite({ client: 'mode-app' });
    await store.addInvite(invited);
    await store.redeem(invited.codeHash, guest({ client: 'mode-app', addedBy: 'invite' }), at);

    const joined = await store.removeGuests(TENANT, 'mode-app', at, 'anyone-with-id');
    expect(joined.map((g) => g.addedBy)).toEqual(['anyone-with-id']);
    expect((await store.guests(TENANT, 'mode-app')).map((g) => g.addedBy)).toEqual(['invite']);

    await store.removeGuests(TENANT, 'mode-app', at);
    expect(await store.guests(TENANT, 'mode-app')).toEqual([]);
  });

  it('marks only the guests added by the given time removed when a cutoff is given', async () => {
    const store = stores.appGuests;
    const early = guest({ client: 'cutoff-app', addedBy: 'anyone-with-id' });
    const late = guest({
      client: 'cutoff-app',
      addedBy: 'anyone-with-id',
      addedAt: new Date(at.getTime() + 1000).toISOString(),
    });
    await store.join(early);
    await store.join(late);

    const removed = await store.removeGuests(TENANT, 'cutoff-app', at, 'anyone-with-id', at);

    expect(removed.map((g) => g.id)).toEqual([early.id]);
    expect((await store.guests(TENANT, 'cutoff-app')).map((g) => g.id)).toEqual([late.id]);
  });

  it('deletes every invite of an app, used or not', async () => {
    const store = stores.appGuests;
    const used = invite({ client: 'drop-app' });
    await store.addInvite(used);
    await store.redeem(used.codeHash, guest({ client: 'drop-app' }), at);
    await store.addInvite(invite({ client: 'drop-app' }));

    await store.dropInvites(TENANT, 'drop-app');

    expect(await store.invites(TENANT, 'drop-app')).toEqual([]);
  });

  it('answers a guest’s cost of the day', async () => {
    const store = stores.appGuests;
    await store.addCost(TENANT, 'cost-app', 'person-c', '2026-12-04', 1500);

    expect(await store.costOf(TENANT, 'cost-app', 'person-c', '2026-12-04')).toBe(1500);
    expect(await store.costOf(TENANT, 'cost-app', 'person-c', '2026-12-05')).toBe(0);
  });
});
