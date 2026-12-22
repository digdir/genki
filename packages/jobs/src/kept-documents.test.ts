import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemBlobStore, InMemoryBlobStore } from '@genai/port-blob';
import { describe, expect, it } from 'vitest';
import {
  finishKeptDelete,
  KeptFileNotStoredError,
  keptDeleteQueue,
  keptFolderOf,
  keptUploadStoreMs,
  purgeKeptDocuments,
  storeKeptUpload,
  type KeptDeleteDeps,
  type KeptJob,
  type KeptUploadDeps,
} from './kept-documents.js';
import { MemoryKeptDocuments } from './kept-documents-memory.js';
import { deliverTwice } from '../../../test/job-delivery.js';

const tenant = '991825827';
const now = new Date('2026-12-02T10:00:00Z');

const setup = async (project?: string) => {
  const steps: string[] = [];
  const store = new MemoryKeptDocuments(() => now);
  const blobs = new InMemoryBlobStore();
  const chunks = new Set<string>();
  const audited: unknown[] = [];
  const user =
    (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
    '';
  const id = randomUUID();
  await store.add(tenant, {
    id,
    user,
    ...(project === undefined ? {} : { project }),
    name: 'Kari sin lønnsavtale.pdf',
    mediaType: 'application/pdf',
    size: 1234,
  });
  const folder = keptFolderOf({ user, id, ...(project === undefined ? {} : { project }) });
  await blobs.put(
    { tenant, path: `${folder}/Kari-sin-lnnsavtale.pdf` },
    new Uint8Array([1]),
    'application/pdf',
  );
  await blobs.put(
    { tenant, path: `${folder}/reading/text.json` },
    new Uint8Array([2]),
    'application/json',
  );
  chunks.add(id);
  const deps: KeptDeleteDeps = {
    store: new Proxy(store, {
      get: (target, property) => {
        if (property === 'remove')
          return async (t: string, d: string) => {
            steps.push(
              `row:${chunks.has(d) ? 'chunks-left' : 'chunks-gone'}:${(await blobs.list(t, `${folder}/`)).length}`,
            );
            await store.remove(t, d);
          };
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    }),
    chunks: {
      remove: async (_t, d) => {
        steps.push(`chunks:${(await blobs.list(tenant, `${folder}/`)).length}`);
        chunks.delete(d);
      },
    },
    blobs: {
      list: (t, p) => blobs.list(t, p),
      deleteFolder: async (t, f) => {
        steps.push(`folder:${chunks.has(id) ? 'chunks-left' : 'chunks-gone'}`);
        return blobs.deleteFolder(t, f);
      },
    },
    audit: {
      deleted: async (entry) => {
        audited.push(entry);
        steps.push(`audit:${(await store.find(tenant, id)) ? 'row-left' : 'row-gone'}`);
      },
    },
  };
  return { store, blobs, chunks, audited, user, id, folder, deps, steps };
};

describe('deleting a kept document', () => {
  it("deletes a kept document's chunks before its files, and its row last", async () => {
    const s = await setup();
    expect(await s.store.markDeleting(tenant, s.user, s.id)).toBe(true);
    expect(await s.store.list(tenant, s.user)).toEqual([]);
    await finishKeptDelete(s.deps, { tenant, document: s.id });
    expect(s.steps).toEqual([
      'chunks:2',
      'folder:chunks-gone',
      'audit:row-left',
      'row:chunks-gone:0',
    ]);
  });

  it('deleting a kept document removes bytes its stopped upload left with no metadata', async () => {
    const s = await setup();
    const root = await mkdtemp(join(tmpdir(), 'kept-delete-'));
    try {
      const disk = new FileSystemBlobStore(root);
      // The upload's bytes landed; the process stopped before their metadata, so nothing lists them.
      const bytes = join(root, tenant, 'data', ...s.folder.split('/'));
      await mkdir(bytes, { recursive: true });
      await writeFile(join(bytes, 'Kari-sin-lnnsavtale.pdf'), new Uint8Array([1]));
      await writeFile(join(bytes, 'Kari-sin-lnnsavtale.pdf.1.2.tmp'), new Uint8Array([1]));
      expect(await disk.list(tenant, `${s.folder}/`)).toEqual([]);
      await s.store.markDeleting(tenant, s.user, s.id);

      await finishKeptDelete(
        { ...s.deps, blobs: disk, now: () => new Date(now.getTime() + keptUploadStoreMs + 1) },
        { tenant, document: s.id },
      );

      expect(await readdir(join(root, tenant), { recursive: true })).not.toContainEqual(
        expect.stringMatching(/Kari/),
      );
      expect(await s.store.find(tenant, s.id)).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('deleting a document removes its chunks and its file', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    await finishKeptDelete(s.deps, { tenant, document: s.id });
    expect(s.chunks.has(s.id)).toBe(false);
    expect(await s.blobs.list(tenant, 'users/')).toEqual([]);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
  });

  it('the audit log records a kept document deleted without its file name', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    await finishKeptDelete(s.deps, { tenant, document: s.id });
    expect(s.audited).toEqual([
      {
        tenant,
        document: s.id,
        scope: `user:${s.user}`,
        mediaType: 'application/pdf',
        size: 1234,
        by: 'user',
      },
    ]);
    expect(JSON.stringify(s.audited)).not.toMatch(/lønn|lnn|Kari/);
  });

  it('a delete stopped halfway is finished by the next try or the nightly retention', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    // The first try stops after the chunks are gone.
    const failing = {
      ...s.deps,
      blobs: { ...s.deps.blobs, deleteFolder: () => Promise.reject(new Error('blob store down')) },
    };
    await expect(finishKeptDelete(failing, { tenant, document: s.id })).rejects.toThrow();
    expect((await s.store.find(tenant, s.id))?.status).toBe('deleting');
    // The nightly run sends the delete again, and the next try finishes it.
    const sent: KeptJob[] = [];
    await purgeKeptDocuments({
      store: s.store,
      blobs: s.blobs,
      tenants: async () => [tenant],
      idleDays: () => 365,
      sendDelete: async (job) => sent.push(job),
      now: () => now,
    });
    expect(sent).toEqual([{ tenant, document: s.id }]);
    await finishKeptDelete(s.deps, sent[0] as KeptJob);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
    expect(await s.blobs.list(tenant, 'users/')).toEqual([]);
  });

  it('writes the audit event before the row goes, so a failed audit write is written on the next try', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    const failing = {
      ...s.deps,
      audit: { deleted: () => Promise.reject(new Error('audit log down')) },
    };
    await expect(finishKeptDelete(failing, { tenant, document: s.id })).rejects.toThrow();
    expect((await s.store.find(tenant, s.id))?.status).toBe('deleting');

    expect(await finishKeptDelete(s.deps, { tenant, document: s.id })).toBe(true);
    expect(s.audited).toHaveLength(1);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
  });

  it('a handler run twice leaves the same result', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    const deleted: boolean[] = [];
    const left = await deliverTwice(
      async (job: KeptJob) => deleted.push(await finishKeptDelete(s.deps, job)),
      { tenant, document: s.id },
      async () => ({ audited: s.audited, files: await s.blobs.list(tenant) }),
    );
    expect(deleted).toEqual([true, false]);
    expect(left.audited).toHaveLength(1);
    expect(left.files).toEqual([]);
  });

  it('never deletes a document that is not marked deleting', async () => {
    const s = await setup();
    expect(await finishKeptDelete(s.deps, { tenant, document: s.id })).toBe(false);
    expect((await s.store.find(tenant, s.id))?.status).toBe('reading');
  });
});

describe('the idle clock', () => {
  it('deletes a kept document not used for uploads.keptIdleDays', async () => {
    const s = await setup();
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const sent: KeptJob[] = [];
    const run = (at: Date, idleDays = 365) =>
      purgeKeptDocuments({
        store: s.store,
        blobs: s.blobs,
        tenants: async () => [tenant],
        idleDays: () => idleDays,
        sendDelete: async (job) => sent.push(job),
        now: () => at,
      });
    expect(await run(later(364))).toEqual({ expired: 0, resent: 0 });
    // Reading it into a turn on day 300 restarts its clock.
    await s.store.touch(tenant, s.user, [s.id], later(300).toISOString());
    expect(await run(later(366))).toEqual({ expired: 0, resent: 0 });
    expect(await run(later(666))).toEqual({ expired: 1, resent: 1 });
    expect(sent).toEqual([{ tenant, document: s.id }]);
    // An organisation with a shorter limit.
    const t = await setup();
    expect(
      (
        await purgeKeptDocuments({
          store: t.store,
          blobs: t.blobs,
          tenants: async () => [tenant],
          idleDays: () => 30,
          sendDelete: async () => undefined,
          now: () => later(31),
        })
      ).expired,
    ).toBe(1);
  });

  it("touches only the user's own documents", async () => {
    const s = await setup();
    const other =
      (await s.store.userOf(
        { tenant, issuer: 'https://ansattporten.no', subject: 'ingrid' },
        true,
      )) ?? '';
    await s.store.touch(tenant, other, [s.id], '2027-06-01T00:00:00.000Z');
    expect((await s.store.find(tenant, s.id))?.lastUsed).toBe(now.toISOString());
  });
});

describe("a project's documents (#1188)", () => {
  const project = 'pRoSjEkT1';

  it('keeps the files of a project whose id starts with - or _ in a folder the blob store takes', async () => {
    const blobs = new InMemoryBlobStore();
    for (const id of ['-starts-with-dash', '_starts_with_underscore']) {
      const folder = keptFolderOf({ user: 'u1', id: randomUUID(), project: id });
      await blobs.put(
        { tenant, path: `${folder}/Budsjett.pdf` },
        new Uint8Array([1]),
        'application/pdf',
      );
      expect(await blobs.list(tenant, `${folder}/`)).toHaveLength(1);
    }
  });

  it('deleting a project document removes its chunks, then its file, then its row', async () => {
    const s = await setup(project);
    expect(s.folder).toBe(`projects/p-${project}/${s.id}`);
    expect(await s.store.markProjectDeleting(tenant, s.user, project)).toEqual([s.id]);
    expect(await s.store.listProject(tenant, s.user, project)).toEqual([]);

    await finishKeptDelete(s.deps, { tenant, document: s.id });

    expect(s.steps).toEqual([
      'chunks:2',
      'folder:chunks-gone',
      'audit:row-left',
      'row:chunks-gone:0',
    ]);
    expect(await s.blobs.list(tenant, `projects/p-${project}/`)).toEqual([]);
    expect(s.audited).toEqual([
      {
        tenant,
        document: s.id,
        scope: `project:${project}`,
        mediaType: 'application/pdf',
        size: 1234,
        by: 'user',
      },
    ]);
    expect(JSON.stringify(s.audited)).not.toMatch(/lønn|lnn|Kari/);
  });

  it('a handler run twice leaves the same result', async () => {
    const s = await setup(project);
    await s.store.markProjectDeleting(tenant, s.user, project);
    expect(await finishKeptDelete(s.deps, { tenant, document: s.id })).toBe(true);
    expect(await finishKeptDelete(s.deps, { tenant, document: s.id })).toBe(false);
    expect(s.audited).toHaveLength(1);
    expect(await s.blobs.list(tenant, `projects/p-${project}/`)).toEqual([]);
  });

  it('a project document unused for 365 days is deleted by the nightly retention', async () => {
    const s = await setup(project);
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const sent: KeptJob[] = [];
    const run = (at: Date) =>
      purgeKeptDocuments({
        store: s.store,
        blobs: s.blobs,
        tenants: async () => [tenant],
        idleDays: () => 365,
        sendDelete: async (job) => sent.push(job),
        now: () => at,
      });

    expect(await run(later(364))).toEqual({ expired: 0, resent: 0 });
    expect(await run(later(366))).toEqual({ expired: 1, resent: 1 });
    expect(sent).toEqual([{ tenant, document: s.id }]);
    await finishKeptDelete(s.deps, sent[0] as KeptJob);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
    expect(await s.blobs.list(tenant, `projects/p-${project}/`)).toEqual([]);
  });

  it('«Dine dokumenter» never lists a project document, and a project lists only its own', async () => {
    const s = await setup(project);
    const own = randomUUID();
    await s.store.add(tenant, {
      id: own,
      user: s.user,
      name: 'Eget notat.txt',
      mediaType: 'text/plain',
      size: 3,
    });

    expect((await s.store.list(tenant, s.user)).map((d) => d.id)).toEqual([own]);
    expect(await s.store.get(tenant, s.user, s.id)).toBeUndefined();
    expect((await s.store.listProject(tenant, s.user, project)).map((d) => d.id)).toEqual([s.id]);
    expect(await s.store.getProject(tenant, s.user, project, own)).toBeUndefined();
    expect(await s.store.listProject(tenant, s.user, 'annet')).toEqual([]);
    expect(await s.store.countProjects(tenant, s.user)).toEqual({ [project]: 1 });
  });

  it('the memory store marks at night the documents of a project that is gone, as Postgres does', async () => {
    const gone = new Set(['borte']);
    const store = new MemoryKeptDocuments(
      () => now,
      async (_tenant, p) => !gone.has(p),
    );
    const user =
      (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
      '';
    const add = async (p?: string) => {
      const id = randomUUID();
      gone.delete('borte');
      await store.add(tenant, {
        id,
        user,
        ...(p === undefined ? {} : { project: p }),
        name: 'Notat.txt',
        mediaType: 'text/plain',
        size: 3,
      });
      gone.add('borte');
      return id;
    };
    const left = await add('borte');
    await add('her');
    await add();

    const marked = await store.markIdleDeleting(
      tenant,
      new Date(now.getTime() - 86_400_000).toISOString(),
    );

    expect(marked).toEqual([left]);
    expect((await store.find(tenant, left))?.deletedBy).toBe('user');
  });
});

describe('an upload that never finished (#1318)', () => {
  const day = 86_400_000;
  const at = (ms: number) => new Date(now.getTime() + ms);
  const nightly = (s: Awaited<ReturnType<typeof setup>>, when: Date, sent: KeptJob[]) =>
    purgeKeptDocuments({
      store: s.store,
      blobs: s.blobs,
      tenants: async () => [tenant],
      idleDays: () => 365,
      sendDelete: async (job) => sent.push(job),
      now: () => when,
    });
  const emptyFolder = async (s: Awaited<ReturnType<typeof setup>>) => {
    for (const blob of await s.blobs.list(tenant, `${s.folder}/`)) await s.blobs.delete(blob);
  };

  it('the nightly job refuses a reading document a day old whose file is there', async () => {
    const s = await setup();
    const sent: KeptJob[] = [];
    await nightly(s, at(day - 1000), sent);
    expect((await s.store.find(tenant, s.id))?.status).toBe('reading');

    await nightly(s, at(day + 1000), sent);

    const found = await s.store.find(tenant, s.id);
    expect(found?.status).toBe('refused');
    expect(found?.reason).toBe('document_conversion_timeout');
    expect(sent).toEqual([]);
    expect(await s.blobs.list(tenant, `${s.folder}/`)).toHaveLength(2);
  });

  it('the nightly job deletes a reading document a day old that has no file', async () => {
    const s = await setup();
    await emptyFolder(s);
    const sent: KeptJob[] = [];
    await nightly(s, at(day - 1000), sent);
    expect(sent).toEqual([]);

    await nightly(s, at(day + 1000), sent);

    expect(sent).toEqual([{ tenant, document: s.id }]);
    expect(await s.store.find(tenant, s.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'retention',
    });
    await finishKeptDelete({ ...s.deps, now: () => at(day + 1000) }, sent[0] as KeptJob);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
    expect(s.audited).toMatchObject([{ document: s.id, by: 'retention' }]);
  });

  it('the delete job tries again while an upload may still store its file', async () => {
    const s = await setup();
    await emptyFolder(s);
    await s.store.markDeleting(tenant, s.user, s.id);

    // The upload's file has not landed yet: the job fails, so the queue tries again.
    await expect(
      finishKeptDelete({ ...s.deps, now: () => at(60_000) }, { tenant, document: s.id }),
    ).rejects.toThrow(KeptFileNotStoredError);
    expect((await s.store.find(tenant, s.id))?.status).toBe('deleting');
    expect(s.audited).toEqual([]);

    await s.blobs.put(
      { tenant, path: `${s.folder}/Budsjett.pdf` },
      new Uint8Array([1]),
      'application/pdf',
    );
    expect(
      await finishKeptDelete({ ...s.deps, now: () => at(120_000) }, { tenant, document: s.id }),
    ).toBe(true);
    expect(await s.blobs.list(tenant, `${s.folder}/`)).toEqual([]);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
  });

  it('a retried delete whose files are already gone finishes without waiting for the nightly run', async () => {
    const s = await setup();
    await s.store.markDeleting(tenant, s.user, s.id);
    // The first try deletes the files, then the audit log is down.
    const audit = s.deps.audit.deleted;
    s.deps.audit.deleted = () => Promise.reject(new Error('audit down'));
    await expect(
      finishKeptDelete({ ...s.deps, now: () => at(60_000) }, { tenant, document: s.id }),
    ).rejects.toThrow('audit down');
    expect(await s.blobs.list(tenant, `${s.folder}/`)).toEqual([]);
    s.deps.audit.deleted = audit;

    // The queue's next try, once no upload can still be storing its file, finishes it.
    expect(
      await finishKeptDelete(
        { ...s.deps, now: () => at(keptUploadStoreMs + 1000) },
        { tenant, document: s.id },
      ),
    ).toBe(true);
    expect(await s.store.find(tenant, s.id)).toBeUndefined();
    expect(s.audited).toMatchObject([{ document: s.id }]);
  });

  it("the delete job's wait for an upload ends within the queue's own tries", () => {
    expect(keptUploadStoreMs).toBeLessThan(
      keptDeleteQueue.retryLimit * (keptDeleteQueue.retryDelaySeconds ?? 0) * 1000,
    );
  });
});

describe('storing an upload (#1318)', () => {
  const pdf = new Uint8Array([1, 2, 3]);
  const start = async () => {
    const store = new MemoryKeptDocuments(() => now);
    const blobs = new InMemoryBlobStore();
    const user =
      (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
      '';
    const id = randomUUID();
    const reads: KeptJob[] = [];
    const deletes: KeptJob[] = [];
    const deps: KeptUploadDeps = {
      store,
      blobs,
      sendRead: async (job) => reads.push(job),
      sendDelete: async (job) => deletes.push(job),
    };
    const send = (d: KeptUploadDeps = deps) =>
      storeKeptUpload(
        d,
        tenant,
        { id, user, name: 'Budsjett.pdf', mediaType: 'application/pdf', size: pdf.length },
        { name: 'Budsjett.pdf', body: pdf, mediaType: 'application/pdf' },
      );
    return {
      store,
      blobs,
      user,
      id,
      reads,
      deletes,
      deps,
      send,
      folder: `${keptFolderOf({ user, id })}/`,
    };
  };

  it('an upload whose file fails marks its row deleting and sends its delete', async () => {
    const u = await start();
    await expect(
      u.send({
        ...u.deps,
        blobs: {
          ...u.blobs,
          put: () => Promise.reject(new Error('blob store down')),
          delete: (k) => u.blobs.delete(k),
        },
      }),
    ).rejects.toThrow('blob store down');
    expect((await u.store.find(tenant, u.id))?.status).toBe('deleting');
    expect(u.deletes).toEqual([{ tenant, document: u.id }]);
    expect(u.reads).toEqual([]);
  });

  it('an upload whose row is gone when it reads it again deletes its file', async () => {
    const u = await start();
    const result = await u.send({
      ...u.deps,
      store: {
        ...u.deps.store,
        add: (t, d) => u.store.add(t, d),
        markDeleting: (t, us, d) => u.store.markDeleting(t, us, d),
        find: async () => undefined,
      },
    });
    expect(result).toEqual({ gone: true });
    expect(await u.blobs.list(tenant, u.folder)).toEqual([]);
    expect(u.reads).toEqual([]);
  });
});

describe('kept documents still reading, in memory (#1318)', () => {
  it('lists only kept documents still reading from before the cutoff', async () => {
    let at = now;
    const store = new MemoryKeptDocuments(() => at);
    const user =
      (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
      '';
    const add = () =>
      store.add(tenant, {
        id: randomUUID(),
        user,
        name: 'a.pdf',
        mediaType: 'application/pdf',
        size: 1,
      });
    const old = await add();
    const ready = await add();
    await store.settle(tenant, ready.id, { status: 'ready' });
    const file = await store.addConversationFile(tenant, {
      id: randomUUID(),
      conversation: 'samtale',
      folder: 'run-documents/x/conversations/c-samtale/u1',
      name: 'a.pdf',
      mediaType: 'application/pdf',
      size: 1,
    });
    at = new Date(now.getTime() + 60_000);
    const young = await add();
    const cutoff = new Date(now.getTime() + 1000).toISOString();

    expect((await store.staleReading(tenant, cutoff)).map((d) => d.id)).toEqual([old.id]);
    expect(await store.markAbandonedDeleting(tenant, file.id)).toBe(false);
    expect(await store.markAbandonedDeleting(tenant, ready.id)).toBe(false);
    expect(await store.markAbandonedDeleting(tenant, old.id)).toBe(true);
    expect(await store.find(tenant, old.id)).toMatchObject({
      status: 'deleting',
      deletedBy: 'retention',
    });
    expect((await store.find(tenant, young.id))?.status).toBe('reading');
  });
});
