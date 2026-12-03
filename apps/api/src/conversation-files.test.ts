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
  uploadFolder,
  uploadReadingName,
  wholeFileBudget,
  type KeptJob,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { envSecrets, InMemoryEventLog, InMemoryTaskStore } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { pdfType } from '@genai/adapter-openai';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import { runtimeDocumentStore } from './runtime-documents.js';
import { callerFrom, createPlatform } from './composition.js';
import { digdir, files, klarsprak } from './testkit.js';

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
const boot = async (options: { worker?: (job: UploadConvertJob) => UploadReading } = {}) => {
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
  const authenticator = createAuthenticator({ apiKeys: keys });
  const settings = new SettingsRegistry(platformSettings);
  const blobs = new InMemoryBlobStore();
  const store = new MemoryKeptDocuments();
  const reads: KeptJob[] = [];
  const deletes: KeptJob[] = [];
  const platform = await createPlatform({
    blobStore: blobs,
    uploadConvert: async (job: UploadConvertJob) => {
      const reading = options.worker?.(job);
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
    expect(promptOf()).toMatch(
      /arsrapport\.txt[^"]*too long to read whole|too long to read whole[^"]*arsrapport\.txt/,
    );
    const [row] = await store.conversationFiles(digdir, body.conversation_id);
    expect(row).toMatchObject({ name: 'arsrapport.txt', conversation: body.conversation_id });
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
    expect(body.searched_documents).toEqual([{ name: 'arsrapport.txt', state: 'reading' }]);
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
      { name: 'arsrapport.txt', state: 'searched' },
    ]);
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
    expect(await stored.parts).toMatchObject({ searched: ['arsrapport.txt'] });
    expect(await store.conversationFiles(digdir, 'samtale-1')).toHaveLength(1);

    await stored.discard();

    expect(await store.conversationFiles(digdir, 'samtale-1')).toEqual([]);
    expect(await blobs.list(digdir)).toEqual([]);
  });
});
