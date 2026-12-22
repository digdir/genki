import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  KnowledgeRouter,
  maxDocumentParts,
  maxDocumentPartsCharacters,
  tombstoneHash,
  type DatasetConfig,
  type IndexDocument,
  partReads,
  type ConversionPart,
  type ConversionUnit,
  type IndexWriter,
  type KnowledgeConnection,
} from '@genai/port-knowledge';
import { envSecrets } from '@genai/kernel';
import { knowledgeContract, knowledgeContractSubject } from '@genai/port-knowledge/contract';
import {
  fixtureFilters,
  fixtureVector,
  indexWriterContract,
  knowledgeAdapterContract,
  partsCases,
  partsDocuments,
  partsFiles,
  seedCorpus,
} from '@genai/port-knowledge/testing';
import { describeContract } from '@genai/plugins/testing';
import { stopPostgres } from '@genai/providers-postgres/testing';
import {
  addChunkColumns,
  migrateKnowledgeServer,
  openKnowledgePools,
  partitionOf,
  pgvectorEngine,
  setUpKnowledgeServer,
  type KnowledgePools,
  type PgvectorDatasetOptions,
  type QueryEmbedder,
} from './index.js';
import { knowledgeRoles } from './knowledge-setup.js';
import { filterRows, notReadyCode, readFunctions } from './read-functions.js';

type Dataset = DatasetConfig<PgvectorDatasetOptions>;

const signal = new AbortController().signal;
const endpoint = { options: { connection: 'knowledge' as const }, timeoutMs: 5000 };
const loginPassword = 'login-pw';

interface Server {
  container: StartedPostgreSqlContainer;
  admin: pg.Pool;
  source: { host: string; port: number; database: string; password: string };
}

const startServer = async (): Promise<Server> => {
  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  const admin = new pg.Pool({ connectionString: container.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password '${loginPassword}'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  return {
    container,
    admin,
    source: {
      host: container.getHost(),
      port: container.getPort(),
      database: container.getDatabase(),
      password: loginPassword,
    },
  };
};

let primary: Server;
let elsewhere: Server;
let worker: ReturnType<typeof openKnowledgePools>;
let api: ReturnType<typeof openKnowledgePools>;
let owner: pg.Pool;
const extraPools: pg.Pool[] = [];

const readerPool = (server: Server, extra = '') => {
  const pool = new pg.Pool({
    ...server.source,
    user: 'knowledge_api',
    options: `-c role=${knowledgeRoles.reader}${extra}`,
    connectionTimeoutMillis: 5000,
  });
  pool.on('connect', (client) => client.on('error', () => undefined));
  extraPools.push(pool);
  return pool;
};

const fixtureEmbedder = (dataset: DatasetConfig): QueryEmbedder => ({
  embed: async (texts) => texts.map((t) => fixtureVector(t, dataset.embedding?.dimensions ?? 0)),
});

const readEngine = (
  knowledge: KnowledgePools = api.pools,
  embedder: (dataset: DatasetConfig) => QueryEmbedder = fixtureEmbedder,
) => pgvectorEngine({ knowledge, embedder });

const writerEngine = () => pgvectorEngine({ knowledge: worker.pools });

const writer = () =>
  writerEngine().writer.connect(endpoint, { signal }) as IndexWriter<PgvectorDatasetOptions>;

const fill = async (d: Dataset, generation: string, docs: IndexDocument[]) => {
  const w = writer();
  await w.prepare(d, generation);
  for (const document of docs) await w.store(d, generation, document);
  await w.promote(d, generation);
};

const vector = (dimensions: number, seed: number) =>
  Array.from({ length: dimensions }, (_, i) => Math.sin(seed * 7 + i));

const doc = (
  id: string,
  dimensions: number,
  fields: Record<string, unknown> = {},
  text = `Lønn og tilskudd i rapport ${id}`,
): IndexDocument => ({
  id,
  title: `Rapport ${id}`,
  fields,
  chunks: [0, 1].map((position) => ({
    id: `${id}#${position}`,
    position,
    text: `${text}, del ${position}`,
    metadata: {},
    ...(dimensions ? { vector: vector(dimensions, position + id.length) } : {}),
  })),
  phrases: [],
});

const dataset = (id: string, dimensions: number, extra: Partial<Dataset> = {}): Dataset => ({
  id,
  filters: { type: 'multiselect', year: 'range' },
  valueTypes: { year: 'integer' },
  options: {},
  ...(dimensions ? { embedding: { model: 'fake/embed', dimensions } } : {}),
  ...extra,
});

const routed = (d: Dataset, generation: string): Dataset => ({
  ...d,
  generation,
  allowed: [d.id],
});

const connectionOf = (engine = readEngine(), timeoutMs = 5000) =>
  engine.adapter.connect({
    ...endpoint,
    timeoutMs,
  } as never) as KnowledgeConnection<PgvectorDatasetOptions>;

const asReader = async <T extends pg.QueryResultRow>(
  sql: string,
  values: unknown[],
  datasets?: string[],
  pool: pg.Pool = api.pools.reader as pg.Pool,
) => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (datasets)
      await client.query(`select set_config('app.datasets', $1, true)`, [JSON.stringify(datasets)]);
    return (await client.query<T>(sql, values)).rows;
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
};

const refusal = (run: () => Promise<unknown>) =>
  run().then(
    () => 'answered',
    (error: { code?: string }) => error.code ?? String(error),
  );

const kudos = dataset('digdir/kudos', 8);
const annet = dataset('digdir/annet', 8);
const kudosGeneration = 'g-20261102-kudos';
const annetGeneration = 'g-20261102-annet';

beforeAll(async () => {
  [primary, elsewhere] = await Promise.all([startServer(), startServer()]);
  const login = (server: Server, user: string) => ({ ...server.source, user });
  worker = openKnowledgePools(login(primary, 'knowledge_worker'), 'worker');
  api = openKnowledgePools(login(primary, 'knowledge_api'), 'api');
  owner = worker.pools.owner as pg.Pool;
  await migrateKnowledgeServer(owner);
  const elsewhereWorker = openKnowledgePools(login(elsewhere, 'knowledge_worker'), 'worker');
  await migrateKnowledgeServer(elsewhereWorker.pools.owner as pg.Pool);
  await elsewhereWorker.close();
  await fill(kudos, kudosGeneration, [doc('a', 8, { type: ['rapport'], year: 2024 }), doc('b', 8)]);
  await fill(annet, annetGeneration, [doc('hemmelig', 8)]);
}, 180_000);

afterAll(async () => {
  await Promise.all(extraPools.map((p) => p.end()));
  await worker?.close();
  await api?.close();
  await primary?.admin.end();
  await elsewhere?.admin.end();
  await stopPostgres(primary?.container);
  await stopPostgres(elsewhere?.container);
});

describe('read functions on the knowledge server', () => {
  it('the reader role cannot select from any knowledge table', async () => {
    const tables = [
      'kn_docs',
      'kn_chunks',
      'kn_phrases',
      'kn_generations',
      'knowledge_binding',
      partitionOf('kn_chunks', kudosGeneration),
      partitionOf('kn_docs', kudosGeneration),
    ];
    for (const table of tables)
      expect(
        await refusal(() => asReader(`select count(*) from ${table}`, [], [kudos.id])),
        table,
      ).toBe('42501');
    expect(
      await refusal(() =>
        asReader(
          `select kn_fetch_sql($1, $2, array['a#0'])`,
          [kudos.id, kudosGeneration],
          [kudos.id],
        ),
      ),
    ).toBe('42501');
  });

  it('each read function refuses a dataset outside `app.datasets`', async () => {
    const calls = [
      `select * from kn_generation($1, $2)`,
      `select * from kn_search($1, $2, 'chunks', 'text', 'lønn', null, null, '[]', 5, 50, 60)`,
      `select * from kn_fetch($1, $2, array['a#0'])`,
      `select * from kn_range($1, $2, 'a', 0, 1)`,
      `select * from kn_parts($1, $2, 'a', 'units', 1, 1000)`,
      `select * from kn_document_parts($1, $2, 'a', 1, 1, 0)`,
      `select * from kn_facets($1, $2, array['type'], '[]')`,
      `select * from kn_documents($1, $2, null, '[]', 10, 0)`,
      `select * from kn_resolve_citation($1, $2, array['a'], array['hash-a'])`,
    ];
    for (const sql of calls) {
      const args = [kudos.id, kudosGeneration];
      expect(await refusal(() => asReader(sql, args)), `${sql} unset`).toBe('42501');
      expect(await refusal(() => asReader(sql, args, [annet.id])), `${sql} other`).toBe('42501');
      expect(await refusal(() => asReader(sql, args, [kudos.id])), `${sql} allowed`).toBe(
        'answered',
      );
    }
  });

  it('a citation resolves only inside a dataset the caller may read', async () => {
    const sql = `select * from kn_resolve_citation($1, $2, array['hemmelig'], array['hash-h'])`;
    expect(await refusal(() => asReader(sql, [annet.id, annetGeneration], [kudos.id]))).toBe(
      '42501',
    );
    // The allowed dataset paired with another dataset's generation finds nothing of it.
    expect(await refusal(() => asReader(sql, [kudos.id, annetGeneration], [kudos.id]))).toBe(
      notReadyCode,
    );
  });

  it('a cited id resolves to its document in the generation, and an unknown id to unknown', async () => {
    expect(
      await asReader(
        `select cited, status, document, title, url, withdrawn_on
           from kn_resolve_citation($1, $2, array['a', 'finnes-ikke'], array['hash-a', 'hash-f'])`,
        [kudos.id, kudosGeneration],
        [kudos.id],
      ),
    ).toEqual([
      {
        cited: 'a',
        status: 'found',
        document: 'a',
        title: 'Rapport a',
        url: null,
        withdrawn_on: null,
      },
      {
        cited: 'finnes-ikke',
        status: 'unknown',
        document: null,
        title: null,
        url: null,
        withdrawn_on: null,
      },
    ]);
  });

  const cite = (ids: string[], dataset: Dataset = kudos, generation = kudosGeneration) =>
    asReader<Record<string, unknown>>(
      `select cited, status, document, title, url, withdrawn_on::text
         from kn_resolve_citation($1, $2, $3::text[], $4::text[])`,
      [dataset.id, generation, ids, ids.map((id) => tombstoneHash(dataset.id, id))],
      [dataset.id],
    );

  it("a withdrawn document's citation resolves to its tombstone", async () => {
    await owner.query(
      `insert into src_tombstones (dataset, id_hash, deleted_on) values ($1, $2, '2026-10-01')`,
      [kudos.id, tombstoneHash(kudos.id, 'trukket')],
    );
    expect(await cite(['trukket'])).toEqual([
      {
        cited: 'trukket',
        status: 'withdrawn',
        document: null,
        title: null,
        url: null,
        withdrawn_on: '2026-10-01',
      },
    ]);
  });

  it("every tombstone holds only the id's hash and the date, and a citation gets the same answer for both kinds", async () => {
    const { rows } = await owner.query<{ column_name: string }>(
      `select column_name from information_schema.columns
         where table_name = 'src_tombstones' order by column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(['dataset', 'deleted_on', 'id_hash']);
    // A source's delete and a withdrawal on request write the same plain row.
    for (const id of ['slettet-i-kilden', 'trukket-etter-krav'])
      await owner.query(
        `insert into src_tombstones (dataset, id_hash, deleted_on) values ($1, $2, '2026-10-02')`,
        [kudos.id, tombstoneHash(kudos.id, id)],
      );
    const [deleted, withdrawn] = await cite(['slettet-i-kilden', 'trukket-etter-krav']);
    expect(withdrawn).toEqual({ ...deleted, cited: 'trukket-etter-krav' });
    expect(deleted).toMatchObject({ status: 'withdrawn', withdrawn_on: '2026-10-02' });
  });

  it('an earlier id resolves to its document', async () => {
    await owner.query(
      `insert into src_documents (dataset, id, owners, record, metadata_hash, state, earlier_ids, change)
         values ($1, 'b', array['p1'], '{}', 'h', 'stored', array['b-gammel'], 1)`,
      [kudos.id],
    );
    expect(await cite(['b-gammel'])).toEqual([
      {
        cited: 'b-gammel',
        status: 'earlier',
        document: 'b',
        title: 'Rapport b',
        url: null,
        withdrawn_on: null,
      },
    ]);
  });

  it('the knowledge port resolves a citation to found, earlier or withdrawn through kn_resolve_citation', async () => {
    await owner.query(
      `insert into src_tombstones (dataset, id_hash, deleted_on) values ($1, $2, '2026-10-03')
         on conflict do nothing`,
      [kudos.id, tombstoneHash(kudos.id, 'borte')],
    );
    await owner.query(
      `insert into src_documents (dataset, id, owners, record, metadata_hash, state, earlier_ids, change)
         values ($1, 'a', array['p1'], '{}', 'h', 'stored', array['a-gammel'], 2)
         on conflict do nothing`,
      [kudos.id],
    );
    const router = new KnowledgeRouter({
      catalog: {
        endpoints: { knowledge: { engine: 'pgvector', options: { connection: 'knowledge' } } },
        datasets: [
          {
            id: kudos.id,
            endpoint: 'knowledge',
            residency: 'norway',
            filters: kudos.filters,
            valueTypes: kudos.valueTypes,
            options: {},
            generation: kudosGeneration,
          },
        ],
      },
      adapters: [readEngine().adapter],
      secrets: envSecrets({}),
    });
    const port = router.open(
      { kind: 'dataset', id: kudos.id },
      {
        tenant: '991825827',
        principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' },
        task: 't1',
        signal,
        meter: async () => undefined,
      },
    );
    expect(await port.resolveCitations?.(['a', 'a-gammel', 'borte', 'ingen'])).toEqual([
      { cited: 'a', status: 'found', document: 'a', title: 'Rapport a' },
      { cited: 'a-gammel', status: 'earlier', document: 'a', title: 'Rapport a' },
      { cited: 'borte', status: 'withdrawn', withdrawnOn: '2026-10-03' },
      { cited: 'ingen', status: 'unknown' },
    ]);
  });

  it('every read function returns the data version of the server that answered', async () => {
    const versioned = dataset('digdir/versjon', 8);
    const generation = 'g-20261103-versjon';
    const elsewhereWorker = openKnowledgePools(
      { ...elsewhere.source, user: 'knowledge_worker' },
      'worker',
    );
    try {
      const elsewhereWriter = pgvectorEngine({
        knowledge: elsewhereWorker.pools,
      }).writer.connect(endpoint, { signal }) as IndexWriter<PgvectorDatasetOptions>;
      const docs = [doc('v', 8, { type: ['rapport'] })];
      await fill(versioned, generation, docs);
      await elsewhereWriter.prepare(versioned, generation);
      for (const d of docs) await elsewhereWriter.store(versioned, generation, d);
      await elsewhereWriter.promote(versioned, generation);
    } finally {
      await elsewhereWorker.close();
    }
    await primary.admin.query(`update kn_generations set data_version = 7 where generation = $1`, [
      generation,
    ]);
    await elsewhere.admin.query(
      `update kn_generations set data_version = 9 where generation = $1`,
      [generation],
    );
    const calls = [
      `select data_version from kn_search($1, $2, 'chunks', 'text', 'lønn', null, null, '[]', 5, 50, 60)`,
      `select data_version from kn_fetch($1, $2, array['v#0'])`,
      `select data_version from kn_range($1, $2, 'v', 0, 1)`,
      `select data_version from kn_facets($1, $2, array['type'], '[]')`,
      `select data_version from kn_documents($1, $2, null, '[]', 10, 0)`,
      `select data_version from kn_document_parts($1, $2, 'v', 1, 1, 0)`,
      `select data_version from kn_resolve_citation($1, $2, array['v', 'ingen'], array['x', 'y'])`,
      `select (kn_generation($1, $2)->>'dataVersion')::bigint as data_version`,
    ];
    for (const [server, version] of [
      [primary, '7'],
      [elsewhere, '9'],
    ] as const) {
      const pool = readerPool(server);
      for (const sql of calls) {
        const rows = await asReader<{ data_version: string }>(
          sql,
          [versioned.id, generation],
          [versioned.id],
          pool,
        );
        expect(rows.length, sql).toBeGreaterThan(0);
        expect(new Set(rows.map((r) => r.data_version)), sql).toEqual(new Set([version]));
      }
    }

    const config = routed(versioned, generation);
    for (const [read, version] of [
      [readerPool(elsewhere), 9],
      [readerPool(primary), 7],
    ] as const) {
      const connection = connectionOf(readEngine({ read, reader: api.pools.reader as pg.Pool }));
      await connection.fetch(config, ['v#0'], signal);
      expect(await connection.served?.(config, signal)).toEqual({
        generation,
        dataVersion: version,
      });
    }
    // A read pool without the generation sends the read to the primary, whose version is recorded.
    const lacking = connectionOf(
      readEngine({ read: readerPool(elsewhere), reader: api.pools.reader as pg.Pool }),
    );
    const onPrimary = routed(kudos, kudosGeneration);
    await primary.admin.query(`update kn_generations set data_version = 5 where generation = $1`, [
      kudosGeneration,
    ]);
    await lacking.fetch(onPrimary, ['a#0'], signal);
    expect(await lacking.served?.(onPrimary, signal)).toEqual({
      generation: kudosGeneration,
      dataVersion: 5,
    });
    // An empty answer still reports the version of the server that gave it.
    const empty = connectionOf(
      readEngine({ read: readerPool(elsewhere), reader: api.pools.reader as pg.Pool }),
    );
    expect(await empty.fetch(config, ['finnes-ikke'], signal)).toEqual([]);
    expect(await empty.served?.(config, signal)).toEqual({ generation, dataVersion: 9 });
  });

  it('search reads through the read pool and writes nothing', async () => {
    // Sessions on this read pool cannot write, so a search that wrote would fail.
    const read = readerPool(primary, ' -c default_transaction_read_only=on');
    const reader = readerPool(primary);
    const primaryConnect = vi.spyOn(reader, 'connect');
    const connection = connectionOf(readEngine({ read, reader }));
    const [result] = await connection.search(
      routed(kudos, kudosGeneration),
      [{ query: 'tilskudd', profile: 'content' }],
      signal,
    );
    expect(result?.hits.length).toBeGreaterThan(0);
    expect(result?.warning).toBeUndefined();
    expect(primaryConnect).not.toHaveBeenCalled();
  });

  it('a search on a server that lacks its generation, or a replica that does not answer, goes to the primary', async () => {
    const lacking = readerPool(elsewhere);
    const silent = new pg.Pool({
      host: '127.0.0.1',
      port: 1,
      user: 'knowledge_api',
      password: loginPassword,
      connectionTimeoutMillis: 2000,
    });
    extraPools.push(silent);
    for (const read of [lacking, silent]) {
      const connection = connectionOf(readEngine({ read, reader: api.pools.reader as pg.Pool }));
      const [result] = await connection.search(
        routed(kudos, kudosGeneration),
        [{ query: 'tilskudd', profile: 'content' }],
        signal,
      );
      expect(result?.hits.map((h) => h.document)).toContain('a');
      expect(await connection.fetch(routed(kudos, kudosGeneration), ['a#0'], signal)).toHaveLength(
        1,
      );
    }
  });

  it('a read host that did not answer is skipped for a while, so each read does not wait for it again', async () => {
    const silent = new pg.Pool({
      host: '127.0.0.1',
      port: 1,
      user: 'knowledge_api',
      password: loginPassword,
      connectionTimeoutMillis: 2000,
    });
    extraPools.push(silent);
    const tried = vi.spyOn(silent, 'connect');
    const connection = connectionOf(
      readEngine({ read: silent, reader: api.pools.reader as pg.Pool }),
    );
    for (let i = 0; i < 3; i += 1)
      expect(await connection.fetch(routed(kudos, kudosGeneration), ['a#0'], signal)).toHaveLength(
        1,
      );
    expect(tried).toHaveBeenCalledTimes(1);
  });

  it('a refusal on the read pool reaches the caller as forbidden, as on the primary', async () => {
    // Without the reader role the login may execute no read function.
    const roleless = new pg.Pool({ ...primary.source, user: 'knowledge_api' });
    extraPools.push(roleless);
    for (const pools of [
      { read: roleless, reader: api.pools.reader as pg.Pool },
      { reader: roleless },
    ]) {
      const connection = connectionOf(readEngine(pools));
      await expect(
        connection.fetch(routed(kudos, kudosGeneration), ['a#0'], signal),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('a range filter on the knowledge server matches only a scalar value, never a list', async () => {
    const dated = dataset('digdir/datoer', 0, { filters: { dates: 'range', year: 'range' } });
    const generation = 'g-20261102-datoer';
    await fill(dated, generation, [
      doc('enkel', 0, { dates: '2002-01-10', year: 2002 }),
      doc('liste', 0, { dates: ['2002-01-05', '1990-01-01'], year: [2002, 1990] }),
    ]);
    const config = routed(dated, generation);
    const connection = connectionOf();
    for (const filters of [{ dates: { gte: '2002-01-01' } }, { year: { gte: 2000 } }]) {
      const page = await connection.documents?.(config, { filters }, signal);
      expect(page?.documents.map((d) => d.id)).toEqual(['enkel']);
    }
  });

  describe("a hit's page and file", () => {
    const paged = dataset('digdir/sider', 0);
    const generation = 'g-20261116-sider';
    const sha = (c: string) => c.repeat(64);
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const pagedDoc = (
      id: string,
      files: Record<string, unknown>[],
      chunk: Partial<IndexDocument['chunks'][number]>,
    ): IndexDocument => ({
      id,
      title: `Rapport ${id}`,
      fields: { files },
      chunks: [0, 1, 2].map((position) => ({
        id: `${id}#${position}`,
        position,
        text: `Kommunene rapporterer om tilskudd, del ${position}`,
        metadata: {},
        ...chunk,
        ...(chunk.pageFrom === undefined
          ? {}
          : { pageFrom: chunk.pageFrom + position, pageTo: (chunk.pageTo ?? 0) + position }),
      })),
      phrases: [],
    });
    const config = routed(paged, generation);

    beforeAll(async () => {
      await fill(paged, generation, [
        pagedDoc(
          'pdf',
          [
            { url: 'https://kudos.dfo.no/dokument/d1/filer/f0.pdf', sha256: sha('0') },
            { url: pdf, sha256: sha('a'), mimetype: 'application/pdf' },
          ],
          {
            pageFrom: 12,
            pageTo: 13,
            file: 'rapport.pdf',
            fileSha256: sha('a'),
            headingPath: ['3 Funn'],
          },
        ),
        pagedDoc('en-side', [{ url: 'https://example.org/en.pdf#x', sha256: sha('b') }], {
          pageFrom: 4,
          pageTo: 4,
          file: 'en.pdf',
          fileSha256: sha('b'),
        }),
        pagedDoc(
          'word',
          [
            {
              url: 'https://example.org/notat.docx',
              sha256: sha('c'),
              mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
          ],
          { pageFrom: 2, pageTo: 2, file: 'notat.docx', fileSha256: sha('c') },
        ),
        pagedDoc(
          'uten-adresse',
          [
            { url: null, sha256: sha('d') },
            { url: 'ftp://example.org/y.pdf', sha256: sha('e') },
          ],
          { pageFrom: 7, pageTo: 7, file: 'y.pdf', fileSha256: sha('e') },
        ),
        pagedDoc('kopi', [], { metadata: { page: 30, pageEnd: 31 } }),
      ]);
      // As a chunk written before the columns were: its page is in its metadata only.
      await primary.admin.query(
        `update kn_chunks set page_from = null, page_to = null where generation = $1 and doc_id = 'kopi'`,
        [generation],
      );
    });

    it("a search hit carries its chunk's page, page range, file and heading path", async () => {
      const [result] = await connectionOf().search(
        config,
        [{ query: 'tilskudd', profile: 'content' }],
        signal,
      );
      const hit = result?.hits.find((h) => h.id === 'pdf#0');
      expect(hit?.fields).toMatchObject({
        page: 12,
        pageEnd: 13,
        file: 'rapport.pdf',
        headingPath: ['3 Funn'],
      });
      const one = result?.hits.find((h) => h.id === 'en-side#0');
      expect(one?.fields).toMatchObject({ page: 4, file: 'en.pdf' });
      expect(one?.fields).not.toHaveProperty('pageEnd');
      expect(one?.fields).not.toHaveProperty('headingPath');
    });

    it('the chunks read around a hit carry their pages', async () => {
      const connection = connectionOf();
      const around = await connection.range?.(config, 'pdf', 0, 2, signal);
      expect(around?.map((h) => [h.id, h.fields.page, h.fields.pageEnd])).toEqual([
        ['pdf#0', 12, 13],
        ['pdf#1', 13, 14],
        ['pdf#2', 14, 15],
      ]);
      const [fetched] = await connection.fetch(config, ['pdf#1'], signal);
      expect(fetched?.fields).toMatchObject({ page: 13, pageEnd: 14, file: 'rapport.pdf' });
    });

    it('a chunk with its page only in metadata still carries it', async () => {
      const [hit] = await connectionOf().fetch(config, ['kopi#0'], signal);
      expect(hit?.fields).toMatchObject({ page: 30, pageEnd: 31 });
      expect(hit?.fields).not.toHaveProperty('file');
      expect(hit?.fields).not.toHaveProperty('fileUrl');
    });

    it("a hit's file address is the one its document's record names for the chunk's file", async () => {
      const [hit] = await connectionOf().fetch(config, ['pdf#0'], signal);
      expect(hit?.fields.fileUrl).toBe(pdf);
      // An address with a fragment of its own loses it, so `#page=N` can follow.
      const [one] = await connectionOf().fetch(config, ['en-side#0'], signal);
      expect(one?.fields.fileUrl).toBe('https://example.org/en.pdf');
      // No http(s) address for the chunk's file in the record: no link, whatever else it lists.
      const [none] = await connectionOf().fetch(config, ['uten-adresse#0'], signal);
      expect(none?.fields).toMatchObject({ page: 7, file: 'y.pdf' });
      expect(none?.fields).not.toHaveProperty('fileUrl');
    });

    it("a hit's page link is only for a PDF file, by its mimetype or a .pdf address", async () => {
      const [word] = await connectionOf().fetch(config, ['word#0'], signal);
      expect(word?.fields).toMatchObject({ page: 2, file: 'notat.docx' });
      expect(word?.fields).not.toHaveProperty('fileUrl');
    });

    it('a server whose read functions return no pages gets ones that do when it migrates', async () => {
      await owner.query(`drop function kn_fetch(text, text, text[])`);
      await owner.query(
        `create function kn_fetch(p_dataset text, p_generation text, p_ids text[])
           returns table (id text, text text, doc_id text, "position" integer, metadata jsonb, title text,
             url text, fields jsonb, score double precision, total integer, data_version bigint)
           language sql as $$ select null::text, null, null, null::int, null::jsonb, null, null,
             null::jsonb, null::float8, null::int, null::bigint where false $$`,
      );
      await migrateKnowledgeServer(owner);
      const [hit] = await connectionOf().fetch(config, ['pdf#0'], signal);
      expect(hit?.fields).toMatchObject({ page: 12, pageEnd: 13, fileUrl: pdf });
    });

    it("a server whose read functions return another hit shape gets this release's when it migrates", async () => {
      // As a later release would leave them, which a rollback to this one must replace.
      await owner.query(`drop function kn_fetch(text, text, text[])`);
      await owner.query(
        `create function kn_fetch(p_dataset text, p_generation text, p_ids text[])
           returns table (id text, text text, doc_id text, "position" integer, metadata jsonb, title text,
             url text, fields jsonb, page_from integer, page_to integer, file text, file_sha256 text,
             heading_path text[], page_label text, score double precision, total integer, data_version bigint)
           language plpgsql as $$ begin end $$`,
      );
      await migrateKnowledgeServer(owner);
      const [hit] = await connectionOf().fetch(config, ['pdf#0'], signal);
      expect(hit?.fields).toMatchObject({ page: 12, pageEnd: 13, fileUrl: pdf });
      // This release's own functions are kept as they are, not dropped on every start.
      const oids = async () =>
        (
          await owner.query<{ oid: string }>(
            `select p.oid::text from pg_proc p where p.proname in ('kn_search', 'kn_fetch', 'kn_range') order by 1`,
          )
        ).rows.map((r) => r.oid);
      const before = await oids();
      await migrateKnowledgeServer(owner);
      expect(await oids()).toEqual(before);
    });

    it('an API replica reading functions from before this change keeps the page metadata gives', async () => {
      // A deploy starts new API replicas before the worker migrates the knowledge server.
      try {
        await owner.query(`drop function if exists kn_fetch(text, text, text[])`);
        await owner.query(
          `create function kn_fetch(p_dataset text, p_generation text, p_ids text[])
             returns table (id text, text text, doc_id text, "position" integer, metadata jsonb, title text,
               url text, fields jsonb, score double precision, total integer, data_version bigint)
             language sql security definer set search_path = pg_catalog, public as $$
               select 'kopi#0', 'Tekst', 'kopi', 0, '{"page": 30, "pageEnd": 31}'::jsonb, 'Kopi',
                 null::text, '{}'::jsonb, null::float8, null::int, 1::bigint $$`,
        );
        await owner.query(
          `grant execute on function kn_fetch(text, text, text[]) to ${knowledgeRoles.reader}`,
        );
        const [hit] = await connectionOf().fetch(config, ['kopi#0'], signal);
        expect(hit?.fields).toMatchObject({ page: 30, pageEnd: 31 });
        expect(Object.keys(hit?.fields ?? {})).not.toContain('file');
      } finally {
        await migrateKnowledgeServer(owner);
      }
    });
  });

  it('a document listing past its last page still counts every document', async () => {
    const page = await connectionOf().documents?.(
      routed(kudos, kudosGeneration),
      { limit: 10, offset: 50 },
      signal,
    );
    expect(page).toEqual({ documents: [], found: 2 });
  });

  it('a document listing comes in the order of the ids, however the documents were stored', async () => {
    const shuffled = dataset('digdir/stokket', 8);
    await fill(
      shuffled,
      'g-20261211-stokket',
      ['m', 'c', 'x', 'a'].map((id) => doc(id, 8)),
    );

    const page = await connectionOf().documents?.(
      routed(shuffled, 'g-20261211-stokket'),
      { limit: 10 },
      signal,
    );

    expect(page?.documents.map((d) => d.id)).toEqual(['a', 'c', 'm', 'x']);
  });

  it('a dataset on the knowledge server says its document list can be searched, and searches it, as the dataset document routes ask', async () => {
    const router = new KnowledgeRouter({
      catalog: {
        endpoints: { knowledge: { engine: 'pgvector', options: { connection: 'knowledge' } } },
        datasets: [
          {
            id: kudos.id,
            endpoint: 'knowledge',
            residency: 'norway',
            filters: kudos.filters,
            valueTypes: kudos.valueTypes,
            options: {},
            generation: kudosGeneration,
          },
        ],
      },
      adapters: [readEngine().adapter],
      secrets: envSecrets({}),
    });
    const port = router.open(
      { kind: 'dataset', id: kudos.id },
      {
        tenant: '991825827',
        principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' },
        task: 't1',
        signal,
        meter: async () => undefined,
      },
    );

    expect(port.info().documentListing).toEqual({ query: true, sort: [] });
    expect(await port.documents?.({ query: 'rapport b', limit: 10 })).toMatchObject({
      documents: [{ id: 'b' }],
      found: 1,
    });
  });

  it("a document listing's query searches only the title and the dataset's declared filter fields", async () => {
    const typeOnly: Dataset = {
      ...routed(kudos, kudosGeneration),
      filters: { type: 'multiselect' },
    };
    const list = (query: string) =>
      connectionOf().documents?.(typeOnly, { query, limit: 10 }, signal);

    expect(await list('2024')).toEqual({ documents: [], found: 0 });
    expect((await list('RAPPORT'))?.found).toBe(2);
  });

  it("a document listing's query never matches the document id (doc_num), even where the dataset declares it as a filter and stores it", async () => {
    const numbered = dataset('digdir/nummerert', 8, {
      filters: { type: 'multiselect', doc_num: 'multiselect' },
    });
    await fill(numbered, 'g-20261211-nummerert', [
      { ...doc('4711', 8, { type: ['melding'], doc_num: '4711' }), title: 'Årsmelding' },
    ]);
    const list = (query: string) =>
      connectionOf().documents?.(
        routed(numbered, 'g-20261211-nummerert'),
        { query, limit: 10 },
        signal,
      );

    expect(await list('4711')).toEqual({ documents: [], found: 0 });
    expect((await list('melding'))?.documents.map((d) => d.id)).toEqual(['4711']);
  });

  it('a document listing with a query keeps the documents whose title or a field value holds it, ignoring case', async () => {
    const list = (query: string) =>
      connectionOf().documents?.(routed(kudos, kudosGeneration), { query, limit: 10 }, signal);

    const byTitle = await list('RAPPORT A');
    const byField = await list('2024');
    const byBoth = await list('rapport');

    expect(byTitle?.documents.map((d) => d.id)).toEqual(['a']);
    expect(byField?.documents.map((d) => d.id)).toEqual(['a']);
    expect([byTitle?.found, byField?.found, byBoth?.found]).toEqual([1, 1, 2]);
  });

  it("a document listing's query is plain text: a quote, % or _ matches only itself", async () => {
    const list = (query: string) =>
      connectionOf().documents?.(routed(kudos, kudosGeneration), { query, limit: 10 }, signal);

    for (const query of ["a' or 'x", '%', '_', 'rapport%'])
      expect(await list(query)).toEqual({ documents: [], found: 0 });
  });

  it('a generation the catalog names but no partition holds yet reads as empty on the primary', async () => {
    const prepared = 'g-20261102-ikke-klar';
    await writer().prepare(kudos, prepared);
    const connection = connectionOf();
    for (const generation of [prepared, 'g-20261102-finnes-ikke']) {
      const config = routed(kudos, generation);
      const [result] = await connection.search(
        config,
        [{ query: 'tilskudd', profile: 'content' }],
        signal,
      );
      expect(result?.hits).toEqual([]);
      expect(await connection.fetch(config, ['a#0'], signal)).toEqual([]);
      expect(await connection.range(config, 'a', 0, 5, signal)).toEqual([]);
      expect(await connection.facets(config, ['type'], {}, signal)).toEqual({ type: [] });
      expect(await connection.documents?.(config, {}, signal)).toEqual({ documents: [], found: 0 });
    }
  });

  it('a statement timeout on the read pool is not repeated on the primary', async () => {
    const read = readerPool(primary);
    const reader = readerPool(primary);
    const primaryConnect = vi.spyOn(reader, 'connect');
    const connection = connectionOf(readEngine({ read, reader }), 300);
    // Warm the recipe so the search itself is what waits.
    await connection.search(
      routed(kudos, kudosGeneration),
      [{ query: 'lønn', profile: 'content' }],
      signal,
    );
    const blocker = await owner.connect();
    try {
      await blocker.query('begin');
      await blocker.query(
        `lock table ${partitionOf('kn_chunks', kudosGeneration)} in access exclusive mode`,
      );
      await expect(
        connection.fetch(routed(kudos, kudosGeneration), ['a#0'], signal),
      ).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    expect(primaryConnect).not.toHaveBeenCalled();
  });

  it('a query is embedded with the model and parsed with the text configuration of the generation it reads', async () => {
    const built = dataset('digdir/oppskrift', 8, {
      embedding: { model: 'fake/gammel', dimensions: 8 },
      options: { textSearchConfig: 'simple' },
    });
    await fill(built, 'g-20261102-oppskrift', [doc('c', 8, {}, 'Tilskuddene ble fordelt')]);
    const models: (string | undefined)[] = [];
    const engine = readEngine(api.pools, (d) => ({
      embed: async (texts) => {
        models.push(d.embedding?.model);
        return texts.map((t) => fixtureVector(t, d.embedding?.dimensions ?? 0));
      },
    }));
    const catalog: Dataset = routed(
      {
        ...built,
        embedding: { model: 'fake/ny', dimensions: 8 },
        options: {
          textSearchConfig: 'norwegian',
          profiles: {
            ord: { target: 'chunks', mode: 'text' },
            mening: { target: 'chunks', mode: 'vector' },
          },
        },
      },
      'g-20261102-oppskrift',
    );
    const [words, meaning] = await connectionOf(engine).search(
      catalog,
      [
        { query: 'tilskuddene', profile: 'ord' },
        { query: 'tilskuddene', profile: 'mening' },
      ],
      signal,
    );
    // Norwegian stems the query to `tilskudd`; the generation was parsed with `simple`.
    expect(words?.hits.map((h) => h.document)).toEqual(['c', 'c']);
    expect(meaning?.warning).toBeUndefined();
    expect(meaning?.hits.length).toBeGreaterThan(0);
    expect(models).toEqual(['fake/gammel']);
  });

  it("vector search uses the partition's HNSW index for two dimension sizes, keyword search its GIN index, and a filter on a declared field its partition's filter index, for the SQL the read functions run", async () => {
    const small = dataset('digdir/plan-liten', 1536, {
      filters: { type: 'multiselect', year: 'range', date: 'range' },
    });
    const large = dataset('digdir/plan-stor', 3072);
    await fill(small, 'g-20261102-plan-1', [doc('p', 1536, { type: ['rapport'], year: 2024 })]);
    await fill(large, 'g-20261102-plan-2', [doc('q', 3072, { type: ['evaluering'], year: 2021 })]);
    const statement = async (
      d: Dataset,
      generation: string,
      target: string,
      mode: string,
      query: string,
      filters: unknown[] = [],
    ) => {
      const dims = d.embedding?.dimensions ?? 0;
      const { rows } = await owner.query<{ sql: string }>(
        `select kn_search_sql($1, $2, $3, $4, $5, $6::halfvec, null, $7::jsonb, 5, 50, 60) as sql`,
        [
          d.id,
          generation,
          target,
          mode,
          query,
          mode === 'text' ? null : JSON.stringify(vector(dims, 3)),
          JSON.stringify(filters),
        ],
      );
      return rows[0]?.sql ?? '';
    };
    const plan = async (sql: string, { ordered = false } = {}) => {
      const client = await owner.connect();
      try {
        await client.query('begin');
        await client.query('set local enable_seqscan = off');
        if (ordered) await client.query('set local enable_sort = off');
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`explain ${sql}`);
        return rows.map((r) => r['QUERY PLAN']).join('\n');
      } finally {
        await client.query('rollback');
        client.release();
      }
    };

    for (const [d, generation] of [
      [small, 'g-20261102-plan-1'],
      [large, 'g-20261102-plan-2'],
    ] as const) {
      const chunks = partitionOf('kn_chunks', generation);
      expect(
        await plan(await statement(d, generation, 'chunks', 'vector', 'lønn'), { ordered: true }),
      ).toContain(`Index Scan using ${chunks}_vec on ${chunks}`);
    }

    const chunks = partitionOf('kn_chunks', 'g-20261102-plan-1');
    const docs = partitionOf('kn_docs', 'g-20261102-plan-1');
    await owner.query(
      `insert into ${docs} (dataset, generation, id, fields, config)
         select 'digdir/plan-liten', 'g-20261102-plan-1', 'bulk-' || n,
           jsonb_build_object('type', jsonb_build_array('notat'), 'year', 1990 + n % 20,
             'date', (date '2000-01-01' + n)::text), 'norwegian'
         from generate_series(1, 1000) n`,
    );
    await owner.query(
      `insert into ${chunks} (dataset, generation, id, doc_id, position, text, config)
         select 'digdir/plan-liten', 'g-20261102-plan-1', 'bulk-' || n, 'bulk-' || n, 0, 'budsjett ' || n, 'norwegian'
         from generate_series(1, 1000) n`,
    );
    await owner.query(`analyze ${docs}`);
    await owner.query(`analyze ${chunks}`);
    expect(
      await plan(await statement(small, 'g-20261102-plan-1', 'chunks', 'text', 'tilskudd')),
    ).toMatch(new RegExp(`Bitmap Index Scan on ${chunks}_tsv`));
    expect(
      await plan(
        await statement(small, 'g-20261102-plan-1', 'docs', 'text', '*', [
          { field: 'type', op: 'in', values: ['rapport'] },
        ]),
      ),
    ).toMatch(new RegExp(`Bitmap Index Scan on ${docs}_fields`));
    expect(
      await plan(
        await statement(small, 'g-20261102-plan-1', 'docs', 'text', '*', [
          { field: 'year', op: 'int', gte: 2020, lte: 2024 },
        ]),
      ),
    ).toMatch(new RegExp(`(Index Scan using|Bitmap Index Scan on) ${docs}_r_\\w+`));
    const dates = filterRows(small, { date: { gte: '2002-01-01', lte: '2002-02-01' } });
    expect(dates).toEqual([{ field: 'date', op: 'str', gte: '2002-01-01', lte: '2002-02-01' }]);
    expect(
      await plan(await statement(small, 'g-20261102-plan-1', 'docs', 'text', '*', dates)),
    ).toMatch(new RegExp(`(Index Scan using|Bitmap Index Scan on) ${docs}_r_\\w+`));
  });
});

describe('text search on the knowledge server', () => {
  const words = dataset('digdir/ord', 8, {
    options: {
      profiles: {
        content: { target: 'chunks', mode: 'hybrid' },
        mening: { target: 'chunks', mode: 'vector' },
        ord: { target: 'chunks', mode: 'text' },
        metadata: { target: 'docs', mode: 'text' },
      },
    },
  });
  const wordsGeneration = 'g-20261117-ord';
  const page = (id: string, title: string, text: string): IndexDocument => ({
    id,
    title,
    fields: {},
    chunks: [{ id: `${id}-0`, position: 0, text, metadata: {}, vector: fixtureVector(text, 8) }],
    phrases: [],
  });
  const at = routed(words, wordsGeneration);
  /** The rows the read function returns for the text half of a hybrid search: the profile without its vector. */
  const textHalf = async (query: string) =>
    (
      await asReader<{ doc_id: string }>(
        `select doc_id from kn_search($1, $2, 'chunks', 'hybrid', $3, null, null, '[]', 10, 50, 60)`,
        [words.id, wordsGeneration, query],
        [words.id],
      )
    ).map((r) => r.doc_id);

  beforeAll(async () => {
    await fill(words, wordsGeneration, [
      page(
        'alle',
        'Kvinners lønn i Helsedirektoratet',
        'Kvinners lønn i Helsedirektoratet var 826 000 i 2023',
      ),
      page('noen', 'Lønn i Helsedirektoratet', 'Lønn for menn i Helsedirektoratet'),
      page('rekke', 'Lønn i Statens vegvesen', 'Lønn som kvinner fikk i vegvesenet'),
    ]);
  });

  it('a text search whose words all appear in a chunk ranks only the chunks that hold all of them', async () => {
    expect(await textHalf('kvinners lønn Helsedirektoratet')).toEqual(['alle']);
    expect(await textHalf('lønn Helsedirektoratet')).toEqual(
      expect.arrayContaining(['alle', 'noen']),
    );
    expect(await textHalf('lønn Helsedirektoratet')).toHaveLength(2);
  });

  it('a quoted phrase in a text search matches only the words in that order', async () => {
    expect((await textHalf('kvinners lønn')).sort()).toEqual(['alle', 'rekke']);
    expect(await textHalf('"kvinners lønn"')).toEqual(['alle']);
  });

  it('a hybrid search with a word no chunk holds returns the vector hits and no partial word matches', async () => {
    const query = 'kvinners lønn tjente';
    const [hybrid, meaning] = await connectionOf().search(
      at,
      [
        { query, profile: 'content' },
        { query, profile: 'mening' },
      ],
      signal,
    );
    expect(hybrid?.warning).toBeUndefined();
    expect(hybrid?.hits.map((h) => h.id)).toEqual(meaning?.hits.map((h) => h.id));
    // Each hit scores from the vector list alone: 1 / (60 + its rank there).
    expect(hybrid?.hits.map((h) => h.score)).toEqual(meaning?.hits.map((_, i) => 1 / (60 + i + 1)));
  });

  it('a text-only search that finds too few documents with all its words adds those with some of them, after', async () => {
    const [both] = await connectionOf().search(
      at,
      [{ query: 'kvinners lønn Helsedirektoratet', profile: 'metadata' }],
      signal,
    );
    // Documents are searched by title: `alle` holds every word, the others some.
    expect(both?.hits.map((h) => h.document)).toEqual(['alle', 'noen', 'rekke']);
    expect(both?.hits[0]?.score).toBeGreaterThanOrEqual(1);
    expect(both?.hits.slice(1).every((h) => h.score < 1)).toBe(true);
    const [missing] = await connectionOf().search(
      at,
      [{ query: 'lønn Helsedirektoratet tjente', profile: 'metadata' }],
      signal,
    );
    expect(missing?.hits.map((h) => h.document).sort()).toEqual(['alle', 'noen', 'rekke']);
  });

  it('a text-only search that excludes a word never returns a chunk holding it', async () => {
    const [result] = await connectionOf().search(
      at,
      [{ query: 'lønn -menn', profile: 'ord' }],
      signal,
    );
    expect(result?.hits.map((h) => h.document).sort()).toEqual(['alle', 'rekke']);
  });

  it('a hybrid search whose query cannot be embedded searches text as a text profile does, with a warning', async () => {
    const unembedded = readEngine(api.pools, () => ({
      embed: async () => {
        throw new Error('the embedding service is down');
      },
    }));
    const [result] = await connectionOf(unembedded).search(
      at,
      [{ query: 'kvinners lønn tjente', profile: 'content' }],
      signal,
    );
    expect(result?.warning).toMatch(/^vector search is unavailable/);
    expect(result?.hits.map((h) => h.document).sort()).toEqual(['alle', 'noen', 'rekke']);
    expect(result?.hits.every((h) => h.score < 1)).toBe(true);
  });

  describe('with more matches than the cap', () => {
    const bulkGeneration = 'g-20261117-bulk';
    const bulk = dataset('digdir/bulk', 8, {
      options: {
        profiles: {
          content: { target: 'chunks', mode: 'hybrid' },
          ord: { target: 'chunks', mode: 'text' },
          mening: { target: 'chunks', mode: 'vector' },
        },
      },
    });

    beforeAll(async () => {
      await fill(bulk, bulkGeneration, [
        page('budsjett', 'Budsjett', 'Budsjett for tilskudd i 2024'),
        page('lonn', 'Lønn', 'Lønn og tilskudd i 2024'),
      ]);
      const docs = partitionOf('kn_docs', bulkGeneration);
      const chunks = partitionOf('kn_chunks', bulkGeneration);
      await owner.query(
        `insert into ${docs} (dataset, generation, id, title, fields, config)
           select 'digdir/bulk', $1, 'mange-' || n, 'Budsjett ' || n, '{}', 'norwegian'
           from generate_series(1, 6000) n`,
        [bulkGeneration],
      );
      await owner.query(
        `insert into ${chunks} (dataset, generation, id, doc_id, position, text, config)
           select 'digdir/bulk', $1, 'mange-' || n, 'mange-' || n, 0, 'budsjett og regnskap ' || n, 'norwegian'
           from generate_series(1, 6000) n`,
        [bulkGeneration],
      );
      // Two words in half the chunks each, never in the same one.
      await owner.query(
        `insert into ${chunks} (dataset, generation, id, doc_id, position, text, config)
           select 'digdir/bulk', $1, 'hver-' || n, 'mange-' || (n % 6000 + 1), n,
             case when n % 2 = 0 then 'havneavgift ' else 'kystverket ' end || n, 'norwegian'
           from generate_series(1, 100000) n`,
        [bulkGeneration],
      );
      await owner.query(`analyze ${docs}`);
      await owner.query(`analyze ${chunks}`);
    }, 60_000);

    const statementFor = async (target: string, mode: string, query: string) => {
      const { rows } = await owner.query<{ sql: string }>(
        `select kn_search_sql($1, $2, $3, $4, $5, null, null, '[]', 10, 50, 60) as sql`,
        [bulk.id, bulkGeneration, target, mode, query],
      );
      return rows[0]?.sql ?? '';
    };

    it('a text search ranks at most 5,000 of the chunks it matches', async () => {
      const rankedRows = async (target: string, mode: string, query: string) => {
        const sql = await statementFor(target, mode, query);
        const { rows: plan } = await owner.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
          `explain (analyze, format json) ${sql}`,
        );
        const read: number[] = [];
        const walk = (node: PlanNode) => {
          // The rows going into the aggregate or sort where ts_rank_cd ranks the matches.
          if (/Aggregate|Sort/.test(node['Node Type']))
            read.push(node.Plans?.[0]?.['Actual Rows'] ?? 0);
          node.Plans?.forEach(walk);
        };
        const [explained] = plan;
        if (explained) walk(explained['QUERY PLAN'][0].Plan);
        return read;
      };
      // All words, as a hybrid search's text half runs it, the fallback to some of them, and documents.
      for (const [target, mode, query] of [
        ['chunks', 'hybrid', 'budsjett regnskap'],
        ['chunks', 'text', 'budsjett tjente'],
        ['docs', 'text', 'budsjett'],
      ] as const) {
        const read = await rankedRows(target, mode, query);
        expect(read.length).toBeGreaterThan(0);
        expect(Math.max(...read)).toBeLessThanOrEqual(5000);
      }
    });

    it('a text search for words common apart but never together reads a small part of the partition', async () => {
      const chunks = partitionOf('kn_chunks', bulkGeneration);
      for (const mode of ['hybrid', 'text']) {
        const { rows } = await owner.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
          `explain (analyze, format json) ${await statementFor('chunks', mode, 'havneavgift kystverket')}`,
        );
        let read = 0;
        const walk = (node: PlanNode) => {
          if (node['Relation Name'] === chunks)
            read +=
              (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * node['Actual Loops'];
          node.Plans?.forEach(walk);
        };
        const [explained] = rows;
        if (explained) walk(explained['QUERY PLAN'][0].Plan);
        // The partition holds 106,002 chunks; the some-words fallback reads until it has 5,000.
        expect(read).toBeLessThan(15_000);
      }
    });

    it("a metadata search finds each document's best chunk among that document's chunks, never through the chunks' word index", async () => {
      // In test the planner ANDed each document's 64 chunks with 479,201 word-index entries, for 50 documents: 5.5 s (issue 982).
      const chunks = partitionOf('kn_chunks', bulkGeneration);
      const sql = await statementFor('docs', 'text', 'budsjett havneavgift kystverket');
      const client = await owner.connect();
      try {
        await client.query('begin');
        // With the document index gone, the word index is the cheapest way to a chunk the query could take.
        await client.query('drop index kn_chunks_doc');
        await client.query('set local enable_seqscan = off');
        const { rows } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
          `explain (format json) ${sql}`,
        );
        const indexes = new Set<string>();
        const walk = (node: PlanNode & { 'Index Name'?: string }) => {
          if (node['Index Name']) indexes.add(node['Index Name']);
          node.Plans?.forEach(walk);
        };
        walk(rows[0]?.['QUERY PLAN'][0].Plan as PlanNode);
        expect(indexes).not.toContain(`${chunks}_tsv`);
      } finally {
        await client.query('rollback');
        client.release();
      }
    });

    it('a hybrid search whose text half runs past its limit returns the vector hits with a warning', async () => {
      const slow = pgvectorEngine({
        knowledge: api.pools,
        embedder: fixtureEmbedder,
        textSearchMs: 1,
      });
      const connection = connectionOf(slow);
      const [hybrid, meaning] = await connection.search(
        routed(bulk, bulkGeneration),
        [
          { query: 'budsjett regnskap', profile: 'content' },
          { query: 'budsjett regnskap', profile: 'mening' },
        ],
        signal,
      );
      expect(hybrid?.warning).toMatch(
        /^text search took longer than .* s; these hits come from vector search only$/,
      );
      expect(hybrid?.hits.map((h) => h.id)).toEqual(meaning?.hits.map((h) => h.id));
      expect(hybrid?.hits.length).toBeGreaterThan(0);
    });
  });

  it('a hybrid search whose vector half fails returns the text hits with a warning', async () => {
    const broken = readEngine(api.pools, () => ({
      embed: async (texts) => texts.map(() => Array.from({ length: 8 }, () => Number.NaN)),
    }));
    const [hybrid] = await connectionOf(broken).search(
      at,
      [{ query: 'kvinners lønn Helsedirektoratet', profile: 'content' }],
      signal,
    );
    expect(hybrid?.warning).toMatch(
      /^vector search failed: .*; these hits come from text search only$/,
    );
    expect(hybrid?.hits.map((h) => h.document)).toEqual(['alle']);
  });

  it('a hybrid search ranks its hits by RRF of the text and vector ranks', async () => {
    const query = 'lønn i Helsedirektoratet';
    const [hybrid] = await connectionOf().search(at, [{ query, profile: 'content' }], signal);
    // The same search as one statement, merged by the read function's SQL.
    const sql = await asReader<{ id: string; score: number }>(
      `select id, score from kn_search($1, $2, 'chunks', 'hybrid', $3, $4::halfvec, null, '[]', 10, 50, 60)`,
      [words.id, wordsGeneration, query, JSON.stringify(fixtureVector(query, 8))],
      [words.id],
    );
    expect(hybrid?.hits.length).toBe(3);
    expect(hybrid?.hits.map((h) => h.id)).toEqual(sql.map((r) => r.id));
    hybrid?.hits.forEach((h, i) => expect(h.score).toBeCloseTo(sql[i]?.score ?? Number.NaN, 12));
  });

  it('a search batch embeds a query once, however many of its searches ask for it', async () => {
    const sent: string[][] = [];
    const counting = readEngine(api.pools, (dataset) => ({
      embed: async (texts) => {
        sent.push(texts);
        return fixtureEmbedder(dataset).embed(texts);
      },
    }));
    const query = 'lønn i Helsedirektoratet';
    const [first, second] = await connectionOf(counting).search(
      at,
      [
        { query, profile: 'content' },
        { query, profile: 'content' },
      ],
      signal,
    );
    expect(sent).toEqual([[query]]);
    expect(second?.hits.map((h) => h.id)).toEqual(first?.hits.map((h) => h.id));
    expect(first?.hits.length).toBeGreaterThan(0);
  });
});

describe('a metadata hit on the knowledge server', () => {
  const reports = dataset('digdir/arsrapporter', 0, {
    options: { profiles: { metadata: { target: 'docs', mode: 'text' } } },
  });
  const earlier = 'g-20261119-meta-1';
  const current = 'g-20261119-meta-2';
  /** A report whose first pages hold its title, and whose body pages hold what is asked about. */
  const report = (id: string, title: string, pages: string[]): IndexDocument => ({
    id,
    title,
    fields: {},
    chunks: pages.map((text, position) => ({
      id: `${id}-${position}`,
      position,
      text,
      metadata: {},
    })),
    phrases: [],
  });
  const reportsOf = () => [
    report('toll', 'Årsrapport Tolletaten 2025', [
      'Årsrapport Tolletaten 2025',
      'Innhold: Leders beretning. Tolletaten i 2025. Regnskap',
      'Tolletaten 2025: tall for 2025, 2025 og 2025 i Tolletaten',
      'I 2025 ble omorganiseringen av Tolletaten fullført',
      'Read this or that, or else, or not',
    ]),
    report('leer', 'Tolletaten omorganisering', []),
    report(
      'lang',
      'Årsrapport Langtidsplan 2025',
      Array.from({ length: 60 }, (_, n) => `Side ${n} om planen`),
    ),
  ];
  const search = async (query: string) => {
    const [result] = await connectionOf().search(
      routed(reports, current),
      [{ query, profile: 'metadata' }],
      signal,
    );
    return result?.hits ?? [];
  };
  const hitOf = async (query: string) =>
    (await search(query)).find((h) => h.document === 'toll')?.id;

  beforeAll(async () => {
    await fill(reports, earlier, reportsOf());
    await fill(reports, current, reportsOf());
  });

  it("a metadata hit is the document's chunk that best matches the query", async () => {
    expect(await hitOf('Tolletaten omorganisering')).toBe('toll-3');
  });

  it("a metadata hit falls back to the document's first chunk when no chunk matches", async () => {
    expect(await hitOf('Tolletaten regnskapsprinsipper')).toBe('toll-0');
  });

  it("a metadata hit whose query holds only the title's words is the document's first chunk", async () => {
    // Page 2 holds the title's words most often, but the query names only the document.
    expect(await hitOf('"Årsrapport Tolletaten 2025"')).toBe('toll-0');
  });

  it('a document without chunks does not hide the some-words matches', async () => {
    // `leer` holds every word in its title and has no chunk; Tolletaten 2025 holds some of them.
    expect(await hitOf('Tolletaten omorganisering')).toBe('toll-3');
  });

  it('a metadata hit ignores a word excluded with -', async () => {
    expect(await hitOf('Tolletaten -omorganisering')).toBe('toll-0');
  });

  it('a metadata search lists a document once', async () => {
    // `or` is an operator to the all-words query and a word to the some-words one.
    const hits = await search('Tolletaten or omorganisering');
    expect(hits.filter((h) => h.document === 'toll').map((h) => h.id)).toEqual(['toll-3']);
  });

  it("a metadata hit with no word beyond the title reads only the document's first chunk", async () => {
    const { rows } = await owner.query<{ sql: string }>(
      `select kn_search_sql($1, $2, 'docs', 'text', $3, null, null, '[]', 10, 100, 60) as sql`,
      [reports.id, current, 'Langtidsplan'],
    );
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      const { rows: plan } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
        `explain (analyze, format json) ${rows[0]?.sql ?? ''}`,
      );
      let read = 0;
      const walk = (node: PlanNode & { 'Index Cond'?: string }) => {
        // The chunk picked per document is looked up by its document id.
        if (node['Index Cond']?.includes('doc_id'))
          read +=
            (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * node['Actual Loops'];
        node.Plans?.forEach(walk);
      };
      walk(plan[0]?.['QUERY PLAN'][0].Plan as PlanNode);
      // Only Langtidsplan matches, and its 60 chunks hold no word beyond its title: one chunk per text pass.
      expect(read).toBeLessThanOrEqual(2);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it("a metadata hit is chosen by the query words the document's title and fields do not hold", async () => {
    // Page 2 holds the title's words most often; only page 3 holds the word the title lacks.
    expect(await hitOf('"omorganisering" "Årsrapport Tolletaten 2025"')).toBe('toll-3');
  });

  it('the docs search reads one partition', async () => {
    const { rows } = await owner.query<{ sql: string }>(
      `select kn_search_sql($1, $2, 'docs', 'text', $3, null, null, '[]', 10, 100, 60) as sql`,
      [reports.id, current, '"omorganisering" "Årsrapport Tolletaten 2025"'],
    );
    const client = await owner.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      const { rows: plan } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
        `explain (format json) ${rows[0]?.sql ?? ''}`,
      );
      const read = new Set<string>();
      const indexes = new Set<string>();
      const walk = (node: PlanNode & { 'Index Name'?: string }) => {
        if (node['Relation Name']?.startsWith('kn_')) read.add(node['Relation Name']);
        if (node['Index Name']) indexes.add(node['Index Name']);
        node.Plans?.forEach(walk);
      };
      walk(plan[0]?.['QUERY PLAN'][0].Plan as PlanNode);
      const chunks = partitionOf('kn_chunks', current);
      expect([...read].sort()).toEqual([partitionOf('kn_docs', current), chunks].sort());
      expect(indexes).toContain(`${chunks}_doc`);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

let seeded = 0;
const generationFor = (name: string) => {
  seeded += 1;
  return `g-contract-${seeded}-${name.length}`;
};

const adapterTarget =
  (withEmbedding: boolean) =>
  async ({ dataset: d }: { dataset: { id: string } }) => {
    const embedding = { model: 'fixture', dimensions: 32 };
    const config: Dataset = {
      id: d.id,
      filters: fixtureFilters,
      options: {},
      ...(withEmbedding ? { embedding } : {}),
    };
    const generation = generationFor(d.id);
    await seedCorpus(writer(), config, undefined, generation);
    return {
      adapter: readEngine().adapter,
      endpoint,
      ...(withEmbedding ? { embedding } : {}),
      generation: () => generation,
      failingRequest: { query: 'tilskudd '.repeat(300) },
    };
  };

/** Stores units as a convert job does, under a conversion number of their own, and returns it. */
const storeUnits = async (units: ConversionUnit[], sha256: string, version = '2') => {
  const { rows } = await owner.query<{ id: string }>(
    `insert into src_conversions (sha256, converter, version, settings_hash, derivation, derivation_version, pages)
     values ($1, 'docling', $2, 'fixture', 'docling-parts', 1, '{}') returning id::text`,
    [sha256, version],
  );
  const id = rows[0]?.id as string;
  await owner.query(
    `insert into src_conversion_units (conversion, unit, kind, label, width, height,
       text_start, text_end, unit_to, seq_from, seq_to, parts)
     select $1::bigint, u.unit, u.kind, u.label, u."width", u."height", u."textStart",
            u."textEnd", u."unitTo", u."seqFrom", u."seqTo", u.parts
       from jsonb_to_recordset($2::jsonb) as u(unit integer, kind text, label text,
         "width" real, "height" real, "textStart" integer, "textEnd" integer,
         "unitTo" integer, "seqFrom" integer, "seqTo" integer, parts jsonb)`,
    [id, JSON.stringify(units)],
  );
  return id;
};

let storedFiles = 0;
/** Seeds the contract's parts fixture in a generation of its own, its two files stored fresh. */
const partsTarget = async ({ dataset: d }: { dataset: { id: string } }) => {
  await addChunkColumns(owner);
  storedFiles += 1;
  const [report, attachment] = partsFiles;
  const ids: [string, string] = [
    await storeUnits(report, `rapport-${storedFiles}`),
    await storeUnits(attachment, `vedlegg-${storedFiles}`),
  ];
  const generation = generationFor(d.id);
  await seedCorpus(
    writer(),
    { id: d.id, filters: {}, options: {} },
    partsDocuments(ids),
    generation,
  );
  return { adapter: readEngine().adapter, endpoint, generation: () => generation };
};

knowledgeAdapterContract('pgvector on the knowledge server', adapterTarget(false), partsTarget);
knowledgeAdapterContract(
  'pgvector on the knowledge server with embedding',
  adapterTarget(true),
  partsTarget,
);

describe('reading the parts around a hit on the knowledge server', () => {
  const havn = dataset('digdir/havn', 0, { filters: {} });
  const generation = 'g-20261127-havn';
  let gone: string;

  beforeAll(async () => {
    await addChunkColumns(owner);
    const [report, attachment] = partsFiles;
    const ids: [string, string] = [
      await storeUnits(report, 'havn-rapport'),
      await storeUnits(attachment, 'havn-vedlegg'),
    ];
    gone = await storeUnits(report, 'havn-slettet');
    const [withParts, pages] = partsDocuments(ids);
    const deleted = partsDocuments([gone, gone])[0] as IndexDocument;
    await fill(havn, generation, [
      withParts as IndexDocument,
      pages as IndexDocument,
      {
        ...deleted,
        id: 'slettet',
        chunks: deleted.chunks.map((c) => ({ ...c, id: `slettet-${c.id}` })),
      },
    ]);
  });

  const call = `select * from kn_parts($1, $2, 'havn-rapport-5', 'units', 1, 20000)`;

  it('kn_parts refuses a dataset outside app.datasets', async () => {
    const args = [havn.id, generation];
    expect(await refusal(() => asReader(call, args))).toBe('42501');
    expect(await refusal(() => asReader(call, args, [kudos.id]))).toBe('42501');
    expect(await refusal(() => asReader(call, [kudos.id, generation], [kudos.id]))).toBe(
      notReadyCode,
    );
    const rows = await asReader<{ seq: number | null }>(call, args, [havn.id]);
    expect(rows.map((r) => r.seq)).toEqual([...partsCases.units.seqs]);
  });

  it('kn_parts never reads a conversion by its hash', async () => {
    expect(readFunctions).toContain('kn_parts(text, text, text, text, integer, integer)');
    const { rows } = await owner.query<{ name: string; args: string[] }>(
      `select p.proname as name, p.proargnames[1:pronargs] as args from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname in ('kn_parts', 'kn_parts_sql')`,
    );
    for (const row of rows)
      expect(row.args, row.name).toEqual([
        'p_dataset',
        'p_generation',
        'p_chunk_id',
        'p_read',
        'p_n',
        'p_budget',
      ]);
    expect(rows).toHaveLength(2);
  });

  it('kn_parts answers a deleted conversion as not found', async () => {
    const connection = connectionOf();
    const config = routed(havn, generation);
    const before = await connection.parts?.(
      config,
      'slettet-havn-rapport-5',
      'units',
      1,
      20_000,
      signal,
    );
    expect(before?.parts.map((p) => p.seq)).toEqual([...partsCases.units.seqs]);
    await owner.query(`delete from src_conversions where id = $1::bigint`, [gone]);
    expect(
      await connection.parts?.(config, 'slettet-havn-rapport-5', 'units', 1, 20_000, signal),
    ).toEqual({ parts: [], units: [], cut: false });
  });

  it('kn_parts gives each unit its kind, so only a page unit names a page', async () => {
    const read = await connectionOf().parts?.(
      routed(havn, generation),
      'havn-rapport-5',
      'units',
      1,
      20_000,
      signal,
    );
    expect(read?.units.length).toBeGreaterThan(0);
    for (const unit of read?.units ?? []) expect(unit.kind).toBe('page');
  });

  it('kn_parts reads one partition', async () => {
    for (const read of partReads) {
      const { rows } = await owner.query<{ sql: string }>(
        `select kn_parts_sql($1, $2, 'havn-rapport-5', $3, 1, 20000) as sql`,
        [havn.id, generation, read],
      );
      const client = await owner.connect();
      try {
        await client.query('begin');
        await client.query('set local enable_seqscan = off');
        const { rows: plan } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
          `explain (format json) ${rows[0]?.sql ?? ''}`,
        );
        const relations = new Set<string>();
        const walk = (node: PlanNode) => {
          if (node['Relation Name']) relations.add(node['Relation Name']);
          node.Plans?.forEach(walk);
        };
        walk(plan[0]?.['QUERY PLAN'][0].Plan as PlanNode);
        expect(
          [...relations].filter((r) => r.startsWith('kn_')),
          read,
        ).toEqual([partitionOf('kn_chunks', generation)]);
      } finally {
        await client.query('rollback');
        client.release();
      }
    }
  });
});

describe("reading a document's parts on the knowledge server", () => {
  const kai = dataset('digdir/kai', 0, { filters: {} });
  const generation = 'g-20261222-kai';
  const table = '| kai | meter |\n| --- | --- |\n| nord | 120 |';
  const pagesDoc = (id: string, sha256: string): IndexDocument => ({
    id,
    title: id,
    fields: {},
    chunks: [1, 2].map((page) => ({
      id: `${id}-${page}`,
      position: page - 1,
      text: `Side ${page} lest som side.`,
      file: `${id}.pdf`,
      fileSha256: sha256,
      pageFrom: page,
      pageTo: page,
    })),
    phrases: [],
  });
  const read = async (document: string, unit = 1, file = 1, from = 0) => {
    const answer = await connectionOf().documentParts?.(
      routed(kai, generation),
      { document, file, unit, from },
      signal,
    );
    if (!answer) throw new Error('the connection reads no document parts');
    return answer;
  };
  const seqs = (answer: Awaited<ReturnType<typeof read>>) => answer.unit?.parts.map((p) => p.seq);

  beforeAll(async () => {
    await addChunkColumns(owner);
    const [report, attachment] = partsFiles;
    const ids: [string, string] = [
      await storeUnits(report, 'kai-rapport'),
      await storeUnits(attachment, 'kai-vedlegg'),
    ];
    // A newer reading of the report's bytes, which the index was not cut from.
    await storeUnits(attachment, 'kai-rapport', '3');
    await storeUnits(attachment, 'kai-sider');
    await storeUnits(report, 'kai-sider', '3');
    await owner.query(
      `insert into src_conversions (sha256, converter, version, settings_hash, derivation, derivation_version, pages)
       values ('kai-tekst', 'text-layer', '1', 'fixture', 'text-layer', 1, array['Første side.', 'Andre side.'])`,
    );
    const [withParts] = partsDocuments(ids);
    const conversion = ids[0];
    const start = partsFiles[0][1]?.parts.find((p) => p.kind === 'table')?.start ?? 0;
    const cut = [0, 15, 30].map((at, i) => ({
      id: `tabell-${i + 1}`,
      position: i,
      text: table.slice(at, i === 2 ? undefined : at + 15),
      file: 'rapport.pdf',
      pageFrom: 2,
      pageTo: 4,
      conversion,
      seqFrom: 5,
      seqTo: 5,
      textStart: start + at,
      textEnd: start + (i === 2 ? table.length : at + 15),
      contextLine: 'Årsrapport for havna > Bakgrunn',
    }));
    await fill(kai, generation, [
      withParts as IndexDocument,
      { id: 'tabell', title: 'Tabell', fields: {}, chunks: cut, phrases: [] },
      pagesDoc('sider', 'kai-sider'),
      pagesDoc('tekst', 'kai-tekst'),
      {
        ...pagesDoc('notat', 'kai-notat'),
        chunks: [{ id: 'notat-1', position: 0, text: '# Notat', metadata: { seksjon: 'A' } }],
      },
    ]);
  });

  it('reads the parts of one page or section at a time, and never the whole document', async () => {
    const answer = await read('havn', 5);
    expect(answer.unit).toMatchObject({
      unit: 5,
      kind: 'page',
      label: '7',
      width: 595,
      height: 842,
    });
    expect(seqs(answer)).toEqual([8, 9, 10]);
    expect(answer.files[0]).toMatchObject({ units: 6, unitKind: 'page', parts: 15 });
    expect((await read('havn', 99)).unit).toBeUndefined();
    expect((await read('finnes-ikke')).files).toEqual([]);
  });

  it('returns the parts that start on an earlier page and reach this one', async () => {
    expect(seqs(await read('havn', 4))).toEqual([5, 7]);
  });

  it('returns page headers and footers with the body parts', async () => {
    const answer = await read('havn', 3);
    expect(answer.unit?.parts.map((p) => [p.seq, p.layer])).toEqual([
      [5, 'body'],
      [6, 'furniture'],
    ]);
  });

  it('returns the conversion the active index was built from, with its reader and version', async () => {
    const [file] = (await read('havn')).files;
    expect(file).toMatchObject({
      number: 1,
      sha256: 'kai-rapport',
      source: 'index',
      conversion: {
        converter: 'docling',
        version: '2',
        derivation: 'docling-parts',
        derivationVersion: 1,
      },
      chunks: 5,
      positions: [0, 4],
    });
  });

  it('returns the newest stored parts of the same file when the index was cut page by page, and says so', async () => {
    const answer = await read('sider', 2);
    expect(answer.files[0]).toMatchObject({ source: 'newest', sha256: 'kai-sider', units: 6 });
    expect(seqs(answer)).toEqual([3, 4, 5]);
  });

  it("gives a page-cut dataset's chunks by their stored page numbers", async () => {
    const answer = await read('sider', 2);
    expect(answer.unit?.chunks.map((c) => c.id)).toEqual(['sider-2']);
    expect(answer.unit?.chunks[0]).toMatchObject({ seqFrom: null, parts: [], pageFrom: 2 });
  });

  it('gives each part the chunks it was cut into, from what the index stored and never from matching text', async () => {
    const chunks = (await read('havn', 5)).unit?.chunks ?? [];
    expect(chunks.map((c) => [c.id, c.seqFrom, c.seqTo])).toEqual([['havn-rapport-5', 8, 10]]);
    expect(chunks[0]?.parts.map((p) => [p.seq, p.kind, p.unit])).toEqual([
      [8, 'section_header', 5],
      [9, 'text', 5],
      [10, 'text', 5],
    ]);
  });

  it('a table cut into three chunks lists all three, with the text span of each', async () => {
    const answer = await read('tabell', 3);
    const chunks = answer.unit?.chunks ?? [];
    expect(chunks.map((c) => c.id)).toEqual(['tabell-1', 'tabell-2', 'tabell-3']);
    const part = answer.unit?.parts.find((p) => p.seq === 5);
    expect(chunks[0]?.textStart).toBe(part?.start);
    expect(chunks[1]?.textStart).toBe(chunks[0]?.textEnd);
    expect(chunks[2]?.textEnd).toBe(part?.end);
    expect(chunks.every((c) => c.contextLine === 'Årsrapport for havna > Bakgrunn')).toBe(true);
    expect(chunks[2]?.parts.map((p) => [p.seq, p.unit])).toEqual([[5, 2]]);
  });

  it('reads one file of a document with several', async () => {
    const answer = await read('havn', 1, 2);
    expect(answer.files.map((f) => [f.number, f.sha256])).toEqual([
      [1, 'kai-rapport'],
      [2, 'kai-vedlegg'],
    ]);
    expect(answer.unit?.parts.map((p) => p.text)).toEqual(['Vedlegget lister kaiene.']);
    expect(answer.unit?.chunks.map((c) => c.id)).toEqual(['havn-vedlegg-1']);
  });

  it('returns every stored part on some page, whatever row it is stored in', async () => {
    const at = (seq: number, unit?: number): ConversionPart => ({
      seq,
      kind: 'text',
      layer: 'body',
      level: null,
      headingPath: [],
      text: `Avsnitt ${seq}`,
      start: seq * 20,
      end: seq * 20 + 10,
      regions: unit ? [{ unit, start: seq * 20, end: seq * 20 + 10 }] : [],
      native: `#/texts/${seq}`,
    });
    const row = (unit: number, unitTo: number, parts: ConversionPart[]): ConversionUnit => ({
      unit,
      kind: 'page',
      label: null,
      width: 595,
      height: 842,
      textStart: parts[0]?.start ?? null,
      textEnd: parts.at(-1)?.end ?? null,
      unitTo,
      seqFrom: parts[0]?.seq ?? 0,
      seqTo: parts.at(-1)?.seq ?? -1,
      parts,
    });
    await storeUnits(
      [row(1, 1, [at(0, 1)]), row(2, 2, []), row(3, 3, [at(1, 3), at(2, 2), at(3), at(4, 3)])],
      'kai-rekkefolge',
    );
    await writer().store(kai, generation, pagesDoc('rekkefolge', 'kai-rekkefolge'));

    const pages = await Promise.all([1, 2, 3].map((unit) => read('rekkefolge', unit)));

    expect(pages.map(seqs)).toEqual([[0], [2], [1, 3, 4]]);

    const { rows } = await owner.query<{ id: string }>(
      `select id::text from src_conversions where sha256 = 'kai-rekkefolge'`,
    );
    const chunk = {
      id: 'plass-1',
      position: 0,
      text: 'Alt.',
      conversion: rows[0]?.id as string,
      seqFrom: 0,
      seqTo: 4,
      textStart: 0,
      textEnd: 90,
    };
    await writer().store(kai, generation, {
      ...pagesDoc('plass', 'kai-rekkefolge'),
      chunks: [chunk],
    });
    const listed = (await read('plass')).unit?.chunks[0]?.parts;
    expect(listed?.map((p) => [p.seq, p.unit])).toEqual([
      [0, 1],
      [1, 3],
      [2, 2],
      [3, 3],
      [4, 3],
    ]);
  });

  it('takes the newest format of stored parts, also when an older one was stored after it', async () => {
    const [report, attachment] = partsFiles;
    const stored = async (units: ConversionUnit[], version: number) => {
      const id = await storeUnits(units, 'kai-formater', `v${version}`);
      await owner.query('update src_conversions set derivation_version = $2 where id = $1', [
        id,
        version,
      ]);
    };
    await stored(report, 3);
    await stored(attachment, 2);
    await writer().store(kai, generation, pagesDoc('formater', 'kai-formater'));

    const [file] = (await read('formater')).files;

    expect(file).toMatchObject({ source: 'newest', conversion: { derivationVersion: 3 } });
  });

  it('ties no chunk to a section by its page number', async () => {
    const section = (unit: number): ConversionUnit => ({
      ...(partsFiles[1][0] as ConversionUnit),
      unit,
      unitTo: unit,
      kind: 'section',
    });
    await storeUnits([section(1), section(2)], 'kai-seksjoner');
    await writer().store(kai, generation, pagesDoc('seksjoner', 'kai-seksjoner'));

    expect((await read('seksjoner', 1)).unit).toMatchObject({ kind: 'section', chunks: [] });
  });

  it('reads a file stored as one page of text from its chunks, unless it is a PDF', async () => {
    for (const [name, sha256] of [
      ['brev.docx', 'kai-word'],
      ['brev.pdf', 'kai-enside'],
    ] as const) {
      await owner.query(
        `insert into src_conversions (sha256, converter, version, settings_hash, derivation, derivation_version, pages)
         values ($1, 'text-layer', '1', 'fixture', 'text-layer', 1, array['Hele brevet.'])`,
        [sha256],
      );
      await writer().store(kai, generation, pagesDoc(name, sha256));
      await owner.query(
        `insert into src_documents (dataset, id, owners, record, metadata_hash, change) values ($1, $2, '{p}', '{}', '', 1) on conflict do nothing`,
        [kai.id, name],
      );
      await owner.query(
        `insert into src_files (dataset, document, file, sha256, change) values ($1, $2, $2, $3, 1)`,
        [kai.id, name, sha256],
      );
    }

    // Kudos names a stored file by its UUID, and the record says it is a PDF.
    await writer().store(kai, generation, {
      ...pagesDoc('kudos', 'kai-enside'),
      fields: { files: [{ sha256: 'kai-enside', mimetype: 'application/pdf' }] },
    });

    expect((await read('kudos')).files[0]?.source).toBe('pages');
    expect((await read('brev.docx')).files[0]?.source).toBe('chunks');
    expect((await read('brev.pdf')).files[0]?.source).toBe('pages');
  });

  it("reads only the active generation's chunks", async () => {
    const earlier = 'g-20261221-kai';
    await writer().prepare(kai, earlier);
    await writer().store(kai, earlier, {
      ...pagesDoc('sider', 'kai-sider'),
      chunks: [{ id: 'gammel', position: 0, text: 'Fra før.', fileSha256: 'kai-gammel' }],
    });
    // Attached beside the active one, as during a switch.
    await writer().promote(kai, earlier);
    await writer().promote(kai, generation);

    const { files } = await read('sider');

    expect(files.map((f) => [f.sha256, f.chunks])).toEqual([['kai-sider', 2]]);
  });

  it('cuts a page with too many chunks and says so', async () => {
    const chunks = Array.from({ length: 3 }, (_, position) => ({
      ...(pagesDoc('mange', 'kai-tekst').chunks[0] as IndexDocument['chunks'][number]),
      id: `mange-${position}`,
      position,
      text: 'x'.repeat(maxDocumentPartsCharacters / 2),
    }));
    await writer().store(kai, generation, { ...pagesDoc('mange', 'kai-tekst'), chunks });

    const { unit } = await read('mange');

    expect(unit?.chunks.map((c) => c.id)).toEqual(['mange-0', 'mange-1']);
    expect(unit?.chunksCut).toBe(true);
    expect((await read('sider')).unit).not.toHaveProperty('chunksCut');

    const short = Array.from({ length: maxDocumentParts + 1 }, (_, position) => ({
      ...(chunks[0] as (typeof chunks)[number]),
      id: `korte-${position}`,
      position,
      text: 'Kort.',
    }));
    await writer().store(kai, generation, { ...pagesDoc('korte', 'kai-tekst'), chunks: short });
    const cut = (await read('korte')).unit;
    expect(cut?.chunks).toHaveLength(maxDocumentParts);
    expect(cut?.chunksCut).toBe(true);
  });

  it('gives a PDF read only as plain text as one part a page', async () => {
    const answer = await read('tekst', 2);
    expect(answer.files[0]).toMatchObject({ source: 'pages', units: 2, unitKind: 'page' });
    expect(answer.unit?.parts.map((p) => [p.kind, p.text])).toEqual([['text', 'Andre side.']]);
    expect(answer.unit?.chunks.map((c) => c.id)).toEqual(['tekst-2']);
  });

  it('says a document with nothing stored but its chunks is read from them', async () => {
    const answer = await read('notat');
    expect(answer.files).toEqual([
      { number: 1, sha256: null, source: 'chunks', chunks: 1, positions: [0, 0] },
    ]);
    expect(answer.unit).toBeUndefined();
  });

  it('cuts a page with too many parts and says where to go on', async () => {
    const many = Array.from({ length: maxDocumentParts + 5 }, (_, seq) => ({
      seq,
      kind: 'text' as const,
      layer: 'body' as const,
      level: null,
      headingPath: [],
      text: `Avsnitt ${seq}`,
      start: seq * 20,
      end: seq * 20 + 10,
      regions: [{ unit: 1, start: seq * 20, end: seq * 20 + 10 }],
      native: `#/texts/${seq}`,
    }));
    await storeUnits(
      [
        {
          unit: 1,
          kind: 'section',
          label: null,
          width: null,
          height: null,
          textStart: 0,
          textEnd: many.length * 20,
          unitTo: 1,
          seqFrom: 0,
          seqTo: many.length - 1,
          parts: many,
        },
      ],
      'kai-lang',
    );
    await writer().store(kai, generation, pagesDoc('lang', 'kai-lang'));
    const first = await read('lang');
    expect(first.unit?.parts).toHaveLength(maxDocumentParts);
    expect(first.unit?.next).toBe(maxDocumentParts);
    const rest = await read('lang', 1, 1, first.unit?.next);
    expect(seqs(rest)).toEqual([300, 301, 302, 303, 304]);
    expect(rest.unit?.next).toBeUndefined();
  });

  it("reads parts through the read function only, as the API's database role", async () => {
    expect(readFunctions).toContain(
      'kn_document_parts(text, text, text, integer, integer, integer)',
    );
    for (const name of ['src_conversions', 'src_conversion_units'])
      expect(await refusal(() => asReader(`select 1 from ${name}`, [], [kai.id])), name).toBe(
        '42501',
      );
    // A conversion is found from the document's own chunks: the caller cannot name one.
    const { rows } = await owner.query<{ args: string[] }>(
      `select p.proargnames[1:pronargs] as args from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname = 'kn_document_parts'`,
    );
    expect(rows.map((r) => r.args)).toEqual([
      ['p_dataset', 'p_generation', 'p_document', 'p_file', 'p_unit', 'p_from'],
    ]);
  });

  it('answers that parts are not ready when the database has no read function yet', async () => {
    const signature = 'kn_document_parts(text, text, text, integer, integer, integer)';
    await owner.query(`alter function ${signature} rename to kn_document_parts_away`);
    try {
      await expect(read('havn')).rejects.toMatchObject({ code: 'unsupported' });
    } finally {
      await owner.query(
        `alter function ${signature.replace('kn_document_parts', 'kn_document_parts_away')} rename to kn_document_parts`,
      );
    }
  });

  it('kn_document_parts reads one partition', async () => {
    const { rows } = await owner.query<{ sql: string }>(
      `select kn_document_parts_sql($1, $2, 'havn', 1, 5, 0) as sql`,
      [kai.id, generation],
    );
    const { rows: plan } = await owner.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
      `explain (format json) ${rows[0]?.sql ?? ''}`,
    );
    const relations = new Set<string>();
    const walk = (node: PlanNode) => {
      if (node['Relation Name']) relations.add(node['Relation Name']);
      node.Plans?.forEach(walk);
    };
    walk(plan[0]?.['QUERY PLAN'][0].Plan as PlanNode);
    expect([...relations].filter((r) => r.startsWith('kn_chunks'))).toEqual([
      partitionOf('kn_chunks', generation),
    ]);
  });
});

/** Generation ids are unique across datasets on the knowledge server, so each run's `g1` gets its own. */
const catalogWriter = (inner: IndexWriter, prefix: string) => {
  let active: string | undefined;
  const real = (generation: string) => `${prefix}-${generation}`;
  const at = (d: DatasetConfig): DatasetConfig => {
    const rest: DatasetConfig = { ...d };
    delete rest.generation;
    return active ? { ...rest, generation: real(active) } : rest;
  };
  const writer: IndexWriter = {
    prepare: (d, g) => inner.prepare(at(d), real(g)),
    store: (d, g, document) => inner.store(at(d), real(g), document),
    promote: (d, g) => inner.promote(at(d), real(g)),
    drop: (d, g, options) => inner.drop(at(d), real(g), options),
    active: async (d) => (await inner.active(at(d)))?.slice(prefix.length + 1),
    stats: (d, g) => inner.stats(at(d), real(g)),
    read: (d, g) => (inner.read as NonNullable<IndexWriter['read']>)(at(d), g && real(g)),
  };
  return {
    writer,
    activate: (generation: string) => {
      active = generation;
    },
    generation: () => (active ? real(active) : undefined),
  };
};

let writerRuns = 0;
const writerTarget =
  (withEmbedding: boolean) =>
  async ({ dataset: d }: { dataset: { id: string; filters: DatasetConfig['filters'] } }) => {
    writerRuns += 1;
    const embedding = { model: 'fixture', dimensions: 32 };
    const catalog = catalogWriter(writer() as IndexWriter, `w${writerRuns}`);
    return {
      adapter: readEngine().adapter,
      endpoint,
      ...(withEmbedding ? { embedding } : {}),
      writer: catalog.writer,
      activate: catalog.activate,
      generation: catalog.generation,
      // The knowledge server stores vectors as halfvec.
      vectorDigits: 3,
      dataset: { ...d, options: {}, ...(withEmbedding ? { embedding } : {}) },
    };
  };

describe('searching inside one document on the knowledge server', () => {
  const reports = dataset('digdir/rapporter', 8, {
    filters: { doc_num: 'multiselect', title: 'text' },
    options: {
      profiles: {
        content: { target: 'chunks', mode: 'hybrid' },
        mening: { target: 'chunks', mode: 'vector' },
        ord: { target: 'chunks', mode: 'text' },
        setninger: { target: 'phrases', mode: 'hybrid' },
      },
    },
  });
  const reportsGeneration = 'g-20261119-rapporter';
  const at = routed(reports, reportsGeneration);
  const report = (id: string, title: string): IndexDocument => {
    const texts = [`Omorganisering i ${title}`, `Overføring av ansatte i ${title}`];
    return {
      id,
      title,
      fields: {},
      chunks: texts.map((text, position) => ({
        id: `${id}-${position}`,
        position,
        text,
        metadata: {},
        vector: fixtureVector(text, 8),
      })),
      phrases: texts.map((text, i) => ({ id: `${id}-p${i}`, chunkId: `${id}-${i}`, text })),
    };
  };

  beforeAll(async () => {
    await fill(reports, reportsGeneration, [
      report('kudos:toll-2025', 'Årsrapport Tolletaten 2025'),
      report('kudos:nav-2025', 'Årsrapport NAV 2025'),
      report('kudos:toll-2024', 'Årsrapport Tolletaten 2024'),
    ]);
  });

  it("a doc_num filter returns only that document's chunks", async () => {
    const profiles = ['content', 'mening', 'ord', 'setninger'];
    const results = await connectionOf().search(
      at,
      profiles.map((profile) => ({
        query: 'omorganisering',
        profile,
        filters: { doc_num: ['kudos:nav-2025'] },
      })),
      signal,
    );
    profiles.forEach((profile, i) => {
      const hits = results[i]?.hits ?? [];
      expect(hits.length, profile).toBeGreaterThan(0);
      expect(new Set(hits.map((h) => h.document)), profile).toEqual(new Set(['kudos:nav-2025']));
    });
  });

  it('a title filter keeps documents whose title holds every word of one option', async () => {
    const documents = async (title: string[]) => {
      const [result] = await connectionOf().search(
        at,
        [{ query: 'omorganisering', profile: 'ord', filters: { title: { contains: title } } }],
        signal,
      );
      return new Set(result?.hits.map((h) => h.document));
    };
    expect(await documents(['Årsrapport Tolletaten 2025'])).toEqual(new Set(['kudos:toll-2025']));
    expect(await documents(['Tolletaten 2024', 'NAV'])).toEqual(
      new Set(['kudos:toll-2024', 'kudos:nav-2025']),
    );
  });

  it('a text filter row from an API before options matches any of its words, as before', async () => {
    const rows = await asReader<{ doc_id: string }>(
      `select doc_id from kn_search($1, $2, 'chunks', 'text', 'omorganisering', null, null, $3::jsonb, 10, 50, 60)`,
      [
        reports.id,
        reportsGeneration,
        JSON.stringify([{ field: 'title', op: 'text', terms: 'Tolletaten 2024' }]),
      ],
      [reports.id],
    );
    expect(new Set(rows.map((r) => r.doc_id))).toEqual(
      new Set(['kudos:toll-2025', 'kudos:toll-2024']),
    );
  });

  describe('with many documents', () => {
    const manyGeneration = 'g-20261119-mange';
    const many = dataset('digdir/mange-rapporter', 8, {
      filters: { doc_num: 'multiselect', title: 'text' },
    });
    const one = JSON.stringify([{ field: 'doc_num', op: 'in', values: ['d-17'] }]);

    beforeAll(async () => {
      await fill(many, manyGeneration, [report('kudos:toll-2025', 'Årsrapport Tolletaten 2025')]);
      const docs = partitionOf('kn_docs', manyGeneration);
      const chunks = partitionOf('kn_chunks', manyGeneration);
      await owner.query(
        `insert into ${docs} (dataset, generation, id, title, fields, config)
           select 'digdir/mange-rapporter', $1, 'd-' || n, 'Årsrapport ' || n, '{}', 'norwegian'
           from generate_series(1, 2000) n`,
        [manyGeneration],
      );
      await owner.query(
        `insert into ${chunks} (dataset, generation, id, doc_id, position, text, config, vec)
           select 'digdir/mange-rapporter', $1, 'd-' || d || '-' || p, 'd-' || d, p,
             'omorganisering av etaten ' || d || ' del ' || p, 'norwegian',
             (select ('[' || string_agg(sin(d * 15 + p + i)::text, ',') || ']')::halfvec from generate_series(0, 7) i)
           from generate_series(1, 2000) d, generate_series(0, 14) p`,
        [manyGeneration],
      );
      await owner.query(`analyze ${docs}`);
      await owner.query(`analyze ${chunks}`);
    }, 120_000);

    /** The indexes a read function's statement plans, as `Node Type` on `Index Name`. */
    const indexesOf = async (sql: string) => {
      const { rows } = await owner.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
        `explain (format json) ${sql}`,
      );
      const used: string[] = [];
      const walk = (node: PlanNode) => {
        if (node['Index Name']) used.push(`${node['Node Type']} on ${node['Index Name']}`);
        node.Plans?.forEach(walk);
      };
      const [explained] = rows;
      if (explained) walk(explained['QUERY PLAN'][0].Plan);
      return used;
    };
    const searchSql = async (mode: string, vector: string | null) =>
      (
        await owner.query<{ sql: string }>(
          `select kn_search_sql($1, $2, 'chunks', $3, 'omorganisering', $4::halfvec, null, $5::jsonb, 10, 50, 60) as sql`,
          [many.id, manyGeneration, mode, vector, one],
        )
      ).rows[0]?.sql ?? '';

    it("a doc_num filter reads one document's chunks through the doc_id index, and a listing through the documents' key", async () => {
      const chunksDoc = `${partitionOf('kn_chunks', manyGeneration)}_doc`;
      const vector = `[${fixtureVector('omorganisering', 8).join(',')}]`;
      const meaning = await indexesOf(await searchSql('vector', vector));
      expect(
        meaning.some((i) => i.endsWith(` on ${chunksDoc}`)),
        meaning.join('; '),
      ).toBe(true);
      expect(
        meaning.filter((i) => /hnsw|_vec/i.test(i)),
        meaning.join('; '),
      ).toEqual([]);
      const words = await indexesOf(await searchSql('hybrid', null));
      expect(
        words.some((i) => i.endsWith(` on ${chunksDoc}`)),
        words.join('; '),
      ).toBe(true);
      const listing = await indexesOf(
        (
          await owner.query<{ sql: string }>(
            `select kn_documents_sql($1, $2, null, $3::jsonb, 10, 0) as sql`,
            [many.id, manyGeneration, one],
          )
        ).rows[0]?.sql ?? '',
      );
      expect(
        listing.some(
          (i) =>
            i.startsWith('Index') &&
            i.endsWith(` on ${partitionOf('kn_docs', manyGeneration)}_pkey`),
        ),
        listing.join('; '),
      ).toBe(true);
    });
  });
});

indexWriterContract('pgvector on the knowledge server', writerTarget(false));
indexWriterContract('pgvector on the knowledge server with embedding', writerTarget(true));

describeContract('pgvector on the knowledge server', knowledgeContract, async () => {
  const generation = 'g-contract-runtime';
  await seedCorpus(
    writer(),
    { id: 'contract/runtime', filters: fixtureFilters, options: {} },
    undefined,
    generation,
  );
  return {
    subject: knowledgeContractSubject({
      adapter: readEngine().adapter,
      datasetOptions: {},
      endpointOptions: { connection: 'knowledge' },
      generation,
    }),
  };
});

/** Rules the platform database's tests held until issue 151, on the knowledge server. */
describe('search rules carried over from the platform database', () => {
  it('hybrid ranks an exact phrase match above a merely similar chunk', async () => {
    const d = dataset('pgvector/hybrid', 3, { filters: {} });
    const generation = 'g-20261120-hybrid';
    const one = (id: string, text: string, vec: number[]): IndexDocument => ({
      id,
      title: id,
      fields: {},
      chunks: [{ id: `${id}-0`, position: 0, text, metadata: {}, vector: vec }],
      phrases: [],
    });
    await fill(d, generation, [
      one('eksakt', 'Søknadsfristen for tilskudd er 1. mars.', [0.8, 0.6, 0]),
      one('lignende', 'Midler kan bes om før våren.', [1, 0, 0]),
      one('annet', 'Rapporter leveres årlig.', [0, 0, 1]),
    ]);
    const engine = readEngine(api.pools, () => ({
      embed: async (texts) => texts.map(() => [1, 0, 0]),
    }));
    const [result] = await connectionOf(engine).search(
      routed(d, generation),
      [{ query: 'søknadsfristen for tilskudd', profile: 'content', limit: 3 }],
      signal,
    );
    expect(result?.hits.map((h) => h.document).slice(0, 2)).toEqual(['eksakt', 'lignende']);
  });

  it('custom profiles search vectors alone and named document fields', async () => {
    const config: Dataset = {
      id: 'pgvector/profiler',
      filters: fixtureFilters,
      embedding: { model: 'fixture', dimensions: 32 },
      options: {
        profiles: {
          vektor: { target: 'phrases', mode: 'vector' },
          sammendrag: { target: 'docs', mode: 'text', fields: ['sammendrag', 'title'] },
        },
      },
    };
    const generation = 'g-20261120-profiler';
    await seedCorpus(writer(), config, undefined, generation);
    const connection = connectionOf();
    expect(connection.profiles(config)).toEqual(['vektor', 'sammendrag']);
    const [vector, fields] = await connection.search(
      routed(config, generation),
      [
        { query: 'Kan tilskudd brukes til skyplattform?', profile: 'vektor', limit: 1 },
        { query: 'innovasjon', profile: 'sammendrag', filters: { aar: { gte: 2024 } } },
      ],
      signal,
    );
    expect(vector?.hits.map((h) => h.id)).toEqual(['dok-1-2']);
    expect(fields?.hits.map((h) => h.document)).toEqual(['dok-5']);
  });

  it('a search batch larger than the pool does not fail every request waiting for a connection', async () => {
    const d = dataset('pgvector/small-pool', 3, { filters: {} });
    const generation = 'g-20261123-small-pool';
    await fill(d, generation, [
      {
        id: 'frist',
        title: 'Frist',
        fields: {},
        chunks: [
          {
            id: 'frist-0',
            position: 0,
            text: 'Søknadsfristen for tilskudd er 1. mars.',
            metadata: {},
            vector: [1, 0, 0],
          },
        ],
        phrases: [],
      },
    ]);
    const small = new pg.Pool({
      ...primary.source,
      user: 'knowledge_api',
      options: `-c role=${knowledgeRoles.reader}`,
      max: 2,
      connectionTimeoutMillis: 200,
    });
    let slow = false;
    small.on('connect', (client) => {
      client.on('error', () => undefined);
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      Object.assign(client, {
        query: async (...args: unknown[]) => {
          if (slow) await new Promise((resolve) => setTimeout(resolve, 50));
          return query(...args);
        },
      });
    });
    try {
      const connection = connectionOf(
        readEngine({ reader: small }, () => ({
          embed: async (texts) => texts.map(() => [1, 0, 0]),
        })),
      );
      await connection.search(
        routed(d, generation),
        [{ query: 'tilskudd', profile: 'content' }],
        signal,
      );
      slow = true;
      const results = await connection.search(
        routed(d, generation),
        Array.from({ length: 10 }, (_, i) => ({
          query: `tilskudd ${i}`,
          profile: 'content',
          limit: 3,
        })),
        signal,
      );
      expect(results.map((r) => r.warning)).toEqual(Array(10).fill(undefined));
      expect(results.every((r) => r.hits[0]?.document === 'frist')).toBe(true);
    } finally {
      await small.end();
    }
  });
});
