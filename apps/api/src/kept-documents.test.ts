import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { keptKnowledge } from '@genai/composition';
import {
  finishKeptDelete,
  keptFolder,
  keptReadingMs,
  MemoryKeptDocuments,
  type KeptJob,
} from '@genai/jobs';
import type { InvocationContext } from '@genai/kernel';
import { envSecrets } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { InMemoryUserMemoryStore } from '@genai/conversations';
import type { ClientDefinition } from '@genai/identity';
import { guestEndedType, InMemoryAppGuests } from './app-guests.js';
import {
  keptCapType,
  keptDocumentsModule,
  keptLoginsOnlyType,
  uploadEncryptedType,
} from './kept-documents.js';

const digdir = '991825827';
const nav = '889640782';
const issuer = 'https://test.ansattporten.no';
const kari: Principal = { kind: 'employee', issuer, subject: 'kari', tenant: digdir };
const principals: Record<string, Principal> = {
  kari,
  'kari-nav': { ...kari, tenant: nav },
  ingrid: { kind: 'employee', issuer, subject: 'ingrid', tenant: digdir },
  citizen: { kind: 'citizen', issuer: 'https://idporten.no', subject: 'borger', tenant: digdir },
  // A confined API key: what it names in x-user-id is the caller's word, never a login genki verified.
  key: {
    kind: 'agency-system',
    issuer: 'genai-legacy-key',
    subject: 'key-1',
    tenant: digdir,
    confinedTo: { tenant: digdir, service: 'assistent' },
  },
  // A key and a login confined to a hosted client that has the conversations channel (#1171).
  'client-key': {
    kind: 'agency-system',
    issuer: 'genai-legacy-key',
    subject: 'key-3',
    tenant: digdir,
    confinedTo: { tenant: digdir, service: 'assistent', client: 'assistent-web' },
  },
  'kari-hosted': {
    ...kari,
    client: 'assistent-web',
    confinedTo: { tenant: digdir, service: 'assistent', client: 'assistent-web' },
  },
  // An organisation key with no confinement: it reaches tenant routes, but is no person's login.
  'admin-key': {
    kind: 'agency-system',
    issuer: 'genai-legacy-key',
    subject: 'key-2',
    tenant: digdir,
  },
  maskinporten: {
    kind: 'vendor-system',
    issuer: 'https://maskinporten.no/',
    subject: 'client-1',
    tenant: digdir,
  },
  // An operator acting in the organisation: the tenant set, the operator as actor.
  operator: {
    kind: 'operator',
    issuer: 'https://login.microsoftonline.com/x/v2.0',
    subject: 'drift',
    tenant: digdir,
    actor: {
      kind: 'operator',
      issuer: 'https://login.microsoftonline.com/x/v2.0',
      subject: 'drift',
    },
  },
  admin: {
    kind: 'employee',
    issuer,
    subject: 'admin',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['manage-services'] }],
  },
  user: {
    kind: 'employee',
    issuer,
    subject: 'bruker',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
};

const pdf = () =>
  new File([new TextEncoder().encode('%PDF-1.7 budsjett for 2027')], 'Budsjett 2027 Kari.pdf', {
    type: 'application/pdf',
  });

const boot = async (
  options: { lockdown?: boolean; sendFails?: boolean; projectGone?: () => boolean } = {},
) => {
  let now = new Date('2026-12-02T10:00:00Z');
  const store = new MemoryKeptDocuments(
    () => now,
    async () => !options.projectGone?.(),
  );
  const blobs = new InMemoryBlobStore();
  const appGuests = new InMemoryAppGuests();
  const userMemory = new InMemoryUserMemoryStore();
  const reads: KeptJob[] = [];
  const deletes: KeptJob[] = [];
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
    appGuests,
    userMemory,
    ...(options.lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    kept: {
      store,
      sendRead: async (job) => {
        if (options.sendFails) throw new Error('queue down');
        reads.push(job);
      },
      sendDelete: async (job) => {
        deletes.push(job);
      },
      now: () => now,
    },
    authenticate: async (request) => {
      const principal = principals[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
    modules: [keptDocumentsModule],
  });
  await platform.clients.save({
    definition: {
      apiVersion: 'genai/v1',
      kind: 'Client',
      metadata: { tenant: digdir, id: 'assistent-web' },
      spec: {
        service: 'assistent',
        kind: 'browser',
        channels: ['openai', 'conversations'],
        allowedOrigins: [],
        hosted: true,
      },
    },
    version: 1,
    updatedAt: '2026-12-02T10:00:00.000Z',
    updatedBy: 'drift',
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (
    path: string,
    as: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const upload = (
    as: string,
    file: File = pdf(),
    headers: Record<string, string> = {},
    path = '/api/kept-documents',
  ) => {
    const form = new FormData();
    form.append('file', file);
    return app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${as}`, ...headers },
      body: form,
    });
  };
  return {
    app,
    platform,
    appGuests,
    userMemory,
    store,
    blobs,
    reads,
    deletes,
    call,
    upload,
    later: (ms: number) => (now = new Date(now.getTime() + ms)),
    audit: () => admin.audit(digdir),
  };
};

const list = async (b: Awaited<ReturnType<typeof boot>>, as: string) =>
  ((await (await b.call('/api/kept-documents', as)).json()) as { data: { id: string }[] }).data;

describe('the kept-document routes', () => {
  it('a kept upload answers reading, then ready', async () => {
    const b = await boot();
    const res = await b.upload('kari');
    expect(res.status).toBe(202);
    const body = (await res.json()) as { id: string; status: string; name: string };
    expect(body).toMatchObject({
      status: 'reading',
      name: 'Budsjett 2027 Kari.pdf',
      mediaType: 'application/pdf',
    });
    expect(b.reads).toEqual([{ tenant: digdir, document: body.id }]);
    await b.store.settle(digdir, body.id, { status: 'ready' });
    expect(await list(b, 'kari')).toEqual([
      expect.objectContaining({ id: body.id, status: 'ready' }),
    ]);
  });

  it('stores the file under the random user id, never the login', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    const user = await b.store.userOf({ tenant: digdir, issuer, subject: 'kari' }, false);
    const paths = (await b.blobs.list(digdir, 'users/')).map((f) => f.path);
    expect(paths).toEqual([`${keptFolder(user ?? '', id)}/Budsjett-2027-Kari.pdf`]);
    expect(paths[0]).not.toContain('kari/');
  });

  it("answers 404 for another user's kept document in the same organisation", async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    await b.store.settle(digdir, id, { status: 'ready' });
    for (const [path, method] of [
      [`/api/kept-documents/${id}`, 'GET'],
      [`/api/kept-documents/${id}/file`, 'GET'],
      [`/api/kept-documents/${id}`, 'DELETE'],
    ] as const) {
      const res = await b.call(path, 'ingrid', { method });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    // The same 404 as for an id that does not exist.
    expect((await b.call(`/api/kept-documents/${crypto.randomUUID()}`, 'ingrid')).status).toBe(404);
    expect(await list(b, 'ingrid')).toEqual([]);
    expect((await b.call(`/api/kept-documents/${id}`, 'kari')).status).toBe(200);
    expect(b.deletes).toEqual([]);
  });

  it('the same person in another organisation has other kept documents', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    expect(await list(b, 'kari-nav')).toEqual([]);
    expect((await b.call(`/api/kept-documents/${id}`, 'kari-nav')).status).toBe(404);
  });

  it('gives an API key that names a user in x-user-id no kept documents', async () => {
    const b = await boot();
    await b.upload('kari');
    const asKari = { 'x-user-id': 'kari' };
    const listed = await b.call('/api/kept-documents', 'key', { headers: asKari });
    // A confined key may not reach these routes at all; one that could is refused as no login.
    expect([401, 403]).toContain(listed.status);
    expect([401, 403]).toContain((await b.upload('key', pdf(), asKari)).status);
    expect(b.store.users.size).toBe(1);
  });

  it('gives a login confined to a hosted client its own kept documents, and an API key bound to that client none', async () => {
    const b = await boot();
    await b.upload('ingrid');
    expect((await b.upload('kari-hosted')).status).toBe(202);
    const own = await b.call('/api/kept-documents', 'kari-hosted');
    expect(own.status).toBe(200);
    const rows = ((await own.json()) as { data: { name: string }[] }).data;
    expect(rows.map((r) => r.name)).toEqual(['Budsjett 2027 Kari.pdf']);
    expect(await list(b, 'ingrid')).toHaveLength(1);

    const keyed = await b.call('/api/kept-documents', 'client-key', {
      headers: { 'x-user-id': 'kari' },
    });
    expect(keyed.status).toBe(403);
    expect(((await keyed.json()) as { type: string }).type).toBe(keptLoginsOnlyType);
    expect((await b.upload('client-key', pdf(), { 'x-user-id': 'kari' })).status).toBe(403);
  });

  it('gives an API key and a Maskinporten client no kept documents', async () => {
    const b = await boot();
    for (const as of ['key', 'maskinporten']) {
      expect([401, 403], as).toContain((await b.call('/api/kept-documents', as)).status);
      expect([401, 403], as).toContain((await b.upload(as)).status);
    }
    const refused = await b.call('/api/kept-documents', 'maskinporten');
    expect(((await refused.json()) as { type: string }).type).toBe(keptLoginsOnlyType);
    expect(b.store.users.size).toBe(0);
  });

  it('gives an operator acting in an organisation no kept documents', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    expect((await b.call('/api/kept-documents', 'operator')).status).toBe(403);
    expect((await b.call(`/api/kept-documents/${id}/file`, 'operator')).status).toBe(403);
    expect((await b.upload('operator')).status).toBe(403);
  });

  it('gives a citizen kept documents of their own', async () => {
    const b = await boot();
    expect((await b.upload('citizen')).status).toBe(202);
    expect(await list(b, 'citizen')).toHaveLength(1);
    expect(await list(b, 'kari')).toEqual([]);
  });

  it('an upload whose row fails leaves no file behind', async () => {
    const b = await boot();
    b.store.add = () => Promise.reject(new Error('database down'));
    // The clean-up delete would fail too: no file may be there to clean up.
    b.blobs.delete = () => Promise.reject(new Error('blob store down'));
    expect((await b.upload('kari')).status).toBe(500);
    expect(await b.blobs.list(digdir, '')).toEqual([]);
  });

  it('an upload whose row turned deleting while it stored its file sends its delete again', async () => {
    const b = await boot();
    const put = b.blobs.put.bind(b.blobs);
    // Another tab deletes the document while its file is stored.
    b.blobs.put = async (key, body, type) => {
      const [, user = '', id = ''] = key.path.split('/');
      await b.store.markDeleting(digdir, user, id);
      return put(key, body, type);
    };
    const res = await b.upload('kari');
    expect(res.status).toBe(404);
    const [document] = [...b.store.documents.values()];
    expect(b.deletes).toEqual([{ tenant: digdir, document: document?.id }]);
    expect(b.reads).toEqual([]);
    expect((await b.audit()).filter((e) => e.action === 'platform.kept-document.add')).toEqual([]);
    expect(await list(b, 'kari')).toEqual([]);
  });

  it('refuses a kept upload in lockdown from a person who may not use models', async () => {
    const b = await boot({ lockdown: true });
    const res = await b.upload('kari');
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('model_use_refused');
    expect(b.reads).toEqual([]);
    expect(await b.blobs.list(digdir, 'users/')).toEqual([]);
  });

  it('refuses a Word file with a password with its own problem type, and a file of another type', async () => {
    const b = await boot();
    // A compound file holding an EncryptedPackage stream, as Office writes a file with a password.
    const cfb = new Uint8Array(4096);
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const name = new TextEncoder().encode('E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e\0');
    cfb.set(name, 1024);
    const encrypted = await b.upload('kari', new File([cfb], 'hemmelig.docx'));
    expect(encrypted.status).toBe(422);
    expect(await encrypted.json()).toMatchObject({
      type: uploadEncryptedType,
      code: 'document_encrypted',
    });
    const exe = await b.upload('kari', new File([new Uint8Array([0x4d, 0x5a])], 'program.exe'));
    expect(exe.status).toBe(415);
    const fake = await b.upload(
      'kari',
      new File([new TextEncoder().encode('ikke pdf')], 'falsk.pdf'),
    );
    expect(fake.status).toBe(415);
    expect(b.reads).toEqual([]);
  });

  it('refuses a file over the intake limit', async () => {
    const b = await boot();
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'stor.pdf');
    const res = await b.upload('kari', big);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { code: string }).code).toBe('document_too_large');
  });

  it('a kept upload still reading after 15 minutes is refused with document_conversion_timeout', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    b.later(keptReadingMs + 1000);
    expect(await list(b, 'kari')).toEqual([
      expect.objectContaining({ id, status: 'refused', reason: 'document_conversion_timeout' }),
    ]);
  });

  it('the open route returns the original file and restarts its idle clock', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    b.later(30 * 86_400_000);
    const res = await b.call(`/api/kept-documents/${id}/file`, 'kari');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(new TextDecoder().decode(await res.arrayBuffer())).toContain('%PDF-1.7');
    expect((await b.store.find(digdir, id))?.lastUsed).toBe('2027-01-01T10:00:00.000Z');
  });

  it("sends exactly the original file's bytes and nothing else", async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    const get = b.blobs.get.bind(b.blobs);
    let stored: Uint8Array | undefined;
    b.blobs.get = async (key) => {
      const found = await get(key);
      if (!found) return found;
      stored = new Uint8Array(found.body);
      const pool = Buffer.alloc(found.body.byteLength + 200, 'x');
      pool.set(found.body, 100);
      return { ...found, body: Buffer.from(pool.buffer, 100, found.body.byteLength) };
    };
    const res = await b.call(`/api/kept-documents/${id}/file`, 'kari');
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(stored);
  });

  it('deleting a document leaves the list at once and sends the delete', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    expect((await b.call(`/api/kept-documents/${id}`, 'kari', { method: 'DELETE' })).status).toBe(
      202,
    );
    expect(await list(b, 'kari')).toEqual([]);
    expect((await b.store.find(digdir, id))?.status).toBe('deleting');
    expect(b.deletes).toEqual([{ tenant: digdir, document: id }]);
    expect((await b.call(`/api/kept-documents/${id}`, 'kari', { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  it('deletes the upload again when its read job cannot be sent', async () => {
    const b = await boot({ sendFails: true });
    const res = await b.upload('kari');
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await list(b, 'kari')).toEqual([]);
    expect(b.deletes).toHaveLength(1);
  });

  it('the audit log records a kept document added without its file name', async () => {
    const b = await boot();
    const res = await b.upload('kari');
    const { id } = (await res.json()) as { id: string };
    const entries = (await b.audit()).filter((e) => e.action === 'platform.kept-document.add');
    expect(entries).toEqual([
      expect.objectContaining({ target: `kept-document:${id}`, outcome: 'applied' }),
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/Budsjett|Kari\.pdf/);
  });
});

describe("the admin delete of one person's kept documents", () => {
  const erase = (b: Awaited<ReturnType<typeof boot>>, as: string, reason?: string) =>
    b.call(`/tenants/${digdir}/kept-documents/erase`, as, {
      body: { issuer, subject: 'kari' },
      headers: reason ? { 'change-reason': encodeURIComponent(reason) } : {},
    });

  it("an admin with Administrere tjenester deletes one person's kept documents with a reason, without reading them", async () => {
    const b = await boot();
    const first = (await (await b.upload('kari')).json()) as { id: string };
    const second = (await (await b.upload('kari')).json()) as { id: string };
    const ingrids = (await (await b.upload('ingrid')).json()) as { id: string };
    const res = await erase(b, 'admin', 'Kari har sluttet i Digdir');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ deleting: 2 });
    expect(new Set(b.deletes.map((d) => d.document))).toEqual(new Set([first.id, second.id]));
    expect(await list(b, 'kari')).toEqual([]);
    expect(await list(b, 'ingrid')).toEqual([expect.objectContaining({ id: ingrids.id })]);
    const entry = (await b.audit()).find((e) => e.action === 'platform.kept-document.erase');
    expect(entry).toMatchObject({ outcome: 'applied', reason: 'Kari har sluttet i Digdir' });
    expect(entry?.target).toMatch(/^kept-user:[0-9a-f-]{36}$/);
  });

  it('refuses the admin delete without Administrere tjenester, without a reason, or from an API key', async () => {
    const b = await boot();
    const { id } = (await (await b.upload('kari')).json()) as { id: string };
    expect((await erase(b, 'user', 'Kari har sluttet')).status).toBe(403);
    expect((await erase(b, 'admin')).status).toBeGreaterThanOrEqual(400);
    expect([401, 403]).toContain((await erase(b, 'key', 'Kari har sluttet')).status);
    expect((await erase(b, 'admin-key', 'Kari har sluttet')).status).toBe(403);
    expect((await b.store.find(digdir, id))?.status).toBe('reading');
    expect(b.deletes).toEqual([]);
  });
});

describe("a project's own documents (#1188)", () => {
  type Booted = Awaited<ReturnType<typeof boot>>;
  const makeProject = async (b: Booted, as = 'kari') => {
    const res = await b.call('/api/projects', as, {
      body: { name: 'Utredning', goal: 'Svar kort.' },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { project: { id: string } }).project.id;
  };
  const addTo = async (b: Booted, project: string, as = 'kari', file: File = pdf()) =>
    b.upload(as, file, {}, `/api/projects/${project}/documents`);
  const listIn = async (b: Booted, project: string, as = 'kari') =>
    (
      (await (await b.call(`/api/projects/${project}/documents`, as)).json()) as {
        data: { id: string; name: string; status: string }[];
      }
    ).data;

  it("adds a document to the project's list under the project's folder, reading first", async () => {
    const b = await boot();
    const project = await makeProject(b);
    const res = await addTo(b, project);
    expect(res.status).toBe(202);
    const { id, status } = (await res.json()) as { id: string; status: string };
    expect(status).toBe('reading');
    expect(b.reads).toEqual([{ tenant: digdir, document: id }]);
    expect((await b.blobs.list(digdir, '')).map((f) => f.path)).toEqual([
      `projects/p-${project}/${id}/Budsjett-2027-Kari.pdf`,
    ]);
    await b.store.settle(digdir, id, { status: 'ready' });
    expect(await listIn(b, project)).toEqual([
      expect.objectContaining({ id, status: 'ready', name: 'Budsjett 2027 Kari.pdf' }),
    ]);
    expect((await b.call(`/api/projects/${project}/documents/${id}/file`, 'kari')).status).toBe(
      200,
    );
  });

  it('«Dine dokumenter» never lists a project document', async () => {
    const b = await boot();
    const project = await makeProject(b);
    const { id } = (await (await addTo(b, project)).json()) as { id: string };
    expect(await list(b, 'kari')).toEqual([]);
    expect((await b.call(`/api/kept-documents/${id}`, 'kari')).status).toBe(404);
    expect((await b.call(`/api/kept-documents/${id}/file`, 'kari')).status).toBe(404);
    expect((await b.call(`/api/kept-documents/${id}`, 'kari', { method: 'DELETE' })).status).toBe(
      404,
    );
  });

  it("another user in the same organisation gets 404 on a project document and finds none of the project's documents in a search", async () => {
    const b = await boot();
    const project = await makeProject(b);
    const { id } = (await (await addTo(b, project)).json()) as { id: string };
    await b.store.settle(digdir, id, { status: 'ready' });
    for (const [path, method] of [
      [`/api/projects/${project}`, 'GET'],
      [`/api/projects/${project}/documents`, 'GET'],
      [`/api/projects/${project}/documents/${id}`, 'GET'],
      [`/api/projects/${project}/documents/${id}/file`, 'GET'],
      [`/api/projects/${project}/documents/${id}`, 'DELETE'],
    ] as const) {
      const res = await b.call(path, 'ingrid', { method });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await addTo(b, project, 'ingrid')).status).toBe(404);
    expect(await listIn(b, project)).toHaveLength(1);
    expect(b.deletes).toEqual([]);

    // Her own turn reaches her own scope only: Kari's project is never in it.
    const reached: string[][] = [];
    const ingridCtx = {
      tenant: digdir,
      principal: principals.ingrid,
      task: 'task-ingrid',
      thread: 'ingrids-thread',
      entryPoint: 'openai',
      capability: { id: `${digdir}/assistent/default`, version: '1' },
    } as unknown as InvocationContext;
    const port = await keptKnowledge(
      ingridCtx,
      { uploads: { kept: true } },
      {
        reads: {
          search: async (reach) => {
            reached.push(reach.scopes);
            return reach.scopes.includes(`project:${project}`)
              ? [
                  {
                    id: `${id}#0`,
                    scope: `project:${project}`,
                    document: id,
                    position: 0,
                    text: 'Budsjett 2027',
                    score: 1,
                  },
                ]
              : [];
          },
          fetch: async () => [],
          range: async () => [],
        },
        store: b.store,
      },
    );
    await b.store.userOf({ tenant: digdir, issuer, subject: 'ingrid' }, true);
    const again = await keptKnowledge(
      ingridCtx,
      { uploads: { kept: true } },
      {
        reads: {
          search: async (reach) => {
            reached.push(reach.scopes);
            return [];
          },
          fetch: async () => [],
          range: async () => [],
        },
        store: b.store,
      },
    );
    expect(port).toBeUndefined();
    expect((await again?.search({ query: 'Budsjett 2027' }))?.hits).toEqual([]);
    expect(reached.flat().some((scope) => scope.startsWith('project:'))).toBe(false);
  });

  it('gives an API key that names a user in x-user-id no project documents', async () => {
    const b = await boot();
    const project = await makeProject(b);
    await addTo(b, project);
    const asKari = { 'x-user-id': 'kari' };
    const listed = await b.call(`/api/projects/${project}/documents`, 'key', { headers: asKari });
    expect([401, 403]).toContain(listed.status);
    expect([401, 403]).toContain(
      (await b.upload('key', pdf(), asKari, `/api/projects/${project}/documents`)).status,
    );
    expect(b.reads).toHaveLength(1);
  });

  it('an upload to a project deleted meanwhile answers 404 project_not_found', async () => {
    let gone = false;
    const b = await boot({ projectGone: () => gone });
    const project = await makeProject(b);
    // The route found the project; it went before the row was added.
    gone = true;
    const res = await addTo(b, project);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('project_not_found');
    expect(await b.blobs.list(digdir, '')).toEqual([]);
    expect(b.store.documents.size).toBe(0);
    expect(b.reads).toEqual([]);
  });

  it('a project upload whose document is deleted while it stores its file answers 404 project_not_found', async () => {
    const b = await boot();
    const project = await makeProject(b);
    const put = b.blobs.put.bind(b.blobs);
    // The project is deleted while the file is stored, which marks its documents deleting.
    b.blobs.put = async (key, body, type) => {
      for (const document of b.store.documents.values()) document.status = 'deleting';
      return put(key, body, type);
    };
    const res = await addTo(b, project);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('project_not_found');
    expect(b.reads).toEqual([]);
  });

  it('deleting a project document leaves its list at once and sends the delete', async () => {
    const b = await boot();
    const project = await makeProject(b);
    const { id } = (await (await addTo(b, project)).json()) as { id: string };
    const res = await b.call(`/api/projects/${project}/documents/${id}`, 'kari', {
      method: 'DELETE',
    });
    expect(res.status).toBe(202);
    expect(await listIn(b, project)).toEqual([]);
    expect(b.deletes).toEqual([{ tenant: digdir, document: id }]);
  });

  it("deleting a project deletes its documents, and keeps the person's own", async () => {
    const b = await boot();
    const project = await makeProject(b);
    const first = (await (await addTo(b, project)).json()) as { id: string };
    const second = (await (await addTo(b, project)).json()) as { id: string };
    const own = (await (await b.upload('kari')).json()) as { id: string };

    expect((await b.call(`/api/projects/${project}`, 'kari', { method: 'DELETE' })).status).toBe(
      200,
    );

    expect(new Set(b.deletes.map((d) => d.document))).toEqual(new Set([first.id, second.id]));
    expect((await b.store.find(digdir, first.id))?.status).toBe('deleting');
    expect(await list(b, 'kari')).toEqual([expect.objectContaining({ id: own.id })]);
  });

  it('erasing a person also deletes their project documents', async () => {
    const b = await boot();
    const project = await makeProject(b);
    const inProject = (await (await addTo(b, project)).json()) as { id: string };
    const own = (await (await b.upload('kari')).json()) as { id: string };
    const res = await b.call(`/tenants/${digdir}/kept-documents/erase`, 'admin', {
      body: { issuer, subject: 'kari' },
      headers: { 'change-reason': encodeURIComponent('Har sluttet') },
    });
    expect(await res.json()).toEqual({ deleting: 2 });
    expect(new Set(b.deletes.map((d) => d.document))).toEqual(new Set([inProject.id, own.id]));
  });

  it("the audit log never holds a project document's file name", async () => {
    const b = await boot();
    const project = await makeProject(b);
    const { id } = (await (await addTo(b, project)).json()) as { id: string };
    const entries = (await b.audit()).filter((e) => e.action === 'platform.kept-document.add');
    expect(entries).toEqual([
      expect.objectContaining({ target: `kept-document:${id}`, outcome: 'applied' }),
    ]);
    expect(JSON.stringify(entries)).toContain(`project:${project}`);
    expect(JSON.stringify(entries)).not.toMatch(/Budsjett|Kari\.pdf/);
  });

  it('lists each project with the number of its documents for the cards', async () => {
    const b = await boot();
    const project = await makeProject(b);
    const empty = await makeProject(b);
    await addTo(b, project);
    await addTo(b, project);
    const listed = (
      (await (await b.call('/api/projects', 'kari')).json()) as {
        projects: { id: string; documents: number }[];
      }
    ).projects;
    expect(Object.fromEntries(listed.map((p) => [p.id, p.documents]))).toEqual({
      [project]: 2,
      [empty]: 0,
    });
  });
});

describe('an HTML file kept in Mine dokumenter (#1527)', () => {
  const page =
    '<!DOCTYPE html><html><body><main><h1>Rammeverk</h1><p>Hoveddeler.</p></main></body></html>';
  const html = (name = 'rammeverk.html', body: Uint8Array = new TextEncoder().encode(page)) =>
    new File([new Uint8Array(body)], name, { type: 'text/html' });
  const keep = async (b: Awaited<ReturnType<typeof boot>>, file: File, path?: string) => {
    const res = await b.upload('kari', file, {}, path);
    expect(res.status).toBe(202);
    return (await res.json()) as { id: string; mediaType: string };
  };
  const project = async (b: Awaited<ReturnType<typeof boot>>) =>
    (
      (await (
        await b.call('/api/projects', 'kari', { body: { name: 'Utredning', goal: 'Svar kort.' } })
      ).json()) as { project: { id: string } }
    ).project.id;
  /** The original as both routes send it: «Mine dokumenter» and a project's own documents. */
  const opened = async (b: Awaited<ReturnType<typeof boot>>, file: File) => {
    const own = await keep(b, file);
    const p = await project(b);
    const inProject = await keep(b, file, `/api/projects/${p}/documents`);
    return [
      await b.call(`/api/kept-documents/${own.id}/file`, 'kari'),
      await b.call(`/api/projects/${p}/documents/${inProject.id}/file`, 'kari'),
    ];
  };

  it('.html, .htm and .xhtml are kept as HTML', async () => {
    const b = await boot();
    expect((await keep(b, html('rammeverk.html'))).mediaType).toBe('text/html');
    expect((await keep(b, html('rammeverk.HTM'))).mediaType).toBe('text/html');
    expect((await keep(b, html('rammeverk.xhtml'))).mediaType).toBe('application/xhtml+xml');
  });

  it('an HTML file that is not UTF-8 is refused at upload', async () => {
    const b = await boot();
    // «Hoveddelene på norsk» in Latin-1: its å is one byte, never valid UTF-8.
    const latin1 = new Uint8Array(
      Buffer.from(page.replace('Hoveddeler.', 'Delene på norsk.'), 'latin1'),
    );
    for (const name of ['rammeverk.html', 'rammeverk.xhtml']) {
      const res = await b.upload('kari', html(name, latin1));
      expect(res.status).toBe(415);
      expect(await res.json()).toMatchObject({ code: 'unsupported_document_type' });
    }
    expect(b.reads).toEqual([]);
  });

  it('a kept HTML document is downloaded as an attachment, never inline', async () => {
    const b = await boot();
    for (const file of [html('rammeverk.html'), html('rammeverk.xhtml')])
      for (const res of await opened(b, file)) {
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toMatch(
          /^attachment; filename="rammeverk\./,
        );
      }
  });

  it('every kept original is served with nosniff and a sandbox policy', async () => {
    const b = await boot();
    const text = new File([new TextEncoder().encode('Hei')], 'notat.txt', { type: 'text/plain' });
    for (const file of [pdf(), html(), html('rammeverk.xhtml'), text])
      for (const res of await opened(b, file)) {
        expect(res.status).toBe(200);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
      }
  });

  it('a kept PDF still opens inline', async () => {
    const b = await boot();
    for (const res of await opened(b, pdf()))
      expect(res.headers.get('content-disposition')).toMatch(
        /^inline; filename="Budsjett_2027_Kari\.pdf"/,
      );
  });
});

const guestOf = (tenant: string, client: string, subject: string): Principal => ({
  kind: 'guest',
  issuer,
  subject,
  tenant,
  client: `${client}-oauth`,
  confinedTo: { tenant, service: 'assistent', client },
});

Object.assign(principals, {
  guest: guestOf(digdir, 'assistent-web', 'guest-key'),
  'guest-other': guestOf(digdir, 'assistent-web', 'other-key'),
  'guest-app-b': guestOf(digdir, 'assistent-b', 'guest-key'),
  'guest-nav': guestOf(nav, 'assistent-web', 'guest-key'),
  'guest-astray': { ...guestOf(nav, 'assistent-web', 'guest-key'), tenant: digdir },
  'employee-guest-key': { kind: 'employee', issuer, subject: 'guest-key', tenant: digdir },
} satisfies Record<string, Principal>);

describe('kept documents of a guest of a hosted app', () => {
  type Booted = Awaited<ReturnType<typeof boot>>;
  const hostedApp = async (
    b: Booted,
    tenant: string,
    id: string,
    login: Record<string, unknown> = { mode: 'anyone-with-id' },
  ) =>
    b.platform.clients.save({
      definition: {
        apiVersion: 'genai/v1',
        kind: 'Client',
        metadata: { tenant, id },
        spec: {
          service: 'assistent',
          kind: 'browser',
          channels: ['openai', 'conversations'],
          allowedOrigins: [],
          hosted: true,
          login,
        },
      } as unknown as ClientDefinition,
      version: 2,
      updatedAt: '2026-12-02T10:00:00.000Z',
      updatedBy: 'drift',
    });
  const bindGuest = (b: Booted, personKey: string, endsAt?: string) =>
    b.appGuests.join({
      id: `id-${personKey}`,
      tenant: digdir,
      client: 'assistent-web',
      personKey,
      issuer,
      addedAt: '2026-12-01T10:00:00.000Z',
      addedBy: 'anyone-with-id',
      ...(endsAt ? { endsAt } : {}),
    });
  const bootWithApps = async () => {
    const b = await boot();
    await hostedApp(b, digdir, 'assistent-web');
    await hostedApp(b, digdir, 'assistent-b');
    await hostedApp(b, nav, 'assistent-web');
    await bindGuest(b, 'guest-key');
    await bindGuest(b, 'other-key');
    return b;
  };
  const memoryOf = (personKey: string) => ({
    tenant: digdir,
    service: 'assistent',
    user: `${issuer}|${personKey}`,
  });
  const makeProject = async (b: Booted, as: string) => {
    const res = await b.call('/api/projects', as, { body: { name: 'Søknad', goal: 'Kort.' } });
    expect(res.status).toBe(201);
    return ((await res.json()) as { project: { id: string } }).project.id;
  };
  const holdings = async (b: Booted) => {
    await bindGuest(b, 'guest-key');
    await bindGuest(b, 'other-key');
    const own = (await (await b.upload('guest')).json()) as { id: string };
    const project = await makeProject(b, 'guest');
    const inProject = (await (
      await b.upload('guest', pdf(), {}, `/api/projects/${project}/documents`)
    ).json()) as { id: string };
    const others = (await (await b.upload('guest-other')).json()) as { id: string };
    await b.userMemory.saveProfile(memoryOf('guest-key'), { about: { role: 'Søker' } });
    await b.userMemory.add(memoryOf('guest-key'), { text: 'Søker om tilskudd' });
    await b.userMemory.saveProfile(memoryOf('other-key'), { about: { role: 'Annen' } });
    return { own, inProject, others };
  };
  const expectErased = async (b: Booted, held: Awaited<ReturnType<typeof holdings>>) => {
    expect(new Set(b.deletes.map((d) => d.document))).toEqual(
      new Set([held.own.id, held.inProject.id]),
    );
    expect((await b.store.find(digdir, held.inProject.id))?.status).toBe('deleting');
    expect((await b.store.find(digdir, held.others.id))?.status).toBe('reading');
    expect(await b.userMemory.list(memoryOf('guest-key'))).toEqual([]);
    expect((await b.userMemory.profile(memoryOf('guest-key'))).about).toEqual({});
    expect((await b.userMemory.profile(memoryOf('other-key'))).about).toEqual({ role: 'Annen' });
  };

  it('a guest keeps documents only in its own app and tenant', async () => {
    const b = await bootWithApps();
    expect((await b.upload('guest')).status).toBe(202);
    const { id } = (await (await b.upload('guest')).json()) as { id: string };
    expect(await list(b, 'guest')).toHaveLength(2);
    expect((await b.call(`/api/kept-documents/${id}/file`, 'guest')).status).toBe(200);

    for (const as of ['guest-app-b', 'guest-nav', 'employee-guest-key']) {
      expect(await list(b, as), as).toEqual([]);
      expect((await b.call(`/api/kept-documents/${id}`, as)).status, as).toBe(404);
      expect((await b.call(`/api/kept-documents/${id}/file`, as)).status, as).toBe(404);
    }
    expect(await list(b, 'kari')).toEqual([]);
  });

  it('a guest whose tenant is not its app’s gets no kept documents', async () => {
    const b = await bootWithApps();
    await b.upload('guest');
    const astray = await b.call('/api/kept-documents', 'guest-astray');
    expect([401, 403]).toContain(astray.status);
    expect([401, 403]).toContain((await b.upload('guest-astray')).status);
  });

  it('a guest never reads another guest’s kept documents', async () => {
    const b = await bootWithApps();
    const { id } = (await (await b.upload('guest')).json()) as { id: string };
    const project = await makeProject(b, 'guest');
    const inProject = (await (
      await b.upload('guest', pdf(), {}, `/api/projects/${project}/documents`)
    ).json()) as { id: string };

    expect(await list(b, 'guest-other')).toEqual([]);
    for (const [path, method] of [
      [`/api/kept-documents/${id}`, 'GET'],
      [`/api/kept-documents/${id}/file`, 'GET'],
      [`/api/kept-documents/${id}`, 'DELETE'],
      [`/api/projects/${project}/documents`, 'GET'],
      [`/api/projects/${project}/documents/${inProject.id}/file`, 'GET'],
    ] as const)
      expect((await b.call(path, 'guest-other', { method })).status, path).toBe(404);
    expect(b.deletes).toEqual([]);
  });

  it('a guest over its document cap is refused, counting its project documents too', async () => {
    const b = await bootWithApps();
    await hostedApp(b, digdir, 'assistent-web', {
      mode: 'anyone-with-id',
      guestLimit: { questionsPerDay: 50, keptDocuments: 2 },
    });
    const project = await makeProject(b, 'guest');
    expect((await b.upload('guest')).status).toBe(202);
    expect((await b.upload('guest', pdf(), {}, `/api/projects/${project}/documents`)).status).toBe(
      202,
    );

    const refused = await b.upload('guest');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ type: keptCapType, code: 'kept_cap_reached' });
    expect((await b.upload('guest-other')).status).toBe(202);
    expect((await b.upload('kari')).status).toBe(202);
    expect((await b.upload('kari')).status).toBe(202);
    expect((await b.upload('kari')).status).toBe(202);
  });

  it('a guest over its megabyte cap is refused', async () => {
    const b = await bootWithApps();
    await hostedApp(b, digdir, 'assistent-web', {
      mode: 'anyone-with-id',
      guestLimit: { questionsPerDay: 50, keptMegabytes: 1 },
    });
    const big = (name: string) =>
      new File([new TextEncoder().encode(`%PDF-1.7 ${'x'.repeat(600 * 1024)}`)], name, {
        type: 'application/pdf',
      });
    expect((await b.upload('guest', big('a.pdf'))).status).toBe(202);
    const refused = await b.upload('guest', big('b.pdf'));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ type: keptCapType });
  });

  it('a guest’s cap is 50 documents when its app sets none', async () => {
    const b = await bootWithApps();
    const user = await b.store.userOf(
      { tenant: digdir, issuer, subject: 'guest:assistent-web:guest-key' },
      true,
    );
    for (let i = 0; i < 50; i += 1)
      await b.store.add(digdir, {
        id: crypto.randomUUID(),
        user: user ?? '',
        name: `${i}.pdf`,
        mediaType: 'application/pdf',
        size: 10,
      });
    expect(await list(b, 'guest')).toHaveLength(50);
    expect((await b.upload('guest')).status).toBe(409);
  });

  it('an admin erases a guest’s kept documents by naming its app and guest id', async () => {
    const b = await bootWithApps();
    await bindGuest(b, 'guest-key');
    const { id } = (await (await b.upload('guest')).json()) as { id: string };
    const others = (await (await b.upload('guest-other')).json()) as { id: string };
    const res = await b.call(`/tenants/${digdir}/kept-documents/erase`, 'admin', {
      body: { client: 'assistent-web', guest: 'id-guest-key' },
      headers: { 'change-reason': encodeURIComponent('Gjesten ba om sletting') },
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ deleting: 1 });
    expect(b.deletes.map((d) => d.document)).toEqual([id]);
    expect((await b.store.find(digdir, others.id))?.status).toBe('reading');
    const unknown = await b.call(`/tenants/${digdir}/kept-documents/erase`, 'admin', {
      body: { client: 'assistent-b', guest: 'id-guest-key' },
      headers: { 'change-reason': encodeURIComponent('Gjesten ba om sletting') },
    });
    expect(unknown.status).toBe(404);
  });

  it('removing a guest erases its kept documents, project documents and memory', async () => {
    const b = await bootWithApps();
    const held = await holdings(b);
    expect(
      await b.platform.eraseGuest({ tenant: digdir, client: 'assistent-web', id: 'id-guest-key' }),
    ).toBeTruthy();
    await expectErased(b, held);
  });

  it('a guest’s end date erases its documents and memory at the next sweep', async () => {
    const b = await bootWithApps();
    const held = await holdings(b);
    await b.appGuests.setEnd(digdir, 'assistent-web', 'id-guest-key', '2026-01-01T00:00:00.000Z');
    await b.platform.sweepGuests();
    await expectErased(b, held);
  });

  it('a login mode change away from guests erases its guests’ documents and memory', async () => {
    const b = await bootWithApps();
    await holdings(b);
    await hostedApp(b, digdir, 'assistent-web', { mode: 'organisation' });
    await b.platform.sweepGuests();
    expect(b.deletes).toHaveLength(3);
    expect((await b.userMemory.profile(memoryOf('other-key'))).about).toEqual({});
  });

  it('a guest erasure that fails before its documents are marked is finished by the next sweep', async () => {
    const b = await bootWithApps();
    const held = await holdings(b);
    const markUserDeleting = b.store.markUserDeleting.bind(b.store);
    let fail = true;
    b.store.markUserDeleting = async (tenant, user) => {
      if (fail) throw new Error('database down');
      return markUserDeleting(tenant, user);
    };
    await expect(
      b.platform.eraseGuest({ tenant: digdir, client: 'assistent-web', id: 'id-guest-key' }),
    ).rejects.toThrow('database down');
    fail = false;
    await b.platform.sweepGuests();
    await expectErased(b, held);
  });

  it('an upload that lands after a guest’s erasure began is refused and leaves nothing stored', async () => {
    for (const inProject of [false, true]) {
      const b = await bootWithApps();
      const path = inProject
        ? `/api/projects/${await makeProject(b, 'guest')}/documents`
        : '/api/kept-documents';
      const add = b.store.add.bind(b.store);
      b.store.add = async (tenant, document) => {
        await b.platform.eraseGuest({
          tenant: digdir,
          client: 'assistent-web',
          id: 'id-guest-key',
        });
        return add(tenant, document);
      };
      const refused = await b.upload('guest', pdf(), {}, path);
      expect(refused.status, path).toBe(403);
      expect(await refused.json(), path).toMatchObject({
        type: guestEndedType,
        code: 'guest_ended',
      });
      expect(b.reads, path).toEqual([]);
      expect(b.deletes, path).toHaveLength(1);
      const audited: string[] = [];
      const deps = {
        store: b.store,
        blobs: b.blobs,
        chunks: { remove: async () => undefined },
        audit: {
          deleted: async (entry: { document: string }) => void audited.push(entry.document),
        },
        now: () => new Date('2026-12-02T10:00:00Z'),
      };
      for (const job of b.deletes) expect(await finishKeptDelete(deps, job), path).toBe(true);
      expect(audited, path).toHaveLength(1);
      for (const job of b.deletes)
        expect(await b.store.find(digdir, job.document), path).toBeUndefined();
      expect(await b.blobs.list(digdir, ''), path).toEqual([]);
    }
  });

  it('an upload by a guest past its end date is refused', async () => {
    const b = await bootWithApps();
    await b.appGuests.setEnd(digdir, 'assistent-web', 'id-guest-key', '2026-01-01T00:00:00.000Z');
    const refused = await b.upload('guest');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'guest_ended' });
    expect(b.reads).toEqual([]);
  });
});
