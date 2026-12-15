import { readFile } from 'node:fs/promises';
import type { BlobStore } from '@genai/port-blob';
import type { Chunk } from './chunk-document.js';
import {
  ConversionPending,
  ConversionRefused,
  NoTextLayerError,
  blankConversion,
  textOfConversion,
  type Conversion,
  type DocumentConverter,
} from './converter.js';
import { readDocument, skipReasonFor, type ReadDocument } from './documents.js';
import {
  extractTitleFromFileName,
  headingTitle,
  makeRelativePath,
  pathToDoc,
  prepareFolderChunks,
  prepareFolderDoc,
  type FolderEntry,
} from './folder.js';
import type { ContentExtractor, WebPage } from './html.js';
import { documentId } from './ids.js';
import { isParquetUpload } from './parquet.js';
import {
  FileUnreachable,
  fillInKudosFields,
  prepareKudosChunks,
  kudosPublicUrl,
  prepareKudosDoc,
  type KudosDocument,
  type KudosFile,
  type KudosProfile,
} from './kudos.js';
import type { IngestSource, SkipReason, SourceDocument, SourceFile } from './pipeline.js';
import {
  mergeFrontmatter,
  ResponseTooLarge,
  prepareWebsiteChunks,
  prepareWebsiteDoc,
  urlToDoc,
  type FetchedBody,
  type SitemapEntry,
} from './website.js';

export interface KudosSourceOptions {
  documents: AsyncIterable<KudosDocument> | Iterable<KudosDocument>;
  fetchFile(file: KudosFile): Promise<Uint8Array>;
  converter: DocumentConverter;
  types?: Set<string>;
  profile?: KudosProfile;
  /** A file KUDOS lists as larger is not downloaded and counts as `too_large`. */
  maxFileBytes?: number;
}

const kudosTexts = async (
  options: KudosSourceOptions,
  doc: ReturnType<typeof fillInKudosFields>,
): Promise<{ texts: string[]; files: SourceFile[]; skip?: SkipReason }> => {
  const files: { file: KudosFile; bytes?: Uint8Array; conversion?: Conversion }[] = [];
  const pending: { name: string; sha256: string }[] = [];
  let skip: SkipReason | undefined;
  let tooLarge = false;
  let noUrl = false;
  const limit = options.maxFileBytes;
  const nameOf = (file: KudosFile) => file.url?.split('/').pop() ?? `${doc.id}.pdf`;
  try {
    for (const file of doc.files ?? []) {
      if (limit !== undefined && Number(file.size ?? 0) > limit) {
        tooLarge = true;
        continue;
      }
      // A kept conversion is read by the hash KUDOS lists, so the file is not downloaded (ADR 0042).
      if (file.sha256 && options.converter.stored) {
        try {
          files.push({
            file,
            conversion: await options.converter.stored({ name: nameOf(file), sha256: file.sha256 }),
          });
        } catch (error) {
          // A file its converter refused is left out, as one that failed to convert always was.
          if (error instanceof ConversionRefused) {
            skip = error.reason;
            if (error.reason === 'too_large') tooLarge = true;
            continue;
          }
          if (!(error instanceof ConversionPending)) throw error;
          pending.push(...error.files);
        }
        continue;
      }
      // KUDOS lists some files only by a `source_file_url` on another site, with no sha256 to check
      // its bytes against, so such a file is left out (issue 581).
      if (!file.url) {
        noUrl = true;
        continue;
      }
      try {
        files.push({ file, bytes: await options.fetchFile(file) });
      } catch (error) {
        if (!(error instanceof ResponseTooLarge)) throw error;
        tooLarge = true;
      }
    }
  } catch (error) {
    if (error instanceof FileUnreachable) return { texts: [], files: [], skip: 'unreachable' };
    throw error;
  }
  if (pending.length > 0) throw new ConversionPending(pending);
  const texts: string[] = [];
  const read: SourceFile[] = [];
  for (const { file, bytes, conversion } of files) {
    try {
      const document = {
        name: nameOf(file),
        bytes: bytes ?? new Uint8Array(),
        ...(file.mimetype ? { mimetype: file.mimetype } : {}),
      };
      const converted = conversion ?? (await options.converter.convert(document));
      if (blankConversion(converted)) {
        skip = 'no_text';
        continue;
      }
      texts.push(textOfConversion(converted));
      read.push({
        name: document.name,
        ...(file.sha256 ? { sha256: file.sha256 } : {}),
        pages: converted.pages,
        ...(converted.parts ? { parts: converted.parts } : {}),
      });
    } catch (error) {
      skip = error instanceof NoTextLayerError ? 'no_text' : 'conversion_failed';
    }
  }
  // A file left out for its size says more than a blank one beside it.
  if (texts.length === 0 && tooLarge) return { texts, files: read, skip: 'too_large' };
  if (texts.length === 0 && !skip && noUrl) skip = 'unreachable';
  return texts.length === 0 && skip ? { texts, files: read, skip } : { texts, files: read };
};

export const kudosSource = (options: KudosSourceOptions): IngestSource => ({
  kind: 'kudos',
  phraseRows: 'legacy',
  documents: async function* () {
    const seen = new Set<string>();
    for await (const raw of options.documents) {
      if (options.types && !options.types.has(String(raw.type))) continue;
      const doc = fillInKudosFields(raw);
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      const listed: SourceDocument = {
        key: doc.id,
        docNum: doc.doc_num,
        texts: [],
        url: kudosPublicUrl(raw, options.profile),
        stored: (chunks: Chunk[]) => prepareKudosDoc(doc, chunks.length),
        storedChunks: (chunks: Chunk[]) => prepareKudosChunks(chunks),
      };
      yield {
        ...listed,
        prepare: async () => {
          const read = await kudosTexts(options, doc);
          return {
            ...listed,
            texts: read.texts,
            files: read.files,
            ...(read.skip ? { name: doc.title ?? doc.id, skip: read.skip } : {}),
          };
        },
      };
    }
  },
});

export interface WebsiteSourceOptions {
  entries: SitemapEntry[];
  baseUrl?: string;
  fetchMarkdown?(entry: SitemapEntry): Promise<string | WebPage>;
  fetchBody?(entry: SitemapEntry): Promise<FetchedBody>;
  converter?: DocumentConverter;
  extract?: ContentExtractor;
  /** The meta tags kept as fields of each HTML page (issue 1283). */
  meta?: readonly string[];
  /** Field names for the labels each HTML page prints next to its values (issue 1307). */
  labels?: Readonly<Record<string, string>>;
  /** Field names for CSS selectors whose first match's text is the value (issue 1307). */
  select?: Readonly<Record<string, string>>;
}

const readWebsiteEntry = async (
  options: WebsiteSourceOptions,
  entry: SitemapEntry,
): Promise<ReadDocument> => {
  if (options.fetchBody) {
    // The bytes the first fetch kept for its parts, so the job after their wait fetches nothing (#1376).
    const kept = await options.converter?.kept?.();
    const body = kept ? { bytes: kept, contentType: 'text/html' } : await options.fetchBody(entry);
    return readDocument(
      {
        name: new URL(entry.loc).pathname,
        bytes: body.bytes,
        ...(body.contentType ? { mimetype: body.contentType } : {}),
      },
      {
        defaultExtension: '.html',
        ...(options.converter ? { converter: options.converter } : {}),
        ...(options.extract ? { extract: options.extract } : {}),
        ...(options.meta ? { meta: options.meta } : {}),
        ...(options.labels ? { labels: options.labels } : {}),
        ...(options.select ? { select: options.select } : {}),
      },
    );
  }
  if (!options.fetchMarkdown) throw new Error('a website source needs fetchBody or fetchMarkdown');
  const fetched = await options.fetchMarkdown(entry);
  const page = typeof fetched === 'string' ? { markdown: fetched } : fetched;
  return page.markdown.trim() === ''
    ? { skip: 'no_text' }
    : { text: page.markdown, ...(page.title ? { title: page.title } : {}) };
};

export const websiteSource = (options: WebsiteSourceOptions): IngestSource => ({
  kind: 'website',
  phraseRows: 'pipeline',
  documents: async function* () {
    for (const entry of options.entries) {
      const read = await readWebsiteEntry(options, entry);
      const markdown = 'text' in read ? read.text : '';
      const merged = mergeFrontmatter(urlToDoc(entry), markdown);
      const doc = 'title' in read && read.title ? { ...merged, title: read.title } : merged;
      // A page's meta fields; its url stays the sitemap's, whatever its canonical link says.
      const fields = 'meta' in read && read.meta ? read.meta.fields : {};
      yield {
        key: doc.id,
        docNum: doc.doc_num,
        name: entry.loc,
        ...('skip' in read ? { skip: read.skip } : {}),
        texts: [markdown],
        ...('file' in read && read.file ? { files: [read.file] } : {}),
        location: { key: 'url', value: entry.loc },
        stored: (chunks: Chunk[]) => ({
          ...fields,
          ...prepareWebsiteDoc(options.baseUrl, { ...doc, total_chunks: chunks.length }),
        }),
        storedChunks: (chunks: Chunk[]) => prepareWebsiteChunks(options.baseUrl, chunks),
      };
    }
  },
});

export interface FolderSourceOptions {
  entries: FolderEntry[];
  basePath?: string;
  baseUrl?: string;
  keepExtension?: boolean;
  titleFrom?: 'file-name' | 'heading';
  extensions?: readonly string[];
  read?(path: string): Promise<string>;
  readBytes?(path: string): Promise<Uint8Array>;
  converter?: DocumentConverter;
  /** The document id for a file, in place of a hash of its path (ADR 0042: `folder:` ids). */
  documentId?(path: string): string;
}

/**
 * A folder document's id on the knowledge database (ADR 0042): its owner (`platform` or the
 * organisation number) and a hash of its path from the folder root, so it is the same on every
 * machine, two pipelines that list the same file name the same document, and no path (which can
 * name a person) reaches a stored answer.
 */
export const folderDocumentId = (owner: string, path: string) =>
  `folder:${owner}/${documentId(path)}`;

const readFolderEntry = async (
  options: FolderSourceOptions,
  path: string,
): Promise<ReadDocument> => {
  if (options.read) {
    const text = await options.read(path);
    return text.trim() === '' ? { skip: 'no_text' } : { text };
  }
  const skip = skipReasonFor(path, options.converter, options.extensions);
  if (skip) return { skip };
  return readDocument(
    { name: path, bytes: await (options.readBytes ?? readFile)(path) },
    {
      ...(options.converter ? { converter: options.converter } : {}),
      ...(options.extensions ? { textExtensions: options.extensions } : {}),
    },
  );
};

export const folderSource = (options: FolderSourceOptions): IngestSource => ({
  kind: 'folder',
  phraseRows: 'pipeline',
  documents: async function* () {
    for (const entry of options.entries) {
      const read = await readFolderEntry(options, entry.path);
      const heading =
        options.titleFrom === 'heading' && 'text' in read
          ? headingTitle(entry.path, read.text)
          : undefined;
      const id = options.documentId?.(entry.path);
      const doc = {
        ...pathToDoc(entry),
        ...(id ? { id, doc_num: id } : {}),
        ...(heading ? { title: heading } : {}),
      };
      const config = {
        ...(options.basePath ? { basePath: options.basePath } : {}),
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
        ...(options.keepExtension ? { keepExtension: true } : {}),
      };
      yield {
        key: doc.id,
        docNum: doc.doc_num,
        name: makeRelativePath(options.basePath, entry.path),
        ...('skip' in read ? { skip: read.skip } : {}),
        texts: ['text' in read ? read.text : ''],
        ...('file' in read && read.file ? { files: [read.file] } : {}),
        location: { key: 'path', value: entry.path },
        stored: (chunks: Chunk[]) =>
          prepareFolderDoc(config, { ...doc, total_chunks: chunks.length }),
        storedChunks: (chunks: Chunk[]) => prepareFolderChunks(config, chunks),
      };
    }
  },
});

export interface UploadSourceOptions {
  blobs: Pick<BlobStore, 'list' | 'get'>;
  tenant: string;
  prefix: string;
  converter?: DocumentConverter;
  /** The meta tags kept as fields of each HTML file, and its canonical link as url (issue 1283). */
  meta?: readonly string[];
  /** Field names for the labels each HTML file prints next to its values (issue 1307). */
  labels?: Readonly<Record<string, string>>;
  /** Field names for CSS selectors whose first match's text is the value (issue 1307). */
  select?: Readonly<Record<string, string>>;
}

export const uploadDocumentId = (tenant: string, path: string) =>
  documentId(`blob://${tenant}/${path}`);

export const uploadSource = (options: UploadSourceOptions): IngestSource => ({
  kind: 'upload',
  phraseRows: 'pipeline',
  documents: async function* () {
    for (const info of await options.blobs.list(options.tenant, options.prefix)) {
      const name = info.path.slice(options.prefix.length);
      // A Parquet file is a table for a parquet pipeline to read, not a document.
      if (isParquetUpload(name)) continue;
      const id = uploadDocumentId(options.tenant, info.path);
      const skip = skipReasonFor(name, options.converter);
      const blob = skip ? undefined : await options.blobs.get(info);
      if (!skip && !blob) continue;
      const read: ReadDocument =
        skip || !blob
          ? { skip: skip ?? 'no_text' }
          : await readDocument(
              { name, bytes: blob.body, mimetype: info.contentType },
              {
                ...(options.converter ? { converter: options.converter } : {}),
                ...(options.meta ? { meta: options.meta } : {}),
                ...(options.labels ? { labels: options.labels } : {}),
                ...(options.select ? { select: options.select } : {}),
              },
            );
      const meta = 'meta' in read ? read.meta : undefined;
      const doc = {
        // The file's own fields first, so none can replace what the source sets itself.
        ...meta?.fields,
        ...(meta?.canonical ? { url: meta.canonical } : {}),
        id,
        doc_num: id,
        title: extractTitleFromFileName(name),
        path: name,
        lastmod: info.createdAt,
        sha256: info.sha256,
        type: 'upload',
      };
      yield {
        key: id,
        docNum: id,
        name,
        ...('skip' in read ? { skip: read.skip } : {}),
        texts: ['text' in read ? read.text : ''],
        ...('file' in read && read.file ? { files: [read.file] } : {}),
        location: { key: 'path', value: name },
        stored: (chunks: Chunk[]) => ({ ...doc, total_chunks: chunks.length }),
        storedChunks: (chunks: Chunk[]) =>
          chunks.map((c) => ({
            id: c.chunk_id,
            chunk_id: c.chunk_id,
            doc_num: c.doc_num,
            chunk_index: c.chunk_index,
            content_markdown: c.content_markdown,
            content_length: c.content_length,
            metadata: c.metadata,
            path: name,
          })),
      };
    }
  },
});
