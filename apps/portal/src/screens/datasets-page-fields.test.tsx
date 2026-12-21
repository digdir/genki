// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { PagePreviewSource, PipelineSource } from '../api/datasets';
import { mockAnsattporten } from '../auth';
import { exampleOrganisations, mockFetch, type FeatureMockOptions } from '../mock';
import { exampleLiveDatasets } from '../mock/datasets';
import { expectAccessible } from '../test-utils';

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

const recorded = (
  datasets: FeatureMockOptions['datasets'] = {},
  override?: (url: string, method: string) => Response | undefined,
) => {
  const writes: { url: string; method: string; body: unknown; reason: string | null }[] = [];
  const base = mockFetch(undefined, undefined, undefined, undefined, { features: { datasets } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? 'GET';
    const answer = override?.(url, method);
    if (method !== 'GET')
      writes.push({
        url,
        method,
        reason: new Headers(init?.headers).get('change-reason'),
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
    return answer ?? base(input, init);
  };
  return { writes, fetch };
};

const refusal = (errors: { path: string; message: string }[]) =>
  Response.json({ title: 'Ugyldig forespørsel', status: 400, errors }, { status: 400 });

const renderLive = async (path: string, fetch: typeof globalThis.fetch) => {
  const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
  await auth.login();
  window.location.hash = path;
  return render(<App auth={auth} fetch={fetch} live />);
};

const site = 'https://testetaten.example.no';
const outsideSelector = 'bare velgere med tagg, .klasse, #id og etterkommer leses';
const reservedName = 'url: er et felt kilden eller søket setter selv';

const openSaved = async (
  source: PipelineSource,
  override?: (url: string, method: string) => Response | undefined,
) => {
  const own = exampleLiveDatasets.find((d) => d.id === 'nettsider');
  if (!own) throw new Error('the example datasets changed');
  const fullId = '999888777/eos-notater';
  const { writes, fetch } = recorded(
    {
      datasets: [
        {
          ...own,
          id: 'eos-notater',
          fullId,
          name: 'EØS-notater',
          source: source.kind,
          facets: [],
          filters: {},
        },
      ],
      pipelines: {
        [fullId]: [
          { id: 'side', version: 1, spec: { name: 'EØS-notater', source, schedule: 'none' } },
        ],
      },
      uploads: { [fullId]: [{ name: 'notat.html', size: 10, type: 'html' }] },
    },
    override,
  );
  await renderLive(`#/datasets/${encodeURIComponent(fullId)}/source`, fetch);
  await screen.findByRole('heading', { name: 'Felt fra sidene' });
  return writes;
};
const website = (more: object = {}): PipelineSource => ({
  kind: 'website',
  sitemap: `${site}/sitemap.xml`,
  include: ['/eos/**'],
  exclude: [],
  ...more,
});
const list = (name: string) => within(screen.getByRole('group', { name: new RegExp(`^${name}`) }));
const add = (legend: string, button: string, name: string, from?: [string, string]) => {
  fireEvent.click(screen.getByRole('button', { name: button }));
  const names = list(legend).getAllByLabelText(from ? 'Feltnavn' : 'Metatagg');
  fireEvent.change(names.at(-1) as HTMLElement, { target: { value: name } });
  if (!from) return;
  const values = list(legend).getAllByLabelText(from[0]);
  fireEvent.change(values.at(-1) as HTMLElement, { target: { value: from[1] } });
};
const addLabel = (name: string, label: string) =>
  add('Ledetekster på siden', 'Legg til ledetekst', name, ['Ledetekst', label]);
const addSelector = (name: string, selector: string) =>
  add('CSS-velgere', 'Legg til CSS-velger', name, ['CSS-velger', selector]);
const save = () => {
  const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
  fireEvent.change(within(bar).getByLabelText('Begrunnelse'), {
    target: { value: 'Filtrere på EØS-stadium' },
  });
  fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));
};
const tryFields = () => fireEvent.click(screen.getByRole('button', { name: 'Prøv feltene' }));
const saved = (writes: Awaited<ReturnType<typeof openSaved>>) =>
  writes.find((w) => w.method === 'PUT' && w.url.includes('/pipelines/'));

describe('fields from the pages (issue 1438)', () => {
  it("a field named in a website source's labels is saved in the pipeline's spec with the reason", async () => {
    const writes = await openSaved(website({ select: { eea_stage: 'li.selected' } }));
    addLabel('celex', 'Celexnr.');
    add('Metatagger', 'Legg til metatagg', 'dc.date');
    expectAccessible();
    save();
    await waitFor(() => expect(saved(writes)).toBeTruthy());
    expect(saved(writes)?.body).toMatchObject({
      source: {
        ...website(),
        meta: ['dc.date'],
        labels: { celex: 'Celexnr.' },
        select: { eea_stage: 'li.selected' },
      },
    });
    expect(decodeURIComponent(saved(writes)?.reason ?? '')).toBe('Filtrere på EØS-stadium');
  });

  it("a selector other than tag, class, id and descendant is refused on its row, in the API's words, and nothing is saved", async () => {
    const refuse = (url: string, method: string) =>
      method === 'PUT' && url.includes('/pipelines/')
        ? refusal([{ path: 'spec.source.select.eea.stage', message: outsideSelector }])
        : undefined;
    const writes = await openSaved(website({ select: { celex: 'td' } }), refuse);
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Nytt navn' } });
    addSelector('eea.stage', 'li:nth-child(2)');
    save();
    await waitFor(() =>
      expect(
        list('CSS-velgere')
          .getAllByLabelText('CSS-velger')
          .map((x) => x.getAttribute('aria-invalid')),
      ).toEqual([null, 'true']),
    );
    expect(list('CSS-velgere').getByText(outsideSelector)).toBeTruthy();
    expect(writes.filter((w) => w.method === 'PUT' || w.method === 'PATCH')).toHaveLength(1);
    expect(screen.queryByText(/Lagret kl\./)).toBeNull();
  });

  it('a field name the source or search sets itself is refused on its row', async () => {
    await openSaved(website(), (url) =>
      url.endsWith('/source-preview')
        ? refusal([
            { path: 'source.labels.url', message: reservedName },
            { path: 'source.meta.1', message: 'er et felt kilden eller søket setter selv' },
          ])
        : undefined,
    );
    addLabel('url', 'Lenke');
    add('Metatagger', 'Legg til metatagg', 'celex');
    // A row left empty is not sent, so the API's index counts past it.
    add('Metatagger', 'Legg til metatagg', '');
    add('Metatagger', 'Legg til metatagg', 'title');
    tryFields();
    expect(await screen.findByText(reservedName)).toBeTruthy();
    expect(
      list('Ledetekster på siden').getByLabelText('Feltnavn').getAttribute('aria-invalid'),
    ).toBe('true');
    expect(
      list('Metatagger')
        .getAllByLabelText('Metatagg')
        .map((x) => x.getAttribute('aria-invalid')),
    ).toEqual([null, null, 'true']);
  });

  it('a name used twice in one list is refused before it is sent, since only one of them would be', async () => {
    const writes = await openSaved(website());
    addLabel('celex', 'Celexnr.');
    addLabel('celex', 'Celex');
    save();
    expect(
      (await screen.findAllByText('Feltet celex står to ganger i listen.')).length,
    ).toBeGreaterThan(0);
    expect(writes).toEqual([]);
  });

  it('trying the fields shows each value the page gives, and the ones it lacks, without saving', async () => {
    const writes = await openSaved(website({ pace: 2 }));
    addLabel('celex', 'Celexnr.');
    addSelector('ministry', '.departement');
    tryFields();
    expect(await screen.findByText('32024R1689')).toBeTruthy();
    expect(screen.getByText('Ikke funnet på siden')).toBeTruthy();
    expect(writes.map((w) => w.url.split('/').pop())).toEqual(['source-preview']);
    expect((writes[0]?.body as { source: PagePreviewSource }).source).toEqual({
      ...website({ pace: 2 }),
      labels: { celex: 'Celexnr.' },
      select: { ministry: '.departement' },
    });

    const other = `${site}/eos/dataforordningen/`;
    fireEvent.change(screen.getByLabelText('Sider fra nettstedskartet'), {
      target: { value: other },
    });
    // What was read from the first page is not shown as the other page's.
    expect(screen.queryByText('32024R1689')).toBeNull();
    tryFields();
    await screen.findByText('32024R1689');
    expect((writes[1]?.body as { source: PagePreviewSource }).source.page).toBe(other);
  });

  it('an upload source tries its fields on an uploaded HTML file', async () => {
    const writes = await openSaved({ kind: 'upload' });
    await screen.findByLabelText('Opplastet fil');
    addLabel('celex', 'Celexnr.');
    tryFields();
    expect(await screen.findByText('32024R1689')).toBeTruthy();
    expect((writes[0]?.body as { source: PagePreviewSource }).source).toEqual({
      kind: 'upload',
      page: 'notat.html',
      labels: { celex: 'Celexnr.' },
    });
  });

  it('a field named in the pipeline is listed in Filtre before any document has it', async () => {
    const writes = await openSaved(website({ select: { eea_stage: 'li.selected' } }));
    const filters = within(screen.getByRole('region', { name: 'Filtre' }));
    fireEvent.change(await filters.findByLabelText('Eea stage'), {
      target: { value: 'multiselect' },
    });
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toMatchObject({
      filters: { eea_stage: 'multiselect' },
      facets: ['eea_stage'],
    });
  });

  it('the settings form keeps the meta, labels and select of a source it does not change', async () => {
    const fields = {
      meta: ['celex', 'CELEX'],
      labels: { ministry: ' Departement ' },
      select: { eea_stage: 'li.selected' },
    };
    const writes = await openSaved(website(fields));
    fireEvent.change(screen.getByLabelText(/^Utelat disse stiene/), {
      target: { value: '/sok' },
    });
    save();
    await waitFor(() => expect(saved(writes)).toBeTruthy());
    expect((saved(writes)?.body as { source: unknown }).source).toEqual({
      ...website(fields),
      exclude: ['/sok', '/sok/**'],
    });
  });

  it('removing the last field of a list takes the list out of the source, and leaves the others', async () => {
    const writes = await openSaved(
      website({ labels: { celex: 'Celexnr.' }, select: { eea_stage: 'li.selected' } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fjern felt celex' }));
    save();
    await waitFor(() => expect(saved(writes)).toBeTruthy());
    expect((saved(writes)?.body as { source: unknown }).source).toEqual(
      website({ select: { eea_stage: 'li.selected' } }),
    );
  });

  it('a new website source is made with the fields tried on its first page', async () => {
    const { writes, fetch } = recorded();
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    addLabel('celex', 'Celexnr.');
    tryFields();
    // The page is read for a dataset, so its name, sitemap and reason come first.
    await waitFor(() => expect(screen.getAllByText(/navn/i).length).toBeGreaterThan(0));
    expect(writes).toEqual([]);
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Notatene' } });
    fireEvent.change(screen.getByLabelText('Adresse til nettstedskartet'), {
      target: { value: `${site}/sitemap.xml` },
    });
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Notatene skal kunne filtreres' },
    });
    await waitFor(() => {
      tryFields();
      expect(writes.some((w) => w.url.endsWith('/source-preview'))).toBe(true);
    });
    expect(await screen.findByText('32024R1689')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    await waitFor(() => expect(writes.some((w) => w.url.endsWith('/pipelines'))).toBe(true));
    expect(writes.find((w) => w.url.endsWith('/pipelines'))?.body).toMatchObject({
      source: { kind: 'website', labels: { celex: 'Celexnr.' } },
    });
    expect(writes.filter((w) => w.url.includes('/catalog/dataset/'))).toHaveLength(1);
  });
});
