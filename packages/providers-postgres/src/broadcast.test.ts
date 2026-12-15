import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresBroadcast } from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
const pools: pg.Pool[] = [];
const buses: PostgresBroadcast[] = [];

const busOn = async (options: { reconnectMs?: number } = {}) => {
  const pool = new pg.Pool({ connectionString: container.getConnectionUri() });
  pools.push(pool);
  const bus = new PostgresBroadcast(pool, options);
  buses.push(bus);
  await bus.start();
  return bus;
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
}, 120_000);

afterAll(async () => {
  await Promise.all(buses.map((b) => b.close()));
  await stopPostgres(container, pools);
});

describe('postgres broadcast', () => {
  it('delivers a message to every replica, the sender too, in the order it was sent', async () => {
    const a = await busOn();
    const b = await busOn();
    const onA: string[] = [];
    const onB: string[] = [];
    a.subscribe((text) => onA.push(text));
    b.subscribe((text) => onB.push(text));
    for (const n of [1, 2, 3]) await a.publish(`message ${n}`);
    await vi.waitFor(() => expect(onB).toHaveLength(3), { timeout: 3000 });
    expect(onB).toEqual(['message 1', 'message 2', 'message 3']);
    await vi.waitFor(() => expect(onA).toEqual(onB), { timeout: 3000 });
  });

  it('holds no connection of the pool until someone listens', async () => {
    const pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    pools.push(pool);
    const bus = new PostgresBroadcast(pool);
    buses.push(bus);
    await bus.publish('nobody listens');
    await vi.waitFor(() => expect(pool.totalCount - pool.idleCount).toBe(0));
    const heard: string[] = [];
    bus.subscribe((text) => heard.push(text));
    await vi.waitFor(() => expect(pool.totalCount - pool.idleCount).toBe(1), { timeout: 3000 });
    await vi.waitFor(
      async () => {
        await bus.publish('now someone does');
        expect(heard).toContain('now someone does');
      },
      { timeout: 3000, interval: 100 },
    );
  });

  it('refuses a message larger than a notification can carry', async () => {
    const a = await busOn();
    await expect(a.publish('x'.repeat(8000))).rejects.toThrow('too large');
  });

  it('listens again after the connection is lost and says so, so hubs catch up', async () => {
    const pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    pools.push(pool);
    const a = await busOn({ reconnectMs: 100 });
    const back = vi.fn();
    a.onReconnect(back);
    const heard: string[] = [];
    a.subscribe((text) => heard.push(text));
    await pool.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where query = 'listen genai_live'`,
    );
    await vi.waitFor(() => expect(back).toHaveBeenCalled(), { timeout: 5000 });
    await pool.query(`select pg_notify('genai_live', 'after')`);
    await vi.waitFor(() => expect(heard).toContain('after'), { timeout: 3000 });
  });
});
