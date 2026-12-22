// @vitest-environment jsdom
import { DocumentParts, type DocumentPartsData } from '@genai/ui-blocks/document-parts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api';
import { ContentReasonProvider } from './content-reason';
import { Datasets } from './screens/Datasets';

const { openPdf } = vi.hoisted(() => ({ openPdf: vi.fn() }));
vi.mock('../../../packages/ui-blocks/src/document-view/pdfjs', () => ({ openPdf }));

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => window.history.replaceState(null, '', '/'));
afterEach(cleanup);

type Routes = Record<string, () => [number, unknown]>;

const platform = (routes: Routes) => {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call = `${init?.method ?? 'GET'} ${url.pathname.replace(/^\/api/, '')}${url.search}`;
    calls.push(call);
    const [status, body] = routes[call]?.() ?? [404, { title: 'Not found' }];
    if (body instanceof Uint8Array) return new Response(new Uint8Array(body), { status });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, api: createApiClient({ baseUrl: '/api', fetch, token: () => 'ops' }) };
};

const kudos = {
  id: 'digdir/kudos',
  kind: 'dataset',
  scope: 'platform',
  origin: 'api',
  version: 3,
  spec: { name: 'Kudos', endpoint: 'knowledge-pg', residency: 'norway' },
};
const base = `/operator/datasets/${encodeURIComponent(kudos.id)}`;
const at = (hash: string) => window.history.replaceState(null, '', `/#${hash}`);
const kudosAt = (tab: string) => at(`/datasets?id=${encodeURIComponent(kudos.id)}&tab=${tab}`);

const letter = (n: number) => ({
  id: `brev-${n}`,
  title: `Tildelingsbrev ${n}`,
  status: 'indexed',
  chunkCount: 90 + n,
  fields: { type: 'Tildelingsbrev' },
});
const listOf = (documents: unknown[], extra: Record<string, unknown> = {}) => ({
  dataset: kudos.id,
  limit: 20,
  offset: 0,
  total: documents.length,
  totalExact: true,
  status: 'indexed',
  statusCounts: { indexed: documents.length, failed: 0, pending: 0 },
  listing: { query: true, sort: [] },
  documents,
  ...extra,
});
const parts: DocumentPartsData = {
  files: [
    {
      number: 1,
      sha256: null,
      source: 'chunks',
      units: 1,
      unitKind: 'section',
      chunks: 1,
      positions: [0, 0],
      pdf: { available: false, reason: 'not-listed' },
    },
  ],
  file: 1,
  unit: {
    unit: 1,
    kind: 'section',
    label: null,
    width: null,
    height: null,
    parts: [
      {
        key: '0.0',
        kind: 'text',
        level: null,
        layer: 'body',
        headingPath: [],
        text: 'Digdir skal rapportere.',
        start: null,
        end: null,
        regions: [],
        searched: true,
        chunks: [{ id: 'c0', position: 0 }],
      },
    ],
    chunks: [],
  },
};
const hit = {
  id: 'brev-1#3',
  document: 'brev-1',
  title: 'Tildelingsbrev 1',
  position: 3,
  score: 0.5,
  text: 'Gode og sikre fellesløsninger.',
  fields: {},
};
const listAt = (query: string) => `GET ${base}/documents?${query}`;
const partsAt = (doc: string) => `GET ${base}/documents/${doc}/parts?file=1&unit=1&from=0`;

const platformRoutes = (extra: Routes = {}): Routes => ({
  'GET /operator/tenants': () => [200, { data: [] }],
  'GET /operator/catalog/entries?kind=dataset': () => [200, { data: [kudos] }],
  'GET /operator/datasets': () => [200, { data: [] }],
  [partsAt('brev-1')]: () => [200, parts],
  ...extra,
});
const partsWindow = async () =>
  (await screen.findByRole('complementary', { name: 'Detaljer' })).closest('dialog') as HTMLElement;
const close = (dialog: HTMLElement) => fireEvent(dialog, new Event('close'));

describe('a dataset’s documents in the console', () => {
  it('searches titles and turns pages', async () => {
    kudosAt('documents');
    const many = { total: 21 };
    const { api, calls } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)], many)],
        [listAt('limit=20&offset=20')]: () => [200, listOf([letter(21)], { ...many, offset: 20 })],
        [listAt('limit=20&offset=0&query=2025')]: () => [200, listOf([letter(5)])],
      }),
    );
    render(<Datasets api={api} />);
    expect(await screen.findByText('Tildelingsbrev 1')).toBeTruthy();
    expect(screen.getByText('21 dokumenter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    expect(await screen.findByText('Tildelingsbrev 21')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: /^Søk i titler/ }), {
      target: { value: ' 2025 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Søk' }));
    expect(await screen.findByText('Tildelingsbrev 5')).toBeTruthy();
    expect(screen.getByText('1 dokument')).toBeTruthy();
    expect(calls.filter((call) => call.includes('/documents?'))).toHaveLength(3);
  });

  it('keeps the list and the focus in place while the next page is read', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)], { total: 41 })],
      }),
    );
    const read = api.datasetDocuments;
    api.datasetDocuments = (base, asked, signal) =>
      asked.offset ? new Promise(() => {}) : read(base, asked, signal);
    render(<Datasets api={api} />);
    const next = await screen.findByRole('button', { name: 'Neste' });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(screen.getByText('Tildelingsbrev 1').closest('[aria-busy="true"]')).toBeTruthy(),
    );
    expect(document.activeElement).toBe(next);
  });

  it('opens a document from the list, and closing it gives focus back', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({ [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)])] }),
    );
    render(<Datasets api={api} />);
    const opener = await screen.findByRole('button', { name: 'Vis deler: Tildelingsbrev 1' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await partsWindow();
    within(dialog).getByRole('button', { name: 'Neste' }).focus();
    expect(
      await within(dialog).findByRole('button', { name: 'Avsnitt: Digdir skal rapportere.' }),
    ).toBeTruthy();
    close(dialog);
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('gives a way back from a page that has become empty', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)], { total: 21 })],
        [listAt('limit=20&offset=20')]: () => [200, listOf([], { total: 20, offset: 20 })],
      }),
    );
    render(<Datasets api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Neste' }));
    expect(await screen.findByText('Ingen dokumenter å vise.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige' }));
    expect(await screen.findByText('Tildelingsbrev 1')).toBeTruthy();
  });

  it('a new search does not keep the pages of the last one', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)], { total: 41 })],
      }),
    );
    const read = api.datasetDocuments;
    api.datasetDocuments = (base, asked, signal) =>
      asked.query ? new Promise(() => {}) : read(base, asked, signal);
    render(<Datasets api={api} />);
    await screen.findByRole('button', { name: 'Neste' });
    fireEvent.change(screen.getByRole('textbox', { name: /^Søk i titler/ }), {
      target: { value: '2025' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Søk' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Neste' })).toBeNull());
  });

  it('says how many documents wait or failed, and that an estimate is one', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [
          200,
          listOf([letter(1)], {
            total: 40,
            totalExact: false,
            statusCounts: { indexed: 40, failed: 1, pending: 2 },
          }),
        ],
      }),
    );
    render(<Datasets api={api} />);
    expect(await screen.findByText('Omtrent 40 dokumenter')).toBeTruthy();
    expect(
      screen.getByText(
        /^Listen viser bare det som er lest inn. 3 dokumenter venter eller feilet.$/,
      ),
    ).toBeTruthy();
  });

  it('a dataset another organisation opened to all has no document list, and its hits open nothing', async () => {
    const org = '999888777';
    const id = '111222333/notater';
    at(`/datasets?tenant=${org}&id=${encodeURIComponent(id)}&tab=documents`);
    const { api, calls } = platform({
      'GET /operator/tenants': () => [
        200,
        { data: [{ orgNumber: org, name: 'Testetaten', status: 'active', services: 1 }] },
      ],
      [`GET /tenants/${org}/catalog?kind=dataset`]: () => [
        200,
        { data: [{ ...kudos, id, scope: '111222333', spec: { name: 'Notater' } }] },
      ],
      [`GET /tenants/${org}/datasets`]: () => [200, { data: [] }],
      [`POST /tenants/${org}/datasets/notater/search`]: () => [
        200,
        { dataset: id, profile: 'content', filters: {}, limit: 10, tookMs: 8, hits: [hit] },
      ],
    });
    render(<Datasets api={api} />);
    expect(await screen.findByRole('tab', { name: 'Oversikt' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Dokumenter' })).toBeNull();
    expect(calls.some((call) => call.includes('/documents'))).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Søk' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Søketekst' }), {
      target: { value: 'fellesløsninger' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Søk' }));
    const hits = await screen.findByRole('list', { name: 'Treff' });
    expect(within(hits).queryByRole('button', { name: /Vis deler/ })).toBeNull();
  });

  it('says why the parts cannot be read', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)])],
        [partsAt('brev-1')]: () => [503, { type: 'urn:genai:problem:dataset-parts-not-ready' }],
      }),
    );
    render(<Datasets api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Vis deler/ }));
    expect(await screen.findByText(/Databasen er ikke klar til å vise deler/)).toBeTruthy();
  });

  it.each([
    [200, new Uint8Array([37, 80, 68, 70]), undefined],
    [413, { title: 'Too large' }, 'too-large'],
    [404, { type: 'urn:genai:problem:dataset-document-file', reason: 'owner-only' }, 'owner-only'],
  ])(
    'a PDF answered with %i gives its bytes, or why it cannot be shown',
    async (status, body, why) => {
      const { api } = platform({
        [`GET ${base}/documents/brev-1/file?file=1`]: () => [status, body],
      });
      const read = api.documentPdf(base, 'brev-1', 1);
      if (why) await expect(read).rejects.toMatchObject({ reason: why });
      else expect(await read).toEqual(body);
    },
  );

  it('draws a document the same way as the shared view the portal uses', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({ [listAt('limit=20&offset=0')]: () => [200, listOf([letter(1)])] }),
    );
    const drawn = async () => {
      const dialog = await partsWindow();
      await within(dialog).findByRole('button', { name: /^Avsnitt/ });
      return dialog
        .querySelector('.uib-document-parts-page')
        ?.innerHTML.replace(/_r_\w+_|:r\w+:/g, 'id');
    };
    render(<Datasets api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Vis deler/ }));
    const inConsole = await drawn();
    cleanup();
    render(
      <DocumentParts
        title="Tildelingsbrev 1"
        facts={[]}
        load={async () => parts}
        loadPdf={async () => new Uint8Array()}
        onClose={() => {}}
      />,
    );
    expect(await drawn()).toBe(inConsole);
  });

  it('a dataset on another search engine shows why there is no document list', async () => {
    kudosAt('documents');
    const { api } = platform(
      platformRoutes({
        [listAt('limit=20&offset=0')]: () => [
          422,
          { type: 'urn:genai:problem:dataset-documents-unsupported', title: 'No documents' },
        ],
      }),
    );
    render(<Datasets api={api} />);
    expect(await screen.findByText(/gir ikke ut dokumenter/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /^Søk i titler/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
  });

  it('an operator without a reason is asked for one before an organisation’s list opens', async () => {
    const org = '999888777';
    at(`/datasets?tenant=${org}&id=${encodeURIComponent(`${org}/notater`)}&tab=documents`);
    let given = false;
    const notes = { ...kudos, id: `${org}/notater`, scope: org, spec: { name: 'Notater' } };
    const { api, calls } = platform({
      'GET /operator/tenants': () => [
        200,
        { data: [{ orgNumber: org, name: 'Testetaten', status: 'active', services: 1 }] },
      ],
      [`GET /tenants/${org}/catalog?kind=dataset`]: () => [200, { data: [notes] }],
      [`GET /tenants/${org}/datasets`]: () => [200, { data: [] }],
      [`GET /tenants/${org}/datasets/notater/documents?limit=20&offset=0`]: () =>
        given
          ? [200, listOf([letter(1)])]
          : [403, { type: 'urn:genai:problem:content-reason-required', tenant: org }],
      [`POST /operator/tenants/${org}/content-reason`]: () => {
        given = true;
        return [200, { until: '2026-12-22T23:00:00.000Z', reason: 'Feilsøker en tabell' }];
      },
    });
    render(
      <ContentReasonProvider api={api}>
        <Datasets api={api} />
      </ContentReasonProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: /Testetaten/ });
    expect(screen.queryByText('Tildelingsbrev 1')).toBeNull();
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Feilsøker en tabell' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Se innholdet' }));
    expect(await screen.findByText('Tildelingsbrev 1')).toBeTruthy();
    expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
  });
});

describe('a search hit in the console', () => {
  const search = async (hits: unknown[], extra: Routes = {}) => {
    kudosAt('search');
    const { api } = platform(
      platformRoutes({
        [`POST ${base}/search`]: () => [
          200,
          { dataset: kudos.id, profile: 'content', filters: {}, limit: 10, tookMs: 84, hits },
        ],
        ...extra,
      }),
    );
    render(<Datasets api={api} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Søketekst' }), {
      target: { value: 'fellesløsninger' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Søk' }));
    return screen.findByRole('list', { name: 'Treff' });
  };

  it('opens its document, and closing the view keeps the hits', async () => {
    const hits = await search([hit]);
    fireEvent.click(within(hits).getByRole('button', { name: 'Vis deler: Tildelingsbrev 1' }));
    const dialog = await partsWindow();
    expect(await within(dialog).findByText('Digdir skal rapportere.')).toBeTruthy();
    close(dialog);
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(screen.getByText('Gode og sikre fellesløsninger.')).toBeTruthy();
  });

  it('opens with all that is stored about its document', async () => {
    const hits = await search([hit], {
      [`GET ${base}/documents/brev-1`]: () => [
        200,
        {
          ...letter(1),
          original: { name: 'brev.pdf', size: 2048 },
          fields: { mottaker: 'Digdir' },
        },
      ],
    });
    fireEvent.click(within(hits).getByRole('button', { name: /^Vis deler/ }));
    const dialog = await partsWindow();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Hele dokumentet' }));
    expect(await within(dialog).findByText('Lest inn')).toBeTruthy();
    expect(within(dialog).getByText(/^brev\.pdf, /)).toBeTruthy();
    const raw = within(dialog)
      .getByText('Lagrede felter: dokumentet')
      .closest('details, u-details') as HTMLDetailsElement;
    raw.open = true;
    fireEvent(raw, new Event('toggle'));
    expect(await within(dialog).findByText(/"mottaker": "Digdir"/)).toBeTruthy();
  });

  it('names its chunk Søkebit, counted from one as in the view, not Del', async () => {
    const hits = await search([hit]);
    expect(within(hits).getByText(/Søkebit 4/)).toBeTruthy();
    expect(within(hits).queryByText(/Del \d/)).toBeNull();
  });

  it('without a document has no Vis deler', async () => {
    const hits = await search([{ ...hit, document: undefined }]);
    expect(within(hits).queryByRole('button', { name: /Vis deler/ })).toBeNull();
  });
});
