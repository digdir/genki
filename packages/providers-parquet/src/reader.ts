import type { ParquetFile, ParquetReader } from '@genai/ingest';
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from 'node:zlib';
import {
  parquetMetadataAsync,
  parquetReadObjects,
  parquetSchema,
  snappyUncompress,
  type Compressors,
  type SchemaElement,
} from 'hyparquet';

const bufferOf = (bytes: Uint8Array | ParquetFile): ParquetFile => {
  if (!(bytes instanceof Uint8Array)) return bytes;
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
};

export class ParquetReadError extends Error {
  override readonly name = 'ParquetReadError';
}

export interface ParquetReaderLimits {
  maxPageBytes?: number;
  maxRowGroupBytes?: number;
}

export const defaultParquetReaderLimits = {
  maxPageBytes: 64 * 1024 * 1024,
  maxRowGroupBytes: 128 * 1024 * 1024,
} as const;

const metadataOf = async (file: ParquetFile) => {
  try {
    return await parquetMetadataAsync(file);
  } catch (error) {
    throw new ParquetReadError(
      `The file is not a readable Parquet file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

const overDeclared = (outputLength: number) =>
  new ParquetReadError(
    `A Parquet page decompresses to more than the ${outputLength} bytes it declares`,
  );

const unreadable = (codec: string, error: unknown) =>
  new ParquetReadError(
    `A ${codec} Parquet page is corrupt: ${error instanceof Error ? error.message : String(error)}`,
  );

const zlibCodec =
  (
    codec: string,
    decompress: (input: Uint8Array, options: { maxOutputLength: number }) => Uint8Array,
  ) =>
  (input: Uint8Array, outputLength: number): Uint8Array => {
    let output: Uint8Array;
    try {
      output = decompress(input, { maxOutputLength: Math.max(1, outputLength) });
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
        throw overDeclared(outputLength);
      throw unreadable(codec, error);
    }
    if (output.length > outputLength) throw overDeclared(outputLength);
    return output;
  };

const snappyOutputLength = (input: Uint8Array, limit: number) => {
  let pos = 0;
  while (pos < input.length && (input[pos++] ?? 0) >= 128);
  let total = 0;
  while (pos < input.length && total <= limit) {
    const tag = input[pos++] ?? 0;
    let length = (tag >>> 2) + 1;
    if ((tag & 3) === 0) {
      if (length > 60) {
        const extra = length - 60;
        length = 1;
        for (let i = 0; i < extra; i++) length += (input[pos + i] ?? 0) * 256 ** i;
        pos += extra;
      }
      pos += length;
    } else if ((tag & 3) === 1) {
      length = ((tag >>> 2) & 7) + 4;
      pos += 1;
    } else {
      pos += (tag & 3) === 2 ? 2 : 4;
    }
    total += length;
  }
  return total;
};

const snappy = (input: Uint8Array, outputLength: number): Uint8Array => {
  if (snappyOutputLength(input, outputLength) > outputLength) throw overDeclared(outputLength);
  const output = new Uint8Array(outputLength);
  try {
    snappyUncompress(input, output);
  } catch (error) {
    throw unreadable('SNAPPY', error);
  }
  return output;
};

const unsupported = (codec: string) => (): Uint8Array => {
  throw new ParquetReadError(
    `Parquet pages compressed with ${codec} are not supported; use ZSTD, Snappy, gzip or Brotli`,
  );
};

export const parquetCompressors = {
  SNAPPY: snappy,
  GZIP: zlibCodec('GZIP', gunzipSync),
  BROTLI: zlibCodec('BROTLI', brotliDecompressSync),
  ZSTD: zlibCodec('ZSTD', zstdDecompressSync),
  LZO: unsupported('LZO'),
  LZ4: unsupported('LZ4'),
  LZ4_RAW: unsupported('LZ4_RAW'),
} satisfies Compressors;

const boundedCompressors = (
  limits: Required<ParquetReaderLimits>,
  budget: { used: number },
): Compressors =>
  Object.fromEntries(
    Object.entries(parquetCompressors).map(([codec, decompress]) => [
      codec,
      (input: Uint8Array, outputLength: number) => {
        if (outputLength > limits.maxPageBytes)
          throw new ParquetReadError(
            `A Parquet page declares ${megabytes(outputLength)} uncompressed, over the ${megabytes(limits.maxPageBytes)} limit`,
          );
        budget.used += outputLength;
        if (budget.used > limits.maxRowGroupBytes)
          throw new ParquetReadError(
            `A Parquet row group decompresses to more than the ${megabytes(limits.maxRowGroupBytes)} limit`,
          );
        return decompress(input, outputLength);
      },
    ]),
  );

// A column's type as its footer names it: the logical type, else the converted one, else the physical.
const typeOf = (element: SchemaElement) =>
  element.logical_type?.type ?? element.converted_type ?? element.type ?? 'GROUP';

export const parquetReader = (options: ParquetReaderLimits = {}): ParquetReader => {
  const limits = { ...defaultParquetReaderLimits, ...options };
  return {
    columns: async (bytes) =>
      parquetSchema(await metadataOf(bufferOf(bytes))).children.map((c) => c.element.name),
    footer: async (bytes) => {
      const metadata = await metadataOf(bufferOf(bytes));
      return {
        columns: parquetSchema(metadata).children.map((c) => ({
          name: c.element.name,
          type: typeOf(c.element),
        })),
        rows: Number(metadata.num_rows),
      };
    },
    rows: async function* (bytes, columns, maxRows) {
      const file = bufferOf(bytes);
      const metadata = await metadataOf(file);
      const budget = { used: 0 };
      const bounded = boundedCompressors(limits, budget);
      let rowStart = 0;
      // Decode a single row group at a time. A fixed row step can decode the same
      // large group repeatedly, and an unbounded read loads every group together.
      for (const group of metadata.row_groups) {
        if (rowStart >= maxRows) break;
        if (Number(group.total_byte_size) > limits.maxRowGroupBytes)
          throw new ParquetReadError(
            `A Parquet row group declares ${megabytes(Number(group.total_byte_size))}, over the ${megabytes(limits.maxRowGroupBytes)} limit`,
          );
        budget.used = 0;
        const rowEnd = rowStart + Number(group.num_rows);
        const rows = await parquetReadObjects({
          file,
          metadata,
          columns,
          compressors: bounded,
          rowStart,
          rowEnd: Math.min(maxRows, rowEnd),
        });
        for (const row of rows) yield row as Record<string, unknown>;
        rowStart = rowEnd;
      }
    },
  };
};
