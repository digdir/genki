/**
 * Which conversion parts a file gets, and the parts themselves, picked by the file's bytes (ADR
 * 0055, "Formats", issue 1524). One function for every path that reads a file: the knowledge
 * convert job, files sent in a chat, kept documents («Mine dokumenter») and the API's cutter of a
 * too-big chat file, so a format given parts later gets them on every path at once.
 */
import {
  docxPartsDerivation,
  doclingPartsHeadersDerivation,
  htmlPartsDerivation,
  markdownPartsDerivation,
  type ConversionUnit,
  type Derivation,
} from '@genai/port-knowledge';
import { looksLikePdf } from './docling.js';
import { docxParts, docxPartsMaxBytes } from './docx-parts.js';
import { htmlParts } from './html-parts.js';
import { markdownParts } from './markdown-parts.js';

/** The formats that get parts: a PDF (from Docling's output), Word, HTML and markdown. */
export type PartsFormat = 'pdf' | 'docx' | 'html' | 'markdown';

/** The derivation each format's parts are made by. */
export const partsDerivationOf: Record<PartsFormat, Derivation> = {
  pdf: doclingPartsHeadersDerivation,
  docx: docxPartsDerivation,
  html: htmlPartsDerivation,
  markdown: markdownPartsDerivation,
};

/** The most bytes an HTML file's parts are made from; a larger page is read as text (issue 1306). */
export const htmlPartsMaxBytes = 20 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, prefix: number[]) =>
  prefix.every((byte, i) => bytes[i] === byte);

/** A zip's first bytes: a Word file is a zip of its XML parts. */
const isZip = (bytes: Uint8Array) => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);

/** The start of an HTML or XHTML page, after any byte order mark, white space and XML declaration. */
const isHtml = (bytes: Uint8Array) => {
  const head = new TextDecoder()
    .decode(bytes.subarray(0, 1024))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  const afterXml = head.startsWith('<?xml') ? head.slice(head.indexOf('?>') + 2).trimStart() : head;
  return /^<(?:!doctype html|html)[\s>]/.test(afterXml);
};

const markdownTypes = new Set(['text/markdown', 'text/x-markdown']);

/**
 * The format a file's parts are made as, by its bytes: a PDF, a zip (a Word file; a zip that is no
 * Word file gets none when read), an HTML page. Markdown cannot be told from plain text by its
 * bytes, so text is markdown only when its media type says so. Undefined for every other file.
 */
export const partsFormatOf = (bytes: Uint8Array, mediaType?: string): PartsFormat | undefined => {
  if (looksLikePdf(bytes)) return 'pdf';
  if (isZip(bytes)) return 'docx';
  if (isHtml(bytes)) return 'html';
  const type = (mediaType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return markdownTypes.has(type) ? 'markdown' : undefined;
};

/** A file's parts and the derivation that made them. */
export interface FileParts {
  derivation: Derivation;
  units: ConversionUnit[];
}

/** The size limits the parts of a file are made within (issues 1277 and 1306). */
export interface FilePartsLimits {
  docxMaxBytes?: number;
  htmlMaxBytes?: number;
}

/** A file whose parts were not made, and why: its size, or its format's reader failing. */
export class PartsRefused extends Error {
  override readonly name = 'PartsRefused';
  constructor(readonly reason: 'too_large') {
    super(`the file's parts were refused: ${reason}`);
  }
}

/**
 * A file's parts, picked by `partsFormatOf`: Word's own XML (`docx-parts` 1), an HTML page's
 * (`html-parts` 1), markdown's (`markdown-parts` 1), and a PDF's from Docling's output when the
 * reader gave one (`pdf`, as `docling-parts` 3 with the PDF's layout). Undefined for a file of no
 * such format, or a PDF without Docling's output. Throws when the parts fail, `PartsRefused` for a
 * file past its format's limit: the caller cuts the file as before and logs the error's name only,
 * since a message can quote the file.
 */
export const filePartsOf = async (
  file: { bytes: Uint8Array; mediaType?: string },
  options: FilePartsLimits & {
    /** A PDF's parts from Docling's output, when Docling read it. */
    pdf?: () => Promise<ConversionUnit[] | undefined>;
  } = {},
): Promise<FileParts | undefined> => {
  const format = partsFormatOf(file.bytes, file.mediaType);
  if (!format) return undefined;
  const derivation = partsDerivationOf[format];
  if (format === 'pdf') {
    const units = await options.pdf?.();
    return units ? { derivation, units } : undefined;
  }
  if (format === 'docx') {
    const max = options.docxMaxBytes ?? docxPartsMaxBytes;
    if (file.bytes.byteLength > max) throw new PartsRefused('too_large');
    return { derivation, units: await docxParts(file.bytes, { maxBytes: max }) };
  }
  if (format === 'html' && file.bytes.byteLength > (options.htmlMaxBytes ?? htmlPartsMaxBytes))
    throw new PartsRefused('too_large');
  const text = new TextDecoder().decode(file.bytes);
  return { derivation, units: format === 'html' ? htmlParts(text) : markdownParts(text) };
};

/**
 * Why a file's parts were not made, for a log line: a refusal's reason (`too_large`,
 * `conversion_failed`), else the error's name. Never its message, which can quote the file.
 */
export const partsFailureOf = (error: unknown): string =>
  error instanceof Error
    ? 'reason' in error && typeof error.reason === 'string'
      ? error.reason
      : error.name
    : typeof error;
