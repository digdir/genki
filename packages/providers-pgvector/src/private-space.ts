import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { knowledgeRoles } from './knowledge-setup.js';

/**
 * The private space on the knowledge server (ADR 0077): the chunks of a person's kept documents and
 * of a conversation's files too big for the prompt, one partition per organisation, each chunk tagged
 * with its scope (`user:<id>`, `project:<id>`, and `conversation:<id>` since #1170). The reader reaches it only through the `kn_private_*` read functions, which first
 * refuse a tenant other than `app.tenant` and any scope not in `app.scopes`, both set once per read
 * transaction from the verified principal.
 */

/** The functions the reader may execute on the private space. */
export const privateReadFunctions = [
  'kn_private_search(text, text[], text, halfvec, text, integer)',
  'kn_private_fetch(text, text[], text[])',
  'kn_private_range(text, text[], text, integer, integer)',
] as const;

/** Owner-only helpers: the check, and the statement the search runs. */
export const privateReadHelpers = [
  'kn_private_allowed(text, text[])',
  'kn_private_search_sql(text, text[], text, halfvec, text, integer)',
] as const;

/** The most hits one private search returns. */
export const privateSearchLimit = 50;
/** The candidates each half of a private search ranks before the two are fused. */
const privateCandidates = 200;
/** Reciprocal rank fusion's k, as the dataset search uses it. */
const rrfK = 60;

const privateColumns = `id text, scope text, doc_id text, "position" integer, page integer, text text, heading_path text[], score double precision`;

/** The statement `kn_private_fetch` runs, over its arguments' expressions (the plan tests explain it). */
export const privateFetchSql = (tenant: string, scopes: string, ids: string) =>
  `select c.id, c.scope, c.doc_id, c.position, c.page, c.text, c.heading_path, 0::float8
         from kn_private_chunks c
         where c.tenant = ${tenant} and c.scope = any(${scopes}) and c.id = any(${ids})
         order by c.doc_id, c.position`;

/** The statement `kn_private_range` runs, over its arguments' expressions (the plan tests explain it). */
export const privateRangeSql = (
  tenant: string,
  scopes: string,
  doc: string,
  from: string,
  to: string,
) =>
  `select c.id, c.scope, c.doc_id, c.position, c.page, c.text, c.heading_path, 0::float8
         from kn_private_chunks c
         where c.tenant = ${tenant} and c.scope = any(${scopes}) and c.doc_id = ${doc}
           and c.position between ${from} and least(${to}, ${from} + ${privateSearchLimit})
         order by c.position`;

export const privateSpaceMigrations = (reader: string): string[] => [
  `create table if not exists kn_private_chunks (
     tenant text not null,
     scope text not null,
     doc_id text not null,
     id text not null,
     position integer not null,
     page integer,
     text text not null,
     model text,
     config regconfig not null default 'norwegian',
     tsv tsvector generated always as (to_tsvector(config, text)) stored,
     vec halfvec,
     primary key (tenant, id)
   ) partition by list (tenant)`,
  // The headings a chunk sits under, which its card is titled by (#1377): nullable, so older rows
  // and an older worker's writes go on without it.
  `alter table kn_private_chunks add column if not exists heading_path text[]`,
  `create index if not exists kn_private_chunks_scope on kn_private_chunks (tenant, scope, doc_id, position)`,
  `create index if not exists kn_private_chunks_tsv on kn_private_chunks using gin (tsv)`,
  `grant select, insert, update, delete on kn_private_chunks to ${knowledgeRoles.writer}`,
  // `app.tenant` and `app.scopes` are set once per read transaction from the verified principal.
  `create or replace function kn_private_allowed(p_tenant text, p_scopes text[]) returns void
     language plpgsql stable set search_path = pg_catalog, public as $$
     declare
       tenant text := nullif(current_setting('app.tenant', true), '');
       allowed text := nullif(current_setting('app.scopes', true), '');
     begin
       if p_tenant is null or tenant is null or tenant <> p_tenant or allowed is null
          or p_scopes is null or cardinality(p_scopes) = 0
          or exists (select 1 from unnest(p_scopes) s where s is null or not (allowed::jsonb ? s)) then
         raise exception 'scope is not allowed' using errcode = '42501';
       end if;
     end $$`,
  // Exact: every chunk of the scopes is ranked, by its words and by its distance to the question,
  // and the two lists are fused. The tenant is a literal, so the planner reads its partition only.
  `create or replace function kn_private_search_sql(
       p_tenant text, p_scopes text[], p_query text, p_vector halfvec, p_model text, p_limit integer)
     returns text language plpgsql stable set search_path = pg_catalog, public as $$
     declare n integer := least(greatest(coalesce(p_limit, 10), 1), ${privateSearchLimit});
     begin
       return format(
         'with mine as materialized (select c.id, c.scope, c.doc_id, c.position, c.page, c.text, c.heading_path, c.tsv, c.vec, c.model
             from kn_private_chunks c where c.tenant = %1$L and c.scope = any(%2$L::text[])),
          q as (select websearch_to_tsquery(''norwegian'', %3$L) as q),
          t as (select m.id, row_number() over (order by ts_rank_cd(m.tsv, q.q) desc, m.id) as r
             from mine m, q where m.tsv @@ q.q order by r limit ${privateCandidates}),
          v as (select m.id, row_number() over (order by m.vec <=> %4$L::halfvec, m.id) as r
             from mine m where %4$L::halfvec is not null and m.model = %5$L and m.vec is not null
             order by r limit ${privateCandidates}),
          f as (select x.id, sum(1.0 / (${rrfK} + x.r))::float8 as s from (select * from t union all select * from v) x group by x.id)
          select m.id, m.scope, m.doc_id, m.position, m.page, m.text, m.heading_path, f.s from f join mine m on m.id = f.id
          order by f.s desc, m.id limit %6$s',
         p_tenant, p_scopes, coalesce(p_query, ''), p_vector::text, p_model, n);
     end $$`,
  // The read functions gained the heading path (#1377), which create or replace cannot add to their
  // columns: one whose columns are not this release's is dropped and created again, in the
  // migration's transaction, and granted again below.
  `do $$ declare f regprocedure;
   begin
     for f in select p.oid::regprocedure from pg_proc p
                where p.pronamespace = 'public'::regnamespace
                  and p.proname in ('kn_private_search', 'kn_private_fetch', 'kn_private_range')
                  and replace(pg_get_function_result(p.oid), '"', '')
                      <> 'TABLE(${privateColumns.replaceAll('"', '')})' loop
       execute format('drop function %s', f);
     end loop;
   end $$`,
  `create or replace function kn_private_search(
       p_tenant text, p_scopes text[], p_query text, p_vector halfvec, p_model text, p_limit integer)
     returns table (${privateColumns})
     language plpgsql stable security definer set search_path = pg_catalog, public as $$
     begin
       perform kn_private_allowed(p_tenant, p_scopes);
       return query execute kn_private_search_sql(p_tenant, p_scopes, p_query, p_vector, p_model, p_limit);
     end $$`,
  `create or replace function kn_private_fetch(p_tenant text, p_scopes text[], p_ids text[])
     returns table (${privateColumns})
     language plpgsql stable security definer set search_path = pg_catalog, public as $$
     begin
       perform kn_private_allowed(p_tenant, p_scopes);
       return query ${privateFetchSql('p_tenant', 'p_scopes', 'p_ids')};
     end $$`,
  `create or replace function kn_private_range(p_tenant text, p_scopes text[], p_doc text, p_from integer, p_to integer)
     returns table (${privateColumns})
     language plpgsql stable security definer set search_path = pg_catalog, public as $$
     begin
       perform kn_private_allowed(p_tenant, p_scopes);
       return query ${privateRangeSql('p_tenant', 'p_scopes', 'p_doc', 'p_from', 'p_to')};
     end $$`,
  `revoke execute on function ${[...privateReadFunctions, ...privateReadHelpers].join(', ')} from public`,
  `grant execute on function ${privateReadFunctions.join(', ')} to ${reader}`,
];

/** The partition that holds one organisation's private space. */
export const privatePartitionOf = (tenant: string) =>
  `kn_private_chunks_t_${createHash('sha256').update(tenant).digest('hex').slice(0, 16)}`;

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Makes the organisation's partition if it has none; DDL, so the owner runs it. */
export const ensurePrivateSpace = async (owner: Pool, tenant: string) => {
  const name = privatePartitionOf(tenant);
  const { rows } = await owner.query<{ exists: boolean }>(
    `select to_regclass($1) is not null as exists`,
    [name],
  );
  if (rows[0]?.exists) return;
  const client = await owner.connect();
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [name]);
    await client.query(
      `create table if not exists ${name} partition of kn_private_chunks for values in (${literal(tenant)})`,
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

/** Drops an organisation's whole private space at once. */
export const dropPrivateSpace = async (owner: Pool, tenant: string) => {
  await owner.query(`drop table if exists ${privatePartitionOf(tenant)}`);
};

/** One chunk of a kept document as the worker writes it. */
export interface PrivateChunk {
  id: string;
  position: number;
  page?: number;
  text: string;
  /** The headings the chunk sits under, outermost first (#1377). */
  headingPath?: string[];
  vector?: number[];
}

export interface PrivateDocument {
  tenant: string;
  scope: string;
  document: string;
  model?: string;
  chunks: PrivateChunk[];
}

/** The worker's writes: a document's chunks replaced as a whole, so a retried job leaves the same rows. */
export const privateSpaceWriter = (writer: Pool, owner: Pool) => {
  const inTransaction = async (run: (client: PoolClient) => Promise<void>) => {
    const client = await writer.connect();
    try {
      await client.query('begin');
      await run(client);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  return {
    replace: async (doc: PrivateDocument) => {
      await ensurePrivateSpace(owner, doc.tenant);
      await inTransaction(async (client) => {
        await client.query(`delete from kn_private_chunks where tenant = $1 and doc_id = $2`, [
          doc.tenant,
          doc.document,
        ]);
        for (const chunk of doc.chunks)
          await client.query(
            `insert into kn_private_chunks (tenant, scope, doc_id, id, position, page, text, model, vec, heading_path)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9::halfvec, $10)`,
            [
              doc.tenant,
              doc.scope,
              doc.document,
              chunk.id,
              chunk.position,
              chunk.page ?? null,
              chunk.text,
              doc.model ?? null,
              chunk.vector ? `[${chunk.vector.join(',')}]` : null,
              chunk.headingPath?.length ? chunk.headingPath : null,
            ],
          );
      });
    },
    /** Removes a document's chunks; a document already gone is no error. */
    remove: async (tenant: string, document: string) => {
      const { rows } = await owner.query<{ exists: boolean }>(
        `select to_regclass($1) is not null as exists`,
        [privatePartitionOf(tenant)],
      );
      if (!rows[0]?.exists) return;
      await writer.query(`delete from kn_private_chunks where tenant = $1 and doc_id = $2`, [
        tenant,
        document,
      ]);
    },
  };
};

export type PrivateSpaceWriter = ReturnType<typeof privateSpaceWriter>;

/** One chunk the reader found. */
export interface PrivateHit {
  id: string;
  scope: string;
  document: string;
  position: number;
  page?: number;
  text: string;
  /** The headings the chunk sits under, when its writer gave them (#1377). */
  headingPath?: string[];
  score: number;
}

interface Row {
  id: string;
  scope: string;
  doc_id: string;
  position: number;
  page: number | null;
  text: string;
  /** Absent from an older release's functions, during a deploy. */
  heading_path?: string[] | null;
  score: number;
}

const hitOf = (row: Row): PrivateHit => ({
  id: row.id,
  scope: row.scope,
  document: row.doc_id,
  position: row.position,
  ...(row.page === null ? {} : { page: row.page }),
  text: row.text,
  ...(row.heading_path?.length ? { headingPath: row.heading_path } : {}),
  score: Number(row.score),
});

/** Where a private read looks: the tenant and the scopes come from the verified principal, never a request. */
export interface PrivateReach {
  tenant: string;
  scopes: string[];
}

/** The API's reads of the private space, each in a read-only transaction with `app.tenant` and `app.scopes` set. */
export const privateSpaceReads = (reader: Pool, timeoutMs = 5000) => {
  const reading = async (reach: PrivateReach, sql: string, values: unknown[]) => {
    if (reach.scopes.length === 0) return [];
    const client = await reader.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin transaction read only');
      await client.query(
        `select set_config('statement_timeout', $1, true), set_config('app.tenant', $2, true), set_config('app.scopes', $3, true)`,
        [String(Math.max(1, Math.trunc(timeoutMs))), reach.tenant, JSON.stringify(reach.scopes)],
      );
      const { rows } = await client.query<Row>(sql, values);
      await client.query('commit');
      return rows.map(hitOf);
    } catch (error) {
      await client.query('rollback').catch((e: unknown) => {
        broken = e instanceof Error ? e : new Error(String(e));
      });
      throw error;
    } finally {
      client.release(broken);
    }
  };
  return {
    search: (
      reach: PrivateReach,
      request: { query: string; vector?: number[]; model?: string; limit?: number },
    ) =>
      reading(reach, `select * from kn_private_search($1, $2, $3, $4::halfvec, $5, $6)`, [
        reach.tenant,
        reach.scopes,
        request.query,
        request.vector ? `[${request.vector.join(',')}]` : null,
        request.model ?? null,
        request.limit ?? 10,
      ]),
    fetch: (reach: PrivateReach, ids: string[]) =>
      reading(reach, `select * from kn_private_fetch($1, $2, $3)`, [
        reach.tenant,
        reach.scopes,
        ids,
      ]),
    range: (reach: PrivateReach, document: string, from: number, to: number) =>
      reading(reach, `select * from kn_private_range($1, $2, $3, $4, $5)`, [
        reach.tenant,
        reach.scopes,
        document,
        from,
        to,
      ]),
  };
};

export type PrivateSpaceReads = ReturnType<typeof privateSpaceReads>;
