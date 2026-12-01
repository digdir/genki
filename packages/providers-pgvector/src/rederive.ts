import type { Pool } from 'pg';

/**
 * The files a re-derive batch reads (issue 1184): each file a dataset's documents list whose sha256
 * starts with `prefix`, once, with the stored record of one document that lists it, which names
 * where its source fetches it. Deleted documents are left out.
 */
export const datasetFilesUnder = async (
  pool: Pick<Pool, 'query'>,
  dataset: string,
  prefix: string,
): Promise<{ sha256: string; record: Record<string, unknown> }[]> => {
  if (!/^[0-9a-f]{2}$/.test(prefix)) throw new Error('a prefix is two hex characters');
  const { rows } = await pool.query<{ sha256: string; record: Record<string, unknown> }>(
    `select distinct on (f.sha256) f.sha256, d.record
       from src_files f
       join src_documents d on d.dataset = f.dataset and d.id = f.document
      where f.dataset = $1 and left(f.sha256, 2) = $2 and d.state is distinct from 'deleted'
      order by f.sha256, d.id`,
    [dataset, prefix],
  );
  return rows;
};

/**
 * Where a re-derive stands (issue 1184): every file a dataset's documents list, counted once by
 * where it ends, `doclingParts3 + textLayerParts + notPdf + left` being `files`, and once by its best
 * stored conversion now. Run before the first night, the second is the baseline the job is checked
 * against.
 */
export interface RederiveReport {
  files: number;
  /** Ends: parts of `docling-parts` 3. */
  doclingParts3: number;
  /** Ends: no version 3, parts of the text layer, as for a file Docling refused. */
  textLayerParts: number;
  /** Ends: neither, and its KUDOS record names a media type that is not a PDF (`application/octet-stream` names none). */
  notPdf: number;
  /** Ends: none of the above, a file not yet done or that failed; the reasons are in the batch logs. */
  left: number;
  /** Now: the files whose best `docling-parts` is version 2 or 1. */
  doclingParts2: number;
  doclingParts1: number;
  /** Now: no `docling-parts`; Docling's pages with output in Blob, a Docling refusal, the text layer only, or nothing. */
  doclingOutputOnly: number;
  doclingRefused: number;
  textLayerOnly: number;
  nothing: number;
}

export const rederiveReport = async (
  pool: Pick<Pool, 'query'>,
  dataset: string,
): Promise<RederiveReport> => {
  const { rows } = await pool.query<Record<string, string>>(
    `with files as (
       select f.sha256,
              bool_or(exists (
                select 1
                  from jsonb_array_elements(
                         case when jsonb_typeof(d.record -> 'files') = 'array'
                              then d.record -> 'files' else '[]'::jsonb end) e
                 where e ->> 'sha256' = f.sha256
                   -- As the job reads it: a media type that names something, and not a PDF.
                   and lower(trim(split_part(coalesce(e ->> 'mimetype', ''), ';', 1)))
                       not in ('', 'application/octet-stream', 'binary/octet-stream')
                   and e ->> 'mimetype' !~* 'pdf')) as not_pdf
         from src_files f
         join src_documents d on d.dataset = f.dataset and d.id = f.document
        where f.dataset = $1 and f.sha256 is not null and d.state is distinct from 'deleted'
        group by f.sha256
     ), had as (
       select files.not_pdf,
              (select max(c.derivation_version) from src_conversions c
                where c.sha256 = files.sha256 and c.derivation = 'docling-parts'
                  and c.failure is null) as parts,
              exists (select 1 from src_conversions c
                       where c.sha256 = files.sha256 and c.derivation = 'text-layer-parts'
                         and c.failure is null) as text_layer_parts,
              exists (select 1 from src_conversions c
                       where c.sha256 = files.sha256 and c.derivation = 'docling-pages'
                         and c.failure is null and c.output_path is not null) as docling_output,
              exists (select 1 from src_conversions c
                       where c.sha256 = files.sha256 and c.derivation = 'docling-pages'
                         and c.failure is not null) as docling_refused,
              exists (select 1 from src_conversions c
                       where c.sha256 = files.sha256 and c.derivation = 'text-layer'
                         and c.failure is null) as text_layer
         from files
     )
     select count(*) as files,
            count(*) filter (where parts = 3) as docling_parts_3,
            count(*) filter (where parts is distinct from 3 and text_layer_parts) as text_layer_parts,
            count(*) filter (where parts is distinct from 3 and not text_layer_parts and not_pdf) as not_pdf,
            count(*) filter (where parts is distinct from 3 and not text_layer_parts and not not_pdf) as left_over,
            count(*) filter (where parts = 2) as docling_parts_2,
            count(*) filter (where parts = 1) as docling_parts_1,
            count(*) filter (where parts is null and docling_output) as docling_output_only,
            count(*) filter (where parts is null and not docling_output and docling_refused) as docling_refused,
            count(*) filter (where parts is null and not docling_output and not docling_refused
                               and text_layer) as text_layer_only,
            count(*) filter (where parts is null and not docling_output and not docling_refused
                               and not text_layer) as nothing
       from had`,
    [dataset],
  );
  const row = rows[0] ?? {};
  const n = (key: string) => Number(row[key] ?? 0);
  return {
    files: n('files'),
    doclingParts3: n('docling_parts_3'),
    textLayerParts: n('text_layer_parts'),
    notPdf: n('not_pdf'),
    left: n('left_over'),
    doclingParts2: n('docling_parts_2'),
    doclingParts1: n('docling_parts_1'),
    doclingOutputOnly: n('docling_output_only'),
    doclingRefused: n('docling_refused'),
    textLayerOnly: n('text_layer_only'),
    nothing: n('nothing'),
  };
};
