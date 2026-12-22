import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import {
  HttpStatusError,
  JsonlLineError,
  ResponseTooLarge,
  SourceRefused,
  WebsiteFetchFailed,
  type SourcePreview,
} from '@genai/ingest';
import { envSecrets } from '@genai/kernel';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import { localeMiddleware } from './i18n/index.js';
import { InMemoryIngestionBackend, type IngestionBackend } from './ingestion.js';

const digdir = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir };
const ola: Principal = { kind: 'employee', issuer: 'test', subject: 'ola', tenant: 'other' };

const footer: SourcePreview = {
  file: 'hf://datasets/kelkalot/every-ai-policy-ever/data/records.parquet',
  files: 1,
  columns: [
    { name: 'record_id', type: 'STRING' },
    { name: 'name', type: 'STRING' },
    { name: 'summary', type: 'STRING' },
  ],
  rowCount: 391,
  rows: [{ record_id: 'p0', name: 'Policy 0', summary: 'Says 0' }],
  missing: [],
  documents: [],
};

const boot = async (preview: NonNullable<IngestionBackend['preview']>) => {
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
      ingestion: Object.assign(new InMemoryIngestionBackend(), { preview }),
    },
    authenticate: async (request) => {
      const token = request.headers.get('authorization');
      if (token === 'Bearer kari') return { principal: kari };
      if (token === 'Bearer ola') return { principal: ola };
      return undefined;
    },
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  app.use('*', localeMiddleware);
  platform.mount(app, admin);
  const call = (path: string, body?: unknown, who = 'kari', language?: string) =>
    app.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(language ? { 'accept-language': language } : {}),
        authorization: `Bearer ${who}`,
        'content-type': 'application/json',
        'change-reason': 'Testendring',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const endpoint = await app.request(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, {
    method: 'PUT',
    headers: {
      authorization: 'Bearer kari',
      'content-type': 'application/json',
      'change-reason': 'Testendring',
    },
    body: JSON.stringify({
      engine: 'http-search',
      baseURL: 'https://sok.testetaten.example.no',
      auth: { kind: 'bearer', secret: `secret://tenant/${digdir}/search-token` },
    }),
  });
  expect(endpoint.status).toBe(200);
  const created = await call(`/tenants/${digdir}/datasets`, {
    id: 'policies',
    name: 'Every AI Policy Ever',
    residency: 'norway',
    index: { endpoint: 'sok' },
  });
  expect(created.status).toBe(201);
  return { call, url: `/tenants/${digdir}/datasets/policies/source-preview` };
};

const huggingface = {
  kind: 'parquet',
  huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
};

describe("a source's columns before saving (issue 1441)", () => {
  it("reads the source's columns and first rows for its own tenant and dataset", async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => footer);
    const { call, url } = await boot(preview);
    const response = await call(url, { source: huggingface, rows: 3 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ rowCount: 391, columns: footer.columns });
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'parquet', maxBytes: 1024 * 1024 * 1024 }),
      { tenant: digdir, dataset: `${digdir}/policies` },
      3,
      expect.any(AbortSignal),
    );
  });

  it('names each mapped column the file does not have, so the form refuses it before saving', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => ({
      ...footer,
      missing: ['titel'],
    }));
    const { call, url } = await boot(preview);
    const response = await call(url, {
      source: {
        ...huggingface,
        mapping: { fields: { id: 'record_id', title: 'titel', text: ['summary'] } },
      },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as SourcePreview;
    expect(body.missing).toEqual(['titel']);
    expect(body.columns.map((c) => c.name)).toEqual(['record_id', 'name', 'summary']);
  });

  it('refuses a source that is not a file source, or names no place to read, before reading anything', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => footer);
    const { call, url } = await boot(preview);
    expect((await call(url, { source: { kind: 'web', url: 'https://x.example' } })).status).toBe(
      422,
    );
    const none = await call(url, { source: { kind: 'parquet' } });
    expect(none.status).toBe(422);
    expect(JSON.stringify(await none.json())).toContain('source.url');
    expect(preview).not.toHaveBeenCalled();
  });

  it("says why a source cannot be read, and never another tenant's dataset", async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => {
      throw new WebsiteFetchFailed(
        'Website fetch host resolves to a private or reserved address: intranet.example.test',
        'private_address',
      );
    });
    const { call, url } = await boot(preview);
    const refused = await call(url, {
      source: { kind: 'parquet', url: 'https://intranet.example.test/a.parquet' },
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(await refused.json())).toContain('private or reserved');
    const foreign = await call(url, { source: huggingface }, 'ola');
    expect([403, 404]).toContain(foreign.status);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it('names the status a file answered with, never the address it was sent on to', async () => {
    const signed = 'https://cdn-lfs.example.test/repos/ab/cd?X-Amz-Signature=abc123';
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => {
      throw new HttpStatusError(
        404,
        `Website answered HTTP 404 for ${signed}`,
        undefined,
        undefined,
        signed,
      );
    });
    const { call, url } = await boot(preview);
    const response = await call(url, { source: huggingface }, 'kari', 'nb');
    expect(response.status).toBe(422);
    const text = JSON.stringify(await response.json());
    expect(text).toContain('Filen svarte med HTTP 404.');
    expect(text).not.toContain('cdn-lfs');
  });

  it('reads a JSONL source by its URL or upload for its own tenant and dataset (issue 1742)', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => ({
      ...footer,
      file: 'https://ki.norge.no/data/ki-tiltak.jsonl',
      refused: [{ line: 4, reason: 'not valid JSON' }],
    }));
    const { call, url } = await boot(preview);
    const jsonl = { kind: 'jsonl', url: 'https://ki.norge.no/data/ki-tiltak.jsonl' };
    const response = await call(url, { source: jsonl });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ refused: [{ line: 4 }] });
    const uploaded = await call(url, {
      source: { kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' } },
    });
    expect(uploaded.status).toBe(200);
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' } }),
      { tenant: digdir, dataset: `${digdir}/policies` },
      5,
      expect.any(AbortSignal),
    );
    const both = await call(url, { source: { ...jsonl, upload: { name: 'a.jsonl' } } });
    expect(both.status).toBe(422);
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it('gives the line a JSONL file failed on in bokmål, without the line itself', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => {
      throw new JsonlLineError(3, 'longer than 8388608 bytes');
    });
    const { call, url } = await boot(preview);
    const response = await call(
      url,
      { source: { kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' } } },
      'kari',
      'nb',
    );
    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(
      'JSONL-linje 3 er lengre enn 8388608 byte',
    );
  });

  it("refuses a selector other than tag, class, id and descendant by its field, in the API's words, before reading the page", async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => footer);
    const { call, url } = await boot(preview);
    const website = { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' };
    const errorsOf = async (source: Record<string, unknown>, language: string) => {
      const response = await call(url, { source: { ...website, ...source } }, 'kari', language);
      expect(response.status).toBe(422);
      return ((await response.json()) as { errors: unknown }).errors;
    };
    const select = { eea_stage: 'li:nth-child(2)' };
    expect(await errorsOf({ select }, 'en')).toEqual([
      {
        path: 'source.select.eea_stage',
        message: 'only tag, .class, #id and descendant selectors are read',
      },
    ]);
    expect(await errorsOf({ select }, 'nb')).toEqual([
      {
        path: 'source.select.eea_stage',
        message: 'bare velgere med tagg, .klasse, #id og etterkommer leses',
      },
    ]);
    expect(await errorsOf({ labels: { url: 'Lenke' } }, 'nb')).toEqual([
      { path: 'source.labels.url', message: 'url: er et felt kilden eller søket setter selv' },
    ]);
    expect(preview).not.toHaveBeenCalled();
  });

  it('answers a platform that cannot read file sources with a conflict', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => undefined);
    const { call, url } = await boot(preview);
    expect((await call(url, { source: huggingface })).status).toBe(409);
  });

  it('an error that is not about the file is a server error, and its words are not shown', async () => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => {
      throw new Error('connection to blob store refused at 10.1.2.3');
    });
    const { call, url } = await boot(preview);
    const response = await call(url, { source: huggingface });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('10.1.2.3');
  });

  it.each([
    [
      new WebsiteFetchFailed(
        'Website fetch resolved to a private or reserved address: intranet.example.test',
        'private_address',
      ),
      'Verten peker til en privat eller reservert adresse: intranet.example.test',
    ],
    [
      new ResponseTooLarge('Website response exceeds size limit of 1024 bytes'),
      'Svaret er større enn grensen på 1024 byte',
    ],
    [
      new SourceRefused(
        'Parquet pages compressed with LZ4 are not supported; use ZSTD, Snappy, gzip or Brotli',
      ),
      'Parquet-sider komprimert med LZ4 støttes ikke',
    ],
  ])('gives the reason a file could not be read in bokmål: %s', async (error, bokmal) => {
    const preview = vi.fn<NonNullable<IngestionBackend['preview']>>(async () => {
      throw error;
    });
    const { call, url } = await boot(preview);
    const response = await call(url, { source: huggingface }, 'kari', 'nb');
    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(bokmal);
  });
});
