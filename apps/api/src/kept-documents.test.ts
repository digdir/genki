import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { keptFolder, keptReadingMs, MemoryKeptDocuments, type KeptJob } from '@genai/jobs';
import { envSecrets } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { keptDocumentsModule, keptLoginsOnlyType, uploadEncryptedType } from './kept-documents.js';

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

const boot = async (options: { lockdown?: boolean; sendFails?: boolean } = {}) => {
  let now = new Date('2026-12-02T10:00:00Z');
  const store = new MemoryKeptDocuments(() => now);
  const blobs = new InMemoryBlobStore();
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
  const upload = (as: string, file: File = pdf(), headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('file', file);
    return app.request('/api/kept-documents', {
      method: 'POST',
      headers: { authorization: `Bearer ${as}`, ...headers },
      body: form,
    });
  };
  return {
    app,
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

  it('deletes the stored file when its row cannot be added', async () => {
    const b = await boot();
    b.store.add = () => Promise.reject(new Error('database down'));
    expect((await b.upload('kari')).status).toBe(500);
    expect(await b.blobs.list(digdir, 'users/')).toEqual([]);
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
