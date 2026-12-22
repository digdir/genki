// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { DatasetDetailView, PipelineView } from '../api/datasets';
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

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const valueOf = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;

const fullId = '999888777/sider';
const failures = /^Stopp innlesingen når så mange/;
const names = /^Andre navn/;

const open = async (
  change: { view?: Partial<DatasetDetailView>; spec?: object; pipelines?: PipelineView[] } = {},
  override?: (url: string, method: string) => Response | undefined,
) => {
  const own = exampleLiveDatasets.find((d) => d.id === 'nettsider');
  if (!own) throw new Error('the example datasets changed');
  const { writes, fetch } = recorded(
    {
      datasets: [
        {
          ...own,
          id: 'sider',
          fullId,
          scope: '999888777',
          name: 'Sider',
          aliases: ['999888777/gammelt'],
          ...change.view,
        },
      ],
      pipelines: {
        [fullId]: change.pipelines ?? [
          {
            id: 'web',
            version: 1,
            spec: {
              name: 'Sider',
              source: {
                kind: 'website',
                sitemap: 'https://example.no/sitemap.xml',
                include: [],
                exclude: [],
              },
              schedule: 'none',
              maxDocumentFailures: 10,
              ...change.spec,
            },
          },
        ],
      },
    },
    override,
  );
  await renderLive(`#/datasets/${encodeURIComponent(fullId)}/source`, fetch);
  fireEvent.click(await screen.findByText('Avansert'));
  await screen.findByLabelText(names);
  return writes;
};
const save = () => {
  const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
  fireEvent.change(within(bar).getByLabelText('Begrunnelse'), {
    target: { value: 'Flere feil er greit' },
  });
  fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));
};
const isPipeline = (w: { url: string }) => w.url.includes('/pipelines/');

describe('the advanced dataset settings (issue 1439)', () => {
  it('the advanced settings save maxDocumentFailures and aliases with the reason', async () => {
    const writes = await open();
    expectAccessible();
    expect(valueOf(failures)).toBe('10');
    expect(valueOf(names)).toBe('gammelt');
    type(failures, '200');
    type(names, 'gammelt\n\n nytt ');
    save();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes.find(isPipeline)?.body).toMatchObject({ maxDocumentFailures: 200 });
    expect(writes.find((w) => !isPipeline(w))?.body).toMatchObject({
      aliases: ['gammelt', 'nytt'],
    });
    expect(writes.map((w) => decodeURIComponent(w.reason ?? ''))).toEqual([
      'Flere feil er greit',
      'Flere feil er greit',
    ]);
  });

  it("search phrases are shown as unavailable, with the API's reason, for a dataset on the knowledge database", async () => {
    await open();
    expect(screen.getByText('Søkefraser')).toBeTruthy();
    expect(
      screen.getByText(/søkefraser kan ikke fylle et datasett i kunnskapsdatabasen/),
    ).toBeTruthy();
  });

  it("a setting the dataset's engine does not read is not offered", async () => {
    await open({ pipelines: [] });
    expect(screen.queryByLabelText(failures)).toBeNull();
    expect(screen.queryByText('Søkefraser')).toBeNull();
    cleanup();
    await open({}, (url, method) =>
      method === 'GET' && url.endsWith('/pipelines')
        ? Response.json({
            data: [
              {
                id: 'web',
                version: 1,
                spec: { name: 'Sider', source: { kind: 'upload' }, schedule: 'none' },
                settings: {
                  maxDocumentFailures: { available: false },
                  phrases: { available: false },
                },
              },
            ],
          })
        : undefined,
    );
    expect(screen.queryByLabelText(failures)).toBeNull();
    expect(screen.queryByText('Søkefraser')).toBeNull();
    cleanup();
    await open();
    expect(screen.queryByLabelText(/samtidig|parallel/i)).toBeNull();
    expect(screen.queryByLabelText(/fasett|facet/i)).toBeNull();
  });

  it("an alias another dataset already has is refused in the API's words", async () => {
    const message = 'navnet 999888777/delt er alt i bruk';
    await open({}, (url, method) =>
      method === 'PUT' && !url.includes('/pipelines/')
        ? refusal([
            { path: 'datasets.0.aliases.1', message },
            { path: 'datasets.3.aliases.0', message },
          ])
        : undefined,
    );
    type(names, 'gammelt\ndelt');
    save();
    await waitFor(() => expect(screen.getAllByText(new RegExp(message))).toHaveLength(2));
    expect(screen.getByLabelText(names).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(`Endringene ble ikke lagret. ${message}`);
  });

  it('a limit out of range or an invalid name is refused before anything is sent', async () => {
    const writes = await open();
    type(failures, '0');
    type(names, 'gammelt\nIkke gyldig');
    save();
    expect((await screen.findAllByText(/Skriv et helt tall fra 1 til 100/)).length).toBe(2);
    expect(screen.getAllByText(/Linje 2: bruk små bokstaver/).length).toBe(2);
    expect(writes).toEqual([]);
  });

  it('an emptied limit is left out, so the API sets its default', async () => {
    const writes = await open({ spec: { maxDocumentFailures: 50 } });
    type(failures, '');
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).not.toHaveProperty('maxDocumentFailures');
  });

  const datasetWrites = (writes: { url: string; body: unknown }[]) =>
    writes.filter((w) => !isPipeline(w)).map((w) => (w.body as { aliases?: string[] }).aliases);

  it('a name added elsewhere since the form opened is kept, and shown after the save', async () => {
    let elsewhere = false;
    const writes = await open({}, (url, method) =>
      elsewhere && method === 'GET' && /\/datasets\/sider$/.test(url)
        ? Response.json({
            ...exampleLiveDatasets.find((d) => d.id === 'nettsider'),
            id: 'sider',
            fullId,
            scope: '999888777',
            aliases: ['999888777/gammelt', '999888777/andres'],
          })
        : method === 'PUT'
          ? void (elsewhere = false)
          : undefined,
    );
    elsewhere = true;
    type(names, 'gammelt\nnytt');
    save();
    await waitFor(() => expect(datasetWrites(writes)).toEqual([['gammelt', 'andres', 'nytt']]));
    await waitFor(() => expect(valueOf(names)).toBe('gammelt\nandres\nnytt'));
  });

  it("a name typed with the organisation's prefix is the same name without it", async () => {
    const writes = await open();
    type(names, 'gammelt\n999888777/gammelt\n999888777/nytt');
    save();
    await waitFor(() => expect(datasetWrites(writes)).toEqual([['gammelt', 'nytt']]));
    await waitFor(() => expect(valueOf(names)).toBe('gammelt\nnytt'));
    type(names, 'gammelt');
    save();
    await waitFor(() => expect(datasetWrites(writes)).toHaveLength(2));
    expect(datasetWrites(writes)[1]).toEqual(['gammelt']);
  });

  it('a name a published service uses is refused at the names field', async () => {
    const message = '999888777/gammelt brukes av en publisert tjeneste';
    await open({}, (url, method) =>
      method === 'PUT' && !url.includes('/pipelines/')
        ? refusal([{ path: 'spec.aliases', message }])
        : undefined,
    );
    type(names, '');
    save();
    await waitFor(() => expect(screen.getAllByText(new RegExp(message))).toHaveLength(2));
    expect(screen.getByLabelText(names).getAttribute('aria-invalid')).toBe('true');
  });

  it('a limit saved before the names were refused counts as saved', async () => {
    const writes = await open({}, (url, method) =>
      method === 'PUT' && !url.includes('/pipelines/')
        ? refusal([{ path: 'spec.aliases', message: 'opptatt' }])
        : undefined,
    );
    type(failures, '20');
    type(names, 'delt');
    save();
    expect(
      await screen.findByText(/Kilden og innlesingen er lagret, men ikke resten/),
    ).toBeTruthy();
    type(names, 'gammelt');
    await waitFor(() =>
      expect(screen.queryByText('Du har endringer som ikke er lagret')).toBeNull(),
    );
    expect(valueOf(failures)).toBe('20');
    expect(writes.filter(isPipeline)).toHaveLength(1);
  });

  it('a stored name that starts with a sign does not stop another change', async () => {
    const writes = await open({ view: { aliases: ['999888777/_x'] } });
    type(names, '_x\nnytt');
    save();
    await waitFor(() => expect(datasetWrites(writes)).toEqual([['_x', 'nytt']]));
  });

  it('names in another order, or with a blank line, send nothing for the dataset', async () => {
    const writes = await open({ view: { aliases: ['999888777/a', '999888777/b'] } });
    type(names, 'b\n\na');
    type(failures, '20');
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText('Du har endringer som ikke er lagret')).toBeNull(),
    );
    expect(writes.every(isPipeline)).toBe(true);
  });
});
