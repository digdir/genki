import { hasher } from '@genai/crypto-policy/node';
import {
  nanoId,
  type MemoryFilter,
  type MemoryOwner,
  type MemoryProfile,
  type NewUserMemory,
  type UserMemory,
  type UserMemoryStore,
} from '@genai/conversations';
import type { Pool, PoolClient } from 'pg';
import { open, seal } from './crypto.js';
import type { ContentKeys } from './keys.js';
import { withPlatformAccess, withTenant } from './tenancy.js';

interface MemoryRow {
  id: string;
  tenant: string;
  service: string;
  owner_hash: string;
  project_id: string | null;
  kind: 'about' | 'learnt';
  created: string;
  updated: string;
  last_used: string;
  body: Buffer;
}

const columns =
  'id, tenant, service, owner_hash, project_id, kind, created, updated, last_used, body';

/** The same hash of tenant and user as the projects' owner. */
const hashOwner = (owner: MemoryOwner) =>
  hasher('content').update(`${owner.tenant}\u0000${owner.user}`).digest('hex');

/** One key per login and service: «Glem alt» erases it, so every row it sealed is unreadable. */
export const userMemoryScope = (service: string, ownerHash: string) =>
  `user-memory:${service}:${ownerHash}`;

const aad = (row: { tenant: string; id: string; kind: string }) =>
  `user-memory:${row.tenant}\u0000${row.id}\u0000${row.kind}`;

const emptyProfile = (): MemoryProfile => ({ about: {}, remember: false });

interface LearntBody {
  text: string;
  thread?: string;
  task?: string;
}

/** A login's memory in a service; every body sealed with the owner's key for that service. */
export class PostgresUserMemoryStore implements UserMemoryStore {
  constructor(
    private readonly pool: Pool,
    private readonly keys: ContentKeys,
    private readonly now: () => number = () => Date.now(),
  ) {}

  profile(owner: MemoryOwner) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const row = await this.#about(client, owner);
      return row ? this.#profileOf(client, row) : emptyProfile();
    });
  }

  saveProfile(owner: MemoryOwner, changes: Partial<MemoryProfile>) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const row = await this.#about(client, owner, true);
      const current = row ? await this.#profileOf(client, row) : emptyProfile();
      const next: MemoryProfile = {
        about: changes.about ?? current.about,
        remember: changes.remember ?? current.remember,
      };
      const at = this.now();
      const key = await this.#key(client, owner, true);
      const id = row?.id ?? nanoId();
      const body = seal(
        key,
        Buffer.from(JSON.stringify(next)),
        aad({ tenant: owner.tenant, id, kind: 'about' }),
      );
      await client.query(
        `insert into user_memory (id, tenant, service, owner_hash, kind, created, updated, last_used, body)
         values ($1, $2, $3, $4, 'about', $5, $5, $5, $6)
         on conflict (tenant, service, owner_hash) where kind = 'about'
         do update set id = excluded.id, updated = excluded.updated, body = excluded.body`,
        [id, owner.tenant, owner.service, hashOwner(owner), at, body],
      );
      return next;
    });
  }

  list(owner: MemoryOwner, filter: MemoryFilter = {}) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const params: unknown[] = [owner.tenant, owner.service, hashOwner(owner)];
      let project = '';
      if (filter.project === null) project = ' and project_id is null';
      else if (filter.project !== undefined) {
        params.push(filter.project);
        project = ' and project_id = $4';
      }
      const rows = await client.query<MemoryRow>(
        `select ${columns} from user_memory
         where tenant = $1 and service = $2 and owner_hash = $3 and kind = 'learnt'${project}
         order by created desc, id`,
        params,
      );
      const key = await this.#key(client, owner, false);
      return rows.rows.flatMap((row) => this.#memoryOf(key, row) ?? []);
    });
  }

  add(owner: MemoryOwner, input: NewUserMemory) {
    return withTenant(this.pool, owner.tenant, (client) => this.#insert(client, owner, input));
  }

  learn(owner: MemoryOwner, input: NewUserMemory) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const about = await this.#about(client, owner, true);
      if (!about || !(await this.#profileOf(client, about)).remember) return undefined;
      return this.#insert(client, owner, input);
    });
  }

  async #insert(client: PoolClient, owner: MemoryOwner, input: NewUserMemory): Promise<UserMemory> {
    const id = nanoId();
    const at = this.now();
    const key = await this.#key(client, owner, true);
    const body: LearntBody = {
      text: input.text,
      ...(input.thread ? { thread: input.thread } : {}),
      ...(input.task ? { task: input.task } : {}),
    };
    await client.query(
      `insert into user_memory (id, tenant, service, owner_hash, project_id, kind, created, updated, last_used, body)
         values ($1, $2, $3, $4, $5, 'learnt', $6, $6, $6, $7)`,
      [
        id,
        owner.tenant,
        owner.service,
        hashOwner(owner),
        input.project ?? null,
        at,
        seal(
          key,
          Buffer.from(JSON.stringify(body)),
          aad({ tenant: owner.tenant, id, kind: 'learnt' }),
        ),
      ],
    );
    const memory: UserMemory = {
      id,
      service: owner.service,
      ...body,
      ...(input.project ? { project: input.project } : {}),
      created: at,
      updated: at,
      lastUsed: at,
    };
    return memory;
  }

  update(owner: MemoryOwner, id: string, text: string) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const found = await client.query<MemoryRow>(
        `select ${columns} from user_memory
         where id = $1 and tenant = $2 and service = $3 and owner_hash = $4 and kind = 'learnt'
         for update`,
        [id, owner.tenant, owner.service, hashOwner(owner)],
      );
      const row = found.rows[0];
      const key = await this.#key(client, owner, false);
      const current = row && key ? this.#memoryOf(key, row) : undefined;
      if (!row || !key || !current) return undefined;
      const at = this.now();
      const body: LearntBody = {
        text,
        ...(current.thread ? { thread: current.thread } : {}),
        ...(current.task ? { task: current.task } : {}),
      };
      await client.query(
        'update user_memory set updated = $3, body = $4 where id = $1 and tenant = $2',
        [id, owner.tenant, at, seal(key, Buffer.from(JSON.stringify(body)), aad(row))],
      );
      return { ...current, text, updated: at };
    });
  }

  forget(owner: MemoryOwner, id: string) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const result = await client.query(
        `delete from user_memory
         where id = $1 and tenant = $2 and service = $3 and owner_hash = $4 and kind = 'learnt'`,
        [id, owner.tenant, owner.service, hashOwner(owner)],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  async clear(owner: MemoryOwner) {
    const hash = hashOwner(owner);
    const count = await withTenant(this.pool, owner.tenant, async (client) => {
      await this.#about(client, owner, true);
      const result = await client.query(
        `delete from user_memory where tenant = $1 and service = $2 and owner_hash = $3
         and kind = 'learnt'`,
        [owner.tenant, owner.service, hash],
      );
      await client.query(
        'delete from user_memory where tenant = $1 and service = $2 and owner_hash = $3',
        [owner.tenant, owner.service, hash],
      );
      return result.rowCount ?? 0;
    });
    await this.keys.erase(owner.tenant, userMemoryScope(owner.service, hash), 'erased');
    return count;
  }

  async used(owner: MemoryOwner, ids: readonly string[]) {
    if (ids.length === 0) return;
    await withTenant(this.pool, owner.tenant, (client) =>
      client.query(
        `update user_memory set last_used = $5
         where tenant = $1 and service = $2 and owner_hash = $3 and id = any($4)`,
        [owner.tenant, owner.service, hashOwner(owner), [...ids], this.now()],
      ),
    );
  }

  async clearService(tenant: string, service: string) {
    const { owners, count } = await withTenant(this.pool, tenant, async (client) => {
      const learnt = await client.query<{ n: number }>(
        `select count(*)::int as n from user_memory
         where tenant = $1 and service = $2 and kind = 'learnt'`,
        [tenant, service],
      );
      const deleted = await client.query<{ owner_hash: string }>(
        'delete from user_memory where tenant = $1 and service = $2 returning owner_hash',
        [tenant, service],
      );
      return {
        owners: [...new Set(deleted.rows.map((r) => r.owner_hash))],
        count: learnt.rows[0]?.n ?? 0,
      };
    });
    for (const hash of owners)
      await this.keys.erase(tenant, userMemoryScope(service, hash), 'erased');
    return count;
  }

  async clearUser(tenant: string, user: string) {
    const hash = hashOwner({ tenant, user, service: '' });
    const services = await withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ service: string }>(
        'select distinct service from user_memory where tenant = $1 and owner_hash = $2',
        [tenant, hash],
      );
      return rows.map((r) => r.service);
    });
    let cleared = 0;
    for (const service of services) cleared += await this.clear({ tenant, service, user });
    return cleared;
  }

  services() {
    return withPlatformAccess(this.pool, 'user memory retention', async (client) => {
      const rows = await client.query<{ tenant: string; service: string }>(
        'select tenant, service from platform_user_memory_services()',
      );
      return rows.rows;
    });
  }

  expire(tenant: string, service: string, before: number) {
    return withTenant(this.pool, tenant, async (client) => {
      const result = await client.query(
        `delete from user_memory
         where tenant = $1 and service = $2 and kind = 'learnt' and last_used < $3`,
        [tenant, service, before],
      );
      return result.rowCount ?? 0;
    });
  }

  async #key(client: PoolClient, owner: MemoryOwner, create: true): Promise<Buffer>;
  async #key(client: PoolClient, owner: MemoryOwner, create: false): Promise<Buffer | undefined>;
  async #key(client: PoolClient, owner: MemoryOwner, create: boolean) {
    const key = await this.keys.get(
      owner.tenant,
      userMemoryScope(owner.service, hashOwner(owner)),
      create,
      client,
    );
    if (create && !key) throw new Error('no content key');
    return key;
  }

  async #about(client: PoolClient, owner: MemoryOwner, lock = false) {
    const found = await client.query<MemoryRow>(
      `select ${columns} from user_memory
       where tenant = $1 and service = $2 and owner_hash = $3 and kind = 'about'${lock ? ' for update' : ''}`,
      [owner.tenant, owner.service, hashOwner(owner)],
    );
    return found.rows[0];
  }

  async #profileOf(client: PoolClient, row: MemoryRow): Promise<MemoryProfile> {
    const key = await this.keys.get(
      row.tenant,
      userMemoryScope(row.service, row.owner_hash),
      false,
      client,
    );
    if (!key) return emptyProfile();
    try {
      const body = JSON.parse(open(key, row.body, aad(row)).toString()) as Partial<MemoryProfile>;
      return { about: body.about ?? {}, remember: body.remember === true };
    } catch {
      return emptyProfile();
    }
  }

  #memoryOf(key: Buffer | undefined, row: MemoryRow): UserMemory | undefined {
    if (!key) return undefined;
    let body: LearntBody;
    try {
      body = JSON.parse(open(key, row.body, aad(row)).toString()) as LearntBody;
    } catch {
      return undefined;
    }
    return {
      id: row.id,
      service: row.service,
      text: body.text,
      ...(row.project_id ? { project: row.project_id } : {}),
      ...(body.thread ? { thread: body.thread } : {}),
      ...(body.task ? { task: body.task } : {}),
      created: Number(row.created),
      updated: Number(row.updated),
      lastUsed: Number(row.last_used),
    };
  }
}
