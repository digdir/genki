// @vitest-environment jsdom
// «Dokumentene som blir med» as genki lists it (issue 1593): the list, its search, and what is left out.
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { FilterSet, StreamEvent } from '@genai/client';
import { fromTemplate, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { maxLeftOut } from '@genai/contracts/left-out';
import {
  HttpError,
  type AskParams,
  type AssistantApi,
  type DatasetRef,
  type DocumentsPage,
} from './api.js';
import { Assistant } from './Assistant.js';
import { SEARCH_PAUSE_MS, useLeftOut } from './documents-in-scope.js';

const rows: ModelRow[] = [
  {
    id: 'ka__default',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Svar med kilder',
    _pickable: true,
    _chat: true,
    _datasets: [
      {
        tenant: 'digdir',
        'dataset-config-key': 'kudos',
        filters: [
          { field: 'type', kinds: ['multiselect'], 'value-type': 'string' },
          { field: 'doc_num', kinds: ['multiselect'], 'value-type': 'integer' },
        ],
      },
    ],
  },
];

// Sixty documents: the odd ones annual reports from Digdir, the even ones allocation letters from DFØ.
const all = Array.from({ length: 60 }, (_, n) => {
  const id = n + 1;
  const odd = id % 2 === 1;
  return {
    id: String(id),
    title: `${odd ? 'Årsrapport' : 'Tildelingsbrev'} ${id}`,
    fields: {
      type: odd ? 'Årsrapport' : 'Tildelingsbrev',
      orgs_long: odd ? 'Digitaliseringsdirektoratet' : 'DFØ',
      concerned_years: [2000 + (id % 5)],
      doc_num: id,
    },
  };
});
type Listed = (typeof all)[number];

const keeps = (filters: FilterSet | undefined, document: Listed) =>
  (filters?.fields ?? []).every((clause) => {
    const value = document.fields[clause.field as keyof Listed['fields']];
    return clause['selected-options'].map(String).includes(String(value));
  });

const fakeApi = () => {
  const asked: AskParams[] = [];
  const pages: { filters: FilterSet | undefined; page: DocumentsPage }[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => rows),
    loadThreads: vi.fn(async () => []),
    loadThread: vi.fn(async () => ({ title: '', turns: [] })),
    loadCorpora: vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]),
    loadFields: vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
    ]),
    loadFacets: vi.fn(async () => [
      {
        id: 'type',
        label: 'Dokumenttyper',
        heading: 'Dokumenttype',
        options: [
          { value: 'Årsrapport', count: 30 },
          { value: 'Tildelingsbrev', count: 30 },
        ],
      },
    ]),
    loadAbout: vi.fn(async () => undefined),
    loadDocuments: vi.fn(async (_dataset: DatasetRef, filters: FilterSet | undefined, page) => {
      pages.push({ filters, page });
      const query = page.query?.toLocaleLowerCase('nb') ?? '';
      const found = all.filter(
        (document) =>
          keeps(filters, document) &&
          `${document.title} ${document.fields.orgs_long}`.toLocaleLowerCase('nb').includes(query),
      );
      return {
        documents: found.slice(page.offset, page.offset + page.limit),
        total: found.length,
        limit: page.limit,
        offset: page.offset,
      };
    }),
    ask: async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'text', text: 'Svar.' };
      yield {
        type: 'done',
        answer: { id: 'a1', text: 'Svar.', sources: [], citations: [], noAnswer: false },
      };
    },
  };
  return { api, asked, pages };
};

beforeEach(() => {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => 1920,
  });
  Element.prototype.scrollIntoView ??= () => {};
  document.getAnimations ??= () => [];
  Element.prototype.scrollTo ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  history.replaceState(null, '', '/');
});
afterEach(cleanup);

const kudosProfile = {
  label: 'Kudos',
  typeField: 'type',
  about: { idField: 'doc_num', fields: ['type', 'orgs_long', 'concerned_years'] },
};

const draw = (
  api: AssistantApi,
  stored?: Record<string, unknown>,
  corpora: Record<string, typeof kudosProfile> = { kudos: kudosProfile },
) => {
  const kept = new Map(Object.entries(stored ?? {}));
  // A thread asked elsewhere keeps the filter stored; a new one starts with none.
  if (stored) history.replaceState(null, '', '/?t=t-old');
  return render(
    <Assistant
      api={api}
      layout={fromTemplate('knowledge-assistant-next').layout}
      service="ka"
      tenant="digdir"
      profile={{
        assistantName: 'KA',
        signedInAs: 'Kari Marie Nordmann',
        corpora,
      }}
      storage={{
        read: (key) => kept.get(key),
        write: (key, value) => void kept.set(key, value),
        remove: (key) => void kept.delete(key),
      }}
      threadInUrl
    />,
  );
};

const list = () => screen.getByRole('list', { name: 'Dokumentene som blir med' });
const ticks = () => within(list()).getAllByRole('checkbox') as HTMLInputElement[];
const summary = () => document.querySelector('.uib-documents-scope-summary')?.textContent;
const status = () => document.querySelector('.uib-documents-scope-status')?.textContent;
const filterPanel = () => screen.getByRole('region', { name: 'Filter for tråden' });
const listed = async (count: number) => {
  await waitFor(() => expect(ticks()).toHaveLength(count));
};
const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};
const chooseType = async (type: string) =>
  click(await within(filterPanel()).findByRole('checkbox', { name: new RegExp(`^${type} ?30$`) }));
const send = async (question: string) => {
  const field = await screen.findByRole('textbox', {
    name: /^(Still et spørsmål|Spør videre)$/,
  });
  fireEvent.change(field, { target: { value: question } });
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Send spørsmålet' }).hasAttribute('aria-disabled'),
    ).toBe(false),
  );
  await click(screen.getByRole('button', { name: 'Send spørsmålet' }));
};

describe('«Dokumentene som blir med» from genki’s list (issue 1593)', () => {
  it('lists the first 25 of the whole collection with no filter chosen, all ticked, each with its organisation and year', async () => {
    const { api, pages } = fakeApi();
    draw(api);
    await listed(25);
    expect(ticks().every((box) => box.checked)).toBe(true);
    expect(pages[0]).toEqual({ filters: undefined, page: { query: '', limit: 25, offset: 0 } });
    expect(ticks()[0]?.closest('.uib-documents-scope-document')?.textContent).toBe(
      'Årsrapport 1Digitaliseringsdirektoratet, 2001',
    );
    expect(status()).toBe('Viser 25 av 60. Snevre inn for å se alt.');
    expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Kudos');
  });

  it('adds the next 25 with «Vis 25 til», from where the list ends, and only as many as are left', async () => {
    const { api, pages } = fakeApi();
    draw(api);
    await listed(25);
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    await listed(50);
    expect(pages.at(-1)?.page).toEqual({ query: '', limit: 25, offset: 25 });
    await click(screen.getByRole('button', { name: 'Vis 10 til' }));
    await listed(60);
    expect(status()).toBe('Viser 60 av 60.');
    expect(screen.queryByRole('button', { name: /^Vis \d+ til$/ })).toBeNull();
  });

  it('asks genki for the search within the chosen filter, and only once the reader pauses', async () => {
    const { api, pages } = fakeApi();
    draw(api);
    await listed(25);
    await chooseType('Tildelingsbrev');
    await waitFor(() => expect(status()).toBe('Viser 25 av 30.'));
    const search = screen.getByRole('searchbox', { name: 'Søk i dokumentene som blir med' });
    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: '1' } });
      // Typed on before the pause is over: what was typed first is never asked.
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_PAUSE_MS - 1);
      });
      fireEvent.change(search, { target: { value: '2' } });
      await act(async () => {
        vi.advanceTimersByTime(SEARCH_PAUSE_MS - 1);
      });
      expect(pages.filter(({ page }) => page.query !== '')).toEqual([]);
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
    } finally {
      vi.useRealTimers();
    }
    // Ten allocation letters have a 2 in their title; without the filter, five annual reports would too.
    await waitFor(() => expect(status()).toBe('Viser 10 av 10.'));
    expect(pages.filter(({ page }) => page.query === '1')).toEqual([]);
    expect(pages.at(-1)).toEqual({
      filters: {
        fields: [
          {
            field: 'type',
            type: 'multiselect',
            'value-type': 'string',
            'selected-options': ['Tildelingsbrev'],
          },
        ],
      },
      page: { query: '2', limit: 25, offset: 0 },
    });
  });

  it('asks again for only the page that failed with «Prøv igjen» after «Vis 25 til», keeping the pages listed', async () => {
    const { api, pages } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    let failing = true;
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (args[2].offset === 25 && failing) {
        failing = false;
        throw new Error('unavailable');
      }
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    expect(await screen.findByText('Fikk ikke hentet dokumentene.')).toBeTruthy();
    expect(ticks()).toHaveLength(25);
    const before = pages.length;
    await click(screen.getByRole('button', { name: 'Prøv igjen' }));
    await listed(50);
    expect(pages.slice(before).map(({ page }) => page)).toEqual([
      { query: '', limit: 25, offset: 25 },
    ]);
  });

  it('keeps the count alone, with no list, no ticks and no error, where the dataset’s engine cannot list documents', async () => {
    const { api } = fakeApi();
    api.loadDocuments = vi.fn(async () => {
      throw new HttpError(501, 'Listing documents is not supported', 'documents_not_supported');
    });
    draw(api);
    await waitFor(() => expect(api.loadDocuments).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        screen.queryByRole('searchbox', { name: 'Søk i dokumentene som blir med' }),
      ).toBeNull(),
    );
    expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Kudos');
    expect(screen.queryByText('Fikk ikke hentet dokumentene.')).toBeNull();
    expect(document.querySelectorAll('.uib-documents-scope input[type="checkbox"]')).toHaveLength(
      0,
    );
    // Another filter does not ask the collection again.
    await chooseType('Årsrapport');
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 30 av 60 dokumenter i Kudos'),
    );
    expect(api.loadDocuments).toHaveBeenCalledTimes(1);
  });

  it('forgets the documents left out when the collection’s list can no longer be had (501), so none goes unseen with a question', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    let gone = false;
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (gone)
        throw new HttpError(501, 'Listing documents is not supported', 'documents_not_supported');
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    expect(summary()).toBe('Assistenten leser fra 59 av 60 dokumenter i Kudos');
    gone = true;
    await chooseType('Tildelingsbrev');
    await waitFor(() =>
      expect(
        screen.queryByRole('searchbox', { name: 'Søk i dokumentene som blir med' }),
      ).toBeNull(),
    );
    expect(summary()).toBe('Assistenten leser fra 30 av 60 dokumenter i Kudos');
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut ?? []).toEqual([]);
  });

  it('keeps the list and the ticks when only the search cannot be had (501), and says why with no «Prøv igjen»', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (args[2].query)
        throw new HttpError(501, 'Searching documents is not supported', 'documents_not_supported');
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    const search = screen.getByRole('searchbox', { name: 'Søk i dokumentene som blir med' });
    fireEvent.change(search, { target: { value: 'brev' } });
    expect(
      await screen.findByText('Denne samlingen kan ikke søkes i. Tøm søket for å se dokumentene.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    await listed(25);
    expect(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ })).toHaveProperty(
      'checked',
      false,
    );
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut).toEqual(['1']);
  });

  it('says the reader may not see the list on a 403 to the first page, with no «Prøv igjen», and forgets what was taken out', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    let refused = false;
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (refused)
        throw new HttpError(403, 'Listing documents needs a right to the dataset', 'forbidden');
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    refused = true;
    await chooseType('Årsrapport');
    expect(
      await screen.findByText(
        'Du har ikke tilgang til å se dokumentene. Filteret gjelder likevel når du spør.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    expect(screen.queryByText('Fikk ikke hentet dokumentene.')).toBeNull();
    expect(summary()).toBe('Assistenten leser fra 30 av 60 dokumenter i Kudos');
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut ?? []).toEqual([]);
  });

  it('says a filter too long to send lists nothing, with no «Prøv igjen» (431)', async () => {
    const { api } = fakeApi();
    api.loadDocuments = vi.fn(async () => {
      throw new HttpError(431, '/api/documents address of 8100 characters, over 8000');
    });
    draw(api);
    expect(
      await screen.findByText(
        'Filteret er for stort til å vise dokumentene. Velg færre verdier for å se dem.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
  });

  it('keeps the pages listed and what was taken out when a later page answers 403, and says why with no «Prøv igjen»', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (args[2].offset === 25)
        throw new HttpError(403, 'Listing documents needs a right to the dataset', 'forbidden');
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    expect(
      await screen.findByText(
        'Du har ikke tilgang til å se dokumentene. Filteret gjelder likevel når du spør.',
      ),
    ).toBeTruthy();
    expect(ticks()).toHaveLength(25);
    expect(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ })).toHaveProperty(
      'checked',
      false,
    );
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut).toEqual(['1']);
  });

  it('forgets what was taken out when a later page answers 501 after the filter changed while it loaded', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    let answer: (error: unknown) => void = () => {};
    api.loadDocuments = vi.fn((...args: Parameters<typeof listing>) =>
      args[2].offset === 25
        ? new Promise<Awaited<ReturnType<typeof listing>>>((_, refuse) => {
            answer = refuse;
          })
        : listing(...args),
    );
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    await chooseType('Årsrapport');
    await waitFor(() => expect(status()).toBe('Viser 25 av 30.'));
    // Still left out under the new filter, until the late page says the list cannot be had.
    expect(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ })).toHaveProperty(
      'checked',
      false,
    );
    await act(async () => {
      answer(new HttpError(501, 'Listing documents is not supported', 'documents_not_supported'));
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('searchbox', { name: 'Søk i dokumentene som blir med' }),
      ).toBeNull(),
    );
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut ?? []).toEqual([]);
  });

  it('keeps what was taken out in a collection switched to when the one before answers a later page with 501', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    api.loadCorpora = vi.fn(async () => [
      { key: 'kudos', label: 'Kudos' },
      { key: 'arkiv', label: 'Arkivet' },
    ]);
    api.loadModels = vi.fn(async () =>
      rows.map((row) => ({
        ...row,
        _datasets: (row._datasets ?? []).flatMap((dataset) => [
          dataset,
          { ...dataset, 'dataset-config-key': 'arkiv' },
        ]),
      })),
    );
    let answer: (error: unknown) => void = () => {};
    api.loadDocuments = vi.fn((...args: Parameters<typeof listing>) =>
      args[0].key === 'kudos' && args[2].offset === 25
        ? new Promise<Awaited<ReturnType<typeof listing>>>((_, refuse) => {
            answer = refuse;
          })
        : listing(...args),
    );
    draw(api, undefined, { kudos: kudosProfile, arkiv: { ...kudosProfile, label: 'Arkivet' } });
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Dokumentsamling' }), {
      target: { value: 'arkiv' },
    });
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Arkivet'),
    );
    await listed(25);
    expect(ticks().every((box) => box.checked)).toBe(true);
    await click(within(list()).getByRole('checkbox', { name: /^Tildelingsbrev 2DFØ/ }));
    await act(async () => {
      answer(new HttpError(501, 'Listing documents is not supported', 'documents_not_supported'));
    });
    expect(ticks()).toHaveLength(25);
    expect(within(list()).getByRole('checkbox', { name: /^Tildelingsbrev 2DFØ/ })).toHaveProperty(
      'checked',
      false,
    );
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.dataset).toMatchObject({ key: 'arkiv' });
    expect(asked[0]?.leftOut).toEqual(['2']);
  });

  it('keeps the count alone and forgets what was taken out when a later page with no search answers 501, never asking to clear the search', async () => {
    const { api, asked } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (args[2].offset === 25)
        throw new HttpError(501, 'Listing documents is not supported', 'documents_not_supported');
      return listing(...args);
    });
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(screen.getByRole('button', { name: 'Vis 25 til' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('searchbox', { name: 'Søk i dokumentene som blir med' }),
      ).toBeNull(),
    );
    expect(screen.queryByText(/Tøm søket/)).toBeNull();
    expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Kudos');
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut ?? []).toEqual([]);
  });

  it('says in the box why a filter too large to ask with lists nothing, instead of listing another filter', async () => {
    const { api, pages } = fakeApi();
    api.loadFields = vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
      { id: 'orgs_long', label: 'Virksomheter', heading: 'Virksomhet' },
    ]);
    const many = Array.from({ length: 150 }, (_, n) => `Virksomhet ${n + 1}`);
    draw(api, { filter: { orgs_long: many } });
    const why = await screen.findByText(
      'Virksomheter: for mange er valgt. Velg høyst 100, eller alle unntatt høyst 100.',
      { selector: '.uib-documents-scope p' },
    );
    expect(why).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Dokumentene som blir med' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    expect(pages).toEqual([]);
  });

  it('says the list could not be had when genki answers without one, and asks again with «Prøv igjen»', async () => {
    const { api } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    // The first answer holds no list, as from a proxy that answers something else.
    let asked = 0;
    api.loadDocuments = vi.fn(async (...args: Parameters<typeof listing>) =>
      (asked += 1) === 1 ? ({} as Awaited<ReturnType<typeof listing>>) : listing(...args),
    );
    draw(api);
    expect(await screen.findByText('Fikk ikke hentet dokumentene.')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Prøv igjen' }));
    await listed(25);
  });

  it('lists what the chosen filter keeps, narrowed as the question would be', async () => {
    const { api, pages } = fakeApi();
    draw(api);
    await listed(25);
    await chooseType('Årsrapport');
    await waitFor(() => expect(status()).toBe('Viser 25 av 30.'));
    expect(pages.at(-1)?.filters).toEqual({
      fields: [
        {
          field: 'type',
          type: 'multiselect',
          'value-type': 'string',
          'selected-options': ['Årsrapport'],
        },
      ],
    });
    expect(summary()).toBe('Assistenten leser fra 30 av 60 dokumenter i Kudos');
  });

  it('sends the documents the reader unticked with the question as left out, and counts them out', async () => {
    const { api, asked } = fakeApi();
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    expect(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ })).toHaveProperty(
      'checked',
      false,
    );
    expect(summary()).toBe('Assistenten leser fra 59 av 60 dokumenter i Kudos');
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut).toEqual(['1']);
  });

  it('counts out only the documents left out that the filter is known to keep, so it never says fewer than the question reads', async () => {
    const { api } = fakeApi();
    const listing = api.loadDocuments?.bind(api);
    if (!listing) throw new Error('the fake lists no documents');
    // genki cannot say which of the left-out documents the new filter keeps.
    const load = vi.fn(async (...args: Parameters<typeof listing>) => {
      if (args[1]?.fields.some((clause) => clause.field === 'doc_num'))
        throw new Error('unavailable');
      return listing(...args);
    });
    api.loadDocuments = load;
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(within(list()).getByRole('checkbox', { name: /^Tildelingsbrev 2DFØ/ }));
    expect(summary()).toBe('Assistenten leser fra 58 av 60 dokumenter i Kudos');
    await chooseType('Årsrapport');
    await waitFor(() =>
      expect(
        load.mock.calls.some(([, filters]) =>
          filters?.fields.some((clause) => clause.field === 'doc_num'),
        ),
      ).toBe(true),
    );
    // The first page lists «Årsrapport 1», so it comes off; «Tildelingsbrev 2» may not be in the filter.
    await waitFor(() => expect(status()).toBe('Viser 25 av 30.'));
    expect(summary()).toBe('Assistenten leser fra 29 av 60 dokumenter i Kudos');
  });

  it('forgets the documents left out when «Ny tråd» starts afresh or another thread opens, as the filter belongs to the thread', async () => {
    const { api, asked } = fakeApi();
    api.loadThreads = vi.fn(async () => [
      { id: 't-old', title: 'En gammel tråd', updatedAt: Date.now(), service: 'ka' },
    ]);
    draw(api);
    await listed(25);
    const untick = () =>
      click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await untick();
    expect(summary()).toBe('Assistenten leser fra 59 av 60 dokumenter i Kudos');
    const threads = () => screen.getByRole('navigation', { name: /Tråder/ });
    await click(within(threads()).getByRole('link', { name: 'Ny tråd' }));
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Kudos'),
    );
    await listed(25);
    expect(ticks().every((box) => box.checked)).toBe(true);
    await untick();
    expect(summary()).toBe('Assistenten leser fra 59 av 60 dokumenter i Kudos');
    await click(await within(threads()).findByRole('link', { name: /En gammel tråd/ }));
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 60 av 60 dokumenter i Kudos'),
    );
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut).toBeUndefined();
  });

  it('keeps a document out while the new filter keeps it, and forgets one the filter no longer keeps', async () => {
    const { api, asked, pages } = fakeApi();
    draw(api);
    await listed(25);
    await click(within(list()).getByRole('checkbox', { name: /^Årsrapport 1Digitalis/ }));
    await click(within(list()).getByRole('checkbox', { name: /^Tildelingsbrev 2DFØ/ }));
    expect(summary()).toBe('Assistenten leser fra 58 av 60 dokumenter i Kudos');
    await chooseType('Årsrapport');
    // genki is asked which of the two the new filter keeps, by their numbers.
    await waitFor(() =>
      expect(
        pages.some((asked) =>
          asked.filters?.fields.some(
            (clause) =>
              clause.field === 'doc_num' &&
              JSON.stringify(clause['selected-options']) === JSON.stringify([1, 2]),
          ),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 29 av 60 dokumenter i Kudos'),
    );
    await chooseType('Årsrapport');
    await waitFor(() =>
      expect(summary()).toBe('Assistenten leser fra 59 av 60 dokumenter i Kudos'),
    );
    await listed(25);
    expect(within(list()).getByRole('checkbox', { name: /^Tildelingsbrev 2DFØ/ })).toHaveProperty(
      'checked',
      true,
    );
    await send('Hva er fast?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.leftOut).toEqual(['1']);
  });
});

describe('the documents left out', () => {
  const kudos = { tenant: 'digdir', key: 'kudos' };
  const idField = { id: 'doc_num', label: 'doc_num', integer: true };
  const annual = {
    fields: [{ field: 'type', 'selected-options': ['Årsrapport'] }],
  };

  it('leaves out at most as many documents as genki takes with a question', () => {
    const { api } = fakeApi();
    const { result } = renderHook(() =>
      useLeftOut({ api, dataset: kudos, filters: undefined, ready: true, idField }),
    );
    act(() => {
      for (let n = 0; n <= maxLeftOut; n++) result.current.setIncluded(String(n), false);
    });
    expect(result.current.leftOut).toHaveLength(maxLeftOut);
    act(() => result.current.setIncluded('0', true));
    expect(result.current.leftOut).toHaveLength(maxLeftOut - 1);
  });

  it('asks genki which of more than 100 left-out documents a new filter keeps, 100 at a time, and keeps those', async () => {
    const { api } = fakeApi();
    const asked: (string | number)[][] = [];
    // The new filter keeps the even numbers.
    const load = vi.fn(
      async (_dataset: DatasetRef, filters: FilterSet | undefined, page: DocumentsPage) => {
        const ids =
          filters?.fields.find((clause) => clause.field === 'doc_num')?.['selected-options'] ?? [];
        asked.push([...ids]);
        const documents = ids
          .filter((id) => Number(id) % 2 === 0)
          .map((id) => ({ id: String(id), title: `Dokument ${id}`, fields: {} }));
        return { documents, total: documents.length, limit: page.limit, offset: page.offset };
      },
    );
    api.loadDocuments = load;
    const { result, rerender } = renderHook(
      ({ filters }: { filters: FilterSet | undefined }) =>
        useLeftOut({ api, dataset: kudos, filters, ready: true, idField }),
      { initialProps: { filters: undefined as FilterSet | undefined } },
    );
    act(() => {
      for (let n = 1; n <= 150; n++) result.current.setIncluded(String(n), false);
    });
    rerender({ filters: annual });
    await waitFor(() => expect(result.current.leftOut).toHaveLength(75));
    expect(asked.map((ids) => ids.length)).toEqual([100, 50]);
    expect(asked.flat()).toEqual(Array.from({ length: 150 }, (_, n) => n + 1));
    expect(load.mock.calls.map(([, , page]) => page)).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 0 },
    ]);
    expect(result.current.leftOut.every((id) => Number(id) % 2 === 0)).toBe(true);
    expect(result.current.keptOut).toEqual(result.current.leftOut);
  });

  it('keeps what was left out as it is where the collection has no id field to check it by', async () => {
    const { api } = fakeApi();
    const { result, rerender } = renderHook(
      ({ filters }: { filters: FilterSet | undefined }) =>
        useLeftOut({ api, dataset: kudos, filters, ready: true, idField: undefined }),
      { initialProps: { filters: undefined as FilterSet | undefined } },
    );
    act(() => result.current.setIncluded('2', false));
    rerender({ filters: annual });
    await act(async () => {});
    expect(api.loadDocuments).not.toHaveBeenCalled();
    expect(result.current.leftOut).toEqual(['2']);
  });

  it('keeps what was left out as it is when genki cannot say what the new filter keeps', async () => {
    const { api } = fakeApi();
    api.loadDocuments = vi.fn(async () => {
      throw new Error('unavailable');
    });
    const { result, rerender } = renderHook(
      ({ filters }: { filters: FilterSet | undefined }) =>
        useLeftOut({ api, dataset: kudos, filters, ready: true, idField }),
      { initialProps: { filters: undefined as FilterSet | undefined } },
    );
    act(() => result.current.setIncluded('2', false));
    rerender({ filters: annual });
    await waitFor(() => expect(api.loadDocuments).toHaveBeenCalled());
    expect(result.current.leftOut).toEqual(['2']);
  });

  it('forgets what was left out when another collection is chosen, also on the way back', async () => {
    const { api } = fakeApi();
    const { result, rerender } = renderHook(
      ({ dataset }: { dataset: DatasetRef }) =>
        useLeftOut({ api, dataset, filters: undefined, ready: true, idField }),
      { initialProps: { dataset: kudos } },
    );
    act(() => result.current.setIncluded('2', false));
    rerender({ dataset: { tenant: 'digdir', key: 'genki-docs' } });
    expect(result.current.leftOut).toEqual([]);
    rerender({ dataset: kudos });
    await act(async () => {});
    expect(result.current.leftOut).toEqual([]);
  });
});
