import { extname } from 'node:path';
import { createHash } from 'node:crypto';
import {
  ConversionPending,
  ConversionRefused,
  NoTextLayerError,
  blankConversion,
  isPdfFile,
  textOfConversion,
  type ConvertedParts,
  type DocumentConverter,
  type DocumentFile,
} from './converter.js';
import { htmlMeta, type HtmlMeta } from './html-meta.js';
import { labelFields, selectFields } from './html-fields.js';
import { htmlToPage, type ContentExtractor } from './html.js';
import type { SkipReason } from './pipeline.js';

export const textExtensions: readonly string[] = ['.md', '.txt', '.html', '.htm', '.xhtml'];

export const readableTextExtensions = [
  '.md',
  '.txt',
  '.html',
  '.htm',
  '.xhtml',
  '.yaml',
  '.yml',
] as const;

export const defaultConvertibleExtensions: readonly string[] = ['.pdf', '.docx'];

const unsearchableWebExtensions = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.zip',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.webp',
  '.mp3',
  '.mp4',
]);

const mimeExtensions: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'text/html': '.html',
  'application/xhtml+xml': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
};

export const convertibleExtensions = (converter?: DocumentConverter): readonly string[] =>
  converter
    ? (converter.extensions ?? defaultConvertibleExtensions)
        .map((e) => e.toLowerCase())
        .filter((e) => !textExtensions.includes(e))
    : [];

export const skipReasonFor = (
  path: string,
  converter?: DocumentConverter,
  texts: readonly string[] = textExtensions,
): SkipReason | undefined => {
  const ext = extname(path).toLowerCase();
  return texts.includes(ext) || convertibleExtensions(converter).includes(ext)
    ? undefined
    : 'unsupported_type';
};

export const websiteSkipReasonFor = (
  url: string,
  converter?: DocumentConverter,
): SkipReason | undefined => {
  const ext = extname(new URL(url).pathname).toLowerCase();
  return unsearchableWebExtensions.has(ext) && !convertibleExtensions(converter).includes(ext)
    ? 'unsupported_type'
    : undefined;
};

/** A converted file's pages and hash, so its chunks can name the file and the pages they span. */
export interface ReadFile {
  name: string;
  sha256: string;
  pages: string[];
  /** Its stored parts, when its pipeline chunks parts (issue 635). */
  parts?: ConvertedParts;
}

export type ReadDocument =
  { text: string; title?: string; file?: ReadFile; meta?: HtmlMeta } | { skip: SkipReason };

export interface ReadDocumentOptions {
  converter?: DocumentConverter;
  extract?: ContentExtractor;
  defaultExtension?: string;
  textExtensions?: readonly string[];
  /** The meta tags an HTML file gives as fields, with its canonical link (issue 1283). */
  meta?: readonly string[];
  /** Field names for the labels an HTML file prints next to its values (issue 1307). */
  labels?: Readonly<Record<string, string>>;
  /** Field names for CSS selectors whose first match's text is the value (issue 1307). */
  select?: Readonly<Record<string, string>>;
}

/** The fields an HTML file gives: its named meta tags, labels and selectors. */
export const pageMeta = (
  html: string,
  options: Pick<ReadDocumentOptions, 'meta' | 'labels' | 'select'>,
): HtmlMeta | undefined => {
  const { meta = [], labels = {}, select = {} } = options;
  if (meta.length === 0 && Object.keys(labels).length === 0 && Object.keys(select).length === 0)
    return undefined;
  // The canonical link becomes an upload's url only when the source lists meta (issue 1283).
  const { canonical, fields } = htmlMeta(html, meta);
  return {
    ...(meta.length > 0 && canonical ? { canonical } : {}),
    fields: { ...fields, ...labelFields(html, labels), ...selectFields(html, select) },
  };
};

/** A name's extension as `readDocument` reads it: `.xhtml` is HTML (issue 1306). */
const extensionKinds: Record<string, string> = { '.xhtml': '.html' };

const kindOf = (file: DocumentFile, fallback = '') => {
  const mime = (file.mimetype ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = extname(file.name).toLowerCase();
  return mimeExtensions[mime] ?? ((extensionKinds[ext] ?? ext) || fallback);
};

/** Whether a run reads the file as HTML, the only kind that gives page fields. */
export const isHtmlFile = (file: DocumentFile, fallback?: string) =>
  ['.html', '.htm'].includes(kindOf(file, fallback));

export const readDocument = async (
  file: DocumentFile,
  options: ReadDocumentOptions = {},
): Promise<ReadDocument> => {
  const kind = kindOf(file, options.defaultExtension);
  const read = async (): Promise<ReadDocument> => {
    if (kind === '.html' || kind === '.htm') {
      const html = new TextDecoder().decode(file.bytes);
      const page = htmlToPage(html, options.extract ? { extract: options.extract } : {});
      const meta = pageMeta(html, options);
      const title = {
        ...(page.title ? { title: page.title } : {}),
        ...(meta ? { meta } : {}),
      };
      // A generation whose recipe names `html-parts` reads the page's parts (issue 1306); a page
      // whose parts were refused is read as text, for the heading split.
      const sha256 = options.converter?.html
        ? createHash('sha256').update(file.bytes).digest('hex')
        : undefined;
      const parts = sha256 ? await options.converter?.html?.({ ...file, sha256 }) : undefined;
      if (parts && sha256 && !blankConversion({ pages: [], parts }))
        return {
          text: textOfConversion({ pages: [], parts }),
          ...title,
          // The parts' own sha256: a page that changed since its first fetch is read from that
          // fetch's parts, and its chunks name those bytes (ADR 0055, "Web pages").
          file: { name: file.name, sha256: parts.sha256 ?? sha256, pages: [], parts },
        };
      return { text: page.markdown, ...title };
    }
    if ((options.textExtensions ?? textExtensions).includes(kind))
      return { text: new TextDecoder().decode(file.bytes) };
    if (!options.converter || !convertibleExtensions(options.converter).includes(kind))
      return { skip: 'unsupported_type' };
    try {
      const sha256 = createHash('sha256').update(file.bytes).digest('hex');
      const conversion = await options.converter.convert(file);
      if (isPdfFile(file) && blankConversion(conversion)) throw new NoTextLayerError(file.name);
      return {
        text: textOfConversion(conversion),
        file: {
          name: file.name,
          sha256,
          pages: conversion.pages,
          ...(conversion.parts ? { parts: conversion.parts } : {}),
        },
      };
    } catch (error) {
      if (error instanceof ConversionPending) throw error;
      if (error instanceof ConversionRefused) return { skip: error.reason };
      return { skip: error instanceof NoTextLayerError ? 'no_text' : 'conversion_failed' };
    }
  };
  const result = await read();
  return 'text' in result && result.text.trim() === '' ? { skip: 'no_text' } : result;
};
