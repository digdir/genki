import { describe, expect, it } from 'vitest';
import { textPart, type CapabilityDescriptor, type Principal } from '@genai/contracts';
import {
  createKernel,
  InMemoryEventLog,
  InMemoryTaskStore,
  mediaPart,
  mediaRefKind,
  type MediaRef,
  type Strategy,
} from '@genai/kernel';
import { createOpenAiAdapter, type CapabilityResolver } from './index.js';

const TENANT = '991825827';
const OTHER = '889640782';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };

const ref = (tenant: string, path: string): MediaRef => ({
  kind: mediaRefKind,
  mediaType: 'image/png',
  bytes: 3,
  sha256: '0'.repeat(64),
  tenant,
  path,
});

const descriptor: CapabilityDescriptor = {
  id: 'figur',
  version: '1',
  tenant: TENANT,
  availableTo: '*',
  title: 'figur',
  description: 'figur',
  input: { type: 'object', properties: { query: { type: 'string' } } },
  interaction: ['unary'],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
};

const strategy: Strategy = {
  id: 'figur',
  version: '1',
  requires: { kernel: 1, ports: [], features: [] },
  run: async function* () {
    yield {
      type: 'kernel.result',
      data: [
        textPart('Her er figuren.'),
        mediaPart(ref(TENANT, 'runs/egen/own')),
        mediaPart(ref(OTHER, 'runs/annen/other')),
      ],
    };
  },
};

const resolver: CapabilityResolver = {
  list: async () => [],
  resolve: async (_principal, name) => ({
    ok: true,
    entry: { id: name, capability: name, agentId: 'figur' },
  }),
};

describe('the media route', () => {
  it('serves no media from another tenant named in a step output', async () => {
    const kernel = createKernel({
      strategies: [strategy],
      capabilities: [
        { descriptor, strategy: { id: 'figur', version: '1' }, config: {}, grants: [] },
      ],
      ports: {},
      policy: { decide: async () => ({ allow: true }) },
      tasks: new InMemoryTaskStore(),
      log: new InMemoryEventLog(),
    });
    const blobs = new Map([
      [`${TENANT}/runs/egen/own`, new Uint8Array([1, 2, 3])],
      [`${OTHER}/runs/annen/other`, new Uint8Array([4, 5, 6])],
    ]);
    const app = createOpenAiAdapter({
      kernel,
      resolver,
      auth: { authenticate: async () => kari },
      media: {
        get: async (tenant, path) => {
          const body = blobs.get(`${tenant}/${path}`);
          return body && { body, contentType: 'image/png' };
        },
      },
    });
    const run = await kernel.invoke(
      kari,
      'figur',
      { data: { query: 'figur' } },
      { entryPoint: 'openai' },
    );
    await run.result;
    const fetch = (id: string) =>
      app.request(`/v1/tasks/${run.task}/media/${id}`, {
        headers: { authorization: 'Bearer kari' },
      });

    const own = await fetch('own');
    const other = await fetch('other');

    expect(own.status).toBe(200);
    expect([...new Uint8Array(await own.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(other.status).toBe(404);
    expect([...new Uint8Array(await other.arrayBuffer())]).not.toEqual([4, 5, 6]);
  });
});

describe('who may fetch an answer’s media', () => {
  const ola: Principal = { ...kari, subject: 'ola' };
  const setup = () => {
    const kernel = createKernel({
      strategies: [strategy],
      capabilities: [
        { descriptor, strategy: { id: 'figur', version: '1' }, config: {}, grants: [] },
      ],
      ports: {},
      policy: { decide: async () => ({ allow: true }) },
      tasks: new InMemoryTaskStore(),
      log: new InMemoryEventLog(),
    });
    const people: Record<string, Principal> = { kari, ola };
    const threads = new Map([['c1', 'a']]);
    const app = createOpenAiAdapter({
      kernel,
      resolver,
      auth: {
        authenticate: async (request) =>
          people[request.headers.get('authorization')?.slice('Bearer '.length) ?? ''],
      },
      conversations: {
        open: async () => ({ ok: false, code: 'conversation_not_found', message: 'no' }),
        append: async () => undefined,
        owns: async (request, id) => threads.get(id) === request.headers.get('x-user-id'),
      },
      media: {
        get: async () => ({ body: new Uint8Array([1, 2, 3]), contentType: 'image/png' }),
      },
    });
    const started = async (options: { entryPoint?: string; thread?: string }) => {
      const run = await kernel.invoke(kari, 'figur', { data: { query: 'figur' } }, options);
      await run.result;
      return run.task;
    };
    const fetch = (task: string, who = 'kari', user?: string) =>
      app.request(`/v1/tasks/${task}/media/own`, {
        headers: { authorization: `Bearer ${who}`, ...(user ? { 'x-user-id': user } : {}) },
      });
    return { started, fetch };
  };

  it('serves it to the caller that asked, in its own conversation', async () => {
    const { started, fetch } = setup();
    const task = await started({ entryPoint: 'openai', thread: 'c1' });
    expect((await fetch(task, 'kari', 'a')).status).toBe(200);
  });

  it('answers 404 to another user on the same app key, in a conversation or without one', async () => {
    const { started, fetch } = setup();
    const inThread = await started({ entryPoint: 'openai', thread: 'c1' });
    const alone = await started({ entryPoint: 'openai' });
    expect((await fetch(inThread, 'kari', 'b')).status).toBe(404);
    expect((await fetch(alone, 'kari', 'b')).status).toBe(404);
  });

  it('serves a run without a conversation to its key when no end user is named', async () => {
    const { started, fetch } = setup();
    const alone = await started({ entryPoint: 'openai' });
    expect((await fetch(alone)).status).toBe(200);
  });

  it('answers 404 to another caller, and for a run not started through /v1', async () => {
    const { started, fetch } = setup();
    const own = await started({ entryPoint: 'openai' });
    const mcp = await started({ entryPoint: 'mcp' });
    expect((await fetch(own, 'ola')).status).toBe(404);
    expect((await fetch(mcp)).status).toBe(404);
  });
});
