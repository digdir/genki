import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, zstdCompressSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  parquetColumns,
  parquetMapping,
  parquetSource,
  runIngest,
  type IndexSink,
} from '@genai/ingest';
import { parquetCompressors, parquetReader, ParquetReadError } from './reader.js';

const fixture = new Uint8Array(
  readFileSync(join(import.meta.dirname, 'fixtures', 'definitions.parquet')),
);

const collect = async <T>(items: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
};

describe('Parquet reader', () => {
  it('lists the columns of a Parquet file', async () => {
    expect(await parquetReader().columns(fixture)).toEqual(
      expect.arrayContaining(['id', 'record_id', 'term', 'definition', 'locator']),
    );
  });

  it("reads the footer's columns with their types and its row count, without reading a row", async () => {
    const reader = parquetReader();
    if (!reader.footer) throw new Error('the reader reads no footer');
    const footer = await reader.footer(fixture);
    expect(footer.columns.map((c) => c.name)).toEqual(await parquetReader().columns(fixture));
    expect(footer.columns.find((c) => c.name === 'term')?.type).toBe('STRING');
    expect(footer.rows).toBe((await collect(parquetReader().rows(fixture, ['id'], 1e9))).length);
  });

  it('reads the asked columns of a ZSTD-compressed file, with nulls as null', async () => {
    const rows = await collect(parquetReader().rows(fixture, ['id', 'term', 'english'], 100));

    expect(rows).toHaveLength(26);
    expect(rows[0]).toEqual({
      id: 'D0001',
      term: 'automated decision system',
      english: null,
    });
  });

  it('stops after maxRows', async () => {
    expect(await collect(parquetReader().rows(fixture, ['id'], 5))).toHaveLength(5);
  });

  it('refuses bytes that are not a Parquet file with ParquetReadError', async () => {
    await expect(
      parquetReader().columns(new TextEncoder().encode('id,title\n1,a\n')),
    ).rejects.toBeInstanceOf(ParquetReadError);
  });

  it('ingests every row of a real file end to end, one document per defined term', async () => {
    const mapping = parquetMapping.parse({
      fields: {
        id: 'id',
        title: 'term',
        text: ['definition', 'english'],
        metadata: ['record_id', 'term', 'locator'],
        constants: { doc_kind: 'definition' },
      },
    });
    const stored: Record<string, unknown>[] = [];
    const sink: IndexSink = {
      ensureCollections: async () => undefined,
      storeDocument: async (_names, _docNum, doc) => void stored.push(doc),
    };

    const result = await runIngest({
      source: parquetSource({
        rows: parquetReader().rows(fixture, parquetColumns(mapping), mapping.maxRows),
        mapping,
        origin: 'hf://datasets/kelkalot/every-ai-policy-ever/data/definitions.parquet',
      }),
      chunking: {
        strategy: { kind: 'header-based' },
        minimumLength: 1,
        maximumLength: 4000,
        metadataStyle: 'pr',
      },
      collections: { docs: 'd', chunks: 'c', phrases: 'p' },
      sink,
      done: new Set(),
    });

    expect(result).toMatchObject({ stored: 26, failed: [] });
    expect(stored[0]).toMatchObject({
      title: 'automated decision system',
      record_id: 'CA-01',
      doc_kind: 'definition',
      type: 'parquet',
    });
  });
});

describe('Parquet byte ranges and row groups', () => {
  it('reads file ranges lazily and never decodes the next row group before it is requested', async () => {
    const bytes = readFileSync(join(import.meta.dirname, 'fixtures', 'row-groups.parquet'));
    const ranges: [number, number][] = [];
    const file = {
      byteLength: bytes.byteLength,
      slice: async (start: number, end = bytes.byteLength) => {
        ranges.push([start, end]);
        return Uint8Array.from(bytes.subarray(start, end)).buffer;
      },
    };
    const iterator = parquetReader().rows(file, ['id', 'body'], 2)[Symbol.asyncIterator]();
    expect(ranges).toEqual([]);
    const first = await iterator.next();
    expect(first.value).toEqual({ id: 'a', body: 'a'.repeat(600_000) });
    const before = ranges.length;
    expect(ranges.every(([start, end]) => end - start < bytes.byteLength)).toBe(true);
    const second = await iterator.next();
    expect(second.value).toEqual({ id: 'b', body: 'b'.repeat(600_000) });
    expect(ranges.length).toBeGreaterThan(before);
    expect((await iterator.next()).done).toBe(true);
  });
});

describe('Parquet decompression limits', () => {
  it('refuses a page that declares more uncompressed bytes than the page limit', async () => {
    await expect(
      collect(parquetReader({ maxPageBytes: 16 }).rows(fixture, ['id', 'definition'], 100)),
    ).rejects.toThrow(/page declares .* over the .* limit/);
  });

  it('refuses a row group that declares more bytes than the row-group limit, before decoding it', async () => {
    const bytes = new Uint8Array(
      readFileSync(join(import.meta.dirname, 'fixtures', 'row-groups.parquet')),
    );
    await expect(
      collect(parquetReader({ maxRowGroupBytes: 1024 }).rows(bytes, ['id', 'body'], 10)),
    ).rejects.toBeInstanceOf(ParquetReadError);
  });
});

const codecFixture = (codec: string) =>
  new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', `codec-${codec}.parquet`)));

const varint = (n: number) => {
  const out: number[] = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128);
  return [...out, n];
};

const snappyLiterals = (data: Uint8Array) => {
  const out = varint(data.length);
  for (let i = 0; i < data.length; i += 60) {
    const chunk = data.subarray(i, i + 60);
    out.push((chunk.length - 1) << 2, ...chunk);
  }
  return new Uint8Array(out);
};

const snappyElements = {
  copy1: { max: 11, emit: (n: number) => [((n - 4) << 2) | 1, 1] },
  copy2: { max: 64, emit: (n: number) => [((n - 1) << 2) | 2, 1, 0] },
  copy4: { max: 64, emit: (n: number) => [((n - 1) << 2) | 3, 1, 0, 0, 0] },
  longLiteral: {
    max: 1000,
    emit: (n: number) => [61 << 2, (n - 1) & 255, (n - 1) >> 8, ...new Array<number>(n).fill(0)],
  },
};

const snappyZeros = (
  declared: number,
  length: number,
  kind: keyof typeof snappyElements = 'copy2',
) => {
  const { max, emit } = snappyElements[kind];
  const out = [...varint(declared), 0, 0];
  for (let written = 1; written < length;) {
    const n = Math.min(max, length - written);
    out.push(...(n < 4 ? [(n - 1) << 2, ...new Array<number>(n).fill(0)] : emit(n)));
    written += n;
  }
  return new Uint8Array(out);
};

const expectOverDeclared = (decompress: () => unknown, declared: number) => {
  expect(decompress).toThrow(ParquetReadError);
  expect(decompress).toThrow(`decompresses to more than the ${declared} bytes it declares`);
};

const zlibCodecs = {
  GZIP: gzipSync,
  BROTLI: brotliCompressSync,
  ZSTD: zstdCompressSync,
} as const;

describe('Parquet compression codecs', () => {
  it.each(['snappy', 'gzip', 'brotli', 'zstd'])('reads a %s-compressed file', async (codec) => {
    const rows = await collect(
      parquetReader().rows(codecFixture(codec), ['id', 'region', 'safety_topics'], 100),
    );
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual({
      id: 'CA-01',
      region: 'North America',
      safety_topics: expect.arrayContaining(['human oversight']),
    });
  });

  it('refuses an LZ4-compressed file with a clear error', async () => {
    await expect(collect(parquetReader().rows(codecFixture('lz4'), ['id'], 100))).rejects.toThrow(
      /compressed with LZ4(_RAW)? are not supported/,
    );
  });

  it.each(['LZO', 'LZ4', 'LZ4_RAW'] as const)('refuses %s pages with a clear error', (codec) => {
    expect(() => parquetCompressors[codec]()).toThrow(
      `Parquet pages compressed with ${codec} are not supported`,
    );
  });

  it.each(['snappy', 'gzip', 'brotli', 'zstd'])(
    'applies the page limit to a %s-compressed file',
    async (codec) => {
      await expect(
        collect(parquetReader({ maxPageBytes: 16 }).rows(codecFixture(codec), ['region'], 100)),
      ).rejects.toThrow(/page declares .* over the .* limit/);
    },
  );

  it('decompresses whatever zlib compresses, for every zlib codec', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...(Object.keys(zlibCodecs) as (keyof typeof zlibCodecs)[])),
        fc.uint8Array({ maxLength: 4096 }),
        (codec, data) => {
          const compressed = zlibCodecs[codec](data);
          expect(new Uint8Array(parquetCompressors[codec](compressed, data.length))).toEqual(data);
        },
      ),
    );
  });

  it('decompresses Snappy literals back to the input', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 4096 }), (data) => {
        expect(parquetCompressors.SNAPPY(snappyLiterals(data), data.length)).toEqual(data);
      }),
    );
  });

  it.each(Object.keys(snappyElements) as (keyof typeof snappyElements)[])(
    'decompresses Snappy %s elements back to the input, and refuses one byte more',
    (kind) => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 4096 }), (length) => {
          expect(parquetCompressors.SNAPPY(snappyZeros(length, length, kind), length)).toEqual(
            new Uint8Array(length),
          );
          expectOverDeclared(
            () => parquetCompressors.SNAPPY(snappyZeros(length, length + 1, kind), length),
            length,
          );
        }),
      );
    },
  );

  it.each(Object.keys(zlibCodecs) as (keyof typeof zlibCodecs)[])(
    'refuses a %s page that decompresses one byte past its declared length',
    (codec) => {
      const bomb = zlibCodecs[codec](new Uint8Array(1025));
      expectOverDeclared(() => parquetCompressors[codec](bomb, 1024), 1024);
    },
  );

  it.each(Object.keys(zlibCodecs) as (keyof typeof zlibCodecs)[])(
    'refuses a %s page that declares 0 bytes and holds one',
    (codec) => {
      const bomb = zlibCodecs[codec](new Uint8Array(1));
      expectOverDeclared(() => parquetCompressors[codec](bomb, 0), 0);
    },
  );

  it('refuses a SNAPPY page whose stream length is over its declared length', () => {
    expectOverDeclared(() => parquetCompressors.SNAPPY(snappyZeros(1025, 1025), 1024), 1024);
  });

  it('refuses a SNAPPY page that writes past its declared length before decoding it', () => {
    expectOverDeclared(() => parquetCompressors.SNAPPY(snappyZeros(1024, 1025), 1024), 1024);
    expectOverDeclared(
      () => parquetCompressors.SNAPPY(snappyZeros(1024, 64 * 1024 * 1024), 1024),
      1024,
    );
  });

  it.each(['GZIP', 'BROTLI', 'ZSTD', 'SNAPPY'] as const)(
    'refuses a corrupt %s page as ParquetReadError',
    (codec) => {
      const corrupt = () => parquetCompressors[codec](new Uint8Array([1, 2, 3]), 16);
      expect(corrupt).toThrow(ParquetReadError);
      expect(corrupt).toThrow(`A ${codec} Parquet page is corrupt`);
    },
  );
});
