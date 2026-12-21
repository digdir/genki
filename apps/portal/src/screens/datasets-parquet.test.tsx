// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { ParquetMapping } from '../api/datasets';
import { mockAnsattporten } from '../auth';
import { exampleOrganisations, mockFetch, type FeatureMockOptions } from '../mock';

document.getAnimations ??= () => [];
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

interface Call {
  url: string;
  method: string;
  body: unknown;
}

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const recorded = (
  datasets: FeatureMockOptions['datasets'] = {},
  override?: (url: string) => Response | undefined,
) => {
  const calls: Call[] = [];
  const base = mockFetch(undefined, undefined, undefined, undefined, { features: { datasets } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const raw = init?.body;
    calls.push({
      url: urlOf(input),
      method: init?.method ?? 'GET',
      body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : undefined,
    });
    return override?.(urlOf(input)) ?? base(input, init);
  };
  return { calls, fetch };
};

const renderLive = async (path: string, fetch: typeof globalThis.fetch) => {
  const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
  await auth.login();
  window.location.hash = path;
  return render(<App auth={auth} fetch={fetch} live />);
};

// The mock reads the same footer for any source: these columns, 391 rows.
const footer = ['record_id', 'name', 'summary', 'country', 'source_url', 'published'];
const previews = (calls: Call[]) =>
  calls.filter((c) => c.method === 'POST' && c.url.endsWith('/source-preview'));
const optionsOf = (label: string) =>
  [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value);

const parquetPipeline = (mapping: ParquetMapping) => ({
  '999888777/nettsider': [
    {
      id: 'parquet',
      version: 1,
      spec: {
        name: 'Every AI Policy Ever',
        source: {
          kind: 'parquet' as const,
          huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
          mapping,
        },
        schedule: 'weekly' as const,
      },
    },
  ],
});
const nettsider = `#/datasets/${encodeURIComponent('999888777/nettsider')}/source`;

const saveWithReason = (reason: string) => {
  const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
  fireEvent.change(within(bar).getByLabelText('Begrunnelse'), { target: { value: reason } });
  fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));
};

describe('a Parquet source in the portal (issue 1441)', () => {
  it("the mapping offers only the columns the file's footer lists", async () => {
    const { calls, fetch } = recorded();
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    fireEvent.click(screen.getByRole('radio', { name: /Parquet/ }));
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Every AI Policy Ever' } });
    fireEvent.change(screen.getByLabelText('Navn på Hugging Face'), {
      target: { value: 'kelkalot/every-ai-policy-ever' },
    });
    fireEvent.change(screen.getByLabelText('Sti til filen'), {
      target: { value: 'data/records.parquet' },
    });
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Søkbare KI-retningslinjer fra hele verden' },
    });
    expect(screen.queryByLabelText('ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Les kolonnene i filen' }));

    expect(await screen.findByText('391 rader og 6 kolonner i filen.')).toBeTruthy();
    expect(optionsOf('ID')).toEqual(['', ...footer]);
    expect(optionsOf('Tittel')).toEqual(['', ...footer]);
    expect(optionsOf('Lenke')).toEqual(['', ...footer]);
    const text = screen.getByRole('group', { name: /^Tekst/ });
    expect(
      within(text)
        .getAllByRole('checkbox')
        .map((c) => c.parentElement?.textContent),
    ).toEqual(footer);
    expect(previews(calls)[0]?.body).toEqual({
      source: {
        kind: 'parquet',
        huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
      },
      rows: 5,
    });

    fireEvent.click(
      within(screen.getByRole('group', { name: /^Felter å filtrere på/ })).getByRole('checkbox', {
        name: 'country',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Vis de første radene som dokumenter' }));
    expect(await screen.findByText('AI policy 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(true),
    );
    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pipelines'));
    expect(created?.body).toMatchObject({
      id: 'parquet',
      source: {
        kind: 'parquet',
        huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
        mapping: {
          fields: {
            id: 'record_id',
            title: 'name',
            text: ['summary'],
            url: 'source_url',
            metadata: ['country'],
          },
        },
      },
    });
  });

  it('reading the columns without a reason asks only for the reason, not to read the columns first', async () => {
    const { calls, fetch } = recorded();
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    fireEvent.click(screen.getByRole('radio', { name: /Parquet/ }));
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Every AI Policy Ever' } });
    fireEvent.change(screen.getByLabelText('Navn på Hugging Face'), {
      target: { value: 'kelkalot/every-ai-policy-ever' },
    });
    fireEvent.change(screen.getByLabelText('Sti til filen'), {
      target: { value: 'data/records.parquet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les kolonnene i filen' }));

    expect(await screen.findByRole('link', { name: /begrunnelse på minst 10 tegn/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Les kolonnene i filen før du lagrer.' })).toBeNull();
    expect(previews(calls)).toEqual([]);
  });

  it('a file the API cannot read says why, as a failed read and not a failed run', async () => {
    const reason = 'Website fetch host resolves to a private or reserved address: 10.0.0.5';
    const { fetch } = recorded({}, (url) =>
      url.endsWith('/source-preview')
        ? Response.json(
            {
              type: 'about:blank',
              title: 'The source could not be read',
              status: 422,
              errors: [{ path: 'source', message: reason }],
            },
            { status: 422, headers: { 'content-type': 'application/problem+json' } },
          )
        : undefined,
    );
    await renderLive('#/datasets/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    fireEvent.click(screen.getByRole('radio', { name: /Parquet/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'En https-adresse' }));
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Privat fil' } });
    fireEvent.change(screen.getByLabelText('Adresse til filen'), {
      target: { value: 'https://10.0.0.5/a.parquet' },
    });
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Prøver en fil på et privat nett' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les kolonnene i filen' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Kunne ikke lese filen' })).toBeTruthy();
    expect(alert.textContent).toContain('private or reserved');
    expect(screen.queryByText('Vi fikk ikke startet innlesingen')).toBeNull();
  });

  it("a mapping naming a column the file does not have is refused with the column's name before saving", async () => {
    const { calls, fetch } = recorded({
      pipelines: parquetPipeline({
        fields: { id: 'record_id', title: 'titel', text: ['summary'] },
      }),
    });
    await renderLive(nettsider, fetch);
    fireEvent.click(await screen.findByRole('button', { name: 'Les kolonnene i filen' }));
    expect(await screen.findByText('Filen har ingen kolonne titel.')).toBeTruthy();
    expect(optionsOf('Tittel')).toEqual(['', 'titel', ...footer]);

    fireEvent.click(
      within(screen.getByRole('group', { name: /^Felter å filtrere på/ })).getByRole('checkbox', {
        name: 'country',
      }),
    );
    saveWithReason('Landet skal kunne filtreres på');

    expect(
      await screen.findByText(/Filen har ikke disse kolonnene: titel\. Velg kolonner filen har\./),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('saving the columns in the settings keeps the lookups, conditions and fixed values it does not show', async () => {
    const lookups = [
      {
        url: 'https://data.example/land.parquet',
        key: 'country',
        on: 'country',
        fields: ['region'],
      },
    ];
    const filter = [{ column: 'country', op: 'neq', value: 'Atlantis' }];
    const { calls, fetch } = recorded({
      pipelines: parquetPipeline({
        fields: {
          id: 'record_id',
          title: 'titel',
          text: ['summary'],
          constants: { source: 'every-ai-policy' },
        },
        filter,
        lookups,
      }),
    });
    await renderLive(nettsider, fetch);
    expect(
      await screen.findByText(/kelkalot\/every-ai-policy-ever: data\/records\.parquet/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Les kolonnene i filen' }));
    fireEvent.change(await screen.findByLabelText('Tittel'), { target: { value: 'name' } });
    saveWithReason('Tittelen ligger i kolonnen name');

    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
      source: {
        kind: 'parquet',
        mapping: {
          fields: { title: 'name', constants: { source: 'every-ai-policy' } },
          filter,
          lookups,
        },
      },
    });
  });
});
