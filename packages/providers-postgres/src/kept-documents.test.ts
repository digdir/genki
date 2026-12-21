import { randomBytes, randomUUID } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KeptProjectGoneError } from '@genai/jobs';
import { createPostgresStores, keptDocumentScope, LocalKeyWrapper } from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
let owner: pg.Pool;
let stores: Awaited<ReturnType<typeof createPostgresStores>>;
const digdir = '991825827';
const nav = '889640782';
const issuer = 'https://test.ansattporten.no';

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  owner = new pg.Pool({ connectionString: container.getConnectionUri() });
  stores = await createPostgresStores(owner, new LocalKeyWrapper(randomBytes(32)));
}, 120_000);

afterAll(async () => {
  await stores?.close();
  await stopPostgres(container, [stores?.runtimePool, owner].filter(Boolean) as pg.Pool[]);
});

describe('kept documents in Postgres', () => {
  it('gives one random user id to a login, also when two replicas create it at once', async () => {
    const kari = { tenant: digdir, issuer, subject: 'kari-sub' };
    const ids = await Promise.all(
      Array.from({ length: 8 }, () => stores.keptDocuments.userOf(kari, true)),
    );
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[0]).not.toContain('kari');
    // The same person in another organisation is another user.
    const inNav = await stores.keptDocuments.userOf({ ...kari, tenant: nav }, true);
    expect(inNav).not.toBe(ids[0]);
    expect(
      await stores.keptDocuments.userOf({ ...kari, subject: 'nobody' }, false),
    ).toBeUndefined();
  });

  it('seals the file name, and erases its content key when the document is deleted', async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k2' }, true)) ?? '';
    const id = randomUUID();
    await stores.keptDocuments.add(digdir, {
      id,
      user,
      name: 'Lønnsavtale Kari Nordmann.pdf',
      mediaType: 'application/pdf',
      size: 42,
    });
    const raw = await owner.query<{ name: Buffer }>(
      'select name from kept_documents where id = $1',
      [id],
    );
    expect(raw.rows[0]?.name.toString('latin1')).not.toContain('Kari');
    expect((await stores.keptDocuments.get(digdir, user, id))?.name).toBe(
      'Lønnsavtale Kari Nordmann.pdf',
    );
    const keys = () =>
      owner.query('select 1 from content_keys where tenant = $1 and scope = $2', [
        digdir,
        keptDocumentScope(id),
      ]);
    expect((await keys()).rowCount).toBe(1);
    await stores.keptDocuments.markDeleting(digdir, user, id);
    await stores.keptDocuments.remove(digdir, id);
    expect((await keys()).rowCount).toBe(0);
    expect(await stores.keptDocuments.find(digdir, id)).toBeUndefined();
  });

  it("erases a kept document's content key when it is deleted", async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k3' }, true)) ?? '';
    const id = randomUUID();
    await stores.keptDocuments.add(digdir, {
      id,
      user,
      name: 'a.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    await stores.keptDocuments.remove(digdir, id);
    const erased = await owner.query(
      'select reason from erased_scopes where tenant = $1 and scope = $2',
      [digdir, keptDocumentScope(id)],
    );
    expect(erased.rows).toEqual([{ reason: 'erased' }]);
  });

  it('erases the content key before the row, so a delete stopped at the row is finished by the next try', async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k8' }, true)) ?? '';
    const id = randomUUID();
    await stores.keptDocuments.add(digdir, {
      id,
      user,
      name: 'Kari sin avtale.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    await stores.keptDocuments.markDeleting(digdir, user, id);
    // The row's delete fails once, as a lost connection would.
    await owner.query(`create or replace function kept_delete_fails() returns trigger
       language plpgsql as $$ begin raise exception 'row delete failed'; end $$`);
    await owner.query(`create trigger kept_delete_fails before delete on kept_documents
       for each row when (old.id = '${id}') execute function kept_delete_fails()`);
    try {
      await expect(stores.keptDocuments.remove(digdir, id)).rejects.toThrow('row delete failed');
    } finally {
      await owner.query('drop trigger kept_delete_fails on kept_documents');
    }
    // The key is gone, so the name is too, and the row is still there for the retry.
    expect(await stores.keptDocuments.find(digdir, id)).toMatchObject({
      name: '',
      status: 'deleting',
    });
    await stores.keptDocuments.remove(digdir, id);
    expect(await stores.keptDocuments.find(digdir, id)).toBeUndefined();
  });

  it('marks a run that read a kept document, once and only in its own organisation', async () => {
    const task = randomUUID();
    await stores.keptDocuments.markTurn(digdir, task);
    await stores.keptDocuments.markTurn(digdir, task);
    expect(
      await stores.keptDocuments.keptTurns(digdir, [{ id: task }, { id: randomUUID() }]),
    ).toEqual(new Set([task]));
    expect(await stores.keptDocuments.keptTurns(nav, [{ id: task }])).toEqual(new Set());
  });

  it('hides every turn of a conversation one turn of which read a kept document', async () => {
    const [read, later, elsewhere] = [randomUUID(), randomUUID(), randomUUID()];
    const thread = `conv-${randomUUID()}`;
    await stores.keptDocuments.markTurn(digdir, read, thread);
    expect(
      await stores.keptDocuments.keptTurns(digdir, [
        { id: later, thread },
        { id: elsewhere, thread: `conv-${randomUUID()}` },
      ]),
    ).toEqual(new Set([later]));
    expect(await stores.keptDocuments.keptTurns(nav, [{ id: later, thread }])).toEqual(new Set());
  });

  it('answers nothing for an id that is not a kept document id', async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k7' }, true)) ?? '';
    for (const id of ['not-a-uuid', "1' or '1'='1", ''])
      expect(
        [
          await stores.keptDocuments.get(digdir, user, id),
          await stores.keptDocuments.find(digdir, id),
          await stores.keptDocuments.markDeleting(digdir, user, id),
        ],
        id,
      ).toEqual([undefined, undefined, false]);
  });

  it('answers only the owner, never another user in the same organisation', async () => {
    const kari =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k4' }, true)) ?? '';
    const ingrid =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'i4' }, true)) ?? '';
    const id = randomUUID();
    await stores.keptDocuments.add(digdir, {
      id,
      user: kari,
      name: 'k.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    expect(await stores.keptDocuments.get(digdir, ingrid, id)).toBeUndefined();
    expect(await stores.keptDocuments.list(digdir, ingrid)).toEqual([]);
    expect(await stores.keptDocuments.markDeleting(digdir, ingrid, id)).toBe(false);
    expect(await stores.keptDocuments.get(nav, kari, id)).toBeUndefined();
    expect((await stores.keptDocuments.list(digdir, kari)).map((d) => d.id)).toEqual([id]);
  });

  it('settles a reading once, and lists a document being deleted no more', async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k5' }, true)) ?? '';
    const id = randomUUID();
    await stores.keptDocuments.add(digdir, {
      id,
      user,
      name: 'b.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    expect(
      await stores.keptDocuments.settle(digdir, id, {
        status: 'refused',
        reason: 'document_encrypted',
      }),
    ).toBe(true);
    expect(await stores.keptDocuments.settle(digdir, id, { status: 'ready' })).toBe(false);
    expect(await stores.keptDocuments.get(digdir, user, id)).toMatchObject({
      status: 'refused',
      reason: 'document_encrypted',
    });
    await stores.keptDocuments.markDeleting(digdir, user, id);
    expect(await stores.keptDocuments.list(digdir, user)).toEqual([]);
    expect(await stores.keptDocuments.deleting(digdir)).toContain(id);
  });

  it('marks idle documents deleting, and touching restarts the clock', async () => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject: 'k6' }, true)) ?? '';
    const [a, b] = [randomUUID(), randomUUID()];
    for (const id of [a, b])
      await stores.keptDocuments.add(digdir, {
        id,
        user,
        name: 'c.pdf',
        mediaType: 'application/pdf',
        size: 1,
      });
    const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
    await stores.keptDocuments.touch(digdir, user, [a], future);
    const marked = await stores.keptDocuments.markIdleDeleting(
      digdir,
      new Date(Date.now() + 5 * 86_400_000).toISOString(),
    );
    expect(marked).toContain(b);
    expect(marked).not.toContain(a);
    expect(await stores.keptDocuments.markUserDeleting(digdir, user)).toEqual(
      expect.arrayContaining([a, b]),
    );
  });

  it("keeps a conversation's searched file apart from kept documents, and marks it deleting with its conversation", async () => {
    const store = stores.keptDocuments;
    const user = (await store.userOf({ tenant: digdir, issuer, subject: 'conv-kari' }, true)) ?? '';
    const file = await store.addConversationFile(digdir, {
      id: randomUUID(),
      conversation: 'samtale-a',
      folder: 'run-documents/x/conversations/c-samtale-a/u1',
      name: 'arsrapport-2024.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const other = await store.addConversationFile(digdir, {
      id: randomUUID(),
      conversation: 'samtale-b',
      folder: 'run-documents/x/conversations/c-samtale-b/u2',
      name: 'notat.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });

    expect(await store.conversationFiles(digdir, 'samtale-a')).toEqual([
      expect.objectContaining({
        id: file.id,
        name: 'arsrapport-2024.pdf',
        conversation: 'samtale-a',
        folder: 'run-documents/x/conversations/c-samtale-a/u1',
        status: 'reading',
      }),
    ]);
    expect((await store.conversationFiles(digdir, 'samtale-a'))[0]?.user).toBeUndefined();
    expect(await store.conversationFiles(nav, 'samtale-a')).toEqual([]);
    expect(await store.list(digdir, user)).toEqual([]);
    // Its life is its conversation's: the idle clock of kept documents never takes it.
    expect(await store.markIdleDeleting(digdir, '2999-01-01T00:00:00Z')).not.toContain(file.id);

    expect(await store.markConversationDeleting(digdir, 'samtale-a', 'user')).toEqual([file.id]);
    expect(await store.find(digdir, file.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'user',
    });
    expect(await store.conversationFiles(digdir, 'samtale-a')).toEqual([]);
    expect((await store.find(digdir, other.id))?.status).toBe('reading');
  });

  it("keeps a searched file's upload time as its created time, so its retention counts from upload", async () => {
    const file = await stores.keptDocuments.addConversationFile(digdir, {
      id: randomUUID(),
      conversation: 'samtale-gammel',
      folder: 'run-documents/x/conversations/c-samtale-gammel/u1',
      uploadedAt: '2026-01-02T03:04:05.000Z',
      name: 'notat.txt',
      mediaType: 'text/plain',
      size: 10,
    });

    expect(file.createdAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('marks one searched conversation file deleting as the user asked, and never a kept document', async () => {
    const store = stores.keptDocuments;
    const file = await store.addConversationFile(digdir, {
      id: randomUUID(),
      conversation: 'samtale-tilbake',
      folder: 'run-documents/x/conversations/c-samtale-tilbake/u1',
      name: 'arsrapport.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const user =
      (await store.userOf({ tenant: digdir, issuer, subject: 'tilbake-kari' }, true)) ?? '';
    const own = await store.add(digdir, {
      id: randomUUID(),
      user,
      name: 'egen.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });

    expect(await store.markConversationFileDeleting(nav, file.id)).toBe(false);
    expect(await store.markConversationFileDeleting(digdir, own.id)).toBe(false);
    expect(await store.markConversationFileDeleting(digdir, file.id)).toBe(true);
    expect(await store.find(digdir, file.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'user',
    });
    expect((await store.find(digdir, own.id))?.status).not.toBe('deleting');
  });

  it("marks searched files deleting by their upload folder's cutoff, only in their own organisation", async () => {
    const store = stores.keptDocuments;
    const add = (tenant: string, service: string, conversation: string) =>
      store.addConversationFile(tenant, {
        id: randomUUID(),
        conversation,
        folder: `run-documents/${service}/conversations/c-${conversation}/u1`,
        name: 'arsrapport.pdf',
        mediaType: 'application/pdf',
        size: 10,
      });
    const short = await add(digdir, 'kort', 'samtale-kort');
    const long = await add(digdir, 'lang', 'samtale-lang');
    const elsewhere = await add(nav, 'kort', 'samtale-nav');
    const cutoffs: Record<string, string> = {
      'run-documents/kort': '2999-01-01T00:00:00Z',
      'run-documents/lang': '2000-01-01T00:00:00Z',
    };

    const marked = await store.markConversationFilesExpired(
      digdir,
      (folder) => cutoffs[folder.split('/').slice(0, 2).join('/')] ?? '',
    );

    expect(marked).toEqual([short.id]);
    expect(await store.find(digdir, short.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'retention',
    });
    expect((await store.find(digdir, long.id))?.status).toBe('reading');
    expect((await store.find(nav, elsewhere.id))?.status).toBe('reading');
    const later = await store.markConversationFilesExpired(digdir, () => '2999-01-01T00:00:00Z');
    expect(later).toContain(long.id);
    expect(later).not.toContain(short.id);
  });
});

describe('kept documents still reading in Postgres (#1318)', () => {
  it('lists and marks only kept documents still reading from before the cutoff', async () => {
    const store = stores.keptDocuments;
    const user = (await store.userOf({ tenant: digdir, issuer, subject: 'les-kari' }, true)) ?? '';
    const add = () =>
      store.add(digdir, {
        id: randomUUID(),
        user,
        name: 'a.pdf',
        mediaType: 'application/pdf',
        size: 1,
      });
    const old = await add();
    const ready = await add();
    await store.settle(digdir, ready.id, { status: 'ready' });
    const file = await store.addConversationFile(digdir, {
      id: randomUUID(),
      conversation: 'samtale-les',
      folder: 'run-documents/x/conversations/c-samtale-les/u1',
      name: 'a.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    const young = await add();
    await owner.query(
      "update kept_documents set created_at = now() - interval '2 days' where id = any($1)",
      [[old.id, ready.id, file.id]],
    );
    const cutoff = new Date(Date.now() - 86_400_000).toISOString();

    const stale = (await store.staleReading(digdir, cutoff)).map((d) => d.id);
    expect(stale).toContain(old.id);
    expect(stale).not.toContain(ready.id);
    expect(stale).not.toContain(file.id);
    expect(stale).not.toContain(young.id);
    expect(await store.markAbandonedDeleting(digdir, file.id)).toBe(false);
    expect(await store.markAbandonedDeleting(digdir, ready.id)).toBe(false);
    expect(await store.markAbandonedDeleting(nav, old.id)).toBe(false);
    expect(await store.markAbandonedDeleting(digdir, old.id)).toBe(true);
    expect(await store.find(digdir, old.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'retention',
    });
    expect((await store.find(digdir, file.id))?.status).toBe('reading');
  });
});

describe("a project's documents in Postgres (#1188)", () => {
  const ownerOf = (subject: string) => ({ tenant: digdir, user: `${issuer}|${subject}` });
  const setup = async (subject: string) => {
    const user =
      (await stores.keptDocuments.userOf({ tenant: digdir, issuer, subject }, true)) ?? '';
    const project = await stores.userProjects.create(ownerOf(subject), {
      name: 'Utredning',
      goal: 'Svar kort.',
    });
    const add = (projectId?: string) =>
      stores.keptDocuments.add(digdir, {
        id: randomUUID(),
        user,
        ...(projectId === undefined ? {} : { project: projectId }),
        name: 'Mandat.pdf',
        mediaType: 'application/pdf',
        size: 1,
      });
    return { user, project: project.id, add };
  };

  it("keeps a project's documents out of «Dine dokumenter», counted and deleted per project", async () => {
    const s = await setup('p1');
    const inProject = await s.add(s.project);
    const own = await s.add();
    expect(inProject.project).toBe(s.project);

    expect((await stores.keptDocuments.list(digdir, s.user)).map((d) => d.id)).toEqual([own.id]);
    expect(await stores.keptDocuments.get(digdir, s.user, inProject.id)).toBeUndefined();
    expect(
      (await stores.keptDocuments.listProject(digdir, s.user, s.project)).map((d) => d.id),
    ).toEqual([inProject.id]);
    expect(
      await stores.keptDocuments.getProject(digdir, s.user, s.project, own.id),
    ).toBeUndefined();
    expect(await stores.keptDocuments.countProjects(digdir, s.user)).toEqual({ [s.project]: 1 });

    expect(await stores.keptDocuments.markProjectDeleting(digdir, s.user, s.project)).toEqual([
      inProject.id,
    ]);
    expect(await stores.keptDocuments.listProject(digdir, s.user, s.project)).toEqual([]);
    expect(await stores.keptDocuments.countProjects(digdir, s.user)).toEqual({});
    expect((await stores.keptDocuments.find(digdir, inProject.id))?.project).toBe(s.project);
  });

  it('refuses a project document whose project is deleted while its row is added', async () => {
    const s = await setup('p2');
    const client = await owner.connect();
    try {
      // A project delete holds its row; the upload waits for it, and then finds it gone.
      await client.query('begin');
      await client.query('select 1 from user_projects where id = $1 for update', [s.project]);
      // Handled from the start: the add can reject before the commit's own reply is read.
      const adding = expect(s.add(s.project)).rejects.toBeInstanceOf(KeptProjectGoneError);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await client.query('delete from user_projects where id = $1', [s.project]);
      await client.query('commit');
      await adding;
    } finally {
      client.release();
    }
    expect(await stores.keptDocuments.listProject(digdir, s.user, s.project)).toEqual([]);
    await expect(s.add('no-such-project')).rejects.toBeInstanceOf(KeptProjectGoneError);
  });

  it('marks at night the documents of a project that is gone, as a project delete stopped halfway leaves them', async () => {
    const s = await setup('p3');
    const left = await s.add(s.project);
    const kept = await s.add();
    // The project went, and the delete stopped before it marked the document.
    await owner.query('delete from user_projects where id = $1', [s.project]);

    const marked = await stores.keptDocuments.markIdleDeleting(
      digdir,
      new Date(Date.now() - 86_400_000).toISOString(),
    );

    expect(marked).toContain(left.id);
    expect(marked).not.toContain(kept.id);
    expect((await stores.keptDocuments.find(digdir, left.id))?.deletedBy).toBe('user');
  });
});
