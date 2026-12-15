import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { documentId, parquetUploadOrigin, uploadPrefix } from '@genai/ingest';
import { envSecrets } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { IndexWriterRouter } from '@genai/port-knowledge';
import { memoryEngine } from '@genai/port-knowledge/testing';
import { parquetReader } from '@genai/providers-parquet';
import { uploadName } from './dataset-uploads.js';
import { indexIngestionBackend } from './index-ingestion.js';
import { pipelineSpec, type IngestionJob } from './ingestion.js';

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      join(
        import.meta.dirname,
        '../../../packages/providers-parquet/src/fixtures',
        `${name}.parquet`,
      ),
    ),
  );

const tenant = '991825827';
const dataset = `${tenant}/innspill`;
const parquetType = 'application/vnd.apache.parquet';
const shardMapping = { fields: { id: 'id', title: 'title', text: ['body'] } };

const job = (source: object, execution = 'run-1'): IngestionJob => ({
  execution,
  tenant,
  target: { dataset, endpoint: 'memory', collections: {} },
  pipeline: {
    dataset,
    id: 'p',
    version: 1,
    by: 'test',
    at: '',
    reason: 'test',
    spec: pipelineSpec.parse({
      name: 'innspill',
      source: { kind: 'parquet', ...source },
      chunking: { minimumLength: 1 },
    }),
  },
});
const uploadJob = (name = 'innspill.parquet', execution = 'run-1') =>
  job({ upload: { name }, mapping: shardMapping }, execution);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const setup = async (options: { maxBytes?: number; uploads?: boolean } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'parquet-upload-test-'));
  roots.push(root);
  const blobs = new InMemoryBlobStore(() => new Date('2026-12-01T10:00:00Z'));
  const engine = memoryEngine();
  const catalog = {
    endpoints: { memory: { engine: 'memory' } },
    datasets: [{ id: dataset, endpoint: 'memory', residency: 'norway' as const }],
  };
  const writers = new IndexWriterRouter({
    catalog,
    adapters: [engine.writer],
    knowledgeAdapters: [engine.adapter],
    secrets: envSecrets({}),
  });
  const fetched: string[] = [];
  const fetcher = (async (input) => {
    const url = String(input);
    fetched.push(url);
    return url === 'https://data.example/definitions.parquet'
      ? new Response(fixture('definitions'))
      : new Response('missing', { status: 404 });
  }) as typeof fetch;
  const backend = indexIngestionBackend({
    writers,
    platformTenant: 'digdir',
    residencyOf: () => undefined,
    web: { resolve: async () => ['93.184.216.34'] },
    ...(options.uploads === false ? {} : { uploads: blobs }),
    parquet: {
      reader: parquetReader(),
      fetch: fetcher,
      workingDirectory: root,
      ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
    },
  });
  const route = writers.open(dataset, { signal: new AbortController().signal });
  const documents = async () => {
    const generation = await route.writer.active(route.dataset);
    const docs: { id: string; fields: Record<string, unknown> }[] = [];
    if (!route.writer.read) throw new Error('test writer must support read');
    if (generation)
      for await (const doc of route.writer.read(route.dataset, generation))
        docs.push(doc as unknown as { id: string; fields: Record<string, unknown> });
    return docs;
  };
  const upload = (name: string, file: string, at = { tenant, dataset }) =>
    blobs.put(
      { tenant: at.tenant, path: `${uploadPrefix(at.dataset, at.tenant)}${name}` },
      fixture(file),
      parquetType,
    );
  return { backend, blobs, root, fetched, documents, upload };
};
const signal = () => new AbortController().signal;
const rowIds = (docs: { fields: Record<string, unknown> }[]) =>
  docs.map((d) => String(d.fields.source_id)).sort();

const messages = (source: object) => {
  const parsed = pipelineSpec.safeParse({ name: 'p', source: { kind: 'parquet', ...source } });
  return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
};

describe('a Parquet source read from an uploaded file', () => {
  it('takes upload as the fourth of exactly one of url, urls, huggingface and upload', () => {
    const one = 'a Parquet source needs exactly one of url, urls, huggingface and upload';
    expect(messages({ upload: { name: 'innspill.parquet' }, mapping: shardMapping })).toEqual([]);
    expect(
      messages({
        upload: { name: 'innspill.parquet' },
        url: 'https://data.example/definitions.parquet',
        mapping: shardMapping,
      }),
    ).toContain(one);
    expect(
      messages({
        upload: { name: 'innspill.parquet' },
        huggingface: { dataset: 'owner/data', file: 'data/x.parquet' },
        mapping: shardMapping,
      }),
    ).toContain(one);
    expect(messages({ mapping: shardMapping })).toContain(one);
    expect(
      messages({ upload: { name: 'innspill.parquet' }, table: 'innspill', mapping: shardMapping }),
    ).toContain('table is required exactly when urls is set');
    expect(messages({ upload: {}, mapping: shardMapping })).not.toEqual([]);
    expect(
      messages({ upload: { name: 'innspill.parquet', dataset: 'other' }, mapping: shardMapping }),
    ).not.toEqual([]);
  });

  it.each([
    'mappe/innspill.parquet',
    '../innspill.parquet',
    'mappe\\innspill.parquet',
    'innspill.csv',
    'innspill.PARQUET',
    '-innspill.parquet',
    '.parquet',
    'inn spill.parquet',
    `${'a'.repeat(201)}.parquet`,
  ])('refuses an upload name the upload route would not keep: %s', (name) => {
    expect(messages({ upload: { name }, mapping: shardMapping })).toContain(
      'must be the name of a .parquet file uploaded to the dataset',
    );
  });

  it.each([
    'innspill.parquet',
    'Innspill_2027.parquet',
    'høring-ki.v2.parquet',
    'a.parquet',
    `${'a'.repeat(200)}.parquet`,
  ])('accepts a name exactly as the upload route keeps it: %s', (name) => {
    expect(uploadName(name)).toBe(name);
    expect(messages({ upload: { name }, mapping: shardMapping })).toEqual([]);
  });

  it('accepts a name the upload route cut to 200 characters, even when it then ends in a hyphen', () => {
    const name = uploadName(`${'a'.repeat(199)} b.parquet`);
    expect(name).toBe(`${'a'.repeat(199)}-.parquet`);
    expect(messages({ upload: { name }, mapping: shardMapping })).toEqual([]);
  });

  it('takes a lookup from an upload, and refuses a lookup with more than one of file, url and upload', () => {
    const lookup = { key: 'id', on: 'record_id', fields: ['jurisdiction'] };
    expect(
      messages({
        url: 'https://data.example/definitions.parquet',
        mapping: { ...shardMapping, lookups: [{ ...lookup, upload: { name: 'records.parquet' } }] },
      }),
    ).toEqual([]);
    expect(
      messages({
        url: 'https://data.example/definitions.parquet',
        mapping: {
          ...shardMapping,
          lookups: [
            {
              ...lookup,
              upload: { name: 'records.parquet' },
              url: 'https://data.example/records.parquet',
            },
          ],
        },
      }),
    ).toContain('a lookup needs exactly one of file, url and upload');
  });

  it("reads only the pipeline's own dataset's upload, never another dataset's or tenant's", async () => {
    const state = await setup();
    await state.upload('innspill.parquet', 'shard-a');
    await state.upload('innspill.parquet', 'shard-b', { tenant, dataset: `${tenant}/annet` });
    await state.upload('innspill.parquet', 'definitions', {
      tenant: '123456789',
      dataset: '123456789/innspill',
    });

    const report = await state.backend.run(uploadJob(), signal());

    expect(report.stored).toBe(2);
    expect(rowIds(await state.documents())).toEqual(['a', 'b']);
    expect(state.fetched).toEqual([]);
    expect(await readdir(state.root)).toEqual([]);
  });

  it("fails the run when the file is not in the pipeline's own dataset, even when another dataset has it", async () => {
    const state = await setup();
    await state.upload('innspill.parquet', 'shard-a', { tenant, dataset: `${tenant}/annet` });
    await state.upload('innspill.parquet', 'shard-a', {
      tenant: '123456789',
      dataset: '123456789/innspill',
    });

    await expect(state.backend.run(uploadJob(), signal())).rejects.toThrow(
      'the uploaded Parquet file innspill.parquet is not in the dataset',
    );
    expect(await state.documents()).toEqual([]);
    expect(await readdir(state.root)).toEqual([]);
  });

  it('checks the name again when it reads, so a stored spec that skipped validation cannot leave the upload folder', async () => {
    const state = await setup();
    await state.upload('innspill.parquet', 'shard-a', { tenant, dataset: `${tenant}/annet` });
    const stored = uploadJob();
    if (stored.pipeline.spec.source.kind !== 'parquet' || !stored.pipeline.spec.source.upload)
      throw new Error('expected an upload source');
    stored.pipeline.spec.source.upload.name = '../../annet/uploads/innspill.parquet';

    await expect(state.backend.run(stored, signal())).rejects.toThrow(
      'the uploaded Parquet file ../../annet/uploads/innspill.parquet is not in the dataset',
    );
    expect(await state.documents()).toEqual([]);
  });

  it('a deleted file fails the next run and leaves the documents of the last run active', async () => {
    const state = await setup();
    const stored = await state.upload('innspill.parquet', 'shard-a');
    await state.backend.run(uploadJob('innspill.parquet', 'run-1'), signal());
    await state.blobs.delete(stored);

    await expect(
      state.backend.run(uploadJob('innspill.parquet', 'run-2'), signal()),
    ).rejects.toThrow('the uploaded Parquet file innspill.parquet is not in the dataset');
    expect(rowIds(await state.documents())).toEqual(['a', 'b']);
    expect(await readdir(state.root)).toEqual([]);
  });

  it('keeps document ids across a re-upload under the same name, so the next run updates them in place', async () => {
    const state = await setup();
    await state.upload('innspill.parquet', 'shard-a');
    const first = await state.backend.run(uploadJob('innspill.parquet', 'run-1'), signal());
    const before = new Map((await state.documents()).map((d) => [d.fields.source_id, d.id]));

    await state.upload('innspill.parquet', 'reshard-a');
    const second = await state.backend.run(uploadJob('innspill.parquet', 'run-2'), signal());
    const after = new Map((await state.documents()).map((d) => [d.fields.source_id, d.id]));

    const origin = parquetUploadOrigin(tenant, dataset, 'innspill.parquet');
    expect(origin).toBe(`upload://${tenant}/innspill/innspill.parquet`);
    expect(after.get('b')).toBe(before.get('b'));
    expect(after.get('b')).toBe(documentId(`${origin}#b`));
    expect([...after.keys()].sort()).toEqual(['b', 'd']);
    expect((await state.documents())[0]?.fields.source_origin).toBe(origin);
    const [read1] = (first.source?.uploads ?? []) as { name: string; sha256: string }[];
    const [read2] = (second.source?.uploads ?? []) as { name: string; sha256: string }[];
    expect(read1?.name).toBe('innspill.parquet');
    expect(read2?.sha256).not.toBe(read1?.sha256);
  });

  it('joins a lookup from a file uploaded to the same dataset', async () => {
    const state = await setup();
    await state.upload('records.parquet', 'lookup-records');

    const report = await state.backend.run(
      job({
        url: 'https://data.example/definitions.parquet',
        mapping: {
          fields: {
            id: 'id',
            title: 'term',
            text: ['definition', 'english'],
            metadata: ['record_id'],
          },
          lookups: [
            {
              upload: { name: 'records.parquet' },
              key: 'id',
              on: 'record_id',
              fields: ['jurisdiction'],
            },
          ],
        },
      }),
      signal(),
    );

    expect(report.stored).toBe(26);
    expect(report.source).toMatchObject({
      lookups: [{ file: 'records.parquet', matched: 21, missing: 5 }],
      uploads: [{ name: 'records.parquet' }],
    });
    expect((await state.documents()).some((d) => d.fields.jurisdiction !== undefined)).toBe(true);
    expect(await readdir(state.root)).toEqual([]);
  });

  it('refuses an uploaded file above the platform ceiling without keeping a scratch file', async () => {
    const state = await setup({ maxBytes: 100 });
    await state.upload('innspill.parquet', 'shard-a');

    await expect(state.backend.run(uploadJob(), signal())).rejects.toThrow(
      'the uploaded Parquet file innspill.parquet is larger than 100 bytes',
    );
    expect(await readdir(state.root)).toEqual([]);
  });

  it('cannot run on a platform without uploads', async () => {
    const state = await setup({ uploads: false });
    const { pipeline, target } = uploadJob();

    expect(state.backend.unavailableFor?.(target, pipeline)).toBe(
      'uploads are turned off on this platform',
    );
  });
});
