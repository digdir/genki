import { SourceRefused } from './source-refused.js';
import { mkdir, mkdtemp, open, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import type { BlobStore } from '@genai/port-blob';
import {
  huggingFaceFile,
  huggingFaceFileUrl,
  huggingFaceOrigin,
  lookupColumns,
  missingColumns,
  parquetColumns,
  parquetLookupTable,
  parquetSource,
  parquetUploadName,
  parquetUploadOrigin,
  plainParquetValue,
  type HuggingFaceSource,
  type ParquetFile,
  type ParquetLookup,
  type ParquetLookupTable,
  type ParquetReader,
} from './parquet.js';
import {
  previewRowsDefault,
  readsParquetUpload,
  uploadPrefix,
  type ParquetPreviewSpec,
  type PreviewDocument,
  type SourcePreview,
  type ParquetSources,
  type ParquetSourceSpec as ParquetSpec,
  type SourceScope,
} from './pipeline-sources.js';
import {
  defaultFetchPolicy,
  guardedFetchBytes,
  guardedFetchStream,
  type GuardedFetchOptions,
} from './website.js';

/** How the platform reads Parquet files: its reader, scratch directory and limits. */
export interface ParquetAccess {
  reader: ParquetReader;
  workingDirectory?: string;
  maxBytes?: number;
  fetch?: typeof fetch;
  readTimeoutMs?: number;
}
export const parquetReadTimeoutMs = 120_000;
export const defaultParquetMaxBytes = 1024 * 1024 * 1024;
const maxShards = 1000;

/** Where a run reads uploaded files: its tenant and the pipeline's own dataset, nothing wider. */
export interface ParquetUploads extends SourceScope {
  blobs?: Pick<BlobStore, 'get'>;
}

const hfUrl = (source: HuggingFaceSource, file: string) =>
  huggingFaceFileUrl({ dataset: source.dataset, revision: source.revision, file });

// A lookup file on Hugging Face is read from the same dataset and revision as the source.
export const lookupUrl = (source: Pick<ParquetSpec, 'huggingface'>, lookup: ParquetLookup) => {
  if (lookup.url) return lookup.url;
  if (!source.huggingface || !lookup.file)
    throw new Error('a lookup file needs a huggingface source; use url otherwise');
  return hfUrl(source.huggingface, lookup.file);
};

export const parquetLocation = (
  source: Pick<ParquetSpec, 'url' | 'urls' | 'huggingface' | 'table'> &
    Partial<Pick<ParquetSpec, 'upload'>>,
  scope?: SourceScope,
) => {
  if (source.upload) {
    if (!scope) throw new Error('an uploaded Parquet file needs its dataset');
    return {
      url: '',
      origin: parquetUploadOrigin(scope.tenant, scope.dataset, source.upload.name),
    };
  }
  const hf = source.huggingface;
  if (hf && 'file' in hf) return { url: huggingFaceFileUrl(hf), origin: huggingFaceOrigin(hf) };
  if (hf) return { url: '', origin: `hf://datasets/${hf.dataset}?table=${hf.table}` };
  if (source.urls) return { url: '', origin: `parquet://tables/${source.table}` };
  return { url: source.url ?? '', origin: source.url ?? '' };
};

const policyFor = (access: ParquetAccess) => ({
  ...defaultFetchPolicy,
  readTimeoutMs: access.readTimeoutMs ?? parquetReadTimeoutMs,
  allowedHosts: new Set<string>(),
});

const shardUrls = async (
  source: Pick<ParquetSpec, 'url' | 'urls' | 'huggingface' | 'table' | 'upload'>,
  access: ParquetAccess,
  web: GuardedFetchOptions,
) => {
  if (source.upload) return [];
  const hf = source.huggingface;
  if (!hf || 'file' in hf) return [...new Set(source.urls ?? [parquetLocation(source).url])].sort();
  if (Array.isArray(hf.files)) return [...new Set(hf.files)].sort().map((file) => hfUrl(hf, file));
  // List recursively from the glob's longest literal directory prefix.
  const prefix = hf.files.split('/');
  prefix.pop();
  const directory = prefix
    .slice(
      0,
      prefix.findIndex((s) => /[*?]/.test(s)) < 0
        ? prefix.length
        : prefix.findIndex((s) => /[*?]/.test(s)),
    )
    .join('/');
  const endpoint = `https://huggingface.co/api/datasets/${hf.dataset}/tree/${encodeURIComponent(hf.revision)}${directory ? `/${directory}` : ''}`;
  let next: string | undefined = `${endpoint}?recursive=true&limit=1000`;
  const visited = new Set<string>();
  const paths = new Set<string>();
  while (next) {
    if (visited.has(next) || visited.size >= 100)
      throw new Error('Parquet tree listing exceeds page limit');
    visited.add(next);
    const { bytes, headers } = await guardedFetchBytes(
      next,
      policyFor(access),
      5 * 1024 * 1024,
      web,
    );
    let entries: unknown;
    try {
      entries = JSON.parse(new TextDecoder().decode(bytes));
    } catch (cause) {
      throw new Error('invalid Parquet tree listing', { cause });
    }
    if (!Array.isArray(entries)) throw new Error('invalid Parquet tree listing');
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') throw new Error('invalid Parquet tree listing');
      const { type, path } = entry as { type?: unknown; path?: unknown };
      if (type !== 'file') continue;
      if (typeof path !== 'string') throw new Error('invalid Parquet tree listing');
      if (!matchesGlob(path, hf.files)) continue;
      if (!huggingFaceFile.shape.file.safeParse(path).success)
        throw new Error('invalid Parquet tree listing');
      paths.add(path);
      if (paths.size > maxShards) throw new Error('Parquet table exceeds 1000 shards');
    }
    const link: string | undefined = headers
      .get('link')
      ?.split(',')
      .find((part) => /;\s*rel="?next"?/.test(part));
    const target: string | undefined = link?.match(/<([^>]+)>/)?.[1];
    if (link && !target) throw new Error('invalid Parquet tree pagination URL');
    next = target ? new URL(target, endpoint).toString() : undefined;
    // A listing can paginate only within this tree. Every request still goes
    // through the same DNS/redirect guard as a download.
    if (next) {
      const parsed = new URL(next);
      if (
        parsed.origin !== 'https://huggingface.co' ||
        parsed.pathname !== new URL(endpoint).pathname
      )
        throw new Error('invalid Parquet tree pagination URL');
    }
  }
  if (paths.size === 0) throw new Error('Parquet file pattern matched no files');
  return [...paths].sort().map((path) => hfUrl(hf, path));
};

/** Opens a source's files as private scratch files, through the egress guard and within the byte caps. */
const parquetFiles = (
  access: ParquetAccess,
  fetchOptions: GuardedFetchOptions,
  uploads?: ParquetUploads,
) => {
  const scratch = async () => {
    const root = access.workingDirectory ?? tmpdir();
    await mkdir(root, { recursive: true });
    return root;
  };
  // One private scratch file; dispose() removes it, and a failed fill disposes before rethrowing.
  const scratchFile = async (
    name: string,
    fill: (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>,
  ) => {
    const directory = await mkdtemp(join(await scratch(), 'genki-parquet-'));
    let handle: FileHandle | undefined;
    const dispose = async () => {
      try {
        await handle?.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    };
    try {
      const opened = await open(join(directory, name), 'wx+', 0o600);
      handle = opened;
      let size = 0;
      await fill(async (chunk) => {
        // FileHandle.write may make a short write.
        let offset = 0;
        while (offset < chunk.byteLength) {
          fetchOptions.signal?.throwIfAborted();
          const { bytesWritten } = await opened.write(
            chunk,
            offset,
            chunk.byteLength - offset,
            size,
          );
          if (bytesWritten === 0) throw new Error('Parquet temporary file write made no progress');
          offset += bytesWritten;
          size += bytesWritten;
        }
      });
      const file: ParquetFile = {
        byteLength: size,
        slice: async (start, end = size) => {
          fetchOptions.signal?.throwIfAborted();
          if (start < 0 || end < start || end > size) throw new Error('invalid Parquet file range');
          const buffer = new Uint8Array(end - start);
          let offset = 0;
          while (offset < buffer.byteLength) {
            fetchOptions.signal?.throwIfAborted();
            const { bytesRead } = await opened.read(
              buffer,
              offset,
              buffer.byteLength - offset,
              start + offset,
            );
            if (bytesRead === 0) throw new Error('unexpected end of Parquet temporary file');
            offset += bytesRead;
          }
          return buffer.buffer;
        },
      };
      return { file, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  };
  const limitOf = (maxBytes: number) =>
    Math.min(maxBytes, access.maxBytes ?? defaultParquetMaxBytes);
  const download = (url: string, maxBytes: number, name: string) =>
    scratchFile(name, async (write) => {
      await guardedFetchStream(url, policyFor(access), limitOf(maxBytes), write, fetchOptions);
    });
  // The files read from the dataset's uploads, for the run report.
  const read: { name: string; size: number; sha256: string; uploadedAt: string }[] = [];
  // Reads only the run's tenant's upload folder of the pipeline's own dataset, capped as a download.
  const fromUpload = (upload: string, maxBytes: number, name: string) =>
    scratchFile(name, async (write) => {
      if (!parquetUploadName.safeParse(upload).success)
        throw new Error(`the uploaded Parquet file ${upload} is not in the dataset`);
      if (!uploads?.blobs) throw new Error('uploads are turned off on this platform');
      const found = await uploads.blobs.get({
        tenant: uploads.tenant,
        path: `${uploadPrefix(uploads.dataset, uploads.tenant)}${upload}`,
      });
      if (!found) throw new Error(`the uploaded Parquet file ${upload} is not in the dataset`);
      const limit = limitOf(maxBytes);
      if (found.body.byteLength > limit)
        throw new Error(`the uploaded Parquet file ${upload} is larger than ${limit} bytes`);
      await write(found.body);
      read.push({
        name: upload,
        size: found.info.size,
        sha256: found.info.sha256,
        uploadedAt: found.info.createdAt,
      });
    });
  return { download, fromUpload, read };
};

export const parquetSourceOf = (
  access: ParquetAccess,
  source: ParquetSpec,
  web: GuardedFetchOptions = {},
  uploads?: ParquetUploads,
) => {
  const fetchOptions = { ...web, ...(access.fetch ? { fetch: access.fetch } : {}) };
  const { download, fromUpload, read } = parquetFiles(access, fetchOptions, uploads);
  // Lookup files are read one at a time before the first shard, so only one file is on disk.
  const lookups = async () => {
    const tables: ParquetLookupTable[] = [];
    for (const lookup of source.mapping.lookups ?? []) {
      fetchOptions.signal?.throwIfAborted();
      const label = lookup.url ?? lookup.file ?? lookup.upload?.name ?? '';
      const temp = lookup.upload
        ? await fromUpload(lookup.upload.name, lookup.maxBytes, 'lookup.parquet')
        : await download(lookupUrl(source, lookup), lookup.maxBytes, 'lookup.parquet');
      try {
        const known = new Set(await access.reader.columns(temp.file));
        const missing = lookupColumns(lookup).filter((c) => !known.has(c));
        if (missing.length > 0)
          throw new Error(`the Parquet lookup ${label} has no column ${missing.join(', ')}`);
        tables.push(
          await parquetLookupTable(
            access.reader.rows(temp.file, lookupColumns(lookup), lookup.maxRows + 1),
            lookup,
            label,
          ),
        );
      } finally {
        await temp.dispose();
      }
    }
    return tables;
  };
  const rows = async function* () {
    const upload = source.upload?.name;
    const files = upload ? [upload] : await shardUrls(source, access, fetchOptions);
    let remaining = source.mapping.maxRows;
    for (const file of files) {
      if (remaining === 0) break;
      fetchOptions.signal?.throwIfAborted();
      const temp = upload
        ? await fromUpload(upload, source.maxBytes, 'shard.parquet')
        : await download(file, source.maxBytes, 'shard.parquet');
      try {
        const missing = missingColumns(source.mapping, await access.reader.columns(temp.file));
        if (missing.length > 0)
          throw new Error(`the Parquet file has no column ${missing.join(', ')}`);
        for await (const row of access.reader.rows(
          temp.file,
          parquetColumns(source.mapping),
          remaining,
        )) {
          fetchOptions.signal?.throwIfAborted();
          remaining -= 1;
          yield row;
          if (remaining === 0) break;
        }
      } finally {
        await temp.dispose();
      }
    }
  };
  return parquetSource({
    rows: rows(),
    mapping: source.mapping,
    origin: parquetLocation(source, uploads).origin,
    rejectDuplicates:
      source.urls !== undefined || !!(source.huggingface && 'files' in source.huggingface),
    ...(source.mapping.lookups?.length ? { lookups } : {}),
    ...(readsParquetUpload(source) ? { summary: () => ({ uploads: read }) } : {}),
  });
};

const previewTextMax = 500;
const previewMarkdownMax = 2000;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

// A cell for the preview: plain JSON, with long text cut so a wide row stays small.
const previewCell = (value: unknown): unknown => {
  const v = plainParquetValue(value);
  if (typeof v === 'string') return cut(v, previewTextMax);
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.slice(0, 20).map(previewCell);
  if (v && typeof v === 'object')
    return cut(
      JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x)),
      previewTextMax,
    );
  return v ?? null;
};

// The decoder's own words can name offsets and internals; the owner is told only that it failed.
const unreadable = (error: unknown) => {
  if (!(error instanceof Error)) return new SourceRefused(couldNotRead, { cause: error });
  if (error.name === 'AbortError') return error;
  // The reader's own sentence comes before a colon; the decoder's words after it.
  if (error.name === 'ParquetReadError')
    return new SourceRefused(error.message.split(':')[0] ?? couldNotRead, { cause: error });
  return new SourceRefused(couldNotRead, { cause: error });
};
const couldNotRead = 'the Parquet file could not be read';

// The footer, first rows and mapped documents of one downloaded file.
const previewOfFile = async (
  access: ParquetAccess,
  source: ParquetPreviewSpec,
  file: ParquetFile,
  rows: number,
  signal: AbortSignal | undefined,
  origin: string,
) => {
  const footer = access.reader.footer
    ? await access.reader.footer(file)
    : {
        columns: (await access.reader.columns(file)).map((name) => ({ name, type: 'unknown' })),
      };
  const names = footer.columns.map((c) => c.name);
  const read: Record<string, unknown>[] = [];
  for await (const row of access.reader.rows(file, names, rows)) {
    signal?.throwIfAborted();
    read.push(row);
    if (read.length >= rows) break;
  }
  const missing = source.mapping ? missingColumns(source.mapping, names) : [];
  const documents: PreviewDocument[] = [];
  if (source.mapping && missing.length === 0) {
    const mapped = parquetSource({
      rows: read,
      mapping: { ...source.mapping, lookups: [] },
      origin,
    });
    for await (const record of mapped.records())
      documents.push({
        sourceId: record.sourceId,
        title: cut(record.title, previewTextMax),
        markdown: cut(record.markdown, previewMarkdownMax),
        ...(record.url ? { url: record.url } : {}),
        fields: Object.fromEntries(
          Object.entries(record.fields).map(([k, v]) => [k, previewCell(v)]),
        ),
        ...(record.skip ? { skip: record.skip } : {}),
      });
  }
  return {
    columns: footer.columns,
    ...('rows' in footer ? { rowCount: footer.rows } : {}),
    rows: read.map((row) =>
      Object.fromEntries(names.map((name) => [name, previewCell(row[name])])),
    ),
    missing,
    documents,
  };
};

/** Reads a source's first file as a run would: its footer, first rows and mapped documents. */
export const parquetPreviewOf = async (
  access: ParquetAccess,
  source: ParquetPreviewSpec,
  web: GuardedFetchOptions = {},
  uploads?: ParquetUploads,
  rows = previewRowsDefault,
): Promise<SourcePreview> => {
  const fetchOptions = { ...web, ...(access.fetch ? { fetch: access.fetch } : {}) };
  const { download, fromUpload } = parquetFiles(access, fetchOptions, uploads);
  const upload = source.upload?.name;
  const files = upload ? [upload] : await shardUrls(source, access, fetchOptions);
  const first = files[0];
  if (first === undefined) throw new Error('Parquet file pattern matched no files');
  const temp = upload
    ? await fromUpload(upload, source.maxBytes, 'preview.parquet')
    : await download(first, source.maxBytes, 'preview.parquet');
  const origin = parquetLocation(source, uploads).origin;
  try {
    const read = await previewOfFile(access, source, temp.file, rows, fetchOptions.signal, origin);
    return {
      file: upload ? origin : (files.length > 1 ? first : parquetLocation(source).origin) || first,
      files: files.length,
      ...read,
    };
  } catch (error) {
    throw unreadable(error);
  } finally {
    await temp.dispose();
  }
};

/** The Parquet hook of the ingest source options, reading uploads from the run's own dataset. */
export const parquetSourcesOf = (
  access: ParquetAccess,
  blobs?: Pick<BlobStore, 'get'>,
): ParquetSources => ({
  source: (spec, web, scope) =>
    parquetSourceOf(access, spec, web, { ...scope, ...(blobs ? { blobs } : {}) }),
  preview: (spec, web, scope, rows) =>
    parquetPreviewOf(access, spec, web, { ...scope, ...(blobs ? { blobs } : {}) }, rows),
});
