import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import {
  createGate,
  shape,
  type GatePayload,
  type GateRecord,
  type GateTarget,
  type MediaRef,
  type PortContext,
} from '@genai/kernel';
import { InMemoryBlobStore, type BlobKey, type BlobStore } from '@genai/port-blob';
import { blobMediaInput, blobMediaReader, mediaFolder } from './media-output.js';

const tenant = '999888777';
const ola: Principal = { kind: 'employee', issuer: 'test', subject: 'ola', tenant };
const letter = new TextEncoder().encode('Fristen er 1. mars.');

const ctxOf = (audit: GateRecord[] = []): PortContext => ({
  tenant,
  principal: ola,
  task: 't1',
  signal: new AbortController().signal,
  meter: async () => {},
  audit: async (record) => {
    audit.push(record);
  },
});

const stored = async (path: string) => {
  const blobs = new InMemoryBlobStore();
  const info = await blobs.put({ tenant, path }, letter, 'text/plain');
  const ref: MediaRef = {
    kind: 'media',
    mediaType: 'text/plain',
    bytes: info.size,
    sha256: info.sha256,
    tenant,
    path,
  };
  return { blobs, ref };
};

/** A store that finds a path the way an SMB share does: any letter case, trailing dots dropped. */
const smbShare = (blobs: BlobStore): BlobStore => {
  const fold = (key: BlobKey) => ({
    ...key,
    path: key.path
      .split('/')
      .map((s) => s.toLowerCase().replace(/\.+$/, ''))
      .join('/'),
  });
  return {
    put: (key, body, type) => blobs.put(key, body, type),
    get: (key) => blobs.get(fold(key)),
    head: (key) => blobs.head(fold(key)),
    list: (t, prefix) => blobs.list(t, prefix),
    delete: (key) => blobs.delete(fold(key)),
    deleteFolder: (t, folder) => blobs.deleteFolder(t, folder),
  };
};

const kept = [
  'users/kari/dokumenter/brev.txt',
  'projects/p-1/dokumenter/brev.txt',
  'runs/../users/kari/dokumenter/brev.txt',
];

describe("a run's media reader", () => {
  it('reads media the run kept and files sent with a question', async () => {
    for (const path of [`${mediaFolder('t1')}/m1`, 'run-documents/c/u1/brev.txt']) {
      const { blobs, ref } = await stored(path);
      expect(await blobMediaInput(blobs).read(ctxOf(), ref)).toEqual(letter);
    }
  });

  it('never reads a media reference under users/ or projects/', async () => {
    for (const path of kept.slice(0, 2)) {
      const { blobs, ref } = await stored(path);
      expect(await blobMediaInput(blobs).read(ctxOf(), ref)).toBeUndefined();
    }
    const { blobs, ref } = await stored('runs/t1/brev.txt');
    expect(
      await blobMediaInput(blobs).read(ctxOf(), { ...ref, path: kept[2] ?? '' }),
    ).toBeUndefined();
  });

  it('never reads a personal folder through another letter case or a trailing dot', async () => {
    // Azure Files over SMB, where the deployed blobs live, finds `Users.` and `users` alike.
    const { blobs, ref } = await stored('users/kari/dokumenter/brev.txt');
    const share = smbShare(blobs);
    for (const path of [
      'Users/kari/dokumenter/brev.txt',
      'USERS/kari/dokumenter/brev.txt',
      'users./kari/dokumenter/brev.txt',
    ]) {
      expect(await share.get({ tenant, path })).toBeDefined();
      expect(await blobMediaInput(share).read(ctxOf(), { ...ref, path })).toBeUndefined();
      expect(await blobMediaReader(share)({ ...ref, path })).toBeUndefined();
    }
    const project = await stored('projects/p-1/dokumenter/brev.txt');
    expect(
      await blobMediaInput(smbShare(project.blobs)).read(ctxOf(), {
        ...project.ref,
        path: 'PROJECTS/p-1/dokumenter/brev.txt',
      }),
    ).toBeUndefined();
  });

  it('refuses a media reference whose sha256 differs from the stored file', async () => {
    const { blobs, ref } = await stored(`${mediaFolder('t1')}/m1`);
    expect(
      await blobMediaInput(blobs).read(ctxOf(), { ...ref, sha256: 'a'.repeat(64) }),
    ).toBeUndefined();
  });

  it("a refused media reference's error never names its path", async () => {
    const target: GateTarget = {
      port: 'described',
      operation: 'describe-text',
      model: { kind: 'model', id: 'lab/small' },
      endpoint: 'lab',
      residency: 'norway',
      admission: 'open',
      synthetic: true,
    };
    const payload: GatePayload<unknown> = {
      shape: {
        request: shape.object({ document: shape.media('text/plain') }),
        result: shape.object({}),
      },
      usage: () => ({ requests: 1 }),
    };
    for (const path of kept) {
      const { blobs, ref } = await stored('runs/t1/brev.txt');
      const audit: GateRecord[] = [];
      const gate = createGate({ mediaInput: blobMediaInput(blobs) });
      const sent: unknown[] = [];
      const error = await gate
        .call(ctxOf(audit), target, payload, { document: { ...ref, path } }, async (r) => {
          sent.push(r);
          return {};
        })
        .catch((e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect(sent).toEqual([]);
      expect((error as Error).message).not.toMatch(/users\/kari|projects\/p-1/);
      expect(JSON.stringify(audit)).not.toMatch(/users\/kari|projects\/p-1/);
    }
  });
});

describe('the media download', () => {
  it('the media download never serves a file under users/ or projects/, or one whose sha256 differs', async () => {
    for (const path of kept.slice(0, 2)) {
      const { blobs, ref } = await stored(path);
      expect(await blobMediaReader(blobs)(ref)).toBeUndefined();
    }
    const { blobs, ref } = await stored(`${mediaFolder('t1')}/m1`);
    expect((await blobMediaReader(blobs)(ref))?.body).toEqual(letter);
    expect(await blobMediaReader(blobs)({ ...ref, sha256: 'a'.repeat(64) })).toBeUndefined();
  });
});
