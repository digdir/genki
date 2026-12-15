import { hasher } from '@genai/crypto-policy/node';
import {
  nanoId,
  type NewUserProject,
  type Owner,
  type UserProject,
  type UserProjectStore,
} from '@genai/conversations';
import type { Pool, PoolClient } from 'pg';
import { open, seal } from './crypto.js';
import type { ContentKeys } from './keys.js';
import { withTenant } from './tenancy.js';

interface ProjectRow {
  id: string;
  tenant: string;
  created: string;
  updated: string;
  body: Buffer;
}

export const userProjectScope = (project: string) => `user-project:${project}`;

const hashOwner = (owner: Owner) =>
  hasher('content').update(`${owner.tenant}\u0000${owner.user}`).digest('hex');

const aad = (id: string) => `user-project:${id}`;

/** A login's own projects; the name and goal are sealed with a key per project, erased on delete. */
export class PostgresUserProjectStore implements UserProjectStore {
  constructor(
    private readonly pool: Pool,
    private readonly keys: ContentKeys,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async create(owner: Owner, input: NewUserProject): Promise<UserProject> {
    const id = nanoId();
    const at = this.now();
    await withTenant(this.pool, owner.tenant, async (client) => {
      const key = await this.#key(owner.tenant, id, client);
      await client.query(
        `insert into user_projects (id, tenant, owner_hash, created, updated, body)
         values ($1, $2, $3, $4, $4, $5)`,
        [id, owner.tenant, hashOwner(owner), at, this.#seal(key, id, input)],
      );
    });
    return { id, tenant: owner.tenant, owner: owner.user, ...input, created: at, updated: at };
  }

  async list(owner: Owner) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const rows = await client.query<ProjectRow>(
        `select id, tenant, created, updated, body from user_projects
         where tenant = $1 and owner_hash = $2 order by created desc, id`,
        [owner.tenant, hashOwner(owner)],
      );
      const found: UserProject[] = [];
      for (const row of rows.rows) found.push(await this.#decode(client, row, owner));
      return found;
    });
  }

  async get(owner: Owner, id: string) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const row = await this.#find(client, owner, id);
      return row && this.#decode(client, row, owner);
    });
  }

  async update(owner: Owner, id: string, changes: Partial<NewUserProject>) {
    return withTenant(this.pool, owner.tenant, async (client) => {
      const row = await this.#find(client, owner, id, true);
      if (!row) return undefined;
      const current = await this.#decode(client, row, owner);
      const next = { ...current, ...changes, updated: this.now() };
      const key = await this.#key(owner.tenant, id, client);
      await client.query(
        'update user_projects set updated = $3, body = $4 where id = $1 and tenant = $2',
        [id, owner.tenant, next.updated, this.#seal(key, id, next)],
      );
      return next;
    });
  }

  async delete(owner: Owner, id: string) {
    const deleted = await withTenant(this.pool, owner.tenant, async (client) => {
      const result = await client.query(
        'delete from user_projects where id = $1 and tenant = $2 and owner_hash = $3',
        [id, owner.tenant, hashOwner(owner)],
      );
      if ((result.rowCount ?? 0) === 0) return false;
      // A thread left in a deleted project goes back to «Tråder», whatever the caller did first.
      await client.query(
        'update conversations set project_id = null where tenant = $1 and project_id = $2',
        [owner.tenant, id],
      );
      return true;
    });
    if (deleted) await this.keys.erase(owner.tenant, userProjectScope(id));
    return deleted;
  }

  async #key(tenant: string, id: string, db: PoolClient) {
    const key = await this.keys.get(tenant, userProjectScope(id), true, db);
    if (!key) throw new Error('no content key');
    return key;
  }

  #seal(key: Buffer, id: string, input: NewUserProject) {
    return seal(key, Buffer.from(JSON.stringify({ name: input.name, goal: input.goal })), aad(id));
  }

  async #find(client: PoolClient, owner: Owner, id: string, lock = false) {
    const found = await client.query<ProjectRow>(
      `select id, tenant, created, updated, body from user_projects
       where id = $1 and tenant = $2 and owner_hash = $3${lock ? ' for update' : ''}`,
      [id, owner.tenant, hashOwner(owner)],
    );
    return found.rows[0];
  }

  async #decode(client: PoolClient, row: ProjectRow, owner: Owner): Promise<UserProject> {
    const key = await this.keys.get(row.tenant, userProjectScope(row.id), false, client);
    let body = { name: '', goal: '' };
    if (key)
      try {
        body = JSON.parse(open(key, row.body, aad(row.id)).toString()) as typeof body;
      } catch {
        body = { name: '', goal: '' };
      }
    return {
      id: row.id,
      tenant: row.tenant,
      owner: owner.user,
      name: body.name,
      goal: body.goal,
      created: Number(row.created),
      updated: Number(row.updated),
    };
  }
}
