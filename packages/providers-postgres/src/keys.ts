import { randomBytes } from 'node:crypto';
import type { ErasureReason } from '@genai/kernel';
import type { Pool, PoolClient } from 'pg';
import type { KeyWrapper } from './crypto.js';

const CACHE_MS = 30_000;

export class ContentKeys {
  readonly #cache = new Map<string, { key: Buffer; until: number }>();

  constructor(
    private readonly pool: Pool,
    private readonly wrapper: KeyWrapper,
  ) {}

  async get(
    tenant: string,
    scope: string,
    create: boolean,
    db: Pool | PoolClient = this.pool,
  ): Promise<Buffer | undefined> {
    const id = `${tenant}\u0000${scope}`;
    const cached = this.#cache.get(id);
    if (cached && cached.until > Date.now()) return cached.key;

    const inTransaction = db !== this.pool;
    if (create) {
      const wrapped = await this.wrapper.wrap(randomBytes(32), { tenant, scope });
      await db.query(
        'insert into content_keys (tenant, scope, wrapped) values ($1, $2, $3) on conflict do nothing',
        [tenant, scope, wrapped],
      );
    }
    const found = await db.query<{ wrapped: Buffer }>(
      'select wrapped from content_keys where tenant = $1 and scope = $2',
      [tenant, scope],
    );
    const row = found.rows[0];
    if (!row) return undefined;
    const key = await this.wrapper.unwrap(row.wrapped, { tenant, scope });
    // A key created in a transaction may still roll back, so only a committed one is cached.
    if (!(create && inTransaction)) this.#cache.set(id, { key, until: Date.now() + CACHE_MS });
    return key;
  }

  async erase(
    tenant: string,
    scope: string,
    reason: ErasureReason = 'conversation-deleted',
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query('delete from content_keys where tenant = $1 and scope = $2', [
        tenant,
        scope,
      ]);
      await client.query(
        `insert into erased_scopes (tenant, scope, reason) values ($1, $2, $3)
         on conflict (tenant, scope) do update set erased_at = now(), reason = excluded.reason`,
        [tenant, scope, reason],
      );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    this.#cache.delete(`${tenant}\u0000${scope}`);
  }
}
