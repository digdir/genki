import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptedConverters,
  settingsHash,
  type ConverterKey,
  type DatasetConfig,
  type KnowledgeConnection,
} from '@genai/port-knowledge';
import { stopPostgres } from '@genai/providers-postgres/testing';
import {
  knowledgeConversionsOf,
  migrateKnowledgeServer,
  openKnowledgePools,
  pgvectorEngine,
  setUpKnowledgeServer,
  type PgvectorDatasetOptions,
} from './index.js';
import { convertDeadLetters } from './read-functions.js';

type Dataset = DatasetConfig<PgvectorDatasetOptions>;

const signal = new AbortController().signal;
const endpoint = { options: { connection: 'knowledge' as const }, timeoutMs: 5000 };
const loginPassword = randomBytes(12).toString('hex');

/** The worker's own Docling, as the API passes it. */
const current: ConverterKey = {
  converter: 'docling',
  version: '2.146.0',
  settings: { pipeline: 'standard' },
};
/** The seeded KUDOS export's Docling: another version, kept all the same. */
const seed: ConverterKey = { converter: 'docling', version: '2.0.0', settings: {} };
const textLayer: ConverterKey = { converter: 'text-layer', version: '1', settings: {} };

let container: StartedPostgreSqlContainer;
let admin: pg.Pool;
let worker: ReturnType<typeof openKnowledgePools>;
let api: ReturnType<typeof openKnowledgePools>;
let owner: pg.Pool;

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
  owner = worker.pools.owner as pg.Pool;
  await migrateKnowledgeServer(owner);
}, 180_000);

afterAll(async () => {
  await worker?.close();
  await api?.close();
  await admin?.end();
  await stopPostgres(container);
});

let datasets = 0;
const newDataset = () => `digdir/conversions-${++datasets}`;
const sha = () => randomBytes(32).toString('hex');
let changes = 0;

interface RecordOptions {
  owners?: string[];
  state?: 'stored' | 'skipped' | 'failed' | 'deleted';
  reason?: string;
}

/** A record of a dataset holding these files, each read by a converter. */
const record = async (dataset: string, id: string, files: string[], o: RecordOptions = {}) => {
  const change = ++changes;
  await owner.query(
    `insert into src_documents (dataset, id, owners, record, metadata_hash, state, reason, change)
     values ($1, $2, $3, '{}', 'h', $4, $5, $6)`,
    [dataset, id, o.owners ?? ['pipeline-a'], o.state ?? 'stored', o.reason ?? null, change],
  );
  for (const [i, sha256] of files.entries())
    await owner.query(
      `insert into src_files (dataset, document, file, sha256, state, change, converts)
       values ($1, $2, $3, $4, 'stored', $5, true)`,
      [dataset, id, `file-${i}.pdf`, sha256, change],
    );
};

interface ConversionOptions {
  derivation?: { name: string; version: number };
  pages?: number | null;
  blankEnd?: number | null;
  failure?: string;
}

const conversion = async (sha256: string, key: ConverterKey, o: ConversionOptions = {}) => {
  const derivation =
    o.derivation ??
    (key.converter === 'text-layer'
      ? { name: 'text-layer', version: 1 }
      : { name: 'docling-pages', version: 1 });
  const pages = o.pages === undefined ? 10 : o.pages;
  await owner.query(
    `insert into src_conversions (sha256, converter, version, settings_hash, settings, derivation,
       derivation_version, pages, page_count, blank_end, failure)
     values ($1, $2, $3, $4, $5, $6, $7, '{}', $8, $9, $10)`,
    [
      sha256,
      key.converter,
      key.version,
      settingsHash(key.settings),
      JSON.stringify(key.settings),
      derivation.name,
      derivation.version,
      pages,
      o.blankEnd === undefined ? (pages === null ? null : 0) : o.blankEnd,
      o.failure ?? null,
    ],
  );
};

const connection = () =>
  pgvectorEngine({ knowledge: api.pools }).adapter.connect(
    endpoint as never,
  ) as KnowledgeConnection<PgvectorDatasetOptions>;

const config = (id: string): Dataset => ({ id, filters: {}, options: {}, allowed: [id] });

const stateOf = async (dataset: string) => {
  const read = connection().conversionState;
  if (!read) throw new Error('the pgvector connection counts no conversions');
  return read(config(dataset), current, signal);
};

/** A pgboss job table as pg-boss installs it, with the columns the count reads. */
const installJobs = async () => {
  await owner.query(`create schema if not exists pgboss`);
  await owner.query(
    `create table if not exists pgboss.job (id bigserial, name text, state text, data jsonb)`,
  );
};

const deadLetter = async (file: string, dataset: string, state = 'created') => {
  await owner.query(`insert into pgboss.job (name, state, data) values ($1, $2, $3)`, [
    convertDeadLetters,
    state,
    JSON.stringify({ run: 'r-1', tenant: '991825827', file, dataset, record: '1' }),
  ]);
};

/** Every file the worker's paged question gives, over all of a dataset's pipelines. */
const workerFiles = async (
  dataset: string,
  pipelines: string[],
  question: 'replaceable' | 'short',
) => {
  const conversions = knowledgeConversionsOf(worker.pools.writer as pg.Pool);
  const files = new Set<string>();
  for (const pipeline of pipelines) {
    const records =
      question === 'replaceable'
        ? await conversions.replaceable(dataset, pipeline, acceptedConverters, '0', 1000)
        : await conversions.short(dataset, pipeline, acceptedConverters, '0', 1000, current);
    for (const r of records) for (const f of r.files) files.add(f.sha256);
  }
  return files.size;
};

describe('kn_conversion_state', () => {
  it('counts no failed files when the knowledge server has no job queue', async () => {
    const dataset = newDataset();
    await record(dataset, 'a', [sha()]);
    expect((await stateOf(dataset)).failed).toBeNull();
  });

  it("counts the dataset's stored conversions per converter, version, settings and derivation", async () => {
    const dataset = newDataset();
    const [a, b, c] = [sha(), sha(), sha()];
    await record(dataset, 'a', [a, b]);
    await record(dataset, 'b', [c]);
    await conversion(a, textLayer);
    await conversion(b, textLayer);
    await conversion(b, current);
    await conversion(c, current, { failure: 'unsupported_type', pages: 0 });
    const state = await stateOf(dataset);
    expect(state.conversions).toEqual([
      {
        converter: 'docling',
        version: '2.146.0',
        settings: { pipeline: 'standard' },
        settingsHash: settingsHash(current.settings),
        derivation: { name: 'docling-pages', version: 1 },
        files: 2,
        refused: 1,
      },
      {
        converter: 'text-layer',
        version: '1',
        settings: {},
        settingsHash: settingsHash({}),
        derivation: { name: 'text-layer', version: 1 },
        files: 2,
        refused: 0,
      },
    ]);
  });

  it("counts only the dataset's own files among conversions shared with another dataset", async () => {
    const [mine, other] = [newDataset(), newDataset()];
    const [shared, theirs] = [sha(), sha()];
    await record(mine, 'a', [shared]);
    await record(other, 'a', [shared, theirs]);
    await conversion(shared, textLayer);
    await conversion(theirs, textLayer);
    const state = await stateOf(mine);
    expect(state.conversions.map((c) => c.files)).toEqual([1]);
    expect(state.textLayerOnly).toBe(1);
  });

  it('counts each file once when two documents hold the same sha256', async () => {
    const dataset = newDataset();
    const file = sha();
    await record(dataset, 'a', [file]);
    await record(dataset, 'b', [file], { owners: ['pipeline-b'] });
    await conversion(file, textLayer);
    const state = await stateOf(dataset);
    expect(state.conversions.map((c) => c.files)).toEqual([1]);
    expect(state.textLayerOnly).toBe(1);
  });

  it("counts files with only a text-layer conversion as replaceable, equal to the worker's replaceable list", async () => {
    const dataset = newDataset();
    const [onlyText, both, docling, partsOnly, skipped, failedRecord, otherPipeline] = [
      sha(),
      sha(),
      sha(),
      sha(),
      sha(),
      sha(),
      sha(),
    ];
    await record(dataset, 'a', [onlyText, both, docling]);
    await record(dataset, 'b', [partsOnly]);
    await record(dataset, 'c', [skipped], { state: 'skipped', reason: 'no_text' });
    await record(dataset, 'd', [failedRecord], { state: 'failed' });
    await record(dataset, 'e', [otherPipeline], { owners: ['pipeline-b'] });
    for (const file of [onlyText, both, skipped, failedRecord, otherPipeline])
      await conversion(file, textLayer);
    await conversion(both, seed);
    await conversion(docling, current);
    // Docling's parts never count as its pages (ADR 0055): the file is still text layer only.
    await conversion(partsOnly, textLayer);
    await conversion(partsOnly, current, { derivation: { name: 'docling-parts', version: 3 } });
    const state = await stateOf(dataset);
    expect(state.textLayerOnly).toBe(4);
    expect(state.textLayerOnly).toBe(
      await workerFiles(dataset, ['pipeline-a', 'pipeline-b'], 'replaceable'),
    );
  });

  it("counts files whose one kept Docling conversion is cut short, equal to the worker's short list", async () => {
    const dataset = newDataset();
    const [cut, full, twoKept, refused, unmeasured, otherPipeline] = [
      sha(),
      sha(),
      sha(),
      sha(),
      sha(),
      sha(),
    ];
    await record(dataset, 'a', [cut, full, twoKept]);
    await record(dataset, 'b', [refused, unmeasured]);
    await record(dataset, 'c', [otherPipeline], { owners: ['pipeline-b'] });
    await conversion(cut, seed, { pages: 100, blankEnd: 50 });
    await conversion(full, seed, { pages: 100, blankEnd: 5 });
    await conversion(twoKept, seed, { pages: 100, blankEnd: 50 });
    await conversion(twoKept, { ...seed, version: '2.1.0' }, { pages: 100, blankEnd: 0 });
    await conversion(refused, seed, { pages: 0, failure: 'timeout' });
    await conversion(unmeasured, seed, { pages: null });
    await conversion(otherPipeline, seed, { pages: 20, blankEnd: 10 });
    const state = await stateOf(dataset);
    expect(state.short).toBe(2);
    expect(state.short).toBe(await workerFiles(dataset, ['pipeline-a', 'pipeline-b'], 'short'));
  });

  it("does not count a file as short once the worker's current Docling key has converted it", async () => {
    const dataset = newDataset();
    const [own, ownElsewhere] = [sha(), sha()];
    await record(dataset, 'a', [own, ownElsewhere]);
    await conversion(own, current, { pages: 100, blankEnd: 50 });
    await conversion(ownElsewhere, seed, { pages: 100, blankEnd: 50 });
    await conversion(ownElsewhere, current, { pages: 100, blankEnd: 0 });
    expect((await stateOf(dataset)).short).toBe(0);
    expect(await workerFiles(dataset, ['pipeline-a'], 'short')).toBe(0);
  });

  it("counts the dataset's files whose conversion has no page count yet as not measured", async () => {
    const dataset = newDataset();
    const [measured, unmeasured, elsewhere] = [sha(), sha(), sha()];
    await record(dataset, 'a', [measured, unmeasured]);
    await record(newDataset(), 'a', [elsewhere]);
    await conversion(measured, seed);
    await conversion(unmeasured, seed, { pages: null });
    await conversion(unmeasured, textLayer, { pages: null });
    await conversion(elsewhere, seed, { pages: null });
    expect((await stateOf(dataset)).unmeasured).toBe(1);
  });

  it('counts a dead convert job on a file the dataset shares with another dataset in both datasets', async () => {
    await installJobs();
    const [mine, other] = [newDataset(), newDataset()];
    const [shared, ownFile] = [sha(), sha()];
    await record(mine, 'a', [shared, ownFile]);
    await record(other, 'a', [shared]);
    // The job names only the dataset that sent it.
    await deadLetter(shared, other);
    await deadLetter(ownFile, mine, 'retry');
    expect((await stateOf(mine)).failed).toBe(2);
    expect((await stateOf(other)).failed).toBe(1);
  });

  it('counts a file with two dead convert jobs once', async () => {
    await installJobs();
    const dataset = newDataset();
    const file = sha();
    await record(dataset, 'a', [file]);
    await deadLetter(file, dataset);
    await deadLetter(file, dataset, 'retry');
    expect((await stateOf(dataset)).failed).toBe(1);
  });

  it('leaves out dead convert jobs on files the dataset does not hold', async () => {
    await installJobs();
    const dataset = newDataset();
    const [held, notHeld, done] = [sha(), sha(), sha()];
    await record(dataset, 'a', [held, done]);
    await record(newDataset(), 'a', [notHeld]);
    await deadLetter(notHeld, dataset);
    await deadLetter(held, dataset);
    // A dead letter already worked or deleted is not open.
    await deadLetter(done, dataset, 'completed');
    await owner.query(
      `insert into pgboss.job (name, state, data) values ('other.dead', 'created', $1)`,
      [JSON.stringify({ file: held })],
    );
    expect((await stateOf(dataset)).failed).toBe(1);
  });

  it('the reader runs kn_conversion_state only for a dataset kn_allowed allows', async () => {
    const dataset = newDataset();
    await record(dataset, 'a', [sha()]);
    const read = connection().conversionState;
    await expect(
      read?.({ ...config(dataset), allowed: ['digdir/annet'] }, current, signal),
    ).rejects.toMatchObject({ code: 'forbidden' });
    // Straight to the function, with another dataset allowed in the transaction.
    const client = await (api.pools.reader as pg.Pool).connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.datasets', $1, true)`, ['["digdir/annet"]']);
      await expect(
        client.query(`select kn_conversion_state($1, '[]', 0.05, 'docling', '1', 'h')`, [dataset]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('rollback');
      client.release();
    }
    // And the reader still reads no table, the job queue's included.
    await installJobs();
    for (const table of ['src_conversions', 'src_files', 'pgboss.job'])
      await expect(
        (api.pools.reader as pg.Pool).query(`select count(*) from ${table}`),
      ).rejects.toMatchObject({ code: '42501' });
  });

  it('a knowledge server without kn_conversion_state answers that it cannot count conversions yet', async () => {
    const dataset = newDataset();
    await record(dataset, 'a', [sha()]);
    await owner.query(`drop function kn_conversion_state(text, jsonb, numeric, text, text, text)`);
    try {
      await expect(stateOf(dataset)).rejects.toMatchObject({ code: 'unsupported' });
    } finally {
      await migrateKnowledgeServer(owner);
    }
    expect((await stateOf(dataset)).conversions).toEqual([]);
  });
});
