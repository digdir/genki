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

const recorded = (datasets: FeatureMockOptions['datasets'] = {}) => {
  const calls: Call[] = [];
  const base = mockFetch(undefined, undefined, undefined, undefined, { features: { datasets } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const raw = init?.body;
    calls.push({
      url: urlOf(input),
      method: init?.method ?? 'GET',
      body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : undefined,
    });
    return base(input, init);
  };
  return { calls, fetch };
};

const renderLive = async (path: string, fetch: typeof globalThis.fetch) => {
  const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
  await auth.login();
  window.location.hash = path;
  return render(<App auth={auth} fetch={fetch} live />);
};

// The mock reads these keys from any JSONL file, as ki-tiltak.jsonl has them.
const keys = ['id', 'navn', 'beskrivelse', 'fase', 'virksomhet', 'url'];
const previews = (calls: Call[]) =>
  calls.filter((c) => c.method === 'POST' && c.url.endsWith('/source-preview'));
const optionsOf = (label: string) =>
  [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value);

const startJsonl = async (fetch: typeof globalThis.fetch) => {
  await renderLive('#/datasets/new', fetch);
  await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
  fireEvent.click(screen.getByRole('radio', { name: /JSON Lines/ }));
  fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'KI-tiltak' } });
  fireEvent.change(screen.getByLabelText('Begrunnelse'), {
    target: { value: 'Søkbare KI-tiltak i offentlig sektor' },
  });
};

const jsonlPipeline = (mapping: ParquetMapping) => ({
  '999888777/nettsider': [
    {
      id: 'jsonl',
      version: 1,
      spec: {
        name: 'KI-tiltak',
        source: {
          kind: 'jsonl' as const,
          url: 'https://ki.norge.no/data/ki-tiltak.jsonl',
          mapping,
        },
        schedule: 'weekly' as const,
      },
    },
  ],
});
const nettsider = `#/datasets/${encodeURIComponent('999888777/nettsider')}/source`;

describe('a JSONL source in the portal (issue 1742)', () => {
  it('an uploaded .jsonl file shows its keys and the lines a run stops on, and saves a jsonl pipeline', async () => {
    const { calls, fetch } = recorded();
    await startJsonl(fetch);
    expect(screen.queryByRole('radio', { name: 'Hugging Face' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'En fil jeg laster opp' }));
    const picker = screen.getByLabelText('Velg fil') as HTMLInputElement;
    expect(picker.accept).toBe('.jsonl');
    fireEvent.change(picker, { target: { files: [new File(['{}\n'], 'ki-tiltak.jsonl')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Les nøklene i filen' }));

    expect(await screen.findByText('6 nøkler i de første linjene i filen.')).toBeTruthy();
    expect(previews(calls)[0]?.body).toEqual({
      source: { kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' } },
      rows: 5,
    });
    const refused = screen.getByRole('heading', { name: 'En innlesing stopper på disse linjene' });
    expect(refused.closest('div')?.textContent).toContain('Linje 4: ikke gyldig JSON');
    expect(optionsOf('ID')).toEqual(['', ...keys]);
    expect(optionsOf('Tittel')).toEqual(['', ...keys]);

    fireEvent.change(screen.getByLabelText('Tittel'), { target: { value: 'navn' } });
    const text = screen.getByRole('group', { name: /^Tekst/ });
    fireEvent.click(within(text).getByRole('checkbox', { name: 'beskrivelse' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: /^Felter å filtrere på/ })).getByRole('checkbox', {
        name: 'fase',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(true),
    );
    const created = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pipelines'));
    expect(created?.body).toMatchObject({
      id: 'jsonl',
      source: {
        kind: 'jsonl',
        upload: { name: 'ki-tiltak.jsonl' },
        mapping: {
          fields: { id: 'id', title: 'navn', text: ['beskrivelse'], metadata: ['fase'] },
        },
      },
    });
  });

  it('a .jsonl file at an https address is read as a jsonl source', async () => {
    const { calls, fetch } = recorded();
    await startJsonl(fetch);
    fireEvent.change(screen.getByLabelText('Adresse til filen'), {
      target: { value: 'ki.norge.no/data/ki-tiltak.jsonl' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les nøklene i filen' }));
    expect(
      await screen.findByRole('link', { name: 'Skriv en https-adresse til en .jsonl-fil.' }),
    ).toBeTruthy();
    expect(previews(calls)).toEqual([]);

    fireEvent.change(screen.getByLabelText('Adresse til filen'), {
      target: { value: 'https://ki.norge.no/data/ki-tiltak.jsonl' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les nøklene i filen' }));
    expect(await screen.findByText('6 nøkler i de første linjene i filen.')).toBeTruthy();
    expect(previews(calls)[0]?.body).toEqual({
      source: { kind: 'jsonl', url: 'https://ki.norge.no/data/ki-tiltak.jsonl' },
      rows: 5,
    });
  });

  it("a mapping naming a key the file does not have is refused with the key's name before saving", async () => {
    const { calls, fetch } = recorded({
      pipelines: jsonlPipeline({ fields: { id: 'id', title: 'tittel', text: ['beskrivelse'] } }),
    });
    await renderLive(nettsider, fetch);
    expect(await screen.findByText('https://ki.norge.no/data/ki-tiltak.jsonl')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Les nøklene i filen' }));
    expect(await screen.findByText('Filen har ingen nøkkel tittel.')).toBeTruthy();

    fireEvent.click(
      within(screen.getByRole('group', { name: /^Felter å filtrere på/ })).getByRole('checkbox', {
        name: 'fase',
      }),
    );
    const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
    fireEvent.change(within(bar).getByLabelText('Begrunnelse'), {
      target: { value: 'Fasen skal kunne filtreres på' },
    });
    fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));

    expect(
      await screen.findByText(/Filen har ikke disse nøklene: tittel\. Velg nøkler filen har\./),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });
});
