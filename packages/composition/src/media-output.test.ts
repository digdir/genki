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
import { InMemoryBlobStore } from '@genai/port-blob';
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
