import { InMemoryConfigEntryStore, appendVersion, type ConfigEntryStore } from '@genai/composition';
import { knowledgeCheckQueue, type Job, type JobData, type QueueDefinition } from '@genai/jobs';
import type { DatasetConfig } from '@genai/port-knowledge';
import {
  attachGeneration,
  knowledgeHeavyWork,
  migrateKnowledgeServer,
  openKnowledgePools,
  prepareGeneration,
  setUpKnowledgeServer,
} from '@genai/providers-pgvector';
import {
  createPool,
  migrate,
  PostgresKnowledgeOrphans,
  runtimeRole,
  workerRole,
} from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkWork, type HeavyDeps } from './heavy-work.js';
import { knownDatasets } from './knowledge-orphans.js';

const ORG = '991825827';

let container: StartedPostgreSqlContainer;
let admin: ReturnType<typeof createPool>;
let knowledgeServer: ReturnType<typeof openKnowledgePools>;
let platform: ReturnType<typeof createPool>;
/** The platform server as the worker and the API reach it: their roles, under row-level security. */
let asWorker: ReturnType<typeof createPool>;
let asApi: ReturnType<typeof createPool>;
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
  const as = (role: string) => {
    uri.searchParams.set('options', `-c role=${role}`);
    return createPool({ connectionString: uri.toString() });
  };
  asWorker = as(workerRole);
  asApi = as(runtimeRole);
}, 120_000);

afterAll(async () => {
  await asWorker?.end();
  await asApi?.end();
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

const night = new Date('2026-12-01T01:00:00Z');

/** A dataset on the knowledge server with one generation, documents and their chunks. */
const filled = async (id: string, generation: string, documents: string[]) => {
  await prepareGeneration(owner(), dataset(id), generation);
  await attachGeneration(owner(), dataset(id), generation);
  await admin.query(
    `insert into src_changes (dataset, last_change) values ($1, $2)
       on conflict (dataset) do nothing`,
    [id, documents.length],
  );
  for (const [n, doc] of documents.entries()) {
    await admin.query(
      `insert into src_documents (dataset, id, owners, record, metadata_hash, state, change, last_seen)
         values ($1, $2, '{filer}', '{}', 'h', 'stored', $3, '2026-11-20T08:30:00Z')`,
      [id, doc, n + 1],
    );
    await admin.query(
      `insert into kn_chunks (dataset, generation, id, doc_id, position, text, config)
         values ($1, $2, $3, $3, 0, 'Vedtak om tilskudd', 'norwegian'),
                ($1, $2, $3 || '-2', $3, 1, 'Begrunnelse for vedtaket', 'norwegian')`,
      [id, generation, doc],
    );
  }
};

const job = <T extends JobData>(queue: QueueDefinition<T>, data: T): Job<T> => ({
  id: crypto.randomUUID(),
  queue: queue.name,
  data,
  retryCount: 0,
  signal: new AbortController().signal,
});

/** The nightly check with the platform server's catalog entries and its finding list. */
const check = (store: ConfigEntryStore, catalog: DatasetConfig[], at: Date) => {
  const deps: HeavyDeps = {
    server: {
      ...knowledgeHeavyWork(owner()),
      toFreeze: async () => [],
      recall: async () => undefined,
    },
    queue: {
      send: async () => 'job',
      work: async () => async () => undefined,
      retime: async () => 0,
      schedule: async () => undefined,
    },
    window: () => '01:00-06:00',
    threshold: () => 100,
    datasets: () => catalog,
    now: () => at,
    orphans: {
      server: knowledgeHeavyWork(owner()),
      known: () => knownDatasets(store, catalog),
      store: new PostgresKnowledgeOrphans(asWorker),
    },
  };
  return checkWork(deps).handler(job(knowledgeCheckQueue, {}));
};

const kartverket = '974760673';
const change = { by: 'kari', reason: 'Datasettet ble satt opp for saksbehandlingen' };

describe('knowledge data without a catalog entry', () => {
  it('data for a dataset the catalog does not know is reported and kept', async () => {
    const store = new InMemoryConfigEntryStore();
    // A live dataset, a deleted one whose drop has not run, and one the catalog never had.
    await appendVersion(store, {
      kind: 'dataset',
      scope: ORG,
      id: `${ORG}/vedtak`,
      spec: { endpoint: 'knowledge-pg' },
      deleted: false,
      ...change,
    });
    for (const deleted of [false, true])
      await appendVersion(store, {
        kind: 'dataset',
        scope: kartverket,
        id: `${kartverket}/kart`,
        spec: { endpoint: 'knowledge-pg' },
        deleted,
        ...change,
      });
    await filled(`${ORG}/vedtak`, 'g-20261120-aaaaaa', ['a']);
    await filled(`${kartverket}/kart`, 'g-20261120-bbbbbb', ['b']);
    await filled(`${ORG}/gammel`, 'g-20261120-cccccc', ['c', 'd']);
    // A dataset in the catalog's seed, with no catalog entry.
    await filled('felles', 'g-20261120-dddddd', ['e']);

    await check(store, [dataset('felles', 'g-20261120-dddddd')], night);

    const orphans = new PostgresKnowledgeOrphans(asApi);
    expect(await orphans.list()).toEqual([
      {
        dataset: `${ORG}/gammel`,
        generations: ['g-20261120-cccccc'],
        documents: 2,
        chunks: 4,
        lastChange: expect.any(String),
        checkedAt: night.toISOString(),
      },
    ]);
    // Reported, never dropped: every record and chunk of it is still there.
    const left = await admin.query<{ n: string }>(
      `select (select count(*) from src_documents where dataset = $1)
            + (select count(*) from kn_chunks where dataset = $1) as n`,
      [`${ORG}/gammel`],
    );
    expect(Number(left.rows[0]?.n)).toBe(6);
    expect(
      (await admin.query(`select 1 from kn_generations where generation = 'g-20261120-cccccc'`))
        .rowCount,
    ).toBe(1);
  }, 60_000);

  it('a finding leaves the list when the next check no longer finds it', async () => {
    const store = new InMemoryConfigEntryStore();
    await filled(`${ORG}/rest`, 'g-20261121-eeeeee', ['f']);
    await check(store, [], night);
    expect((await new PostgresKnowledgeOrphans(asApi).list()).map((f) => f.dataset)).toContain(
      `${ORG}/rest`,
    );

    // The organisation registers the dataset again, and the next night's check no longer finds it.
    await appendVersion(store, {
      kind: 'dataset',
      scope: ORG,
      id: `${ORG}/rest`,
      spec: { endpoint: 'knowledge-pg' },
      deleted: false,
      ...change,
    });
    const nextNight = new Date('2026-12-02T01:00:00Z');
    await check(store, [], nextNight);

    const list = await new PostgresKnowledgeOrphans(asApi).list();
    expect(list.map((f) => f.dataset)).not.toContain(`${ORG}/rest`);
    expect(list.every((f) => f.checkedAt === nextNight.toISOString())).toBe(true);
  }, 60_000);
});
