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
  hold?: (url: string, method: string) => Promise<void> | undefined,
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
    await hold?.(url, method);
    return answer ?? base(input, init);
  };
  return { writes, fetch };
};

const refusal = (errors: { path: string; message: string }[], status = 400) =>
  Response.json({ title: 'Ugyldig forespørsel', status, errors }, { status });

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
  hold?: (url: string, method: string) => Promise<void> | undefined,
  uploads = [{ name: 'notat.html', size: 10, type: 'html' }],
  through?: string,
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
      uploads: { [fullId]: uploads },
    },
    override,
    hold,
  );
  const home = `#/datasets/${encodeURIComponent(fullId)}`;
  await renderLive(`${home}/${through ? 'used-by' : 'source'}`, fetch);
  if (through) {
    await screen.findByRole('tab', { name: through, selected: true });
    fireEvent.click(screen.getByRole('tab', { name: 'Innstillinger' }));
  }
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

  it('a value and a page list read from another sitemap or set of paths are not kept', async () => {
    const writes = await openSaved(website());
    addLabel('celex', 'Celexnr.');
    for (const label of [/^Utelat disse stiene/, 'Adresse til nettstedskartet']) {
      tryFields();
      await screen.findByText('32024R1689');
      fireEvent.change(screen.getByLabelText('Sider fra nettstedskartet'), {
        target: { value: `${site}/eos/dataforordningen/` },
      });
      tryFields();
      await screen.findByText('32024R1689');
      fireEvent.change(screen.getByLabelText(label), { target: { value: `${site}/nytt.xml` } });
      expect(screen.queryByText('32024R1689')).toBeNull();
      expect(screen.queryByLabelText('Sider fra nettstedskartet')).toBeNull();
      expect((screen.getByLabelText(/^Adresse til siden/) as HTMLInputElement).value).toBe('');
    }
    expect(writes).toHaveLength(4);
  });

  it('discarding the changes takes the value read with them away', async () => {
    await openSaved(website());
    addLabel('celex', 'Celexnr.');
    tryFields();
    await screen.findByText('32024R1689');
    fireEvent.click(screen.getByRole('button', { name: 'Forkast' }));
    expect(screen.queryByText(/^Lest fra/)).toBeNull();
  });

  it('an answer about fields changed since is not shown', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const writes = await openSaved(website(), undefined, (url) =>
      url.endsWith('/source-preview') ? held : undefined,
    );
    addLabel('celex', 'Celexnr.');
    tryFields();
    await screen.findByText('Leser siden ...');
    fireEvent.change(screen.getByLabelText(/^Utelat disse stiene/), { target: { value: '/a' } });
    answer();
    await screen.findByRole('button', { name: 'Prøv feltene' });
    expect(writes).toHaveLength(1);
    expect(screen.queryByText('32024R1689')).toBeNull();
  });

  it('a refusal of something else is shown beside the ones on the rows', async () => {
    const both = [
      { path: 'source.sitemap', message: 'Ugyldig adresse' },
      { path: 'source.labels.url', message: reservedName },
    ];
    await openSaved(website(), (url, method) =>
      url.endsWith('/source-preview')
        ? refusal(both, 422)
        : method === 'PUT' && url.includes('/pipelines/')
          ? refusal(both.map((e) => ({ ...e, path: `spec.${e.path}` })))
          : undefined,
    );
    addLabel('url', 'Lenke');
    tryFields();
    expect(await screen.findByText('Ugyldig adresse')).toBeTruthy();
    expect(screen.getByText(reservedName)).toBeTruthy();
    save();
    expect(
      await screen.findByText(/Dette ble ikke godtatt: Adresse til nettstedskartet/),
    ).toBeTruthy();
  });

  it('a refused try puts focus on the first refused field, so it is announced', async () => {
    await openSaved(website(), (url) =>
      url.endsWith('/source-preview')
        ? refusal([{ path: 'source.select.stage', message: outsideSelector }])
        : undefined,
    );
    addSelector('stage', 'li > a');
    const field = list('CSS-velgere').getByLabelText('CSS-velger');
    tryFields();
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('a field without a name is refused before it is sent', async () => {
    const writes = await openSaved(website());
    addSelector('', 'td');
    const field = list('CSS-velgere').getByLabelText('Feltnavn');
    // A new row takes focus; a person then leaves it for the button.
    await waitFor(() => expect(document.activeElement).toBe(field));
    screen.getByRole('button', { name: 'Prøv feltene' }).focus();
    tryFields();
    expect((await screen.findAllByText('Gi feltet et navn.')).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.activeElement).toBe(field));
    save();
    expect(writes).toEqual([]);
  });

  it('a refusal of a whole list is shown under the list', async () => {
    const tooMany = 'oppgi 1 til 32 felt';
    await openSaved(website(), (url) =>
      url.endsWith('/source-preview')
        ? refusal([{ path: 'source.labels', message: tooMany }])
        : undefined,
    );
    addLabel('celex', 'Celexnr.');
    tryFields();
    expect(await list('Ledetekster på siden').findByText(tooMany)).toBeTruthy();
  });

  it.each(['Last opp filer', 'Velg filer å laste opp'])(
    'a file uploaded with %s while the settings are open can be tried',
    async (picker) => {
      await openSaved({ kind: 'upload' }, undefined, undefined, []);
      expect(await screen.findByText('Last opp en HTML-fil for å prøve feltene.')).toBeTruthy();
      fireEvent.change(await screen.findByLabelText(picker, { selector: 'input' }), {
        target: { files: [new File(['<html>'], 'notat.html', { type: 'text/html' })] },
      });
      expect(await screen.findByLabelText('Opplastet fil')).toBeTruthy();
    },
  );

  it('a file uploaded in the settings can be tried also when the run starts before the files are listed', async () => {
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    await openSaved(
      { kind: 'upload' },
      undefined,
      (url, method) =>
        url.endsWith('/uploads') && method === 'GET'
          ? wait(150)
          : url.endsWith('/execute')
            ? wait(60)
            : undefined,
      [],
    );
    await screen.findByText('Last opp en HTML-fil for å prøve feltene.');
    fireEvent.change(await screen.findByLabelText('Last opp filer', { selector: '#last-opp' }), {
      target: { files: [new File(['<html>'], 'notat.html', { type: 'text/html' })] },
    });
    expect(await screen.findByLabelText('Opplastet fil')).toBeTruthy();
  });

  it('a meta tag refused twice is marked on both rows', async () => {
    await openSaved(website(), (url) =>
      url.endsWith('/source-preview')
        ? refusal([0, 1].map((n) => ({ path: `source.meta.${n}`, message: 'kan ikke brukes' })))
        : undefined,
    );
    add('Metatagger', 'Legg til metatagg', 'url');
    add('Metatagger', 'Legg til metatagg', 'url');
    tryFields();
    await waitFor(() => expect(screen.getAllByText('kan ikke brukes')).toHaveLength(2));
  });

  it('the files are said to be on their way while they are listed, not to be missing', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await openSaved(
      { kind: 'upload' },
      undefined,
      (url) => (url.endsWith('/uploads') ? held : undefined),
      undefined,
      'Brukes av',
    );
    const fields = within(screen.getByRole('region', { name: 'Felt fra sidene' }));
    expect(await fields.findByRole('status', { name: 'Henter filene' })).toBeTruthy();
    expect(fields.queryByText('Last opp en HTML-fil for å prøve feltene.')).toBeNull();
    answer();
    expect(await screen.findByLabelText('Opplastet fil')).toBeTruthy();
  });

  it('a file deleted after it was chosen is not tried', async () => {
    const files = ['a.html', 'b.html'].map((name) => ({ name, size: 10, type: 'html' }));
    const writes = await openSaved({ kind: 'upload' }, undefined, undefined, files);
    addLabel('celex', 'Celexnr.');
    fireEvent.change(await screen.findByLabelText('Opplastet fil'), {
      target: { value: 'b.html' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Slett b.html' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fjern 1 fil' }));
    await waitFor(() => expect(screen.queryByRole('option', { name: 'b.html' })).toBeNull());
    tryFields();
    const tried = () => writes.find((w) => w.url.endsWith('/source-preview'));
    await waitFor(() => expect(tried()).toBeTruthy());
    expect((tried()?.body as { source: PagePreviewSource }).source.page).toBe('a.html');
  });

  it('a page address the owner typed is kept when the paths change', async () => {
    await openSaved(website());
    const typed = screen.getByLabelText(/^Adresse til siden/) as HTMLInputElement;
    fireEvent.change(typed, { target: { value: `${site}/eos/a/` } });
    fireEvent.change(screen.getByLabelText(/^Utelat disse stiene/), { target: { value: '/b' } });
    expect(typed.value).toBe(`${site}/eos/a/`);
  });

  it('a refused meta tag is marked on its own row when another save removed one before it', async () => {
    let changed = false;
    const spec = { name: 'EØS-notater', source: website({ meta: ['keep'] }), schedule: 'none' };
    await openSaved(website({ meta: ['gone', 'keep'] }), (url, method) => {
      if (!url.includes('/pipelines') || !changed) return undefined;
      return method === 'PUT'
        ? refusal([{ path: 'spec.source.meta.1', message: 'er et felt kilden setter selv' }])
        : method === 'GET' && url.endsWith('/pipelines')
          ? Response.json({ data: [{ id: 'side', version: 2, spec }] })
          : undefined;
    });
    add('Metatagger', 'Legg til metatagg', 'url');
    changed = true;
    save();
    await waitFor(() =>
      expect(
        list('Metatagger')
          .getAllByLabelText('Metatagg')
          .map((x) => x.getAttribute('aria-invalid')),
      ).toEqual([null, null, 'true']),
    );
  });

  it('files that could not be listed are said to be so, and can be asked for again', async () => {
    let down = true;
    await openSaved({ kind: 'upload' }, (url, method) =>
      down && method === 'GET' && url.endsWith('/uploads')
        ? Response.json({ title: 'Feil', status: 500 }, { status: 500 })
        : undefined,
    );
    const fields = within(screen.getByRole('region', { name: 'Felt fra sidene' }));
    const again = await fields.findByRole('button', { name: 'Prøv igjen' });
    expect(screen.queryByText('Last opp en HTML-fil for å prøve feltene.')).toBeNull();
    down = false;
    fireEvent.click(again);
    expect(await screen.findByLabelText('Opplastet fil')).toBeTruthy();
  });

  it('a field another save added to the same list is kept', async () => {
    const theirs = website({ labels: { celex: 'Celex', ministry: 'Departement' } });
    const pipeline = {
      id: 'side',
      version: 2,
      spec: { name: 'EØS-notater', source: theirs, schedule: 'none' },
    };
    let changed = false;
    const writes = await openSaved(
      website({ labels: { celex: 'Celexnr.', gone: 'Borte' } }),
      (url, method) =>
        changed && method === 'GET' && url.endsWith('/pipelines')
          ? Response.json({ data: [pipeline] })
          : undefined,
    );
    addLabel('stage', 'Stadium');
    changed = true;
    save();
    await waitFor(() => expect(saved(writes)).toBeTruthy());
    expect((saved(writes)?.body as { source: { labels: unknown } }).source.labels).toEqual({
      celex: 'Celex',
      stage: 'Stadium',
      ministry: 'Departement',
    });
  });

  it('a field refused when a new source is made shows on its row, and the next try uses the same dataset', async () => {
    let refuse = true;
    const { writes, fetch } = recorded({}, (url, method) =>
      refuse && method === 'POST' && url.endsWith('/pipelines')
        ? refusal([
            { path: 'spec.source.select.stage', message: outsideSelector },
            { path: 'spec.source.sitemap', message: 'Ugyldig adresse' },
          ])
        : undefined,
    );
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    addSelector('stage', 'li:nth-child(2)');
    for (const [label, value] of [
      ['Navn', 'Notatene'],
      ['Adresse til nettstedskartet', `${site}/sitemap.xml`],
      ['Begrunnelse', 'Notatene skal kunne filtreres'],
    ] as const)
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const create = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    const sent = () => writes.filter((w) => w.url.endsWith('/pipelines'));
    // The lists the form needs first may still be on their way.
    await screen.findByRole('button', { name: 'Lag dokumentsamlingen og les inn' });
    create();
    await waitFor(() => expect(sent()).toHaveLength(1));
    const field = list('CSS-velgere').getByLabelText('CSS-velger');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText(/Dette ble ikke godtatt: Adresse til nettstedskartet/)).toBeTruthy();
    refuse = false;
    fireEvent.change(field, { target: { value: 'li.selected' } });
    create();
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(writes.filter((w) => w.url.includes('/catalog/dataset/'))).toHaveLength(1);
  });
});
