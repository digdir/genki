import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { migrateKnowledgeServer, openKnowledgePools, setUpKnowledgeServer } from './index.js';
import { knowledgeRoles } from './knowledge-setup.js';
import {
  privateFetchSql,
  privatePartitionOf,
  privateRangeSql,
  privateSpaceReads,
  privateSpaceWriter,
  type PrivateChunk,
} from './private-space.js';

const loginPassword = 'login-pw';
const digdir = '991825827';
const nav = '889640782';
const kari = 'user:0b6c7a52-4a7e-4c9b-9a51-2f7d3c1e8a10';
const ingrid = 'user:5d1f0e2a-8c3b-4e6f-b7a9-1c2d3e4f5a6b';
/** Kari's project (#1188): its documents' chunks carry the project's scope. */
const project = 'project:pRoSjEkT1';
const model = 'text-embedding-3-small';

let container: StartedPostgreSqlContainer;
let admin: pg.Pool;
let worker: ReturnType<typeof openKnowledgePools>;
let api: ReturnType<typeof openKnowledgePools>;
let writer: ReturnType<typeof privateSpaceWriter>;
let reads: ReturnType<typeof privateSpaceReads>;

const vector = (seed: number) => Array.from({ length: 8 }, (_, i) => Math.sin(seed * 7 + i));

const chunks = (prefix: string, texts: string[], seed = 1): PrivateChunk[] =>
  texts.map((text, i) => ({
    id: `${prefix}#${i}`,
    position: i,
    page: i + 1,
    text,
    vector: vector(seed + i),
  }));

const asReader = async (sql: string, values: unknown[], settings: Record<string, string>) => {
  const client = await (api.pools.reader as pg.Pool).connect();
  try {
    await client.query('begin');
    for (const [key, value] of Object.entries(settings))
      await client.query(`select set_config($1, $2, true)`, [key, value]);
    return (await client.query(sql, values)).rows;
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

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  admin = new pg.Pool({ connectionString: container.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password '${loginPassword}'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  const source = {
    host: container.getHost(),
    port: container.getPort(),
    database: container.getDatabase(),
    password: loginPassword,
  };
  worker = openKnowledgePools({ ...source, user: 'knowledge_worker' }, 'worker');
  api = openKnowledgePools({ ...source, user: 'knowledge_api' }, 'api');
  await migrateKnowledgeServer(worker.pools.owner as pg.Pool);
  writer = privateSpaceWriter(worker.pools.writer as pg.Pool, worker.pools.owner as pg.Pool);
  reads = privateSpaceReads(api.pools.reader as pg.Pool);
  await writer.replace({
    tenant: digdir,
    scope: kari,
    document: 'kari-notat',
    model,
    chunks: chunks('kari-notat', ['Budsjettet for 2027 er 14 millioner kroner', 'Andre side'], 1),
  });
  await writer.replace({
    tenant: digdir,
    scope: ingrid,
    document: 'ingrid-notat',
    model,
    chunks: chunks('ingrid-notat', ['Budsjettet for 2027 er hemmelig hos Ingrid'], 1),
  });
  await writer.replace({
    tenant: digdir,
    scope: project,
    document: 'kari-mandat',
    model,
    chunks: chunks('kari-mandat', ['Mandatet for utredningen om budsjettet'], 2),
  });
  await writer.replace({
    tenant: nav,
    scope: kari,
    document: 'nav-notat',
    model,
    chunks: chunks('nav-notat', ['Budsjettet for 2027 i en annen organisasjon'], 1),
  });
}, 180_000);

afterAll(async () => {
  await worker?.close();
  await api?.close();
  await admin?.end();
  await stopPostgres(container);
});

describe('the private space on the knowledge server', () => {
  it('the reader role cannot select from the private space', async () => {
    for (const table of ['kn_private_chunks', privatePartitionOf(digdir)])
      expect(
        await refusal(() =>
          asReader(`select count(*) from ${table}`, [], {
            'app.tenant': digdir,
            'app.scopes': JSON.stringify([kari]),
          }),
        ),
        table,
      ).toBe('42501');
  });

  it('the private read function refuses a scope its connection did not set', async () => {
    const calls: [string, unknown[]][] = [
      [`select * from kn_private_search($1, $2, 'budsjett', null, null, 10)`, [digdir, [ingrid]]],
      [`select * from kn_private_fetch($1, $2, array['ingrid-notat#0'])`, [digdir, [ingrid]]],
      [`select * from kn_private_range($1, $2, 'ingrid-notat', 0, 5)`, [digdir, [ingrid]]],
      // Kari's own scope, asked for in another organisation than the connection's.
      [`select * from kn_private_search($1, $2, 'budsjett', null, null, 10)`, [nav, [kari]]],
    ];
    for (const [sql, values] of calls)
      expect(
        await refusal(() =>
          asReader(sql, values, { 'app.tenant': digdir, 'app.scopes': JSON.stringify([kari]) }),
        ),
        sql,
      ).toBe('42501');
    // No settings at all: nothing is allowed.
    expect(
      await refusal(() =>
        asReader(
          `select * from kn_private_search($1, $2, 'budsjett', null, null, 10)`,
          [digdir, [kari]],
          {},
        ),
      ),
    ).toBe('42501');
  });

  it('the read function refuses a project scope its connection did not set', async () => {
    const calls: [string, unknown[]][] = [
      [`select * from kn_private_search($1, $2, 'mandatet', null, null, 10)`, [digdir, [project]]],
      [
        `select * from kn_private_search($1, $2, 'mandatet', null, null, 10)`,
        [digdir, [kari, project]],
      ],
      [`select * from kn_private_fetch($1, $2, array['kari-mandat#0'])`, [digdir, [project]]],
      [`select * from kn_private_range($1, $2, 'kari-mandat', 0, 5)`, [digdir, [project]]],
    ];
    // A turn outside the project: the connection set Kari's own scope only.
    for (const [sql, values] of calls)
      expect(
        await refusal(() =>
          asReader(sql, values, { 'app.tenant': digdir, 'app.scopes': JSON.stringify([kari]) }),
        ),
        sql,
      ).toBe('42501');
    // A turn in another project of hers: that project's scope is not this one.
    expect(
      await refusal(() =>
        asReader(
          `select * from kn_private_search($1, $2, 'mandatet', null, null, 10)`,
          [digdir, [project]],
          { 'app.tenant': digdir, 'app.scopes': JSON.stringify([kari, 'project:annet']) },
        ),
      ),
    ).toBe('42501');
    // In the project's thread both are set, and the project's chunk is found.
    const inProject = await reads.search(
      { tenant: digdir, scopes: [kari, project] },
      { query: 'mandatet utredningen' },
    );
    expect(inProject.map((h) => [h.document, h.scope])).toEqual([['kari-mandat', project]]);
    const outside = await reads.search({ tenant: digdir, scopes: [kari] }, { query: 'mandatet' });
    expect(outside).toEqual([]);
  });

  it('another user in the same organisation never gets my documents in a search', async () => {
    const asIngrid = await reads.search(
      { tenant: digdir, scopes: [ingrid] },
      { query: 'budsjettet 2027', vector: vector(1), model },
    );
    expect(asIngrid.map((h) => h.document)).toEqual(['ingrid-notat']);
    const asKari = await reads.search(
      { tenant: digdir, scopes: [kari] },
      { query: 'budsjettet 2027', vector: vector(1), model },
    );
    expect(new Set(asKari.map((h) => h.document))).toEqual(new Set(['kari-notat']));
    expect(asKari[0]).toMatchObject({ document: 'kari-notat', page: 1, scope: kari });
  });

  it('the same person in another organisation has other kept documents', async () => {
    const inNav = await reads.search(
      { tenant: nav, scopes: [kari] },
      { query: 'budsjettet 2027', vector: vector(1), model },
    );
    expect(inNav.map((h) => h.document)).toEqual(['nav-notat']);
  });

  it('searches by words alone, and by vector only among chunks of the same model', async () => {
    const words = await reads.search({ tenant: digdir, scopes: [kari] }, { query: 'millioner' });
    expect(words.map((h) => h.id)).toEqual(['kari-notat#0']);
    const otherModel = await reads.search(
      { tenant: digdir, scopes: [kari] },
      { query: 'ingenting her', vector: vector(1), model: 'another-model' },
    );
    expect(otherModel).toEqual([]);
  });

  it('fetches and reads a range only inside the reach', async () => {
    expect(
      (
        await reads.fetch({ tenant: digdir, scopes: [kari] }, ['kari-notat#1', 'ingrid-notat#0'])
      ).map((h) => h.id),
    ).toEqual(['kari-notat#1']);
    expect(
      (await reads.range({ tenant: digdir, scopes: [kari] }, 'kari-notat', 0, 9)).map(
        (h) => h.page,
      ),
    ).toEqual([1, 2]);
    expect(await reads.range({ tenant: digdir, scopes: [kari] }, 'ingrid-notat', 0, 9)).toEqual([]);
  });

  it('a handler run twice leaves the same result', async () => {
    const doc = {
      tenant: digdir,
      scope: kari,
      document: 'to-ganger',
      model,
      chunks: chunks('to-ganger', ['Første', 'Andre'], 3),
    };
    await writer.replace(doc);
    await writer.replace(doc);
    const read = await reads.range({ tenant: digdir, scopes: [kari] }, 'to-ganger', 0, 9);
    expect(read.map((h) => h.id)).toEqual(['to-ganger#0', 'to-ganger#1']);
    await writer.remove(digdir, 'to-ganger');
    await writer.remove(digdir, 'to-ganger');
    await writer.remove('000000000', 'to-ganger');
    expect(await reads.range({ tenant: digdir, scopes: [kari] }, 'to-ganger', 0, 9)).toEqual([]);
  });

  it('plans a private search on the organisation partition and the scope index, never a sequential scan', async () => {
    const many = Array.from({ length: 400 }, (_, i) => `Notat nummer ${i} om budsjett og plan`);
    for (let u = 0; u < 20; u++)
      await writer.replace({
        tenant: digdir,
        scope: `user:other-${u}`,
        document: `other-${u}`,
        model,
        chunks: chunks(`other-${u}`, many, u),
      });
    const owner = worker.pools.owner as pg.Pool;
    await owner.query(`analyze kn_private_chunks`);
    const { rows } = await owner.query<{ sql: string }>(
      `select kn_private_search_sql($1, $2, 'budsjett', $3::halfvec, $4, 10) as sql`,
      // A turn in a project's thread reads two scopes: the person's own and the project's.
      [digdir, [kari, project], `[${vector(1).join(',')}]`, model],
    );
    const client = await owner.connect();
    let plan: string;
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      const explained = await client.query<{ 'QUERY PLAN': string }>(`explain ${rows[0]?.sql}`);
      plan = explained.rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      await client.query('rollback');
      client.release();
    }
    expect(plan).toContain(privatePartitionOf(digdir));
    expect(plan).not.toContain(privatePartitionOf(nav));
    expect(plan).not.toMatch(/Seq Scan/);
    expect(plan).toMatch(
      /Index (Only )?Scan using \w+ on kn_private_chunks_t_\w+|Bitmap Index Scan/,
    );
  });

  it('plans a private fetch and range on the organisation partition and an index, never a sequential scan', async () => {
    // Run after the search's plan test, which fills the partition with other users' chunks.
    const owner = worker.pools.owner as pg.Pool;
    await owner.query(`analyze kn_private_chunks`);
    const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const statements = {
      fetch: privateFetchSql(literal(digdir), `array[${literal(kari)}]`, `array['other-3#7']`),
      range: privateRangeSql(
        literal(digdir),
        `array[${literal(kari)}]`,
        literal('other-3'),
        '0',
        '9',
      ),
    };
    for (const [name, sql] of Object.entries(statements)) {
      const client = await owner.connect();
      let plan: string;
      try {
        await client.query('begin');
        await client.query('set local enable_seqscan = off');
        const explained = await client.query<{ 'QUERY PLAN': string }>(`explain ${sql}`);
        plan = explained.rows.map((r) => r['QUERY PLAN']).join('\n');
      } finally {
        await client.query('rollback');
        client.release();
      }
      expect(plan, name).toContain(privatePartitionOf(digdir));
      expect(plan, name).not.toContain(privatePartitionOf(nav));
      expect(plan, name).not.toMatch(/Seq Scan/);
      expect(plan, name).toMatch(
        /Index (Only )?Scan using \w+ on kn_private_chunks_t_\w+|Bitmap Index Scan/,
      );
    }
  });
});

describe("a private chunk's heading path (#1377)", () => {
  it('a chunk keeps its heading path through search, fetch and range; one without has none', async () => {
    await writer.replace({
      tenant: digdir,
      scope: kari,
      document: 'kari-rapport',
      model,
      chunks: [
        { id: 'kari-rapport#0', position: 0, text: 'Forord om rapporten', page: 1 },
        {
          id: 'kari-rapport#1',
          position: 1,
          text: 'Driftsresultatet var 42 millioner',
          page: 12,
          headingPath: ['3 Økonomi', '3.2 Drift'],
        },
      ],
    });
    const reach = { tenant: digdir, scopes: [kari] };

    const range = await reads.range(reach, 'kari-rapport', 0, 9);
    const fetched = await reads.fetch(reach, ['kari-rapport#1']);
    const found = await reads.search(reach, { query: 'driftsresultatet' });

    expect(range.map((h) => h.headingPath)).toEqual([undefined, ['3 Økonomi', '3.2 Drift']]);
    expect(fetched[0]?.headingPath).toEqual(['3 Økonomi', '3.2 Drift']);
    expect(found.find((h) => h.id === 'kari-rapport#1')?.headingPath).toEqual([
      '3 Økonomi',
      '3.2 Drift',
    ]);
    await writer.remove(digdir, 'kari-rapport');
  });

  it('the private search functions are recreated when their columns change', async () => {
    const owner = worker.pools.owner as pg.Pool;
    // The functions as the release before #1377 made them, without the heading path.
    const old = `id text, scope text, doc_id text, "position" integer, page integer, text text, score double precision`;
    await owner.query(
      `drop function kn_private_search(text, text[], text, halfvec, text, integer)`,
    );
    await owner.query(`drop function kn_private_fetch(text, text[], text[])`);
    await owner.query(`drop function kn_private_range(text, text[], text, integer, integer)`);
    await owner.query(`create function kn_private_search(p_tenant text, p_scopes text[], p_query text, p_vector halfvec, p_model text, p_limit integer)
      returns table (${old}) language sql as $$ select null::text, null::text, null::text, 0, 0, '', 0::float8 where false $$`);
    await owner.query(`create function kn_private_fetch(p_tenant text, p_scopes text[], p_ids text[])
      returns table (${old}) language sql as $$ select null::text, null::text, null::text, 0, 0, '', 0::float8 where false $$`);
    await owner.query(`create function kn_private_range(p_tenant text, p_scopes text[], p_doc text, p_from integer, p_to integer)
      returns table (${old}) language sql as $$ select null::text, null::text, null::text, 0, 0, '', 0::float8 where false $$`);

    await migrateKnowledgeServer(owner);

    const { rows } = await admin.query<{ name: string; result: string }>(
      `select p.proname as name, pg_get_function_result(p.oid) as result from pg_proc p
         where p.proname in ('kn_private_search', 'kn_private_fetch', 'kn_private_range') order by 1`,
    );
    expect(rows.map((r) => [r.name, r.result.includes('heading_path text[]')])).toEqual([
      ['kn_private_fetch', true],
      ['kn_private_range', true],
      ['kn_private_search', true],
    ]);
    // Still the reader's, and only through the check of its reach.
    expect(
      (await reads.range({ tenant: digdir, scopes: [kari] }, 'kari-notat', 0, 9)).map((h) => h.id),
    ).toEqual(['kari-notat#0', 'kari-notat#1']);
  });
});

describe('the reader role and the private space roles', () => {
  it('grants the reader only the private read functions', async () => {
    const { rows } = await admin.query<{ name: string }>(
      `select p.proname as name from pg_proc p
         where p.proname like 'kn_private%' and has_function_privilege($1, p.oid, 'execute')
         order by 1`,
      [knowledgeRoles.reader],
    );
    expect(rows.map((r) => r.name)).toEqual([
      'kn_private_fetch',
      'kn_private_range',
      'kn_private_search',
    ]);
  });
});
