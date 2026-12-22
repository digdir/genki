import {
  acceptedConverters,
  KnowledgeError,
  settingsHash,
  shortEnd,
  tombstoneHash,
  type ConversionState,
  type CitationResolution,
  type CitationStatus,
  type DatasetConfig,
  type DatasetEmbedding,
  type DocumentPartsRead,
  type FacetValue,
  type Hit,
  type KnowledgeConnection,
  type PartKind,
  type PartRegion,
  type PartsRead,
  type SearchRequest,
  type SearchResult,
  type UnitKind,
} from '@genai/port-knowledge';
import type { Pool, PoolClient } from 'pg';
import { filterRows, notReadyCode, queryRow } from './read-functions.js';

/** How long counting a dataset's conversion state may take: Kudos has about 45,000 documents (issue 921). */
export const conversionStateTimeoutMs = 10_000;

/** SQLSTATE undefined_function: a knowledge server the worker has not yet migrated lacks a read function. */
const undefinedFunction = '42883';

/** The accepted converters as `kn_conversion_state` reads them: the replacement runs' own (`acceptedConverters`). */
const acceptedJson = JSON.stringify(
  acceptedConverters.map((a) => ({
    converter: a.converter,
    derivation: a.derivation.name,
    derivation_version: a.derivation.version,
    kept: a.kept,
  })),
);

interface ConversionStateRow extends Omit<ConversionState, 'conversions'> {
  conversions: {
    converter: string;
    version: string;
    settingsHash: string;
    settings: Record<string, unknown>;
    derivation: string;
    derivationVersion: number;
    files: number;
    refused: number;
  }[];
}
import { candidatesFor, type SearchOne } from './hybrid.js';
import type { Profile } from './sql.js';

interface HitRow {
  id: string;
  text: string;
  doc_id: string;
  position: number;
  metadata: Record<string, unknown>;
  title: string | null;
  url: string | null;
  fields: Record<string, unknown>;
  // Undefined from read functions created before these columns, until the worker migrates.
  page_from?: number | null;
  page_to?: number | null;
  file?: string | null;
  file_sha256?: string | null;
  heading_path?: string[] | null;
  score: number | null;
  total: number | null;
}

/** Every read function's rows carry the generation's data version on the server that answered (bigint, as text). */
type Versioned<R> = R & { data_version: string };

interface CitationRow {
  cited: string;
  status: CitationStatus;
  document: string | null;
  title: string | null;
  url: string | null;
  withdrawn_on: string | null;
}

interface PartRow {
  /** Null on the last row when the budget cut the read. */
  seq: number | null;
  kind: PartKind;
  level: number | null;
  heading_path: string[];
  text: string;
  start: number | null;
  end: number | null;
  regions: PartRegion[];
  units: { unit: number; label: string | null; kind?: UnitKind | null }[];
}

const partsOf = (rows: PartRow[]): PartsRead => {
  const parts = rows
    .filter((r) => r.seq !== null)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    .map((r) => ({
      seq: r.seq as number,
      kind: r.kind,
      level: r.level,
      headingPath: r.heading_path,
      text: r.text,
      start: r.start,
      end: r.end,
      regions: r.regions,
    }));
  const units = new Map(rows.flatMap((r) => r.units ?? []).map((u) => [u.unit, u]));
  return {
    parts,
    units: [...units]
      .sort(([a], [b]) => a - b)
      .map(([unit, u]) => ({ unit, label: u.label, ...(u.kind ? { kind: u.kind } : {}) })),
    cut: rows.some((r) => r.seq === null),
  };
};

type ReadUnit = NonNullable<DocumentPartsRead['unit']>;

/** `kn_document_parts`' answer: SQL's null where the port leaves a value out. */
interface DocumentPartsAnswer extends Omit<DocumentPartsRead, 'unit'> {
  unit: (Omit<ReadUnit, 'next'> & { next: number | null }) | null;
}

interface Recipe {
  embedding?: DatasetEmbedding;
  textSearchConfig?: string;
}

export interface KnowledgeReadOptions<D> {
  /** The pool on `KNOWLEDGE_READ_PGHOST`; when it is the primary's, nothing is read twice. */
  read?: Pool | undefined;
  primary: Pool;
  timeoutMs: number;
  profilesOf(dataset: DatasetConfig<D>): [string, Profile][];
  rrfK(dataset: DatasetConfig<D>): number;
  /** Plans and runs a batch of searches: the engine's, which embeds each query once. */
  searchBatch(
    dataset: DatasetConfig<D>,
    requests: SearchRequest[],
    signal: AbortSignal,
    one: SearchOne,
  ): Promise<SearchResult[]>;
}

const sqlState = /^[0-9A-Z]{5}$/;

const isNotReady = (error: unknown) => (error as { code?: string }).code === notReadyCode;

/** A replica that does not answer: no connection, or a connection lost or shut down mid-read. */
const unreachable = (error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === undefined || !sqlState.test(code)) return true;
  return code.startsWith('08') || ['57P01', '57P02', '57P03'].includes(code);
};

const failIfAborted = (signal: AbortSignal) => {
  if (signal.aborted) throw signal.reason ?? new Error('aborted');
};

const isPdf = (file: Record<string, unknown>, url: URL) =>
  typeof file.mimetype === 'string'
    ? /^application\/pdf\s*(?:;|$)/i.test(file.mimetype)
    : url.pathname.toLowerCase().endsWith('.pdf');

/**
 * The address the document's own record gives the chunk's file, matched by its sha256, without a
 * fragment so `#page=N` can follow. Only an http(s) PDF: a page anchor opens nothing in other files.
 */
const fileUrlOf = (fields: Record<string, unknown>, sha256: string | null) => {
  if (!sha256 || !Array.isArray(fields.files)) return undefined;
  const file = (fields.files as unknown[]).find(
    (f): f is Record<string, unknown> =>
      typeof f === 'object' && f !== null && (f as { sha256?: unknown }).sha256 === sha256,
  );
  if (typeof file?.url !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(file.url);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !isPdf(file, url))
    return undefined;
  url.hash = '';
  return url.href;
};

/** The chunk's page, file and heading path from its columns, over what its metadata says (ADR 0042). */
const placeOf = (row: HitRow) => {
  const fileUrl = fileUrlOf(row.fields, row.file_sha256 ?? null);
  return {
    ...(row.page_from == null
      ? {}
      : {
          page: row.page_from,
          ...(row.page_to != null && row.page_to !== row.page_from ? { pageEnd: row.page_to } : {}),
        }),
    ...(row.file == null ? {} : { file: row.file }),
    ...(row.heading_path?.length ? { headingPath: row.heading_path } : {}),
    ...(fileUrl ? { fileUrl } : {}),
  };
};

const hitOf = (row: HitRow): Hit => ({
  id: row.id,
  score: row.score ?? 0,
  text: row.text,
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.url === null ? {} : { url: row.url }),
  document: row.doc_id,
  position: row.position,
  fields: { ...row.fields, ...row.metadata, ...placeOf(row) },
});

/** Reads a dataset on the knowledge server only through its read functions, as the reader. */
export const knowledgeReads = <D>(
  options: KnowledgeReadOptions<D>,
): Omit<KnowledgeConnection<D>, 'profiles'> => {
  const { primary } = options;
  const read = options.read === primary ? undefined : options.read;
  const recipes = new Map<string, Recipe>();
  // Keyed by the dataset config the router hands each read and then `served`, so one port's reads never report another's.
  const answered = new WeakMap<DatasetConfig<D>, number>();

  const attempt = async <T>(
    pool: Pool,
    allowed: string[],
    vectors: boolean,
    run: (client: PoolClient) => Promise<T>,
    timeoutMs: number,
  ) => {
    const client = await pool.connect();
    let broken: unknown;
    try {
      await client.query('begin transaction read only');
      await client.query(
        `select set_config('statement_timeout', $1, true), set_config('app.datasets', $2, true)${vectors ? `, set_config('hnsw.iterative_scan', 'relaxed_order', true)` : ''}`,
        [String(Math.max(1, Math.trunc(timeoutMs))), JSON.stringify(allowed)],
      );
      const result = await run(client);
      await client.query('commit');
      return result;
    } catch (error) {
      if (unreachable(error)) broken = error;
      else await client.query('rollback').catch((e: unknown) => (broken = e));
      throw error;
    } finally {
      client.release(broken instanceof Error ? broken : undefined);
    }
  };

  /** A read host that did not answer is left alone this long, so each read does not wait for it again. */
  const skipReadMs = 30_000;
  let readSkippedUntil = 0;

  const refused = (error: unknown, dataset: DatasetConfig<D>) => {
    const code = (error as { code?: string }).code;
    if (code === '42501')
      return new KnowledgeError('forbidden', `dataset ${dataset.id} is not allowed`);
    // 57014 is query_canceled: the statement_timeout set above stopped the read.
    if (code === '57014')
      return new KnowledgeError(
        'timeout',
        `reading ${dataset.id} was stopped by its statement timeout`,
      );
    return error;
  };

  /** Read pool first; a server without the generation or one that does not answer sends the read to the primary, whose answer is final. */
  const reading = async <T>(
    dataset: DatasetConfig<D>,
    signal: AbortSignal,
    empty: T,
    run: (client: PoolClient, generation: string) => Promise<T>,
    vectors = false,
    timeoutMs = options.timeoutMs,
  ): Promise<T> => {
    failIfAborted(signal);
    const allowed = dataset.allowed;
    if (!allowed?.includes(dataset.id))
      throw new KnowledgeError(
        'forbidden',
        `dataset ${dataset.id} is read only through the knowledge router`,
      );
    const generation = dataset.generation;
    if (generation === undefined) return empty;
    const go = (client: PoolClient) => run(client, generation);
    if (read && Date.now() >= readSkippedUntil) {
      try {
        return await attempt(read, allowed, vectors, go, timeoutMs);
      } catch (error) {
        failIfAborted(signal);
        if (unreachable(error)) readSkippedUntil = Date.now() + skipReadMs;
        else if (!isNotReady(error)) throw refused(error, dataset);
      }
    }
    try {
      return await attempt(primary, allowed, vectors, go, timeoutMs);
    } catch (error) {
      failIfAborted(signal);
      if (isNotReady(error)) return empty;
      throw refused(error, dataset);
    }
  };

  const recipe = async (dataset: DatasetConfig<D>, signal: AbortSignal) => {
    const generation = dataset.generation;
    const known = generation === undefined ? undefined : recipes.get(generation);
    if (known) return known;
    const found = await reading<Recipe | undefined>(dataset, signal, undefined, async (c, g) => {
      const { rows } = await c.query<{ recipe: Recipe }>(`select kn_generation($1, $2) as recipe`, [
        dataset.id,
        g,
      ]);
      return rows[0]?.recipe;
    });
    // A generation's recipe is written once, when it is prepared.
    if (found && generation !== undefined) recipes.set(generation, found);
    return found;
  };

  /** Runs one read function and keeps the data version of the server whose rows it returns, asking that server when there are none. */
  const versioned = async <R extends object>(
    dataset: DatasetConfig<D>,
    signal: AbortSignal,
    sql: string,
    values: (g: string) => unknown[],
    vectors = false,
    timeoutMs = options.timeoutMs,
  ): Promise<R[]> => {
    const answer = await reading(
      dataset,
      signal,
      undefined,
      async (c, g) => {
        const { rows } = await c.query<Versioned<R>>(sql, values(g));
        const version =
          rows[0]?.data_version ??
          (
            await c.query<{ version: string | null }>(
              `select kn_generation($1, $2)->>'dataVersion' as version`,
              [dataset.id, g],
            )
          ).rows[0]?.version;
        return { rows, version: version == null ? undefined : Number(version) };
      },
      vectors,
      timeoutMs,
    );
    if (answer?.version !== undefined) answered.set(dataset, answer.version);
    return answer?.rows ?? [];
  };

  const hits = (rows: HitRow[]) => rows.map(hitOf);

  return {
    served: async (dataset) => {
      if (!dataset.generation) return {};
      const dataVersion = answered.get(dataset);
      return {
        generation: dataset.generation,
        ...(dataVersion === undefined ? {} : { dataVersion }),
      };
    },
    search: async (dataset, requests, signal) => {
      const built = await recipe(dataset, signal);
      if (!built) return requests.map(() => ({ hits: [], found: 0 }));
      // The query is embedded with the model the generation was built with, not the catalog's current one.
      const asBuilt: DatasetConfig<D> = {
        ...dataset,
        ...(built.embedding ? { embedding: built.embedding } : {}),
      };
      return options.searchBatch(asBuilt, requests, signal, async (p, request, vector, half) => {
        const limit = half?.candidates ?? request.limit ?? 10;
        const rows = await versioned<HitRow>(
          dataset,
          signal,
          `select * from kn_search($1, $2, $3, $4, $5, $6::halfvec, $7::text[], $8::jsonb, $9, $10, $11)`,
          (g) => [
            dataset.id,
            g,
            p.target,
            p.mode,
            request.query,
            vector === undefined ? null : JSON.stringify(vector),
            p.fields ?? null,
            JSON.stringify(filterRows(dataset, request.filters)),
            limit,
            half?.candidates ?? candidatesFor(limit),
            options.rrfK(dataset),
          ],
          vector !== undefined,
          Math.min(options.timeoutMs, half?.timeoutMs ?? options.timeoutMs),
        );
        return { hits: hits(rows), found: rows[0]?.total ?? 0 };
      });
    },
    fetch: async (dataset, ids, signal) => {
      const rows = await versioned<HitRow>(
        dataset,
        signal,
        `select * from kn_fetch($1, $2, $3::text[])`,
        (g) => [dataset.id, g, ids],
      );
      const byId = new Map(rows.map((r) => [r.id, hitOf(r)]));
      return ids.flatMap((id) => byId.get(id) ?? []);
    },
    range: async (dataset, document, from, to, signal) =>
      hits(
        await versioned<HitRow>(
          dataset,
          signal,
          `select * from kn_range($1, $2, $3, $4, $5)`,
          (g) => [dataset.id, g, document, from, to],
        ),
      ),
    parts: async (dataset, chunkId, read, n, budget, signal) => {
      const rows = await versioned<PartRow>(
        dataset,
        signal,
        `select * from kn_parts($1, $2, $3, $4, $5, $6)`,
        (g) => [dataset.id, g, chunkId, read, n, budget],
      );
      return partsOf(rows);
    },
    documentParts: async (dataset, { document, file, unit, from }, signal) => {
      const rows = await versioned<{ answer: DocumentPartsAnswer }>(
        dataset,
        signal,
        `select * from kn_document_parts($1, $2, $3, $4, $5, $6)`,
        (g) => [dataset.id, g, document, file, unit, from],
      ).catch((error: unknown) => {
        if ((error as { code?: string }).code !== undefinedFunction) throw error;
        throw new KnowledgeError(
          'unsupported',
          `the knowledge server cannot read the parts of ${dataset.id} yet`,
        );
      });
      const answer = rows[0]?.answer;
      if (!answer) return { files: [] };
      const { chunking, files, unit: read } = answer;
      if (!read) return { ...(chunking ? { chunking } : {}), files };
      const { next, chunksCut, ...page } = read;
      return {
        ...(chunking ? { chunking } : {}),
        files,
        unit: {
          ...page,
          ...(chunksCut ? { chunksCut } : {}),
          ...(next === null ? {} : { next }),
        },
      };
    },
    facets: async (dataset, fields, filters, signal) => {
      const rows = await versioned<{ field: string; value: string; count: number }>(
        dataset,
        signal,
        `select * from kn_facets($1, $2, $3::text[], $4::jsonb)`,
        (g) => [dataset.id, g, fields, JSON.stringify(filterRows(dataset, filters))],
      );
      const result: Record<string, FacetValue[]> = Object.fromEntries(fields.map((f) => [f, []]));
      for (const row of rows) result[row.field]?.push({ value: row.value, count: row.count });
      return result;
    },
    documents: async (dataset, request, signal) => {
      const rows = await versioned<{
        id: string | null;
        title: string | null;
        url: string | null;
        fields: Record<string, unknown>;
        total: number;
      }>(
        dataset,
        signal,
        `select * from kn_documents($1, $2, $3::text[], $4::jsonb, $5, $6)`,
        (g) => [
          dataset.id,
          g,
          request.ids ?? null,
          JSON.stringify([
            ...filterRows(dataset, request.filters),
            ...(request.query ? [queryRow(dataset, request.query)] : []),
          ]),
          request.limit ?? 100,
          request.offset ?? 0,
        ],
      );
      // A page past the end is one row with no id that still carries the count.
      return {
        documents: rows
          .flatMap((r) => (r.id === null ? [] : [{ ...r, id: r.id }]))
          .map((r) => ({
            id: r.id,
            ...(r.title === null ? {} : { title: r.title }),
            ...(r.url === null ? {} : { url: r.url }),
            fields: r.fields,
          })),
        found: rows[0]?.total ?? 0,
      };
    },
    conversionState: async (dataset, current, signal) => {
      failIfAborted(signal);
      const allowed = dataset.allowed;
      if (!allowed?.includes(dataset.id))
        throw new KnowledgeError(
          'forbidden',
          `dataset ${dataset.id} is read only through the knowledge router`,
        );
      // On the primary: the records and conversions are the worker's, and a read host may lag them.
      const row = await attempt(
        primary,
        allowed,
        false,
        async (client) =>
          (
            await client.query<{ state: ConversionStateRow }>(
              `select kn_conversion_state($1, $2::jsonb, $3, $4, $5, $6) as state`,
              [
                dataset.id,
                acceptedJson,
                shortEnd,
                current.converter,
                current.version,
                settingsHash(current.settings),
              ],
            )
          ).rows[0]?.state,
        conversionStateTimeoutMs,
      ).catch((error: unknown) => {
        failIfAborted(signal);
        if ((error as { code?: string }).code === undefinedFunction)
          throw new KnowledgeError(
            'unsupported',
            `the knowledge server cannot count conversions of ${dataset.id} yet`,
          );
        throw refused(error, dataset);
      });
      if (!row) throw new KnowledgeError('unavailable', `no conversion state for ${dataset.id}`);
      return {
        conversions: row.conversions.map((c) => ({
          converter: c.converter,
          version: c.version,
          settings: c.settings,
          settingsHash: c.settingsHash,
          derivation: { name: c.derivation, version: c.derivationVersion },
          files: Number(c.files),
          refused: Number(c.refused),
        })),
        textLayerOnly: Number(row.textLayerOnly),
        short: Number(row.short),
        unmeasured: Number(row.unmeasured),
        failed: row.failed === null ? null : Number(row.failed),
      };
    },
    resolveCitations: async (dataset, ids, signal) => {
      const rows = await versioned<CitationRow>(
        dataset,
        signal,
        `select cited, status, document, title, url, withdrawn_on::text, data_version
           from kn_resolve_citation($1, $2, $3::text[], $4::text[])`,
        (g) => [dataset.id, g, ids, ids.map((id) => tombstoneHash(dataset.id, id))],
      );
      const byId = new Map(rows.map((r) => [r.cited, r]));
      return ids.map((cited): CitationResolution => {
        const row = byId.get(cited);
        if (!row) return { cited, status: 'unknown' };
        return {
          cited,
          status: row.status,
          ...(row.document === null ? {} : { document: row.document }),
          ...(row.title === null ? {} : { title: row.title }),
          ...(row.url === null ? {} : { url: row.url }),
          ...(row.withdrawn_on === null ? {} : { withdrawnOn: row.withdrawn_on }),
        };
      });
    },
  };
};
