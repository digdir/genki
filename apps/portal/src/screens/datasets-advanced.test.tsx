// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { DatasetDetailView, PipelineView } from '../api/datasets';
import { mockAnsattporten } from '../auth';
import { exampleOrganisations, mockFetch, type FeatureMockOptions } from '../mock';
import { exampleLiveDatasets } from '../mock/datasets';
import { expectAccessible } from '../test-utils';
import { aliasChange } from './datasets/advanced-model';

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
    expect(screen.getAllByText(/Linje 2: start med a til z eller et tall/).length).toBe(2);
    expect(writes).toEqual([]);
  });

  it('an emptied limit is left out, so the API sets its default', async () => {
    const writes = await open({ spec: { maxDocumentFailures: 50 } });
    type(failures, '');
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).not.toHaveProperty('maxDocumentFailures');
  });

  it('an alias added elsewhere since the form opened is kept', () => {
    const saved = { failures: '', aliases: 'a\nb' };
    const stored = { scope: '999888777', aliases: ['999888777/a', '999888777/b', '999888777/c'] };
    expect(aliasChange(stored, { ...saved, aliases: 'a\nd' }, saved)).toEqual(['a', 'c', 'd']);
  });
});
