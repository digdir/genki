import type { Principal } from '@genai/contracts';
import { MemoryKeptDocuments } from '@genai/jobs';
import { InMemoryBlobStore } from '@genai/port-blob';
import { describe, expect, it } from 'vitest';
import { bootPlatform, digdir, files, principals, testService } from './testkit.js';

const shown = {
  layout: {
    version: 1,
    zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
  },
};

const interfaceOf = async (kept: boolean | undefined, wired = true, projectDocuments?: boolean) => {
  const { app, platform } = await bootPlatform({
    people: { kari: principals.kari as Principal },
    policy: () => ({ decide: async () => ({ allow: true }) }),
    blobStore: new InMemoryBlobStore(),
    ...(wired
      ? {
          kept: {
            store: new MemoryKeptDocuments(),
            sendRead: async () => undefined,
            sendDelete: async () => undefined,
          },
        }
      : {}),
  });
  const d = testService('klarsprak', digdir);
  const published = await platform.definitions.publish(
    {
      ...d,
      spec: {
        ...d.spec,
        interface: shown,
        ...(kept === undefined
          ? {}
          : {
              uploads: { kept, ...(projectDocuments === undefined ? {} : { projectDocuments }) },
            }),
      },
    },
    'test',
    'test',
    files,
  );
  expect(published.ok).toBe(true);
  const res = await app.request('/v1/models/klarsprak__default/interface', {
    headers: { authorization: 'Bearer kari' },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    ownDocuments?: { maxBytes: number };
    projectDocuments?: { maxBytes: number };
  };
};

describe("the interface tells the hosted assistant where a project's documents are on (#1188)", () => {
  it("a service with uploads.kept shows «Egne dokumenter» with the intake's limit", async () => {
    expect((await interfaceOf(true)).ownDocuments).toEqual({ maxBytes: 10 * 1024 * 1024 });
  });

  it('a service without uploads.kept, or an environment without kept documents, shows none', async () => {
    expect((await interfaceOf(false)).ownDocuments).toBeUndefined();
    expect((await interfaceOf(undefined)).ownDocuments).toBeUndefined();
    expect((await interfaceOf(true, false)).ownDocuments).toBeUndefined();
  });

  it('the host view offers own documents only with uploads.kept on', async () => {
    const shown = await interfaceOf(false, true, true);
    expect(shown.ownDocuments).toBeUndefined();
    expect((await interfaceOf(true, true, false)).ownDocuments).toEqual({
      maxBytes: 10 * 1024 * 1024,
    });
  });

  it('the host view offers project documents with kept off', async () => {
    expect((await interfaceOf(false, true, true)).projectDocuments).toEqual({
      maxBytes: 10 * 1024 * 1024,
    });
    expect((await interfaceOf(true, true, false)).projectDocuments).toBeUndefined();
    // A definition from before the field follows uploads.kept.
    expect((await interfaceOf(true)).projectDocuments).toEqual({ maxBytes: 10 * 1024 * 1024 });
    expect((await interfaceOf(true, false, true)).projectDocuments).toBeUndefined();
  });
});
