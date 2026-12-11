import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import {
  apiKeyDigest,
  createAuthenticator,
  InMemoryApiKeys,
  type StoredApiKey,
} from '@genai/identity';
import type { Event } from '@genai/contracts';
import { envSecrets, InMemoryEventLog, InMemoryTaskStore } from '@genai/kernel';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemBlobStore, InMemoryBlobStore, type BlobStore } from '@genai/port-blob';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import { callerFrom, createPlatform } from './composition.js';
import {
  runDocumentsFolder,
  uploadFolder,
  uploadReadingName,
  uploadTookName,
  type UploadConvertJob,
  type UploadReading,
  type UploadTook,
} from '@genai/jobs';
import { docxType, pdfType, readMedia } from '@genai/adapter-openai';
import {
  deleteConversationDocuments,
  fileInputOf,
  runtimeDocumentStore,
  runtimeDocumentTypes,
} from './runtime-documents.js';
import { documentTypes, modelRowsFromDefinition } from '@genai/ui-blocks/builder';
import { digdir, files, klarsprak } from './testkit.js';
import { kernelTaskReader, toTimeline } from './timeline.js';

// The text types the API reads itself; PDF and Word need a worker.
const textTypes = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];
/** The types the worker reads, written out so a change to `convertedTypes` shows here. */
const readByWorker = [pdfType, docxType, 'text/html', 'application/xhtml+xml'];

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const key = (id: string, extra: Partial<StoredApiKey> = {}): StoredApiKey => ({
  id,
  name: id,
  digest: apiKeyDigest(`gp_${id}`),
  tenant: digdir,
  scopes: ['query'],
  datasets: [],
  agents: [],
  ...extra,
});

/** The worker's part in the tests: what upload.convert writes next to each upload. */
type Worker = (job: UploadConvertJob) => UploadReading | undefined;

const boot = async (
  options: {
    worker?: Worker;
    noWorker?: boolean;
    /** How the worker says it read each upload, written before the reading as upload.convert does. */
    took?: (job: UploadConvertJob) => UploadTook | undefined;
  } = {},
) => {
  const jobs: UploadConvertJob[] = [];
  const model = await fakeHttp(() => ({
    status: 200,
    json: {
      id: 'c1',
      object: 'chat.completion',
      created: 0,
      model: 'gpt-test',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Enklere tekst.' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  }));
  servers.push(model);
  const keys = new InMemoryApiKeys();
  keys.add(key('frontend', { service: 'klarsprak' }));
  keys.add(key('other', { service: 'tekstsjekk' }));
  const authenticator = createAuthenticator({ apiKeys: keys });
  const settings = new SettingsRegistry(platformSettings);
  const blobs = new InMemoryBlobStore();
  const log = new InMemoryEventLog();
  const tasks = new InMemoryTaskStore();
  const platform = await createPlatform({
    blobStore: blobs,
    ...(options.noWorker
      ? {}
      : {
          uploadConvert: async (job: UploadConvertJob) => {
            jobs.push(job);
            const took = options.took?.(job);
            if (took)
              await blobs.put(
                { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadTookName}` },
                new TextEncoder().encode(JSON.stringify(took)),
                'application/json',
              );
            const reading = options.worker?.(job);
            if (reading)
              await blobs.put(
                { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadReadingName}` },
                new TextEncoder().encode(JSON.stringify(reading)),
                'application/json',
              );
          },
        }),
    log,
    tasks,
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: model.url,
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [{ id: 'fake/gpt', endpoint: 'fake', deployment: 'gpt', residency: 'norway' }],
      },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    settings,
    prices: {},
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => new InMemoryDefinitionStore(p),
    policy: { decide: async () => ({ allow: true }) },
    authenticate: async (request) => {
      const found = await authenticator.authenticate(request);
      return found && callerFrom(found);
    },
  });
  for (const [id, knowledge] of [
    ['klarsprak', { datasets: [], runtimeDocuments: true }],
    ['tekstsjekk', { datasets: [] }],
  ] as const) {
    const definition = klarsprak({ id });
    await platform.definitions.publish(
      {
        ...definition,
        spec: {
          ...definition.spec,
          input: { accepts: ['text/plain', 'text/markdown', pdfType, docxType] },
          knowledge,
          exposure: { rest: true, chat: true },
          model: { primary: 'fake/gpt', residency: 'norway' },
        },
      },
      'test',
      'test',
      files,
    );
  }
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings,
    extensions: platform.extensions,
  });
  const app = createApp('test', {
    platform: {
      store: platform.definitions,
      plugins: platform.plugins,
      settings,
      admin,
      auth: { authenticate: async () => undefined },
      tenantGate: platform.tenantGate,
    },
  });
  platform.mount(app, admin);
  const send = (path: string, keyId: string, body?: unknown, method?: string) =>
    app.request(path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        'x-api-key': `gp_${keyId}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { send, model, blobs, log, tasks, platform, jobs };
};

const encoded = (text: string) => Buffer.from(text, 'utf8').toString('base64');

const ask = (documents: unknown) => ({
  model: 'klarsprak__default',
  messages: [{ role: 'user', content: 'Hva er fristen i brevet?' }],
  genai_documents: documents,
});

describe('documents an employee attaches to a question', () => {
  it('offers every type it can read, PDF and Word too, whatever input.accepts says, and only when the service takes runtime documents', () => {
    expect(
      runtimeDocumentTypes({
        knowledge: { runtimeDocuments: true },
        input: {
          accepts: ['text/plain', 'application/pdf', 'image/png', 'text/markdown; charset=utf-8'],
        },
      }),
    ).toEqual([...textTypes, ...readByWorker]);
    expect(runtimeDocumentTypes({ input: { accepts: ['text/plain'] } })).toEqual([]);
  });

  it('with files in the conversation on, a person can pick PDF and Word though input.accepts only says text', () => {
    // `text/plain` in `input.accepts` is the builder's «Tekst» choice: the person types (#1312).
    const spec = {
      uploads: { conversation: true },
      exposure: { chat: true },
      input: { accepts: ['text/plain'] },
    };
    const every = [...textTypes, ...readByWorker];
    const [row] = modelRowsFromDefinition({ metadata: { tenant: digdir, id: 'svar' }, spec });

    expect(runtimeDocumentTypes(spec)).toEqual(every);
    expect(row?._documents).toEqual({ accepts: every });
    // PDF and Word only where a worker reads them.
    expect(runtimeDocumentTypes(spec, { converted: false })).toEqual(textTypes);
  });

  it('HTML is offered in a chat only where a worker reads it', () => {
    const spec = { uploads: { conversation: true }, exposure: { chat: true } };
    expect(runtimeDocumentTypes(spec)).toEqual(
      expect.arrayContaining(['text/html', 'application/xhtml+xml']),
    );
    expect(runtimeDocumentTypes(spec, { converted: false })).not.toContain('text/html');
    expect(runtimeDocumentTypes(spec, { converted: false })).not.toContain('application/xhtml+xml');
  });

  it("the builder's preview offers the same file types the API takes", () => {
    const spec = {
      uploads: { conversation: true },
      exposure: { chat: true },
      input: { accepts: [...documentTypes, 'image/png', 'audio/mpeg'] },
    };
    const [row] = modelRowsFromDefinition({ metadata: { tenant: digdir, id: 'svar' }, spec });

    expect(row?._documents).toEqual({ accepts: runtimeDocumentTypes(spec) });
  });

  it('a service on the old documents field still takes documents', async () => {
    const accepts = ['text/plain', 'application/pdf'];
    expect(
      runtimeDocumentTypes({ knowledge: { runtimeDocuments: true }, input: { accepts } }),
    ).toEqual([...textTypes, ...readByWorker]);
    // klarsprak is published with `knowledge.runtimeDocuments: true` and no `uploads`.
    const { send, model } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'brev.txt', media_type: 'text/plain', data: encoded('Fristen er 1. mai.') }]),
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(model.seen.at(-1)?.body)).toContain('Fristen er 1. mai.');
  });

  it('takes a CSV file with a question though input.accepts does not list it', async () => {
    // klarsprak's input.accepts names text, Markdown, PDF and Word, not CSV (#1312).
    const { send, model } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'frister.csv', media_type: 'text/csv', data: encoded('sak,frist\nA,1. mai') }]),
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(model.seen.at(-1)?.body)).toContain('1. mai');
  });

  it('uploads.conversation true takes documents as runtimeDocuments did', () => {
    const accepts = ['text/plain', 'application/pdf', 'image/png'];
    expect(
      runtimeDocumentTypes({
        uploads: { conversation: true, kept: false },
        knowledge: { runtimeDocuments: false },
        input: { accepts },
      }),
    ).toEqual(runtimeDocumentTypes({ knowledge: { runtimeDocuments: true }, input: { accepts } }));
    expect(runtimeDocumentTypes({ uploads: { conversation: false }, input: { accepts } })).toEqual(
      [],
    );
  });

  it('lists the document types and limits in /v1/models for a service that takes documents', async () => {
    const { send } = await boot();
    const body = (await (await send('/v1/models', 'frontend')).json()) as {
      data: { id: string; _documents?: unknown }[];
    };
    const other = (await (await send('/v1/models', 'other')).json()) as {
      data: { _documents?: unknown }[];
    };

    expect(body.data.find((m) => m.id === 'klarsprak__default')?._documents).toEqual({
      accepts: [...textTypes, ...readByWorker],
      max_bytes: 10 * 1024 * 1024,
      max_count: 5,
    });
    expect(other.data.every((m) => m._documents === undefined)).toBe(true);
  });

  it('stores an attached document in the caller’s own organisation and gives its text to the model', async () => {
    const { send, model, blobs } = await boot();
    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([
        { name: '../brev.md', media_type: 'text/markdown', data: encoded('Fristen er 1. mars.') },
      ]),
    );

    expect(response.status).toBe(200);
    expect(JSON.stringify(model.seen.at(-1)?.body)).toContain('Fristen er 1. mars.');
    const stored = await blobs.list(digdir, runDocumentsFolder);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.path).toMatch(/^run-documents\/991825827\.klarsprak\/[^/]+\/brev\.md$/);
    expect(await blobs.list('987654321', runDocumentsFolder)).toEqual([]);
  });

  it('refuses documents to a service that does not take them, of a wrong type, too large or not text', async () => {
    const { send, blobs } = await boot();
    const refused = await send('/v1/chat/completions', 'other', {
      ...ask([{ name: 'a.txt', media_type: 'text/plain', data: encoded('x') }]),
      model: 'tekstsjekk__default',
    });
    const pdf = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'a.pdf', media_type: 'application/pdf', data: encoded('%PDF') }]),
    );
    const large = await send(
      '/v1/chat/completions',
      'frontend',
      ask([
        {
          name: 'a.txt',
          media_type: 'text/plain',
          data: encoded('x'.repeat(10 * 1024 * 1024 + 1)),
        },
      ]),
    );
    const binary = await send(
      '/v1/chat/completions',
      'frontend',
      ask([
        {
          name: 'a.txt',
          media_type: 'text/plain',
          data: Buffer.from([0xff, 0xfe, 0x00]).toString('base64'),
        },
      ]),
    );

    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'documents_not_accepted',
    );
    expect([pdf.status, large.status, binary.status]).toEqual([415, 413, 415]);
    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([]);
  });

  const converse = async (send: Awaited<ReturnType<typeof boot>>['send'], text: string) => {
    const response = await send('/v1/chat/completions', 'frontend', {
      ...ask([{ name: 'brev.txt', media_type: 'text/plain', data: encoded(text) }]),
      genai_conversation: true,
    });
    const body = (await response.json()) as { conversation_id: string };
    expect({ status: response.status, body }).toMatchObject({ status: 200 });
    return body.conversation_id;
  };

  it('deleting a conversation deletes its uploaded documents', async () => {
    const { send, blobs } = await boot();
    const id = await converse(send, 'Fristen er 1. mars.');
    // The file, and the mark that its question was stored (#1170).
    expect(await blobs.list(digdir, runDocumentsFolder)).toHaveLength(2);

    const deleted = await send(`/api/conversations/${id}`, 'frontend', undefined, 'DELETE');

    expect(deleted.status).toBe(200);
    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([]);
  });

  it('deleting a conversation erases the task events of its turns, but not other conversations', async () => {
    const { send, log, tasks } = await boot();
    const gone = await converse(send, 'Fristen er 1. mars.');
    const kept = await converse(send, 'Fristen er 2. april.');
    const inputOf = async (thread: string) => {
      const task = tasks.all().find((t) => t.task.thread === thread)?.task;
      const events: Event[] = [];
      for await (const e of log.read(task?.id ?? '', 0, () => false)) events.push(e);
      return events.find((e) => e.type === 'kernel.task.input')?.data;
    };
    expect(JSON.stringify(await inputOf(gone))).toContain('Fristen er 1. mars.');

    await send(`/api/conversations/${gone}`, 'frontend', undefined, 'DELETE');

    expect(await inputOf(gone)).toEqual({ erased: true });
    expect(JSON.stringify(await inputOf(kept))).toContain('Fristen er 2. april.');
  });

  it('a run whose conversation was deleted reads as erased, with the time it was erased', async () => {
    const { send, tasks, platform } = await boot();
    const gone = await converse(send, 'Fristen er 1. mars.');
    const kept = await converse(send, 'Fristen er 2. april.');
    const reader = kernelTaskReader(
      platform.kernel,
      { kind: 'operator', issuer: 'platform', subject: 'task-reader' },
      tasks,
    );
    const timelineOf = async (thread: string) => {
      const id = tasks.all().find((t) => t.task.thread === thread)?.task.id ?? '';
      const task = await reader.task(id);
      if (!task) throw new Error(`no task for ${thread}`);
      const erasure = await reader.erasure?.(digdir, id);
      return toTimeline(task, await reader.events(id), new Date(), undefined, {
        ...(erasure ? { erasure } : {}),
      });
    };
    const before = Date.now();

    await send(`/api/conversations/${gone}`, 'frontend', undefined, 'DELETE');

    const erased = await timelineOf(gone);
    expect(erased.erasure).toEqual({ reason: 'conversation-deleted', at: expect.any(String) });
    expect(Date.parse(erased.erasure?.at ?? '')).toBeGreaterThanOrEqual(before - 1000);
    expect(erased.steps.at(-1)).toMatchObject({ type: 'result', summary: 'Svaret er slettet' });
    expect(erased.steps.some((s) => s.title === 'Innholdet er ikke tilgjengelig')).toBe(false);
    expect(erased).toMatchObject({ status: 'completed', inputTokens: 10, outputTokens: 5 });
    expect((await timelineOf(kept)).erasure).toBeUndefined();
  });

  it('deleting a conversation leaves other conversations’ documents alone', async () => {
    const { send, blobs } = await boot();
    const gone = await converse(send, 'Fristen er 1. mars.');
    const kept = await converse(send, 'Fristen er 2. april.');
    await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'løs.txt', media_type: 'text/plain', data: encoded('Uten samtale.') }]),
    );
    await blobs.put(
      { tenant: '987654321', path: `${runDocumentsFolder}/x/conversations/c-${gone}/a/b.txt` },
      new TextEncoder().encode('annen virksomhet'),
      'text/plain',
    );

    await send(`/api/conversations/${gone}`, 'frontend', undefined, 'DELETE');

    const left = (await blobs.list(digdir, runDocumentsFolder)).map((b) => b.path);
    // The kept conversation's file and its asked mark (#1170), and the file sent without one.
    expect(left).toHaveLength(3);
    expect(left.filter((p) => p.includes(`/conversations/c-${kept}/`))).toHaveLength(2);
    expect(left.some((p) => p.includes(gone))).toBe(false);
    expect(await blobs.list('987654321', runDocumentsFolder)).toHaveLength(1);
  });

  it('stores and deletes the documents of a conversation whose id starts with a dash or underscore', async () => {
    const blobs = new InMemoryBlobStore();
    const documents = runtimeDocumentStore(blobs);
    const principal = {
      kind: 'employee',
      issuer: 'test',
      subject: 'kari',
      tenant: digdir,
    } as const;
    const body = new TextEncoder().encode('Fristen er 1. mars.');
    for (const id of ['-a1', '_b2'])
      await documents.store(
        principal,
        [{ name: 'brev.txt', mediaType: 'text/plain', body }],
        `${digdir}/klarsprak/default`,
        id,
      );

    expect(await deleteConversationDocuments(blobs, digdir, '-a1')).toBe(1);
    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([
      expect.objectContaining({ path: expect.stringContaining('/conversations/c-_b2/') }),
    ]);
  });
});

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const pdfBytes = (text = 'Fristen') =>
  new TextEncoder().encode(`%PDF-1.4\n1 0 obj << >> endobj\n% ${text}\n%%EOF\n`);
/** The first bytes of a .docx: a zip whose entries include word/document.xml. */
const docxBytes = () =>
  new Uint8Array([
    0x50,
    0x4b,
    0x03,
    0x04,
    ...new TextEncoder().encode('....[Content_Types].xml....word/document.xml....'),
  ]);
/** A Word file saved with a password: a compound file holding an EncryptedPackage stream. */
const lockedDocxBytes = () =>
  new Uint8Array([
    0xd0,
    0xcf,
    0x11,
    0xe0,
    0xa1,
    0xb1,
    0x1a,
    0xe1,
    ...Buffer.alloc(64),
    ...Buffer.from('EncryptedPackage', 'utf16le'),
  ]);
const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;
const promptOf = (model: Awaited<ReturnType<typeof boot>>['model']) =>
  JSON.stringify(model.seen.at(-1)?.body);
const pages = (...texts: [number, string][]): UploadReading => ({
  pages: texts.map(([page, text]) => ({ page, text })),
  skipped: { pages: [], images: 0 },
});

describe('the one intake reads PDF and Word sent with a question', () => {
  it('a PDF sent with a question reaches the model as its pages, read by upload.convert', async () => {
    const { send, model, jobs } = await boot({
      worker: () => pages([1, 'Innledning.'], [3, 'Fristen er 1. mars.']),
    });

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'rapport.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
    );

    expect(response.status).toBe(200);
    expect(promptOf(model)).toContain('Fristen er 1. mars.');
    // Ids only: no file name in the job (ADR 0041).
    expect(jobs).toHaveLength(1);
    expect(JSON.stringify(jobs[0])).not.toContain('rapport');
  });

  it('a Word file sent with a question is read', async () => {
    const { send, model } = await boot({
      worker: () => ({
        pages: [{ text: 'Vedtaket gjelder fra 1. mars.' }],
        skipped: { pages: [], images: 0 },
      }),
    });

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'vedtak.docx', media_type: docxType, data: base64(docxBytes()) }]),
    );

    expect(response.status).toBe(200);
    expect(promptOf(model)).toContain('Vedtaket gjelder fra 1. mars.');
  });

  it('a plain text file is read at intake with no job', async () => {
    const { send, model, jobs } = await boot();

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'brev.txt', media_type: 'text/plain', data: encoded('Fristen er 1. mars.') }]),
    );

    expect(response.status).toBe(200);
    expect(promptOf(model)).toContain('Fristen er 1. mars.');
    expect(jobs).toEqual([]);
  });

  it('an encrypted PDF is refused with document_encrypted', async () => {
    const { send, model } = await boot({ worker: () => ({ refused: 'document_encrypted' }) });
    const before = model.seen.length;

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'hemmelig.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
    );

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toBe('document_encrypted');
    expect(model.seen.length).toBe(before);
  });

  it('an encrypted Word file is refused with document_encrypted before any job is sent', async () => {
    const { send, jobs, blobs } = await boot();

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'hemmelig.docx', media_type: docxType, data: base64(lockedDocxBytes()) }]),
    );

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toBe('document_encrypted');
    expect(jobs).toEqual([]);
    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([]);
  });

  it('a scanned PDF with no text is refused with document_no_text instead of answering', async () => {
    const { send, model } = await boot({ worker: () => ({ refused: 'document_no_text' }) });
    const before = model.seen.length;

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'skannet.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
    );

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toBe('document_no_text');
    expect(model.seen.length).toBe(before);
  });

  it('a PDF with some scanned pages is answered and lists the skipped pages in skipped_documents', async () => {
    const { send } = await boot({
      worker: () => ({
        pages: [{ page: 1, text: 'Innledning.' }],
        skipped: { pages: [2, 3], images: 1 },
      }),
    });

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'rapport.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
    );

    expect(response.status).toBe(200);
    expect(((await response.json()) as { skipped_documents?: unknown }).skipped_documents).toEqual([
      { name: 'rapport', skipped_pages: [2, 3], skipped_images: 1 },
    ]);
  });

  it('a file over the limit is refused with document_too_large', async () => {
    const { send, blobs } = await boot();
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(pdfBytes());

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'stor.pdf', media_type: pdfType, data: base64(big) }]),
    );

    expect(response.status).toBe(413);
    expect(await errorOf(response)).toBe('document_too_large');
    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([]);
  });

  it('a sixth file is refused with invalid_documents', async () => {
    const { send } = await boot();
    const text = { name: 'a.txt', media_type: 'text/plain', data: encoded('x') };
    const filePart = {
      type: 'file',
      file: { filename: 'b.pdf', file_data: `data:${pdfType};base64,${base64(pdfBytes())}` },
    };

    const response = await send('/v1/chat/completions', 'frontend', {
      ...ask([text, text, text, text]),
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'Hva står det?' }, filePart, filePart],
        },
      ],
    });

    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe('invalid_documents');
  });

  it('a file whose content does not match its media type is refused', async () => {
    // A worker that reads anything, so a missing check answers 200 at once instead of waiting.
    const { send, jobs } = await boot({ worker: () => pages([1, 'Lest.']) });
    const refused = await Promise.all([
      send(
        '/v1/chat/completions',
        'frontend',
        ask([{ name: 'a.pdf', media_type: pdfType, data: encoded('bare tekst') }]),
      ),
      send(
        '/v1/chat/completions',
        'frontend',
        ask([{ name: 'a.docx', media_type: docxType, data: base64(pdfBytes()) }]),
      ),
      send(
        '/v1/chat/completions',
        'frontend',
        ask([{ name: 'a.txt', media_type: 'text/plain', data: base64(pdfBytes().fill(0, 9)) }]),
      ),
    ]);

    expect(refused.map((r) => r.status)).toEqual([415, 415, 415]);
    expect(await Promise.all(refused.map(errorOf))).toEqual([
      'unsupported_document_type',
      'unsupported_document_type',
      'unsupported_document_type',
    ]);
    expect(jobs).toEqual([]);
  });

  it("text over 100,000 characters across a question's files is refused with document_too_long", async () => {
    const { send, model } = await boot({
      worker: () => pages([1, 'y'.repeat(50_000)]),
    });
    const before = model.seen.length;

    const response = await send(
      '/v1/chat/completions',
      'frontend',
      ask([
        { name: 'a.txt', media_type: 'text/plain', data: encoded('x'.repeat(50_001)) },
        { name: 'b.pdf', media_type: pdfType, data: base64(pdfBytes()) },
      ]),
    );

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toBe('document_too_long');
    expect(model.seen.length).toBe(before);
  });

  it('a question gives up after 2 minutes with document_conversion_timeout', async () => {
    const blobs = new InMemoryBlobStore();
    let clock = 0;
    const slept: number[] = [];
    const store = runtimeDocumentStore(blobs, {
      convert: async () => {},
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
    });

    const stored = await store.store(
      { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
      [{ name: 'treg.pdf', mediaType: pdfType, body: pdfBytes() }],
      'klarsprak',
    );
    const read = await stored.parts;

    expect(stored.reading).toEqual(['treg']);
    expect(read).toMatchObject({ code: 'document_conversion_timeout', status: 504 });
    expect(clock).toBe(2 * 60 * 1000);
    expect(new Set(slept)).toEqual(new Set([1000]));
  });

  it('a streamed question sends a reading event while its file converts', async () => {
    const { send } = await boot({ worker: () => pages([1, 'Fristen er 1. mars.']) });

    const response = await send('/v1/chat/completions', 'frontend', {
      ...ask([{ name: 'rapport.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
      stream: true,
    });
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);

    expect(response.status).toBe(200);
    expect(events[0]?.genai_reading).toEqual({ documents: ['rapport'] });
    expect(typeof events[1]?.genai_task).toBe('string');
    expect(events.at(-1)?.choices).toMatchObject([{ finish_reason: 'stop' }]);
  });

  it('a streamed question whose file cannot be read ends with its error', async () => {
    const { send } = await boot({ worker: () => ({ refused: 'document_no_text' }) });

    const response = await send('/v1/chat/completions', 'frontend', {
      ...ask([{ name: 'skannet.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
      stream: true,
    });
    const text = await response.text();

    expect(text).toContain('"genai_reading"');
    expect(text).toContain('"code":"document_no_text"');
    expect(text).toContain('"finish_reason":"error"');
    expect(text.trim().endsWith('data: [DONE]')).toBe(true);
  });

  it('a step-flow PDF reaches its step unconverted', async () => {
    const blobs = new InMemoryBlobStore();
    const jobs: UploadConvertJob[] = [];
    const store = runtimeDocumentStore(blobs, { convert: async (job) => void jobs.push(job) });
    const read = readMedia(
      [
        {
          type: 'file',
          file: {
            filename: 'søknad.pdf',
            file_data: `data:${pdfType};base64,${base64(pdfBytes())}`,
          },
        },
      ],
      undefined,
      [pdfType],
      [pdfType],
    );
    if (!Array.isArray(read)) throw new Error(read.message);

    const stored = await store.store(
      { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
      read,
      'flyt',
    );
    const parts = await stored.parts;

    expect(read[0]?.asFile).toBe(true);
    expect(jobs).toEqual([]);
    expect(stored.reading).toEqual([]);
    expect(parts).toMatchObject({ parts: [{ mime: pdfType, body: { kind: 'blob' } }] });
  });

  it("an upload's converted text is deleted with its conversation", async () => {
    const { send, blobs } = await boot({ worker: () => pages([1, 'Fristen er 1. mars.']) });
    const response = await send('/v1/chat/completions', 'frontend', {
      ...ask([{ name: 'rapport.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
      genai_conversation: true,
    });
    const { conversation_id: conversation } = (await response.json()) as {
      conversation_id: string;
    };
    const stored = await blobs.list(digdir, runDocumentsFolder);
    expect(stored.map((b) => b.path.split('/').slice(-2).join('/'))).toEqual(
      expect.arrayContaining([expect.stringMatching(/rapport\.pdf$/), uploadReadingName]),
    );

    await deleteConversationDocuments(blobs, digdir, conversation);

    expect(await blobs.list(digdir, runDocumentsFolder)).toEqual([]);
  });

  it('input-fields offers PDF and docx when the service reads documents', () => {
    const files = fileInputOf({
      spec: {
        knowledge: { runtimeDocuments: true },
        input: { accepts: ['text/plain', pdfType, docxType] },
      },
    });

    expect(files.documents).toEqual({
      accepts: [...textTypes, ...readByWorker],
      maxBytes: 10 * 1024 * 1024,
      maxCount: 5,
    });
    expect(files.maxRequestBytes).toBe(32 * 1024 * 1024);
  });

  it('PDF and Word are refused at once where no worker can read them', async () => {
    const store = runtimeDocumentStore(new InMemoryBlobStore());

    const stored = await store.store(
      { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
      [{ name: 'rapport.pdf', mediaType: pdfType, body: pdfBytes() }],
      'klarsprak',
    );

    expect(await stored.parts).toMatchObject({ code: 'documents_not_accepted' });
  });
  it('an upload named reading keeps its reading beside it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'runtime-documents-'));
    try {
      const blobs = new FileSystemBlobStore(root);
      const store = runtimeDocumentStore(blobs, {
        convert: async (job) => {
          await blobs.put(
            { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadReadingName}` },
            new TextEncoder().encode(JSON.stringify(pages([1, 'Fristen er 1. mars.']))),
            'application/json',
          );
        },
      });

      const stored = await store.store(
        { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
        [
          { name: 'reading', mediaType: pdfType, body: pdfBytes() },
          // Azure Files and macOS ignore case, so `Reading` is the same folder.
          { name: 'Reading', mediaType: pdfType, body: pdfBytes() },
        ],
        'klarsprak',
      );

      expect(await stored.parts).toMatchObject({
        parts: [
          { body: { kind: 'text', text: 'Fristen er 1. mars.' } },
          { body: { kind: 'text', text: 'Fristen er 1. mars.' } },
        ],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('when a job cannot be sent, the files already kept are deleted and none is waited on', async () => {
    const blobs = new InMemoryBlobStore();
    let sent = 0;
    let polls = 0;
    const store = runtimeDocumentStore(blobs, {
      convert: async () => {
        sent += 1;
        if (sent > 1) throw new Error('the queue is down');
      },
      sleep: async () => {
        polls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
    });

    const stored = await store.store(
      { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
      [
        { name: 'a.pdf', mediaType: pdfType, body: pdfBytes() },
        { name: 'b.pdf', mediaType: pdfType, body: pdfBytes() },
      ],
      'klarsprak',
    );
    expect(await stored.parts).toMatchObject({ code: 'documents_not_accepted' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = polls;
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await blobs.list(digdir)).toEqual([]);
    expect(polls).toBe(after);
  });

  it('a Blob read that fails while later files are still kept fails the question, not the process', async () => {
    const blobs = new InMemoryBlobStore();
    const failing: BlobStore = {
      put: (key, body, type) => blobs.put(key, body, type),
      head: (key) => blobs.head(key),
      list: (tenant, prefix) => blobs.list(tenant, prefix),
      delete: (key) => blobs.delete(key),
      deleteFolder: (tenant, folder) => blobs.deleteFolder(tenant, folder),
      get: async () => {
        throw new Error('blob store is down');
      },
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const store = runtimeDocumentStore(failing, {
        // The second file's job is sent after the first file's read has already failed.
        convert: () => new Promise((resolve) => setTimeout(resolve, 20)),
      });

      const stored = await store.store(
        { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
        [
          { name: 'a.pdf', mediaType: pdfType, body: pdfBytes() },
          { name: 'b.pdf', mediaType: pdfType, body: pdfBytes() },
        ],
        'klarsprak',
      );
      await expect(stored.parts).rejects.toThrow('blob store is down');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it("discarding a question's files deletes them and their readings", async () => {
    const { blobs } = await boot();
    const store = runtimeDocumentStore(blobs, {
      convert: async (job) => {
        await blobs.put(
          { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadReadingName}` },
          new TextEncoder().encode(JSON.stringify(pages([1, 'Lest.']))),
          'application/json',
        );
      },
    });
    const before = await blobs.list(digdir);

    const stored = await store.store(
      { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
      [
        { name: 'a.pdf', mediaType: pdfType, body: pdfBytes() },
        { name: 'b.txt', mediaType: 'text/plain', body: new TextEncoder().encode('Hei') },
      ],
      'playground',
    );
    await stored.parts;
    await stored.discard();

    expect(await blobs.list(digdir)).toEqual(before);
  });

  it("a question's discard removes its upload folder with a stopped write's bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), 'discard-'));
    try {
      const blobs = new FileSystemBlobStore(root);
      const store = runtimeDocumentStore(blobs, {
        convert: async (job) => {
          // The reading's bytes land, and the worker stops before their metadata.
          const folder = join(root, job.tenant, 'data', ...uploadFolder(job).split('/'));
          await mkdir(join(folder, 'reading'), { recursive: true });
          await writeFile(join(folder, 'reading', 'parts.json'), '[]');
        },
      });

      const stored = await store.store(
        { subject: 'kari', tenant: digdir } as Parameters<typeof store.store>[0],
        [{ name: 'a.pdf', mediaType: pdfType, body: pdfBytes() }],
        'playground',
      );
      await Promise.race([stored.parts, new Promise((resolve) => setTimeout(resolve, 50))]);
      await stored.discard();

      const left = await readdir(join(root, digdir), { recursive: true, withFileTypes: true });
      expect(left.filter((e) => e.isFile()).map((e) => e.name)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deleting a conversation removes its folder under every known service folder, also one with no listed file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'conversation-delete-'));
    try {
      const blobs = new FileSystemBlobStore(root);
      const known = `${runDocumentsFolder}/${digdir}.klarsprak.default`;
      // A stopped write left bytes with no metadata, so a listing shows nothing in this folder.
      const bytes = join(root, digdir, 'data', ...known.split('/'), 'conversations', 'c-k1', 'u1');
      await mkdir(bytes, { recursive: true });
      await writeFile(join(bytes, 'brev.pdf'), 'bytes');
      await writeFile(join(bytes, 'brev.pdf.1.2.tmp'), 'bytes');
      const listed = `${runDocumentsFolder}/${digdir}.annen.default/conversations/c-k1/u2/a.txt`;
      await blobs.put(
        { tenant: digdir, path: listed },
        new TextEncoder().encode('a'),
        'text/plain',
      );
      const other = `${runDocumentsFolder}/${digdir}.annen.default/conversations/c-k2/u3/b.txt`;
      await blobs.put({ tenant: digdir, path: other }, new TextEncoder().encode('b'), 'text/plain');

      expect(await deleteConversationDocuments(blobs, digdir, 'k1', [known])).toBe(1);

      const left = await readdir(join(root, digdir), { recursive: true, withFileTypes: true });
      expect(left.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))).toEqual([
        expect.stringContaining('c-k2'),
        expect.stringContaining('c-k2'),
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('PDF and Word are offered only where a worker can read them', async () => {
    const { send } = await boot({ noWorker: true });
    const body = (await (await send('/v1/models', 'frontend')).json()) as {
      data: { id: string; _documents?: { accepts: string[] } }[];
    };

    expect(body.data.find((m) => m.id === 'klarsprak__default')?._documents?.accepts).toEqual(
      textTypes,
    );
    expect(
      fileInputOf(
        {
          spec: {
            knowledge: { runtimeDocuments: true },
            input: { accepts: [pdfType, 'text/plain'] },
          },
        },
        { converted: false },
      ).documents?.accepts,
    ).toEqual(textTypes);
  });
});

describe('the reading step a question that waited on its files starts its run with (#1316)', () => {
  const inputOf = async (
    { log, tasks }: Pick<Awaited<ReturnType<typeof boot>>, 'log' | 'tasks'>,
    which = -1,
  ) => {
    const task = tasks.all().at(which)?.task;
    const events: Event[] = [];
    for await (const e of log.read(task?.id ?? '', 0, () => false)) events.push(e);
    return events.find((e) => e.type === 'kernel.task.input')?.data as
      { reading?: { waitedMs: number; files: Record<string, unknown>[] } } | undefined;
  };
  const sendPdf = (send: Awaited<ReturnType<typeof boot>>['send'], extra = {}) =>
    send('/v1/chat/completions', 'frontend', {
      ...ask([{ name: 'rapport.pdf', media_type: pdfType, data: base64(pdfBytes()) }]),
      ...extra,
    });

  it('a run whose question brought a file read now starts with a reading step: the file, by whom, its seconds and busy waits', async () => {
    const booted = await boot({
      worker: () => pages([1, 'Fristen er 1. mars.']),
      took: () => ({ by: 'docling', queuedMs: 40, readMs: 9_000, busyWaits: 1 }),
    });

    expect((await sendPdf(booted.send)).status).toBe(200);

    const reading = (await inputOf(booted))?.reading;
    expect(reading?.files).toEqual([
      { name: 'rapport', by: 'docling', queuedMs: 40, readMs: 9_000, busyWaits: 1 },
    ]);
    expect(reading?.waitedMs).toBeGreaterThanOrEqual(0);
  });

  it('without took.json (an old worker) the reading step shows the API’s own wait', async () => {
    const booted = await boot({ worker: () => pages([1, 'Fristen er 1. mars.']) });

    expect((await sendPdf(booted.send)).status).toBe(200);

    const reading = (await inputOf(booted))?.reading;
    expect(reading?.files).toEqual([{ name: 'rapport' }]);
    expect(reading?.waitedMs).toBeGreaterThanOrEqual(0);
  });

  it('a file an earlier turn read gives no reading step', async () => {
    const booted = await boot({ worker: () => pages([1, 'Fristen er 1. mars.']) });
    const first = await sendPdf(booted.send, { genai_conversation: true });
    const { conversation_id } = (await first.json()) as { conversation_id: string };

    const second = await booted.send('/v1/chat/completions', 'frontend', {
      model: 'klarsprak__default',
      messages: [{ role: 'user', content: 'Og når er neste frist?' }],
      conversation_id,
    });

    expect(second.status).toBe(200);
    expect((await inputOf(booted, 0))?.reading?.files).toHaveLength(1);
    expect(await inputOf(booted, 1)).not.toHaveProperty('reading');
  });

  it('a question with only a text file, read at intake, gives no reading step', async () => {
    const booted = await boot();
    const response = await booted.send(
      '/v1/chat/completions',
      'frontend',
      ask([{ name: 'brev.txt', media_type: 'text/plain', data: encoded('Fristen er 1. mars.') }]),
    );

    expect(response.status).toBe(200);
    expect(await inputOf(booted)).not.toHaveProperty('reading');
  });
});
