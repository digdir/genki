import {
  CatalogRegistry,
  InMemoryConfigEntryStore,
  type CatalogSeed,
  type ConfigEntryStore,
} from '@genai/composition';
import { knowledgeDropQueue, type Job } from '@genai/jobs';
import type { DatasetConfig } from '@genai/port-knowledge';
import {
  attachGeneration,
  knowledgeHeavyWork,
  migrateKnowledgeServer,
  openKnowledgePools,
  partitionOf,
  prepareGeneration,
  setUpKnowledgeServer,
} from '@genai/providers-pgvector';
import { createPool, migrate, PostgresDatasetDrops } from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropWork } from './knowledge-drop.js';

const ORG = '991825827';

let container: StartedPostgreSqlContainer;
let admin: ReturnType<typeof createPool>;
let knowledgeServer: ReturnType<typeof openKnowledgePools>;
let platform: ReturnType<typeof createPool>;
const owner = () => knowledgeServer.pools.owner as ReturnType<typeof createPool>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  admin = createPool({ connectionString: container.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password 'login-pw'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  knowledgeServer = openKnowledgePools(
    {
      host: container.getHost(),
      port: container.getPort(),
      database: container.getDatabase(),
      user: 'knowledge_worker',
      password: 'login-pw',
    },
    'worker',
  );
  await migrateKnowledgeServer(owner());
  // The platform server, in its own database on the same container.
  await admin.query('create database platform');
  const uri = new URL(container.getConnectionUri());
  uri.pathname = '/platform';
  platform = createPool({ connectionString: uri.toString() });
  await migrate(platform);
}, 120_000);

afterAll(async () => {
  await platform?.end();
  await knowledgeServer?.close();
  await admin?.end();
  await stopPostgres(container);
});

const dataset = (id: string, generation?: string): DatasetConfig => ({
  id,
  filters: {},
  options: {},
  ...(generation ? { generation } : {}),
});

const now = () => new Date('2026-12-01T10:00:00Z');

const work = (
  catalog: DatasetConfig[],
  store: ConfigEntryStore = new InMemoryConfigEntryStore(),
  listingPages?: { dropDataset(scope: string, dataset: string): Promise<void> },
) => {
  const heavy = knowledgeHeavyWork(owner());
  return dropWork({
    datasets: () => catalog,
    server: heavy,
    catalog: async (scope, id) => (await store.history('dataset', scope, id)).at(-1),
    drops: new PostgresDatasetDrops(platform),
    ...(listingPages ? { listingPages } : {}),
    now,
  });
};

const seed: CatalogSeed = {
  models: { endpoints: {}, models: [] },
  knowledge: {
    endpoints: {
      'knowledge-pg': {
        engine: 'pgvector',
        options: { connection: 'knowledge' },
        sharing: { tenants: '*' },
      },
    },
    datasets: [],
  },
  rerank: { endpoints: {}, rerankers: [] },
};

/** The platform's catalog, as the API keeps it, with the finished drops on the platform server. */
const catalogOn = async (store: ConfigEntryStore) => {
  const registry = new CatalogRegistry({
    seed,
    store,
    checks: { models: () => [], knowledge: () => [], rerank: () => [] },
    apply: () => {},
    drops: new PostgresDatasetDrops(platform),
    now,
  });
  await registry.initialize();
  return registry;
};

const change = { by: 'kari', reason: 'Datasettet ble satt opp med feil modell' };
const publishDataset = (registry: CatalogRegistry, id: string) =>
  registry.publish({
    kind: 'dataset',
    scope: ORG,
    id,
    spec: { endpoint: 'knowledge-pg', residency: 'norway' },
    ...change,
  });

/** A dataset's records on the knowledge server, as runs and pushes leave them. */
const recordsOf = async (id: string, generation: string) => {
  await admin.query(`insert into src_changes (dataset, last_change) values ($1, 2)`, [id]);
  const { rows } = await admin.query<{ number: string }>(
    `insert into src_documents (dataset, id, owners, record, metadata_hash, state, change)
       values ($1, 'notat', '{filer}', '{}', 'h', 'stored', 1) returning number`,
    [id],
  );
  await admin.query(
    `insert into src_files (dataset, document, file, change) values ($1, 'notat', 'notat.pdf', 1)`,
    [id],
  );
  await admin.query(
    `insert into kn_applied (generation, dataset, id, change) values ($1, $2, 'notat', 1)`,
    [generation, id],
  );
  await admin.query(
    `insert into src_conversion_waits (key, dataset, record, generation, run, tenant)
       values ($1, $2, $3, $4, 'run-1', $5)`,
    [`convert-${id}`, id, rows[0]?.number, generation, ORG],
  );
  await admin.query(
    `insert into src_tombstones (dataset, id_hash, deleted_on) values ($1, 'abc123', '2026-11-30')`,
    [id],
  );
};

const recordTables = [
  'src_changes',
  'src_documents',
  'src_files',
  'kn_applied',
  'src_conversion_waits',
  'src_tombstones',
];

/** How many rows each record table holds for the dataset. */
const leftOf = async (id: string) =>
  Object.fromEntries(
    await Promise.all(
      recordTables.map(async (table) => {
        const { rows } = await admin.query<{ n: string }>(
          `select count(*) as n from ${table} where dataset = $1`,
          [id],
        );
        return [table, Number(rows[0]?.n)] as const;
      }),
    ),
  );

const partitionsOf = async (generation: string) =>
  (
    await admin.query<{ name: string }>(
      `select t as name from unnest($1::text[]) t where to_regclass(t) is not null`,
      [['kn_docs', 'kn_chunks', 'kn_phrases'].map((table) => partitionOf(table, generation))],
    )
  ).rows;

const dropRows = async (id: string) =>
  (
    await platform.query(
      `select scope, dataset, version, dropped_at from dataset_drops where dataset = $1`,
      [id],
    )
  ).rows;

const filledDataset = async (id: string, generation: string) => {
  await prepareGeneration(owner(), dataset(id), generation);
  await attachGeneration(owner(), dataset(id), generation);
  await recordsOf(id, generation);
};

const job = (data: Job<{ tenant: string; dataset: string; generation?: string }>['data']) =>
  ({
    id: crypto.randomUUID(),
    queue: knowledgeDropQueue.name,
    data,
    retryCount: 0,
    signal: new AbortController().signal,
  }) as Job<never>;

const exists = async (generation: string) =>
  (await admin.query(`select 1 from kn_generations where generation = $1`, [generation]))
    .rowCount === 1;

describe('knowledge.drop', () => {
  it("a cancelled switch's generation is dropped by a drop job", async () => {
    const id = `${ORG}/switched`;
    for (const generation of ['g-20261104-aaaaaa', 'g-20261104-bbbbbb'])
      await prepareGeneration(owner(), dataset(id), generation);
    await attachGeneration(owner(), dataset(id), 'g-20261104-bbbbbb');
    // The catalog still names the previous engine: neither generation is active.
    const handler = work([]).handler;
    await handler(job({ tenant: ORG, dataset: id, generation: 'g-20261104-aaaaaa' }));
    await handler(job({ tenant: ORG, dataset: id, generation: 'g-20261104-bbbbbb' }));
    expect(await exists('g-20261104-aaaaaa')).toBe(false);
    expect(await exists('g-20261104-bbbbbb')).toBe(false);
    const { rows } = await admin.query(
      `select relname from pg_class where relname like 'kn\\_%\\_g\\_%'`,
    );
    expect(rows).toEqual([]);
    // Run twice, it finds nothing left and ends.
    await handler(job({ tenant: ORG, dataset: id, generation: 'g-20261104-aaaaaa' }));
  }, 60_000);

  it('a drop job refuses a generation the catalog names as active', async () => {
    const id = `${ORG}/active`;
    await prepareGeneration(owner(), dataset(id), 'g-20261104-cccccc');
    const handler = work([dataset(id, 'g-20261104-cccccc')]).handler;
    await expect(
      handler(job({ tenant: ORG, dataset: id, generation: 'g-20261104-cccccc' })),
    ).rejects.toThrow(/active generation/);
    // Nor one that belongs to another dataset.
    await expect(
      work([]).handler(
        job({ tenant: ORG, dataset: `${ORG}/other`, generation: 'g-20261104-cccccc' }),
      ),
    ).rejects.toThrow(/belongs to/);
    expect(await exists('g-20261104-cccccc')).toBe(true);
  }, 60_000);

  it('deleting a dataset removes its records and partitions, and its id is refused until then', async () => {
    const store = new InMemoryConfigEntryStore();
    const registry = await catalogOn(store);
    const id = `${ORG}/arkiv`;
    const generation = 'g-20261201-aaaaaa';
    expect(await publishDataset(registry, 'arkiv')).toMatchObject({ ok: true });
    await filledDataset(id, generation);
    await filledDataset(`${ORG}/andre`, 'g-20261201-bbbbbb');
    expect(await partitionsOf(generation)).toHaveLength(3);
    expect(
      await registry.remove({ kind: 'dataset', scope: ORG, id: 'arkiv', ...change }),
    ).toMatchObject({ ok: true });

    const refused = await publishDataset(registry, 'arkiv');
    expect(refused).toMatchObject({ ok: false, conflict: true });
    expect(JSON.stringify(refused)).toContain('not dropped yet');

    await work([], store).handler(job({ tenant: ORG, dataset: id }));

    expect(await exists(generation)).toBe(false);
    expect(await partitionsOf(generation)).toEqual([]);
    expect(await leftOf(id)).toEqual(Object.fromEntries(recordTables.map((t) => [t, 0])));
    expect(await exists('g-20261201-bbbbbb')).toBe(true);
    expect(Object.values(await leftOf(`${ORG}/andre`))).toEqual(recordTables.map(() => 1));
    expect(await dropRows(id)).toEqual([
      { scope: ORG, dataset: id, version: 2, dropped_at: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(await publishDataset(registry, 'arkiv')).toMatchObject({ ok: true });
  }, 60_000);

  it('deletes kept pages when their dataset is dropped', async () => {
    const store = new InMemoryConfigEntryStore();
    const registry = await catalogOn(store);
    const id = `${ORG}/eu-sider`;
    expect(await publishDataset(registry, 'eu-sider')).toMatchObject({ ok: true });
    await filledDataset(id, 'g-20261201-dddddd');
    expect(
      await registry.remove({ kind: 'dataset', scope: ORG, id: 'eu-sider', ...change }),
    ).toMatchObject({ ok: true });
    const forgotten: [string, string][] = [];
    const listingPages = {
      dropDataset: async (scope: string, dataset: string) => {
        forgotten.push([scope, dataset]);
      },
    };

    await work([], store, listingPages).handler(job({ tenant: ORG, dataset: id }));

    expect(forgotten).toEqual([[ORG, id]]);
  }, 60_000);

  it('a drop refuses a dataset whose latest catalog version is not a deletion', async () => {
    const store = new InMemoryConfigEntryStore();
    const registry = await catalogOn(store);
    const id = `${ORG}/levende`;
    expect(await publishDataset(registry, 'levende')).toMatchObject({ ok: true });
    await filledDataset(id, 'g-20261201-cccccc');

    await expect(work([], store).handler(job({ tenant: ORG, dataset: id }))).rejects.toThrow(
      /not a deletion/,
    );
    // Nor one the catalog of the job's organisation does not know.
    await expect(
      work([], store).handler(job({ tenant: '999888777', dataset: id })),
    ).rejects.toThrow(/not a deletion/);

    expect(await exists('g-20261201-cccccc')).toBe(true);
    expect(Object.values(await leftOf(id))).toEqual(recordTables.map(() => 1));
    expect(await dropRows(id)).toEqual([]);
  }, 60_000);

  it("a drop removes the dataset's tombstones and leaves shared conversions", async () => {
    const store = new InMemoryConfigEntryStore();
    const registry = await catalogOn(store);
    const id = `${ORG}/rapporter`;
    expect(await publishDataset(registry, 'rapporter')).toMatchObject({ ok: true });
    await filledDataset(id, 'g-20261201-dddddd');
    const sha256 = 'a'.repeat(64);
    await admin.query(
      `insert into src_conversions (sha256, converter, version, settings_hash, derivation, derivation_version, pages)
         values ($1, 'docling', '2', 's', 'pages', 1, '{}')`,
      [sha256],
    );
    await registry.remove({ kind: 'dataset', scope: ORG, id: 'rapporter', ...change });

    await work([], store).handler(job({ tenant: ORG, dataset: id }));

    expect((await leftOf(id)).src_tombstones).toBe(0);
    const { rows } = await admin.query(`select 1 from src_conversions where sha256 = $1`, [sha256]);
    expect(rows).toHaveLength(1);
  }, 60_000);

  it('a handler run twice leaves the same result (knowledge.drop)', async () => {
    const store = new InMemoryConfigEntryStore();
    const registry = await catalogOn(store);
    const id = `${ORG}/to-ganger`;
    expect(await publishDataset(registry, 'to-ganger')).toMatchObject({ ok: true });
    await filledDataset(id, 'g-20261201-eeeeee');
    await registry.remove({ kind: 'dataset', scope: ORG, id: 'to-ganger', ...change });
    const handler = work([], store).handler;

    await handler(job({ tenant: ORG, dataset: id }));
    const first = { left: await leftOf(id), drops: await dropRows(id) };
    await handler(job({ tenant: ORG, dataset: id }));

    expect({ left: await leftOf(id), drops: await dropRows(id) }).toEqual(first);
    expect(first.drops).toHaveLength(1);
    expect(await exists('g-20261201-eeeeee')).toBe(false);
  }, 60_000);
});
