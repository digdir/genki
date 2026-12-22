// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiClient } from './api';
import { Catalog } from './screens/Catalog';
import { Datasets } from './screens/Datasets';

document.getAnimations ??= () => [];
beforeEach(() => window.history.replaceState(null, '', '/'));
afterEach(cleanup);

interface Call {
  method: string;
  path: string;
  body: unknown;
  reason?: string | null;
  ifMatch?: string | null;
}

type Answer = [number, unknown];
type Routes = Record<string, (call: Call) => Answer | Promise<Answer>>;

const platform = (routes: Routes) => {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const path = `${url.pathname.replace(/^\/api/, '')}${url.search}`;
    const method = init?.method ?? 'GET';
    const call = {
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      reason: ((r) => r && decodeURIComponent(r))(new Headers(init?.headers).get('change-reason')),
      ifMatch: new Headers(init?.headers).get('if-match'),
    };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    const [status, body] = handler ? await handler(call) : [404, { title: 'Not found' }];
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, api: createApiClient({ baseUrl: '/api', fetch, token: () => 'ops' }) };
};

const org = '999888777';
const at = (hash: string) => window.history.replaceState(null, '', `/#${hash}`);

const kudos = {
  id: 'digdir/kudos',
  kind: 'dataset',
  scope: 'platform',
  origin: 'api',
  version: 3,
  spec: { name: 'Kudos', endpoint: 'knowledge-pg', residency: 'norway' },
};
const guide = {
  ...kudos,
  id: 'genki-docs',
  version: 1,
  spec: { name: 'GenKI-dokumentasjon', endpoint: 'local-search', residency: 'norway' },
};
const theirs = {
  ...kudos,
  id: `${org}/notater`,
  scope: org,
  spec: { name: 'Notater', endpoint: 'sok', residency: 'norway' },
};
const encoded = encodeURIComponent(kudos.id);

const kudosHealth = {
  id: 'digdir/kudos',
  fullId: 'digdir/kudos',
  owner: { tenant: '991825827', name: 'Digitaliseringsdirektoratet' },
  engine: 'pgvector',
  engineTitle: 'Kunnskapsdatabasen',
  documents: 4210,
  lastExecution: {
    status: 'succeeded',
    startedAt: '2026-12-01T02:00:00.000Z',
    endedAt: '2026-12-01T02:40:00.000Z',
    stored: 4200,
    skipped: 4,
    failed: 6,
  },
  nextRunAt: '2026-12-08T02:00:00.000Z',
};
const guideHealth = {
  id: 'genki-docs',
  fullId: 'genki-docs',
  owner: { tenant: '991825827', name: 'Digitaliseringsdirektoratet' },
  engine: 'memory',
  engineTitle: 'Lokalt søk',
  documents: 12,
  lastExecution: null,
  nextRunAt: null,
};

const platformRoutes = (extra: Routes = {}): Routes => ({
  'GET /operator/tenants': () => [
    200,
    { data: [{ orgNumber: org, name: 'Testetaten', status: 'active', services: 1 }] },
  ],
  'GET /operator/catalog/entries?kind=dataset': () => [200, { data: [kudos, guide, theirs] }],
  'GET /operator/datasets': () => [200, { data: [kudosHealth, guideHealth] }],
  [`GET /operator/catalog/dataset/${encoded}/versions`]: () => [200, { data: [] }],
  [`GET /operator/datasets/${encoded}/pipelines`]: () => [200, { data: [] }],
  ...extra,
});

const tenantRoutes = (extra: Routes = {}): Routes => ({
  'GET /operator/tenants': () => [
    200,
    { data: [{ orgNumber: org, name: 'Testetaten', status: 'active', services: 1 }] },
  ],
  [`GET /tenants/${org}/catalog?kind=dataset`]: () => [
    200,
    {
      data: [
        { ...kudos, editable: false },
        { ...theirs, editable: true },
      ],
      tenantKinds: ['dataset'],
    },
  ],
  [`GET /tenants/${org}/datasets`]: () => [
    200,
    {
      data: [
        { ...kudosHealth, lastExecution: null, nextRunAt: null },
        {
          id: 'notater',
          fullId: `${org}/notater`,
          owner: { tenant: org, name: 'Testetaten' },
          engine: 'http-search',
          documents: 31,
          lastExecution: null,
          nextRunAt: null,
        },
      ],
    },
  ],
  ...extra,
});

const held = () => {
  let answer: (value: Answer) => void = () => undefined;
  const answered = new Promise<Answer>((resolve) => (answer = resolve));
  return { route: () => answered, answer };
};

const tabNamed = (name: string) => screen.findByRole('tab', { name });
const selected = (tab: HTMLElement) => tab.getAttribute('aria-selected') === 'true';
const rowOf = async (name: string) =>
  (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;

describe('the dataset list in the console', () => {
  it('draws the dataset rows before the status call answers', async () => {
    at('/datasets');
    const status = held();
    const { api } = platform(platformRoutes({ 'GET /operator/datasets': status.route }));
    render(<Datasets api={api} />);

    const row = await rowOf('Kudos');
    expect(within(row).getAllByText('Henter status').length).toBeGreaterThan(0);

    status.answer([200, { data: [kudosHealth] }]);
    expect(await within(row).findByText('4 210')).toBeTruthy();
  });

  it('keeps the rows and offers a retry when the status call fails', async () => {
    at('/datasets');
    let fail = true;
    const { api } = platform(
      platformRoutes({
        'GET /operator/datasets': () =>
          fail ? [500, { title: 'Broken' }] : [200, { data: [kudosHealth] }],
      }),
    );
    render(<Datasets api={api} />);

    expect(
      await screen.findByText(
        'Fikk ikke hentet status for dokumentsamlingene. Listen vises uten den.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kudos' })).toBeTruthy();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(await within(await rowOf('Kudos')).findByText('4 210')).toBeTruthy();
  });

  it("shows each dataset's owner, engine and endpoint, documents, last run and failed documents in the list", async () => {
    at('/datasets');
    const { api } = platform(platformRoutes());
    render(<Datasets api={api} />);

    const row = await rowOf('Kudos');
    await within(row).findByText('4 210');
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((c) => c.textContent)).toEqual([
      'Digitaliseringsdirektoratet',
      'Kunnskapsdatabasenknowledge-pg',
      expect.stringMatching(/^4\s210$/),
      expect.stringContaining('Fullført med feil'),
      '6',
    ]);
    const never = await rowOf('GenKI-dokumentasjon');
    expect(within(never).getByText('Aldri lest inn')).toBeTruthy();
  });

  it("lists platform datasets in the platform scope and the tenant's datasets in the tenant scope", async () => {
    at('/datasets');
    const { api } = platform({ ...platformRoutes(), ...tenantRoutes() });
    const first = render(<Datasets api={api} />);

    await rowOf('Kudos');
    expect(screen.getByRole('link', { name: 'GenKI-dokumentasjon' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Notater' })).toBeNull();
    first.unmount();

    at(`/datasets?tenant=${org}`);
    render(<Datasets api={api} />);
    const own = await rowOf('Notater');
    expect(within(own).getByText('notater')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kudos' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Notater' }).getAttribute('href')).toBe(
      `#/datasets?tenant=${org}&id=${encodeURIComponent(`${org}/notater`)}&tab=overview`,
    );
  });

  it('shows the last run as unknown when the status leaves it out', async () => {
    at('/datasets');
    const { api } = platform(
      platformRoutes({ 'GET /operator/datasets': () => [200, { data: [{ fullId: kudos.id }] }] }),
    );
    render(<Datasets api={api} />);

    const row = await rowOf('Kudos');
    await waitFor(() => expect(within(row).queryByText('Henter status')).toBeNull());
    expect(within(row).queryByText('Aldri lest inn')).toBeNull();
    expect(within(row).getAllByText('Ukjent').length).toBeGreaterThan(0);
  });

  it('marks a built-in dataset in the list', async () => {
    at('/datasets');
    const { api } = platform(
      platformRoutes({
        'GET /operator/catalog/entries?kind=dataset': () => [
          200,
          { data: [{ ...kudos, builtin: true }, guide] },
        ],
      }),
    );
    render(<Datasets api={api} />);

    expect(within(await rowOf('Kudos')).getByText('Innebygd')).toBeTruthy();
    expect(within(await rowOf('GenKI-dokumentasjon')).queryByText('Innebygd')).toBeNull();
  });

  it('shows no New button to a tenant that cannot register datasets', async () => {
    at(`/datasets?tenant=${org}`);
    const { api } = platform(
      tenantRoutes({
        [`GET /tenants/${org}/catalog?kind=dataset`]: () => [
          200,
          { data: [{ ...kudos, editable: false }], tenantKinds: ['model'] },
        ],
      }),
    );
    render(<Datasets api={api} />);

    await rowOf('Kudos');
    expect(screen.queryByRole('button', { name: 'Ny dokumentsamling' })).toBeNull();
  });

  it('offers a New button to a tenant that can register datasets', async () => {
    at(`/datasets?tenant=${org}`);
    const { api } = platform(tenantRoutes());
    render(<Datasets api={api} />);

    await rowOf('Notater');
    expect(screen.getByRole('button', { name: 'Ny dokumentsamling' })).toBeTruthy();
  });
});

describe('one dataset in the console', () => {
  it('opens the tab a deep link names', async () => {
    at(`/datasets?id=${encoded}&tab=ingestions`);
    const { api, calls } = platform(platformRoutes());
    render(<Datasets api={api} />);

    expect(selected(await tabNamed('Innlesinger'))).toBe(true);
    expect((await screen.findAllByRole('tab')).map((tab) => tab.textContent)).toEqual([
      'Oversikt',
      'Søk',
      'Dokumenter',
      'Innlesinger',
      'Innstillinger',
      'Motorbytte',
      'Historikk',
    ]);
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/operator/datasets/${encoded}/pipelines`)).toBe(true),
    );
  });

  it('keeps the open tab after a reload', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(platformRoutes());
    const first = render(<Datasets api={api} />);

    fireEvent.click(await tabNamed('Historikk'));
    await waitFor(() => expect(window.location.hash).toBe(`#/datasets?id=${encoded}&tab=history`));
    first.unmount();

    render(<Datasets api={api} />);
    expect(selected(await tabNamed('Historikk'))).toBe(true);
  });

  it('keeps the tab and a search draft when the dataset refetches', async () => {
    at(`/datasets?id=${encoded}&tab=search`);
    const { api, calls } = platform(
      platformRoutes({
        [`PUT /operator/catalog/dataset/${encoded}`]: () => [200, { ...kudos, version: 4 }],
      }),
    );
    render(<Datasets api={api} />);

    const panel = await screen.findByRole('region', { name: 'Søk i dokumentsamlingen' });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Søketekst' }), {
      target: { value: 'tilskudd' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Innstillinger' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /Begrunnelse/ }), {
      target: { value: 'Retter navnet på samlingen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre ny utgave' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/operator/catalog/entries?kind=dataset')).toHaveLength(
        2,
      ),
    );
    expect(selected(await tabNamed('Innstillinger'))).toBe(true);

    fireEvent.click(screen.getByRole('tab', { name: 'Søk' }));
    const again = await screen.findByRole('region', { name: 'Søk i dokumentsamlingen' });
    expect(
      (within(again).getByRole('textbox', { name: 'Søketekst' }) as HTMLInputElement).value,
    ).toBe('tilskudd');
  });

  it("an operator changes a dataset's name and description on the settings tab", async () => {
    at(`/datasets?id=${encoded}&tab=settings`);
    const { api, calls } = platform(
      platformRoutes({ [`PUT /operator/catalog/dataset/${encoded}`]: () => [200, kudos] }),
    );
    render(<Datasets api={api} />);

    fireEvent.change(await screen.findByRole('textbox', { name: 'Navn' }), {
      target: { value: 'Kudos-arkivet' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Beskrivelse' }), {
      target: { value: 'Årsrapporter fra staten' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /Begrunnelse/ }), {
      target: { value: 'Klarere tekst for eierne' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre ny utgave' }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        ...kudos.spec,
        name: 'Kudos-arkivet',
        description: 'Årsrapporter fra staten',
      }),
    );
  });

  it('returns to the list after a dataset is deleted', async () => {
    at(`/datasets?id=${encoded}&tab=settings`);
    let deleted = false;
    const { api } = platform(
      platformRoutes({
        'GET /operator/catalog/entries?kind=dataset': () => [
          200,
          { data: deleted ? [guide] : [kudos, guide] },
        ],
        [`DELETE /operator/catalog/dataset/${encoded}`]: () => {
          deleted = true;
          return [200, {}];
        },
      }),
    );
    render(<Datasets api={api} />);

    fireEvent.change(await screen.findByRole('textbox', { name: /Begrunnelse/ }), {
      target: { value: 'Samlingen er erstattet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Slett' }));

    await waitFor(() => expect(window.location.hash).toBe('#/datasets'));
    expect(await screen.findByRole('link', { name: 'GenKI-dokumentasjon' })).toBeTruthy();
    expect(screen.queryByText(/Fant ikke dokumentsamlingen/)).toBeNull();
    expect(screen.getByText(/er slettet/)).toBeTruthy();
  });

  it('falls back to the overview tab for an unknown tab', async () => {
    at(`/datasets?id=${encoded}&tab=finnes-ikke`);
    const { api } = platform(platformRoutes());
    render(<Datasets api={api} />);

    expect(selected(await tabNamed('Oversikt'))).toBe(true);
    expect(await screen.findByRole('heading', { name: 'Fakta' })).toBeTruthy();
  });

  it('the overview links the failed count to the ingestions tab', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(platformRoutes());
    render(<Datasets api={api} />);

    const link = await screen.findByRole('link', { name: '6 dokumenter feilet' });
    expect(link.getAttribute('href')).toBe(`#/datasets?id=${encoded}&tab=ingestions`);
  });

  it('shows the failed count without a link on a platform dataset shared with a tenant', async () => {
    at(`/datasets?tenant=${org}&id=${encoded}`);
    const { api } = platform(
      tenantRoutes({ [`GET /tenants/${org}/datasets`]: () => [200, { data: [kudosHealth] }] }),
    );
    render(<Datasets api={api} />);

    expect(await screen.findByText('6 dokumenter feilet')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '6 dokumenter feilet' })).toBeNull();
  });

  it('shows only overview, search, documents and read-only settings on a platform dataset shared with a tenant', async () => {
    at(`/datasets?tenant=${org}&id=${encoded}&tab=settings`);
    const { api, calls } = platform(tenantRoutes());
    render(<Datasets api={api} />);

    expect(selected(await tabNamed('Innstillinger'))).toBe(true);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Oversikt',
      'Søk',
      'Dokumenter',
      'Innstillinger',
    ]);
    expect(
      (screen.getByRole('textbox', { name: 'Innhold (JSON)' }) as HTMLTextAreaElement).readOnly,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Endre i plattformvisning' }));
    await waitFor(() => expect(window.location.hash).toBe(`#/datasets?id=${encoded}&tab=settings`));
    expect(calls.some((c) => c.path.includes('/pipelines'))).toBe(false);
  });
});

const conversions = {
  conversions: [
    {
      converter: 'docling',
      version: '2.146.0',
      settings: { pipeline: 'standard', ocr: 'tesseract' },
      settingsHash: 'abc',
      derivation: { name: 'docling-pages', version: 1 },
      files: 4100,
      refused: 12,
    },
    {
      converter: 'text-layer',
      version: '1',
      settings: {},
      settingsHash: 'def',
      derivation: { name: 'text-layer', version: 1 },
      files: 300,
      refused: 0,
    },
  ],
  textLayerOnly: 90,
  short: 7,
  unmeasured: 0,
  failed: 3,
};
const conversionsPath = `GET /operator/datasets/${encoded}/conversions`;
const conversionCard = async () =>
  within(
    (await screen.findByRole('heading', { name: 'Konvertering' })).closest(
      'section',
    ) as HTMLElement,
  );

describe("a dataset's conversion state in the console", () => {
  it('the Oversikt tab shows the conversion counts with a line on what each means', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(platformRoutes({ [conversionsPath]: () => [200, conversions] }));
    render(<Datasets api={api} />);

    const card = await conversionCard();
    expect(await card.findByText('docling 2.146.0')).toBeTruthy();
    expect(card.getByText('docling-pages 1 · pipeline: standard, ocr: tesseract')).toBeTruthy();
    expect(card.getByText(/^4\s100 filer, 12 avvist$/)).toBeTruthy();
    // The text layer's converter and its derivation share a name and version.
    expect(card.getAllByText('text-layer 1')).toHaveLength(2);
    for (const [label, count, line] of [
      [
        'Bare tekstlag',
        '90',
        'Docling har ikke lest filen ennå. Der plattformen har Docling, sender neste erstatningskjøring den dit.',
      ],
      [
        'Korte sider',
        '7',
        'Filer der Doclings konvertering stoppet før slutten, så de siste sidene er tomme.',
      ],
      [
        'Ikke målt',
        '0',
        'Filer der sidetall og tomme sider ikke er telt ennå. Der plattformen har Docling, måler neste erstatningskjøring dem.',
      ],
      ['Feilet', '3', 'Konverteringen feilet og ligger i feilkøen.'],
    ]) {
      const term = card.getByText(label as string, { selector: 'dt' });
      const value = term.nextElementSibling as HTMLElement;
      expect(value.textContent, label).toContain(count);
      expect(value.textContent, label).toContain(line);
    }
  });

  it('the failed conversion count links to the Innlesinger tab', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(platformRoutes({ [conversionsPath]: () => [200, conversions] }));
    render(<Datasets api={api} />);

    const link = await (await conversionCard()).findByRole('link', { name: '3' });
    expect(link.getAttribute('href')).toBe(`#/datasets?id=${encoded}&tab=ingestions`);
  });

  it('shows no conversion card on a platform dataset shared with a tenant, nor on another engine', async () => {
    at(`/datasets?tenant=${org}&id=${encoded}`);
    const shared = platform(
      tenantRoutes({ [`GET /tenants/${org}/datasets`]: () => [200, { data: [kudosHealth] }] }),
    );
    render(<Datasets api={shared.api} />);
    expect(await screen.findByText('6 dokumenter feilet')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Konvertering' })).toBeNull();
    expect(shared.calls.some((c) => c.path.endsWith('/conversions'))).toBe(false);
    cleanup();

    at(`/datasets?id=${encodeURIComponent(guide.id)}`);
    const other = platform(platformRoutes());
    render(<Datasets api={other.api} />);
    expect(await screen.findByRole('heading', { name: 'Fakta' })).toBeTruthy();
    expect(await screen.findByText('Lokalt søk')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Konvertering' })).toBeNull();
    expect(other.calls.some((c) => c.path.endsWith('/conversions'))).toBe(false);
  });

  it('the conversion card says when counting took too long, and the rest of Oversikt still shows', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(
      platformRoutes({
        [conversionsPath]: () => [504, { title: 'Counting conversions took too long' }],
      }),
    );
    render(<Datasets api={api} />);

    const card = await conversionCard();
    expect(await card.findByText('Tellingen tok for lang tid. Prøv igjen om litt.')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Prøv igjen' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '6 dokumenter feilet' })).toBeTruthy();
  });

  it('the conversion card says when the knowledge server cannot count conversions yet', async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(
      platformRoutes({ [conversionsPath]: () => [503, { title: 'cannot count yet' }] }),
    );
    render(<Datasets api={api} />);

    expect(
      await (
        await conversionCard()
      ).findByText('Kunnskapsserveren kan ikke telle konverteringer ennå.'),
    ).toBeTruthy();
  });
});

describe('Katalog without datasets', () => {
  it('forwards an old Katalog dataset link to the dataset page with its tenant', async () => {
    at(`/catalog?tab=dataset&tenant=${org}`);
    const { api } = platform(tenantRoutes());
    render(<Catalog api={api} tab="dataset" />);

    await waitFor(() => expect(window.location.hash).toBe(`#/datasets?tenant=${org}`));
  });

  it('Katalog no longer offers a dataset tab', async () => {
    at('/catalog');
    const { api } = platform({
      'GET /operator/tenants': () => [200, { data: [] }],
      'GET /operator/catalog/entries?kind=model-endpoint': () => [200, { data: [] }],
    });
    render(<Catalog api={api} tab={undefined} />);

    await screen.findByRole('tab', { name: 'Modellendepunkter' });
    expect(screen.queryByRole('tab', { name: 'Dokumentsamlinger' })).toBeNull();
  });
});

describe('pausing a dataset in the console (issue 1436)', () => {
  const kudosPipeline = (enabled: boolean) => ({
    id: 'kudos',
    version: 4,
    spec: {
      name: 'Kudos',
      source: { kind: 'kudos', types: ['Årsrapport'] },
      schedule: 'daily',
      enabled,
    },
  });
  const pipelinesPath = `/operator/datasets/${encoded}/pipelines`;

  it("the console shows a paused dataset's next run as paused", async () => {
    at(`/datasets?id=${encoded}`);
    const { api } = platform(
      platformRoutes({
        'GET /operator/datasets': () => [
          200,
          { data: [{ ...kudosHealth, state: 'paused', nextRunAt: null }, guideHealth] },
        ],
      }),
    );
    render(<Datasets api={api} />);

    const label = await screen.findByText('Neste innlesing');
    await waitFor(() => expect(label.nextElementSibling?.textContent).toBe('Satt på pause'));
  });

  it("turning ingestion off on the console's Innlesinger tab saves enabled false with the reason and the version it read", async () => {
    at(`/datasets?id=${encoded}&tab=ingestions`);
    let stored = kudosPipeline(true);
    const { api, calls } = platform(
      platformRoutes({
        [`GET ${pipelinesPath}`]: () => [200, { data: [stored] }],
        [`GET ${pipelinesPath}/kudos`]: () => [200, stored],
        [`PUT ${pipelinesPath}/kudos`]: (call) => {
          stored = {
            ...stored,
            version: stored.version + 1,
            spec: call.body as typeof stored.spec,
          };
          return [200, stored];
        },
      }),
    );
    render(<Datasets api={api} />);

    const toggle = await screen.findByRole('switch', { name: 'Innlesing på' });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle);
    const pause = toggle.closest('section') as HTMLElement;
    fireEvent.change(within(pause).getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'Kudos bytter API i to uker' },
    });
    const statusReads = () =>
      calls.filter((c) => c.method === 'GET' && c.path === '/operator/datasets').length;
    const readsBeforeSave = statusReads();
    fireEvent.click(within(pause).getByRole('button', { name: 'Lagre' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.path).toBe(`${pipelinesPath}/kudos`);
    expect(put?.body).toMatchObject({ name: 'Kudos', schedule: 'daily', enabled: false });
    expect(put?.reason).toBe('Kudos bytter API i to uker');
    expect(put?.ifMatch).toBe('"4"');
    await waitFor(() => expect(within(pause).queryByRole('button', { name: 'Lagre' })).toBeNull());
    const after = await screen.findByRole('switch', { name: 'Innlesing på' });
    expect((after as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(statusReads()).toBeGreaterThan(readsBeforeSave));
  });
});
