import { LEGACY_KEY_ISSUER } from '@genai/identity';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { textPart, type Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { SourceRefused } from '@genai/ingest';
import { envSecrets } from '@genai/kernel';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { InMemoryConfigEntryStore, type ConfigEntryStore } from './config-store.js';
import {
  InMemoryIngestionBackend,
  type Execution,
  type IngestionBackend,
  type JobRunStore,
  type JobRuns,
} from './ingestion.js';

const digdir = '991825827';
const other = '999888777';

const principals: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services', 'manage-datasets'] }],
  },
  siri: {
    kind: 'employee',
    issuer: 'test',
    subject: 'siri',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
  // An ingest key granted another dataset only.
  nokkel: {
    kind: 'agency-system',
    issuer: LEGACY_KEY_ISSUER,
    subject: 'key-annet',
    tenant: digdir,
    scopes: ['legacy:ingest', 'grant:dataset:annet'],
  },
};

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const chunk = (delta: Record<string, unknown>, usage?: Record<string, number>) => ({
  data: {
    id: 'c',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'gpt-test',
    choices: usage ? [] : [{ index: 0, delta, finish_reason: 'stop' }],
    ...(usage ? { usage } : {}),
  },
});

const completion = (content: string, stream: boolean) =>
  stream
    ? {
        status: 200,
        sse: [
          chunk({ content }),
          chunk({}, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
          { data: '[DONE]' },
        ],
      }
    : {
        status: 200,
        json: {
          id: 'c1',
          object: 'chat.completion',
          created: 0,
          model: 'gpt-test',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      };

const kudosOptions = {};

export const boot = async (
  options: {
    store?: ConfigEntryStore;
    ingestion?: IngestionBackend;
    jobRuns?: JobRuns;
    answer?: string;
    tenants?: { orgNumber: string; name: string }[];
    datasets?: Record<string, unknown>[];
  } = {},
) => {
  const model = await fakeHttp((body) =>
    completion(options.answer ?? 'Et kort svar.', Boolean(body.stream)),
  );
  servers.push(model);
  const platform = await createPlatform({
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: `${model.url}/v1`,
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [
          {
            id: 'fake/gpt',
            endpoint: 'fake',
            deployment: 'gpt',
            residency: 'norway',
            capabilities: ['stream', 'json-schema'],
          },
        ],
      },
      knowledge: {
        endpoints: {
          search: {
            engine: 'http-search',
            baseURL: 'https://search.example.no',
            auth: { kind: 'api-key', secret: 'secret://env/search-key' },
          },
        },
        datasets: options.datasets ?? [
          { id: 'digdir/kudos', endpoint: 'search', residency: 'norway', options: kudosOptions },
        ],
      },
      rerank: { endpoints: {}, rerankers: [] },
    },
    prices: { 'fake/gpt': { inputPerThousand: 0.01, outputPerThousand: 0.02 } },
    secrets: envSecrets({ FAKE_KEY: 'k', SEARCH_KEY: 's' }),
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    configurables: {
      ...(options.store ? { store: options.store } : {}),
      ...(options.ingestion ? { ingestion: options.ingestion } : {}),
      ...(options.jobRuns ? { jobRuns: options.jobRuns } : {}),
    },
    authenticate: async (request) => {
      const principal = principals[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
    ...(options.tenants ? { tenants: async () => options.tenants ?? [] } : {}),
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (
    path: string,
    as: string,
    init: { method?: string; body?: unknown; reason?: string | null; ifMatch?: number } = {},
  ) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        ...(init.reason === null ? {} : { 'change-reason': init.reason ?? 'Testendring' }),
        ...(init.ifMatch !== undefined ? { 'if-match': String(init.ifMatch) } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { platform, admin, app, call, model };
};

const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

const service = (
  patch: { tenant?: string; id?: string; model?: string; spec?: Record<string, unknown> } = {},
) => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: patch.tenant ?? digdir, id: patch.id ?? 'svar', name: 'Svar' },
  spec: {
    purpose: 'Svarer kort på spørsmål',
    riskClass: 'minimal',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'single-call', version: 1, config: { instructions: 'prompts/svar.md' } },
    model: { primary: patch.model ?? 'fake/gpt', residency: 'global' },
    exposure: { rest: true },
    ...patch.spec,
  },
});
const files = { 'prompts/svar.md': 'Svar kort.' };

const ask = async (platform: Awaited<ReturnType<typeof boot>>['platform'], query: string) => {
  const capability = (await platform.definitions.capabilities())[0]?.capability.descriptor.id;
  const run = await platform.kernel.invoke(principals.kari as Principal, capability ?? '', {
    data: { query },
    parts: [textPart(query)],
  });
  const parts = await run.result;
  return parts.find((p) => p.mime.startsWith('text/') && p.body.kind === 'text')?.body as
    { text: string } | undefined;
};

const tenantEndpoint = {
  engine: 'http-search',
  baseURL: 'https://sok.testetaten.example.no',
  auth: { kind: 'bearer', secret: `secret://tenant/${digdir}/search-token` },
};

describe('model, price and endpoint catalog over the API', () => {
  it('lets an operator add a model endpoint and model, versions and audits it, and refuses others', async () => {
    const { call, platform, admin } = await boot();
    const endpoint = {
      families: { openai: '' },
      baseURL: 'https://modeller.example.no/v1',
      auth: { kind: 'api-key', secret: 'secret://env/other-key' },
    };

    expect(
      (
        await call('/operator/catalog/model-endpoint/norsk', 'kari', {
          method: 'PUT',
          body: endpoint,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call('/operator/catalog/model-endpoint/norsk', 'drift', {
          method: 'PUT',
          body: endpoint,
        })
      ).status,
    ).toBe(200);
    const added = await call(
      `/operator/catalog/model/${encodeURIComponent('norsk/llm')}`,
      'drift',
      {
        method: 'PUT',
        body: {
          endpoint: 'norsk',
          deployment: 'llm',
          residency: 'norway',
          capabilities: ['stream'],
        },
      },
    );
    expect(added.status).toBe(200);
    expect(platform.plugins.models.has('norsk/llm')).toBe(true);
    expect(platform.models.describe().map((m) => m.id)).toContain('norsk/llm');

    const changed = await call(
      `/operator/catalog/model/${encodeURIComponent('norsk/llm')}`,
      'drift',
      {
        method: 'PUT',
        ifMatch: 1,
        body: {
          endpoint: 'norsk',
          deployment: 'llm-2',
          residency: 'norway',
          capabilities: ['stream'],
        },
      },
    );
    expect(await json(changed)).toMatchObject({ version: 2, spec: { deployment: 'llm-2' } });
    const stale = await call(
      `/operator/catalog/model/${encodeURIComponent('norsk/llm')}`,
      'drift',
      {
        method: 'PUT',
        ifMatch: 1,
        body: { endpoint: 'norsk', deployment: 'llm-3', residency: 'norway' },
      },
    );
    expect(stale.status).toBe(409);
    const versions = await json<{ data: unknown[] }>(
      await call(`/operator/catalog/model/${encodeURIComponent('norsk/llm')}/versions`, 'drift'),
    );
    expect(versions.data).toHaveLength(2);
    expect((await admin.audit(digdir)).map((a) => a.action)).toContain('platform.catalog.publish');

    const dangling = await call(`/operator/catalog/model/${encodeURIComponent('x/y')}`, 'drift', {
      method: 'PUT',
      body: { endpoint: 'missing', deployment: 'y', residency: 'eu' },
    });
    expect(dangling.status).toBe(400);
    expect(
      (await call('/operator/catalog/model-endpoint/norsk', 'drift', { method: 'DELETE' })).status,
    ).toBe(400);
    expect(
      (
        await call('/operator/catalog/model-endpoint/norsk', 'drift', {
          reason: null,
          method: 'PUT',
          body: endpoint,
        })
      ).status,
    ).toBe(400);
  });

  it('changes prices live and lists seeded entries next to API entries', async () => {
    const { call, platform } = await boot();

    const saved = await call(`/operator/catalog/price/${encodeURIComponent('fake/gpt')}`, 'drift', {
      method: 'PUT',
      body: { inputPerThousand: 0.5, outputPerThousand: 1 },
    });
    expect(saved.status).toBe(200);
    expect(platform.prices['fake/gpt']).toEqual({ inputPerThousand: 0.5, outputPerThousand: 1 });
    expect(
      (
        await call(`/operator/catalog/price/${encodeURIComponent('fake/gpt')}`, 'drift', {
          method: 'PUT',
          body: { inputPerThousand: -1, outputPerThousand: 1 },
        })
      ).status,
    ).toBe(400);

    const listed = await json<{ data: { kind: string; id: string; origin: string }[] }>(
      await call('/operator/catalog/entries', 'drift'),
    );
    expect(listed.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'model', id: 'fake/gpt', origin: 'seed' }),
        expect.objectContaining({ kind: 'price', id: 'fake/gpt', origin: 'api' }),
      ]),
    );
  });

  it('keeps API entries across a restart on the same store and falls back to the seed after a delete', async () => {
    const store = new InMemoryConfigEntryStore();
    const first = await boot({ store });
    await first.call('/operator/catalog/model-endpoint/norsk', 'drift', {
      method: 'PUT',
      body: {
        families: { openai: '' },
        baseURL: 'https://modeller.example.no/v1',
        auth: { kind: 'api-key', secret: 'secret://env/other-key' },
      },
    });
    await first.call(`/operator/catalog/price/${encodeURIComponent('fake/gpt')}`, 'drift', {
      method: 'PUT',
      body: { inputPerThousand: 9, outputPerThousand: 9 },
    });

    const second = await boot({ store });
    expect(second.platform.catalog.get('model-endpoint', 'norsk')?.version).toBe(1);
    expect(second.platform.prices['fake/gpt']?.inputPerThousand).toBe(9);

    await second.call(`/operator/catalog/price/${encodeURIComponent('fake/gpt')}`, 'drift', {
      method: 'DELETE',
    });
    expect(second.platform.prices['fake/gpt']).toBeUndefined();
  });
});

describe('a dataset defined in git', () => {
  const kudos = (patch: Record<string, unknown> = {}) => ({
    id: 'digdir/kudos',
    name: 'Kudos',
    description: 'Rapporter fra staten',
    endpoint: 'search',
    residency: 'norway',
    filters: { type: 'multiselect' },
    options: kudosOptions,
    ...patch,
  });
  const kudosPath = `/operator/datasets/${encodeURIComponent('digdir/kudos')}`;
  const describeKudos = async (call: Awaited<ReturnType<typeof boot>>['call']) =>
    call(kudosPath, 'drift', {
      method: 'PUT',
      body: { description: 'Årsrapporter og evalueringer fra staten' },
      reason: 'Klarere beskrivelse',
    });
  const live = (platform: Awaited<ReturnType<typeof boot>>['platform']) =>
    platform.catalog.get('dataset', 'digdir/kudos')?.spec;

  it("an operator's description survives a restart with an unchanged knowledge.yaml", async () => {
    const store = new InMemoryConfigEntryStore();
    const first = await boot({ store, datasets: [kudos()] });
    expect((await describeKudos(first.call)).status).toBe(200);

    const second = await boot({ store, datasets: [kudos()] });

    expect(live(second.platform)?.description).toBe('Årsrapporter og evalueringer fra staten');
    expect(live(second.platform)?.name).toBe('Kudos');
    expect((await first.admin.audit(digdir)).at(-1)).toMatchObject({
      action: 'platform.catalog.publish',
      outcome: 'applied',
      reason: 'Klarere beskrivelse',
      actor: expect.stringContaining('drift'),
    });
  });

  it('a git change to a field nobody edited reaches the dataset at the next start', async () => {
    const store = new InMemoryConfigEntryStore();
    await describeKudos((await boot({ store, datasets: [kudos()] })).call);

    const next = await boot({
      store,
      datasets: [kudos({ name: 'Kudos-arkivet', valueTypes: { year: 'integer' } })],
    });

    expect(live(next.platform)).toMatchObject({
      name: 'Kudos-arkivet',
      description: 'Årsrapporter og evalueringer fra staten',
      valueTypes: { year: 'integer' },
    });
    expect(next.platform.knowledge.datasets().get('digdir/kudos')?.name).toBe('Kudos-arkivet');
  });

  it("a person's edit is kept when git changes the same field, and shows as drift", async () => {
    const store = new InMemoryConfigEntryStore();
    await describeKudos((await boot({ store, datasets: [kudos()] })).call);

    const next = await boot({ store, datasets: [kudos({ description: 'Ny tekst fra git' })] });

    expect(live(next.platform)?.description).toBe('Årsrapporter og evalueringer fra staten');
    expect(await next.platform.catalog.datasetDrift()).toEqual([
      {
        id: 'digdir/kudos',
        state: 'drifted',
        published: expect.objectContaining({ version: 1, reason: 'Klarere beskrivelse' }),
        differences: [
          {
            field: 'description',
            git: 'Ny tekst fra git',
            live: 'Årsrapporter og evalueringer fra staten',
          },
        ],
      },
    ]);
  });

  it("saving git's value hands the field back to git", async () => {
    const store = new InMemoryConfigEntryStore();
    const first = await boot({ store, datasets: [kudos()] });
    await describeKudos(first.call);
    await first.call(kudosPath, 'drift', {
      method: 'PUT',
      body: { description: 'Rapporter fra staten' },
    });

    const next = await boot({ store, datasets: [kudos({ description: 'Ny tekst fra git' })] });

    expect(live(next.platform)?.description).toBe('Ny tekst fra git');
    expect(await next.platform.catalog.datasetDrift()).toEqual([
      expect.objectContaining({ id: 'digdir/kudos', state: 'in-sync' }),
    ]);
  });
});

describe('who may search an organisation dataset', () => {
  const ownDataset = async (
    call: Awaited<ReturnType<typeof boot>>['call'],
    searchScope?: string,
  ) => {
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    return call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'interne-sider',
        name: 'Interne sider',
        residency: 'norway',
        collection: { endpoint: 'sok', options: { index: 'intranett' } },
        ...(searchScope ? { searchScope } : {}),
      },
    });
  };

  it('keeps a dataset to its own organisation unless it is opened to all', async () => {
    const { call, platform } = await boot();

    const created = await ownDataset(call);

    expect(await json(created)).toMatchObject({ searchScope: 'tenant' });
    expect(platform.knowledge.datasets().get(`${digdir}/interne-sider`)?.tenants).toEqual([digdir]);
    const theirs = await json<{ data: { fullId: string }[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    expect(theirs.data.map((d) => d.fullId)).not.toContain(`${digdir}/interne-sider`);
  });

  it('a dataset change keeps the value types and source link rule it does not name', async () => {
    const { call } = await boot();
    await ownDataset(call);
    await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari', {
      method: 'PUT',
      body: { valueTypes: { year: 'integer' }, links: 'kudos-legacy' },
    });

    const renamed = await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari', {
      method: 'PUT',
      body: { name: 'Intranettet' },
    });

    expect(await json(renamed)).toMatchObject({
      name: 'Intranettet',
      valueTypes: { year: 'integer' },
      links: 'kudos-legacy',
    });
  });

  it('lets every organisation search a dataset opened to all, read only, without its files or skipped documents', async () => {
    const { call, platform } = await boot();
    await ownDataset(call);

    const opened = await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari', {
      method: 'PUT',
      body: { searchScope: 'all' },
    });

    expect(await json(opened)).toMatchObject({ searchScope: 'all', name: 'Interne sider' });
    expect(platform.knowledge.datasets().get(`${digdir}/interne-sider`)?.tenants).toBeUndefined();
    const theirs = await json<{ data: { fullId: string; editable: boolean }[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    expect(theirs.data.find((d) => d.fullId === `${digdir}/interne-sider`)?.editable).toBe(false);
    const detail = await json<{ skipped: unknown[]; usedBy: unknown[] }>(
      await call(
        `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/interne-sider`)}`,
        'ola',
      ),
    );
    expect(detail).toMatchObject({ skipped: [], usedBy: [] });
    const changed = await call(
      `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/interne-sider`)}`,
      'ola',
      { method: 'PUT', body: { searchScope: 'tenant' } },
    );
    expect(changed.status).toBe(404);
    const pipelines = await call(
      `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/interne-sider`)}/pipelines`,
      'ola',
    );
    expect(pipelines.status).toBe(404);
  });

  it("never shows another organisation's dataset history or change reasons", async () => {
    const { call } = await boot();
    await ownDataset(call, 'all');
    const full = `${digdir}/interne-sider`;

    const catalog = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${other}/catalog?kind=dataset`, 'ola'),
    );
    const theirs = await json<{ data: unknown[] }>(
      await call(
        `/tenants/${other}/building-blocks/dataset/${encodeURIComponent(full)}/versions`,
        'ola',
      ),
    );
    const owners = await json<{ data: unknown[] }>(
      await call(
        `/tenants/${digdir}/building-blocks/dataset/${encodeURIComponent(full)}/versions`,
        'kari',
      ),
    );

    const shown = catalog.data.find((i) => i.id === full);
    expect(shown).toMatchObject({ id: full, scope: digdir });
    expect(shown).not.toHaveProperty('by');
    expect(shown).not.toHaveProperty('at');
    expect(shown).not.toHaveProperty('reason');
    expect(theirs.data).toEqual([]);
    expect(owners.data).toContainEqual(expect.objectContaining({ reason: 'Testendring' }));
  });

  it("shows another organisation's dataset without the owner's pipeline runs", async () => {
    const { call } = await boot();
    await ownDataset(call, 'all');
    const full = encodeURIComponent(`${digdir}/interne-sider`);
    const saved = await call(`/tenants/${digdir}/datasets/interne-sider/pipelines`, 'kari', {
      body: {
        id: 'nettsider',
        name: 'Nettsider',
        source: { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
      },
    });
    expect(saved.status).toBe(201);

    const owners = await json<Record<string, unknown>>(
      await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari'),
    );
    const theirs = await json<Record<string, unknown>>(
      await call(`/tenants/${other}/datasets/${full}`, 'ola'),
    );
    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );

    expect(owners).toMatchObject({ source: 'website' });
    expect(theirs).toMatchObject({
      state: owners.state,
      source: 'none',
      lastExecution: null,
      nextRunAt: null,
      skipped: [],
    });
    expect(listed.data.find((d) => d.fullId === `${digdir}/interne-sider`)).toMatchObject({
      source: 'none',
      lastExecution: null,
      nextRunAt: null,
      updatedAt: null,
    });
  });

  it('names the organisation that owns each dataset the caller may see', async () => {
    const { call } = await boot({
      tenants: [
        { orgNumber: digdir, name: 'Digitaliseringsdirektoratet' },
        { orgNumber: other, name: 'Annen etat' },
      ],
    });
    await ownDataset(call, 'all');

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    const detail = await json<Record<string, unknown>>(
      await call(
        `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/interne-sider`)}`,
        'ola',
      ),
    );

    const owner = { tenant: digdir, name: 'Digitaliseringsdirektoratet' };
    expect(listed.data.find((d) => d.fullId === `${digdir}/interne-sider`)?.owner).toEqual(owner);
    expect(detail.owner).toEqual(owner);
  });

  it("gives no owner of another organisation's dataset that is not opened to all, since it is not shown", async () => {
    const { call } = await boot({
      tenants: [{ orgNumber: digdir, name: 'Digitaliseringsdirektoratet' }],
    });
    await ownDataset(call);

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    const detail = await call(
      `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/interne-sider`)}`,
      'ola',
    );

    expect(listed.data.map((d) => d.fullId)).not.toContain(`${digdir}/interne-sider`);
    expect(detail.status).toBe(404);
  });

  it('gives a null owner name when genki does not know the organisation', async () => {
    const { call } = await boot();
    await ownDataset(call);

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${digdir}/datasets`, 'kari'),
    );

    expect(listed.data.find((d) => d.fullId === `${digdir}/interne-sider`)?.owner).toEqual({
      tenant: digdir,
      name: null,
    });
  });

  it('an operator dataset change keeps the organisations a platform dataset is limited to', async () => {
    const { call, platform } = await boot();
    await call('/operator/catalog/dataset/smal', 'drift', {
      method: 'PUT',
      body: {
        name: 'Smal',
        residency: 'norway',
        endpoint: 'search',
        filters: {},
        options: {},
        tenants: [digdir],
      },
    });

    const renamed = await call('/operator/datasets/smal', 'drift', {
      method: 'PUT',
      body: { name: 'Smalere' },
    });

    expect(renamed.status).toBe(200);
    expect(platform.knowledge.datasets().get('smal')?.tenants).toEqual([digdir]);
  });

  it('refuses a search scope on a platform dataset or one it does not know', async () => {
    const { call } = await boot();

    const unknown = await ownDataset(call, 'everyone');
    const platformOne = await call('/operator/datasets', 'drift', {
      body: {
        id: 'apen',
        name: 'Åpen',
        residency: 'norway',
        collection: { endpoint: 'search', options: {} },
        searchScope: 'all',
      },
    });

    expect(unknown.status).toBe(400);
    expect(JSON.stringify(await json(platformOne))).toContain('spec.searchScope');
  });
});

describe('a dataset field a later version stored', () => {
  const accessRights = { status: 'unknown', note: 'Spurt 10. des.' };
  // A later version wrote the field; this one appends it as that version would.
  const storedByLaterVersion = async (
    store: InMemoryConfigEntryStore,
    scope: string,
    id: string,
  ) => {
    const last = (await store.history('dataset', scope, id)).at(-1);
    if (!last) throw new Error(`no entry for ${id}`);
    await store.append({
      ...last,
      version: last.version + 1,
      spec: { ...(last.spec as Record<string, unknown>), accessRights },
      at: '2026-12-14T09:00:00Z',
    });
  };

  it("a dataset save that does not name a field keeps a stored field this version doesn't know, on the tenant route", async () => {
    const store = new InMemoryConfigEntryStore();
    const first = await boot({ store });
    await first.call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await first.call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'interne-sider',
        name: 'Interne sider',
        residency: 'norway',
        collection: { endpoint: 'sok', options: { index: 'intranett' } },
      },
    });
    await storedByLaterVersion(store, digdir, `${digdir}/interne-sider`);
    const { call, platform } = await boot({ store });

    const renamed = await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari', {
      method: 'PUT',
      body: { name: 'Intranettet' },
    });

    expect(renamed.status).toBe(200);
    expect(platform.catalog.get('dataset', `${digdir}/interne-sider`)?.spec).toMatchObject({
      name: 'Intranettet',
      accessRights,
    });
    expect(platform.knowledge.datasets().get(`${digdir}/interne-sider`)?.name).toBe('Intranettet');
  });

  it("a dataset save that does not name a field keeps a stored field this version doesn't know, on the operator route", async () => {
    const store = new InMemoryConfigEntryStore();
    const first = await boot({ store });
    await first.call('/operator/catalog/dataset/smal', 'drift', {
      method: 'PUT',
      body: { name: 'Smal', residency: 'norway', endpoint: 'search', filters: {}, options: {} },
    });
    await storedByLaterVersion(store, 'platform', 'smal');
    const { call, platform } = await boot({ store });

    const renamed = await call('/operator/datasets/smal', 'drift', {
      method: 'PUT',
      body: { name: 'Smalere' },
    });

    expect(renamed.status).toBe(200);
    expect(platform.catalog.get('dataset', 'smal')?.spec).toMatchObject({
      name: 'Smalere',
      accessRights,
    });
  });
});

describe('a dataset field this version does not know, sent as new', () => {
  it("a catalog save that adds a dataset field this version doesn't know is refused with its path", async () => {
    const { call } = await boot();

    const saved = await call('/operator/catalog/dataset/smal', 'drift', {
      method: 'PUT',
      body: {
        name: 'Smal',
        residency: 'norway',
        endpoint: 'search',
        filters: {},
        options: {},
        accesRights: { status: 'unknown' },
      },
    });

    expect(saved.status).toBe(400);
    expect(JSON.stringify(await json(saved))).toContain('spec.accesRights');
  });
});

describe("a dataset's licence and source owner", () => {
  const nlod = 'https://data.norge.no/nlod/no/2.0';
  const licence = {
    status: 'licensed',
    url: nlod,
    credit: { text: { nb: 'Kilde: Datatilsynet' } },
  };
  const sourceOwner = { name: 'Datatilsynet', orgNumber: '974761467' };
  const withOwnDataset = async () => {
    const booted = await boot();
    await booted.call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await booted.call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'interne-sider',
        name: 'Interne sider',
        residency: 'norway',
        collection: { endpoint: 'sok', options: { index: 'intranett' } },
      },
    });
    return booted;
  };
  const path = `/tenants/${digdir}/datasets/interne-sider`;

  it('a dataset save that does not name the licence keeps the stored licence', async () => {
    const { call, platform } = await withOwnDataset();
    await call(path, 'kari', { method: 'PUT', body: { licence, sourceOwner } });

    const renamed = await call(path, 'kari', { method: 'PUT', body: { name: 'Intranettet' } });

    expect(await json(renamed)).toMatchObject({ name: 'Intranettet', licence, sourceOwner });
    expect(platform.catalog.get('dataset', `${digdir}/interne-sider`)?.spec).toMatchObject({
      licence,
      sourceOwner,
    });
  });

  it('licence: null clears the stored licence', async () => {
    const { call } = await withOwnDataset();
    await call(path, 'kari', { method: 'PUT', body: { licence, sourceOwner } });

    const cleared = await call(path, 'kari', {
      method: 'PUT',
      body: { licence: null, sourceOwner: null },
    });

    const body = await json(cleared);
    expect(cleared.status).toBe(200);
    expect(body.licence).toBeUndefined();
    expect(body.sourceOwner).toBeUndefined();
  });

  it('the licence rules hold on the generic catalog routes too', async () => {
    const { call } = await withOwnDataset();
    const entry = {
      name: 'Interne sider',
      residency: 'norway',
      endpoint: 'sok',
      filters: {},
      options: { index: 'intranett' },
    };
    const save = (extra: Record<string, unknown>) =>
      call(`/tenants/${digdir}/catalog/dataset/interne-sider`, 'kari', {
        method: 'PUT',
        body: { ...entry, ...extra },
      });

    const terms = await save({
      licence: { status: 'terms', url: 'https://kudos.dfo.no/apne-data' },
    });
    const owner = await save({ sourceOwner: { name: 'Datatilsynet', orgNumber: '974761468' } });
    const fine = await save({ licence: { status: 'unknown', note: 'Spurt 10. des.' } });
    const onDatasetRoute = await call(path, 'kari', {
      method: 'PUT',
      body: { licence: { status: 'unknown' } },
    });

    expect(terms.status).toBe(400);
    expect(JSON.stringify(await json(terms))).toContain('spec.licence');
    expect(owner.status).toBe(400);
    expect(JSON.stringify(await json(owner))).toContain('spec.sourceOwner.orgNumber');
    expect(fine.status).toBe(200);
    expect(onDatasetRoute.status).toBe(400);
  });

  it('the API gives the label for a known licence address and none for another', async () => {
    const { call } = await withOwnDataset();

    const known = await json<{ licence: { label?: string } }>(
      await call(path, 'kari', { method: 'PUT', body: { licence } }),
    );
    const other = await json<{ licence: { label?: string } }>(
      await call(path, 'kari', {
        method: 'PUT',
        body: {
          licence: { status: 'licensed', url: 'https://example.no/vilkar', note: 'Egne vilkår' },
        },
      }),
    );
    const read = await json<{ licence: { label?: string } }>(await call(path, 'kari'));

    expect(known.licence.label).toBe('NLOD 2.0');
    expect(other.licence.label).toBeUndefined();
    expect(read.licence).toMatchObject({ url: 'https://example.no/vilkar' });
  });

  it('only a named licence at an address genki knows gets a label', async () => {
    const { call } = await withOwnDataset();
    const labelOf = async (body: Record<string, unknown>) =>
      (
        await json<{ licence: Record<string, unknown> }>(
          await call(path, 'kari', { method: 'PUT', body: { licence: body } }),
        )
      ).licence;

    const proto = await labelOf({ status: 'licensed', url: 'https://__proto__/' });
    const constructor = await labelOf({ status: 'licensed', url: 'https://constructor/' });
    const terms = await labelOf({ status: 'terms', url: nlod, note: 'Vilkår, ikke lisens' });

    expect(proto).not.toHaveProperty('label');
    expect(constructor).not.toHaveProperty('label');
    expect(terms).not.toHaveProperty('label');
  });

  it('the generic catalog route stores the licence and source owner trimmed', async () => {
    const { call, platform } = await withOwnDataset();

    const saved = await call(`/tenants/${digdir}/catalog/dataset/interne-sider`, 'kari', {
      method: 'PUT',
      body: {
        name: 'Interne sider',
        residency: 'norway',
        endpoint: 'sok',
        filters: {},
        options: { index: 'intranett' },
        licence: { status: 'unknown', note: '  Spurt 10. des.  ' },
        sourceOwner: { name: '  DFØ  ' },
      },
    });

    expect(saved.status).toBe(200);
    expect(platform.catalog.get('dataset', `${digdir}/interne-sider`)?.spec).toMatchObject({
      licence: { status: 'unknown', note: 'Spurt 10. des.' },
      sourceOwner: { name: 'DFØ' },
    });
  });
});

describe('tenant catalog entries', () => {
  it('lets a tenant bring its own search endpoint with its own secret and keeps the dataset private', async () => {
    const { call, platform } = await boot();

    expect(
      (
        await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
          method: 'PUT',
          body: tenantEndpoint,
        })
      ).status,
    ).toBe(200);
    const created = await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'interne-sider',
        name: 'Interne sider',
        residency: 'norway',
        aliases: ['intern'],
        collection: { endpoint: 'sok', options: { index: 'intranett' } },
        facets: ['kategori'],
        maxFacetValues: 50,
        links: 'kudos-legacy',
      },
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      id: 'interne-sider',
      fullId: `${digdir}/interne-sider`,
      aliases: [`${digdir}/intern`],
      collection: { endpoint: `${digdir}/sok`, options: { index: 'intranett' } },
      facets: ['kategori'],
      filters: { kategori: 'multiselect' },
      maxFacetValues: 50,
      links: 'kudos-legacy',
    });
    expect(platform.knowledge.datasets().get(`${digdir}/interne-sider`)?.tenants).toEqual([digdir]);
    expect(platform.catalog.effective().knowledge.endpoints[`${digdir}/sok`]).toMatchObject({
      auth: { secret: `secret://tenant-${digdir}/search-token` },
    });

    const mine = await json<{ data: { id: string; editable: boolean }[] }>(
      await call(`/tenants/${digdir}/datasets`, 'kari'),
    );
    expect(mine.data.map((d) => [d.id, d.editable])).toEqual(
      expect.arrayContaining([
        ['digdir/kudos', false],
        ['interne-sider', true],
      ]),
    );
    const shared = (
      await json<{ data: { id: string; state: string }[] }>(
        await call(`/tenants/${digdir}/datasets`, 'kari'),
      )
    ).data.find((d) => d.id === 'digdir/kudos');
    expect(shared?.state).toBe('external');

    const theirs = await json<{ data: { id: string }[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    expect(theirs.data.map((d) => d.id)).toEqual(['digdir/kudos']);
    expect((await call(`/tenants/${digdir}/datasets`, 'ola')).status).toBe(404);

    const updated = await call(`/tenants/${digdir}/datasets/interne-sider`, 'kari', {
      method: 'PUT',
      body: { maxFacetValues: 80 },
    });
    expect(await json(updated)).toMatchObject({
      version: 2,
      maxFacetValues: 80,
      name: 'Interne sider',
    });
  });

  it('publishes a service that names a dataset by an alias, and then keeps that alias and dataset (issue 1439)', async () => {
    const { call, platform } = await boot();
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    const path = `/tenants/${digdir}/datasets/interne-sider`;
    const named = service({
      spec: {
        knowledge: { datasets: [{ dataset: `${digdir}/sider` }] },
        variants: [
          { id: 'default', filters: { fields: [{ field: 'type', 'selected-options': ['a'] }] } },
        ],
      },
    });
    const publish = () => platform.definitions.publish(named, 'test', 'test', files);
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'interne-sider',
        name: 'Interne sider',
        residency: 'norway',
        index: { endpoint: 'sok' },
        filters: { type: 'multiselect' },
      },
    });
    expect((await publish()).ok).toBe(false);

    const aliased = await call(path, 'kari', { method: 'PUT', body: { aliases: ['sider'] } });
    expect(aliased.status).toBe(200);
    expect(await publish()).toMatchObject({ ok: true });

    const taken = await call(path, 'kari', { method: 'PUT', body: { aliases: [] } });
    expect(taken.status).toBe(400);
    expect((await json<{ errors: unknown }>(taken)).errors).toEqual([
      { path: 'spec.aliases', message: `${digdir}/sider is used by a published service` },
    ]);
    const removed = await call(`/tenants/${digdir}/catalog/dataset/interne-sider`, 'kari', {
      method: 'DELETE',
    });
    expect(removed.status).toBeGreaterThanOrEqual(400);
    expect(platform.catalog.get('dataset', `${digdir}/interne-sider`)).toBeDefined();
  });

  it('refuses tenant endpoints that use platform secrets, plain HTTP or private hosts', async () => {
    const { call } = await boot();
    const put = (body: unknown) =>
      call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', { method: 'PUT', body });

    const envSecret = await put({
      ...tenantEndpoint,
      auth: { kind: 'bearer', secret: 'secret://env/search-key' },
    });
    expect(envSecret.status).toBe(400);
    expect(JSON.stringify(await json(envSecret))).toContain('tenant secret');
    expect(
      (
        await put({
          ...tenantEndpoint,
          auth: { kind: 'bearer', secret: `secret://tenant/${other}/x` },
        })
      ).status,
    ).toBe(400);
    expect(
      (await put({ ...tenantEndpoint, baseURL: 'http://sok.testetaten.example.no' })).status,
    ).toBe(400);
    expect((await put({ ...tenantEndpoint, baseURL: 'https://10.0.0.5' })).status).toBe(400);
    expect((await put({ ...tenantEndpoint, baseURL: 'https://search.internal' })).status).toBe(400);
    expect(
      (
        await call(`/tenants/${digdir}/catalog/price/x`, 'kari', {
          method: 'PUT',
          body: { inputPerThousand: 0, outputPerThousand: 0 },
        })
      ).status,
    ).toBe(400);
  });

  it('keeps a tenant model private: another tenant cannot publish a service on it, and a used model cannot be removed', async () => {
    const { call, platform } = await boot();
    await call(`/tenants/${digdir}/catalog/model-endpoint/egen`, 'kari', {
      method: 'PUT',
      body: {
        families: { openai: '' },
        baseURL: 'https://llm.testetaten.example.no/v1',
        auth: { kind: 'api-key', secret: `secret://tenant/${digdir}/llm-key` },
      },
    });
    const model = await call(`/tenants/${digdir}/catalog/model/egen-gpt`, 'kari', {
      method: 'PUT',
      body: { endpoint: 'egen', deployment: 'gpt', residency: 'norway', capabilities: ['stream'] },
    });
    expect(await json(model)).toMatchObject({ id: `${digdir}/egen-gpt`, scope: digdir });

    const theirs = await platform.definitions.publish(
      service({ tenant: other, model: `${digdir}/egen-gpt` }),
      'test',
      'test',
      files,
    );
    expect(theirs.ok).toBe(false);
    expect(JSON.stringify(theirs)).toContain('belongs to another tenant');
    const ours = await platform.definitions.publish(
      service({ model: `${digdir}/egen-gpt` }),
      'test',
      'test',
      files,
    );
    expect(ours.ok).toBe(true);
    const removed = await call(`/tenants/${digdir}/catalog/model/egen-gpt`, 'kari', {
      method: 'DELETE',
    });
    expect(removed.status).toBe(400);
    expect(JSON.stringify(await json(removed))).toContain('used by a published service');
  });
});

describe('a catalog model an archived service names', () => {
  const extra = encodeURIComponent('fake/ekstra');
  const lifecycle = `/tenants/${digdir}/services/svar/lifecycle`;

  const published = async () => {
    const booted = await boot();
    const added = await booted.call(`/operator/catalog/model/${extra}`, 'drift', {
      method: 'PUT',
      body: {
        endpoint: 'fake',
        deployment: 'ekstra',
        residency: 'norway',
        capabilities: ['stream'],
      },
    });
    expect(added.status).toBe(200);
    const ours = await booted.platform.definitions.publish(
      service({ model: 'fake/ekstra' }),
      'test',
      'test',
      files,
    );
    expect(ours.ok).toBe(true);
    return booted;
  };
  const moveTo = (call: Awaited<ReturnType<typeof boot>>['call'], state: string) =>
    call(lifecycle, 'kari', { method: 'PUT', body: { state } });

  it('is still refused deletion while the service is not archived', async () => {
    const { call } = await published();

    const removed = await call(`/operator/catalog/model/${extra}`, 'drift', { method: 'DELETE' });

    expect(removed.status).toBe(400);
    expect(JSON.stringify(await json(removed))).toContain('used by a published service');
  });

  it('can be deleted once the service is archived', async () => {
    const { call, platform } = await published();
    expect((await moveTo(call, 'archived')).status).toBe(200);

    const removed = await call(`/operator/catalog/model/${extra}`, 'drift', { method: 'DELETE' });

    expect(removed.status).toBe(200);
    expect(platform.plugins.models.has('fake/ekstra')).toBe(false);
  });

  it('reactivating an archived service whose model was deleted is refused', async () => {
    const { call } = await published();
    await moveTo(call, 'archived');
    await call(`/operator/catalog/model/${extra}`, 'drift', { method: 'DELETE' });

    const reactivated = await moveTo(call, 'active');

    expect(reactivated.status).toBe(409);
    const body = await json<{ type: string; detail: string; errors: { message: string }[] }>(
      reactivated,
    );
    expect(body.type).toBe('urn:genai:problem:service-outdated');
    expect(body.errors.map((e) => e.message)).toContain('unknown model fake/ekstra');
    expect(body.detail).toContain('unknown model fake/ekstra');
    expect(await json(await call(lifecycle, 'kari'))).toMatchObject({ state: 'archived' });
  });

  it('pausing an archived service whose model was deleted works, so a fixed version can be published', async () => {
    const { call, platform } = await published();
    await moveTo(call, 'archived');
    await call(`/operator/catalog/model/${extra}`, 'drift', { method: 'DELETE' });

    expect((await moveTo(call, 'paused')).status).toBe(200);
    const fixed = await platform.definitions.publish(service(), 'test', 'test', files);
    expect(fixed.ok).toBe(true);
    expect((await moveTo(call, 'active')).status).toBe(200);
  });

  it('reactivating an archived service whose models all exist works', async () => {
    const { call } = await published();
    await moveTo(call, 'archived');

    const reactivated = await moveTo(call, 'active');

    expect(reactivated.status).toBe(200);
    expect(await json(reactivated)).toMatchObject({ state: 'active' });
  });
});

describe('the dataset list', () => {
  it("counts only the tenant's own services that read each dataset", async () => {
    const { platform, call } = await boot();
    const reading = (tenant: string, id: string) =>
      service({ tenant, id, spec: { knowledge: { datasets: [{ dataset: 'digdir/kudos' }] } } });
    for (const [tenant, id] of [
      [digdir, 'svar'],
      [digdir, 'svar-to'],
      [other, 'svar-annen'],
    ] as const)
      expect(
        (await platform.definitions.publish(reading(tenant, id), 'test', 'test', files)).ok,
      ).toBe(true);
    const countOf = async (tenant: string, who: string) =>
      (
        await json<{ data: { id: string; usedByCount: number }[] }>(
          await call(`/tenants/${tenant}/datasets`, who),
        )
      ).data.find((d) => d.id === 'digdir/kudos')?.usedByCount;

    expect(await countOf(digdir, 'kari')).toBe(2);
    expect(await countOf(other, 'ola')).toBe(1);
  });
});

describe('ingestion pipelines', () => {
  const pipeline = {
    id: 'nettsider',
    name: 'Nettsidene',
    source: { kind: 'website', sitemap: 'https://www.digdir.no/sitemap.xml' },
    chunking: { minimumLength: 10, maximumLength: 20 },
  };

  it('creating a pipeline answers 201 and unknown pipelines answer 404 to execute and delete', async () => {
    const { call } = await boot();
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;

    const created = await call(base, 'drift', { body: pipeline });
    const executed = await call(`${base}/finnes-ikke/execute`, 'drift', { method: 'POST' });
    const removed = await call(`${base}/finnes-ikke`, 'drift', { method: 'DELETE' });

    expect(created.status).toBe(201);
    expect([executed.status, removed.status]).toEqual([404, 404]);
    expect(executed.headers.get('content-type')).toContain('application/problem+json');
  });

  it("never shows who at the platform started a platform dataset's last run to an organisation", async () => {
    const { call } = await boot({ ingestion: new InMemoryIngestionBackend() });
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', { body: pipeline });
    await call(`${base}/nettsider/execute`, 'drift', { body: {} });

    const listed = await json<{ data: { id: string; lastExecution: unknown }[] }>(
      await call(`/tenants/${other}/datasets`, 'ola'),
    );
    const kudos = listed.data.find((d) => d.id === 'digdir/kudos');

    expect(kudos?.lastExecution).toEqual(
      expect.objectContaining({ startedAt: expect.any(String) }),
    );
    expect(kudos?.lastExecution).not.toHaveProperty('startedBy');
    expect(kudos?.lastExecution).not.toHaveProperty('startedByName');
  });

  it('returns status, documents and the last run for platform datasets on the operator dataset list', async () => {
    const { call } = await boot({ ingestion: new InMemoryIngestionBackend() });
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', { body: pipeline });
    await call(`${base}/nettsider/execute`, 'drift', { body: {} });

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call('/operator/datasets', 'drift'),
    );
    const kudos = listed.data.find((d) => d.id === 'digdir/kudos');

    expect(kudos).toMatchObject({
      fullId: 'digdir/kudos',
      state: expect.any(String),
      source: 'website',
      documents: null,
      owner: expect.objectContaining({ tenant: expect.any(String) }),
      lastExecution: expect.objectContaining({
        startedAt: expect.any(String),
        failed: expect.any(Number),
      }),
    });
  });

  it('marks platform datasets editable and names who started the last run on the operator dataset list', async () => {
    const { call } = await boot({ ingestion: new InMemoryIngestionBackend() });
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', { body: pipeline });
    await call(`${base}/nettsider/execute`, 'drift', { body: {} });

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call('/operator/datasets', 'drift'),
    );
    const kudos = listed.data.find((d) => d.id === 'digdir/kudos');

    expect(kudos?.editable).toBe(true);
    expect(kudos?.lastExecution).toEqual(
      expect.objectContaining({ startedBy: expect.any(String) }),
    );
  });

  it("gives other organisations' datasets their engine but no status on the operator dataset list", async () => {
    const { call } = await boot();
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: { id: 'veiledere', name: 'Veiledere', endpoint: 'sok', residency: 'eu' },
    });

    const listed = await json<{ data: Record<string, unknown>[] }>(
      await call('/operator/datasets', 'drift'),
    );
    const theirs = listed.data.find((d) => d.fullId === `${digdir}/veiledere`);

    expect(theirs).toMatchObject({ engine: 'http-search', engineTitle: expect.any(String) });
    expect(theirs).not.toHaveProperty('lastExecution');
    expect(theirs).not.toHaveProperty('documents');
  });

  it('refuses the operator dataset list to a non-operator', async () => {
    const { call } = await boot();

    expect((await call('/operator/datasets', 'kari')).status).toBe(403);
  });

  it("returns each dataset's engine on both dataset lists", async () => {
    const { call } = await boot();

    const operators = await json<{ data: Record<string, unknown>[] }>(
      await call('/operator/datasets', 'drift'),
    );
    const tenants = await json<{ data: Record<string, unknown>[] }>(
      await call(`/tenants/${digdir}/datasets`, 'kari'),
    );

    for (const listed of [operators, tenants])
      expect(listed.data.find((d) => d.fullId === 'digdir/kudos')).toMatchObject({
        engine: 'http-search',
        engineTitle: expect.any(String),
      });
  });

  it('pipeline versions mark the version that removed the pipeline as deleted', async () => {
    const { call } = await boot();
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', { body: pipeline });
    await call(`${base}/nettsider`, 'drift', { method: 'DELETE' });

    const versions = await json<{ data: { version: number; deleted: boolean }[] }>(
      await call(`${base}/nettsider/versions`, 'drift'),
    );

    expect(versions.data.map((v) => [v.version, v.deleted])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('lets an operator create, update and list a dataset pipeline, refusing a duplicate, a bad spec and an employee', async () => {
    const { call } = await boot();
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;

    expect((await call(base, 'drift', { body: pipeline })).status).toBe(201);
    expect((await call(base, 'drift', { body: pipeline })).status).toBe(409);
    expect(
      (
        await call(`${base}/nettsider`, 'drift', {
          method: 'PUT',
          body: { ...pipeline, parallelism: 4 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(`${base}/nettsider`, 'drift', {
          method: 'PUT',
          body: { name: 'x', source: { kind: 'ftp' } },
        })
      ).status,
    ).toBe(400);
    const listed = await json<{ data: { id: string; version: number }[] }>(
      await call(base, 'drift'),
    );
    expect(listed.data).toEqual([expect.objectContaining({ id: 'nettsider', version: 2 })]);
    expect((await call(base, 'kari')).status).toBe(403);
    expect((await call(base, 'kari', { body: { ...pipeline, id: 'annen' } })).status).toBe(403);
  });

  it('refuses a Kudos pipeline that would read the whole archive, and tells when a scheduled one runs', async () => {
    const { call } = await boot();
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;

    const unbounded = await call(base, 'drift', {
      body: { id: 'kudos', name: 'Kudos', source: { kind: 'kudos' } },
    });
    expect(unbounded.status).toBe(422);
    expect(await json(unbounded)).toMatchObject({
      title: expect.stringContaining('dokumenttyper, en startdato eller navngitte dokumenter'),
    });

    const saved = await call(base, 'drift', {
      body: {
        id: 'kudos',
        name: 'Kudos',
        source: { kind: 'kudos', types: ['Tildelingsbrev'], orgs: ['Digdir'] },
        schedule: 'weekly',
      },
    });
    expect(saved.status).toBe(201);
    const nextRunAt = (await json<{ nextRunAt: string }>(saved)).nextRunAt;
    expect(nextRunAt).toMatch(/^\d{4}-\d{2}-\d{2}T0[12]:00:00\.000Z$/);
    expect(await json(await call(`${base}/kudos`, 'drift'))).toMatchObject({
      spec: { schedule: 'weekly' },
      nextRunAt,
    });
    expect(await json(await call(base, 'drift'))).toMatchObject({ data: [{ nextRunAt }] });
    expect(await json(await call(`${base}/kudos/executions`, 'drift'))).toMatchObject({
      data: [],
      nextRunAt,
    });
  });

  it('clears the description of a dataset when a PUT sends it as null', async () => {
    const { call } = await boot();
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'veiledere',
        name: 'Veiledere',
        description: 'Gammel tekst',
        endpoint: 'sok',
        residency: 'eu',
      },
    });

    const cleared = await call(`/tenants/${digdir}/datasets/veiledere`, 'kari', {
      method: 'PUT',
      body: { description: null },
    });
    const read = await json<Record<string, unknown>>(
      await call(`/tenants/${digdir}/datasets/veiledere`, 'kari'),
    );

    expect(cleared.status).toBe(200);
    expect(read).toMatchObject({ name: 'Veiledere' });
    expect(read).not.toHaveProperty('description');
  });

  it('creates a dataset from the portal shape with a slug id and merges name and description on PUT', async () => {
    const { call } = await boot();
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    const created = await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: { name: 'Søknader og veiledere', endpoint: 'sok', residency: 'eu' },
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      id: 'soknader-og-veiledere',
      fullId: `${digdir}/soknader-og-veiledere`,
      index: { endpoint: `${digdir}/sok` },
    });
    const again = await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: { name: 'Søknader og veiledere', endpoint: 'sok', residency: 'eu' },
    });
    expect(await json(again)).toMatchObject({ id: 'soknader-og-veiledere-2' });

    const renamed = await call(`/tenants/${digdir}/datasets/soknader-og-veiledere`, 'kari', {
      method: 'PUT',
      body: { name: 'Veiledere', description: 'Veiledere for søkere' },
    });
    expect(renamed.status).toBe(200);
    expect(
      await json(await call(`/tenants/${digdir}/datasets/soknader-og-veiledere`, 'kari')),
    ).toMatchObject({
      name: 'Veiledere',
      description: 'Veiledere for søkere',
      residency: 'eu',
      index: { endpoint: `${digdir}/sok` },
      source: 'endpoint',
      lastExecution: null,
    });
    expect(
      (
        await call(`/tenants/${digdir}/datasets/soknader-og-veiledere`, 'kari', {
          method: 'PUT',
          body: { name: 'Uten grunn' },
          reason: null,
        })
      ).status,
    ).toBe(400);
  });

  it('shows the token usage of a pipeline execution only with view-usage', async () => {
    const memory = new InMemoryIngestionBackend(() => [
      { key: 'a', text: 'Digdir har ansvar for felles løsninger.' },
    ]);
    const backend: IngestionBackend = {
      name: memory.name,
      available: memory.available,
      run: async (job, signal) => ({
        ...(await memory.run(job, signal)),
        usage: { embedding: { inputTokens: 40, costMicroNok: 2 } },
      }),
    };
    const { call } = await boot({ ingestion: backend });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;
    await call(base, 'kari', { body: pipeline });
    await call(`${base}/nettsider/execute`, 'kari', { body: {} });
    await new Promise((r) => setTimeout(r, 10));

    const reportFor = async (who: string) =>
      (
        await json<{ data: { report?: Record<string, unknown> }[] }>(
          await call(`${base}/nettsider/executions`, who),
        )
      ).data[0]?.report;

    expect(await reportFor('erik')).toMatchObject({ stored: 1 });
    expect(await reportFor('erik')).not.toHaveProperty('usage');
    expect(await reportFor('kari')).toHaveProperty('usage');
  });

  it('sending back is audited and needs the dataset right', async () => {
    const runs = new Map<string, Execution>();
    const sentBack: { execution: string; by: string; reason: string }[] = [];
    const store: JobRunStore = {
      start: async (input) => {
        const run: Execution = { ...input, status: 'running', runsAsJobs: true };
        runs.set(run.id, run);
        return { ok: true, value: run };
      },
      cancel: async () => undefined,
      redrive: async (input) => {
        const run = runs.get(input.execution);
        if (!run || run.status !== 'failed')
          return { ok: false, message: 'only an ended run that runs as jobs can be sent back' };
        sentBack.push({ execution: input.execution, by: input.by, reason: input.reason });
        const reopened: Execution = { ...run, status: 'running', admittedAt: input.at };
        runs.set(run.id, reopened);
        return { ok: true, value: reopened };
      },
      readmit: async () => ({ ok: false, message: 'not here' }),
      approve: async () => ({ ok: false, message: 'not here' }),
    };
    const { call, admin } = await boot({
      ingestion: new InMemoryIngestionBackend(),
      jobRuns: { runsAsJobs: (dataset) => dataset === `${digdir}/sider`, runs: store },
    });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;
    await call(base, 'kari', { body: pipeline });
    const started = await json<{ id: string }>(
      await call(`${base}/nettsider/execute`, 'erik', { body: {} }),
    );
    const run = runs.get(started.id);
    if (!run) throw new Error('the run was not started as jobs');
    runs.set(run.id, { ...run, status: 'failed', error: 'listing failed' });
    const redrive = `${base}/nettsider/executions/${run.id}/redrive`;

    expect((await call(redrive, 'siri', { body: {}, reason: 'Kudos svarer igjen' })).status).toBe(
      403,
    );
    expect((await call(redrive, 'erik', { body: {}, reason: null })).status).toBe(400);
    expect(sentBack).toEqual([]);

    const sent = await call(redrive, 'erik', { body: {}, reason: 'Kudos svarer igjen' });
    expect(sent.status).toBe(202);
    expect(await json(sent)).toMatchObject({ id: run.id, status: 'running' });
    expect(sentBack).toEqual([
      { execution: run.id, by: expect.stringContaining('erik'), reason: 'Kudos svarer igjen' },
    ]);
    expect(
      (await admin.audit(digdir)).filter((entry) => entry.action === 'platform.jobs.redrive'),
    ).toEqual([expect.objectContaining({ reason: 'Kudos svarer igjen' })]);

    expect((await call(redrive, 'erik', { body: {}, reason: 'Igjen' })).status).toBe(400);
  });

  /** A dataset whose run runs as jobs, started by a dataset manager, and its readmit route. */
  const readmitSetup = async () => {
    const runs = new Map<string, Execution>();
    const admitted: { execution: string; at: string }[] = [];
    const store: JobRunStore = {
      start: async (input) => {
        const run: Execution = { ...input, status: 'running', runsAsJobs: true };
        runs.set(run.id, run);
        return { ok: true, value: run };
      },
      cancel: async () => undefined,
      redrive: async () => ({ ok: false, message: 'not here' }),
      readmit: async (input) => {
        const run = runs.get(input.execution);
        if (!run) return { ok: false, message: 'no such run' };
        admitted.push({ execution: input.execution, at: input.at });
        const again: Execution = { ...run, admittedAt: input.at };
        runs.set(run.id, again);
        return { ok: true, value: again };
      },
      approve: async (input) => {
        const run = runs.get(input.execution);
        if (run?.status !== 'waiting') return { ok: false, message: 'only a run that waits' };
        const again: Execution = { ...run, status: 'running', approvedBy: input.by };
        runs.set(run.id, again);
        return { ok: true, value: again };
      },
    };
    const { call, admin } = await boot({
      ingestion: new InMemoryIngestionBackend(),
      jobRuns: { runsAsJobs: (dataset) => dataset === `${digdir}/sider`, runs: store },
    });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;
    await call(base, 'kari', { body: pipeline });
    const started = await json<{ id: string }>(
      await call(`${base}/nettsider/execute`, 'erik', { body: {} }),
    );
    const readmit = `${base}/nettsider/executions/${started.id}/readmit`;
    const stop = () => {
      const run = runs.get(started.id);
      if (run) runs.set(run.id, { ...run, status: 'waiting' });
    };
    return { call, admin, admitted, started, readmit, stop };
  };

  it('admitting a run again is audited with who and why', async () => {
    const { call, admin, admitted, started, readmit } = await readmitSetup();

    expect(
      (await call(readmit, 'siri', { body: {}, reason: 'Fyllingen tar lenger tid' })).status,
    ).toBe(403);
    expect((await call(readmit, 'erik', { body: {}, reason: null })).status).toBe(400);
    expect(admitted).toEqual([]);

    const again = await call(readmit, 'erik', { body: {}, reason: 'Fyllingen tar lenger tid' });
    expect(again.status).toBe(200);
    expect(await json(again)).toMatchObject({ id: started.id, status: 'running' });
    expect(admitted).toEqual([{ execution: started.id, at: expect.any(String) }]);
    expect(
      (await admin.audit(digdir)).filter((entry) => entry.action === 'platform.jobs.readmit'),
    ).toEqual([
      expect.objectContaining({
        reason: 'Fyllingen tar lenger tid',
        actor: expect.stringContaining('erik'),
      }),
    ]);
  });

  it("only a dataset manager in the dataset's organisation can approve, and the approval is audited", async () => {
    const { call, admin, started, stop } = await readmitSetup();
    stop();
    const approve = `/tenants/${digdir}/datasets/sider/pipelines/nettsider/executions/${started.id}/approve`;
    const reason = 'Kilden er ryddet, endringene er ventet';

    // Someone from another organisation is not told the dataset exists.
    expect((await call(approve, 'ola', { body: {}, reason })).status).toBe(404);
    for (const who of ['siri', 'nokkel'])
      expect((await call(approve, who, { body: {}, reason })).status, who).toBe(403);
    expect((await call(approve, 'erik', { body: {}, reason: null })).status).toBe(400);
    const approved = await call(approve, 'erik', { body: {}, reason });
    expect(approved.status).toBe(200);
    expect(await json(approved)).toMatchObject({ id: started.id, status: 'running' });
    expect(
      (await admin.audit(digdir)).filter((entry) => entry.action === 'platform.pipeline.approve'),
    ).toEqual([expect.objectContaining({ reason, actor: expect.stringContaining('erik') })]);
    expect((await call(approve, 'erik', { body: {}, reason })).status).toBe(409);
  });

  it('a key not granted the dataset cannot cancel its run or send it back', async () => {
    const { call, started } = await readmitSetup();
    const run = `/tenants/${digdir}/datasets/sider/pipelines/nettsider/executions/${started.id}`;

    for (const action of ['cancel', 'redrive'])
      expect(
        (await call(`${run}/${action}`, 'nokkel', { body: {}, reason: 'Fyllingen tar lenger tid' }))
          .status,
        action,
      ).toBe(403);
  });

  it('a key not granted the dataset cannot delete its pipeline', async () => {
    const { call } = await readmitSetup();
    const at = `/tenants/${digdir}/datasets/sider/pipelines/nettsider`;

    expect(
      (await call(at, 'nokkel', { method: 'DELETE', reason: 'Kilden er avviklet nå' })).status,
    ).toBe(403);
    expect((await call(at, 'erik')).status).toBe(200);
  });

  it('a key not granted the dataset cannot admit its run again', async () => {
    const { call, admitted, readmit } = await readmitSetup();

    expect(
      (await call(readmit, 'nokkel', { body: {}, reason: 'Fyllingen tar lenger tid' })).status,
    ).toBe(403);
    expect(admitted).toEqual([]);
  });

  it("lists a failed run's error in the language the request names", async () => {
    const error =
      'the source refused the listing, and sending the run back gets the same answer: JSONL line 2 is not valid JSON';
    class Refusing extends InMemoryIngestionBackend {
      override run(): ReturnType<InMemoryIngestionBackend['run']> {
        return Promise.reject(new SourceRefused('JSONL line 2 is not valid JSON'));
      }
    }
    const { app, call } = await boot({ ingestion: new Refusing() });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: { id: 'sider', name: 'Sider', residency: 'norway', collection: { endpoint: 'sok' } },
    });
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;
    await call(base, 'kari', { body: pipeline });
    await call(`${base}/nettsider/execute`, 'kari', { body: {} });
    const errorIn = async (language?: string) => {
      const response = await app.request(`${base}/nettsider/executions`, {
        headers: {
          authorization: 'Bearer kari',
          ...(language ? { 'accept-language': language } : {}),
        },
      });
      return (await json<{ data: { error?: string }[] }>(response)).data[0]?.error;
    };

    await vi.waitFor(async () => expect(await errorIn()).toBe(error));
    expect(await errorIn('en')).toBe(error);
    expect(await errorIn('nb')).toBe(
      'kilden avviste innlesingen, og å sende kjøringen tilbake gir samme svar: JSONL-linje 2 er ikke gyldig JSON',
    );
  });

  it('runs a pipeline on the pluggable backend and records the execution', async () => {
    const backend = new InMemoryIngestionBackend(() => [
      { key: 'a', text: 'Digdir har ansvar for felles løsninger.' },
      { key: 'b', text: 'kort' },
    ]);
    const { call, platform } = await boot({ ingestion: backend });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    const dataset = await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });
    expect(dataset.status).toBe(201);
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;
    await call(base, 'kari', { body: pipeline });

    const started = await call(`${base}/nettsider/execute`, 'kari', { body: {} });
    expect(started.status).toBe(202);
    const execution = await json<{ id: string; status: string }>(started);
    expect(execution.status).toBe('running');
    await new Promise((r) => setTimeout(r, 10));

    const runs = await json<{ data: { status: string; report: unknown }[] }>(
      await call(`${base}/nettsider/executions`, 'kari'),
    );
    expect(runs.data[0]).toMatchObject({ status: 'succeeded', report: { stored: 1, skipped: 1 } });
    expect(backend.indexes.get(`${digdir}/sider-chunks`)?.size).toBe(2);
    expect(backend.jobs[0]?.target).toMatchObject({
      dataset: `${digdir}/sider`,
      endpoint: `${digdir}/sok`,
    });
    expect(platform.ingestion.backend.available).toBe(true);
    expect((await call(`/tenants/${other}/datasets/sider/pipelines`, 'ola')).status).toBe(404);
  });

  it("names a folder run's skipped file without its folders, in its runs and on the dataset", async () => {
    const backend = new InMemoryIngestionBackend(() => [
      { key: 'personal/hemmelig-mappe/notat.docx', text: '' },
    ]);
    const { call, platform } = await boot({ ingestion: backend });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: { id: 'sider', name: 'Sider', residency: 'norway', collection: { endpoint: 'sok' } },
    });
    const base = `/tenants/${digdir}/datasets/sider`;
    await call(`${base}/pipelines`, 'kari', { body: pipeline });
    await call(`${base}/pipelines/nettsider/execute`, 'kari', { body: {} });
    // Only an operator saves a folder pipeline, so the saved one is read as a folder's here.
    const { ingestion } = platform;
    const list = ingestion.list.bind(ingestion);
    const asFolder = async (...args: Parameters<typeof list>) =>
      (await list(...args)).map((p) => ({
        ...p,
        spec: { ...p.spec, source: { kind: 'folder', path: 'docs' } as never },
      }));
    vi.spyOn(ingestion, 'list').mockImplementation(asFolder);
    vi.spyOn(ingestion, 'get').mockImplementation(async (scope, dataset, id) =>
      (await asFolder(scope, dataset)).find((p) => p.id === id),
    );

    const skipped = [{ document: 'notat.docx', reason: 'no_text' }];
    await vi.waitFor(async () =>
      expect(
        await json(await call(`${base}/pipelines/nettsider/executions`, 'kari')),
      ).toMatchObject({ data: [{ report: { skippedDocuments: skipped } }] }),
    );
    expect(await json(await call(base, 'kari'))).toMatchObject({ skipped });
  });

  it('refuses a tenant pipeline whose phrase models are unreleased', async () => {
    const { call, platform } = await boot();
    await platform.catalog.publish({
      kind: 'model',
      scope: 'platform',
      id: 'fake/ny',
      spec: { endpoint: 'fake', deployment: 'ny', residency: 'norway', release: 'candidate' },
      by: 'operator:test:drift',
      reason: 'ny modell',
    });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });
    const base = `/tenants/${digdir}/datasets/sider/pipelines`;

    const refused = await call(base, 'kari', {
      body: { ...pipeline, phrases: { model: 'fake/gpt', fallbackModel: 'fake/ny' } },
    });
    const saved = await call(base, 'kari', {
      body: { ...pipeline, phrases: { model: 'fake/gpt' } },
    });

    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      errors: [{ path: 'spec.phrases.fallbackModel' }],
    });
    expect(saved.status).toBe(201);
  });
});

describe("refreshing a dataset's fields", () => {
  it('lets only an operator start a backfill and audits who started it', async () => {
    const sent: { tenant: string; dataset: string; fill: string }[] = [];
    const { call, admin } = await boot({
      jobRuns: {
        runsAsJobs: () => false,
        runs: {} as unknown as JobRunStore,
        refreshFields: async (input) => {
          sent.push(input);
        },
      },
    });
    const fields = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/fields`;
    const body = { fill: 'kudos-org-numbers' };

    const byEmployee = await call(fields, 'erik', { body, reason: 'Fyll organisasjonsnumre' });
    const withoutReason = await call(fields, 'drift', { body, reason: null });
    const unknownFill = await call(fields, 'drift', {
      body: { fill: 'alt' },
      reason: 'Fyll organisasjonsnumre',
    });
    const started = await call(fields, 'drift', { body, reason: 'Fyll organisasjonsnumre' });

    expect(byEmployee.status).toBe(403);
    expect(withoutReason.status).toBe(400);
    expect(unknownFill.status).toBe(400);
    expect(started.status).toBe(202);
    expect(sent).toEqual([
      { tenant: 'platform', dataset: 'digdir/kudos', fill: 'kudos-org-numbers' },
    ]);
    expect((await admin.audit()).filter((e) => e.action === 'platform.knowledge.fields')).toEqual([
      expect.objectContaining({
        outcome: 'rejected',
        target: 'dataset:digdir/kudos',
        actor: expect.stringContaining('drift'),
      }),
      expect.objectContaining({
        outcome: 'applied',
        target: 'dataset:digdir/kudos',
        reason: 'Fyll organisasjonsnumre',
        actor: expect.stringContaining('drift'),
      }),
    ]);
  });
});

describe('refusing a refresh of fields', () => {
  const fields = (dataset: string) => `/operator/datasets/${encodeURIComponent(dataset)}/fields`;
  const body = { fill: 'kudos-org-numbers' };
  const reason = 'Fyll organisasjonsnumre';

  it('refuses a backfill while a run of the dataset is open', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    class Holding extends InMemoryIngestionBackend {
      override async run(...args: Parameters<InMemoryIngestionBackend['run']>) {
        await held;
        return super.run(...args);
      }
    }
    const sent: unknown[] = [];
    const { call } = await boot({
      ingestion: new Holding(),
      jobRuns: {
        runsAsJobs: () => false,
        runs: {} as unknown as JobRunStore,
        refreshFields: async (input) => void sent.push(input),
      },
    });
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', {
      body: {
        id: 'nettsider',
        name: 'Nettsidene',
        source: { kind: 'website', sitemap: 'https://www.digdir.no/sitemap.xml' },
        chunking: { minimumLength: 10, maximumLength: 20 },
      },
    });
    await call(`${base}/nettsider/execute`, 'drift', { body: {} });

    const whileOpen = await call(fields('digdir/kudos'), 'drift', { body, reason });
    release();

    expect(whileOpen.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('refuses a backfill while the run of a deleted pipeline is open', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    class Holding extends InMemoryIngestionBackend {
      override async run(...args: Parameters<InMemoryIngestionBackend['run']>) {
        await held;
        return super.run(...args);
      }
    }
    const sent: unknown[] = [];
    const { call } = await boot({
      ingestion: new Holding(),
      jobRuns: {
        runsAsJobs: () => false,
        runs: {} as unknown as JobRunStore,
        refreshFields: async (input) => void sent.push(input),
      },
    });
    const base = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/pipelines`;
    await call(base, 'drift', {
      body: {
        id: 'nettsider',
        name: 'Nettsidene',
        source: { kind: 'website', sitemap: 'https://www.digdir.no/sitemap.xml' },
        chunking: { minimumLength: 10, maximumLength: 20 },
      },
    });
    await call(`${base}/nettsider/execute`, 'drift', { body: {} });
    await call(`${base}/nettsider`, 'drift', { method: 'DELETE', reason });

    const whileOpen = await call(fields('digdir/kudos'), 'drift', { body, reason });
    release();

    expect(whileOpen.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("refuses a backfill of a tenant's dataset", async () => {
    const sent: unknown[] = [];
    const { call } = await boot({
      jobRuns: {
        runsAsJobs: () => false,
        runs: {} as unknown as JobRunStore,
        refreshFields: async (input) => void sent.push(input),
      },
    });
    await call(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: tenantEndpoint,
    });
    await call(`/tenants/${digdir}/datasets`, 'kari', {
      body: {
        id: 'sider',
        name: 'Sider',
        residency: 'norway',
        collection: {
          endpoint: 'sok',
        },
      },
    });

    const refused = await call(fields(`${digdir}/sider`), 'drift', { body, reason });

    expect(refused.status).toBe(404);
    expect(sent).toEqual([]);
  });
});

describe('test set write API', () => {
  const firstCase = {
    split: 'validation',
    input: 'Hva er Digdir?',
    expected: { answerPattern: 'Digdir' },
  };

  it('creates a test set, upserts and removes cases as new versions, and validates', async () => {
    const { call, platform } = await boot();
    const created = await call(`/tenants/${digdir}/test-sets`, 'kari', {
      body: {
        id: 'grunnleggende',
        name: 'Grunnleggende',
        service: 'svar',
        cases: [{ id: 'c1', ...firstCase }],
      },
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({ id: 'grunnleggende', metadata: { version: 1 } });
    expect(
      (
        await call(`/tenants/${digdir}/test-sets`, 'kari', {
          body: { id: 'grunnleggende', name: 'x', cases: [] },
        })
      ).status,
    ).toBe(400);

    const added = await call(`/tenants/${digdir}/test-sets/grunnleggende/cases/c2`, 'kari', {
      method: 'PUT',
      body: { split: 'train', input: 'Hva gjør Altinn?' },
    });
    expect(await json(added)).toMatchObject({
      metadata: { version: 2 },
      spec: { cases: [{ id: 'c1' }, { id: 'c2' }] },
    });
    const bad = await call(`/tenants/${digdir}/test-sets/grunnleggende/cases/c3`, 'kari', {
      method: 'PUT',
      body: { split: 'sometimes', input: 'x' },
    });
    expect(bad.status).toBe(400);
    const removed = await call(`/tenants/${digdir}/test-sets/grunnleggende/cases/c1`, 'kari', {
      method: 'DELETE',
    });
    expect(await json(removed)).toMatchObject({
      metadata: { version: 3 },
      spec: { cases: [{ id: 'c2' }] },
    });
    const emptied = await call(`/tenants/${digdir}/test-sets/grunnleggende/cases/c2`, 'kari', {
      method: 'DELETE',
    });
    expect(emptied.status).toBe(200);
    expect(await json(emptied)).toMatchObject({ metadata: { version: 4 }, spec: { cases: [] } });
    const renamed = await call(`/tenants/${digdir}/test-sets/grunnleggende`, 'kari', {
      method: 'PUT',
      body: { name: 'Basis' },
    });
    expect(await json(renamed)).toMatchObject({ metadata: { name: 'Basis', version: 5 } });

    expect(
      await json(await call(`/tenants/${digdir}/test-sets/grunnleggende?version=1`, 'kari')),
    ).toMatchObject({
      spec: { cases: [{ id: 'c1' }] },
    });
    expect(
      (await platform.evalStores.testSets.list(digdir)).map((s) => s.metadata.version),
    ).toEqual([5]);
    expect((await call(`/tenants/${digdir}/test-sets`, 'ola', { body: { id: 'x' } })).status).toBe(
      404,
    );
  });
});

describe('gates', () => {
  const gate = { metric: 'judge.helpfulness', kind: 'threshold', threshold: 0.7 };

  it('saves a tenant gate that fails on any decrease and only reports', async () => {
    const { call } = await boot();
    const reporting = {
      metric: 'judge.claim-support',
      kind: 'no-decrease',
      maxRegression: 0,
      mode: 'report',
    };

    expect(
      (
        await call(`/tenants/${digdir}/gates/belegg`, 'kari', {
          method: 'PUT',
          body: reporting,
        })
      ).status,
    ).toBe(200);
    const listed = await json<{ data: { id: string; spec: unknown }[] }>(
      await call(`/tenants/${digdir}/gates`, 'kari'),
    );
    expect(listed.data.find((g) => g.id === 'belegg')?.spec).toMatchObject(reporting);
  });

  it('lets a tenant define its own gate, keeps built-ins fixed and refuses unknown gates at publish', async () => {
    const { call, platform } = await boot();
    expect(
      (await call(`/tenants/${digdir}/gates/hjelpsom`, 'kari', { method: 'PUT', body: gate }))
        .status,
    ).toBe(200);
    expect(
      (await call(`/tenants/${digdir}/gates/recall-at-10`, 'kari', { method: 'PUT', body: gate }))
        .status,
    ).toBe(400);
    expect((await call('/operator/gates/recall-at-10', 'drift', { method: 'DELETE' })).status).toBe(
      400,
    );
    expect(
      (
        await call(`/tenants/${digdir}/gates/streng`, 'kari', {
          method: 'PUT',
          body: { ...gate, mandatory: true },
        })
      ).status,
    ).toBe(400);

    const listed = await json<{ data: { id: string; builtin: boolean; editable: boolean }[] }>(
      await call(`/tenants/${digdir}/gates`, 'kari'),
    );
    expect(listed.data.find((g) => g.id === 'hjelpsom')).toMatchObject({
      editable: true,
      builtin: false,
    });
    expect(listed.data.find((g) => g.id === 'recall-at-10')).toMatchObject({
      builtin: true,
      editable: false,
    });
    expect(
      (
        await json<{ data: { id: string }[] }>(await call(`/tenants/${other}/gates`, 'ola'))
      ).data.map((g) => g.id),
    ).not.toContain('hjelpsom');

    const known = await platform.definitions.publish(
      service({ spec: { evaluation: { testSets: [], gates: ['hjelpsom'] } } }),
      'test',
      'test',
      files,
    );
    expect(known.ok).toBe(true);
    const unknown = await platform.definitions.publish(
      service({ tenant: other, spec: { evaluation: { testSets: [], gates: ['hjelpsom'] } } }),
      'test',
      'test',
      files,
    );
    expect(JSON.stringify(unknown)).toContain('unknown gate hjelpsom');
  });

  it('applies a mandatory platform gate to every evaluated service, which the service cannot drop', async () => {
    const { call, platform } = await boot();
    await platform.definitions.publish(service(), 'test', 'first', files);
    expect(
      (
        await call('/operator/gates/kvalitet', 'drift', {
          method: 'PUT',
          body: { ...gate, mandatory: true },
        })
      ).status,
    ).toBe(200);

    const evaluated = await platform.definitions.publish(
      service({ spec: { evaluation: { testSets: ['grunnleggende'], gates: [] } } }),
      'test',
      'second',
      files,
    );
    expect(JSON.stringify(evaluated)).toContain('kvalitet on grunnleggende');
    const unevaluated = await platform.definitions.publish(
      service({ spec: { purpose: 'Svarer veldig kort' } }),
      'test',
      'third',
      files,
    );
    expect(unevaluated.ok).toBe(true);
  });
});

describe('guardrail rules', () => {
  it('runs a tenant regex rule referenced by the service and refuses unknown rule references at publish', async () => {
    const { call, platform } = await boot();
    const saved = await call(`/tenants/${digdir}/guardrail-rules/saksnummer`, 'kari', {
      method: 'PUT',
      body: {
        kind: 'regex',
        pattern: 'sak \\d{4}/\\d+',
        message: 'Vi svarer ikke om enkeltsaker.',
      },
    });
    expect(saved.status).toBe(200);
    expect(
      (
        await call(`/tenants/${digdir}/guardrail-rules/x`, 'kari', {
          method: 'PUT',
          body: { kind: 'regex', pattern: '(' },
        })
      ).status,
    ).toBe(400);

    const unknown = await platform.definitions.publish(
      service({ spec: { guardrails: { 'custom-rules': ['finnes-ikke'] } } }),
      'test',
      'test',
      files,
    );
    expect(JSON.stringify(unknown)).toContain('unknown guardrail rule finnes-ikke');
    const published = await platform.definitions.publish(
      service({ spec: { guardrails: { 'custom-rules': ['saksnummer'] } } }),
      'test',
      'test',
      files,
    );
    expect(published.ok).toBe(true);

    expect((await ask(platform, 'Hva skjedde i sak 2024/113?'))?.text).toBe(
      'Vi svarer ikke om enkeltsaker.',
    );
    expect((await ask(platform, 'Hva er Digdir?'))?.text).toBe('Et kort svar.');
  });

  it('applies a mandatory platform rule to services that do not list it, and only operators make rules mandatory', async () => {
    const { call, platform } = await boot({ answer: 'Ring 22 22 22 22 for hjelp.' });
    expect(
      (
        await call(`/tenants/${digdir}/guardrail-rules/telefon`, 'kari', {
          method: 'PUT',
          body: { kind: 'regex', pattern: 'x', mandatory: true },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('/operator/guardrail-rules/telefon', 'drift', {
          method: 'PUT',
          body: {
            kind: 'regex',
            pattern: '\\d{2} \\d{2} \\d{2} \\d{2}',
            stage: 'output',
            action: 'mask',
            mandatory: true,
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (await call(`/tenants/${digdir}/guardrail-rules/telefon`, 'kari', { method: 'DELETE' }))
        .status,
    ).toBe(400);
    await platform.definitions.publish(service(), 'test', 'test', files);

    expect((await ask(platform, 'Hvem kan jeg ringe?'))?.text).toBe('Ring [fjernet] for hjelp.');
    const listed = await json<{
      data: { id: string; mandatory: boolean }[];
      kinds: string[];
      builtins: string[];
    }>(await call(`/tenants/${digdir}/guardrail-rules`, 'kari'));
    expect(listed.data).toEqual([expect.objectContaining({ id: 'telefon', mandatory: true })]);
    expect(listed.kinds).toEqual(['regex', 'denylist', 'llm-judge', 'mcp-check']);
    expect(listed.builtins).toContain('pii-before-model');
  });
});
