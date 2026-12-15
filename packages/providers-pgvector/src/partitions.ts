import { createHash } from 'node:crypto';
import { KnowledgeError, kindsOf, type DatasetConfig } from '@genai/port-knowledge';
import type { Pool, PoolClient } from 'pg';
import { knowledgeRoles } from './knowledge-setup.js';
import { privateSpaceMigrations } from './private-space.js';
import { readFunctionMigrations } from './read-functions.js';

export interface PartitionOptions {
  lockTimeoutMs?: number;
}

export type GenerationState = 'standalone' | 'attached' | 'detaching';

export const knowledgeTables = ['kn_docs', 'kn_chunks', 'kn_phrases'] as const;
type KnowledgeTable = (typeof knowledgeTables)[number];

const defaultLockTimeoutMs = 5000;
const generationId = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Document records (ADR 0042, "What is stored"): one row per document and dataset, owned by the
 * pipelines that list it; its files; tombstones of deleted documents, holding only the id's hash and
 * the date; and the dataset's change sequence. `kn_applied` keeps the change each generation has
 * applied for each document, stored or skipped, so its data version can be read.
 */
const recordMigrations: string[] = [
  `create table if not exists src_changes (
     dataset text primary key,
     last_change bigint not null default 0
   )`,
  `create table if not exists src_documents (
     number bigserial unique,
     dataset text not null,
     id text not null,
     owners text[] not null,
     record jsonb not null,
     metadata_hash text not null,
     state text check (state in ('stored', 'skipped', 'failed', 'deleted')),
     reason text,
     last_seen timestamptz not null default now(),
     missing integer not null default 0,
     gone integer not null default 0,
     earlier_ids text[] not null default '{}',
     change bigint not null,
     primary key (dataset, id)
   )`,
  `create index if not exists src_documents_earlier on src_documents using gin (earlier_ids)`,
  `create index if not exists src_documents_change on src_documents (dataset, change)`,
  `create table if not exists src_files (
     dataset text not null,
     document text not null,
     file text not null,
     sha256 text,
     fetch_from jsonb not null default '{}',
     state text check (state in ('stored', 'skipped', 'failed')),
     change bigint not null,
     primary key (dataset, document, file),
     foreign key (dataset, document) references src_documents (dataset, id) on delete cascade
   )`,
  `create table if not exists src_tombstones (
     dataset text not null,
     id_hash text not null,
     deleted_on date not null,
     primary key (dataset, id_hash)
   )`,
  `create table if not exists kn_applied (
     generation text not null,
     dataset text not null,
     id text not null,
     change bigint not null,
     primary key (generation, id)
   )`,
  `alter table kn_generations add column if not exists data_version bigint not null default 0`,
  // The first nightly recall@10 of a generation, reset by a REINDEX (ADR 0042, "Heavy work").
  `alter table kn_generations add column if not exists recall_baseline double precision`,
  `alter table src_documents add column if not exists gone_run text`,
  // An HTML page's sha256 at its first index fetch, with the record's change then (issue 1306).
  `alter table src_documents add column if not exists first_fetch jsonb`,
  `alter table kn_applied add column if not exists applied_at timestamptz not null default now()`,
  // Stored conversions (ADR 0042, "What is stored"): per-page markdown, shared by every dataset.
  `create table if not exists src_conversions (
     sha256 text not null,
     converter text not null,
     version text not null,
     settings_hash text not null,
     settings jsonb not null default '{}',
     derivation text not null,
     derivation_version integer not null,
     pages text[] not null,
     output_path text,
     created_at timestamptz not null default now(),
     primary key (sha256, converter, version, settings_hash, derivation, derivation_version)
   )`,
  // A record waiting on a file's conversion: open work of its run until the conversion is stored.
  `create table if not exists src_conversion_waits (
     key text not null,
     dataset text not null,
     record bigint not null,
     generation text not null,
     run text not null,
     tenant text not null,
     primary key (key, dataset, record)
   )`,
  `create index if not exists src_conversion_waits_run on src_conversion_waits (run)`,
  `alter table src_conversion_waits add column if not exists created_at timestamptz not null default now()`,
  // One row per convert key, locked by the waits and the conversion that ends them.
  `create table if not exists src_conversion_keys (key text primary key)`,
  `create index if not exists src_conversion_waits_record on src_conversion_waits (dataset, record)`,
  // Every chunk names its file by name and sha256 (ADR 0042, "Identity and chunks").
  `alter table kn_chunks add column if not exists file_sha256 text`,
  // A converter's refusal, stored with no pages so the file is skipped and not converted again.
  `alter table src_conversions add column if not exists failure text`,
  // Files a converter reads get stored conversions; HTML and plain text are read by the index job.
  `alter table src_files add column if not exists converts boolean not null default false`,
  // Page count and blank end per conversion, so short files need no pages (issue 749).
  `alter table src_conversions add column if not exists page_count integer`,
  `alter table src_conversions add column if not exists blank_end integer`,
  // A conversion's number, which its units and chunks name (ADR 0055, "Units and storage"). A
  // nullable column, then its sequence as the default, so the seeded table is not rewritten under
  // the lock; rows stored before keep no number. The unique index is built in this transaction.
  `alter table src_conversions add column if not exists id bigint`,
  `create sequence if not exists src_conversions_id_seq owned by src_conversions.id`,
  `alter table src_conversions alter column id set default nextval('src_conversions_id_seq')`,
  `create unique index if not exists src_conversions_id on src_conversions (id)`,
  // A parts conversion's parts, one row per unit: a page of a PDF.
  `create table if not exists src_conversion_units (
     conversion bigint not null references src_conversions (id) on delete cascade,
     unit integer not null,
     kind text not null,
     label text,
     width real,
     height real,
     text_start integer,
     text_end integer,
     unit_to integer not null,
     seq_from integer not null,
     seq_to integer not null,
     parts jsonb not null,
     primary key (conversion, unit)
   )`,
];

const migrations: string[] = [
  `create table if not exists kn_generations (
     generation text primary key,
     dataset text not null,
     recipe jsonb not null default '{}',
     state text not null check (state in ('standalone', 'attached', 'detaching')),
     created_at timestamptz not null default now()
   )`,
  `create index if not exists kn_generations_dataset on kn_generations (dataset)`,
  `create table if not exists kn_docs (
     dataset text not null,
     generation text not null,
     id text not null,
     title text,
     url text,
     fields jsonb not null default '{}',
     fields_text text not null default '',
     config regconfig not null,
     title_tsv tsvector generated always as (to_tsvector(config, coalesce(title, ''))) stored,
     tsv tsvector generated always as (to_tsvector(config, coalesce(title, '') || ' ' || fields_text)) stored,
     primary key (generation, id)
   ) partition by list (generation)`,
  `create index if not exists kn_docs_tsv on kn_docs using gin (tsv)`,
  `create index if not exists kn_docs_title_tsv on kn_docs using gin (title_tsv)`,
  `create table if not exists kn_chunks (
     dataset text not null,
     generation text not null,
     id text not null,
     doc_id text not null,
     position integer not null,
     text text not null,
     metadata jsonb not null default '{}',
     file text,
     page_from integer,
     page_to integer,
     heading_path text[],
     config regconfig not null,
     tsv tsvector generated always as (to_tsvector(config, text)) stored,
     vec halfvec,
     primary key (generation, id)
   ) partition by list (generation)`,
  `create index if not exists kn_chunks_doc on kn_chunks (generation, doc_id, position)`,
  `create index if not exists kn_chunks_tsv on kn_chunks using gin (tsv)`,
  `create table if not exists kn_phrases (
     dataset text not null,
     generation text not null,
     id text not null,
     doc_id text not null,
     chunk_id text not null,
     text text not null,
     config regconfig not null,
     tsv tsvector generated always as (to_tsvector(config, text)) stored,
     vec halfvec,
     primary key (generation, id)
   ) partition by list (generation)`,
  `create index if not exists kn_phrases_doc on kn_phrases (generation, doc_id)`,
  `create index if not exists kn_phrases_tsv on kn_phrases using gin (tsv)`,
  // Range filter values: a scalar of the declared type, or null, so a bad value never fails a write.
  `create or replace function kn_int(v jsonb) returns bigint
     language sql immutable parallel safe
     as $$ select case
       when jsonb_typeof(v) = 'number' and abs((v #>> '{}')::numeric) < 1e18
         and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
       then (v #>> '{}')::numeric::bigint end $$`,
  `create or replace function kn_text(v jsonb) returns text
     language sql immutable parallel safe
     as $$ select case when jsonb_typeof(v) = 'string' then v #>> '{}' end $$`,
  ...recordMigrations,
  `grant select, insert, update, delete on kn_docs, kn_chunks, kn_phrases to ${knowledgeRoles.writer}`,
  `grant select on kn_generations to ${knowledgeRoles.writer}`,
  `grant update (recipe, data_version) on kn_generations to ${knowledgeRoles.writer}`,
  `grant select, insert, update, delete on src_changes, src_documents, src_files, src_tombstones, kn_applied, src_conversions, src_conversion_waits, src_conversion_keys, src_conversion_units to ${knowledgeRoles.writer}`,
  `grant usage, select on sequence src_documents_number_seq, src_conversions_id_seq to ${knowledgeRoles.writer}`,
  // Functions are executable by PUBLIC when created; the reader reaches data only through the read functions.
  `revoke execute on function kn_int(jsonb), kn_text(jsonb) from public`,
  `grant execute on function kn_int(jsonb), kn_text(jsonb) to ${knowledgeRoles.writer}`,
  ...readFunctionMigrations(knowledgeRoles.reader),
  // Kept documents' chunks, one partition per organisation (ADR 0077).
  ...privateSpaceMigrations(knowledgeRoles.reader),
];

const relationExists = `select to_regclass($1) is not null as applied`;
const columnExists = `select exists (select 1 from pg_attribute
   where attrelid = to_regclass($1) and attname = $2 and not attisdropped) as applied`;
const sequenceDefault = `select exists (select 1 from pg_attrdef d
   join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = to_regclass($1) and a.attname = $2
     -- The default's dependency on its sequence: pg_get_expr would lock the table to print it.
     and exists (select 1 from pg_depend p
       where p.classid = 'pg_attrdef'::regclass and p.objid = d.oid
         and p.refobjid = to_regclass($3))) as applied`;

/** Catalog checks for steps already applied, skipped since their DDL locks before it looks (ADR 0055). */
const appliedChecks: [RegExp, string][] = [
  [/^create table if not exists (\w+)/, relationExists],
  [/^create (?:unique )?index if not exists (\w+)/, relationExists],
  [/^create sequence if not exists (\w+)/, relationExists],
  [/^alter table (\w+) add column if not exists (\w+)/, columnExists],
  [/^alter table (\w+) alter column (\w+) set default nextval\('(\w+)'\)$/, sequenceDefault],
];

/** True when the step's effect is already in the catalog; false for steps that run every time. */
const applied = async (client: PoolClient, sql: string) => {
  for (const [pattern, check] of appliedChecks) {
    const match = pattern.exec(sql);
    if (!match) continue;
    const { rows } = await client.query<{ applied: boolean }>(check, match.slice(1));
    return rows[0]?.applied === true;
  }
  return false;
};

/** Runs at a worker's first knowledge use; like partition DDL it gives up after `lockTimeoutMs` rather than queue writes behind it. */
export const migrateKnowledgeServer = async (owner: Pool, options: PartitionOptions = {}) => {
  const client = await owner.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('lock_timeout', $1, true)`, [
      `${options.lockTimeoutMs ?? defaultLockTimeoutMs}ms`,
    ]);
    await client.query(`select pg_advisory_xact_lock(hashtext('genai-knowledge-server-migrate'))`);
    for (const sql of migrations) if (!(await applied(client, sql))) await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw busy(error);
  } finally {
    client.release();
  }
};

const hash = (value: string, length = 12) =>
  createHash('sha256').update(value).digest('hex').slice(0, length);

export const partitionOf = (table: KnowledgeTable | string, generation: string) =>
  `${table}_g_${hash(generation)}`;

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const checkedGeneration = (generation: string) => {
  if (!generationId.test(generation))
    throw new KnowledgeError('bad_request', `${generation} is not a valid generation id`);
  return generation;
};

const onClient = async <T>(db: Pool | PoolClient, run: (client: PoolClient) => Promise<T>) => {
  if (!('release' in db)) {
    const client = await db.connect();
    try {
      return await run(client);
    } finally {
      client.release();
    }
  }
  return run(db);
};

const busy = (error: unknown) =>
  (error as { code?: string }).code === '55P03'
    ? new KnowledgeError('unavailable', 'the knowledge server is busy, try again')
    : error;

/** Partition DDL waits at most `lockTimeoutMs` for a lock, after finishing any detach a cancel left pending. */
const partitionDdl = <T>(
  db: Pool | PoolClient,
  options: PartitionOptions,
  run: (client: PoolClient) => Promise<T>,
) =>
  onClient(db, async (client) => {
    await client.query(`select set_config('lock_timeout', $1, false)`, [
      `${options.lockTimeoutMs ?? defaultLockTimeoutMs}ms`,
    ]);
    try {
      const { rows } = await client.query<{ parent: string; child: string }>(
        `select p.relname as parent, c.relname as child from pg_inherits i
           join pg_class p on p.oid = i.inhparent join pg_class c on c.oid = i.inhrelid
           where i.inhdetachpending and p.relname = any($1)`,
        [[...knowledgeTables]],
      );
      for (const row of rows) {
        try {
          await client.query(`alter table ${row.parent} detach partition ${row.child} finalize`);
        } catch (error) {
          // A detach a long read still holds back is finished by a later call; it never stops this one.
          if ((error as { code?: string }).code !== '55P03') throw error;
        }
      }
      return await run(client);
    } catch (error) {
      throw busy(error);
    } finally {
      await client.query(`reset lock_timeout`).catch(() => undefined);
    }
  });

export const generationOf = async (db: Pool | PoolClient, generation: string) =>
  (
    await db.query<{ dataset: string; state: GenerationState }>(
      `select dataset, state from kn_generations where generation = $1`,
      [generation],
    )
  ).rows[0];

/**
 * Adds to a generation table the nullable columns its parent gained after it was made `like` it,
 * such as the chunk columns of parts (issue 635), so it can attach: a partition needs every column
 * of its parent.
 */
const addParentColumns = async (client: PoolClient, parent: string, child: string) => {
  const { rows } = await client.query<{ name: string; type: string }>(
    `select quote_ident(p.attname) as name, format_type(p.atttypid, p.atttypmod) as type
       from pg_attribute p
      where p.attrelid = to_regclass($1) and p.attnum > 0 and not p.attisdropped
        and not exists (select 1 from pg_attribute c
                         where c.attrelid = to_regclass($2) and c.attname = p.attname
                           and not c.attisdropped)
      order by p.attnum`,
    [parent, child],
  );
  if (rows.length > 0)
    await client.query(
      `alter table ${child} ${rows.map((r) => `add column ${r.name} ${r.type}`).join(', ')}`,
    );
};

const attached = async (client: PoolClient, table: string) =>
  Boolean(
    (await client.query(`select 1 from pg_inherits where inhrelid = to_regclass($1)`, [table]))
      .rowCount,
  );

export const recipeOf = (dataset: DatasetConfig) => ({
  ...(dataset.embedding ? { embedding: dataset.embedding } : {}),
  textSearchConfig:
    (dataset.options as { textSearchConfig?: string } | undefined)?.textSearchConfig ?? 'norwegian',
});

/** A new generation starts as standalone tables with the parents' columns and its own bounds. */
export const prepareGeneration = (
  owner: Pool | PoolClient,
  dataset: DatasetConfig,
  generation: string,
  options: PartitionOptions = {},
) =>
  partitionDdl(owner, options, async (client) => {
    checkedGeneration(generation);
    const known = await generationOf(client, generation);
    if (known && known.dataset !== dataset.id)
      throw new KnowledgeError(
        'bad_request',
        `generation ${generation} belongs to another dataset`,
      );
    if (known) return;
    await client.query('begin');
    try {
      for (const table of knowledgeTables) {
        const name = partitionOf(table, generation);
        await client.query(
          `create table ${name} (like ${table} including all excluding indexes)
             with (autovacuum_enabled = false)`,
        );
        await client.query(
          `alter table ${name} add constraint ${name}_bounds
             check (dataset = ${literal(dataset.id)} and generation = ${literal(generation)})`,
        );
        // Keys and per-document lookups up front, so each store replaces a document without a scan.
        await client.query(`alter table ${name} add primary key (generation, id)`);
        // Index jobs fill it before it is attached: rows only, never its definition (ADR 0042).
        await client.query(
          `grant select, insert, update, delete on ${name} to ${knowledgeRoles.writer}`,
        );
      }
      // `like` copies the parent's rule; the empty table takes the context line's at once.
      const chunks = partitionOf('kn_chunks', generation);
      const { rowCount } = await client.query(
        `select 1 from pg_attribute where attrelid = to_regclass($1) and attname = 'context_line' and not attisdropped`,
        [chunks],
      );
      if (rowCount) await searchContextLine(client, chunks);
      await client.query(
        `create index ${partitionOf('kn_chunks', generation)}_doc on ${partitionOf('kn_chunks', generation)} (generation, doc_id, position)`,
      );
      await client.query(
        `create index ${partitionOf('kn_phrases', generation)}_doc on ${partitionOf('kn_phrases', generation)} (generation, doc_id)`,
      );
      await client.query(
        `insert into kn_generations (generation, dataset, recipe, state) values ($1, $2, $3, 'standalone')`,
        [generation, dataset.id, JSON.stringify(recipeOf(dataset))],
      );
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  });

type WantedIndex = { name: string; sql: string };

const filterIndexesOf = (dataset: DatasetConfig, table: string): WantedIndex[] => {
  const kinds = Object.entries(dataset.filters).map(([field, f]) => [field, kindsOf(f)] as const);
  const wanted: WantedIndex[] = [];
  if (
    kinds.some(([, k]) =>
      k.some((kind) => kind === 'select' || kind === 'multiselect' || kind === 'boolean'),
    )
  )
    wanted.push({
      name: `${table}_fields`,
      sql: `create index if not exists ${table}_fields on ${table} using gin (fields jsonb_path_ops)`,
    });
  for (const [field, k] of kinds) {
    if (!k.includes('range')) continue;
    // Text ranges compare bytewise (collate "C"), as the read functions do, so they can use the index.
    const expression =
      dataset.valueTypes?.[field] === 'integer'
        ? `kn_int(fields -> ${literal(field)})`
        : `(kn_text(fields -> ${literal(field)}) collate "C")`;
    const name = `${table}_r_${hash(`${field}:${expression}`, 10)}`;
    wanted.push({
      name,
      sql: `create index if not exists ${name} on ${table} (${expression})`,
    });
  }
  return wanted;
};

/** On a partition searches read, indexes change concurrently so neither search nor writes wait for the build. */
const syncTableFilters = async (
  client: PoolClient,
  dataset: DatasetConfig,
  table: string,
  live = true,
) => {
  const concurrently = live ? ' concurrently' : '';
  const wanted = filterIndexesOf(dataset, table);
  const { rows } = await client.query<{ indexname: string; valid: boolean }>(
    `select c.relname as indexname, i.indisvalid as valid from pg_index i
       join pg_class c on c.oid = i.indexrelid
       where i.indrelid = to_regclass($1)
         and (c.relname = $1 || '_fields' or c.relname like $1 || '\\_r\\_%')`,
    [table],
  );
  // A concurrent build that was cut short leaves an invalid index, which `if not exists` would keep.
  for (const { indexname, valid } of rows)
    if (!valid || !wanted.some((w) => w.name === indexname))
      await client.query(`drop index${concurrently} if exists ${indexname}`);
  for (const index of wanted)
    await client.query(
      index.sql.replace('create index if not exists', `create index${concurrently} if not exists`),
    );
};

/** Adds and drops filter indexes on one dataset's partitions only. */
export const syncFilterIndexes = (
  owner: Pool | PoolClient,
  dataset: DatasetConfig,
  options: PartitionOptions = {},
) =>
  partitionDdl(owner, options, async (client) => {
    // One sync per dataset across worker processes, so two never build the same index at once.
    const key = `genai-knowledge-filters:${dataset.id}`;
    await client.query(`select pg_advisory_lock(hashtext($1))`, [key]);
    try {
      const { rows } = await client.query<{ generation: string }>(
        `select generation from kn_generations where dataset = $1 and state <> 'detaching'`,
        [dataset.id],
      );
      for (const { generation } of rows)
        await syncTableFilters(client, dataset, partitionOf('kn_docs', generation));
    } finally {
      await client.query(`select pg_advisory_unlock(hashtext($1))`, [key]);
    }
  });

/** Indexes a loaded generation like its parents, then attaches it without a scan; activating it is a catalog change. */
export const attachGeneration = (
  owner: Pool | PoolClient,
  dataset: DatasetConfig,
  generation: string,
  options: PartitionOptions = {},
) =>
  partitionDdl(owner, options, async (client) => {
    const known = await generationOf(client, checkedGeneration(generation));
    if (!known || known.dataset !== dataset.id)
      throw new KnowledgeError('bad_request', `generation ${generation} is not prepared`);
    if (known.state === 'attached') return;
    const dims = dataset.embedding?.dimensions;
    const docs = partitionOf('kn_docs', generation);
    const chunks = partitionOf('kn_chunks', generation);
    const phrases = partitionOf('kn_phrases', generation);
    const build = [
      `create index if not exists ${docs}_tsv on ${docs} using gin (tsv)`,
      `create index if not exists ${docs}_title_tsv on ${docs} using gin (title_tsv)`,
      `create index if not exists ${chunks}_doc on ${chunks} (generation, doc_id, position)`,
      `create index if not exists ${chunks}_tsv on ${chunks} using gin (tsv)`,
      `create index if not exists ${phrases}_doc on ${phrases} (generation, doc_id)`,
      `create index if not exists ${phrases}_tsv on ${phrases} using gin (tsv)`,
      ...(dims
        ? [chunks, phrases].map(
            (t) =>
              `create index if not exists ${t}_vec on ${t}
                 using hnsw ((vec::halfvec(${dims})) halfvec_cosine_ops) with (m = 16, ef_construction = 64)`,
          )
        : []),
    ];
    for (const table of [docs, chunks, phrases]) {
      const { rowCount } = await client.query(
        `select 1 from pg_constraint where conrelid = $1::regclass and contype = 'p'`,
        [table],
      );
      if (!rowCount) await client.query(`alter table ${table} add primary key (generation, id)`);
    }
    for (const sql of build) await client.query(sql);
    await syncTableFilters(client, dataset, docs, false);
    for (const table of knowledgeTables)
      if (!(await attached(client, partitionOf(table, generation)))) {
        await addParentColumns(client, table, partitionOf(table, generation));
        await client.query(
          `alter table ${table} attach partition ${partitionOf(table, generation)} for values in (${literal(generation)})`,
        );
      }
    await client.query(`update kn_generations set state = 'attached' where generation = $1`, [
      generation,
    ]);
  });

/** Detaches without blocking search, then drops; a detach that is cancelled is finished by the next DDL. */
export const dropGeneration = (
  owner: Pool | PoolClient,
  generation: string,
  options: PartitionOptions = {},
) =>
  partitionDdl(owner, options, async (client) => {
    const known = await generationOf(client, checkedGeneration(generation));
    if (!known) return;
    await client.query(`update kn_generations set state = 'detaching' where generation = $1`, [
      generation,
    ]);
    for (const table of knowledgeTables)
      if (await attached(client, partitionOf(table, generation)))
        await client.query(
          `alter table ${table} detach partition ${partitionOf(table, generation)} concurrently`,
        );
    for (const table of knowledgeTables)
      await client.query(`drop table if exists ${partitionOf(table, generation)}`);
    await client.query(`delete from kn_applied where generation = $1`, [generation]);
    await client.query(`delete from kn_generations where generation = $1`, [generation]);
  });

/** A dataset's record tables, emptied by its drop; shared conversions stay for their own cleanup. */
const datasetRecordTables = [
  'src_conversion_waits',
  'kn_applied',
  'src_files',
  'src_documents',
  'src_tombstones',
  'src_changes',
] as const;

/**
 * Drops a deleted dataset from the knowledge server (issue 250): each of its generations as
 * `dropGeneration` does, finishing a detach left pending, then its records in one transaction.
 */
export const dropDataset = async (owner: Pool, dataset: string, options: PartitionOptions = {}) => {
  const { rows } = await owner.query<{ generation: string }>(
    `select generation from kn_generations where dataset = $1 order by generation`,
    [dataset],
  );
  for (const { generation } of rows) await dropGeneration(owner, generation, options);
  await onClient(owner, async (client) => {
    try {
      await client.query('begin');
      for (const table of datasetRecordTables)
        await client.query(`delete from ${table} where dataset = $1`, [dataset]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  });
};

/** The columns a chunk made from parts fills (ADR 0055, "Chunks and reads"); a page chunk leaves them null. */
export const chunkPartsColumns = [
  ['conversion', 'bigint'],
  ['seq_from', 'integer'],
  ['seq_to', 'integer'],
  ['text_start', 'integer'],
  ['text_end', 'integer'],
  ['context_line', 'text'],
] as const;

/**
 * The full-text rule of a generation's chunks that have a context line (issue 636): the line is
 * searched with the text. With no line it is `to_tsvector(config, text)`, the rule of `kn_chunks`
 * and of generations made before it: no space is put before the text, since a leading space changes
 * how the parser reads a text that starts with a sign such as `~`.
 */
export const contextChunkTsv = `to_tsvector(config, coalesce(context_line || ' ', '') || text)`;

/** Whether the table's `tsv` searches its context line. */
const searchesContextLine = async (client: PoolClient, table: string) => {
  const { rows } = await client.query<{ expr: string }>(
    `select pg_get_expr(d.adbin, d.adrelid) as expr
       from pg_attrdef d
       join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
      where d.adrelid = to_regclass($1) and a.attname = 'tsv'`,
    [table],
  );
  return rows[0]?.expr.includes('context_line') ?? false;
};

/**
 * Gives an empty generation table that is not attached the full-text rule of the context line.
 * Only such a table is changed: a new rule rewrites a table with rows under its lock, on `kn_chunks`
 * every attached generation, and a generation keeps the index it was built with (ADR 0055).
 */
const searchContextLine = (client: PoolClient, table: string) =>
  client.query(`alter table ${table} alter column tsv set expression as (${contextChunkTsv})`);

/** How long the chunk columns step waits for its lock: searches queue behind it while it waits. */
const chunkColumnsLockTimeoutMs = 1000;

/**
 * Adds the chunk columns of parts to `kn_chunks` and to every generation table not yet attached,
 * which was made `like kn_chunks` before they were there (issue 635). It is not a step of the
 * server's migration, which every knowledge use waits for: adding a column to the partitioned
 * parent locks every attached partition, which searches read all day, so only a parts index job
 * waits for it. One statement a table, so the lock is taken once; nullable columns with no default
 * change only the catalog. A generation table that is still empty is also given the context line's
 * full-text rule (issue 636), which is cheap there; one with rows keeps its rule, since a new one
 * would rewrite it. Tables that have the columns take no lock, so it is cheap to run before
 * every parts write: a generation prepared while it ran gets its columns from the next run. False
 * when a lock was not had in `lockTimeoutMs`, 1 s by default, or another step holds its turn;
 * nothing is changed then.
 */
export const addChunkColumns = async (
  owner: Pool,
  options: PartitionOptions = {},
): Promise<boolean> => {
  const client = await owner.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('lock_timeout', $1, true)`, [
      `${options.lockTimeoutMs ?? chunkColumnsLockTimeoutMs}ms`,
    ]);
    const { rows: standalone } = await client.query<{ generation: string }>(
      `select generation from kn_generations where state = 'standalone' order by generation`,
    );
    // The parent last: its lock holds every attached partition, which searches read, so it is
    // taken only once every table being written has its columns.
    const tables = [...standalone.map((g) => partitionOf('kn_chunks', g.generation)), 'kn_chunks'];
    const changes: {
      table: string;
      missing: (typeof chunkPartsColumns)[number][];
      search: boolean;
    }[] = [];
    for (const table of tables) {
      const { rows } = await client.query<{ name: string }>(
        `select attname as name from pg_attribute
          where attrelid = to_regclass($1) and attnum > 0 and not attisdropped`,
        [table],
      );
      if (rows.length === 0) continue;
      const has = new Set(rows.map((r) => r.name));
      const missing = chunkPartsColumns.filter(([name]) => !has.has(name));
      // A generation given the column while still empty searches its context line too. The parent
      // keeps its rule, and a table with rows keeps it as well: a new rule would rewrite it under its
      // lock. Only a table that lacks the column is looked into, as it is altered anyway, so one
      // that has the columns takes no lock.
      const search =
        table !== 'kn_chunks' &&
        missing.some(([name]) => name === 'context_line') &&
        !(await searchesContextLine(client, table)) &&
        (await client.query(`select 1 from ${table} limit 1`)).rowCount === 0;
      if (missing.length > 0 || search) changes.push({ table, missing, search });
    }
    // One step at a time waits on a table lock, so searches queue behind one ALTER at most; another
    // step answers false at once and its job gives way.
    if (changes.length > 0) {
      const { rows } = await client.query<{ ok: boolean }>(
        `select pg_try_advisory_xact_lock(hashtext('genai-chunk-columns')) as ok`,
      );
      if (!rows[0]?.ok) {
        await client.query('rollback');
        return false;
      }
    }
    for (const { table, missing, search } of changes) {
      if (missing.length > 0)
        await client.query(
          `alter table ${table} ${missing
            .map(([name, type]) => `add column if not exists ${name} ${type}`)
            .join(', ')}`,
        );
      if (search) await searchContextLine(client, table);
    }
    await client.query('commit');
    return true;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    if ((error as { code?: string }).code === '55P03') return false;
    throw error;
  } finally {
    client.release();
  }
};
