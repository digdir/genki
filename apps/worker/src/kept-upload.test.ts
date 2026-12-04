import { randomBytes, randomUUID } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  finishKeptDelete,
  KeptFileNotStoredError,
  keptFolderOf,
  purgeKeptDocuments,
  storeKeptUpload,
  type KeptJob,
  type KeptUploadDeps,
} from '@genai/jobs';
import { InMemoryBlobStore } from '@genai/port-blob';
import { createPostgresStores, LocalKeyWrapper } from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';

/**
 * An upload to «Dine dokumenter» against the real Postgres store and the blob fake, stopped at each
 * step as a deploy or a crash stops the API (#1318): every stop ends, after the jobs, with the whole
 * document or nothing of it.
 */

const tenant = '991825827';
const issuer = 'https://test.ansattporten.no';
const day = 86_400_000;
const pdf = new TextEncoder().encode('%PDF-1.7 budsjett');

let container: StartedPostgreSqlContainer;
let stores: Awaited<ReturnType<typeof createPostgresStores>>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  stores = await createPostgresStores(
    { connectionString: container.getConnectionUri() },
    new LocalKeyWrapper(randomBytes(32)),
  );
}, 120_000);

afterAll(async () => {
  await stores?.close();
  await stores?.runtimePool.end();
  await stores?.pool.end();
  await stopPostgres(container);
});

class Stopped extends Error {}

type Step = 'row' | 'file' | 'reread' | 'job';

/**
 * The upload's deps, as an API process that stops right after `stop`: that call goes through, and
 * every later call of the upload, its clean-up too, finds the process gone.
 */
const upload = async (
  options: { stop?: Step; whileStoring?: (id: string, user: string) => Promise<void> } = {},
) => {
  const store = stores.keptDocuments;
  const blobs = new InMemoryBlobStore();
  const user = (await store.userOf({ tenant, issuer, subject: randomUUID() }, true)) ?? '';
  const id = randomUUID();
  const reads: KeptJob[] = [];
  const deletes: KeptJob[] = [];
  let stopped = false;
  const step =
    <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (stopped) throw new Stopped();
      const result = await call(...args);
      if (name === options.stop) stopped = true;
      return result;
    };
  const deps: KeptUploadDeps = {
    store: {
      add: step('row', (t, d) => store.add(t, d)),
      find: step('reread', (t, d) => store.find(t, d)),
      markDeleting: step('mark', (t, u, d) => store.markDeleting(t, u, d)),
    },
    blobs: {
      put: step('file', async (key, body, type) => {
        await options.whileStoring?.(id, user);
        return blobs.put(key, body, type);
      }),
      delete: step('cleanup', (key) => blobs.delete(key)),
    },
    sendRead: step('job', async (job) => reads.push(job)),
    sendDelete: step('delete', async (job) => deletes.push(job)),
  };
  const folder = `${keptFolderOf({ user, id })}/`;
  const result = await storeKeptUpload(
    deps,
    tenant,
    { id, user, name: 'Budsjett 2027 Kari.pdf', mediaType: 'application/pdf', size: pdf.length },
    { name: 'Budsjett-2027-Kari.pdf', body: pdf, mediaType: 'application/pdf' },
  ).catch((error: unknown) => {
    if (error instanceof Stopped) return 'stopped' as const;
    throw error;
  });
  const deleteDeps = {
    store,
    blobs,
    chunks: { remove: async () => undefined },
    audit: { deleted: async () => undefined },
  };
  return {
    id,
    user,
    blobs,
    reads,
    deletes,
    result,
    deleteDeps,
    files: () => blobs.list(tenant, folder),
    row: () => store.find(tenant, id),
    /** The worker's delete jobs, as the queue runs them. */
    runDeletes: async (jobs: KeptJob[]) => {
      for (const job of jobs.splice(0)) await finishKeptDelete(deleteDeps, job);
    },
    /** The nightly job, `after` ms from now, then the deletes it sent. */
    nightly: async (after: number) => {
      const sent: KeptJob[] = [];
      await purgeKeptDocuments({
        store,
        blobs,
        tenants: async () => [tenant],
        idleDays: () => 365,
        sendDelete: async (job) => sent.push(job),
        now: () => new Date(Date.now() + after),
      });
      for (const job of sent)
        await finishKeptDelete({ ...deleteDeps, now: () => new Date(Date.now() + after) }, job);
    },
  };
};

describe('an upload stopped halfway (#1318)', () => {
  it('an upload that stops after its file leaves a row that a job finishes', async () => {
    const u = await upload({ stop: 'file' });
    expect(u.result).toBe('stopped');
    expect((await u.row())?.status).toBe('reading');
    expect(await u.files()).toHaveLength(1);

    await u.nightly(day + 60_000);

    expect(await u.row()).toMatchObject({
      status: 'refused',
      reason: 'document_conversion_timeout',
    });
    expect(await u.files()).toHaveLength(1);
  });

  it('the nightly job deletes the file of an upload that never finished', async () => {
    // The person deletes the document in another tab while its file is stored; the delete job runs
    // before the file lands, and the API stops before it reads the row again.
    const u = await upload({
      stop: 'file',
      whileStoring: async (id, user) => {
        await stores.keptDocuments.markDeleting(tenant, user, id);
        await expect(
          finishKeptDelete(
            {
              store: stores.keptDocuments,
              blobs: new InMemoryBlobStore(),
              chunks: { remove: async () => undefined },
              audit: { deleted: async () => undefined },
            },
            { tenant, document: id },
          ),
        ).rejects.toThrow(KeptFileNotStoredError);
      },
    });
    expect(u.result).toBe('stopped');
    expect(await u.files()).toHaveLength(1);

    await u.nightly(60 * 60_000);

    expect(await u.files()).toEqual([]);
    expect(await u.row()).toBeUndefined();
  });

  it('a delete while an upload stores its file leaves neither file nor row', async () => {
    const blobs = new InMemoryBlobStore();
    const u = await upload({
      whileStoring: async (id, user) => {
        await stores.keptDocuments.markDeleting(tenant, user, id);
        // The delete job runs before the file lands: it fails, and keeps the row.
        await expect(
          finishKeptDelete(
            {
              store: stores.keptDocuments,
              blobs,
              chunks: { remove: async () => undefined },
              audit: { deleted: async () => undefined },
            },
            { tenant, document: id },
          ),
        ).rejects.toThrow(KeptFileNotStoredError);
      },
    });
    expect(u.result).toEqual({ gone: true });
    expect(u.reads).toEqual([]);
    expect((await u.row())?.status).toBe('deleting');
    expect(await u.files()).toHaveLength(1);

    // The delete the upload sent again finds the file.
    await u.runDeletes(u.deletes);

    expect(await u.files()).toEqual([]);
    expect(await u.row()).toBeUndefined();
  });

  it.each<[Step | 'nothing', 'ready' | 'refused' | 'nothing']>([
    ['row', 'nothing'],
    ['file', 'refused'],
    ['reread', 'refused'],
    ['job', 'ready'],
    ['nothing', 'ready'],
  ])(
    'an upload stopped after its %s ends with the whole document or nothing of it, after the nightly job',
    async (stop, end) => {
      const u = await upload(stop === 'nothing' ? {} : { stop });
      // The read jobs it sent run: the worker reads the document.
      for (const job of u.reads)
        await stores.keptDocuments.settle(tenant, job.document, { status: 'ready' });

      await u.nightly(day + 60_000);

      const row = await u.row();
      const files = await u.files();
      // Whole is a row its owner sees finished, ready or refused, with its file.
      const whole =
        row !== undefined &&
        (row.status === 'ready' || row.status === 'refused') &&
        files.length === 1;
      const nothing = row === undefined && files.length === 0;
      expect(whole || nothing, `row ${row?.status ?? 'none'}, ${files.length} files`).toBe(true);
      expect(row?.status ?? 'nothing').toBe(end);
    },
  );
});
