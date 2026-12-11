/** The picker of a file's conversion parts by its bytes and media type (ADR 0055, #1524). */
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

/** The media types that pick a format whatever the bytes look like; other text types pick none. */
const typeFormats: Record<string, PartsFormat> = {
  'text/markdown': 'markdown',
  'text/x-markdown': 'markdown',
  'text/html': 'html',
  'application/xhtml+xml': 'html',
};

/** A file's parts format: a media type of `typeFormats` picks its own, another text type none, else its bytes pick. */
export const partsFormatOf = (bytes: Uint8Array, mediaType?: string): PartsFormat | undefined => {
  const type = (mediaType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const named = typeFormats[type];
  if (named) return named;
  if (type.startsWith('text/')) return undefined;
  if (looksLikePdf(bytes)) return 'pdf';
  if (isZip(bytes)) return 'docx';
  if (isHtml(bytes)) return 'html';
  return undefined;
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

/** A file's parts as `partsFormatOf` picks them, or undefined; throws when they fail or are too large. */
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

/** Why parts were not made, for a log: a refusal's reason or the error's name, never its message. */
export const partsFailureOf = (error: unknown): string =>
  error instanceof Error
    ? 'reason' in error && typeof error.reason === 'string'
      ? error.reason
      : error.name
    : typeof error;
