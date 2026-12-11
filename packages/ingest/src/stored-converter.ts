import { createHash } from 'node:crypto';
import {
  acceptedHtmlParts,
  blankEndOf,
  htmlConverter,
  shortEnd,
  type AcceptedConverter,
  type StoredConversion,
  type StoredConversions,
} from '@genai/port-knowledge';
import { ConversionPending, ConversionRefused, type DocumentConverter } from './converter.js';

/**
 * Where a conversion cut short ends: the number of pages up to its last page with text, when the
 * blank pages after it are more than `shortEnd` of its pages, as `StoredConversions.short` counts.
 */
const cutOf = (pages: readonly string[]) => {
  const blank = blankEndOf(pages);
  return blank > shortEnd * pages.length ? pages.length - blank : undefined;
};

/**
 * The pages of a file's conversion, with the pages after its cut, when it was cut short, taken from
 * the file's conversion by a later accepted converter, when one is stored: the KUDOS export stopped
 * Docling at 900 s and the seed stored its pages after that empty, so the text layer fills them
 * (issue 749). An empty page before the cut stays empty: Docling leaves a page with only its page
 * number or a picture empty on purpose.
 */
const filledPages = async (
  found: StoredConversion,
  conversions: Pick<StoredConversions, 'find'>,
  accepted: readonly AcceptedConverter[],
) => {
  const cut = cutOf(found.pages);
  if (cut === undefined) return found.pages;
  const later = accepted.slice(accepted.findIndex((a) => a.converter === found.converter) + 1);
  if (later.length === 0) return found.pages;
  const filler = await conversions.find(found.sha256, later);
  if (!filler || filler.failure) return found.pages;
  return found.pages.map((page, i) => (i >= cut && filler.pages[i] ? filler.pages[i] : page));
};

/**
 * Where an index job keeps an HTML page for its convert job (issue 1306): the page's bytes in Blob
 * storage, under its sha256, and that sha256 on the record, as its first fetch at the record's
 * change.
 */
export interface HtmlPages {
  /** The most bytes a page's parts are derived from: a larger page is read as text, and not kept. */
  maxBytes: number;
  /** The sha256 the record's first fetch of the page at its current change had, when one was kept. */
  first(): Promise<string | undefined>;
  keep(sha256: string, bytes: Uint8Array): Promise<void>;
  /** The bytes kept under a sha256, when Blob storage has them (issue 1376). */
  read?(sha256: string): Promise<Uint8Array | undefined>;
}

/**
 * The converter an index job reads with (ADR 0042, "Ingestion runs"): it never converts, but reads
 * the stored conversion of each file by its sha256, and throws `ConversionPending` for a file with
 * none, so the job makes its record wait and sends the convert job instead. With `fallback`, a file
 * whose accepted conversion is a refusal, such as a Word file's parts, is read from the first of
 * those converters it has pages from (issue 1275); a file with no conversion still waits.
 *
 * With `html`, for a generation whose recipe names `html-parts`, an HTML page is read from its parts
 * (issue 1306): those of the bytes the record's first fetch had, when they are stored, so a page that
 * changes on every fetch does not wait for ever; else those of the bytes it has now. A page with
 * none keeps its bytes for the convert job and waits; a page whose parts were refused is read as
 * text.
 */
export const storedConverter = (
  inner: Pick<DocumentConverter, 'extensions'>,
  conversions: Pick<StoredConversions, 'find'>,
  accepted: readonly AcceptedConverter[],
  fallback?: readonly AcceptedConverter[],
  html?: HtmlPages,
): DocumentConverter => {
  const stored: NonNullable<DocumentConverter['stored']> = async (file) => {
    const first = await conversions.find(file.sha256, accepted);
    if (!first) throw new ConversionPending([file]);
    const instead =
      first.failure && fallback ? await conversions.find(file.sha256, fallback) : undefined;
    const found = instead && !instead.failure ? instead : first;
    const reading = found === instead && fallback ? fallback : accepted;
    if (found.failure)
      throw new ConversionRefused(
        file.name,
        found.failure === 'too_large' ||
          found.failure === 'unsupported_type' ||
          found.failure === 'unreachable'
          ? found.failure
          : 'conversion_failed',
      );
    const converter = { name: found.converter, version: found.version, settings: found.settings };
    // A parts conversion is read as its parts (issue 635); a cut one is not filled (issue 749).
    if (found.units) {
      if (!found.id) throw new Error('a stored parts conversion has no number');
      return {
        pages: [],
        converter,
        parts: { conversion: found.id, derivation: found.derivation.name, units: found.units },
      };
    }
    return { pages: await filledPages(found, conversions, reading), converter };
  };
  const partsOf = (found: StoredConversion) => {
    if (!found.id || !found.units) throw new Error('a stored parts conversion has no number');
    return {
      conversion: found.id,
      derivation: found.derivation.name,
      units: found.units,
      sha256: found.sha256,
    };
  };
  /** Parts as stored for a fetch: undefined when refused, so the page is read as text. */
  const readable = (found: StoredConversion | undefined) =>
    // A copy that its convert job could not read from Blob storage is kept again.
    found && found.failure !== 'unreachable'
      ? { parts: found.failure ? undefined : partsOf(found) }
      : undefined;
  const htmlParts: DocumentConverter['html'] = html
    ? async (file) => {
        // A page too large for parts is read as text, and its bytes are not kept.
        if (file.bytes.byteLength > html.maxBytes) return undefined;
        const first = await html.first();
        const kept =
          first && first !== file.sha256
            ? readable(await conversions.find(first, acceptedHtmlParts))
            : undefined;
        const found = kept ?? readable(await conversions.find(file.sha256, acceptedHtmlParts));
        if (found) return found.parts;
        await html.keep(file.sha256, file.bytes);
        throw new ConversionPending([
          { name: file.name, sha256: file.sha256, converter: htmlConverter.converter },
        ]);
      }
    : undefined;
  // The first fetch's bytes, so the job after its parts wait does not fetch the page again (#1376).
  const read = html?.read;
  const kept: DocumentConverter['kept'] =
    html && read
      ? async () => {
          const first = await html.first();
          const bytes = first ? await read.call(html, first) : undefined;
          return bytes && createHash('sha256').update(bytes).digest('hex') === first
            ? bytes
            : undefined;
        }
      : undefined;
  return {
    ...(inner.extensions ? { extensions: inner.extensions } : {}),
    ...(htmlParts ? { html: htmlParts } : {}),
    ...(kept ? { kept } : {}),
    stored,
    convert: (file) =>
      stored({ name: file.name, sha256: createHash('sha256').update(file.bytes).digest('hex') }),
  };
};
