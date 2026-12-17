import { createHash, randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ContentKeys,
  createPool,
  grantRuntimeRole,
  LocalKeyWrapper,
  migrate,
  PostgresTaskContentErasure,
  PostgresUserMemoryStore,
  PostgresUserProjectStore,
} from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
let admin: pg.Pool;
let runtime: pg.Pool;
const wrapper = new LocalKeyWrapper(randomBytes(32));

const ORG_A = '991825827';
const ORG_B = '889640782';
const kari = { tenant: ORG_A, user: 'https://ansattporten.no|kari', service: 'ka' };

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  admin = new pg.Pool({ connectionString: container.getConnectionUri() });
  await migrate(admin);
  await admin.query(`create role genai_api login password 'runtime-pw' nosuperuser nobypassrls`);
  await grantRuntimeRole(admin, 'genai_api');
  runtime = createPool({
    host: container.getHost(),
    port: container.getPort(),
    database: container.getDatabase(),
    user: 'genai_api',
    password: 'runtime-pw',
  });
}, 120_000);

afterAll(async () => {
  await stopPostgres(container, [runtime, admin]);
});

const store = (now?: () => number) => {
  const keys = new ContentKeys(runtime, wrapper);
  return { keys, memory: new PostgresUserMemoryStore(runtime, keys, now) };
};

describe('postgres user memory', () => {
  it('the user_memory table forces row-level security on the tenant', async () => {
    const { rows } = await admin.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'user_memory'`,
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const { memory } = store();
    await memory.add(kari, { text: 'Jobber med datadeling' });
    const client = await runtime.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant', $1, true)`, [ORG_B]);
      expect((await client.query('select * from user_memory')).rowCount).toBe(0);
      await client.query('rollback');
      expect((await client.query('select * from user_memory')).rowCount).toBe(0);
    } finally {
      client.release();
    }
  });

  it('keeps every memory and «Om deg» sealed at rest', async () => {
    const { memory } = store();
    const owner = { ...kari, user: 'https://ansattporten.no|sealed' };
    await memory.saveProfile(owner, { about: { role: 'Hemmelig rolle' }, remember: true });
    await memory.add(owner, { text: 'Hemmelig fakta', thread: 'th1', task: 't1' });
    const raw = await admin.query<{ body: Buffer }>('select body from user_memory');
    expect(raw.rows.map((r) => r.body.toString('latin1')).join()).not.toMatch(/Hemmelig/);
    expect(await memory.profile(owner)).toEqual({
      about: { role: 'Hemmelig rolle' },
      remember: true,
    });
    expect(await memory.list(owner)).toEqual([
      expect.objectContaining({ text: 'Hemmelig fakta', thread: 'th1', task: 't1' }),
    ]);
  });

  it('never reads a memory across tenant, service or login', async () => {
    const { memory } = store();
    const owner = { ...kari, user: 'https://ansattporten.no|isolert' };
    const made = await memory.add(owner, { text: 'Bare min' });
    for (const stranger of [
      { ...owner, tenant: ORG_B },
      { ...owner, service: 'annen' },
      { ...owner, user: 'https://ansattporten.no|ola' },
    ]) {
      expect(await memory.list(stranger)).toEqual([]);
      expect(await memory.update(stranger, made.id, 'x')).toBeUndefined();
      expect(await memory.forget(stranger, made.id)).toBe(false);
    }
    expect((await memory.list(owner)).map((m) => m.text)).toEqual(['Bare min']);
  });

  it('«Glem alt» erases the content key, so a sealed row cannot be opened, and a new start works', async () => {
    const { memory, keys } = store();
    const owner = { ...kari, user: 'https://ansattporten.no|glemmer' };
    const made = await memory.add(owner, { text: 'Glemmes' });
    await memory.saveProfile(owner, { about: { note: 'Glemmes også' } });
    const kept = await admin.query<{ id: string; body: Buffer; owner_hash: string }>(
      `select id, body, owner_hash from user_memory where id = $1`,
      [made.id],
    );
    const row = kept.rows[0];
    expect(await memory.clear(owner)).toBe(1);
    const scope = `user-memory:ka:${row?.owner_hash}`;
    expect(await keys.get(ORG_A, scope, false)).toBeUndefined();
    const erased = await admin.query(
      'select 1 from erased_scopes where tenant = $1 and scope = $2',
      [ORG_A, scope],
    );
    expect(erased.rowCount).toBe(1);
    expect(await memory.list(owner)).toEqual([]);
    expect(await memory.profile(owner)).toEqual({ about: {}, remember: false });
    await memory.saveProfile(owner, { about: { role: 'Ny start' } });
    expect((await memory.profile(owner)).about).toEqual({ role: 'Ny start' });
  });

  it('learns only while the login has memory on, so an opt-out or «Glem alt» before the write keeps nothing', async () => {
    const { memory } = store();
    const ola = { ...kari, user: 'https://ansattporten.no|ola-learn' };

    expect(await memory.learn(ola, { text: 'Før samtykke' })).toBeUndefined();
    await memory.saveProfile(ola, { remember: true });
    expect(await memory.learn(ola, { text: 'Jobber med datadeling' })).toMatchObject({
      text: 'Jobber med datadeling',
    });
    await memory.saveProfile(ola, { remember: false });
    expect(await memory.learn(ola, { text: 'Etter av' })).toBeUndefined();
    await memory.saveProfile(ola, { remember: true });
    await memory.clear(ola);
    expect(await memory.learn(ola, { text: 'Etter Glem alt' })).toBeUndefined();

    expect((await memory.list(ola)).map((m) => m.text)).toEqual([]);
  });

  it('«Glem alt» waits for a learn that holds the login’s lock, then leaves no learnt row behind', async () => {
    const { memory } = store();
    const per = { ...kari, user: 'https://ansattporten.no|per-clear' };
    await memory.saveProfile(per, { remember: true });
    const hash = createHash('sha256').update(`${per.tenant}\u0000${per.user}`).digest('hex');
    const held = await runtime.connect();
    try {
      await held.query('begin');
      await held.query(`select set_config('app.tenant', $1, true)`, [per.tenant]);
      await held.query(
        `select id from user_memory where tenant = $1 and service = $2 and owner_hash = $3
         and kind = 'about' for update`,
        [per.tenant, per.service, hash],
      );
      const clearing = memory.clear(per);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await held.query(
        `insert into user_memory (id, tenant, service, owner_hash, kind, created, updated, last_used, body)
         values ($1, $2, $3, $4, 'learnt', 0, 0, 0, $5)`,
        ['held-learnt', per.tenant, per.service, hash, Buffer.from('x')],
      );
      await held.query('commit');
      await clearing;
    } finally {
      held.release();
    }

    const left = await admin.query('select id from user_memory where owner_hash = $1', [hash]);
    expect(left.rowCount).toBe(0);
  });

  it('erasing the memory writer’s run leaves its task content unreadable', async () => {
    const { keys } = store();
    const scope = JSON.stringify(['task', 'writer-task-1']);
    expect(await keys.get(ORG_A, scope, true)).toBeDefined();
    await new PostgresTaskContentErasure(keys).erase(ORG_A, 'writer-task-1');
    expect(await keys.get(ORG_A, scope, false)).toBeUndefined();
    const erased = await admin.query(
      'select reason from erased_scopes where tenant = $1 and scope = $2',
      [ORG_A, scope],
    );
    expect(erased.rows).toEqual([{ reason: 'erased' }]);
  });

  it('a project’s memories go with the project', async () => {
    const { memory, keys } = store();
    const projects = new PostgresUserProjectStore(runtime, keys);
    const owner = { ...kari, user: 'https://ansattporten.no|prosjekt' };
    const project = await projects.create(owner, { name: 'P', goal: 'Mål.' });
    await memory.add(owner, { text: 'I prosjektet', project: project.id });
    await memory.add(owner, { text: 'Utenfor' });
    expect((await memory.list(owner, { project: project.id })).map((m) => m.text)).toEqual([
      'I prosjektet',
    ]);
    expect((await memory.list(owner, { project: null })).map((m) => m.text)).toEqual(['Utenfor']);
    await projects.delete(owner, project.id);
    expect((await memory.list(owner)).map((m) => m.text)).toEqual(['Utenfor']);
  });

  it('expires learnt memories unused past a cutoff and clears a whole service for its owner', async () => {
    let now = 1_000;
    const { memory } = store(() => now);
    const one = { ...kari, service: 'utloper', user: 'a' };
    const two = { ...kari, service: 'utloper', user: 'b' };
    await memory.add(one, { text: 'Gammel' });
    await memory.saveProfile(one, { about: { role: 'R' } });
    now = 9_000;
    await memory.add(two, { text: 'Ny' });
    expect(await memory.expire(ORG_A, 'utloper', 5_000)).toBe(1);
    expect((await memory.profile(one)).about).toEqual({ role: 'R' });
    expect(await memory.services()).toContainEqual({ tenant: ORG_A, service: 'utloper' });
    expect(await memory.clearService(ORG_A, 'utloper')).toBe(1);
    expect(await memory.list(two)).toEqual([]);
    expect(await memory.profile(one)).toEqual({ about: {}, remember: false });
  });

  it('erasing a login clears its memory in every service of the tenant, keys too, and no one else’s', async () => {
    const { memory, keys } = store();
    const guest = { ...kari, user: 'https://ansattporten.no|guest-key' };
    const inOther = { ...guest, service: 'annen' };
    const neighbour = { ...kari, user: 'https://ansattporten.no|nabo' };
    const elsewhere = { ...guest, tenant: ORG_B };
    for (const owner of [guest, inOther, neighbour, elsewhere])
      await memory.add(owner, { text: 'Søker om tilskudd' });
    await memory.saveProfile(guest, { about: { role: 'Søker' } });
    const hash = await admin.query<{ owner_hash: string }>(
      'select distinct owner_hash from user_memory where tenant = $1 and service = $2 and kind = $3',
      [ORG_A, 'annen', 'learnt'],
    );

    expect(await memory.clearUser(ORG_A, guest.user)).toBe(2);
    expect(await memory.list(guest)).toEqual([]);
    expect(await memory.list(inOther)).toEqual([]);
    expect(await memory.profile(guest)).toEqual({ about: {}, remember: false });
    expect(await keys.get(ORG_A, `user-memory:annen:${hash.rows[0]?.owner_hash}`, false)).toBe(
      undefined,
    );
    expect(await memory.list(neighbour)).toHaveLength(1);
    expect(await memory.list(elsewhere)).toHaveLength(1);
  });
});
