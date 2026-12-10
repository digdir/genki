import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import {
  apiKeyDigest,
  createAuthenticator,
  InMemoryApiKeys,
  type StoredApiKey,
} from '@genai/identity';
import { envSecrets } from '@genai/kernel';
import { fakeHttp, type FakeReply, type FakeServer } from '@genai/port-model/testing';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import { callerFrom, createPlatform } from './composition.js';
import { digdir, files, klarsprak } from './testkit.js';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const reply = (content: string): FakeReply => ({
  status: 200,
  json: {
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'gpt-test',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  },
});

const boot = async (answer: (call: number) => FakeReply | Promise<FakeReply>) => {
  const model = await fakeHttp((_body, call) => answer(call));
  servers.push(model);
  const keys = new InMemoryApiKeys();
  const frontend: StoredApiKey = {
    id: 'frontend',
    name: 'frontend',
    digest: apiKeyDigest('gp_frontend'),
    tenant: digdir,
    scopes: ['query'],
    datasets: [],
    agents: [],
    service: 'klarsprak',
  };
  keys.add(frontend);
  const authenticator = createAuthenticator({ apiKeys: keys });
  const settings = new SettingsRegistry(platformSettings);
  const platform = await createPlatform({
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: model.url,
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [{ id: 'fake/gpt', endpoint: 'fake', deployment: 'gpt', residency: 'norway' }],
      },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    settings,
    prices: {},
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => new InMemoryDefinitionStore(p),
    policy: { decide: async () => ({ allow: true }) },
    authenticate: async (request) => {
      const found = await authenticator.authenticate(request);
      return found && callerFrom(found);
    },
  });
  const definition = klarsprak({ id: 'klarsprak' });
  await platform.definitions.publish(
    {
      ...definition,
      spec: { ...definition.spec, model: { primary: 'fake/gpt', residency: 'norway' } },
    },
    'test',
    'test',
    files,
  );
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings,
    extensions: platform.extensions,
  });
  const app = createApp('test', {
    platform: {
      store: platform.definitions,
      plugins: platform.plugins,
      settings,
      admin,
      auth: { authenticate: async () => undefined },
      tenantGate: platform.tenantGate,
    },
  });
  platform.mount(app, admin);
  const send = (path: string, body?: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: {
        'x-api-key': 'gp_frontend',
        'x-user-id': 'ola',
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const ask = (content: string, conversation?: string) =>
    send('/v1/chat/completions', {
      model: 'klarsprak__default',
      messages: [{ role: 'user', content }],
      stream: true,
      ...(conversation ? { conversation_id: conversation } : { genai_conversation: true }),
    });
  const sentToModel = (call: number) => JSON.stringify(model.seen[call - 1]?.body.messages ?? []);
  const read = (path: string, credential: Record<string, string>) =>
    app.request(path, { headers: { ...credential, 'x-user-id': 'ola' } });
  return { ask, send, sentToModel, read };
};

describe('thread conformance', () => {
  it('after Stop, the next turn in the thread neither answers nor sees the stopped question', async () => {
    let called: () => void = () => undefined;
    let release: (r: FakeReply) => void = () => undefined;
    const held = new Promise<void>((resolve) => (called = resolve));
    const later = new Promise<FakeReply>((resolve) => (release = resolve));
    const { ask, send, sentToModel } = await boot((call) => {
      if (call === 1) return reply('Første svar.');
      if (call === 2) {
        called();
        return later;
      }
      return reply('Oppfølging.');
    });

    const first = await ask('Hva er klart språk?');
    const id = first.headers.get('genai-conversation') ?? '';
    await first.text();
    const stopped = await ask('Skriv om hele stortingsmeldingen.', id);
    await held;
    await send(`/v1/tasks/${stopped.headers.get('genai-task')}/cancel`);
    release(reply('For sent.'));
    await stopped.text();
    const next = await ask('Oppsummer det.', id);
    await next.text();

    expect(sentToModel(3)).toContain('Hva er klart språk?');
    expect(sentToModel(3)).toContain('Første svar.');
    expect(sentToModel(3)).toContain('Oppsummer det.');
    expect(sentToModel(3)).not.toContain('stortingsmeldingen');
  });
});

describe('a frontend key names its end user the same way under either header', () => {
  it('a bound key as Bearer with X-User-Id reads the same threads and projects as under X-API-Key', async () => {
    const { ask, read } = await boot(() => reply('Svar.'));
    await (await ask('Hva er klart språk?')).text();

    for (const path of ['/api/conversations', '/api/projects']) {
      const bearer = await read(path, { authorization: 'Bearer gp_frontend' });
      const header = await read(path, { 'x-api-key': 'gp_frontend' });
      expect([bearer.status, header.status]).toEqual([200, 200]);
      expect(await bearer.json()).toEqual(await header.json());
    }
  });
});
