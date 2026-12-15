import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { doclingKey } from '@genai/ingest';
import { envSecrets } from '@genai/kernel';
import {
  KnowledgeError,
  type ConversionState,
  type ConverterKey,
  type KnowledgeAdapter,
} from '@genai/port-knowledge';
import { memoryEngine } from '@genai/port-knowledge/testing';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';

const digdir = '991825827';
const other = '999888777';

const principals: Record<string, Principal> = {
  kari: {
    kind: 'employee',
    issuer: 'test',
    subject: 'kari',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['read', 'manage-datasets'] }],
  },
  ola: {
    kind: 'employee',
    issuer: 'test',
    subject: 'ola',
    tenant: other,
    authorizedFor: [{ org: other, actions: ['read', 'manage-datasets'] }],
  },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
};

const counted: ConversionState = {
  conversions: [
    {
      converter: 'docling',
      version: '2.146.0',
      settings: { pipeline: 'standard' },
      settingsHash: 'abc',
      derivation: { name: 'docling-pages', version: 1 },
      files: 3,
      refused: 1,
    },
  ],
  textLayerOnly: 2,
  short: 1,
  unmeasured: 0,
  failed: 4,
};

/** The memory engine as a knowledge server that counts conversions; the plain one keeps none. */
const countingEngine = (answer: () => Promise<ConversionState>) => {
  const engine = memoryEngine();
  const asked: { dataset: string; current: ConverterKey }[] = [];
  const adapter: KnowledgeAdapter = {
    ...engine.adapter,
    engine: 'counting',
    title: 'Counting',
    connect: (endpoint) => ({
      ...engine.adapter.connect(endpoint as never),
      conversionState: async (dataset, current) => {
        asked.push({ dataset: dataset.id, current });
        return answer();
      },
    }),
  } as KnowledgeAdapter;
  return { engine: { adapter, writer: { ...engine.writer, engine: 'counting' } }, asked };
};

const boot = async (answer: () => Promise<ConversionState> = async () => counted) => {
  const counting = countingEngine(answer);
  const platform = await createPlatform({
    catalogs: {
      models: { endpoints: {}, models: [] },
      knowledge: {
        endpoints: {
          kunnskap: { engine: 'counting', sharing: { tenants: '*' } },
          annet: { engine: 'memory', sharing: { tenants: '*' } },
        },
        datasets: [
          { id: 'digdir/kudos', endpoint: 'kunnskap', residency: 'norway' },
          { id: 'digdir/annet', endpoint: 'annet', residency: 'norway' },
          { id: 'digdir/delt', endpoint: 'kunnskap', residency: 'norway', tenants: [other] },
        ],
      },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({}),
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    authenticate: async (request) => {
      const principal = principals[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
    knowledgeEngines: [memoryEngine(), counting.engine],
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (path: string, as: string, body?: unknown) =>
    app.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        'change-reason': 'Testendring',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const own = async (tenant: string, as: string, id: string, endpoint = 'kunnskap') => {
    const created = await call(`/tenants/${tenant}/datasets`, as, {
      id,
      name: id,
      endpoint,
      residency: 'norway',
    });
    expect(created.status, await created.clone().text()).toBe(201);
  };
  return { call, own, asked: counting.asked };
};

describe("a dataset's conversion state", () => {
  it("answers an organisation's own dataset with its counts, read with this release's Docling", async () => {
    const { call, own, asked } = await boot();
    await own(digdir, 'kari', 'filer');
    const response = await call(`/tenants/${digdir}/datasets/filer/conversions`, 'kari');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(counted);
    expect(asked).toEqual([{ dataset: `${digdir}/filer`, current: doclingKey }]);
  });

  it("another tenant's dataset answers 404 on the conversions route", async () => {
    const { call, own, asked } = await boot();
    await own(digdir, 'kari', 'filer');
    for (const path of [
      `/tenants/${other}/datasets/filer/conversions`,
      `/tenants/${other}/datasets/${encodeURIComponent(`${digdir}/filer`)}/conversions`,
    ])
      expect((await call(path, 'ola')).status, path).toBe(404);
    // Nor through the operator route, which is for platform datasets.
    expect(
      (
        await call(
          `/operator/datasets/${encodeURIComponent(`${digdir}/filer`)}/conversions`,
          'drift',
        )
      ).status,
    ).toBe(404);
    expect(asked).toEqual([]);
  });

  it('a dataset not on the knowledge server answers 404 on the conversions route', async () => {
    const { call, own } = await boot();
    await own(digdir, 'kari', 'andre', 'annet');
    expect((await call(`/tenants/${digdir}/datasets/andre/conversions`, 'kari')).status).toBe(404);
    expect(
      (await call(`/operator/datasets/${encodeURIComponent('digdir/annet')}/conversions`, 'drift'))
        .status,
    ).toBe(404);
  });

  it('the operator route answers for a platform dataset and a member is refused on it', async () => {
    const { call } = await boot();
    const path = `/operator/datasets/${encodeURIComponent('digdir/kudos')}/conversions`;
    const answered = await call(path, 'drift');
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual(counted);
    expect((await call(path, 'kari')).status).toBe(403);
    // A platform dataset is not the organisation's own.
    expect(
      (
        await call(
          `/tenants/${digdir}/datasets/${encodeURIComponent('digdir/kudos')}/conversions`,
          'kari',
        )
      ).status,
    ).toBe(404);
  });

  it('the operator route reads a platform dataset shared only with listed tenants as the first of them', async () => {
    const { call, asked } = await boot();
    const answered = await call(
      `/operator/datasets/${encodeURIComponent('digdir/delt')}/conversions`,
      'drift',
    );
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual(counted);
    expect(asked).toEqual([{ dataset: 'digdir/delt', current: doclingKey }]);
  });

  it('answers 502 when the knowledge server cannot be reached, apart from the 503 of a server not migrated yet', async () => {
    const { call } = await boot(async () => {
      throw new KnowledgeError('unavailable', 'connect ECONNREFUSED');
    });
    const response = await call(
      `/operator/datasets/${encodeURIComponent('digdir/kudos')}/conversions`,
      'drift',
    );
    expect(response.status).toBe(502);
  });

  it('answers that conversion counts are not available yet when the knowledge server has no kn_conversion_state', async () => {
    const { call } = await boot(async () => {
      throw new KnowledgeError('unsupported', 'the knowledge server cannot count conversions yet');
    });
    const response = await call(
      `/operator/datasets/${encodeURIComponent('digdir/kudos')}/conversions`,
      'drift',
    );
    expect(response.status).toBe(503);
  });

  it('answers that counting took too long when the knowledge server stops the count', async () => {
    const { call } = await boot(async () => {
      throw new KnowledgeError('timeout', 'stopped by its statement timeout');
    });
    const response = await call(
      `/operator/datasets/${encodeURIComponent('digdir/kudos')}/conversions`,
      'drift',
    );
    expect(response.status).toBe(504);
  });
});
