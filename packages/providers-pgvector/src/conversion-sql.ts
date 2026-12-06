/**
 * The conditions of the worker's replacement questions (`replaceable`, `short`), shared by its paged
 * queries and by `kn_conversion_state`, so the console counts the files the worker would take
 * (issue 921). Each takes the aliases and placeholders of the query it is written into.
 */

/** The accepted converters as a relation, from their JSON (`acceptedJson`), for a `kinds` CTE. */
export const acceptedKinds = (json: string) =>
  `select * from jsonb_to_recordset(${json})
     as a(converter text, derivation text, derivation_version integer, kept boolean)`;

/** A record whose files the replacement questions read: stored, or skipped with no text or no chunks. */
export const replacedRecord = (d: string) =>
  `(${d}.state = 'stored' or (${d}.state = 'skipped' and ${d}.reason in ('no_text', 'no_chunks')))`;

/** A file a converter reads, with the sha256 its conversions are kept under. */
export const convertedFile = (f: string) => `${f}.converts and ${f}.sha256 is not null`;

/**
 * A file with a conversion with pages from a replaced converter, and none from a kept one, refusals
 * included; by the accepted derivation too, so a file's parts never count as its pages (ADR 0055).
 * `kinds` names a relation of the accepted converters (`acceptedKinds`).
 */
export const replaceableFile = (f: string, kinds: string) => `exists (
              select 1 from src_conversions c
                join ${kinds} a
                  on a.converter = c.converter and a.derivation = c.derivation
                 and a.derivation_version = c.derivation_version
               where c.sha256 = ${f}.sha256 and c.failure is null and not a.kept)
            and not exists (
              select 1 from src_conversions c
                join ${kinds} a
                  on a.converter = c.converter and a.derivation = c.derivation
                 and a.derivation_version = c.derivation_version
               where c.sha256 = ${f}.sha256 and a.kept)`;

/** The placeholders `shortFile` reads: the blank end that is short, and the worker's own kept converter. */
export interface ShortParams {
  end: string;
  converter: string;
  version: string;
  settingsHash: string;
}

/**
 * A file whose one conversion by a kept converter is cut short, and not the worker's own (issue 749).
 * `kinds` names a relation of the accepted converters (`acceptedKinds`).
 */
export const shortFile = (f: string, kinds: string, p: ShortParams) => `(select count(*) = 1
          and bool_and(c.failure is null and c.page_count > 0
          and c.blank_end > ${p.end}::numeric * c.page_count
          and not (c.converter = ${p.converter} and c.version = ${p.version} and c.settings_hash = ${p.settingsHash}))
        from src_conversions c
        join ${kinds} a on a.converter = c.converter and a.derivation = c.derivation
         and a.derivation_version = c.derivation_version
       where c.sha256 = ${f}.sha256 and a.kept) is true`;
