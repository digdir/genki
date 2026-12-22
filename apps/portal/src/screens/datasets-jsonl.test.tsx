// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import type { ParquetMapping, SourcePreview } from '../api/datasets';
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

// A test's own answer to a source preview, from the mock's answer and the call's body.
type PreviewAnswer = (preview: SourcePreview, body: PreviewBody) => SourcePreview | Promise<never>;
interface PreviewBody {
  source: { mapping?: ParquetMapping };
}

const recorded = (datasets: FeatureMockOptions['datasets'] = {}, answer?: PreviewAnswer) => {
  const calls: Call[] = [];
  const base = mockFetch(undefined, undefined, undefined, undefined, { features: { datasets } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const raw = init?.body;
    const call = {
      url: urlOf(input),
      method: init?.method ?? 'GET',
      body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : undefined,
    };
    calls.push(call);
    const response = await base(input, init);
    if (!answer || call.method !== 'POST' || !call.url.endsWith('/source-preview')) return response;
    const changed = await answer(
      (await response.json()) as SourcePreview,
      call.body as PreviewBody,
    );
    return new Response(JSON.stringify(changed), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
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

const readUrl = async () => {
  fireEvent.change(screen.getByLabelText('Adresse til filen'), {
    target: { value: 'https://ki.norge.no/data/ki-tiltak.jsonl' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Les nøklene i filen' }));
  await screen.findByText('6 nøkler i de første linjene i filen.');
};

const mapTitleAndText = () => {
  fireEvent.change(screen.getByLabelText('Tittel'), { target: { value: 'navn' } });
  const text = screen.getByRole('group', { name: /^Tekst/ });
  if (!within(text).getByRole<HTMLInputElement>('checkbox', { name: 'beskrivelse' }).checked)
    fireEvent.click(within(text).getByRole('checkbox', { name: 'beskrivelse' }));
};

const saveSettingsWith = (metadata: string) => {
  fireEvent.click(
    within(screen.getByRole('group', { name: /^Felter å filtrere på/ })).getByRole('checkbox', {
      name: metadata,
    }),
  );
  const bar = screen.getByRole('region', { name: 'Du har endringer som ikke er lagret' });
  fireEvent.change(within(bar).getByLabelText('Begrunnelse'), {
    target: { value: 'Fasen skal kunne filtreres på' },
  });
  fireEvent.click(within(bar).getByRole('button', { name: 'Lagre endringene' }));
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
  it('an uploaded .jsonl file shows its keys and saves a jsonl pipeline', async () => {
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
    expect(
      screen.queryByRole('heading', { name: 'En innlesing stopper på disse linjene' }),
    ).toBeNull();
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

  it('refuses the save while the file has lines a run stops on, and names them', async () => {
    const { calls, fetch } = recorded(undefined, (preview) => ({
      ...preview,
      refused: [{ line: 4, reason: 'not valid JSON' }],
    }));
    await startJsonl(fetch);
    await readUrl();
    const refused = screen.getByRole('heading', { name: 'En innlesing stopper på disse linjene' });
    expect(refused.closest('div')?.textContent).toContain('Linje 4: ikke gyldig JSON');
    mapTitleAndText();

    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    expect(
      await screen.findByRole('link', {
        name: 'Filen har linjer en innlesing stopper på. Rett filen og les nøklene på nytt.',
      }),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(false);
  });

  it('reads the file again before saving and refuses a key the file has lost since', async () => {
    const { calls, fetch } = recorded(undefined, (preview, body) =>
      body.source.mapping ? { ...preview, missing: ['navn'], documents: [] } : preview,
    );
    await startJsonl(fetch);
    await readUrl();
    mapTitleAndText();

    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    expect(
      await screen.findByText('Filen har ikke disse nøklene: navn. Velg nøkler filen har.'),
    ).toBeTruthy();
    expect(previews(calls)).toHaveLength(2);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(false);
  });

  it('reads the file again before saving settings and refuses a key the file has lost since', async () => {
    const { calls, fetch } = recorded(
      { pipelines: jsonlPipeline({ fields: { id: 'id', title: 'navn', text: ['beskrivelse'] } }) },
      (preview, body) =>
        body.source.mapping?.fields.metadata?.length
          ? { ...preview, missing: ['fase'], documents: [] }
          : preview,
    );
    await renderLive(nettsider, fetch);
    fireEvent.click(await screen.findByRole('button', { name: 'Les nøklene i filen' }));
    await screen.findByText('6 nøkler i de første linjene i filen.');
    saveSettingsWith('fase');

    expect(
      await screen.findByText(/Filen har ikke disse nøklene: fase\. Velg nøkler filen har\./),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('lets a key past the first 1000 lines of a longer file be saved, with a warning, since a run checks every line', async () => {
    const { calls, fetch } = recorded(
      {
        pipelines: jsonlPipeline({
          fields: { id: 'id', title: 'navn', text: ['beskrivelse'], metadata: ['sen'] },
        }),
      },
      (preview) => ({ ...preview, sampled: true }),
    );
    await renderLive(nettsider, fetch);
    fireEvent.click(await screen.findByRole('button', { name: 'Les nøklene i filen' }));
    const warning = await screen.findByText(
      'De første 1000 linjene har ikke disse nøklene: sen. En innlesing sjekker hver linje.',
    );
    expect(warning.getAttribute('data-color')).toBe('warning');
    saveSettingsWith('fase');

    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  });

  it('refuses a save when the read before saving finds lines a run stops on', async () => {
    const { calls, fetch } = recorded(undefined, (preview, body) =>
      body.source.mapping
        ? { ...preview, refused: [{ line: 9, reason: 'not valid JSON' }] }
        : preview,
    );
    await startJsonl(fetch);
    await readUrl();
    mapTitleAndText();

    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    expect(
      await screen.findByText(
        'Filen har linjer en innlesing stopper på. Rett filen og les nøklene på nytt.',
      ),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(false);
  });

  it('saves a new source whose key is past the first 1000 lines of a longer file', async () => {
    const { calls, fetch } = recorded(undefined, (preview, body) =>
      body.source.mapping
        ? { ...preview, sampled: true, missing: ['sen'], documents: [] }
        : { ...preview, sampled: true },
    );
    await startJsonl(fetch);
    await readUrl();
    mapTitleAndText();

    fireEvent.click(screen.getByRole('button', { name: 'Lag dokumentsamlingen og les inn' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pipelines'))).toBe(true),
    );
  });

  it('refuses a settings save while the file has lines a run stops on', async () => {
    const { calls, fetch } = recorded(
      { pipelines: jsonlPipeline({ fields: { id: 'id', title: 'navn', text: ['beskrivelse'] } }) },
      (preview) => ({ ...preview, refused: [{ line: 4, reason: 'not valid JSON' }] }),
    );
    await renderLive(nettsider, fetch);
    fireEvent.click(await screen.findByRole('button', { name: 'Les nøklene i filen' }));
    await screen.findByText('6 nøkler i de første linjene i filen.');
    saveSettingsWith('fase');

    expect(
      await screen.findByText(
        /Filen har linjer en innlesing stopper på\. Rett filen og les nøklene på nytt\./,
      ),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('refuses a settings save when the read before saving finds lines a run stops on', async () => {
    const { calls, fetch } = recorded(
      { pipelines: jsonlPipeline({ fields: { id: 'id', title: 'navn', text: ['beskrivelse'] } }) },
      (preview, body) =>
        body.source.mapping?.fields.metadata?.length
          ? { ...preview, refused: [{ line: 9, reason: 'not valid JSON' }] }
          : preview,
    );
    await renderLive(nettsider, fetch);
    fireEvent.click(await screen.findByRole('button', { name: 'Les nøklene i filen' }));
    await screen.findByText('6 nøkler i de første linjene i filen.');
    saveSettingsWith('fase');

    expect(
      await screen.findByText(
        /Filen har linjer en innlesing stopper på\. Rett filen og les nøklene på nytt\./,
      ),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('a JSONL file is described by its keys and lines, not columns and rows', async () => {
    const { fetch } = recorded();
    await startJsonl(fetch);
    await readUrl();

    expect(screen.getByText('En nøkkel med en verdi som er ulik på hver linje.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Vis de første linjene som dokumenter' }),
    ).toBeTruthy();
    expect(screen.queryByText(/kolonne/i)).toBeNull();
  });

  it('a file picked or fields mapped for one kind of file are not kept for another', async () => {
    const { fetch } = recorded();
    await startJsonl(fetch);
    await readUrl();
    expect((screen.getByLabelText('ID') as HTMLSelectElement).value).toBe('id');

    fireEvent.click(screen.getByRole('radio', { name: /Parquet/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Les kolonnene i filen' }));
    await screen.findByLabelText('ID');
    expect((screen.getByLabelText('ID') as HTMLSelectElement).value).toBe('record_id');

    fireEvent.click(screen.getByRole('radio', { name: 'En fil jeg laster opp' }));
    const picker = screen.getByLabelText('Velg fil') as HTMLInputElement;
    fireEvent.change(picker, { target: { files: [new File(['PAR1'], 'tabell.parquet')] } });
    expect(screen.getByText('tabell.parquet')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /JSON Lines/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'En fil jeg laster opp' }));
    expect(screen.queryByText('tabell.parquet')).toBeNull();
  });

  it('the kind of file cannot be changed while its keys are read', async () => {
    const { fetch } = recorded(undefined, () => new Promise<never>(() => undefined));
    await startJsonl(fetch);
    fireEvent.change(screen.getByLabelText('Adresse til filen'), {
      target: { value: 'https://ki.norge.no/data/ki-tiltak.jsonl' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les nøklene i filen' }));

    await waitFor(() =>
      expect((screen.getByRole('radio', { name: /Parquet/ }) as HTMLInputElement).disabled).toBe(
        true,
      ),
    );
  });
});
