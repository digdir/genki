import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { onePage, uploadDocumentId, uploadPrefix, type DocumentConverter } from '@genai/ingest';
import { envSecrets } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { IndexWriterRouter } from '@genai/port-knowledge';
import { memoryEngine } from '@genai/port-knowledge/testing';
import { actorNames } from './actor-names.js';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import { createDatasetUploadsModule, uploadName } from './dataset-uploads.js';
import { indexIngestionBackend } from './index-ingestion.js';
import {
  InMemoryExecutionStore,
  type Execution,
  type JobRunStore,
  type JobRuns,
} from './ingestion.js';

const digdir = '991825827';
const other = '999888777';
const principals: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  system: { kind: 'agency-system', issuer: 'test', subject: 'robot', tenant: digdir },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
};

const converter: DocumentConverter = {
  convert: async (file) => onePage(`# ${file.name}\n\nTekst fra PDF-en ${file.name}.`),
};

const boot = async (options: { jobRuns?: JobRuns; executions?: InMemoryExecutionStore } = {}) => {
  const engine = memoryEngine();
  const writers = new IndexWriterRouter({
    catalog: {
      endpoints: { local: { engine: 'memory' } },
      datasets: [{ id: `${digdir}/opplastet`, endpoint: 'local', residency: 'norway' }],
    },
    adapters: [engine.writer],
    knowledgeAdapters: [engine.adapter],
    secrets: envSecrets({}),
  });
  const blobs = new InMemoryBlobStore();
  const configEntries = new InMemoryConfigEntryStore();
  const platform = await createPlatform({
    catalogs: {
      models: { endpoints: {}, models: [] },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({}),
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    blobStore: blobs,
    ...(options.executions ? { ingestionExecutions: options.executions } : {}),
    configurables: {
      store: configEntries,
      scheduleIntervalMs: 0,
      ...(options.jobRuns ? { jobRuns: options.jobRuns } : {}),
      ingestion: indexIngestionBackend({
        writers,
        residencyOf: () => 'norway',
        platformTenant: digdir,
        uploads: blobs,
        converter,
      }),
    },
    authenticate: async (request) => {
      const principal = principals[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
    modules: [createDatasetUploadsModule({ maxBytes: 100, maxFiles: 3, maxRequestBytes: 4096 })],
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (path: string, as: string, init: { method?: string; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        'change-reason': 'Testendring',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const upload = (as: string, files: File[], dataset = 'opplastet', tenant = digdir) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    return app.request(`/tenants/${tenant}/datasets/${dataset}/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${as}`, 'change-reason': 'Laster%20opp%20veiledere' },
      body: form,
    });
  };
  await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
    method: 'PUT',
    body: {
      engine: 'http-search',
      baseURL: 'https://sok.testetaten.example.no',
      auth: { kind: 'bearer', secret: `secret://tenant/${digdir}/search-token` },
    },
  });
  const created = await call(`/tenants/${digdir}/datasets`, 'kari', {
    body: {
      id: 'opplastet',
      name: 'Opplastede filer',
      residency: 'norway',
      index: { endpoint: 'sok' },
    },
  });
  expect(created.status).toBe(201);
  return { platform, admin, app, call, upload, blobs, configEntries };
};

const json = async <T>(response: Response) => (await response.json()) as T;
const base = `/tenants/${digdir}/datasets/opplastet`;

const settled = async (call: Awaited<ReturnType<typeof boot>>['call']) => {
  for (let i = 0; i < 100; i++) {
    const runs = await json<{ data: { status: string }[] }>(
      await call(`${base}/pipelines/filer/executions`, 'kari'),
    );
    if (runs.data[0] && runs.data[0].status !== 'running') return runs.data[0];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the execution did not finish');
};

describe('uploading files to a dataset', () => {
  it('uploading and removing a file are admin tasks, and a refused upload stores nothing', async () => {
    const { call, upload, admin, blobs } = await boot();

    const stored = await upload('kari', [new File(['Hei'], 'notat.txt')]);
    const removed = await call(`${base}/uploads/notat.txt`, 'kari', { method: 'DELETE' });
    const refused = await upload('erik', [new File(['Hei'], 'skjult.txt')]);

    const audit = (await admin.audit(digdir))
      .filter((a) => a.action.startsWith('platform.dataset.upload'))
      .map((a) => [a.action, a.outcome, a.task]);
    expect(audit).toEqual([
      ['platform.dataset.upload', 'applied', stored.headers.get('genai-task')],
      ['platform.dataset.upload.delete', 'applied', removed.headers.get('genai-task')],
    ]);
    expect(refused.status).toBe(403);
    expect(await blobs.list(digdir, '')).toEqual([]);
  });

  it('stores the files, ingests them with an upload pipeline and shows the run on the dataset', async () => {
    const { call, upload, admin } = await boot();

    const sent = await upload('kari', [
      new File(['# Veileder\n\nSlik søker du tilskudd.'], 'Veileder for søknad.md'),
      new File(['%PDF-1.7'], 'notat.pdf', { type: 'application/pdf' }),
    ]);
    expect(sent.status).toBe(201);
    expect(await json(sent)).toEqual({
      uploaded: [
        { name: 'Veileder-for-søknad.md', size: 36, type: 'text/markdown' },
        { name: 'notat.pdf', size: 8, type: 'application/pdf' },
      ],
      skipped: [],
    });
    const listed = await json<{ data: { name: string; uploadedAt: string }[] }>(
      await call(`${base}/uploads`, 'kari'),
    );
    expect(listed.data.map((f) => f.name).sort()).toEqual(['Veileder-for-søknad.md', 'notat.pdf']);
    expect(await admin.audit(digdir)).toContainEqual(
      expect.objectContaining({
        action: 'platform.dataset.upload',
        reason: 'Laster opp veiledere',
      }),
    );

    const saved = await call(`${base}/pipelines`, 'kari', {
      body: {
        id: 'filer',
        name: 'Opplastede filer',
        source: { kind: 'upload' },
        chunking: { minimumLength: 1 },
      },
    });
    expect(saved.status).toBe(201);
    expect((await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} })).status).toBe(202);
    expect(await settled(call)).toMatchObject({
      status: 'succeeded',
      report: { stored: 2, skipped: 0 },
    });

    const detail = await json<Record<string, unknown>>(await call(base, 'kari'));
    expect(detail).toMatchObject({
      id: 'opplastet',
      fullId: `${digdir}/opplastet`,
      source: 'upload',
      lastExecution: { status: 'succeeded', stored: 2, skipped: 0 },
      nextRunAt: null,
      skipped: [],
    });
    const list = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${digdir}/datasets`, 'kari'),
    );
    expect(list.data.find((d) => d.id === 'opplastet')).toMatchObject({
      source: 'upload',
      lastExecution: { status: 'succeeded' },
    });
    expect(list.data.find((d) => d.id === 'opplastet')).not.toHaveProperty('skipped');

    const removed = await call(`${base}/uploads/notat.pdf`, 'kari', { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(
      (await json<{ data: unknown[] }>(await call(`${base}/uploads`, 'kari'))).data,
    ).toHaveLength(1);
    expect((await call(`${base}/uploads/notat.pdf`, 'kari', { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  it('names the person who started a run, on the run and on the dataset', async () => {
    const { call, upload, configEntries } = await boot();
    await actorNames(configEntries).remember(principals.kari as Principal, 'Kari Nordmann');
    await upload('kari', [new File(['# Veileder\n\nSlik søker du.'], 'veileder.md')]);
    await call(`${base}/pipelines`, 'kari', {
      body: {
        id: 'filer',
        name: 'Filer',
        source: { kind: 'upload' },
        chunking: { minimumLength: 1 },
      },
    });

    await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} });

    expect(await settled(call)).toMatchObject({
      startedBy: 'employee:test:kari',
      startedByName: 'Kari Nordmann',
    });
    expect(await json(await call(base, 'kari'))).toMatchObject({
      lastExecution: { startedBy: 'employee:test:kari', startedByName: 'Kari Nordmann' },
    });
  });

  it('refuses types it cannot read and files over the size limit, with a reason', async () => {
    const { upload, blobs } = await boot();

    const sent = await upload('kari', [
      new File(['png'], 'bilde.png', { type: 'image/png' }),
      new File(['x'.repeat(101)], 'stor.txt'),
      new File(['liten'], 'liten.txt'),
    ]);

    expect(sent.status).toBe(201);
    expect(await json(sent)).toEqual({
      uploaded: [{ name: 'liten.txt', size: 5, type: 'text/plain' }],
      skipped: [
        { name: 'bilde.png', reason: 'unsupported_type' },
        { name: 'stor.txt', reason: 'too_large' },
      ],
    });
    expect((await blobs.list(digdir)).map((b) => b.path)).toEqual([
      'datasets/opplastet/uploads/liten.txt',
    ]);
  });

  it('stores a Parquet file for a parquet pipeline, with the Parquet media type', async () => {
    const { app, upload, blobs } = await boot();

    const sent = await upload('kari', [new File(['PAR1'], 'innspill.parquet')]);

    expect(sent.status).toBe(201);
    expect(await json(sent)).toEqual({
      uploaded: [{ name: 'innspill.parquet', size: 4, type: 'application/vnd.apache.parquet' }],
      skipped: [],
    });
    expect((await blobs.list(digdir)).map((b) => b.path)).toEqual([
      'datasets/opplastet/uploads/innspill.parquet',
    ]);
    const got = await app.request(`${base}/uploads/innspill.parquet`, {
      headers: { authorization: 'Bearer kari' },
    });
    expect(got.headers.get('content-type')).toBe('application/vnd.apache.parquet');
  });

  it('stores a JSONL file for a jsonl pipeline, with the JSON Lines media type', async () => {
    const { app, upload, blobs } = await boot();

    const sent = await upload('kari', [new File(['{"id":"a"}\n'], 'ki-tiltak.jsonl')]);

    expect(sent.status).toBe(201);
    expect(await json(sent)).toEqual({
      uploaded: [{ name: 'ki-tiltak.jsonl', size: 11, type: 'application/jsonl' }],
      skipped: [],
    });
    expect((await blobs.list(digdir)).map((b) => b.path)).toEqual([
      'datasets/opplastet/uploads/ki-tiltak.jsonl',
    ]);
    const got = await app.request(`${base}/uploads/ki-tiltak.jsonl`, {
      headers: { authorization: 'Bearer kari' },
    });
    expect(got.headers.get('content-type')).toBe('application/jsonl');
  });

  it('an .xhtml upload is read as HTML: stored as application/xhtml+xml', async () => {
    const { upload, blobs } = await boot();

    const sent = await upload('kari', [
      new File(
        ['<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Art</p></body></html>'],
        'akt.xhtml',
      ),
    ]);

    expect(sent.status).toBe(201);
    expect(await json(sent)).toMatchObject({
      uploaded: [{ name: 'akt.xhtml', type: 'application/xhtml+xml' }],
      skipped: [],
    });
    expect((await blobs.list(digdir)).map((b) => [b.path, b.contentType])).toEqual([
      ['datasets/opplastet/uploads/akt.xhtml', 'application/xhtml+xml'],
    ]);
  });

  it('refuses a request with more files than the limit and stores none of them', async () => {
    const { upload, blobs } = await boot();

    const sent = await upload(
      'kari',
      ['a', 'b', 'c', 'd'].map((n) => new File(['tekst'], `${n}.txt`)),
    );

    expect(sent.status).toBe(413);
    expect(await json(sent)).toMatchObject({ status: 413, detail: expect.stringContaining('3') });
    expect(await blobs.list(digdir)).toEqual([]);
  });

  it('refuses a request body over the limit before reading the files', async () => {
    const { upload, blobs } = await boot();

    const sent = await upload('kari', [new File(['x'.repeat(5000)], 'stor.txt')]);

    expect(sent.status).toBe(413);
    expect(sent.headers.get('content-type')).toContain('application/problem+json');
    expect(await blobs.list(digdir)).toEqual([]);
  });

  it('checks the caller before reading an upload body, and refuses a declared oversize body at once', async () => {
    const { app } = await boot();
    let read = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true;
          controller.enqueue(new Uint8Array(5000));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const path = `/tenants/${digdir}/datasets/opplastet/uploads`;

    const anonymous = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body,
      duplex: 'half',
    } as RequestInit);
    const declared = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': '5000' },
      body: 'x'.repeat(5000),
    });

    expect(anonymous.status).toBe(401);
    expect(read).toBe(false);
    expect(declared.status).toBe(413);
  });

  it('keeps another tenant and people without the dataset right out', async () => {
    const { call, upload, blobs } = await boot();
    const file = () => new File(['tekst'], 'notat.txt');

    expect((await upload('ola', [file()])).status).toBe(404);
    expect((await upload('ola', [file()], 'opplastet', other)).status).toBe(404);
    expect((await call(`${base}/uploads`, 'ola')).status).toBe(404);
    expect((await call(`/tenants/${other}/datasets/opplastet/uploads`, 'ola')).status).toBe(404);
    expect((await upload('erik', [file()])).status).toBe(403);
    expect(await blobs.list(digdir)).toEqual([]);
    expect(await blobs.list(other)).toEqual([]);
  });

  it('lists the uploaded files to whoever manages datasets or services', async () => {
    const { call, upload } = await boot();
    await upload('kari', [new File(['tekst'], 'notat.txt')]);

    const listed = await call(`${base}/uploads`, 'kari');

    expect(listed.status).toBe(200);
    expect(await json<{ data: { name: string }[] }>(listed)).toMatchObject({
      data: [{ name: 'notat.txt' }],
    });
  });

  it('refuses a member who holds only use-services to list, open or remove the uploaded files', async () => {
    const { call, upload } = await boot();
    await upload('kari', [new File(['tekst'], 'notat.txt')]);

    const listed = await call(`${base}/uploads`, 'erik');
    const opened = await call(`${base}/uploads/notat.txt`, 'erik');
    const removed = await call(`${base}/uploads/notat.txt`, 'erik', { method: 'DELETE' });

    expect([listed.status, opened.status, removed.status]).toEqual([403, 403, 403]);
  });

  it('keeps file names inside the upload folder', () => {
    expect(uploadName('../../hemmelig.pdf')).toBe('hemmelig.pdf');
    expect(uploadName('C:\\Users\\kari\\Årsrapport 2025 (endelig).docx')).toBe(
      'Årsrapport-2025-endelig.docx',
    );
    expect(uploadName('...')).toBeUndefined();
  });
});

describe('downloading an original file', () => {
  it('gives the file back as an attachment the browser saves and never runs', async () => {
    const { app, upload } = await boot();
    await upload('kari', [new File(['<script>alert(1)</script>'], 'side.html')]);

    const got = await app.request(`${base}/uploads/side.html`, {
      headers: { authorization: 'Bearer kari' },
    });

    expect(got.status).toBe(200);
    expect(await got.text()).toBe('<script>alert(1)</script>');
    expect(Object.fromEntries(got.headers)).toMatchObject({
      'content-type': 'text/html',
      'content-disposition': `attachment; filename="side.html"; filename*=UTF-8''side.html`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
    });
  });

  it("sends exactly the file's bytes and nothing else", async () => {
    const { app, upload, blobs } = await boot();
    await upload('kari', [new File(['Kort notat.'], 'notat.txt')]);
    const get = blobs.get.bind(blobs);
    blobs.get = async (key) => {
      const found = await get(key);
      if (!found) return found;
      const pool = Buffer.alloc(found.body.byteLength + 200, 'x');
      pool.set(found.body, 100);
      return { ...found, body: Buffer.from(pool.buffer, 100, found.body.byteLength) };
    };

    const got = await app.request(`${base}/uploads/notat.txt`, {
      headers: { authorization: 'Bearer kari' },
    });

    expect(got.status).toBe(200);
    expect(await got.text()).toBe('Kort notat.');
  });

  it('names a file with Norwegian letters in a header the browser reads, without breaking the header', async () => {
    const { app, upload } = await boot();
    await upload('kari', [new File(['Hei'], 'Søknad "1".txt')]);

    const got = await app.request(`${base}/uploads/S%C3%B8knad-1.txt`, {
      headers: { authorization: 'Bearer kari' },
    });

    expect(got.headers.get('content-disposition')).toBe(
      `attachment; filename="S_knad-1.txt"; filename*=UTF-8''S%C3%B8knad-1.txt`,
    );
  });

  it("another organisation cannot download a file, and neither can a member without the tenant's access", async () => {
    const { app, upload } = await boot();
    await upload('kari', [new File(['Hemmelig'], 'notat.txt')]);

    const fromOther = await app.request(`${base}/uploads/notat.txt`, {
      headers: { authorization: 'Bearer ola' },
    });
    const inOwnTenant = await app.request(
      `/tenants/${other}/datasets/opplastet/uploads/notat.txt`,
      {
        headers: { authorization: 'Bearer ola' },
      },
    );

    expect(fromOther.status).toBe(404);
    expect(await fromOther.text()).not.toContain('Hemmelig');
    expect(inOwnTenant.status).toBe(404);
  });

  it('only people download original files, not API keys or systems', async () => {
    const { app, upload } = await boot();
    await upload('kari', [new File(['Hei'], 'notat.txt')]);

    const got = await app.request(`${base}/uploads/notat.txt`, {
      headers: { authorization: 'Bearer system' },
    });

    expect(got.status).toBe(403);
    expect(((await got.json()) as { type: string }).type).toBe(
      'urn:genai:problem:upload-people-only',
    );
  });

  it('answers original-not-kept for a missing file and for a name that tries to leave the folder', async () => {
    const { app, upload } = await boot();
    await upload('kari', [new File(['Hei'], 'notat.txt')]);

    for (const name of ['borte.txt', '..%2F..%2Fannet%2Fnotat.txt', '.notat.txt']) {
      const got = await app.request(`${base}/uploads/${name}`, {
        headers: { authorization: 'Bearer kari' },
      });
      expect(got.status).toBe(404);
      expect(((await got.json()) as { type: string }).type).toBe(
        'urn:genai:problem:original-not-kept',
      );
    }
  });
});

/**
 * Runs on the knowledge database, as the API records them: a full run ends at once as succeeded,
 * and a push run is recorded running with its documents, or refused when its queue is missing.
 */
const knowledgeRuns = (options: { queue?: 'missing' } = {}) => {
  const executions = new InMemoryExecutionStore();
  const pushes: { run: string; records: string[] }[] = [];
  const runs: JobRunStore = {
    start: async (input) => {
      const value: Execution = {
        ...input,
        status: 'succeeded',
        runsAsJobs: true,
        endedAt: input.startedAt,
        report: { stored: 1, skipped: 0, failed: [] },
      };
      await executions.save(value);
      return { ok: true, value };
    },
    cancel: async () => undefined,
    redrive: async () => ({ ok: false, message: 'not here' }),
    readmit: async () => ({ ok: false, message: 'not here' }),
    approve: async () => ({ ok: false, message: 'not here' }),
    push: async ({ records, ...input }) => {
      if (options.queue === 'missing')
        return { ok: false, missing: true, message: 'the push queue does not exist yet' };
      pushes.push({ run: input.id, records });
      const value: Execution = { ...input, status: 'running', runsAsJobs: true, push: true };
      await executions.save(value);
      return { ok: true, value };
    },
  };
  return { jobRuns: { runsAsJobs: () => true, runs }, executions, pushes };
};

describe('uploads into a dataset on the knowledge database', () => {
  const uploadPipeline = {
    id: 'filer',
    name: 'Opplastede filer',
    source: { kind: 'upload' },
    chunking: { minimumLength: 1 },
  };
  const record = (name: string) =>
    uploadDocumentId(digdir, `${uploadPrefix(`${digdir}/opplastet`, digdir)}${name}`);

  it('an upload or a file delete is one push run of its documents, and the upload answers with it', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload } = await boot(knowledge);
    expect((await call(`${base}/pipelines`, 'kari', { body: uploadPipeline })).status).toBe(201);
    expect((await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} })).status).toBe(202);

    const sent = await upload('kari', [
      new File(['# A\n\nInnhold.'], 'a.md'),
      new File(['# B\n\nInnhold.'], 'b.md'),
    ]);
    expect(sent.status).toBe(201);
    const answer = await json<{ run?: string }>(sent);
    expect(knowledge.pushes).toEqual([
      { run: answer.run, records: [record('a.md'), record('b.md')] },
    ]);

    expect((await call(`${base}/uploads/a.md`, 'kari', { method: 'DELETE' })).status).toBe(204);
    expect(knowledge.pushes[1]).toEqual({ run: expect.any(String), records: [record('a.md')] });
  });

  it('a Parquet file uploaded or deleted is left out of the push, since the upload pipeline leaves it out', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', { body: uploadPipeline });
    await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} });

    const both = await upload('kari', [
      new File(['# A\n\nInnhold.'], 'a.md'),
      new File(['PAR1'], 'innspill.parquet'),
    ]);
    expect(both.status).toBe(201);
    expect(knowledge.pushes).toEqual([{ run: expect.any(String), records: [record('a.md')] }]);

    const alone = await upload('kari', [new File(['PAR1'], 'tabell.parquet')]);
    expect(alone.status).toBe(201);
    expect(await json(alone)).not.toHaveProperty('run');
    const removed = await call(`${base}/uploads/innspill.parquet`, 'kari', { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(knowledge.pushes).toHaveLength(1);
  });

  it('a JSONL file uploaded is left out of the push, since the upload pipeline leaves it out', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', { body: uploadPipeline });
    await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} });

    const both = await upload('kari', [
      new File(['# A\n\nInnhold.'], 'a.md'),
      new File(['{"id":"a"}\n'], 'ki-tiltak.jsonl'),
    ]);
    expect(both.status).toBe(201);
    expect(knowledge.pushes).toEqual([{ run: expect.any(String), records: [record('a.md')] }]);
  });

  it('an upload into a dataset whose pipeline is not an upload pipeline only stores the file', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', {
      body: {
        id: 'kudos',
        name: 'Kudos',
        source: { kind: 'kudos', types: ['Årsrapport'] },
        chunking: { minimumLength: 1 },
      },
    });
    expect((await call(`${base}/pipelines/kudos/execute`, 'kari', { body: {} })).status).toBe(202);
    const sent = await upload('kari', [new File(['# A\n\nInnhold.'], 'a.md')]);
    expect(sent.status).toBe(201);
    expect(await json(sent)).not.toHaveProperty('run');
    expect(knowledge.pushes).toEqual([]);
    const listed = await json<{ data: { name: string }[] }>(await call(`${base}/uploads`, 'kari'));
    expect(listed.data.map((f) => f.name)).toEqual(['a.md']);
  });

  it('an upload before the first full run of its upload pipeline only stores the file, for that run to read', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', { body: uploadPipeline });
    const sent = await upload('kari', [new File(['# A\n\nInnhold.'], 'a.md')]);
    expect(await json(sent)).not.toHaveProperty('run');
    expect(knowledge.pushes).toEqual([]);
  });

  it('an upload stores its file when the push queue does not exist yet', async () => {
    const knowledge = knowledgeRuns({ queue: 'missing' });
    const { call, upload } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', { body: uploadPipeline });
    await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} });
    const sent = await upload('kari', [new File(['# A\n\nInnhold.'], 'a.md')]);
    expect(sent.status).toBe(201);
    expect(await json(sent)).toEqual({
      uploaded: [{ name: 'a.md', size: 13, type: 'text/markdown' }],
      skipped: [],
    });
    const listed = await json<{ data: { name: string }[] }>(await call(`${base}/uploads`, 'kari'));
    expect(listed.data.map((f) => f.name)).toEqual(['a.md']);
  });

  it('an upload or a file delete refused as a run start changes no file', async () => {
    const knowledge = knowledgeRuns();
    const { call, upload, blobs, platform } = await boot(knowledge);
    await call(`${base}/pipelines`, 'kari', { body: uploadPipeline });
    await call(`${base}/pipelines/filer/execute`, 'kari', { body: {} });
    await upload('kari', [new File(['# A\n\nInnhold.'], 'a.md')]);
    const before = await blobs.list(digdir, '');

    platform.ingestion.holdWith(async () => 'opplastet-switch');
    const refused = await upload('kari', [new File(['# B\n\nInnhold.'], 'b.md')]);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({
      detail: expect.stringMatching(/switched to another search engine/),
    });
    expect((await call(`${base}/uploads/a.md`, 'kari', { method: 'DELETE' })).status).toBe(409);
    expect(await blobs.list(digdir, '')).toEqual(before);
    expect(knowledge.pushes).toHaveLength(1);
  });
});
