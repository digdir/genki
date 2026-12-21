import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParquetFile, ParquetReader } from './parquet.js';
import { parquetPreviewOf } from './parquet-files.js';
import { parquetPreviewSpec, previewSource, type ParquetSources } from './pipeline-sources.js';

const publicAddress = '93.184.216.34';
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const scratch = async () => {
  const root = await mkdtemp(join(tmpdir(), 'parquet-preview-test-'));
  roots.push(root);
  return root;
};

// A stand-in for the Parquet reader: the "file" is the rows as JSON, its footer their keys.
const rowsOf = async (file: Uint8Array | ParquetFile) => {
  const bytes =
    file instanceof Uint8Array ? file : new Uint8Array(await file.slice(0, file.byteLength));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>[];
};
const reader: ParquetReader = {
  columns: async (file) => Object.keys((await rowsOf(file))[0] ?? {}),
  footer: async (file) => {
    const rows = await rowsOf(file);
    return {
      columns: Object.keys(rows[0] ?? {}).map((name) => ({ name, type: 'STRING' })),
      rows: rows.length,
    };
  },
  rows: async function* (file, columns, maxRows) {
    for (const row of (await rowsOf(file)).slice(0, maxRows))
      yield Object.fromEntries(columns.map((c) => [c, row[c]]));
  },
};

const policies = Array.from({ length: 12 }, (_, i) => ({
  record_id: `p${i}`,
  name: `Policy ${i}`,
  summary: `What policy ${i} says`,
  country: i % 2 ? 'Norway' : 'Sweden',
}));
const file = new TextEncoder().encode(JSON.stringify(policies));
const served = (body: Uint8Array) =>
  vi.fn<typeof fetch>(async () => new Response(body as unknown as BodyInit));

const spec = (source: Record<string, unknown>) =>
  parquetPreviewSpec.parse({ kind: 'parquet', ...source });

describe('Parquet preview', () => {
  it("gives the footer's columns and row count, the first rows, and the rows as the documents they become", async () => {
    const fetch = served(file);
    const preview = await parquetPreviewOf(
      { reader, workingDirectory: await scratch(), fetch },
      spec({
        huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
        mapping: {
          fields: { id: 'record_id', title: 'name', text: ['summary'], metadata: ['country'] },
        },
      }),
      { resolve: async () => [publicAddress] },
      undefined,
      3,
    );
    expect(preview.columns.map((c) => c.name)).toEqual(['record_id', 'name', 'summary', 'country']);
    expect(preview.rowCount).toBe(12);
    expect(preview.rows).toHaveLength(3);
    expect(preview.missing).toEqual([]);
    expect(preview.documents.map((d) => [d.sourceId, d.title, d.fields.country])).toEqual([
      ['p0', 'Policy 0', 'Sweden'],
      ['p1', 'Policy 1', 'Norway'],
      ['p2', 'Policy 2', 'Sweden'],
    ]);
    expect(preview.file).toBe('hf://datasets/kelkalot/every-ai-policy-ever/data/records.parquet');
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://huggingface.co/datasets/kelkalot/every-ai-policy-ever/resolve/main/data/records.parquet',
    );
  });

  it('names the mapped columns the file lacks, and makes no documents then', async () => {
    const preview = await parquetPreviewOf(
      { reader, workingDirectory: await scratch(), fetch: served(file) },
      spec({
        url: 'https://data.example.test/records.parquet',
        mapping: { fields: { id: 'record_id', title: 'titel', text: ['summary'] } },
      }),
      { resolve: async () => [publicAddress] },
    );
    expect(preview.missing).toEqual(['titel']);
    expect(preview.documents).toEqual([]);
  });

  it("reading a source's columns goes through the egress guard and its size limits", async () => {
    const root = await scratch();
    const privateFetch = served(file);
    await expect(
      parquetPreviewOf(
        { reader, workingDirectory: root, fetch: privateFetch },
        spec({ url: 'https://intranet.example.test/records.parquet' }),
        { resolve: async () => ['10.0.0.7'] },
      ),
    ).rejects.toThrow(/private or reserved/);
    expect(privateFetch).not.toHaveBeenCalled();

    await expect(
      parquetPreviewOf(
        { reader, workingDirectory: root, fetch: served(file), maxBytes: 64 },
        spec({ url: 'https://data.example.test/records.parquet' }),
        { resolve: async () => [publicAddress] },
      ),
    ).rejects.toThrow(/64/);
    await expect(
      parquetPreviewOf(
        { reader, workingDirectory: root, fetch: served(file) },
        spec({ url: 'https://data.example.test/records.parquet', maxBytes: 4096 }),
        { resolve: async () => [publicAddress] },
      ),
    ).resolves.toMatchObject({ rowCount: 12 });
    const wide = new TextEncoder().encode(JSON.stringify([...policies, ...policies, ...policies]));
    expect(wide.byteLength).toBeGreaterThan(1024);
    await expect(
      parquetPreviewOf(
        { reader, workingDirectory: root, fetch: served(wide) },
        spec({ url: 'https://data.example.test/records.parquet', maxBytes: 1024 }),
        { resolve: async () => [publicAddress] },
      ),
    ).rejects.toThrow(/1024/);
    expect(await readdir(root)).toEqual([]);
  });

  it("reads an uploaded file only from the tenant's own dataset", async () => {
    const get = vi.fn(async () => ({
      body: file,
      info: { size: file.byteLength, sha256: 'x', createdAt: '2026-12-21T00:00:00.000Z' },
    }));
    const preview = await parquetPreviewOf(
      { reader, workingDirectory: await scratch() },
      spec({ upload: { name: 'records.parquet' } }),
      {},
      { tenant: 'digdir', dataset: 'digdir/policies', blobs: { get } as never },
    );
    expect(get).toHaveBeenCalledWith({
      tenant: 'digdir',
      path: 'datasets/policies/uploads/records.parquet',
    });
    expect(preview.file).toBe('upload://digdir/policies/records.parquet');
  });

  it('asks for at most 20 rows, however many the caller wants', async () => {
    const preview = vi.fn<NonNullable<ParquetSources['preview']>>(async () => ({
      file: '',
      files: 1,
      columns: [],
      rows: [],
      missing: [],
      documents: [],
    }));
    await previewSource(
      spec({ url: 'https://data.example.test/a.parquet' }),
      { parquet: { source: () => Promise.reject(new Error('unused')), preview } },
      { tenant: 'digdir', dataset: 'digdir/policies' },
      undefined,
      500,
    );
    expect(preview.mock.calls[0]?.[3]).toBe(20);
  });

  it("a file the reader cannot decode is refused as an unreadable file, without the decoder's words", async () => {
    const broken: ParquetReader = {
      ...reader,
      // eslint-disable-next-line require-yield
      rows: async function* () {
        throw new Error('invalid page header at offset 4711');
      },
    };
    const failed = parquetPreviewOf(
      { reader: broken, workingDirectory: await scratch(), fetch: served(file) },
      spec({ url: 'https://data.example.test/records.parquet' }),
      { resolve: async () => [publicAddress] },
    );
    await expect(failed).rejects.toMatchObject({
      name: 'SourceRefused',
      message: 'the Parquet file could not be read',
    });
  });

  it('a platform without Parquet sources or uploads previews nothing', async () => {
    const preview = vi.fn<NonNullable<ParquetSources['preview']>>();
    const scope = { tenant: 'digdir', dataset: 'digdir/policies' };
    expect(
      await previewSource(spec({ url: 'https://data.example.test/a.parquet' }), {}, scope),
    ).toBe(undefined);
    const parquet = { source: () => Promise.reject(new Error('unused')), preview };
    expect(
      await previewSource(spec({ upload: { name: 'records.parquet' } }), { parquet }, scope),
    ).toBe(undefined);
    expect(preview).not.toHaveBeenCalled();
  });
});
