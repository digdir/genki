import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { envSecrets } from '@genai/kernel';
import {
  KnowledgeError,
  KnowledgeRouter,
  type DatasetConfig,
  type DocumentsRequest,
  type FilterValue,
  type IndexDocument,
  type KnowledgeAdapter,
  type KnowledgeConnection,
} from '@genai/port-knowledge';
import { memoryEngine } from '@genai/port-knowledge/testing';
import { createRestAdapter, remoteFileOriginsFrom, type RestAdapterOptions } from './index.js';
import { bytesAround } from '../../../test/input-caps.js';

const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' };
const nav: Principal = { kind: 'employee', issuer: 'test', subject: 'ola', tenant: '889640782' };

type Corpus = IndexDocument[] | 'unavailable';

const report = (id: string, type: string, year: number): IndexDocument => ({
  id,
  title: `${type} ${year}`,
  fields: { type, concerned_years: year },
  chunks: [{ id: `${id}-0`, position: 0, text: `${type} for ${year}.` }],
  phrases: [],
});

const facetCorpus: Corpus = [
  report('t1', 'Tildelingsbrev', 2025),
  report('t2', 'Tildelingsbrev', 2025),
  report('t3', 'Tildelingsbrev', 2024),
  report('e1', 'Evaluering', 2025),
  report('e2', 'Evaluering', 2024),
];

/** How the index lists documents: with a query, without one, or not at all. */
type Listing = 'query' | 'pages' | 'none';

const engineWith = async (corpus: Corpus, listing: Listing = 'query') => {
  const { adapter, writer } = memoryEngine({ documentQuery: listing === 'query' });
  const store = writer.connect({ engine: 'memory' } as never, {
    signal: new AbortController().signal,
  });
  const dataset = { id: 'digdir/kudos', filters: {}, options: {} } as DatasetConfig<never>;
  await store.prepare(dataset, 'g1');
  for (const doc of corpus === 'unavailable' ? [] : corpus) await store.store(dataset, 'g1', doc);
  await store.promote(dataset, 'g1');
  const reads: { op: string; filters?: Record<string, FilterValue>; request?: DocumentsRequest }[] =
    [];
  const recorded: KnowledgeAdapter = {
    ...(adapter as KnowledgeAdapter),
    connect: (endpoint) => {
      const inner = (adapter as KnowledgeAdapter).connect(endpoint);
      const down = () => {
        if (corpus === 'unavailable')
          throw new KnowledgeError('unavailable', 'Not Ready or Lagging');
      };
      const listed: Pick<KnowledgeConnection, 'documents'> = {
        documents: async (d, request, signal) => {
          reads.push({ op: 'documents', filters: request.filters ?? {}, request });
          down();
          if (!inner.documents) throw new Error('the memory engine lists documents');
          return inner.documents(d, request, signal);
        },
      };
      const unlisted = { ...inner };
      delete unlisted.documents;
      return {
        ...(listing === 'none' ? unlisted : { ...inner, ...listed }),
        search: async (d, requests, signal) => {
          reads.push(...requests.map((r) => ({ op: 'search', filters: r.filters ?? {} })));
          down();
          return inner.search(d, requests, signal);
        },
        facets: async (d, fields, filters, signal) => {
          reads.push({ op: 'facets', filters });
          down();
          return inner.facets(d, fields, filters, signal);
        },
      };
    },
  };
  return { adapter: recorded, reads };
};

const setup = async (
  corpus: Corpus = facetCorpus,
  extra: Partial<RestAdapterOptions> = {},
  listing: Listing = 'query',
) => {
  const engine = await engineWith(corpus, listing);
  const knowledge = new KnowledgeRouter({
    catalog: {
      endpoints: { lokal: { engine: 'memory' } },
      datasets: [
        {
          id: 'digdir/kudos',
          endpoint: 'lokal',
          residency: 'norway',
          filters: {
            type: 'multiselect',
            concerned_years: 'multiselect',
            orgs_short: 'multiselect',
            title: 'text',
          },
          valueTypes: { concerned_years: 'integer' },
          options: {},
        },
        {
          id: 'nav/internal',
          endpoint: 'lokal',
          residency: 'norway',
          tenants: ['889640782'],
          options: {},
        },
      ],
    },
    adapters: [engine.adapter],
    secrets: envSecrets({}),
  });
  const app = createRestAdapter({
    knowledge,
    auth: {
      authenticate: async (r) =>
        ({ 'Bearer kari': kari, 'Bearer ola': nav })[r.headers.get('authorization') ?? ''],
    },
    describe: (id) =>
      id === 'digdir/kudos' ? { name: 'Kudos', description: 'Offentlige rapporter' } : undefined,
    ...extra,
  });
  return { app, server: { seen: engine.reads } };
};

const get = (app: Awaited<ReturnType<typeof setup>>['app'], path: string, who = 'kari') =>
  app.request(path, { headers: who ? { authorization: `Bearer ${who}` } : {} });

const facets = (query: Record<string, string>) =>
  `/api/facets?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': 'kudos', ...query }).toString()}`;

const documents = (query: Record<string, string> = {}) =>
  `/api/documents?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': 'kudos', ...query }).toString()}`;

const listedDocument = (
  id: string,
  title: string,
  fields: Record<string, unknown>,
  url?: string,
): IndexDocument => ({
  id,
  title,
  ...(url ? { url } : {}),
  fields,
  chunks: [{ id: `${id}-0`, position: 0, text: title }],
  phrases: [],
});

const documentCorpus: Corpus = [
  listedDocument(
    'd1',
    'Tildelingsbrev 2025',
    {
      type: 'Tildelingsbrev',
      concerned_years: 2025,
      orgs_short: ['DIGDIR'],
      internal_rank: 7,
      internal_note: 'Unntatt offentlighet',
    },
    'https://kudos.example/d1',
  ),
  listedDocument('d2', 'Evaluering av tilskudd', {
    type: 'Evaluering',
    concerned_years: 2024,
    orgs_short: ['NAV'],
  }),
  listedDocument('d3', 'Årsrapport', {
    type: 'Årsrapport',
    concerned_years: 2024,
    orgs_short: ['Skatteetaten'],
  }),
];

type DocumentsPage = {
  documents: { id: string; title?: string; url?: string; fields: Record<string, unknown> }[];
  total?: number;
  limit: number;
  offset: number;
};

describe('datasets', () => {
  it('lists only the datasets the caller can see, in headless-rag shape', async () => {
    const { app } = await setup();

    const kariList = await (await get(app, '/api/datasets')).json();
    const olaList = (await (await get(app, '/api/datasets', 'ola')).json()) as {
      datasets: { id: string }[];
    };

    expect(kariList).toEqual({
      datasets: [
        {
          id: 'kudos',
          tenant: 'digdir',
          name: 'Kudos',
          description: 'Offentlige rapporter',
          'enabled?': true,
          status: 'configured',
        },
      ],
    });
    expect(olaList.datasets.map((d) => d.id)).toEqual(['kudos', 'internal']);
  });

  it('returns one visible dataset and 404 for one that is hidden or unknown', async () => {
    const { app } = await setup();

    const found = await get(app, '/api/datasets/kudos');
    const byFullId = await get(app, '/api/datasets/digdir/kudos');
    const hidden = await get(app, '/api/datasets/nav/internal');
    const unknown = await get(app, '/api/datasets/nope');

    expect(found.status).toBe(200);
    expect(((await found.json()) as { dataset: { id: string } }).dataset.id).toBe('kudos');
    expect(byFullId.status).toBe(200);
    for (const res of [hidden, unknown]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: 'Dataset not found' });
    }
  });

  it('lists the filter fields a dataset declares, with their value type, so a frontend can build /api/facets requests', async () => {
    const { app } = await setup();

    const body = (await (await get(app, '/api/datasets/kudos')).json()) as {
      dataset: { filters: { field: string; kinds: string[] }[] };
    };

    expect(body.dataset.filters).toEqual([
      { field: 'type', kinds: ['multiselect'], 'value-type': 'string' },
      { field: 'concerned_years', kinds: ['multiselect'], 'value-type': 'integer' },
      { field: 'orgs_short', kinds: ['multiselect'], 'value-type': 'string' },
      { field: 'title', kinds: ['text'], 'value-type': 'string' },
    ]);
  });

  it('names the owner tenant of each dataset, the tenant /api/facets takes', async () => {
    const { app } = await setup();

    const list = (await (await get(app, '/api/datasets', 'ola')).json()) as {
      datasets: { id: string; tenant?: string }[];
    };

    expect(list.datasets.map((d) => [d.id, d.tenant])).toEqual([
      ['kudos', 'digdir'],
      ['internal', 'nav'],
    ]);
  });

  it('reports the status the platform derives from the ingestion pipelines of each dataset', async () => {
    const { app } = await setup(facetCorpus, {
      status: async (id) => (id === 'digdir/kudos' ? 'degraded' : 'needs-pipeline'),
    });

    const list = (await (await get(app, '/api/datasets', 'ola')).json()) as {
      datasets: { id: string; status: string }[];
    };
    const one = (await (await get(app, '/api/datasets/kudos')).json()) as {
      dataset: { status: string };
    };

    expect(list.datasets.map((d) => [d.id, d.status])).toEqual([
      ['kudos', 'degraded'],
      ['internal', 'needs-pipeline'],
    ]);
    expect(one.dataset.status).toBe('degraded');
  });

  it('refuses an unauthenticated caller like headless-rag', async () => {
    const { app } = await setup();

    for (const path of [
      '/api/datasets',
      '/api/datasets/digdir/kudos',
      facets({ fields: 'type' }),
      documents(),
    ]) {
      const res = await get(app, path, '');
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(await res.json()).toMatchObject({ error: 'Invalid or missing API key' });
    }
  });
});

describe('facets', () => {
  it('returns values and counts for each field, sorted by value, from the documents collection', async () => {
    const { app, server } = await setup();

    const res = await get(app, facets({ fields: 'type,concerned_years' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      fields: [
        {
          field: 'type',
          options: [
            { value: 'Evaluering', count: 2, selected: false },
            { value: 'Tildelingsbrev', count: 3, selected: false },
          ],
        },
        {
          field: 'concerned_years',
          options: [
            { value: '2024', count: 2, selected: false },
            { value: '2025', count: 3, selected: false },
          ],
        },
      ],
    });
    expect(server.seen.length).toBeGreaterThan(0);
    expect(server.seen.every((r) => Object.keys(r.filters ?? {}).length === 0)).toBe(true);
  });

  it('narrows each field by the other fields but not by its own selection', async () => {
    const { app, server } = await setup();
    const filter = JSON.stringify({
      fields: [{ field: 'type', 'selected-options': ['Evaluering'] }],
    });

    const res = await get(app, facets({ fields: 'type,concerned_years', filter }));
    const body = (await res.json()) as {
      fields: { field: string; options: { value: string; count: number; selected: boolean }[] }[];
    };

    const type = body.fields.find((f) => f.field === 'type');
    const years = body.fields.find((f) => f.field === 'concerned_years');
    expect(type?.options).toEqual([
      { value: 'Evaluering', count: 2, selected: true },
      { value: 'Tildelingsbrev', count: 3, selected: false },
    ]);
    expect(years?.options).toEqual([
      { value: '2024', count: 1, selected: false },
      { value: '2025', count: 1, selected: false },
    ]);
    expect(server.seen.map((r) => JSON.stringify(r.filters?.type ?? null))).toContain(
      '["Evaluering"]',
    );
  });

  it('refuses a dataset the caller cannot see, or one that does not exist, with the same answer', async () => {
    const { app, server } = await setup();

    const hidden = await get(
      app,
      facets({ tenant: 'nav', 'dataset-config-key': 'internal', fields: 'type' }),
    );
    const unknown = await get(app, facets({ 'dataset-config-key': 'nope', fields: 'type' }));

    for (const res of [hidden, unknown]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        error: 'API key is not allowed to access the selected dataset',
      });
    }
    expect(server.seen).toHaveLength(0);
  });

  it.each([
    [{ fields: ',' }, 'fields must name at least one field.'],
    [{ fields: 'a,b,c,d,e,f,g,h,i,j,k' }, 'fields takes at most 10 fields.'],
    [{ fields: 'type;drop' }, 'fields must be plain field names.'],
    [{ fields: 'type', filter: '{' }, 'filter must be JSON.'],
    [{ fields: 'type', filter: '[1]' }, 'filter must be an object with a fields list.'],
    [
      {
        fields: 'type',
        filter: JSON.stringify({
          fields: [{ field: 'type', 'selected-options': ['NAV`) || true'] }],
        }),
      },
      'Invalid filter: Filter options cannot contain a backtick, a backslash or a control character.',
    ],
    [
      {
        fields: 'type',
        filter: JSON.stringify({
          fields: [{ field: 'type', type: 'regex', 'selected-options': ['x'] }],
        }),
      },
      'Invalid filter: Filter type must be one of ("contains" "multiselect" "not-in-set"); got "regex".',
    ],
    [
      { fields: 'type', filter: JSON.stringify({ fields: [] }) },
      'Invalid filter: Filter fields must not be empty.',
    ],
  ])('refuses %j before searching', async (query, error) => {
    const { app, server } = await setup();

    const res = await get(app, facets(query));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error });
    expect(server.seen).toHaveLength(0);
  });

  it('refuses missing parameters as a request validation failure', async () => {
    const { app } = await setup();

    const res = await get(app, '/api/facets?tenant=digdir');

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: 'Request validation failed',
      details: {
        humanized: {
          'dataset-config-key': ['missing required key'],
          fields: ['missing required key'],
        },
      },
    });
  });

  it('refuses a filter on a field the dataset does not declare, before searching', async () => {
    const { app, server } = await setup();
    const filter = JSON.stringify({
      fields: [{ field: 'secret_field', 'selected-options': ['x'] }],
    });

    const res = await get(app, facets({ fields: 'type', filter }));

    expect(res.status).toBe(400);
    expect(server.seen).toHaveLength(0);
  });

  it('answers 502 when the search index cannot answer', async () => {
    const { app } = await setup('unavailable');

    const res = await get(app, facets({ fields: 'type' }));

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'Facets are unavailable for this dataset.' });
  });
});

describe('documents', () => {
  it('lists a page of the documents of a dataset with id, title, url, their declared filter fields and the total', async () => {
    const { app } = await setup(documentCorpus);

    const res = await get(app, documents());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      documents: [
        {
          id: 'd1',
          title: 'Tildelingsbrev 2025',
          url: 'https://kudos.example/d1',
          fields: { type: 'Tildelingsbrev', concerned_years: 2025, orgs_short: ['DIGDIR'] },
        },
        {
          id: 'd2',
          title: 'Evaluering av tilskudd',
          fields: { type: 'Evaluering', concerned_years: 2024, orgs_short: ['NAV'] },
        },
        {
          id: 'd3',
          title: 'Årsrapport',
          fields: { type: 'Årsrapport', concerned_years: 2024, orgs_short: ['Skatteetaten'] },
        },
      ],
      total: 3,
      limit: 50,
      offset: 0,
    });
  });

  it('never returns a stored field the dataset does not declare as a filter', async () => {
    const { app } = await setup(documentCorpus);

    const text = await (await get(app, documents())).text();

    expect(text).not.toContain('internal_rank');
    expect(text).not.toContain('total_chunks');
  });

  it('narrows the list by the filter, in the format /api/facets takes', async () => {
    const { app, server } = await setup(documentCorpus);
    const filter = JSON.stringify({
      fields: [{ field: 'type', 'selected-options': ['Evaluering', 'Årsrapport'] }],
    });

    const body = (await (await get(app, documents({ filter }))).json()) as DocumentsPage;

    expect(body.documents.map((d) => d.id)).toEqual(['d2', 'd3']);
    expect(body.total).toBe(2);
    expect(server.seen).toEqual([
      expect.objectContaining({ op: 'documents', filters: { type: ['Evaluering', 'Årsrapport'] } }),
    ]);
  });

  it('keeps the documents whose title or organisation holds q, ignoring case, within the filter', async () => {
    const { app, server } = await setup(documentCorpus);
    const filter = JSON.stringify({
      fields: [{ field: 'concerned_years', 'value-type': 'integer', 'selected-options': [2024] }],
    });

    const byTitle = (await (
      await get(app, documents({ q: '  årsRAPP ' }))
    ).json()) as DocumentsPage;
    const byOrganisation = (await (
      await get(app, documents({ q: 'nav', filter }))
    ).json()) as DocumentsPage;
    const outsideFilter = (await (
      await get(app, documents({ q: 'digdir', filter }))
    ).json()) as DocumentsPage;

    expect(byTitle.documents.map((d) => d.id)).toEqual(['d3']);
    expect(byOrganisation.documents.map((d) => d.id)).toEqual(['d2']);
    expect(outsideFilter).toMatchObject({ documents: [], total: 0 });
    expect(server.seen.map((r) => r.request?.query)).toEqual(['årsRAPP', 'nav', 'digdir']);
  });

  it('searches q only in the title and the declared filter fields, never in a stored field the dataset does not declare', async () => {
    const { app } = await setup(documentCorpus);

    const hidden = (await (await get(app, documents({ q: 'unntatt' }))).json()) as DocumentsPage;
    const declared = (await (
      await get(app, documents({ q: 'tildelingsbrev' }))
    ).json()) as DocumentsPage;

    expect(hidden).toMatchObject({ documents: [], total: 0 });
    expect(declared.documents.map((d) => d.id)).toEqual(['d1']);
  });

  it('pages with limit and an offset that is a multiple of it, and counts every match in the total', async () => {
    const { app, server } = await setup(documentCorpus);

    const body = (await (
      await get(app, documents({ limit: '2', offset: '2' }))
    ).json()) as DocumentsPage;

    expect(body).toMatchObject({ documents: [{ id: 'd3' }], total: 3, limit: 2, offset: 2 });
    expect(server.seen[0]?.request).toMatchObject({ limit: 2, offset: 2 });
  });

  it('takes a limit of 1 to 100', async () => {
    const { app, server } = await setup(documentCorpus);

    const low = await get(app, documents({ limit: '1' }));
    const high = await get(app, documents({ limit: '100' }));

    expect([low.status, high.status]).toEqual([200, 200]);
    expect(server.seen.map((r) => r.request?.limit)).toEqual([1, 100]);
  });

  it('takes an offset of at most 100000, as the dataset document list for people does', async () => {
    const { app, server } = await setup(documentCorpus);

    const deepest = await get(app, documents({ offset: '100000' }));

    expect(deepest.status).toBe(200);
    expect(server.seen[0]?.request).toMatchObject({ offset: 100_000 });
  });

  it.each([
    [{ limit: '0' }, 'limit must be an integer from 1 to 100.'],
    [{ limit: '101' }, 'limit must be an integer from 1 to 100.'],
    [{ limit: '-1' }, 'limit must be an integer from 1 to 100.'],
    [{ limit: '1.5' }, 'limit must be an integer from 1 to 100.'],
    [{ limit: 'ten' }, 'limit must be an integer from 1 to 100.'],
    [{ offset: '-1' }, 'offset must be an integer from 0 to 100000.'],
    [{ offset: '2.5' }, 'offset must be an integer from 0 to 100000.'],
    [{ offset: '1e3' }, 'offset must be an integer from 0 to 100000.'],
    [{ offset: '100050' }, 'offset must be an integer from 0 to 100000.'],
    [{ offset: '30' }, 'offset must be a multiple of limit.'],
    [{ limit: '20', offset: '50' }, 'offset must be a multiple of limit.'],
    [{ q: 'x'.repeat(201) }, 'Request validation failed'],
    [{ q: ` ${'x'.repeat(200)}` }, 'Request validation failed'],
    [{ filter: '{' }, 'filter must be JSON.'],
    [
      { filter: JSON.stringify({ fields: [{ field: 'type', 'selected-options': ['a`b'] }] }) },
      'Invalid filter: Filter options cannot contain a backtick, a backslash or a control character.',
    ],
  ])('refuses %j before searching', async (query, error) => {
    const { app, server } = await setup(documentCorpus);

    const res = await get(app, documents(query));

    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ error, code: 'invalid_request' });
    expect(server.seen).toHaveLength(0);
  });

  it('refuses missing tenant and dataset-config-key as a request validation failure', async () => {
    const { app } = await setup(documentCorpus);

    const res = await get(app, '/api/documents');

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: 'invalid_request',
      details: {
        humanized: {
          tenant: ['missing required key'],
          'dataset-config-key': ['missing required key'],
        },
      },
    });
  });

  it('refuses a filter on a field the dataset does not declare, before searching', async () => {
    const { app, server } = await setup(documentCorpus);
    const filter = JSON.stringify({
      fields: [{ field: 'internal_rank', 'selected-options': ['7'] }],
    });

    const res = await get(app, documents({ filter }));

    expect(res.status).toBe(400);
    expect(server.seen).toHaveLength(0);
  });

  it('refuses a dataset the caller cannot see, or one that does not exist, with the same answer as /api/facets', async () => {
    const { app, server } = await setup(documentCorpus);

    const hidden = await get(app, documents({ tenant: 'nav', 'dataset-config-key': 'internal' }));
    const unknown = await get(app, documents({ 'dataset-config-key': 'nope' }));
    const facetsHidden = await get(
      app,
      facets({ tenant: 'nav', 'dataset-config-key': 'internal', fields: 'type' }),
    );

    const expected = await facetsHidden.json();
    for (const res of [hidden, unknown]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual(expected);
    }
    expect(server.seen).toHaveLength(0);
  });

  it('lists the documents of a dataset shared only with the caller’s own organisation, and refuses it to another', async () => {
    const { app, server } = await setup(documentCorpus);
    const internal = documents({ tenant: 'nav', 'dataset-config-key': 'internal' });

    const own = await get(app, internal, 'ola');
    const other = await get(app, internal, 'kari');

    expect(own.status).toBe(200);
    expect(other.status).toBe(403);
    expect(server.seen).toHaveLength(1);
  });

  it('refuses a dataset the caller may not read, though it is shared with its organisation', async () => {
    const { app, server } = await setup(documentCorpus, { mayRead: () => false });

    const res = await get(app, documents());

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'dataset_not_authorized' });
    expect(server.seen).toHaveLength(0);
  });

  it('answers 501 when the dataset cannot list its documents', async () => {
    const { app, server } = await setup(documentCorpus, {}, 'none');

    const res = await get(app, documents());

    expect(res.status).toBe(501);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ code: 'documents_not_supported' });
    expect(server.seen).toHaveLength(0);
  });

  it('answers 501 to q when the dataset cannot search its documents, and still lists them without it', async () => {
    const { app } = await setup(documentCorpus, {}, 'pages');

    const searched = await get(app, documents({ q: 'nav' }));
    const listed = await get(app, documents());

    expect(searched.status).toBe(501);
    expect(await searched.json()).toMatchObject({ code: 'documents_not_supported' });
    expect(listed.status).toBe(200);
  });

  it('answers 502 when the search index cannot answer', async () => {
    const { app } = await setup('unavailable');

    const res = await get(app, documents());

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      error: 'Documents are unavailable for this dataset.',
      code: 'documents_unavailable',
    });
  });
});

const recordsOf = (records: Record<string, unknown>[]): IndexDocument[] =>
  records.map(({ doc_num, title, url, ...fields }) => ({
    id: String(doc_num),
    ...(typeof title === 'string' ? { title } : {}),
    ...(typeof url === 'string' ? { url } : {}),
    fields,
    chunks: [{ id: `${String(doc_num)}-0`, position: 0, text: String(title ?? '') }],
    phrases: [],
  }));

const fileOf = (doc: string, dataset = 'kudos') => `/api/datasets/${dataset}/documents/${doc}/file`;

describe('a document file', () => {
  const remote = recordsOf([
    { doc_num: '4711', title: 'Årsrapport', url: 'https://kilde.example/files/4711.pdf#page=3' },
    { doc_num: '4712', title: 'Landingsside', url: 'https://kilde.example/dokument/4712' },
    { doc_num: '4713', title: 'Uten adresse' },
    { doc_num: '4714', title: 'Farlig', url: 'javascript:alert(1)' },
  ]);

  it('sends a reader of the dataset to the remote source of a document', async () => {
    const { app } = await setup(remote);

    const res = await get(app, fileOf('4711'));

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://kilde.example/files/4711.pdf');
  });

  it('describes the remote file as JSON when asked, with its media type when the address shows it', async () => {
    const { app } = await setup(remote);
    const asJson = (doc: string) =>
      app.request(fileOf(doc), {
        headers: { authorization: 'Bearer kari', accept: 'application/json' },
      });

    const pdf = await asJson('4711');
    const page = await asJson('4712');

    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(await pdf.json()).toEqual({
      kind: 'source',
      url: 'https://kilde.example/files/4711.pdf',
      mediaType: 'application/pdf',
    });
    expect(await page.json()).toEqual({
      kind: 'source',
      url: 'https://kilde.example/dokument/4712',
      mediaType: null,
    });
  });

  it('answers document_file_not_found for a document without an address, or with one that is not http', async () => {
    const { app } = await setup(remote);

    for (const doc of ['4713', '4714']) {
      const res = await get(app, fileOf(doc));
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'document_file_not_found' });
    }
  });

  it('answers document_not_found for a number the dataset does not hold', async () => {
    const { app } = await setup(remote);

    const res = await get(app, fileOf('9999'));

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'document_not_found' });
  });

  it('keeps the access rules of the dataset: a hidden dataset reads as one that does not exist', async () => {
    const { app, server } = await setup(remote);

    const hidden = await get(app, fileOf('4711', 'nav/internal'));
    const refused = await (
      await setup(remote, { mayRead: () => false })
    ).app.request(fileOf('4711'), { headers: { authorization: 'Bearer kari' } });
    const anonymous = await get(app, fileOf('4711'), '');

    for (const res of [hidden, refused]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'dataset_not_found' });
    }
    expect(anonymous.status).toBe(401);
    expect(server.seen).toHaveLength(0);
  });

  it('serves an uploaded original in place of the source, a PDF inline and anything else as an attachment', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7');
    const { app } = await setup(remote, {
      originalFile: async (_principal, _dataset, doc) =>
        doc === '4711'
          ? { name: 'årsrapport.pdf', type: 'application/pdf', body: pdf }
          : doc === '4712'
            ? { name: 'side.html', type: 'text/html', body: new TextEncoder().encode('<b>x</b>') }
            : undefined,
    });

    const inline = await get(app, fileOf('4711'));
    const html = await get(app, fileOf('4712'));

    expect(inline.status).toBe(200);
    expect(inline.headers.get('content-type')).toBe('application/pdf');
    expect(inline.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(inline.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await inline.arrayBuffer())).toEqual(pdf);
    expect(html.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(html.headers.get('content-security-policy')).toContain('sandbox');
  });

  it("sends exactly the original's bytes and nothing else", async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7');
    const pool = Buffer.alloc(pdf.byteLength + 200, 'x');
    pool.set(pdf, 100);
    const { app } = await setup(remote, {
      originalFile: async () => ({
        name: 'årsrapport.pdf',
        type: 'application/pdf',
        body: Buffer.from(pool.buffer, 100, pdf.byteLength),
      }),
    });

    const got = await get(app, fileOf('4711'));

    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(pdf);
  });

  it('asks for the original as the caller, so the platform can refuse it to another organisation', async () => {
    const asked: string[] = [];
    const { app } = await setup(remote, {
      originalFile: async (principal) => {
        asked.push(principal.subject);
        return undefined;
      },
    });

    const res = await get(app, fileOf('4711'));

    expect(asked).toEqual(['kari']);
    expect(res.status).toBe(302);
  });
});

describe('a remote PDF genki serves', () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.7 innhold');
  const listed = recordsOf([
    {
      doc_num: '4711',
      title: 'Årsrapport',
      url: 'https://kilde.example/dokument/4711',
      files: [
        { url: 'https://kilde.example/dokument/4711/filer/a.pdf', mimetype: 'application/pdf' },
        { url: 'https://kilde.example/dokument/4711/filer/b.pdf', mimetype: 'application/pdf' },
        { url: 'https://annen.example/x.pdf', mimetype: 'application/pdf' },
        { url: 'https://kilde.example/dokument/4711/filer/Årsrapport 2022.pdf' },
        { url: 'https://kilde.example/dokument/4711/filer/100%.pdf' },
      ],
    },
    { doc_num: '4712', title: 'Landingsside', url: 'https://kilde.example/dokument/4712' },
  ]);
  const source = (body: BodyInit, headers: Record<string, string> = {}, status = 200) => {
    const asked: { url: string; redirect: RequestRedirect | undefined }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      asked.push({ url: String(input), redirect: init?.redirect });
      return new Response(body, {
        status,
        headers: { 'content-type': 'application/pdf', ...headers },
      });
    };
    return { asked, fetcher };
  };
  const remote = (fetcher: typeof fetch, extra: object = {}) => ({
    remoteFile: { origins: ['https://kilde.example'], fetch: fetcher, ...extra },
  });

  it('serves the first PDF the record lists on an allowed origin, inline, framed only by its own site', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));

    const res = await get(app, fileOf('4711'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; frame-ancestors 'self'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdfBytes);
    expect(asked).toEqual([
      { url: 'https://kilde.example/dokument/4711/filer/a.pdf', redirect: 'manual' },
    ]);
  });

  it('serves the excerpt’s own file only when the record lists it on an allowed origin', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));
    const asking = (file: string) => `${fileOf('4711')}?file=${encodeURIComponent(file)}`;

    const own = await get(app, asking('https://kilde.example/dokument/4711/filer/b.pdf#page=3'));
    const elsewhere = await get(app, asking('https://annen.example/x.pdf'));
    const unlisted = await get(app, asking('https://kilde.example/dokument/9999/filer/c.pdf'));

    expect(own.status).toBe(200);
    for (const res of [elsewhere, unlisted]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'document_file_not_found' });
    }
    expect(asked.map((a) => a.url)).toEqual(['https://kilde.example/dokument/4711/filer/b.pdf']);
  });

  it('serves a listed file whose name has spaces or æøå, however the address is spelled', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));
    const asking = (file: string) => `${fileOf('4711')}?file=${encodeURIComponent(file)}`;

    const raw = await get(
      app,
      asking('https://KILDE.example/dokument/4711/filer/Årsrapport 2022.pdf#page=2'),
    );
    const encoded = await get(
      app,
      asking('https://kilde.example/dokument/4711/filer/%C3%85rsrapport%202022.pdf'),
    );

    expect([raw.status, encoded.status]).toEqual([200, 200]);
    expect(raw.headers.get('content-disposition')).toContain(
      "filename*=UTF-8''%C3%85rsrapport%202022.pdf",
    );
    expect(asked.map((a) => a.url)).toEqual([
      'https://kilde.example/dokument/4711/filer/%C3%85rsrapport%202022.pdf',
      'https://kilde.example/dokument/4711/filer/%C3%85rsrapport%202022.pdf',
    ]);
  });

  it('names a file with a stray percent sign as it is, and still serves it', async () => {
    const { fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));

    const res = await get(
      app,
      `${fileOf('4711')}?file=${encodeURIComponent('https://kilde.example/dokument/4711/filer/100%.pdf')}`,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('filename="100_.pdf"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdfBytes);
  });

  it('serves a body without a length at the cap, and stops one a byte past it', async () => {
    const { atCap, pastCap } = bytesAround(40, '%PDF-');
    const answer = async (body: Uint8Array) => {
      const streamed = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(body.subarray(0, 32));
          controller.enqueue(body.subarray(32));
          controller.close();
        },
      });
      const fetcher: typeof fetch = async () =>
        new Response(streamed, { headers: { 'content-type': 'application/pdf' } });
      const { app } = await setup(listed, remote(fetcher, { maxBytes: 40 }));
      return get(app, fileOf('4711'));
    };

    const served = await answer(atCap);
    expect(served.headers.get('content-length')).toBeNull();
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(atCap);
    await expect((await answer(pastCap)).arrayBuffer()).rejects.toThrow();
  });

  it('answers document_unavailable when the source does not answer in time', async () => {
    const fetcher: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
      );
    const { app } = await setup(listed, remote(fetcher, { timeoutMs: 20 }));

    const res = await get(app, fileOf('4711'));

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'document_unavailable' });
  });

  it('says it serves the PDF itself as JSON when asked, without reading the source', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));

    const res = await app.request(fileOf('4711'), {
      headers: { authorization: 'Bearer kari', accept: 'application/json' },
    });

    expect(await res.json()).toEqual({
      kind: 'served',
      mediaType: 'application/pdf',
      source: 'https://kilde.example/dokument/4711/filer/a.pdf',
    });
    expect(asked).toEqual([]);
  });

  it('keeps sending a document without a listed PDF to its source', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, remote(fetcher));

    const res = await get(app, fileOf('4712'));

    expect(res.status).toBe(302);
    expect(asked).toEqual([]);
  });

  it('reads nothing remote without allowed origins', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(listed, { remoteFile: { origins: [], fetch: fetcher } });

    const res = await get(app, fileOf('4711'));

    expect(res.status).toBe(302);
    expect(asked).toEqual([]);
  });

  it('answers document_unavailable for a source that redirects, sends no PDF or a file too large', async () => {
    const cases = [
      source('', { location: 'http://169.254.169.254/' }, 302),
      source('<html>', { 'content-type': 'text/html' }),
      source(pdfBytes, { 'content-length': '999' }),
    ];
    for (const { fetcher } of cases) {
      const { app } = await setup(listed, remote(fetcher, { maxBytes: 10 }));
      const res = await get(app, fileOf('4711'));
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ code: 'document_unavailable' });
    }
  });

  it('stops a body that does not start as a PDF', async () => {
    const { fetcher } = source(new TextEncoder().encode('<html>not a pdf</html>'));
    const { app } = await setup(listed, remote(fetcher));

    const res = await get(app, fileOf('4711'));

    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it('keeps the access rules of the dataset before it reads anything remote', async () => {
    const { asked, fetcher } = source(pdfBytes);
    const refused = await (
      await setup(listed, { ...remote(fetcher), mayRead: () => false })
    ).app.request(fileOf('4711'), { headers: { authorization: 'Bearer kari' } });

    expect(refused.status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('takes only https origins written out in full, a trailing slash allowed, as allowed origins', () => {
    expect(
      remoteFileOriginsFrom(
        'https://kudos.dfo.no, https://d.example/, http://a.example, https://b.example/path, https://u:p@c.example,x',
      ),
    ).toEqual(['https://kudos.dfo.no', 'https://d.example']);
  });

  it('says there is no file to show when the record lists the remote PDF as larger than 50 MiB', async () => {
    const big = 'https://kilde.example/dokument/4715/filer/stor.pdf';
    const withBig = recordsOf([
      {
        doc_num: '4715',
        title: 'Stor rapport',
        url: 'https://kilde.example/dokument/4715',
        files: [{ url: big, mimetype: 'application/pdf', size: 50 * 1024 * 1024 + 1 }],
      },
    ]);
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(withBig, remote(fetcher));
    const asking = `${fileOf('4715')}?file=${encodeURIComponent(big)}`;
    const json = { authorization: 'Bearer kari', accept: 'application/json' };

    const answers = [
      await app.request(asking, { headers: json }),
      await app.request(fileOf('4715'), { headers: json }),
      await get(app, asking),
      await get(app, fileOf('4715')),
    ];

    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'document_file_not_found' });
    }
    expect(asked).toEqual([]);
  });

  it('still serves a remote PDF the record lists at exactly 50 MiB', async () => {
    const atCap = 'https://kilde.example/dokument/4716/filer/full.pdf';
    const withAtCap = recordsOf([
      {
        doc_num: '4716',
        title: 'Full rapport',
        url: 'https://kilde.example/dokument/4716',
        files: [{ url: atCap, mimetype: 'application/pdf', size: 50 * 1024 * 1024 }],
      },
    ]);
    const { asked, fetcher } = source(pdfBytes);
    const { app } = await setup(withAtCap, remote(fetcher));
    const asking = `${fileOf('4716')}?file=${encodeURIComponent(atCap)}`;

    const probe = await app.request(asking, {
      headers: { authorization: 'Bearer kari', accept: 'application/json' },
    });
    const res = await get(app, asking);

    expect(probe.status).toBe(200);
    expect(await probe.json()).toMatchObject({ kind: 'served' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/pdf');
    expect(asked.map((a) => a.url)).toEqual([atCap]);
  });
});
