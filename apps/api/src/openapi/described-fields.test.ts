import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '@genai/contracts';
import { flagKeys } from '@genai/contracts/flags';
import { personKeys } from '@genai/identity';
import { createAccessPeopleModule } from '../access-people.js';
import { platformModules } from '../composition.js';
import { createDefinitionSourcesModule } from '../definition-sources.js';
import { idleConnectorModule } from '../design-connector/design-connector.test-utils.js';
import { InMemoryExecutionStore } from '../ingestion.js';
import { bootPlatform, digdir } from '../testkit.js';
import {
  answerGaps,
  type Answer,
  type OpenApiDocument,
  type Operation,
} from './described-by.test-utils.js';

// Every tenant and operator GET answers only the fields and statuses its description lists (#1492).

type Document = OpenApiDocument & { paths: Record<string, Record<string, Operation>> };

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: '999888777' },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
};
const reason = 'Dokumentasjonen skal stemme';

const inScope = (path: string) => path.startsWith('/tenants/') || path.startsWith('/operator/');

/** Path ids by the segment before them and their name, so a route reaches the seeded data. */
const ids: Record<string, string> = {
  tenant: digdir,
  'services/id': 'klarsprak',
  'datasets/id': 'sider',
  'datasets/dataset': 'sider',
  'pipelines/id': 'filer',
  'definitions/kind': 'services',
  'kind/id': 'klarsprak',
  'catalog/kind': 'knowledge-endpoint',
  service: 'klarsprak',
  version: '1',
};
const operatorIds: Record<string, string> = {
  'datasets/id': encodeURIComponent('digdir/kudos'),
  'datasets/dataset': encodeURIComponent('digdir/kudos'),
};

const urlOf = (path: string) => {
  const segments = path.split('/');
  const operator = path.startsWith('/operator/');
  return segments
    .map((segment, index) => {
      const name = /^\{(\w+)\}$/.exec(segment)?.[1];
      if (!name) return segment;
      const before = (segments[index - 1] ?? '').replace(/^\{(\w+)\}$/, '$1');
      const byPlace = `${before}/${name}`;
      return (operator ? operatorIds[byPlace] : undefined) ?? ids[byPlace] ?? ids[name] ?? 'x';
    })
    .join('/');
};

// Routes the sweep cannot call with success yet; one that starts answering must come off.
const uncallable: string[] = [
  'GET /operator/block-share-requests/{rid}', // 404 Not found
  'GET /operator/catalog/{kind}/{id}', // 404 Not found
  'GET /operator/datasets/{dataset}/conversions', // 404 Not found
  'GET /operator/datasets/{dataset}/pipelines/{id}/estimate', // 404 Not found
  'GET /operator/datasets/{dataset}/pipelines/{id}', // 404 Not found
  'GET /operator/datasets/{id}/engine-switches/estimate', // 400 velg en søkemotor
  'GET /operator/datasets/{id}/engine-switches/{sid}', // 404 Not found
  'GET /operator/demo-line-previews/{previewId}/audio', // 404 Not found
  'GET /operator/demo-line-previews/{previewId}', // 404 Not found
  'GET /operator/demo-voices/{voice}/sample', // 404 Not found
  'GET /operator/demos/{id}/director', // 404 Not found
  'GET /operator/demos/{id}', // 404 Not found
  'GET /operator/model-endpoints/{id}/processor-record', // 404 Not found
  'GET /operator/operation-descriptors/{id}', // 404 Not found
  'GET /operator/organizations/{orgNumber}', // 400 Invalid request
  'GET /operator/plugins/{id}', // 404 Not found
  'GET /operator/quality/matrix/runs/{id}', // 404 Not found
  'GET /operator/recordings/{id}/files/{name}', // 404 Not found
  'GET /operator/recordings/{id}', // 404 Not found
  'GET /tenants/{tenant}/access/people', // 503 Altinn is not connected
  'GET /tenants/{tenant}/audit/{task}', // 404 Not found
  'GET /tenants/{tenant}/blocks/{publisher}/{id}/cases', // 404 Not found
  'GET /tenants/{tenant}/blocks/{publisher}/{id}/draft/live', // 404 Not found
  'GET /tenants/{tenant}/blocks/{publisher}/{id}/draft/ops', // 404 Not found
  'GET /tenants/{tenant}/blocks/{publisher}/{id}/draft', // 404 Not found
  'GET /tenants/{tenant}/blocks/{publisher}/{id}', // 404 Fant ingen utgave av blokken som virksomheten kan bruke
  'GET /tenants/{tenant}/building-blocks/step_flow/{id}/definition', // 404 Not found
  'GET /tenants/{tenant}/building-blocks/{kind}/{id}/versions', // 404 Not found
  'GET /tenants/{tenant}/building-blocks/{kind}/{id}', // 404 Not found
  'GET /tenants/{tenant}/clients/{client}/hostnames', // 404 Not found
  'GET /tenants/{tenant}/clients/{id}/guests', // 404 Not found
  'GET /tenants/{tenant}/connectors/network', // 400 Invalid request
  'GET /tenants/{tenant}/connectors/{id}', // 404 Not found
  'GET /tenants/{tenant}/datasets/{dataset}/conversions', // 404 Not found
  'GET /tenants/{tenant}/datasets/{dataset}/pipelines/{id}/estimate', // 409 no estimate for this source
  'GET /operator/datasets/{id}/documents', // 422 the engine cannot list documents
  'GET /operator/datasets/{id}/documents/{doc}', // 422 the engine cannot list documents
  'GET /operator/datasets/{id}/documents/{doc}/file', // 422 the engine cannot list documents
  'GET /operator/datasets/{id}/documents/{doc}/parts', // 422 the engine cannot list documents
  'GET /tenants/{tenant}/datasets/{id}/documents/{doc}/file', // 422 the engine cannot list documents
  'GET /tenants/{tenant}/datasets/{id}/documents/{doc}/parts', // 422 the engine cannot list documents
  'GET /tenants/{tenant}/datasets/{id}/documents/{doc}', // 422 the engine cannot list documents
  'GET /tenants/{tenant}/datasets/{id}/documents', // 422 the engine cannot list documents
  'GET /tenants/{tenant}/datasets/{id}/engine-switches/estimate', // 400 velg en søkemotor
  'GET /tenants/{tenant}/datasets/{id}/engine-switches/{sid}', // 404 Not found
  'GET /tenants/{tenant}/datasets/{id}/uploads/{name}', // 404 Originalfilen er ikke tatt vare på
  'GET /tenants/{tenant}/design-connector/changes/{element}', // 404 Not found
  'GET /tenants/{tenant}/design-connector/grant-check', // 404 Not found
  'GET /tenants/{tenant}/design-connector/requests/{request}', // 404 Not found
  'GET /tenants/{tenant}/design-connector/request', // 404 Not found
  'GET /tenants/{tenant}/diagnostics/services/{service}/resolution', // 404 Fant ikke
  'GET /tenants/{tenant}/diagnostics/tasks/{task}/attribution', // 404 Fant ikke oppgaven
  'GET /tenants/{tenant}/eval-runs/{runId}', // 404 Fant ikke
  'GET /tenants/{tenant}/projects/{project}/documents', // 400 Velg et utvalg
  'GET /tenants/{tenant}/projects/{project}/history', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/projects/{project}/log', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/projects/{project}/points', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/projects/{project}/runs', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/projects/{project}/subscriptions', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/projects/{project}', // 404 Fant ikke prosjektet
  'GET /tenants/{tenant}/proposals/{pid}', // 404 Not found
  'GET /tenants/{tenant}/services/{id}/batch-runs/{runId}/export', // 404 Fant ikke kjøringen
  'GET /tenants/{tenant}/services/{id}/batch-runs/{runId}', // 404 Fant ikke kjøringen
  'GET /tenants/{tenant}/services/{id}/draft/checks', // 404 Tjenesten har ikke noe utkast
  'GET /tenants/{tenant}/services/{id}/eval-runs/compare', // 400 Ugyldig sammenligning
  'GET /tenants/{tenant}/services/{id}/eval-runs/sending', // 404 Fant ikke
  'GET /tenants/{tenant}/services/{id}/recipe-source', // 422 Not a technique
  'GET /tenants/{tenant}/settings/overrides', // 400 Invalid request
  'GET /tenants/{tenant}/skills/{id}/export', // 404 Not found
  'GET /tenants/{tenant}/skills/{id}/requirements', // 404 Not found
  'GET /tenants/{tenant}/skills/{id}/test-runs', // 404 Not found
  'GET /tenants/{tenant}/skills/{id}/usage', // 404 Not found
  'GET /tenants/{tenant}/skills/{id}/versions', // 404 Not found
  'GET /tenants/{tenant}/skills/{id}', // 404 Not found
  'GET /tenants/{tenant}/step-flows/recipes/{id}/versions/{version}', // 404 Not found
  'GET /tenants/{tenant}/step-flows/techniques/{id}/versions/{version}', // 404 Not found
  'GET /tenants/{tenant}/tasks/{task}/review', // 404 Fant ikke kjøringen
  'GET /tenants/{tenant}/tasks/{task}/timeline', // 404 Not found
  'GET /tenants/{tenant}/tasks/{task}', // 404 Not found
  'GET /tenants/{tenant}/techniques/{id}/versions', // 404 Fant ikke
  'GET /tenants/{tenant}/techniques/{id}', // 404 Fant ikke
  'GET /tenants/{tenant}/test-sets/{id}', // 404 Not found
  'GET /tenants/{tenant}/test-sets/{setId}/cases', // 404 Fant ikke
  'GET /tenants/{tenant}/triggers/{id}/runs', // 404 Not found
];

let doc: Document;
let answers: Answer[];
let send: Awaited<ReturnType<typeof bootPlatform>>['send'];
let app: Awaited<ReturnType<typeof bootPlatform>>['app'];

const routes = () =>
  Object.entries(doc.paths)
    .filter(([path]) => inScope(path))
    .flatMap(([path, item]) =>
      item.get ? [{ path, operation: item.get, route: `GET ${path}` }] : [],
    );

beforeEach(() => {
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

beforeAll(async () => {
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  const executions = new InMemoryExecutionStore();
  const booted = await bootPlatform({
    people,
    ingestionExecutions: executions,
    services: ['klarsprak'],
    // main.ts's modules plus an idle design connector, with every flag on, so every route is mounted.
    modules: [
      ...platformModules,
      createDefinitionSourcesModule([]),
      createAccessPeopleModule({ kind: 'not-configured', key: personKeys('described-fields') }),
      idleConnectorModule(digdir),
    ],
    envFlags: flagKeys,
    knowledge: {
      endpoints: {
        search: {
          engine: 'http-search',
          baseURL: 'https://search.example.no',
          auth: { kind: 'api-key', secret: 'secret://env/search-key' },
        },
      },
      datasets: [{ id: 'digdir/kudos', endpoint: 'search', residency: 'norway', options: {} }],
    },
  });
  ({ app } = booted);
  send = (path, as, init = {}) => booted.send(path, as, { reason, ...init });
  const seeded = [
    await send(`/tenants/${digdir}/catalog/knowledge-endpoint/sok`, 'kari', {
      method: 'PUT',
      body: {
        engine: 'http-search',
        baseURL: 'https://sok.testetaten.example.no',
        auth: { kind: 'bearer', secret: `secret://tenant/${digdir}/search-token` },
      },
    }),
    await send(`/tenants/${digdir}/datasets`, 'kari', {
      body: { id: 'sider', name: 'Sider', residency: 'norway', endpoint: 'sok', facets: ['tema'] },
    }),
    await send(`/tenants/${digdir}/datasets/sider/pipelines`, 'kari', {
      body: { id: 'filer', name: 'Filer', source: { kind: 'upload' }, schedule: 'weekly' },
    }),
  ];
  expect(seeded.map((r) => r.status)).toEqual([200, 201, 201]);
  // A finished run, so `lastExecution` is answered as an object, not null.
  await executions.save({
    id: 'kjoring-1',
    dataset: `${digdir}/sider`,
    pipeline: 'filer',
    pipelineVersion: 1,
    backend: 'index',
    status: 'succeeded',
    startedBy: 'employee:test:kari',
    startedAt: '2026-12-01T08:00:00.000Z',
    endedAt: '2026-12-01T08:05:00.000Z',
    report: { stored: 2, skipped: 0, failed: [] },
  });

  doc = (await (await app.request('/openapi.json')).json()) as Document;
  answers = [];
  for (const { route, path, operation } of routes()) {
    const response = await send(urlOf(path), path.startsWith('/operator/') ? 'drift' : 'kari');
    const type = response.headers.get('content-type')?.split(';')[0] ?? '';
    const body = type.endsWith('json') ? ((await response.json()) as unknown) : undefined;
    answers.push({ route, operation, status: response.status, type, body });
  }
  vi.unstubAllGlobals();
}, 120_000);

describe('the tenant and operator API description', () => {
  it('every tenant and operator GET answers only the fields its description lists', () => {
    const gaps = answers.flatMap((answer) => answerGaps(doc, answer));
    expect(gaps.join('\n')).toBe('');
  });

  it('every status a tenant or operator GET answers is in its description', () => {
    const undescribed = answers
      .filter((answer) => !(String(answer.status) in (answer.operation.responses ?? {})))
      .map(
        (answer) => `${answer.route} answers ${answer.status}: describe status ${answer.status}`,
      );
    expect(undescribed.join('\n')).toBe('');
  });

  /** What a refused call answers: a refusal whose status and body its description lists. */
  const refusal = async (route: string, operation: Operation, response: Response, who: string) => {
    if (response.status < 400)
      return [`${route} answers ${response.status} ${who}: it must refuse`];
    if (!(String(response.status) in (operation.responses ?? {})))
      return [`${route} answers ${response.status} ${who}: describe status ${response.status}`];
    const type = response.headers.get('content-type')?.split(';')[0] ?? '';
    const body = type.endsWith('json') ? ((await response.json()) as unknown) : undefined;
    return answerGaps(doc, { route, operation, status: response.status, type, body });
  };

  it('every tenant and operator GET refuses a call without a credential, as its description lists', async () => {
    const wrong: string[] = [];
    // A route behind a feature flag hides itself with a 404 before it asks who is calling.
    for (const { route, path, operation } of routes())
      wrong.push(
        ...(await refusal(
          route,
          operation,
          await app.request(urlOf(path)),
          'without a credential',
        )),
      );
    expect(wrong.join('\n')).toBe('');
  });

  it("every tenant GET refuses another organisation's person, as its description lists", async () => {
    const wrong: string[] = [];
    for (const { route, path, operation } of routes().filter((r) => r.path.startsWith('/tenants/')))
      wrong.push(
        ...(await refusal(
          route,
          operation,
          await send(urlOf(path), 'ola'),
          'to another organisation',
        )),
      );
    expect(wrong.join('\n')).toBe('');
  });

  it('the routes the sweep cannot call yet are exactly the listed ones', () => {
    const failing = answers
      .filter((answer) => answer.status < 200 || answer.status > 299)
      .map(
        (answer) =>
          `${answer.route} (${answer.status} ${(answer.body as { title?: string } | undefined)?.title ?? ''})`,
      );
    expect(
      failing.map((line) => line.replace(/ \(\d+.*\)$/, '')).sort(),
      `answers:\n${failing.join('\n')}\nTake a route that now answers off \`uncallable\`, or seed what a new one needs`,
    ).toEqual([...uncallable].sort());
  });
});
