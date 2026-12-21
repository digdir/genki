import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobStore } from '@genai/port-blob';
import { z } from 'zod';
import {
  isParquetUpload,
  missingColumns,
  parquetColumns,
  parquetSource,
  parquetUploadOrigin,
  type ParquetIngestSource,
  type ParquetMapping,
} from './parquet.js';
import {
  defaultFetchPolicy,
  guardedFetchStream,
  HttpStatusError,
  ResponseTooLarge,
  WebsiteFetchFailed,
  type GuardedFetchOptions,
} from './website.js';

/** A `.jsonl` name as the upload route keeps it: no folder, at most 200 characters before it. */
export const jsonlUploadName = z
  .string()
  .regex(
    /^[A-Za-z0-9æøåÆØÅ][A-Za-z0-9æøåÆØÅ._-]{0,199}\.jsonl$/,
    'must be the name of a .jsonl file uploaded to the dataset',
  );

export const jsonlUpload = z
  .strictObject({ name: jsonlUploadName })
  .describe("A .jsonl file uploaded to the pipeline's own dataset");

/** A name the upload source leaves alone: a JSONL file is data for a jsonl pipeline, not a document. */
export const isJsonlUpload = (name: string) => name.toLowerCase().endsWith('.jsonl');

/** An uploaded file that is a table a pipeline reads by its mapping, never a document of its own. */
export const isTableUpload = (name: string) => isParquetUpload(name) || isJsonlUpload(name);

/** The longest line read; a longer one fails the read before more of it is held. */
export const jsonlLineMaxBytes = 8 * 1024 * 1024;

export const defaultJsonlMaxBytes = 1024 * 1024 * 1024;
export const jsonlReadTimeoutMs = 120_000;

/** How the platform reads JSONL downloads: its scratch directory, byte ceiling and timeout. */
export interface JsonlAccess {
  workingDirectory?: string;
  maxBytes?: number;
  readTimeoutMs?: number;
}

/** Where a JSONL file is read from: exactly one of an https URL and an upload. */
export interface JsonlLocation {
  url?: string | undefined;
  upload?: { name: string } | undefined;
  maxBytes: number;
}

export interface JsonlReadOptions {
  access?: JsonlAccess;
  web?: GuardedFetchOptions;
  /** The run's tenant and the pipeline's own dataset, with its upload folder: nothing wider. */
  uploads?: { tenant: string; dataset: string; prefix: string; blobs?: Pick<BlobStore, 'get'> };
}

/** A line refused by its number; the message never quotes the line. */
export class JsonlLineError extends Error {
  override readonly name = 'JsonlLineError';
  constructor(
    readonly line: number,
    readonly reason: string,
  ) {
    super(`JSONL line ${line} is ${reason}`);
  }
}

type Parsed = { line: number; row: Record<string, unknown> } | { line: number; reason: string };

const utf8 = () => new TextDecoder('utf-8', { fatal: true });

/** Splits bytes into lines as they come, holding at most one line of maxLineBytes. */
class LineReader {
  private parts: Uint8Array[] = [];
  private size = 0;
  private line = 0;

  constructor(private readonly maxLineBytes: number) {}

  *push(chunk: Uint8Array): Generator<Parsed> {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(0x0a, start);
      const piece = chunk.subarray(start, newline < 0 ? chunk.byteLength : newline);
      if (this.size + piece.byteLength > this.maxLineBytes)
        throw new JsonlLineError(this.line + 1, `longer than ${this.maxLineBytes} bytes`);
      if (piece.byteLength > 0) {
        this.parts.push(piece.slice());
        this.size += piece.byteLength;
      }
      if (newline < 0) return;
      const parsed = this.take();
      if (parsed) yield parsed;
      start = newline + 1;
    }
  }

  *end(): Generator<Parsed> {
    const parsed = this.size > 0 ? this.take() : undefined;
    if (parsed) yield parsed;
  }

  private take(): Parsed | undefined {
    this.line += 1;
    const line = this.line;
    const bytes = Buffer.concat(this.parts, this.size);
    this.parts = [];
    this.size = 0;
    let text: string;
    try {
      text = utf8().decode(bytes).trim();
    } catch {
      return { line, reason: 'not valid UTF-8' };
    }
    if (text === '') return undefined;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { line, reason: 'not valid JSON' };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      return { line, reason: 'not a JSON object' };
    return { line, row: value as Record<string, unknown> };
  }
}

async function* parsedLines(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  maxLineBytes: number,
): AsyncGenerator<Parsed> {
  const reader = new LineReader(maxLineBytes);
  for await (const chunk of chunks) yield* reader.push(chunk);
  yield* reader.end();
}

/** The objects of a JSONL byte stream, line by line; the first bad line fails the read. */
export async function* jsonlRows(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  maxLineBytes = jsonlLineMaxBytes,
): AsyncGenerator<Record<string, unknown>> {
  for await (const parsed of parsedLines(chunks, maxLineBytes)) {
    if ('reason' in parsed) throw new JsonlLineError(parsed.line, parsed.reason);
    yield parsed.row;
  }
}

const readSize = 64 * 1024;

const slices = function* (bytes: Uint8Array) {
  for (let at = 0; at < bytes.byteLength; at += readSize) yield bytes.subarray(at, at + readSize);
};

const limitOf = (location: JsonlLocation, access: JsonlAccess = {}) =>
  Math.min(location.maxBytes, access.maxBytes ?? defaultJsonlMaxBytes);

const policyOf = (access: JsonlAccess = {}) => ({
  ...defaultFetchPolicy,
  readTimeoutMs: access.readTimeoutMs ?? jsonlReadTimeoutMs,
  allowedHosts: new Set<string>(),
});

// The guard's own messages name the URL; a stored run error names only why.
const fetchFailure = (error: unknown, signal?: AbortSignal) => {
  if (signal?.aborted) return error;
  if (error instanceof ResponseTooLarge)
    return new Error(`the JSONL file is larger than ${error.limit ?? 0} bytes`);
  if (error instanceof HttpStatusError || error instanceof WebsiteFetchFailed)
    return new Error(`the JSONL file could not be fetched (${error.code})`);
  return new Error('the JSONL file could not be fetched (network)');
};

/** An uploaded file of the pipeline's own dataset, capped as a download. */
const uploadBytes = async (name: string, limit: number, uploads: JsonlReadOptions['uploads']) => {
  if (!jsonlUploadName.safeParse(name).success)
    throw new Error(`the uploaded JSONL file ${name} is not in the dataset`);
  if (!uploads?.blobs) throw new Error('uploads are turned off on this platform');
  const found = await uploads.blobs.get({
    tenant: uploads.tenant,
    path: `${uploads.prefix}${name}`,
  });
  if (!found) throw new Error(`the uploaded JSONL file ${name} is not in the dataset`);
  if (found.body.byteLength > limit)
    throw new Error(`the uploaded JSONL file ${name} is larger than ${limit} bytes`);
  return found;
};

/** A download spooled to a private scratch file, removed when the read ends, fails or stops. */
async function* downloaded(
  url: string,
  limit: number,
  options: JsonlReadOptions,
): AsyncGenerator<Uint8Array> {
  const signal = options.web?.signal;
  const root = options.access?.workingDirectory ?? tmpdir();
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'genki-jsonl-'));
  try {
    const handle = await open(join(directory, 'file.jsonl'), 'wx+', 0o600);
    try {
      let size = 0;
      try {
        await guardedFetchStream(
          url,
          policyOf(options.access),
          limit,
          async (chunk) => {
            let offset = 0;
            while (offset < chunk.byteLength) {
              const { bytesWritten } = await handle.write(
                chunk,
                offset,
                chunk.byteLength - offset,
                size,
              );
              if (bytesWritten === 0) throw new Error('JSONL scratch file write made no progress');
              offset += bytesWritten;
              size += bytesWritten;
            }
          },
          options.web,
        );
      } catch (error) {
        throw fetchFailure(error, signal);
      }
      for (let at = 0; at < size;) {
        signal?.throwIfAborted();
        const buffer = new Uint8Array(Math.min(readSize, size - at));
        const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, at);
        if (bytesRead === 0) throw new Error('unexpected end of JSONL scratch file');
        at += bytesRead;
        yield buffer.subarray(0, bytesRead);
      }
    } finally {
      await handle.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export interface JsonlSample {
  /** Every key of the sampled rows, in the order first seen. */
  keys: string[];
  rows: Record<string, unknown>[];
  /** The lines skipped on the way, by number and why. */
  refused: { line: number; reason: string }[];
}

const sampleLines = 1000;
class Enough extends Error {}

/** The keys and first rows of a JSONL file, read as a run reads it, for a mapping form. */
export const jsonlSample = async (
  location: JsonlLocation,
  options: JsonlReadOptions,
  count = 5,
): Promise<JsonlSample> => {
  const sample: JsonlSample = { keys: [], rows: [], refused: [] };
  const keys = new Set<string>();
  const reader = new LineReader(jsonlLineMaxBytes);
  const take = (lines: Iterable<Parsed>) => {
    for (const parsed of lines) {
      if ('reason' in parsed) sample.refused.push({ line: parsed.line, reason: parsed.reason });
      else {
        sample.rows.push(parsed.row);
        for (const key of Object.keys(parsed.row)) keys.add(key);
      }
      if (sample.rows.length >= count || parsed.line >= sampleLines) throw new Enough();
    }
  };
  const limit = limitOf(location, options.access);
  try {
    if (location.upload) {
      const found = await uploadBytes(location.upload.name, limit, options.uploads);
      for (const chunk of slices(found.body)) take(reader.push(chunk));
    } else if (location.url) {
      try {
        await guardedFetchStream(
          location.url,
          policyOf(options.access),
          limit,
          async (chunk) => take(reader.push(chunk)),
          options.web,
        );
      } catch (error) {
        if (error instanceof Enough || error instanceof JsonlLineError) throw error;
        throw fetchFailure(error, options.web?.signal);
      }
    } else throw new Error('a JSONL source needs exactly one of url and upload');
    take(reader.end());
  } catch (error) {
    if (!(error instanceof Enough)) throw error;
  }
  sample.keys = [...keys];
  return sample;
};

/** A JSONL source: each line one row, mapped by the same mapping as a Parquet table. */
export const jsonlSourceOf = (
  location: JsonlLocation & { mapping: ParquetMapping },
  options: JsonlReadOptions,
): ParquetIngestSource => {
  const { mapping } = location;
  const limit = limitOf(location, options.access);
  const read: { name: string; size: number; sha256: string; uploadedAt: string }[] = [];
  const bytes = async function* (): AsyncGenerator<Uint8Array> {
    if (location.upload) {
      const found = await uploadBytes(location.upload.name, limit, options.uploads);
      read.push({
        name: location.upload.name,
        size: found.info.size,
        sha256: found.info.sha256,
        uploadedAt: found.info.createdAt,
      });
      yield* slices(found.body);
    } else if (location.url) yield* downloaded(location.url, limit, options);
    else throw new Error('a JSONL source needs exactly one of url and upload');
  };
  const rows = async function* () {
    const wanted = parquetColumns(mapping);
    const seen = new Set<string>();
    let remaining = mapping.maxRows;
    if (remaining > 0)
      for await (const row of jsonlRows(bytes())) {
        options.web?.signal?.throwIfAborted();
        for (const key of wanted) if (Object.hasOwn(row, key)) seen.add(key);
        remaining -= 1;
        yield row;
        if (remaining === 0) break;
      }
    // A key no line has is a mapping mistake, not an empty value: the run fails and deletes nothing.
    const missing = missingColumns(mapping, [...seen]);
    if (missing.length > 0) throw new Error(`the JSONL file has no key ${missing.join(', ')}`);
  };
  const origin = location.upload
    ? parquetUploadOrigin(
        options.uploads?.tenant ?? '',
        options.uploads?.dataset ?? '',
        location.upload.name,
      )
    : (location.url ?? '');
  return parquetSource({
    rows: rows(),
    mapping,
    origin,
    kind: 'jsonl',
    ...(location.upload ? { summary: () => ({ uploads: read }) } : {}),
  });
};
