// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { KudosSource } from '../api/datasets';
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

const u1 = 'de77ffc7-1a57-456a-af49-167e699a4e6e';
const u2 = 'a2b1e2f5-0eaa-4a34-a287-017e4e65727f';
const invalidUuid = 'et KUDOS-dokument oppgis med sin UUID';
const narrowed =
  'Et utvalg fra Kudos kan bare utvides: startdatoen flyttes fra 2020-03-15 til 2022-01-01. Det som faller utenfor, ville blitt slettet etter to fullstendige innlesinger. Lag en ny innlesing for et smalere utvalg.';

const recorded = (
  datasets: FeatureMockOptions['datasets'] = {},
  override?: (url: string, method: string) => Response | undefined,
) => {
  const writes: { url: string; method: string; body: unknown }[] = [];
  const base = mockFetch(undefined, undefined, undefined, undefined, { features: { datasets } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? 'GET';
    const answer = override?.(url, method);
    if (method !== 'GET')
      writes.push({
        url,
        method,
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

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const valueOf = (label: string | RegExp) =>
  (screen.getByLabelText(label) as HTMLInputElement).value;

const openNew = async (fetch: typeof globalThis.fetch) => {
  await renderLive('#/datasets/new', fetch);
  await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
  fireEvent.click(screen.getByRole('radio', { name: /Kudos/ }));
  await screen.findByLabelText(/^Startdato/);
  type('Navn', 'Utvalget');
  type('Begrunnelse', 'Utvalget skal brukes i rapportassistenten');
};
const create = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));

const openSaved = async (
  source: KudosSource,
  override?: (url: string, method: string) => Response | undefined,
) => {
  const own = exampleLiveDatasets.find((d) => d.id === 'nettsider');
  if (!own) throw new Error('the example datasets changed');
  const fullId = '999888777/evalueringer';
  const { writes, fetch } = recorded(
    {
      datasets: [
        { ...own, id: 'evalueringer', fullId, name: 'Evalueringer', source: 'kudos' as const },
      ],
      pipelines: {
        [fullId]: [
          { id: 'kudos', version: 1, spec: { name: 'Evalueringer', source, schedule: 'none' } },
        ],
      },
    },
    override,
  );
  await renderLive(`#/datasets/${encodeURIComponent(fullId)}/source`, fetch);
  await screen.findByText(/Et utvalg fra Kudos kan bare utvides her/);
  return writes;
};
const save = () => {
  const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
  fireEvent.change(within(bar).getByLabelText('Begrunnelse'), {
    target: { value: 'Utvider utvalget fra Kudos' },
  });
  fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));
};

describe('the Kudos slice form', () => {
  it("the Kudos form saves an end date, organisations and document UUIDs in the pipeline's source", async () => {
    const { writes, fetch } = recorded();
    await openNew(fetch);
    expectAccessible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Årsrapport' }));
    type(/^Sluttdato/, '2023-12-31');
    type(/^Virksomheter/, 'Digitaliseringsdirektoratet\n\n NAV ');
    type(/^Dokumenter/, `${u1}\n${u2}\n`);
    type(/^Startdato/, '2018-01-01');
    create();

    await waitFor(() => expect(writes.some((c) => c.url.endsWith('/pipelines'))).toBe(true));
    expect(writes.find((c) => c.url.endsWith('/pipelines'))?.body).toMatchObject({
      source: {
        kind: 'kudos',
        types: ['Årsrapport'],
        since: '2018-01-01',
        until: '2023-12-31',
        orgs: ['Digitaliseringsdirektoratet', 'NAV'],
        documents: [u1, u2],
      },
    });
  });

  it('a start date set in the form is saved as that date, not rounded to a year', async () => {
    const { writes, fetch } = recorded();
    await openNew(fetch);
    type(/^Startdato/, '2021-08-17');
    create();
    await waitFor(() => expect(writes.some((c) => c.url.endsWith('/pipelines'))).toBe(true));
    expect(writes.find((c) => c.url.endsWith('/pipelines'))?.body).toMatchObject({
      source: { since: '2021-08-17' },
    });
    cleanup();

    const saved = await openSaved({ kind: 'kudos', types: [], since: '2020-03-15' });
    expect(valueOf(/^Startdato/)).toBe('2020-03-15');
    type(/^Startdato/, '2019-11-30');
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    expect(saved.find((c) => c.method === 'PUT')?.body).toMatchObject({
      source: { since: '2019-11-30' },
    });
  });

  it("a Kudos document list with an invalid UUID is refused by line, in the API's words", async () => {
    const { fetch } = recorded({}, (url, method) =>
      method === 'POST' && url.endsWith('/pipelines')
        ? refusal([{ path: 'spec.source.documents.1', message: invalidUuid }])
        : undefined,
    );
    await openNew(fetch);
    type(/^Dokumenter/, `${u1}\n\nikke-en-uuid\n${u2}`);
    create();

    await waitFor(() =>
      expect(screen.getByLabelText(/^Dokumenter/).getAttribute('aria-invalid')).toBe('true'),
    );
    // The blank line counts, so the number is the line the owner sees.
    expect(screen.getAllByText(new RegExp(`Linje 3: ${invalidUuid}`)).length).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#/datasets/new');
    type(/^Dokumenter/, u1);
    expect(screen.getByLabelText(/^Dokumenter/).getAttribute('aria-invalid')).not.toBe('true');
  });

  it("on a saved Kudos pipeline, a change that narrows the slice is refused with the API's reason, and nothing is saved", async () => {
    const writes = await openSaved(
      { kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' },
      (url, method) =>
        method === 'PUT' && url.includes('/pipelines/')
          ? refusal([{ path: 'spec.source.since', message: narrowed }])
          : undefined,
    );
    type('Navn', 'Nytt navn');
    type(/^Startdato/, '2022-01-01');
    save();

    expect((await screen.findAllByText(new RegExp(narrowed.slice(0, 80)))).length).toBeGreaterThan(
      0,
    );
    expect(writes.map((c) => c.method)).toEqual(['PUT']);
    expect(writes[0]?.url).toContain('/pipelines/kudos');
    expect(screen.queryByText(/Lagret kl\./)).toBeNull();
  });

  it('a saved Kudos pipeline offers only what widens its slice', async () => {
    await openSaved({
      kind: 'kudos',
      types: ['Evaluering', 'En eldre type'],
      since: '2020-03-15',
      until: '2023-12-31',
    });
    expectAccessible();
    expect(screen.getByLabelText(/^Startdato/).getAttribute('max')).toBe('2020-03-15');
    expect(screen.getByLabelText(/^Sluttdato/).getAttribute('min')).toBe('2023-12-31');
    const kept = screen.getByRole('checkbox', { name: 'En eldre type' }) as HTMLInputElement;
    expect(kept.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(kept);
    expect(kept.checked).toBe(true);
    // Not limited today, so setting them would narrow the slice.
    expect(screen.queryByLabelText(/^Virksomheter/)).toBeNull();
    expect(screen.queryByLabelText(/^Dokumenter/)).toBeNull();
    expect(screen.getByText(/Ikke avgrenset: Virksomheter, Dokumenter\./)).toBeTruthy();
    cleanup();

    await openSaved({ kind: 'kudos', types: [], since: '2020-03-15' });
    expect(screen.queryByRole('checkbox', { name: 'Evaluering' })).toBeNull();
    expect(screen.getByText(/Ikke avgrenset: Dokumenttyper, Sluttdato/)).toBeTruthy();
  });

  it('a saved Kudos pipeline can be widened to every document type', async () => {
    const writes = await openSaved({ kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Alle dokumenttyper' }));
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    expect(writes.find((c) => c.method === 'PUT')?.body).toMatchObject({ source: { types: [] } });
  });

  it('saving a widened slice keeps the fields only JSON sets', async () => {
    const stored = {
      kind: 'kudos' as const,
      types: ['Evaluering'],
      since: '2020-03-15',
      profile: 'preprod' as const,
      startingPage: 4,
    };
    const writes = await openSaved(stored);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Instruks' }));
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    expect((writes.find((c) => c.method === 'PUT')?.body as { source: unknown }).source).toEqual({
      ...stored,
      types: ['Evaluering', 'Instruks'],
    });
  });

  it('a half-typed date is not saved as no date', async () => {
    const writes = await openSaved({ kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' });
    const since = screen.getByLabelText(/^Startdato/);
    fireEvent.change(since, { target: { value: '' } });
    Object.defineProperty(since, 'validity', { value: { badInput: true }, configurable: true });
    fireEvent.blur(since);
    save();
    expect(await screen.findByText('Skriv hele datoen, eller tøm feltet.')).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it('changing one date leaves the limits of the other alone, so a half-typed date is not wiped', async () => {
    const { fetch } = recorded();
    await openNew(fetch);
    const until = screen.getByLabelText(/^Sluttdato/);
    const before = until.getAttribute('min');
    type(/^Startdato/, '2019-05-01');
    expect(until.getAttribute('min')).toBe(before);
  });

  it('correcting a refused slice takes the refusal away', async () => {
    await openSaved({ kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' }, (url, method) =>
      method === 'PUT' && url.includes('/pipelines/')
        ? refusal([{ path: 'spec.source.since', message: narrowed }])
        : undefined,
    );
    type(/^Startdato/, '2022-01-01');
    save();
    expect((await screen.findAllByText(/startdatoen flyttes/)).length).toBe(2);
    type(/^Startdato/, '2019-01-01');
    expect(screen.queryByText(/startdatoen flyttes/)).toBeNull();
  });

  it('naming documents takes away the start date the form filled in, never one the owner set', async () => {
    const { fetch } = recorded();
    await openNew(fetch);
    expect(valueOf(/^Startdato/)).toBe('2020-01-01');
    type(/^Dokumenter/, u1);
    expect(valueOf(/^Startdato/)).toBe('');
    expect(screen.getByText(/Startdatoen er tom/)).toBeTruthy();
    cleanup();

    const again = recorded();
    await openNew(again.fetch);
    type(/^Startdato/, '2019-05-01');
    type(/^Dokumenter/, u1);
    expect(valueOf(/^Startdato/)).toBe('2019-05-01');
  });

  const halfType = (label: RegExp) =>
    Object.defineProperty(screen.getByLabelText(label), 'validity', {
      value: { badInput: true },
      configurable: true,
    });
  const pipelineBody = async (writes: { url: string; body: unknown }[]) => {
    await waitFor(() => expect(writes.some((c) => c.url.endsWith('/pipelines'))).toBe(true));
    return writes.find((c) => c.url.endsWith('/pipelines'))?.body as { source: KudosSource };
  };

  it('Enter in a half-typed date refuses the new slice instead of reading without that limit', async () => {
    const { writes, fetch } = recorded();
    await openNew(fetch);
    halfType(/^Sluttdato/);
    const form = screen.getByLabelText(/^Sluttdato/).closest('form');
    if (!form) throw new Error('the new-dataset form is gone');
    fireEvent.submit(form);
    expect((await screen.findAllByText('Skriv hele datoen, eller tøm feltet.')).length).toBe(2);
    expect(writes).toEqual([]);
  });

  it('saving with a half-typed date is refused without leaving the field first', async () => {
    const writes = await openSaved({ kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' });
    type(/^Startdato/, '');
    halfType(/^Startdato/);
    save();
    expect(await screen.findByText('Skriv hele datoen, eller tøm feltet.')).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it('emptying the document list brings back the start date the form filled in', async () => {
    const { writes, fetch } = recorded();
    await openNew(fetch);
    fireEvent.click(screen.getByRole('checkbox', { name: 'NOU' }));
    type(/^Dokumenter/, u1);
    type(/^Dokumenter/, '');
    expect(valueOf(/^Startdato/)).toBe('2020-01-01');
    create();
    expect((await pipelineBody(writes)).source.since).toBe('2020-01-01');
  });

  it('a start date the owner set stays, even when it is the one the form fills in', async () => {
    const { fetch } = recorded();
    await openNew(fetch);
    type(/^Startdato/, '2019-05-01');
    type(/^Startdato/, '2020-01-01');
    type(/^Dokumenter/, u1);
    expect(valueOf(/^Startdato/)).toBe('2020-01-01');
    type(/^Startdato/, '');
    type(/^Dokumenter/, '');
    expect(valueOf(/^Startdato/)).toBe('');
  });

  it('a new slice is not made while its fields are missing, and they can be fetched again', async () => {
    let down = true;
    const { writes, fetch } = recorded({}, (url) =>
      down && decodeURIComponent(url).endsWith('/schemas/KudosSource@v1')
        ? Response.json({ title: 'Feil', status: 500 }, { status: 500 })
        : undefined,
    );
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    fireEvent.click(screen.getByRole('radio', { name: /Kudos/ }));
    type('Navn', 'Utvalget');
    type('Begrunnelse', 'Utvalget skal brukes i rapportassistenten');
    const retry = await screen.findByRole('button', { name: 'Prøv igjen' });
    create();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes).toEqual([]);
    down = false;
    fireEvent.click(retry);
    expect(await screen.findByLabelText(/^Startdato/)).toBeTruthy();
    create();
    expect((await pipelineBody(writes)).source.kind).toBe('kudos');
  });

  it('who may search is saved as chosen last, also after a refused slice', async () => {
    let refuse = true;
    const { writes, fetch } = recorded({}, (url, method) =>
      refuse && method === 'POST' && url.endsWith('/pipelines')
        ? refusal([{ path: 'spec.source.documents.0', message: invalidUuid }])
        : undefined,
    );
    await openNew(fetch);
    const [own, all] = ['tenant', 'all'].map((value) => {
      const radio = document.querySelector(`input[name="search-scope"][value="${value}"]`);
      if (!radio) throw new Error('the search scope choice is gone');
      return radio;
    }) as [Element, Element];
    fireEvent.click(all);
    type(/^Dokumenter/, 'ikke-en-uuid');
    create();
    expect((await screen.findAllByText(new RegExp(invalidUuid))).length).toBeGreaterThan(0);
    refuse = false;
    type(/^Dokumenter/, u1);
    fireEvent.click(own);
    create();
    await waitFor(() => expect(writes.filter((c) => c.url.endsWith('/pipelines')).length).toBe(2));
    const change = writes.find(
      (c) => (c.body as { searchScope?: string }).searchScope === 'tenant',
    );
    expect(change, 'the dataset is changed to the last choice').toBeTruthy();
  });

  it('a widened slice stays saved when the dataset is refused, and the alert says which part was saved', async () => {
    let refuse = true;
    const writes = await openSaved(
      { kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' },
      (url, method) =>
        refuse && method === 'PUT' && !url.includes('/pipelines/')
          ? Response.json({ title: 'Busy', status: 503 }, { status: 503 })
          : undefined,
    );
    type('Navn', 'Nytt navn');
    type(/^Startdato/, '2019-01-01');
    save();
    expect(
      await screen.findByText(/Kilden og innlesingen er lagret, men ikke resten/),
    ).toBeTruthy();
    expect(screen.queryByText(/Endringene ble ikke lagret/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Forkast' }));
    expect(valueOf(/^Startdato/)).toBe('2019-01-01');
    refuse = false;
    type('Navn', 'Et annet navn');
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    const sent = writes.filter((c) => c.url.includes('/pipelines/')).map((c) => c.body);
    expect(sent.at(-1)).toMatchObject({ source: { since: '2019-01-01' } });
  });

  it('saving only a name sends the slice as it is stored now, not as it was when the form opened', async () => {
    let widened = false;
    const source = { kind: 'kudos' as const, types: ['Evaluering'], since: '2020-03-15' };
    const stored = { ...source, since: '2018-01-01' };
    const writes = await openSaved(source, (url, method) =>
      widened && method === 'GET' && url.endsWith('/pipelines')
        ? Response.json({
            data: [
              { id: 'kudos', version: 2, spec: { name: 'E', source: stored, schedule: 'none' } },
            ],
          })
        : undefined,
    );
    widened = true;
    type('Navn', 'Nytt navn');
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    expect(writes.find((c) => c.url.includes('/pipelines/'))?.body).toMatchObject({
      source: stored,
    });
  });

  it('a refusal of the document types is read out with the group of types', async () => {
    const message = 'dokumenttypene avgrenses';
    await openSaved({ kind: 'kudos', types: ['Evaluering'] }, (_url, method) =>
      method === 'PUT' ? refusal([{ path: 'spec.source.types', message }]) : undefined,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'NOU' }));
    save();
    await screen.findAllByText(new RegExp(message));
    const group = screen.getByRole('group', { name: /^Dokumenttyper/ });
    const ids = group.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids.map((x) => document.getElementById(x)?.textContent)).toContain(message);
  });

  it('a slice with no limit left is refused in words that name documents as a limit too', async () => {
    const { fetch } = recorded();
    await openNew(fetch);
    type(/^Startdato/, '');
    create();
    expect(
      await screen.findByText(/dokumenttyper, en startdato eller navngitte dokumenter/),
    ).toBeTruthy();
  });

  it('offers every document type KUDOS has', async () => {
    const { fetch } = recorded();
    await openNew(fetch);
    expect(screen.getByRole('checkbox', { name: 'Områdegjennomgang' })).toBeTruthy();
  });

  it('a change made elsewhere since the form opened is kept in every field the owner did not touch', async () => {
    let changed = false;
    const writes = await openSaved(
      { kind: 'kudos', types: ['Evaluering'], since: '2020-03-15' },
      (url, method) =>
        changed && method === 'GET' && url.endsWith('/pipelines')
          ? Response.json({
              data: [
                {
                  id: 'kudos',
                  version: 2,
                  spec: {
                    name: 'Evalueringer',
                    source: { kind: 'kudos', types: ['Evaluering'], since: '2018-01-01' },
                    schedule: 'daily',
                  },
                },
              ],
            })
          : undefined,
    );
    changed = true;
    fireEvent.click(screen.getByRole('checkbox', { name: 'NOU' }));
    save();
    expect(await screen.findByText(/Lagret kl\./)).toBeTruthy();
    expect(writes.find((c) => c.url.includes('/pipelines/'))?.body).toMatchObject({
      source: { types: ['Evaluering', 'NOU'], since: '2018-01-01' },
      schedule: 'daily',
    });
  });

  it('a date completed after Enter is no longer called half typed when the API then refuses the slice', async () => {
    const { fetch } = recorded({}, (url, method) =>
      method === 'POST' && url.endsWith('/pipelines')
        ? refusal([{ path: 'spec.source.documents.0', message: invalidUuid }])
        : undefined,
    );
    await openNew(fetch);
    type(/^Dokumenter/, 'ikke-en-uuid');
    halfType(/^Sluttdato/);
    create();
    expect((await screen.findAllByText('Skriv hele datoen, eller tøm feltet.')).length).toBe(2);
    Object.defineProperty(screen.getByLabelText(/^Sluttdato/), 'validity', {
      value: { badInput: false },
      configurable: true,
    });
    type(/^Sluttdato/, '2023-12-31');
    create();
    expect((await screen.findAllByText(new RegExp(invalidUuid))).length).toBeGreaterThan(0);
    expect(screen.queryByText('Skriv hele datoen, eller tøm feltet.')).toBeNull();
  });
});
