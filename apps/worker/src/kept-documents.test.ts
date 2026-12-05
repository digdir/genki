import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentConverter } from '@genai/ingest';
import {
  conversationChunksName,
  keptFolder,
  keptFolderOf,
  keptReadingMs,
  MemoryKeptDocuments,
} from '@genai/jobs';
import { InMemoryBlobStore } from '@genai/port-blob';
import {
  migrateKnowledgeServer,
  openKnowledgePools,
  privateSpaceReads,
  privateSpaceWriter,
  setUpKnowledgeServer,
} from '@genai/providers-pgvector';
import { createPool } from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { readKeptDocument, unreadableKeptPage, type KeptReadDeps } from './kept-documents.js';
import { readUpload } from './upload-convert.js';

const tenant = '991825827';
const model = 'text-embedding-3-small';

type Pool = ReturnType<typeof createPool>;
const start = Date.parse('2026-12-02T10:00:00Z');
const signal = new AbortController().signal;

let container: StartedPostgreSqlContainer;
let admin: Pool;
let worker: ReturnType<typeof openKnowledgePools>;
let api: ReturnType<typeof openKnowledgePools>;

/** Words that share letters land near each other, so a question finds its page by vector too. */
const embedText = (text: string) =>
  Array.from(
    { length: 8 },
    (_, i) =>
      [...text.toLowerCase()].filter((c) => c.charCodeAt(0) % 8 === i).length / (text.length || 1),
  );

const pdfBytes = new TextEncoder().encode('%PDF-1.7 kari');

const converter = (pages: string[], calls: string[] = []): DocumentConverter => ({
  convert: async (file) => {
    calls.push(file.name);
    return { pages, converter: { name: 'test', version: '1', settings: {} } };
  },
});

const setup = async (
  options: {
    pages?: string[];
    needsPassword?: boolean;
    now?: () => number;
    calls?: string[];
    project?: string;
  } = {},
) => {
  const store = new MemoryKeptDocuments(() => new Date(start));
  const blobs = new InMemoryBlobStore();
  const user =
    (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
    '';
  const id = randomUUID();
  await store.add(tenant, {
    id,
    user,
    name: 'Budsjett 2027.pdf',
    mediaType: 'application/pdf',
    size: pdfBytes.length,
    ...(options.project ? { project: options.project } : {}),
  });
  const folder = options.project
    ? keptFolderOf({ user, id, project: options.project })
    : keptFolder(user, id);
  await blobs.put({ tenant, path: `${folder}/Budsjett-2027.pdf` }, pdfBytes, 'application/pdf');
  const writer = privateSpaceWriter(worker.pools.writer as Pool, worker.pools.owner as Pool);
  const embedded: string[][] = [];
  const now = options.now ?? (() => start + 1000);
  const uploadDeps = {
    blobs,
    converter: converter(
      options.pages ?? ['Innledning om året', 'Budsjettet for 2027 er 14 millioner kroner'],
      options.calls,
    ),
    pdfNeedsPassword: async () => options.needsPassword ?? false,
    concurrency: 1,
    now,
  };
  const deps: KeptReadDeps = {
    store,
    blobs,
    read: (bytes, deadline, s) => readUpload(uploadDeps, bytes, deadline, s, now),
    embed: async (_tenant, texts) => {
      embedded.push(texts);
      return { model, vectors: texts.map(embedText) };
    },
    chunks: writer,
    now,
  };
  return { store, blobs, user, id, deps, embedded };
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  admin = createPool({ connectionString: container.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password 'login-pw'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  const source = {
    host: container.getHost(),
    port: container.getPort(),
    database: container.getDatabase(),
    password: 'login-pw',
  };
  worker = openKnowledgePools({ ...source, user: 'knowledge_worker' }, 'worker');
  api = openKnowledgePools({ ...source, user: 'knowledge_api' }, 'api');
  await migrateKnowledgeServer(worker.pools.owner as Pool);
}, 180_000);

afterAll(async () => {
  await worker?.close();
  await api?.close();
  await admin?.end();
  await stopPostgres(container);
});

const search = (user: string, query: string, scopes = [`user:${user}`]) =>
  privateSpaceReads(api.pools.reader as Pool).search(
    { tenant, scopes },
    { query, vector: embedText(query), model },
  );

describe('reading a kept document', () => {
  it('a kept upload answers reading, then ready', async () => {
    const s = await setup();
    expect((await s.store.get(tenant, s.user, s.id))?.status).toBe('reading');
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect((await s.store.get(tenant, s.user, s.id))?.status).toBe('ready');
  });

  it('a document is searchable right after upload without a pipeline run', async () => {
    const s = await setup();
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    const hits = await search(s.user, 'budsjettet 2027');
    expect(hits[0]).toMatchObject({ document: s.id, page: 2, scope: `user:${s.user}` });
    expect(hits[0]?.text).toContain('14 millioner');
  });

  it("reads a project document into the project's scope, not its owner's own", async () => {
    const s = await setup({ project: 'pRoSjEkT1' });
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect((await s.store.find(tenant, s.id))?.status).toBe('ready');
    const hits = await search(s.user, 'budsjettet 2027', ['project:pRoSjEkT1']);
    expect(hits[0]).toMatchObject({ document: s.id, page: 2, scope: 'project:pRoSjEkT1' });
    expect(await search(s.user, 'budsjettet 2027')).toEqual([]);
  });

  it('a kept upload that needs a password is refused with document_encrypted in the list', async () => {
    const s = await setup({ needsPassword: true });
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect(await s.store.list(tenant, s.user)).toEqual([
      expect.objectContaining({ id: s.id, status: 'refused', reason: 'document_encrypted' }),
    ]);
    expect(await search(s.user, 'budsjettet')).toEqual([]);
  });

  it('refuses a document with no text with document_no_text', async () => {
    const s = await setup({ pages: ['', '   '] });
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect((await s.store.get(tenant, s.user, s.id))?.reason).toBe('document_no_text');
  });

  it('a kept upload still reading after 15 minutes is refused with document_conversion_timeout', async () => {
    const s = await setup({ now: () => start + keptReadingMs + 1 });
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect(await s.store.get(tenant, s.user, s.id)).toMatchObject({
      status: 'refused',
      reason: 'document_conversion_timeout',
    });
  });

  it('a private upload neither reads nor writes the shared conversion cache', async () => {
    const owner = worker.pools.owner as Pool;
    const cached = async () =>
      Number(
        (
          await owner.query(
            `select (select count(*) from src_conversions) + (select count(*) from src_conversion_units) as n`,
          )
        ).rows[0]?.n,
      );
    const before = await cached();
    const calls: string[] = [];
    const first = await setup({ calls });
    const second = await setup({ calls });
    await readKeptDocument(first.deps, { tenant, document: first.id }, signal);
    await readKeptDocument(second.deps, { tenant, document: second.id }, signal);
    // The same bytes twice: both are converted and embedded on their own, and nothing is stored to share.
    expect(calls).toHaveLength(2);
    expect(first.embedded).toHaveLength(1);
    expect(second.embedded).toHaveLength(1);
    expect(await cached()).toBe(before);
  });

  it('a handler run twice leaves the same result', async () => {
    const s = await setup();
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    // A retry after the row turned ready is a no-op; one written again from reading gives the same rows.
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    const doc = s.store.documents.get(`${tenant}\u0000${s.id}`);
    expect(doc).toBeDefined();
    if (doc) doc.status = 'reading';
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    const read = await privateSpaceReads(api.pools.reader as Pool).range(
      { tenant, scopes: [`user:${s.user}`] },
      s.id,
      0,
      50,
    );
    expect(read.map((h) => h.id)).toEqual([`${s.id}#0`, `${s.id}#1`]);
  });

  it('writes no chunks for a document deleted while it was read', async () => {
    const s = await setup();
    const embed = s.deps.embed as NonNullable<typeof s.deps.embed>;
    s.deps.embed = async (t, texts, sig) => {
      await s.store.markDeleting(tenant, s.user, s.id);
      return embed(t, texts, sig);
    };
    await readKeptDocument(s.deps, { tenant, document: s.id }, signal);
    expect(await search(s.user, 'budsjettet 2027')).toEqual([]);
    expect((await s.store.find(tenant, s.id))?.status).toBe('deleting');
  });
});

describe('logging a kept document', () => {
  it("logs a kept document's unreadable page without its hash", () => {
    const lines: [string, Record<string, unknown>][] = [];
    const sha256 = 'ab'.repeat(32);

    unreadableKeptPage((message, extra) => lines.push([message, extra]))({
      sha256,
      page: 4,
      error: 'Error: bad xref',
    });

    expect(lines).toEqual([
      ['a PDF page of a kept document could not be read', { page: 4, error: 'Error: bad xref' }],
    ]);
    expect(JSON.stringify(lines)).not.toContain(sha256);
  });
});

describe('writing a conversation file too big for the prompt', () => {
  it('its run-embedded chunks are written into its conversation only, each with its page', async () => {
    const s = await setup();
    const folder = 'run-documents/991825827.assistent.default/conversations/c-samtale-1/u1';
    const file = await s.store.addConversationFile(tenant, {
      id: randomUUID(),
      conversation: 'samtale-1',
      folder,
      name: 'arsrapport-2024.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const text = 'arsrapport-2024.pdf\n\nDriftsresultatet var 42 millioner kroner';
    await s.blobs.put(
      { tenant, path: `${folder}/${conversationChunksName}` },
      new TextEncoder().encode(
        JSON.stringify({ model, chunks: [{ text, page: 118, vector: embedText(text) }] }),
      ),
      'application/json',
    );

    await readKeptDocument(s.deps, { tenant, document: file.id }, signal);

    const reads = privateSpaceReads(api.pools.reader as Pool);
    const query = 'driftsresultatet 42 millioner';
    const found = await reads.search(
      { tenant, scopes: ['conversation:samtale-1'] },
      { query, vector: embedText(query), model },
    );
    expect(found[0]).toMatchObject({
      document: file.id,
      page: 118,
      scope: 'conversation:samtale-1',
    });
    // Another conversation, and the person's own kept documents, reach none of it.
    expect(
      await reads.search(
        { tenant, scopes: ['conversation:samtale-2', `user:${s.user}`] },
        { query },
      ),
    ).not.toContainEqual(expect.objectContaining({ document: file.id }));
    expect((await s.store.find(tenant, file.id))?.status).toBe('ready');
    // The worker embedded nothing itself: the run did, on its own account (#1170 Q10).
    expect(s.embedded).toEqual([]);
  });
  it('a searched piece keeps its heading path to the private space, and one without it reads as none', async () => {
    const s = await setup();
    const folder = 'run-documents/991825827.assistent.default/conversations/c-samtale-3/u1';
    const file = await s.store.addConversationFile(tenant, {
      id: randomUUID(),
      conversation: 'samtale-3',
      folder,
      name: 'Årsrapport 2024',
      mediaType: 'application/pdf',
      size: 10,
    });
    const headed = 'Årsrapport 2024 > 3 Økonomi\n\nDriftsresultatet var 42 millioner kroner';
    const bare = 'Årsrapport 2024\n\nForordet om året som gikk';
    await s.blobs.put(
      { tenant, path: `${folder}/${conversationChunksName}` },
      new TextEncoder().encode(
        JSON.stringify({
          model,
          chunks: [
            { text: headed, page: 12, headingPath: ['3 Økonomi'], vector: embedText(headed) },
            { text: bare, page: 1, vector: embedText(bare) },
          ],
        }),
      ),
      'application/json',
    );

    await readKeptDocument(s.deps, { tenant, document: file.id }, signal);

    const reads = privateSpaceReads(api.pools.reader as Pool);
    const range = await reads.range({ tenant, scopes: ['conversation:samtale-3'] }, file.id, 0, 1);
    expect(range.map((hit) => hit.headingPath)).toEqual([['3 Økonomi'], undefined]);
  });
  it("a conversation file's chunks are written however long after its upload the run sends them, never refused at the reading deadline", async () => {
    // A later turn, 16 minutes on, sends the kept.read of a file the first turn's run did not finish.
    const s = await setup({ now: () => start + keptReadingMs + 60_000 });
    const folder = 'run-documents/991825827.assistent.default/conversations/c-samtale-1/u2';
    const file = await s.store.addConversationFile(tenant, {
      id: randomUUID(),
      conversation: 'samtale-1',
      folder,
      name: 'arsrapport-2024.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const text = 'arsrapport-2024.pdf\n\nDriftsresultatet var 42 millioner kroner';
    await s.blobs.put(
      { tenant, path: `${folder}/${conversationChunksName}` },
      new TextEncoder().encode(
        JSON.stringify({ model, chunks: [{ text, page: 1, vector: embedText(text) }] }),
      ),
      'application/json',
    );

    await readKeptDocument(s.deps, { tenant, document: file.id }, signal);

    expect((await s.store.find(tenant, file.id))?.status).toBe('ready');
  });
});
