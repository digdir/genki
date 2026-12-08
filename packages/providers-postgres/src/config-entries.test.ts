import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresConfigEntries } from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
const pools: pg.Pool[] = [];

const replica = () => {
  const pool = new pg.Pool({ connectionString: container.getConnectionUri() });
  pools.push(pool);
  return new PostgresConfigEntries(pool);
};

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
}, 120_000);

afterAll(async () => {
  await stopPostgres(container, pools);
});

describe('exclusive work on config entries', () => {
  it('work under one key waits for the same key on another replica', async () => {
    const first = replica();
    const second = replica();
    const held = gate();
    const entered = gate();
    const order: string[] = [];
    const a = first.exclusive('service:t/s', async () => {
      entered.open();
      await held.opened;
      order.push('publish');
    });
    await entered.opened;
    const b = second.exclusive('service:t/s', async () => {
      order.push('rollback');
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual([]);
    held.open();
    await Promise.all([a, b]);

    expect(order).toEqual(['publish', 'rollback']);
  });

  it('work under another key on another replica does not wait', async () => {
    const held = gate();
    const entered = gate();
    const a = replica().exclusive('service:t/s', async () => {
      entered.open();
      await held.opened;
    });
    await entered.opened;

    await expect(replica().exclusive('service:t/other', async () => 'done')).resolves.toBe('done');
    held.open();
    await a;
  });

  it('failed work releases the key for the next replica', async () => {
    await expect(
      replica().exclusive('service:t/failed', async () => {
        throw new Error('gate check failed');
      }),
    ).rejects.toThrow('gate check failed');

    await expect(replica().exclusive('service:t/failed', async () => 'next')).resolves.toBe('next');
  });
});
