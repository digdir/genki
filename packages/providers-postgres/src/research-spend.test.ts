import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresStores, LocalKeyWrapper } from './index.js';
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
const kari = JSON.stringify(['employee', 'test', 'kari']);

describe('research spend in Postgres', () => {
  it('adds up what a login spends on research per service and month', async () => {
    await stores.researchSpend.add(TENANT, 'ka', kari, '2026-12-01', 1_500_000);
    await stores.researchSpend.add(TENANT, 'ka', kari, '2026-12-01', 2_000_000);

    expect(await stores.researchSpend.spent(TENANT, 'ka', kari, '2026-12-01')).toBe(3_500_000);
    expect(await stores.researchSpend.spent(TENANT, 'ka', kari, '2027-01-01')).toBe(0);
    expect(await stores.researchSpend.spent(TENANT, 'kudos', kari, '2026-12-01')).toBe(0);
  });

  it("keeps one organisation's research spend apart from another's", async () => {
    await stores.researchSpend.add(TENANT, 'delt', kari, '2026-12-01', 1_000_000);
    await stores.researchSpend.add(OTHER, 'delt', kari, '2026-12-01', 9_000_000);
    expect(await stores.researchSpend.spent(TENANT, 'delt', kari, '2026-12-01')).toBe(1_000_000);
    expect(await stores.researchSpend.spent(OTHER, 'delt', kari, '2026-12-01')).toBe(9_000_000);
  });

  it('turns row-level security on for research_spend', async () => {
    const { rows } = await owner.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'research_spend'`,
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});
