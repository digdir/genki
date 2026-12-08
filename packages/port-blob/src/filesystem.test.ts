import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSystemBlobStore } from './filesystem.js';

/** The fs call that throws, as a stop there would: `writeFile` or `rename`, counted from 1. */
const stop = vi.hoisted(() => ({ at: undefined as { call: string; nth: number } | undefined }));

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const counts = new Map<string, number>();
  const stoppable =
    <A extends unknown[], R>(call: string, run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      const nth = (counts.get(call) ?? 0) + 1;
      counts.set(call, nth);
      if (stop.at?.call === call && stop.at.nth === nth) throw new Error(`stopped at ${call}`);
      return run(...args);
    };
  return {
    ...fs,
    writeFile: stoppable('writeFile', fs.writeFile),
    rename: stoppable('rename', fs.rename),
    __reset: () => counts.clear(),
  };
});

const tenant = '991825827';
const other = '889640782';
const body = new TextEncoder().encode('Søknad om tilskudd');
let root: string;

const filesUnder = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'blob-fs-'));
  stop.at = undefined;
  ((await import('node:fs/promises')) as unknown as { __reset: () => void }).__reset();
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe('FileSystemBlobStore.deleteFolder', () => {
  it('a put stopped between its two writes leaves nothing a folder delete misses', async () => {
    const store = new FileSystemBlobStore(root);
    // The bytes land; the metadata's write is where the process stops.
    stop.at = { call: 'writeFile', nth: 2 };
    await expect(
      store.put({ tenant, path: 'mappe/dok-1/notat.pdf' }, body, 'application/pdf'),
    ).rejects.toThrow('stopped');
    expect(await store.list(tenant, 'mappe/dok-1/')).toEqual([]);
    expect(await filesUnder(root)).not.toEqual([]);

    await store.deleteFolder(tenant, 'mappe/dok-1/');

    expect(await filesUnder(join(root, tenant))).toEqual([]);
  });

  it('a folder delete removes a temporary file left by a stopped put', async () => {
    const store = new FileSystemBlobStore(root);
    // The bytes are written to their temporary file; the rename is where the process stops.
    stop.at = { call: 'rename', nth: 1 };
    await expect(
      store.put({ tenant, path: 'mappe/dok-1/notat.pdf' }, body, 'application/pdf'),
    ).rejects.toThrow('stopped');
    expect((await filesUnder(root)).some((f) => f.endsWith('.tmp'))).toBe(true);

    await store.deleteFolder(tenant, 'mappe/dok-1/');

    expect(await filesUnder(join(root, tenant))).toEqual([]);
  });

  it.each([
    ['the bytes in their temporary file', { call: 'rename', nth: 1 }],
    ['the bytes in place', { call: 'writeFile', nth: 2 }],
    ['the metadata in its temporary file', { call: 'rename', nth: 2 }],
    ['the metadata in place', undefined],
  ])(
    'a put stopped at each of its four steps leaves nothing on disk after a folder delete: %s',
    async (_step, at) => {
      const store = new FileSystemBlobStore(root);
      stop.at = at;
      await store
        .put({ tenant, path: 'mappe/dok-1/notat.pdf' }, body, 'application/pdf')
        .catch(() => undefined);
      expect(await filesUnder(root)).not.toEqual([]);

      await store.deleteFolder(tenant, 'mappe/dok-1/');

      expect(await filesUnder(join(root, tenant))).toEqual([]);
    },
  );

  it('a folder delete removes only that folder, not a sibling with the same prefix', async () => {
    const store = new FileSystemBlobStore(root);
    await store.put({ tenant, path: 'mappe/dok-1/a.txt' }, body, 'text/plain');
    await store.put({ tenant, path: 'mappe/dok-10/b.txt' }, body, 'text/plain');
    await store.put({ tenant, path: 'mappe/c.txt' }, body, 'text/plain');

    await store.deleteFolder(tenant, 'mappe/dok-1/');

    expect((await store.list(tenant)).map((b) => b.path)).toEqual([
      'mappe/c.txt',
      'mappe/dok-10/b.txt',
    ]);
  });

  it("a folder delete in one tenant leaves another tenant's folder", async () => {
    const store = new FileSystemBlobStore(root);
    await store.put({ tenant, path: 'mappe/dok-1/a.txt' }, body, 'text/plain');
    await store.put({ tenant: other, path: 'mappe/dok-1/a.txt' }, body, 'text/plain');

    await store.deleteFolder(tenant, 'mappe/dok-1/');

    expect(await store.list(tenant)).toEqual([]);
    expect((await store.list(other)).map((b) => b.path)).toEqual(['mappe/dok-1/a.txt']);
  });

  it('a folder delete that meets a file written into it meanwhile tries again and removes it', async () => {
    const store = new FileSystemBlobStore(root);
    for (let round = 0; round < 10; round += 1) {
      const folder = `mappe/dok-${round}`;
      for (let i = 0; i < 20; i += 1)
        await store.put({ tenant, path: `${folder}/del-${i}/a.txt` }, body, 'text/plain');
      // A reading's files, landing in the folder for a moment while it is removed.
      const until = Date.now() + 30;
      const writer = (async () => {
        for (let i = 0; Date.now() < until; i += 1) {
          const dir = join(root, tenant, 'data', folder, `lesing-${i}`);
          await mkdir(dir, { recursive: true }).catch(() => undefined);
          await writeFile(join(dir, 'b.txt'), body).catch(() => undefined);
        }
      })();
      await expect(store.deleteFolder(tenant, `${folder}/`)).resolves.toBeUndefined();
      await writer;
      await store.deleteFolder(tenant, `${folder}/`);
      expect(await filesUnder(join(root, tenant, 'data', folder))).toEqual([]);
      expect(await filesUnder(join(root, tenant, 'meta', folder))).toEqual([]);
    }
  });

  it('a folder delete refuses the root and a path outside the tenant', async () => {
    const store = new FileSystemBlobStore(root);
    for (const folder of ['', '/', 'mappe', '../ut/', 'a/../../b/'])
      await expect(store.deleteFolder(tenant, folder)).rejects.toMatchObject({ code: 'bad_key' });
    await expect(store.deleteFolder('ikke-et-orgnr', 'mappe/')).rejects.toMatchObject({
      code: 'bad_key',
    });
  });
});
