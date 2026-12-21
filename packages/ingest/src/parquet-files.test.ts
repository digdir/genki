import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryBlobStore } from '@genai/port-blob';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParquetFile, ParquetReader } from './parquet.js';
import { parquetSourcesOf } from './parquet-files.js';
import { knowledgeListingOf, pipelineSpec, uploadPrefix } from './pipeline-sources.js';
import { SourceRefused } from './source-refused.js';

const scope = { tenant: '991825827', dataset: '991825827/docs', owner: '991825827' };
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// A stand-in for the Parquet reader: the "file" is the rows as JSON.
const rowsOf = async (file: Uint8Array | ParquetFile) => {
  const bytes =
    file instanceof Uint8Array ? file : new Uint8Array(await file.slice(0, file.byteLength));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>[];
};
const reader: ParquetReader = {
  columns: async (file) => Object.keys((await rowsOf(file))[0] ?? {}),
  rows: async function* (file) {
    yield* await rowsOf(file);
  },
};

const records = [{ id: 'a', title: 'Innspill a', text: 'Mer åpenhet. '.repeat(100) }];
const fields = { id: 'id', title: 'title', text: ['text'] };

const uploaded = async () => {
  const blobs = new InMemoryBlobStore();
  await blobs.put(
    {
      tenant: scope.tenant,
      path: `${uploadPrefix(scope.dataset, scope.tenant)}innspill.parquet`,
    },
    new TextEncoder().encode(JSON.stringify(records)),
    'application/vnd.apache.parquet',
  );
  return blobs;
};

/** The error a run's listing ends with, or undefined when it lists every row. */
const failureOf = async (
  source: Record<string, unknown>,
  blobs?: InMemoryBlobStore,
  answer: () => Response = () => new Response(null, { status: 500 }),
) => {
  const root = await mkdtemp(join(tmpdir(), 'parquet-files-test-'));
  roots.push(root);
  const parquet = parquetSourcesOf(
    { reader, workingDirectory: root, fetch: async () => answer() },
    blobs,
  );
  let error: unknown;
  try {
    const listing = await knowledgeListingOf(
      pipelineSpec.parse({
        name: 'Innspill',
        source: { kind: 'parquet', mapping: { fields }, ...source },
      }),
      {
        parquet,
        web: { resolve: async () => ['93.184.216.34'] },
        ...(blobs ? { uploads: blobs } : {}),
      },
      scope,
      new AbortController().signal,
    );
    const listed: unknown[] = [];
    for await (const document of listing.documents()) listed.push(document);
    expect(listed).toHaveLength(records.length);
  } catch (caught) {
    error = caught;
  }
  expect(await readdir(root)).toEqual([]);
  return error;
};

const upload = { name: 'innspill.parquet' };

describe('a Parquet listing that fails', () => {
  it('lists an upload that is there and has the mapped columns', async () => {
    expect(await failureOf({ upload }, await uploaded())).toBeUndefined();
  });

  const lookup = (extra: Record<string, unknown>) => ({
    upload,
    mapping: { fields, lookups: [{ upload, key: 'id', on: 'id', fields: ['land'], ...extra }] },
  });
  it.each([
    [
      'a missing upload',
      { upload: { name: 'borte.parquet' } },
      'the uploaded Parquet file is not in the dataset',
    ],
    [
      'a too large upload',
      { upload, maxBytes: 1024 },
      'the uploaded Parquet file is larger than 1024 bytes',
    ],
    [
      'a missing column',
      { upload, mapping: { fields: { ...fields, metadata: ['sektor'] } } },
      'the Parquet file has no column sektor',
    ],
    [
      'a missing lookup upload',
      lookup({ upload: { name: 'borte.parquet' } }),
      'the uploaded Parquet file is not in the dataset',
    ],
    ['a missing lookup column', lookup({}), 'the Parquet lookup has no column land'],
  ])('refuses %s without naming the file', async (_, source, message) => {
    const error = await failureOf(source, await uploaded());
    expect(error).toBeInstanceOf(SourceRefused);
    expect((error as Error).message).toBe(message);
  });

  it('fails as a plain failure, not a refusal, when uploads are off or a download may pass later', async () => {
    const url = 'https://data.example.test/innspill.parquet';
    const plain = [await failureOf({ upload })];
    for (const status of [503, 429, 408])
      plain.push(await failureOf({ url }, undefined, () => new Response('busy', { status })));
    plain.push(
      await failureOf({ url }, undefined, () => {
        throw new TypeError('fetch failed');
      }),
    );

    for (const error of plain) {
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(SourceRefused);
    }
  });
});
