import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import {
  apiKeyDigest,
  createAuthenticator,
  InMemoryApiKeys,
  type StoredApiKey,
} from '@genai/identity';
import {
  conversationPiecesName,
  MemoryKeptDocuments,
  uploadAskedName,
  uploadFolder,
  uploadPartsName,
  uploadReadingName,
  wholeFileBudget,
  type KeptJob,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { envSecrets, InMemoryEventLog, InMemoryTaskStore } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import type { ConversionPart, ConversionUnit } from '@genai/port-knowledge';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { pdfType } from '@genai/adapter-openai';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import {
  conversationPieceLength,
  conversationPiecesOf,
  runtimeDocumentStore,
} from './runtime-documents.js';
import { callerFrom, createPlatform } from './composition.js';
import { digdir, files, klarsprak, other } from './testkit.js';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const key = (id: string, service: string): StoredApiKey => ({
  id,
  name: id,
  digest: apiKeyDigest(`gp_${id}`),
  tenant: digdir,
  scopes: ['query'],
  datasets: [],
  agents: [],
  service,
});

/** A small window: whole files may take 2,000 characters of a question's prompt (#1170 Q5). */
const smallWindow = 1000;

/**
 * `assistent` searches (agent loop) on a model with a small window; `klarsprak` cannot search
 * (single call). Both take files for the conversation.
 */
const boot = async (
  options: {
    worker?: (job: UploadConvertJob) => UploadReading;
    /** The conversion parts the worker keeps beside the upload when Docling read it. */
    parts?: ConversionUnit[];
    blobs?: InMemoryBlobStore;
  } = {},
) => {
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
          message: { role: 'assistant', content: 'Driftsresultatet var 42 millioner.' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  }));
  servers.push(model);
  const keys = new InMemoryApiKeys();
  keys.add(key('assistent', 'assistent'));
  keys.add(key('klarsprak', 'klarsprak'));
  keys.add(key('flyt', 'flyt'));
  const authenticator = createAuthenticator({ apiKeys: keys });
  const settings = new SettingsRegistry(platformSettings);
  const blobs = options.blobs ?? new InMemoryBlobStore();
  const store = new MemoryKeptDocuments();
  const reads: KeptJob[] = [];
  const deletes: KeptJob[] = [];
  const platform = await createPlatform({
    blobStore: blobs,
    uploadConvert: async (job: UploadConvertJob) => {
      const reading = options.worker?.(job);
      if (reading && options.parts)
        await blobs.put(
          { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadPartsName}` },
          new TextEncoder().encode(
            JSON.stringify({ derivation: 'docling-parts', units: options.parts }),
          ),
          'application/json',
        );
      if (reading)
        await blobs.put(
          { tenant: job.tenant, path: `${uploadFolder(job)}/${uploadReadingName}` },
          new TextEncoder().encode(JSON.stringify(reading)),
          'application/json',
        );
    },
    kept: {
      store,
      sendRead: async (job) => void reads.push(job),
      sendDelete: async (job) => void deletes.push(job),
    },
    log: new InMemoryEventLog(),
    tasks: new InMemoryTaskStore(),
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: model.url,
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [
          {
            id: 'fake/small',
            endpoint: 'fake',
            deployment: 'gpt',
            residency: 'norway',
            contextWindow: smallWindow,
            capabilities: ['tools', 'json-schema', 'stream'],
          },
        ],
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
  // A step flow that reads files only whole: no step of it searches (#1170).
  await platform.definitions.publish(
    {
      apiVersion: 'genai/v1',
      kind: 'StepFlow',
      metadata: { tenant: digdir, id: 'bare-modell', name: 'Bare modell' },
      spec: {
        purpose: 'Svar med modellen alene',
        steps: [{ id: 'svar', block: 'model@1', input: { prompt: '{{input.query}}' } }],
      },
    } as never,
    'test',
    'test',
    {},
  );
  for (const [id, strategy] of [
    [
      'assistent',
      {
        id: 'agent-loop',
        version: 1,
        config: { maxIterations: 2, instructions: 'prompts/klarsprak.nb.md' },
      },
    ],
    ['klarsprak', undefined],
    ['flyt', { id: 'step-flow', version: 1, config: { flow: 'bare-modell@1' } }],
  ] as const) {
    const definition = klarsprak({ id });
    await platform.definitions.publish(
      {
        ...definition,
        spec: {
          ...definition.spec,
          ...(strategy ? { strategy } : {}),
          input: { accepts: ['text/plain', pdfType] },
          uploads: { conversation: true },
          exposure: { rest: true, chat: true, openai: true },
          model: { primary: 'fake/small', residency: 'norway' },
        },
      },
      'test',
      'test',
      id === 'flyt' ? {} : files,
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
      headers: { 'x-api-key': `gp_${keyId}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const promptOf = () => JSON.stringify(model.seen.at(-1)?.body ?? {});
  return { send, model, blobs, store, reads, deletes, promptOf, platform };
};

const encoded = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const textFile = (name: string, text: string) => ({
  name,
  media_type: 'text/plain',
  data: encoded(text),
});

const ask = (
  service: string,
  documents: unknown[],
  conversation: { new?: true; id?: string } = { new: true },
  content = 'Hva var driftsresultatet?',
) => ({
  model: `${service}__default`,
  messages: [{ role: 'user', content }],
  genai_documents: documents,
  ...(conversation.new ? { genai_conversation: true } : {}),
  ...(conversation.id ? { conversation_id: conversation.id } : {}),
});

/** More than the small window's 2,000 characters: too big for the prompt. */
const report = `${'Innledning om året. '.repeat(150)}Driftsresultatet var 42 millioner.`;

describe('files for a conversation, searched when too big', () => {
  it("whole files take at most half the model's window, 100,000 characters without one", async () => {
    expect(wholeFileBudget(smallWindow)).toBe(2000);
    expect(wholeFileBudget(128_000)).toBe(256_000);
    expect(wholeFileBudget(undefined)).toBe(100_000);

    const { send, promptOf } = await boot();
    const fits = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('notat.txt', 'Fristen er 1. mai.')]),
    );
    expect(fits.status).toBe(200);
    expect(promptOf()).toContain('Fristen er 1. mai.');
    expect(((await fits.json()) as Record<string, unknown>).searched_documents).toBeUndefined();
  });

  it('a file too big for the prompt is searched in its conversation and the user is told', async () => {
    const { send, promptOf, store, blobs, reads } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [
        textFile('notat.txt', 'Fristen er 1. mai.'),
        textFile('arsrapport.txt', report),
      ]),
    );
    const body = (await res.json()) as {
      conversation_id: string;
      searched_documents?: { name: string; state: string }[];
    };

    expect(res.status).toBe(200);
    // The small file goes whole; the report is neither in the prompt nor cut short, but named to search.
    expect(promptOf()).toContain('Fristen er 1. mai.');
    expect(promptOf()).not.toContain('Innledning om året.');
    expect(promptOf()).toMatch(/too long to read whole[\s\S]*arsrapport \(arsrapport\.txt\)/);
    const [row] = await store.conversationFiles(digdir, body.conversation_id);
    expect(row).toMatchObject({ name: 'arsrapport', conversation: body.conversation_id });
    const pieces = await blobs.get({
      tenant: digdir,
      path: `${row?.folder}/${conversationPiecesName}`,
    });
    const text = JSON.parse(new TextDecoder().decode(pieces?.body)) as {
      pieces: { text: string }[];
    };
    // Every word of the file is in its pieces: none is lost.
    expect(text.pieces.map((p) => p.text).join(' ')).toContain(
      'Driftsresultatet var 42 millioner.',
    );
    // No knowledge server in this test, so the worker never writes it: still being read.
    expect(body.searched_documents).toEqual([{ name: 'arsrapport', state: 'reading' }]);
    expect(reads).toEqual([]);
  });

  it('the answer lists searched files in searched_documents', async () => {
    const { send, store } = await boot();
    const first = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('arsrapport.txt', report)]),
    );
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const [row] = await store.conversationFiles(digdir, conversation_id);
    // The worker wrote it after the first answer.
    await store.settle(digdir, row?.id ?? '', { status: 'ready' });
    const later = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [], { id: conversation_id }, 'Og året før?'),
    );

    expect(((await later.json()) as Record<string, unknown>).searched_documents).toEqual([
      { name: 'arsrapport', state: 'searched' },
    ]);
  });

  it('a streamed answer lists searched files in a searched_documents chunk before it stops', async () => {
    const { send, store } = await boot();
    const first = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('arsrapport.txt', report)]),
    );
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const [row] = await store.conversationFiles(digdir, conversation_id);
    await store.settle(digdir, row?.id ?? '', { status: 'ready' });
    const later = await send('/v1/chat/completions', 'assistent', {
      ...ask('assistent', [], { id: conversation_id }, 'Og året før?'),
      stream: true,
    });

    const chunks = (await later.text())
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
    const at = chunks.findIndex((c) => c.searched_documents !== undefined);
    expect(chunks[at]?.searched_documents).toEqual([{ name: 'arsrapport', state: 'searched' }]);
    const stop = chunks.findIndex((c) =>
      (c.choices as { finish_reason?: string }[] | undefined)?.some(
        (x) => x.finish_reason === 'stop',
      ),
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(stop);
  });

  it('a too-big file on a strategy that cannot search is refused with document_too_long', async () => {
    const { send, store } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'klarsprak',
      ask('klarsprak', [textFile('arsrapport.txt', report)]),
    );

    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'document_too_long',
    );
    expect(store.documents.size).toBe(0);
  });

  it('a too-big file on a step flow with no step that searches is refused with document_too_long', async () => {
    const { send, store } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'flyt',
      ask('flyt', [textFile('arsrapport.txt', report)]),
    );

    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'document_too_long',
    );
    expect(store.documents.size).toBe(0);
  });

  it('a too-big file without a conversation is refused with document_too_long and the new_conversation hint', async () => {
    const { send } = await boot();
    const res = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('arsrapport.txt', report)], {}),
    );
    const { error } = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(422);
    expect(error.code).toBe('document_too_long');
    expect(error.message).toContain('genai_conversation: true');
  });

  it('a file attached in one turn is read in a later turn of the same conversation', async () => {
    const { send, promptOf } = await boot();
    const first = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('notat.txt', 'Fristen er 1. mai.')]),
    );
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const later = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [], { id: conversation_id }, 'Når var fristen igjen?'),
    );

    expect(later.status).toBe(200);
    expect(promptOf()).toContain('Fristen er 1. mai.');
  });

  it('a later turn reads only the files of questions that were stored, never one left by a question that was not', async () => {
    const { send, promptOf, blobs } = await boot();
    const first = await send(
      '/v1/chat/completions',
      'klarsprak',
      ask('klarsprak', [textFile('notat.txt', 'Fristen er 1. mai.')]),
    );
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const [kept] = await blobs.list(digdir, 'run-documents/');
    // A file a refused question left in the conversation's folder before this release.
    const folder = kept?.path.split('/').slice(0, -2).join('/') ?? '';
    await blobs.put(
      { tenant: digdir, path: `${folder}/${randomUUID()}/arsrapport.txt` },
      new TextEncoder().encode(report),
      'text/plain',
    );

    const later = await send(
      '/v1/chat/completions',
      'klarsprak',
      ask('klarsprak', [], { id: conversation_id }, 'Når var fristen igjen?'),
    );

    expect(later.status).toBe(200);
    expect(promptOf()).toContain('Fristen er 1. mai.');
    expect(promptOf()).not.toContain('Driftsresultatet var 42 millioner.');
  });

  it("a conversation's file index is deleted with the conversation", async () => {
    const { send, store, deletes } = await boot();
    const first = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [textFile('arsrapport.txt', report)]),
    );
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const [row] = await store.conversationFiles(digdir, conversation_id);

    const deleted = await send(
      `/api/conversations/${conversation_id}`,
      'assistent',
      undefined,
      'DELETE',
    );

    expect(deleted.status).toBeLessThan(300);
    expect(deletes).toEqual([{ tenant: digdir, document: row?.id }]);
    expect((await store.find(digdir, row?.id ?? ''))?.status).toBe('deleting');
  });

  it('deleting a conversation removes its folder under the service folders it cannot list, shared and pinned ones too', async () => {
    // A stopped write left bytes with no metadata, so a listing of run-documents shows nothing.
    const blobs = new (class extends InMemoryBlobStore {
      hidden = false;
      override async list(tenant: string, prefix: string) {
        return this.hidden && prefix.startsWith('run-documents/') ? [] : super.list(tenant, prefix);
      }
    })();
    const { send, platform } = await boot({ blobs });
    const shared = klarsprak({ tenant: other, id: 'delt' });
    const published = await platform.definitions.publish(
      {
        ...shared,
        spec: {
          ...shared.spec,
          availableTo: '*',
          model: { primary: 'fake/small', residency: 'norway' },
        },
      } as never,
      'test',
      'test',
      files,
    );
    expect(published.ok).toBe(true);
    const own = platform.registry
      .all()
      .find((c) => c.descriptor.id === `${digdir}/assistent/default`);
    const pinnedId = `${digdir}/assistent/default@1`;
    if (own)
      platform.registry.replace(
        (c) => c.descriptor.id === pinnedId,
        [{ ...own, descriptor: { ...own.descriptor, id: pinnedId } }],
      );
    const first = await send('/v1/chat/completions', 'assistent', ask('assistent', []));
    const { conversation_id } = (await first.json()) as { conversation_id: string };
    const leftovers = [
      `${other}.delt.default`,
      `${digdir}.assistent.default.1`,
      `${digdir}.assistent.default`,
    ].map((folder) => `run-documents/${folder}/conversations/c-${conversation_id}/u1/brev.pdf`);
    for (const path of leftovers)
      await blobs.put({ tenant: digdir, path }, new TextEncoder().encode('bytes'), pdfType);
    blobs.hidden = true;

    const deleted = await send(
      `/api/conversations/${conversation_id}`,
      'assistent',
      undefined,
      'DELETE',
    );

    expect(deleted.status).toBeLessThan(300);
    blobs.hidden = false;
    expect((await blobs.list(digdir, 'run-documents/')).map((b) => b.path)).toEqual([]);
  });

  it('a question that is not asked takes back the searched files it added', async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const intake = runtimeDocumentStore(
      blobs,
      {},
      { store, serviceOf: async () => ({ budget: 100, searches: true }) },
    );
    const stored = await intake.store(
      { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never,
      [{ name: 'arsrapport.txt', mediaType: 'text/plain', body: new TextEncoder().encode(report) }],
      `${digdir}/assistent/default`,
      'samtale-1',
    );
    expect(await stored.parts).toMatchObject({ searched: ['arsrapport'] });
    expect(await store.conversationFiles(digdir, 'samtale-1')).toHaveLength(1);

    await stored.discard();

    expect(await store.conversationFiles(digdir, 'samtale-1')).toEqual([]);
    expect(await blobs.list(digdir)).toEqual([]);
  });

  it("earlier turns' files go whole first, so a later file that no longer fits is the one searched", async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const intake = runtimeDocumentStore(
      blobs,
      {},
      { store, serviceOf: async () => ({ budget: 100, searches: true }) },
    );
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const capability = `${digdir}/assistent/default`;
    const text = (name: string, body: string) => ({
      name,
      mediaType: 'text/plain',
      body: new TextEncoder().encode(body),
    });
    const first = await intake.store(
      principal,
      [text('a.txt', 'A'.repeat(60))],
      capability,
      'samtale-1',
    );
    await first.parts;
    await first.asked?.();

    const later = await intake.store(
      principal,
      [text('b.txt', 'B'.repeat(60))],
      capability,
      'samtale-1',
    );

    expect(await later.parts).toMatchObject({ searched: ['b'] });
  });

  it("a file searched only from a later turn on keeps its upload's time, so its retention counts from upload", async () => {
    const blobs = new InMemoryBlobStore();
    // The row is made a day after the upload, when the service's new model has a smaller window.
    const store = new MemoryKeptDocuments(() => new Date(Date.now() + 86_400_000));
    let budget = 100;
    const intake = runtimeDocumentStore(
      blobs,
      {},
      { store, serviceOf: async () => ({ budget, searches: true }) },
    );
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const capability = `${digdir}/assistent/default`;
    const first = await intake.store(
      principal,
      [
        {
          name: 'notat.txt',
          mediaType: 'text/plain',
          body: new TextEncoder().encode('Kort notat.'),
        },
      ],
      capability,
      'samtale-1',
    );
    await first.parts;
    await first.asked?.();
    const [upload] = await blobs.list(digdir, 'run-documents/');
    budget = 5;

    const later = await intake.store(principal, [], capability, 'samtale-1');
    await later.parts;

    const rows = await store.conversationFiles(digdir, 'samtale-1');
    const note = rows.find((r) => r.name === 'notat');
    expect(note?.createdAt).toBe(upload?.createdAt);
  });

  it('another service in the same conversation is not told of the files the first one searched', async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const intake = runtimeDocumentStore(
      blobs,
      {},
      { store, serviceOf: async () => ({ budget: 5, searches: true }) },
    );
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const first = await intake.store(
      principal,
      [
        {
          name: 'arsrapport.txt',
          mediaType: 'text/plain',
          body: new TextEncoder().encode('Driftsresultatet var 42 millioner.'),
        },
      ],
      `${digdir}/assistent/default`,
      'samtale-1',
    );
    expect(await first.parts).toMatchObject({ searched: ['arsrapport'] });
    await first.asked?.();

    const other = await intake.store(principal, [], `${digdir}/annen/default`, 'samtale-1');

    expect(await other.parts).toMatchObject({ searched: [] });
    expect((await other.searchedDocuments?.()) ?? []).toEqual([]);
  });

  it('a thread keeps its files across a publish, a variant switch and research mode, keyed by tenant and service', async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const intake = runtimeDocumentStore(
      blobs,
      {},
      { store, serviceOf: async () => ({ budget: 30, searches: true }) },
    );
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const first = await intake.store(
      principal,
      [
        {
          name: 'notat.txt',
          mediaType: 'text/plain',
          body: new TextEncoder().encode('Fristen er 1. mai.'),
        },
        {
          name: 'arsrapport.txt',
          mediaType: 'text/plain',
          body: new TextEncoder().encode('Driftsresultatet var 42 millioner.'),
        },
      ],
      `${digdir}/assistent/default`,
      'samtale-1',
    );
    expect(await first.parts).toMatchObject({ searched: ['arsrapport'] });
    await first.asked?.();

    for (const capability of [
      `${digdir}/assistent/default@2`,
      `${digdir}/assistent/kort`,
      `${digdir}/assistent/default.research@3`,
    ]) {
      const later = await intake.store(principal, [], capability, 'samtale-1');
      expect(JSON.stringify(await later.parts)).toContain('Fristen er 1. mai.');
      expect(await later.searchedDocuments?.()).toEqual([{ name: 'arsrapport', state: 'reading' }]);
    }
  });

  it('a thread still reads a file kept before files were keyed by service, under its versioned folder', async () => {
    const blobs = new InMemoryBlobStore();
    const intake = runtimeDocumentStore(blobs);
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const legacy = `run-documents/${digdir}.assistent.default.2/conversations/c-samtale-1/u1`;
    await blobs.put(
      { tenant: digdir, path: `${legacy}/notat.txt` },
      new TextEncoder().encode('Fristen er 1. mai.'),
      'text/plain',
    );
    await blobs.put(
      { tenant: digdir, path: `${legacy}/${uploadAskedName}` },
      new TextEncoder().encode('{}'),
      'application/json',
    );

    const later = await intake.store(principal, [], `${digdir}/assistent/default@2`, 'samtale-1');

    expect(JSON.stringify(await later.parts)).toContain('Fristen er 1. mai.');
  });

  it("a question that is not asked keeps an earlier turn's file it found too big to read whole", async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const deletes: KeptJob[] = [];
    let budget = 100;
    const intake = runtimeDocumentStore(
      blobs,
      {},
      {
        store,
        serviceOf: async () => ({ budget, searches: true }),
        sendDelete: async (job) => void deletes.push(job),
      },
    );
    const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
    const capability = `${digdir}/assistent/default`;
    const first = await intake.store(
      principal,
      [
        {
          name: 'notat.txt',
          mediaType: 'text/plain',
          body: new TextEncoder().encode('Kort notat.'),
        },
      ],
      capability,
      'samtale-1',
    );
    await first.parts;
    await first.asked?.();
    const before = (await blobs.list(digdir, 'run-documents/')).map((b) => b.path);
    budget = 5;
    const later = await intake.store(principal, [], capability, 'samtale-1');
    await later.parts;

    await later.discard();

    expect(deletes).toEqual([]);
    expect((await blobs.list(digdir, 'run-documents/')).map((b) => b.path)).toEqual(
      expect.arrayContaining(before),
    );
  });

  it('a question that is not asked deletes the chunks its searched files already have, by the one delete order', async () => {
    const blobs = new InMemoryBlobStore();
    const store = new MemoryKeptDocuments();
    const deletes: KeptJob[] = [];
    const intake = runtimeDocumentStore(
      blobs,
      {},
      {
        store,
        serviceOf: async () => ({ budget: 100, searches: true }),
        sendDelete: async (job) => void deletes.push(job),
      },
    );
    const stored = await intake.store(
      { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never,
      [{ name: 'arsrapport.txt', mediaType: 'text/plain', body: new TextEncoder().encode(report) }],
      `${digdir}/assistent/default`,
      'samtale-1',
    );
    await stored.parts;
    const [row] = await store.conversationFiles(digdir, 'samtale-1');
    // The worker has written its chunks by the time the run fails.
    await store.settle(digdir, row?.id ?? '', { status: 'ready' });

    await stored.discard();

    expect(await store.find(digdir, row?.id ?? '')).toMatchObject({ status: 'deleting' });
    expect(deletes).toEqual([{ tenant: digdir, document: row?.id }]);
  });
});

/** A file's parts as Docling's are kept: one page a unit, each heading with its path. */
const doclingUnits = (pages: { heading: [string, number]; text: string }[]): ConversionUnit[] => {
  let length = 0;
  let seq = 0;
  const path: [string, number][] = [];
  return pages.map(({ heading, text }, i) => {
    const unit = i + 1;
    while ((path.at(-1)?.[1] ?? 0) >= heading[1]) path.pop();
    const headingPath = path.map(([h]) => h);
    path.push(heading);
    const part = (kind: ConversionPart['kind'], body: string, level: number | null) => {
      const start = length > 0 ? length + 2 : 0;
      length = start + body.length;
      return {
        seq: seq++,
        kind,
        layer: 'body' as const,
        level,
        headingPath: kind === 'section_header' ? headingPath : [...headingPath, heading[0]],
        text: body,
        start,
        end: length,
        regions: [{ unit, start, end: length }],
        native: `#/texts/${seq}`,
      };
    };
    const parts = [part('section_header', heading[0], heading[1]), part('text', text, null)];
    return {
      unit,
      kind: 'page' as const,
      label: null,
      width: 600,
      height: 800,
      textStart: parts[0]?.start ?? null,
      textEnd: parts[1]?.end ?? null,
      unitTo: unit,
      seqFrom: parts[0]?.seq ?? 0,
      seqTo: parts[1]?.seq ?? 0,
      parts,
    };
  });
};

const pdf = (name: string) => ({
  name,
  media_type: pdfType,
  data: encoded('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n'),
});

const piecesOf = async (
  blobs: InMemoryBlobStore,
  store: MemoryKeptDocuments,
  conversation: string,
) => {
  const [row] = await store.conversationFiles(digdir, conversation);
  const found = await blobs.get({
    tenant: digdir,
    path: `${row?.folder}/${conversationPiecesName}`,
  });
  return (
    JSON.parse(new TextDecoder().decode(found?.body)) as {
      pieces: { text: string; page?: number }[];
    }
  ).pieces;
};

describe('how a file too big for the prompt is cut (#1170 Q17 to Q19)', () => {
  const pages = [
    {
      heading: ['Årsrapport 2024', 1] as [string, number],
      text: 'Innledning om året. '.repeat(160),
    },
    {
      heading: ['Økonomi', 2] as [string, number],
      text: 'Driftsresultatet var 42 millioner. '.repeat(90),
    },
  ];

  it('a too-big PDF is chunked into sections from its Docling parts, each chunk keeping its page', async () => {
    const { send, blobs, store } = await boot({
      worker: () => ({
        pages: pages.map((p, i) => ({ page: i + 1, text: `${p.heading[0]}\n\n${p.text}` })),
        skipped: { pages: [], images: 0 },
      }),
      parts: doclingUnits(pages),
    });
    const res = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [pdf('arsrapport.pdf')]),
    );
    const { conversation_id } = (await res.json()) as { conversation_id: string };

    expect(res.status).toBe(200);
    const pieces = await piecesOf(blobs, store, conversation_id);
    expect(pieces.map((p) => [p.text.split('\n')[0], p.page])).toEqual([
      ['arsrapport > Årsrapport 2024', 1],
      ['arsrapport > Årsrapport 2024 > Økonomi', 2],
    ]);
  });

  it("a chunk's text starts with the file and heading path line, then the section's own text", async () => {
    const [, economy] = conversationPiecesOf(
      { name: 'arsrapport.pdf', parts: [] },
      doclingUnits(pages),
    ).pieces;

    expect(
      economy?.text.startsWith(
        'arsrapport.pdf > Årsrapport 2024 > Økonomi\n\nØkonomi\n\nDriftsresultatet',
      ),
    ).toBe(true);
  });

  it('a text-layer PDF is chunked from one part a page', async () => {
    const { send, blobs, store } = await boot({
      worker: () => ({
        pages: pages.map((p, i) => ({ page: i + 1, text: p.text })),
        skipped: { pages: [], images: 0 },
      }),
    });
    const res = await send(
      '/v1/chat/completions',
      'assistent',
      ask('assistent', [pdf('arsrapport.pdf')]),
    );
    const { conversation_id } = (await res.json()) as { conversation_id: string };

    const pieces = await piecesOf(blobs, store, conversation_id);
    expect(pieces.map((p) => [p.text.split('\n')[0], p.page])).toEqual([
      ['arsrapport', 1],
      ['arsrapport', 2],
    ]);
  });

  it('a short text-layer PDF is cut a page at a time, so text on page 2 cites page 2 (#1309 Q7)', () => {
    const page = (text: string, n: number) => ({
      mime: 'text/plain',
      body: { kind: 'text' as const, text },
      meta: { page: n },
    });
    const { pieces } = conversationPiecesOf({
      name: 'a.pdf',
      parts: [page('Side 1', 1), page('Side 2', 2)],
    });

    expect(pieces).toEqual([
      { text: 'a.pdf\n\nSide 1', page: 1 },
      { text: 'a.pdf\n\nSide 2', page: 2 },
    ]);
  });

  it('a too-big .md file sent in a chat is cut by section from markdown-parts', () => {
    const text = [
      'Veileder',
      '========',
      '',
      'Innledning.',
      '',
      '## Ansvar',
      '',
      '```',
      '# ikke en overskrift',
      '```',
      '',
      '## Kontakt',
      '',
      'Skriv til oss.',
    ].join('\n');
    const file = (mediaType: string) => ({
      name: 'veileder.md',
      mediaType,
      parts: [{ mime: mediaType, body: { kind: 'text' as const, text } }],
    });

    const { pieces } = conversationPiecesOf(file('text/markdown'));

    expect(pieces.map((p) => [p.headingPath, p.text.split('\n\n')[0]])).toEqual([
      [['Veileder'], 'veileder.md > Veileder'],
      [['Veileder', 'Ansvar'], 'veileder.md > Veileder > Ansvar'],
      [['Veileder', 'Kontakt'], 'veileder.md > Veileder > Kontakt'],
    ]);
    // Plain text has no parts of its own: it is cut at its headings as before.
    expect(conversationPiecesOf(file('text/plain')).pieces[0]?.headingPath).toBeUndefined();
  });

  it("a page longer than a piece is split, so no piece's text passes 4,000 characters after its file line", () => {
    const long = 'Driftsresultatet var 42 millioner kroner i året. '.repeat(170);
    const page = {
      mime: 'text/plain',
      body: { kind: 'text' as const, text: long },
      meta: { page: 1 },
    };
    const { pieces } = conversationPiecesOf({ name: 'arsrapport.pdf', parts: [page] });

    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      const [line, ...rest] = piece.text.split('\n\n');
      expect(line).toBe('arsrapport.pdf');
      expect(rest.join('\n\n').length).toBeLessThanOrEqual(conversationPieceLength);
      expect(piece.page).toBe(1);
    }
    expect(
      pieces
        .map((p) => p.text.split('\n\n').slice(1).join(''))
        .join('')
        .replace(/\s/g, ''),
    ).toBe(long.replace(/\s/g, ''));
  });

  it('a Word file without parts gets the heading split at 4,000 characters', () => {
    const text = `# Innledning\n\n${'Kort om året. '.repeat(20)}\n\n# Økonomi\n\n${'Driftsresultatet var 42 millioner. '.repeat(300)}`;
    const word = { mime: 'text/markdown', body: { kind: 'text' as const, text }, meta: {} };
    const { pieces } = conversationPiecesOf({ name: 'notat.docx', parts: [word] });

    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces[0]?.text.startsWith('notat.docx > Innledning\n\nKort om året.')).toBe(true);
    expect(pieces[0]?.text).not.toContain('Driftsresultatet');
    for (const piece of pieces.slice(1)) {
      expect(piece.text.startsWith('notat.docx > Økonomi\n\n')).toBe(true);
      expect(piece.text.length).toBeLessThanOrEqual(
        'notat.docx > Økonomi\n\n'.length + conversationPieceLength,
      );
      expect(piece.page).toBeUndefined();
    }
  });
});
