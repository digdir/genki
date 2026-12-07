// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LocaleProvider } from '@genai/i18n/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from './api';
import { Pipelines } from './screens/config/Pipelines';

document.getAnimations ??= () => [];
afterEach(cleanup);

interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Headers;
}

type Locale = 'nb' | 'en';

const kinds: Record<string, { label: Record<Locale, string>; help: Record<Locale, string> }> = {
  'header-based': {
    label: { nb: 'Etter overskrifter', en: 'By headings' },
    help: { nb: 'Deler ved overskriftene.', en: 'Splits at the headings.' },
  },
  'fixed-width': {
    label: { nb: 'Fast lengde', en: 'Fixed width' },
    help: { nb: 'Like lange biter.', en: 'Pieces of the same length.' },
  },
  page: {
    label: { nb: 'Side for side', en: 'Page by page' },
    help: { nb: 'Hver side er en bit.', en: 'Each page is a piece.' },
  },
  'parts-unit': {
    label: { nb: 'Side for side fra konverteringen', en: 'Page by page from the conversion' },
    help: { nb: 'Sider fra konverteringen.', en: 'Pages from the conversion.' },
  },
  'parts-section': {
    label: { nb: 'Avsnitt fra konverteringen', en: 'Sections from the conversion' },
    help: { nb: 'Avsnitt fra konverteringen.', en: 'Sections from the conversion, by heading.' },
  },
};

const length = (locale: Locale) => ({
  type: 'integer',
  exclusiveMinimum: 0,
  'x-widget': 'number',
  'x-label': locale === 'nb' ? 'Lengste bit (tegn)' : 'Longest piece (characters)',
});

/** ChunkStrategy@v1 as the API serves it in one language. */
const chunkStrategy = (locale: Locale) => ({
  $id: '/schemas/ChunkStrategy@v1',
  'x-label': locale === 'nb' ? 'Oppdeling' : 'Chunking',
  oneOf: Object.entries(kinds).map(([kind, text]) => ({
    type: 'object',
    'x-label': text.label[locale],
    'x-help': text.help[locale],
    properties: {
      kind: { type: 'string', const: kind, 'x-label': locale === 'nb' ? 'Oppdeling' : 'Chunking' },
      ...(kind === 'fixed-width'
        ? { width: length(locale), overlap: length(locale) }
        : { splitMaxLength: length(locale) }),
    },
    required: kind.startsWith('parts-') ? ['kind', 'splitMaxLength'] : ['kind'],
    additionalProperties: false,
  })),
});

const partsRefused = {
  available: false,
  reason:
    'oppdeling fra konverteringen krever et datasett i kunnskapsdatabasen, der konverteringen lagres',
};
const lockReason =
  'oppdeling endres gjennom en ny generasjon, som ikke er bygget ennå; datasettets generasjon beholder oppdelingen den ble fylt med';

const onKnowledge = {
  default: { kind: 'parts-section', splitMaxLength: 4000 },
  parts: { available: true },
  locked: {} as Record<string, string>,
};
const elsewhere = { default: { kind: 'header-based' }, parts: partsRefused, locked: {} };

const platform = (
  base: string,
  list: { data: unknown[]; chunking: unknown },
  more: Record<string, (call: Call) => [number, unknown]> = {},
) => {
  const calls: Call[] = [];
  const routes: Record<string, (call: Call) => [number, unknown]> = {
    [`GET ${base}`]: () => [200, { ...list, backend: { name: 'knowledge-jobs', available: true } }],
    'GET /schemas/ChunkStrategy@v1': (call) => [
      200,
      chunkStrategy(call.headers.get('accept-language') === 'en' ? 'en' : 'nb'),
    ],
    ...more,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const path = `${url.pathname.replace(/^\/api/, '')}${url.search}`;
    const method = init?.method ?? 'GET';
    const call = {
      method,
      path: decodeURIComponent(path),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const handler = routes[`${method} ${call.path}`];
    const [status, body] = handler ? handler(call) : [404, { title: 'Not found' }];
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, api: createApiClient({ baseUrl: '/api', fetch, token: () => 'ops' }) };
};

const base = '/tenants/991825827/datasets/sider/pipelines';

const openNew = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Ny' }));
  return screen.findByRole('combobox', { name: 'Oppdeling' });
};

const save = async (id?: string) => {
  if (id) fireEvent.change(screen.getByRole('textbox', { name: 'Id' }), { target: { value: id } });
  // The form's own reason field, above the one for running a saved pipeline.
  fireEvent.change(screen.getAllByRole('textbox', { name: /Begrunnelse/ })[0] as HTMLElement, {
    target: { value: 'Ny innlesing for sidene' },
  });
  fireEvent.click(screen.getByRole('button', { name: id ? 'Opprett' : 'Lagre ny utgave' }));
};

const optionLabels = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('the chunking picker in the pipeline form (issue 1276)', () => {
  it('the pipeline form lists the strategy kinds the API serves, with their labels in bokmål and English', async () => {
    const { api } = platform(base, { data: [], chunking: onKnowledge });
    const { unmount } = render(<Pipelines api={api} base={base} />);
    const picker = await openNew();
    await waitFor(() => expect(optionLabels(picker)).toHaveLength(6));
    expect(optionLabels(picker)).toEqual([
      'Standard: Avsnitt fra konverteringen',
      'Etter overskrifter',
      'Fast lengde',
      'Side for side',
      'Side for side fra konverteringen',
      'Avsnitt fra konverteringen',
    ]);
    unmount();

    render(
      <LocaleProvider preference="en">
        <Pipelines api={api} base={base} />
      </LocaleProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'New' }));
    const english = await screen.findByRole('combobox', { name: 'Chunking' });
    await waitFor(() => expect(optionLabels(english)).toContain('Page by page'));
    expect(optionLabels(english)).toEqual([
      'Standard: Sections from the conversion',
      'By headings',
      'Fixed width',
      'Page by page',
      'Page by page from the conversion',
      'Sections from the conversion',
    ]);
  });

  it('a parts strategy is shown as unavailable, with the reason, for a dataset outside the knowledge database', async () => {
    const { api } = platform(base, { data: [], chunking: elsewhere });
    render(<Pipelines api={api} base={base} />);
    const picker = await openNew();
    await waitFor(() => expect(optionLabels(picker)).toHaveLength(6));
    const option = (name: string) =>
      within(picker).getByRole('option', { name }) as HTMLOptionElement;
    expect(option('Side for side fra konverteringen').disabled).toBe(true);
    expect(option('Avsnitt fra konverteringen').disabled).toBe(true);
    expect(option('Side for side').disabled).toBe(false);
    expect(
      screen.getByText(`Oppdeling fra konverteringen kan ikke brukes her: ${partsRefused.reason}`),
    ).toBeTruthy();
  });

  it("a strategy chosen in the picker is saved in the pipeline's spec", async () => {
    const { api, calls } = platform(
      base,
      { data: [], chunking: onKnowledge },
      { [`POST ${base}`]: (call) => [201, { id: 'sider', version: 1, spec: call.body }] },
    );
    render(<Pipelines api={api} base={base} />);
    const picker = await openNew();
    await waitFor(() => expect(optionLabels(picker)).toHaveLength(6));
    fireEvent.change(picker, { target: { value: 'page' } });
    fireEvent.change(await screen.findByRole('textbox', { name: /Lengste bit/ }), {
      target: { value: '3000' },
    });
    await save('sider');
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const sent = calls.find((c) => c.method === 'POST')?.body as Record<string, unknown>;
    expect(sent.chunking).toEqual({ strategy: { kind: 'page', splitMaxLength: 3000 } });
    expect(sent.source).toEqual(expect.objectContaining({ kind: 'website' }));
  });

  it('a new pipeline left on Standard is sent without a chunking strategy', async () => {
    const { api, calls } = platform(
      base,
      { data: [], chunking: onKnowledge },
      { [`POST ${base}`]: (call) => [201, { id: 'sider', version: 1, spec: call.body }] },
    );
    render(<Pipelines api={api} base={base} />);
    const picker = (await openNew()) as HTMLSelectElement;
    await waitFor(() => expect(optionLabels(picker)).toHaveLength(6));
    // Away and back again, as a person who changes their mind does.
    fireEvent.change(picker, { target: { value: 'page' } });
    fireEvent.change(picker, { target: { value: '' } });
    expect(picker.value).toBe('');
    await save('sider');
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const sent = calls.find((c) => c.method === 'POST')?.body as Record<string, unknown>;
    expect(sent).not.toHaveProperty('chunking');
  });

  it("a saved knowledge pipeline's picker is locked and shows the API's reason", async () => {
    const saved = {
      id: 'sider',
      version: 2,
      spec: {
        name: 'Sider',
        chunking: { strategy: { kind: 'parts-section', splitMaxLength: 4000 } },
      },
    };
    const { api } = platform(
      base,
      { data: [saved], chunking: { ...onKnowledge, locked: { sider: lockReason } } },
      { [`GET ${base}/sider/versions`]: () => [200, { data: [] }] },
    );
    render(<Pipelines api={api} base={base} />);
    fireEvent.click(await screen.findByRole('button', { name: /Åpne/ }));
    const picker = (await screen.findByRole('combobox', {
      name: 'Oppdeling',
    })) as HTMLSelectElement;
    await waitFor(() => expect(picker.value).toBe('parts-section'));
    expect(picker.disabled).toBe(true);
    expect(screen.getByText(`Oppdelingen kan ikke endres: ${lockReason}`)).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: /Lengste bit/ }) as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it('a pipeline just saved in the form shows its chunking locked when opened, without a reload', async () => {
    const stored: Record<string, unknown>[] = [];
    const { api } = platform(
      base,
      { data: [], chunking: onKnowledge },
      {
        [`GET ${base}`]: () => [
          200,
          {
            data: stored,
            backend: { name: 'knowledge-jobs', available: true },
            chunking: {
              ...onKnowledge,
              locked: Object.fromEntries(stored.map((p) => [p.id, lockReason])),
            },
          },
        ],
        [`POST ${base}`]: (call) => {
          const { id, ...spec } = call.body as Record<string, unknown>;
          stored.push({ id, version: 1, spec });
          return [201, stored[0]];
        },
        [`GET ${base}/sider/versions`]: () => [200, { data: [] }],
      },
    );
    render(<Pipelines api={api} base={base} />);
    const picker = await openNew();
    await waitFor(() => expect(optionLabels(picker)).toHaveLength(6));
    fireEvent.change(picker, { target: { value: 'page' } });
    await save('sider');
    fireEvent.click(await screen.findByRole('button', { name: /Åpne/ }));
    const reopened = (await screen.findByRole('combobox', {
      name: 'Oppdeling',
    })) as HTMLSelectElement;
    await waitFor(() => expect(reopened.disabled).toBe(true));
    expect(screen.getByText(`Oppdelingen kan ikke endres: ${lockReason}`)).toBeTruthy();
  });

  it('an edit that leaves the picker untouched sends the stored strategy unchanged', async () => {
    const strategy = { kind: 'parts-section', splitMaxLength: 4000 };
    const saved = {
      id: 'sider',
      version: 2,
      spec: {
        name: 'Sider',
        source: { kind: 'upload' },
        chunking: { strategy, minimumLength: 200 },
      },
    };
    const { api, calls } = platform(
      base,
      { data: [saved], chunking: { ...onKnowledge, locked: { sider: lockReason } } },
      {
        [`GET ${base}/sider/versions`]: () => [200, { data: [] }],
        [`PUT ${base}/sider`]: (call) => [200, { ...saved, version: 3, spec: call.body }],
      },
    );
    render(<Pipelines api={api} base={base} />);
    fireEvent.click(await screen.findByRole('button', { name: /Åpne/ }));
    await screen.findByRole('combobox', { name: 'Oppdeling' });
    const content = screen.getByRole('textbox', { name: 'Innhold (JSON)' });
    const edited = { ...saved.spec, name: 'Sidene våre' };
    fireEvent.change(content, { target: { value: JSON.stringify(edited, null, 2) } });
    await save();
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const sent = calls.find((c) => c.method === 'PUT')?.body as typeof saved.spec;
    expect(sent.name).toBe('Sidene våre');
    expect(sent.chunking).toEqual({ strategy, minimumLength: 200 });
  });
});
