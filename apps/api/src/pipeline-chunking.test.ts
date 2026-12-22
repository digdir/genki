import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { envSecrets } from '@genai/kernel';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import { localeMiddleware } from './i18n/index.js';
import { InMemoryIngestionBackend, type JobRunStore } from './ingestion.js';

const digdir = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir };

const boot = async (ingestion = new InMemoryIngestionBackend()) => {
  const platform = await createPlatform({
    catalogs: {
      models: { endpoints: {}, models: [] },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({}),
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    configurables: {
      store: new InMemoryConfigEntryStore(),
      scheduleIntervalMs: 0,
      ingestion,
      jobRuns: {
        runsAsJobs: (dataset) => dataset === `${digdir}/kunnskap`,
        runs: {} as unknown as JobRunStore,
      },
    },
    authenticate: async (request) =>
      request.headers.get('authorization') === 'Bearer kari' ? { principal: kari } : undefined,
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  // As in app.ts: answers in the language the request names.
  app.use('*', localeMiddleware);
  platform.mount(app, admin);
  const call = (path: string, init: { method?: string; body?: unknown; language?: string } = {}) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: 'Bearer kari',
        'content-type': 'application/json',
        'change-reason': 'Testendring',
        ...(init.language ? { 'accept-language': init.language } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, {
    method: 'PUT',
    body: {
      engine: 'http-search',
      baseURL: 'https://sok.testetaten.example.no',
      auth: { kind: 'bearer', secret: `secret://tenant/${digdir}/search-token` },
    },
  });
  for (const id of ['kunnskap', 'annet']) {
    const created = await call(`/tenants/${digdir}/datasets`, {
      body: { id, name: id, residency: 'norway', index: { endpoint: 'sok' } },
    });
    expect(created.status).toBe(201);
  }
  const pipelines = (dataset: string) => `/tenants/${digdir}/datasets/${dataset}/pipelines`;
  return { call, pipelines };
};

const upload = { name: 'Filer', source: { kind: 'upload' } };

interface Listed {
  chunking: {
    default: { kind: string };
    parts: { available: boolean; reason?: string; kinds: string[] };
    locked: Record<string, string>;
  };
}

describe("a pipeline's chunking on the pipelines list (issue 1276)", () => {
  it("the pipelines list says the dataset's default strategy, and whether a parts strategy can be used or why not", async () => {
    const { call, pipelines } = await boot();
    const knowledge = (await (await call(pipelines('kunnskap'))).json()) as Listed;
    const other = (await (await call(pipelines('annet'))).json()) as Listed;
    expect(knowledge.chunking.default).toEqual({ kind: 'parts-section', splitMaxLength: 4000 });
    expect(knowledge.chunking.parts).toEqual({
      available: true,
      kinds: ['parts-unit', 'parts-section'],
    });
    expect(other.chunking.default).toEqual({ kind: 'header-based' });
    expect(other.chunking.parts).toEqual({
      available: false,
      kinds: ['parts-unit', 'parts-section'],
      reason:
        'a parts chunking needs a dataset on the knowledge database, where conversion parts are stored',
    });
  });

  it("the pipelines list marks a saved knowledge pipeline's chunking as locked, with the reason", async () => {
    const { call, pipelines } = await boot();
    expect((await call(pipelines('kunnskap'), { body: { id: 'filer', ...upload } })).status).toBe(
      201,
    );
    expect((await call(pipelines('annet'), { body: { id: 'filer', ...upload } })).status).toBe(201);
    const knowledge = (await (await call(pipelines('kunnskap'))).json()) as Listed;
    const other = (await (await call(pipelines('annet'))).json()) as Listed;
    expect(knowledge.chunking.locked).toEqual({
      filer:
        "chunking changes through a new generation, which is not built yet; the dataset's generation keeps the chunking it was filled with",
    });
    expect(other.chunking.locked).toEqual({});
  });

  it("the pipelines list marks a deleted knowledge pipeline's chunking as locked, as a save under its id keeps it", async () => {
    const { call, pipelines } = await boot();
    const page = { ...upload, chunking: { strategy: { kind: 'page' } } };
    expect((await call(pipelines('kunnskap'), { body: { id: 'filer', ...page } })).status).toBe(
      201,
    );
    expect((await call(`${pipelines('kunnskap')}/filer`, { method: 'DELETE' })).status).toBe(200);
    const listed = (await (await call(pipelines('kunnskap'))).json()) as Listed;
    expect(Object.keys(listed.chunking.locked)).toEqual(['filer']);
    const again = await call(pipelines('kunnskap'), { body: { id: 'filer', ...upload } });
    expect(again.status).toBe(201);
    expect(
      ((await again.json()) as { spec: { chunking: { strategy: { kind: string } } } }).spec.chunking
        .strategy.kind,
    ).toBe('page');
  });

  it('the parts refusal and the chunking lock are answered in bokmål to a bokmål request', async () => {
    const { call, pipelines } = await boot();
    const parts = await call(pipelines('annet'), {
      body: {
        id: 'filer',
        ...upload,
        chunking: { strategy: { kind: 'parts-unit', splitMaxLength: 4000 } },
      },
      language: 'nb',
    });
    expect(parts.status).toBe(400);
    expect(((await parts.json()) as { errors: { message: string }[] }).errors[0]?.message).toBe(
      'oppdeling fra konverteringen krever et datasett i kunnskapsdatabasen, der konverteringen lagres',
    );
    await call(pipelines('kunnskap'), { body: { id: 'filer', ...upload } });
    const changed = await call(`${pipelines('kunnskap')}/filer`, {
      method: 'PUT',
      body: { ...upload, chunking: { strategy: { kind: 'page' } } },
      language: 'nb',
    });
    expect(changed.status).toBe(400);
    expect(((await changed.json()) as { errors: { message: string }[] }).errors[0]?.message).toBe(
      'oppdeling endres gjennom en ny generasjon, som ikke er bygget ennå; datasettets generasjon beholder oppdelingen den ble fylt med',
    );
    const listed = (await (await call(pipelines('annet'), { language: 'nb' })).json()) as Listed;
    expect(listed.chunking.parts.reason).toBe(
      'oppdeling fra konverteringen krever et datasett i kunnskapsdatabasen, der konverteringen lagres',
    );
    const locked = (await (await call(pipelines('kunnskap'), { language: 'nb' })).json()) as Listed;
    expect(locked.chunking.locked.filer).toMatch(/^oppdeling endres gjennom en ny generasjon/);
  });
});

describe('a paused pipeline on the pipelines list (issue 1436)', () => {
  it("a paused pipeline's availability says it is turned off, in the language asked", async () => {
    const { call, pipelines } = await boot();
    await call(pipelines('annet'), { body: { id: 'av', ...upload, enabled: false } });
    await call(pipelines('annet'), { body: { id: 'paa', ...upload } });
    const listed = async (language?: string) =>
      (
        (await (await call(pipelines('annet'), language ? { language } : {})).json()) as {
          data: { id: string; availability: { available: boolean; reason?: string } }[];
        }
      ).data;

    expect((await listed('nb')).map((p) => [p.id, p.availability])).toEqual([
      ['av', { available: false, reason: 'innlesingen er slått av' }],
      ['paa', { available: true }],
    ]);
    expect((await listed())[0]?.availability).toEqual({
      available: false,
      reason: 'the pipeline is turned off',
    });
  });
});

interface ListedSettings {
  data: {
    settings: {
      maxDocumentFailures: { available: boolean };
      phrases: { available: boolean; reason?: string };
    };
  }[];
}

describe('the run settings on the pipelines list (issue 1439)', () => {
  it("the pipelines list says search phrases cannot be used on the knowledge database, with the reason in the request's language", async () => {
    const { call, pipelines } = await boot();
    for (const dataset of ['kunnskap', 'annet'])
      expect((await call(pipelines(dataset), { body: { id: 'filer', ...upload } })).status).toBe(
        201,
      );
    const settings = async (dataset: string, language: string) =>
      ((await (await call(pipelines(dataset), { language })).json()) as ListedSettings).data[0]
        ?.settings;
    expect(await settings('kunnskap', 'en')).toEqual({
      maxDocumentFailures: { available: true },
      phrases: {
        available: false,
        reason:
          'search phrases cannot fill a dataset on the knowledge database until the ingestion setup holds them',
      },
    });
    expect((await settings('kunnskap', 'nb'))?.phrases.reason).toBe(
      'søkefraser kan ikke fylle et datasett i kunnskapsdatabasen før innlesingsoppsettet har dem',
    );
    expect((await settings('annet', 'nb'))?.phrases).toEqual({ available: true });
  });

  it('the pipelines list says no run setting is read on an engine genki cannot fill', async () => {
    const backend = Object.assign(new InMemoryIngestionBackend(), {
      unavailableFor: () => 'no index writer',
    });
    const { call, pipelines } = await boot(backend);
    await call(pipelines('annet'), { body: { id: 'filer', ...upload } });
    const listed = (await (await call(pipelines('annet'))).json()) as ListedSettings;
    expect(listed.data[0]?.settings).toEqual({
      maxDocumentFailures: { available: false },
      phrases: { available: false },
    });
  });
});

describe('the other names of a dataset (issue 1439)', () => {
  it("an alias another dataset already has is refused in the request's language", async () => {
    const { call } = await boot();
    const put = (dataset: string, aliases: string[], language: string) =>
      call(`/tenants/${digdir}/datasets/${dataset}`, {
        method: 'PUT',
        body: { aliases },
        language,
      });
    const refusal = async (language: string) => {
      const response = await put('kunnskap', ['ledig', 'delt'], language);
      expect(response.status).toBe(400);
      const { errors } = (await response.json()) as { errors: { path: string; message: string }[] };
      expect(errors.every((e) => /^datasets\.\d+\.aliases\.\d+$/.test(e.path))).toBe(true);
      return [...new Set(errors.map((e) => e.message))];
    };
    expect((await put('annet', ['delt'], 'nb')).status).toBe(200);
    expect(await refusal('nb')).toEqual([`navnet ${digdir}/delt er alt i bruk`]);
    expect(await refusal('en')).toEqual([`alias ${digdir}/delt is taken`]);
  });
});
