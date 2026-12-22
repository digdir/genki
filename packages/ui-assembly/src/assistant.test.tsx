// @vitest-environment jsdom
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
import {
  answerCopy,
  fromTemplate,
  placeIn,
  turnOff,
  Tooltip,
  turnOn,
  withSetting,
  type AssistantLayout,
  type BuilderState,
  type ModelRow,
  type ProfileData,
} from '@genai/ui-blocks';
import type { AnswerMarker, StreamEvent } from '@genai/client';
import { InLocale } from '@genai/i18n/react';
import { FileSearchIcon } from '@navikt/aksel-icons';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createGenkiApi,
  FACETS_URL_LIMIT,
  HttpError,
  NotAsked,
  type AskParams,
  type AssistantApi,
  type Turn,
  type DatasetRef,
} from './api.js';
import { Assistant, type ShellSizes } from './Assistant.js';
import { useUserMemory, type MemoryApi, type MemoryView } from './memory.js';
import type { AssistantProfile, FieldSpec } from './profile.js';
import { browserStorage, type AssistantStorage } from './storage.js';
import { useAssistant, type AssistantFeedback } from './useAssistant.js';

// The blocks' tooltip as it is, watched to see which of the assistant's own tooltips use it.
vi.mock('@genai/ui-blocks', async (importOriginal) => {
  const blocks = await importOriginal<typeof import('@genai/ui-blocks')>();
  return { ...blocks, Tooltip: vi.fn(blocks.Tooltip) };
});

// A fake genki: two variants of nothing, one service with a collection that has filter fields,
// one stored thread, and an answer that cites one excerpt and reports two steps.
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
        filters: [{ field: 'type', kinds: ['multiselect'], 'value-type': 'string' }],
      },
    ],
  },
];

const answer = 'Rapporteringen er fast [1].';
const source = {
  index: 1,
  title: 'Tildelingsbrev 2022',
  documentId: '42',
  excerpts: [{ chunkId: 'c1', text: 'Rapporteringen skjer hvert år.' }],
};

// `streamed`: the markers the stream names, from a service that cites excerpts.
const fakeApi = (streamed?: AnswerMarker[]) => {
  const asked: AskParams[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => rows),
    loadThreads: vi.fn(async () => [
      { id: 't-old', title: 'En gammel tråd', updatedAt: Date.now(), service: 'ka' },
      { id: 't-other', title: 'En annen tjenestes tråd', updatedAt: Date.now(), service: 'other' },
    ]),
    // A stored answer cites excerpts by marker, as genki's chunks give them.
    loadThread: vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva er fast?',
          askedAt: 1,
          answer: {
            text: answer,
            status: 'complete' as const,
            sources: [source],
            markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }],
            created: 2,
          },
        },
      ],
    })),
    loadCorpora: vi.fn(async () => [
      { key: 'kudos', label: 'Kudos' },
      { key: 'genki-docs', label: 'GenKI-dokumentasjon' },
    ]),
    loadFields: vi.fn(async () => [{ id: 'type', label: 'Dokumenttyper' }]),
    loadFacets: vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper', options: [{ value: 'Årsrapport', count: 3 }] },
    ]),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      if (params.steps) {
        yield { type: 'step', step: { tool: 'search' } };
        yield { type: 'step', step: { tool: 'generate_response' } };
      }
      yield { type: 'text', text: answer };
      yield {
        type: 'done',
        answer: {
          id: 'a1',
          text: answer,
          sources: [source],
          citations: [],
          ...(streamed ? { markers: streamed } : {}),
          noAnswer: false,
        },
      };
    },
  };
  return { api, asked };
};

// Two document types, so one chosen narrows: the fake's only type, chosen, is the whole field.
const twoTypes = async () => [
  {
    id: 'type',
    label: 'Dokumenttyper',
    options: [
      { value: 'Årsrapport', count: 3 },
      { value: 'Tildelingsbrev', count: 2 },
    ],
  },
];

// A wide window: both panels fit beside the main column.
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

const draw = (
  layout: AssistantLayout,
  api: AssistantApi,
  threadInUrl = false,
  shellSizes?: ShellSizes,
) =>
  render(
    <Assistant
      api={api}
      layout={layout}
      service="ka"
      tenant="digdir"
      profile={{ assistantName: 'KA', suggestions: ['Hva er fast?'] }}
      threadInUrl={threadInUrl}
      shellSizes={shellSizes}
    />,
  );

// «Spørsmål til KA» in the current look, «Still et spørsmål» or «Spør videre» in the next.
const questionField = /^(Spørsmål til KA|Still et spørsmål|Spør videre)$/;

const send = async (question = 'Hva er fast?') => {
  const field = await screen.findByRole('textbox', { name: questionField });
  // The service's collection must be known before the question can go.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy());
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

// Read as a whole, since a footnote mark holds the word before it on its own line.
const ask = async (question?: string) => {
  await send(question);
  await waitFor(() =>
    expect(
      [...document.querySelectorAll('.uib-answer-text')].some((text) =>
        text.textContent?.includes('Rapporteringen er fast'),
      ),
    ).toBe(true),
  );
};

const footnotes = () =>
  [...document.querySelectorAll<HTMLElement>('.uib-answer-mark')].filter((mark) =>
    /^(?:Utdrag|Fotnote) \d+: /.test(mark.getAttribute('aria-label') ?? ''),
  );

const state = (template: Parameters<typeof fromTemplate>[0]): BuilderState =>
  fromTemplate(template);

/** A tool of the secondary panel chosen by its name: a tab for two tools, the menu's for more. */
const chooseTool = (name: string) => {
  const tab = screen.queryByRole('tab', { name, hidden: true });
  const entry = [...document.querySelectorAll<HTMLElement>('.uib-shell-tools-menu button')].find(
    (button) => button.textContent === name,
  );
  const control = tab ?? entry;
  if (control) fireEvent.click(control);
};

describe('the assistant a layout describes', () => {
  it('draws no panel for a zone the layout leaves empty', async () => {
    draw(state('chat-only').layout, fakeApi().api);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('says to put Chat in the content when the layout has no Chat', async () => {
    draw(turnOff(state('sources-only'), 'chat').layout, fakeApi().api);
    expect(await screen.findByText('Legg Samtale i midten for å prøve assistenten.')).toBeTruthy();
  });

  it('asks a question and streams the answer, with Fremgangsmåte over it from the steps', async () => {
    const { api, asked } = fakeApi();
    draw(state('knowledge-assistant').layout, api);
    await ask();
    expect(asked[0]?.steps).toBe(true);
    expect(asked[0]?.dataset).toEqual({ tenant: 'digdir', key: 'kudos' });
    const card = document.querySelector('.uib-approach-card');
    const drawn = document.querySelector('.uib-answer');
    if (!card || !drawn) throw new Error('no card or no answer');
    expect(card.compareDocumentPosition(drawn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.textContent).toContain('Lette etter steder som handler om spørsmålet');
    expect(card.textContent).toContain('Skrev svaret');
    expect(drawn.textContent).toContain('Rapporteringen er fast');
  });

  it('says the written answer is being checked, and why the sources wait, until they come', async () => {
    const { api } = fakeApi();
    let release!: () => void;
    const checked = new Promise<void>((resolve) => (release = resolve));
    api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'text', text: answer };
      yield { type: 'step', step: { stage: 'answer-written' } };
      await checked;
      yield {
        type: 'done',
        answer: { id: 'a1', text: answer, sources: [source], citations: [], noAnswer: false },
      };
    };
    draw(state('knowledge-assistant').layout, api);
    await send();
    expect(await screen.findByText('Kontrollerer svaret mot kildene …')).toBeTruthy();
    expect(screen.queryByText('Skriver svar …')).toBeNull();
    expect(document.body.textContent).toContain('Kildene vises her når kontrollen er ferdig.');
    await act(async () => release());
    await waitFor(() => expect(screen.queryByText('Kontrollerer svaret mot kildene …')).toBeNull());
    expect(document.body.textContent).not.toContain('Kildene vises her når kontrollen er ferdig.');
  });

  it('retitles a step genki names again by its id, rather than adding one (#758)', async () => {
    const { api } = fakeApi();
    const ask0 = api.ask;
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      yield { type: 'step', step: { event: 'step', id: 'e16', label: 'Verktøy «state-accounts»' } };
      yield {
        type: 'step',
        step: { event: 'step', id: 'e16', label: 'Slo opp i Statsregnskapet (DFØ)' },
      };
      yield* ask0({ ...params, steps: false });
    };
    draw(state('knowledge-assistant').layout, api);
    await ask();
    const card = document.querySelector('.uib-approach-card');

    expect(card?.textContent).toContain('Slo opp i Statsregnskapet (DFØ)');
    expect(card?.textContent).not.toContain('Verktøy');
  });

  it('asks for no steps without Fremgangsmåte, and draws none', async () => {
    const { api, asked } = fakeApi();
    draw(state('sources-only').layout, api);
    await ask();
    expect(asked[0]?.steps).toBe(false);
    expect(document.querySelector('.uib-approach-card')).toBeNull();
  });

  // A stored thread opened from the address: its answer cites one excerpt by marker.
  const stored = async (layout: AssistantLayout) => {
    history.replaceState(null, '', '/?t=t-old');
    draw(layout, fakeApi().api, true);
    await waitFor(() =>
      expect(document.querySelector('.uib-answer')?.textContent).toContain(
        'Rapporteringen er fast',
      ),
    );
  };

  it('draws the footnote of a stored answer that cites an excerpt, with Kilder placed', async () => {
    await stored(state('sources-only').layout);
    expect(footnotes()).toHaveLength(1);
  });

  it('draws the footnote of a streamed answer by the markers the stream names', async () => {
    draw(
      state('sources-only').layout,
      fakeApi([{ marker: '1', chunkId: 'c1', documentId: '42' }]).api,
    );
    // The footnote takes the last word with it, so the sentence is no longer one text.
    await send();
    await waitFor(() => expect(footnotes()).toHaveLength(1));
  });

  it('draws the footnote while the answer streams, by the markers the `sources` event names', async () => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const { api } = fakeApi();
    api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'text', text: answer };
      yield {
        type: 'sources',
        sources: [source],
        citations: [],
        markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }],
      };
      // No `done` until the test ends: the footnote comes from the `sources` event alone.
      await finished;
    };
    try {
      draw(state('sources-only').layout, api);
      await send();
      await waitFor(() => expect(footnotes()).toHaveLength(1));
    } finally {
      finish();
    }
  });

  it('shows a signed-out refusal as no access where the host keeps no question for a person', async () => {
    const { api } = fakeApi();
    // eslint-disable-next-line require-yield
    api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      throw new HttpError(401, '401 Du er logget ut.', 'signed-out');
    };
    draw(state('sources-only').layout, api);
    await send();
    expect(await screen.findByText(/Ingen tilgang/)).toBeTruthy();
  });

  it('keeps no markers from earlier sources once the finished answer names none', async () => {
    const { api } = fakeApi();
    const finished = api.ask;
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      yield {
        type: 'sources',
        sources: [source],
        citations: [],
        markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }],
      };
      yield* finished(params);
    };
    draw(state('sources-only').layout, api);
    await send();
    // Finished: the text is there, however a footnote splits it, and no longer being written.
    await waitFor(() => {
      expect(document.body.textContent).toContain('Rapporteringen er fast');
      expect(document.querySelector('.uib-answer-writing')).toBeNull();
    });
    expect(footnotes()).toEqual([]);
  });

  it('draws no footnote for a streamed answer without markers: `[1]` then names a document', async () => {
    draw(state('sources-only').layout, fakeApi().api);
    await ask();
    // The fake's sources come with the end of the answer.
    expect((await screen.findAllByText('Tildelingsbrev 2022')).length).toBeGreaterThan(0);
    expect(footnotes()).toEqual([]);
  });

  it('pairs each footnote of a streamed answer with its excerpt, from genki’s stream through @genai/client', async () => {
    // What a service that cites excerpts streams: one document, two excerpts, a marker each.
    const frames = [
      { id: 'a1', choices: [{ delta: { content: 'Rapporteringen er fast [1] og årlig [2].' } }] },
      {
        id: 'a1',
        sources: [
          {
            index: 1,
            title: 'Tildelingsbrev 2022',
            document_id: '42',
            excerpts: [
              {
                chunk_id: 'c1',
                text: 'Rapporteringen skjer hvert år.',
                position: 0,
                markers: ['1'],
              },
              { chunk_id: 'c2', text: 'Fristen er 15. mars.', position: 1, markers: ['2'] },
            ],
            markers: ['1', '2'],
          },
        ],
        markers: [
          { marker: '1', chunk_id: 'c1', document: '42' },
          { marker: '2', chunk_id: 'c2', document: '42' },
        ],
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/api/conversations')
          ? Response.json({ conversation: { id: 't1' } })
          : new Response(
              [...frames.map((f) => JSON.stringify(f)), '[DONE]']
                .map((f) => `data: ${f}\n\n`)
                .join(''),
              { headers: { 'content-type': 'text/event-stream' } },
            ),
      ),
    );
    try {
      const { api } = fakeApi();
      api.ask = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).ask;
      draw(state('sources-only').layout, api);
      await send();
      await waitFor(() =>
        expect(footnotes().map((mark) => mark.getAttribute('aria-label')?.slice(0, 9))).toEqual([
          'Utdrag 1:',
          'Utdrag 2:',
        ]),
      );
      // Each numbered excerpt in Kilder leads back to its own footnote.
      const backLinks = [...document.querySelectorAll('a')]
        .map((link) => link.getAttribute('aria-label') ?? link.textContent ?? '')
        .filter((name) => /fotnote \d/.test(name));
      expect(backLinks).toEqual(['1: fotnote 1 i svaret', '1: fotnote 2 i svaret']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // One document whose two excerpts are from different sections, each with its heading.
  const headedSource = {
    index: 1,
    title: 'Tildelingsbrev 2022',
    document_id: '42',
    excerpts: [
      { chunk_id: 'c1', text: 'Rapporteringen skjer hvert år.', heading: '1 Innledning' },
      { chunk_id: 'c2', text: 'Fristen er 15. mars.', heading: '3 Styringsparametere › 3.2 Mål' },
    ],
  };
  const sections = async () => {
    const kilder = await screen.findByRole('complementary', { name: 'Kilder', hidden: true });
    await within(kilder).findAllByText('Tildelingsbrev 2022');
    return ['1 Innledning', '3.2 Mål'].map((s) => within(kilder).queryAllByText(s).length > 0);
  };

  it("shows each excerpt's heading in Kilder for an answer streamed through @genai/client", async () => {
    const frames = [
      { id: 'a1', choices: [{ delta: { content: 'Rapporteringen er fast [1].' } }] },
      { id: 'a1', sources: [headedSource] },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/api/conversations')
          ? Response.json({ conversation: { id: 't1' } })
          : new Response(
              [...frames.map((f) => JSON.stringify(f)), '[DONE]']
                .map((f) => `data: ${f}\n\n`)
                .join(''),
              { headers: { 'content-type': 'text/event-stream' } },
            ),
      ),
    );
    try {
      const { api } = fakeApi();
      api.ask = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).ask;
      draw(state('sources-only').layout, api);
      await send();
      expect(await sections()).toEqual([true, true]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a stored excerpt's heading after a reload", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          conversation: { id: 't-old', topic: 'En gammel tråd', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Hva er fast?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'Rapporteringen er fast [1].',
              created: 2,
              chunks: [],
              sources: [headedSource],
            },
          ],
        }),
      ),
    );
    try {
      const { api } = fakeApi();
      api.loadThread = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).loadThread;
      history.replaceState(null, '', '/?t=t-old');
      draw(state('sources-only').layout, api, true);
      expect(await sections()).toEqual([true, true]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('draws each footnote of a reloaded chunks-only answer at the excerpt its stored marker names', async () => {
    const chunk = (chunkId: string, docTitle: string, docNum: string, contentMarkdown: string) => ({
      chunkId,
      docTitle,
      docNum,
      contentMarkdown,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          conversation: { id: 't-old', topic: 'Ansatte', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Hvor mange ansatte?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'I 2022 var det 169 ansatte [1], i 2020 var lønnen 153 mill. [2].',
              created: 2,
              chunks: [
                chunk('c1', 'Årsrapport 2020', 'd20', 'Lønn var 153 mill.'),
                chunk('c2', 'Årsrapport 2020', 'd20', '176 ansatte.'),
                chunk('c3', 'Årsrapport 2022', 'd22', '169 ansatte.'),
              ],
              markers: [
                { marker: '1', chunk_id: 'c3', document: 'd22' },
                { marker: '2', chunk_id: 'c1', document: 'd20' },
              ],
            },
          ],
        }),
      ),
    );
    try {
      const { api } = fakeApi();
      api.loadThread = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).loadThread;
      history.replaceState(null, '', '/?t=t-old');
      draw(state('sources-only').layout, api, true);
      await waitFor(() =>
        expect(footnotes().map((mark) => mark.getAttribute('aria-label'))).toEqual([
          'Utdrag 1: Årsrapport 2022',
          'Utdrag 2: Årsrapport 2020',
        ]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('draws no footnote of a reloaded chunks-only answer without markers at the excerpt in its place', async () => {
    const chunk = (chunkId: string, docTitle: string, docNum: string) => ({
      chunkId,
      docTitle,
      docNum,
      contentMarkdown: `${docTitle}.`,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          conversation: { id: 't-old', topic: 'Ansatte', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Hvor mange ansatte?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'I 2020 var lønnen 153 mill. [1], i 2022 var det 169 ansatte [2].',
              created: 2,
              chunks: [
                chunk('c1', 'Årsrapport 2020', 'd20'),
                chunk('c2', 'Årsrapport 2020', 'd20'),
                chunk('c3', 'Årsrapport 2022', 'd22'),
              ],
            },
          ],
        }),
      ),
    );
    try {
      const { api } = fakeApi();
      api.loadThread = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).loadThread;
      history.replaceState(null, '', '/?t=t-old');
      draw(state('sources-only').layout, api, true);
      const kilder = await screen.findByRole('complementary', { name: 'Kilder', hidden: true });
      await within(kilder).findAllByText('Årsrapport 2022');
      expect(footnotes()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows no footnotes without Kilder: a footnote never points nowhere', async () => {
    await stored(state('without-secondary').layout);
    expect(footnotes()).toEqual([]);
    expect(screen.queryByText(/\[1\]/)).toBeNull();
    expect(screen.queryByText('Kilder brukt i svaret')).toBeNull();
  });

  it('shows no footnotes when Chat’s Fotnoter is turned off, though Kilder is there', async () => {
    const layout = state('sources-only').layout;
    await stored({
      ...layout,
      zones: { ...layout.zones, main: [{ block: 'chat', settings: { footnotes: false } }] },
    });
    expect(footnotes()).toEqual([]);
  });

  it('narrows nothing and asks for no facets without Filter', async () => {
    const { api, asked } = fakeApi();
    draw(state('without-filter').layout, api);
    await ask();
    expect(asked[0]?.filters).toBeUndefined();
    expect(api.loadFacets).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Filtrering' })).toBeNull();
  });

  it('puts Filter in the main column as a strip with «Endre» that opens the filter', async () => {
    const { api } = fakeApi();
    draw(placeIn(state('sources-only'), 'filter', 'main').layout, api);
    const change = await screen.findByRole('button', { name: 'Endre' });
    expect(screen.queryByRole('heading', { name: 'Filtrering' })).toBeNull();
    fireEvent.click(change);
    expect(await screen.findByRole('heading', { name: 'Filtrering' })).toBeTruthy();
  });

  it('keeps the thread in the address with Tråder, and starts afresh on a reload without', async () => {
    const withThreads = fakeApi();
    draw(state('approach-only').layout, withThreads.api, true);
    await ask();
    expect(new URLSearchParams(location.search).get('t')).toBe('t-new');
    cleanup();
    history.replaceState(null, '', '/');
    const without = fakeApi();
    draw(state('chat-only').layout, without.api, true);
    await ask();
    expect(location.search).toBe('');
    expect(without.api.loadThreads).not.toHaveBeenCalled();
  });

  it('opens a thread from `?t=` only when its id looks like one genki makes', async () => {
    for (const id of ['..%2F..%2Fapi%2Fdatasets', '..', '.', 'a%2Fb', 'a%5Cb', 'a%3Fb', 'a.b']) {
      history.replaceState(null, '', `/?t=${id}`);
      const { api } = fakeApi();
      const { unmount } = draw(state('approach-only').layout, api, true);
      await screen.findByRole('textbox', { name: questionField });
      expect(api.loadThread, id).not.toHaveBeenCalled();
      unmount();
    }
    for (const id of ['V1StGXR8_Z5jdHi6B-myT', '0b6f0a3e-6c1e-4a8e-9f3b-2d4c5e6f7a8b', 't-old']) {
      history.replaceState(null, '', `/?t=${id}`);
      const { api } = fakeApi();
      const { unmount } = draw(state('approach-only').layout, api, true);
      await waitFor(() => expect(api.loadThread).toHaveBeenCalledWith(id));
      unmount();
    }
  });

  // The secondary panel starts folded, as in kunnskapsassistenten, so its tools are hidden.
  const tools = () => document.querySelector<HTMLElement>('.uib-shell-tools');

  it('gives the secondary panel a heading for one tool and tabs for two', async () => {
    const { api } = fakeApi();
    const { unmount } = draw(state('approach-only').layout, api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('heading'));
    expect(screen.getByRole('heading', { name: 'Fremgangsmåte', hidden: true })).toBeTruthy();
    unmount();
    draw(turnOn(state('approach-only'), 'sources').layout, api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('tabs'));
    const tabs = screen.getAllByRole('tab', { hidden: true });
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Fremgangsmåte', 'Kilder']);
  });

  it('offers three tools in a dropdown, in the order Fremgangsmåte, Chat, Kilder', async () => {
    const three = placeIn(
      placeIn(state('sources-only'), 'approach', 'secondary'),
      'chat',
      'secondary',
    );
    draw(three.layout, fakeApi().api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('dropdown'));
    const options = [...document.querySelectorAll('.uib-shell-tools-choice option')].map(
      (o) => o.textContent,
    );
    expect(options).toEqual(['Fremgangsmåte', 'Samtale', 'Kilder']);
  });

  it('opens Kilder on its tool when a footnote is followed', async () => {
    await stored(turnOn(state('approach-only'), 'sources').layout);
    const tab = (name: string) => screen.getByRole('tab', { name, hidden: true });
    expect(tab('Fremgangsmåte').getAttribute('aria-selected')).toBe('true');
    const [first] = footnotes();
    if (!first) throw new Error('no footnote');
    fireEvent.click(first);
    await waitFor(() => expect(tab('Kilder').getAttribute('aria-selected')).toBe('true'));
  });

  it('offers no variant picker when the service has one variant', async () => {
    draw(state('knowledge-assistant').layout, fakeApi().api);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.queryByRole('button', { name: /variant/i })).toBeNull();
  });

  it('names the service over its variants in the picker, from the platform’s service title', async () => {
    const { api } = fakeApi();
    api.loadModels = vi.fn(async (): Promise<ModelRow[]> => [
      { ...rows[0], id: 'ka__default', _variant_title: 'Svar med kilder' },
      { ...rows[0], id: 'ka__fast', _variant_title: 'Rask' },
      { ...rows[0], id: 'ka__deep', _variant_title: 'Dyp' },
    ]);
    draw(state('knowledge-assistant').layout, api);
    const list = await screen.findByRole('list', { name: 'KA', hidden: true });
    expect(
      within(list)
        .getAllByRole('button', { hidden: true })
        .map((button) => button.textContent),
    ).toEqual(['Svar med kilder', 'Rask', 'Dyp']);
  });

  it('lists the threads only with Tråder, and only the service’s own', async () => {
    const { api } = fakeApi();
    const { unmount } = draw(state('without-filter').layout, api);
    expect(await screen.findByRole('link', { name: /En gammel tråd/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /En annen tjenestes tråd/ })).toBeNull();
    unmount();
    const without = fakeApi().api;
    draw(state('chat-only').layout, without);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.queryByRole('link', { name: /En gammel tråd/ })).toBeNull();
    expect(without.loadThreads).not.toHaveBeenCalled();
  });

  it('lists every thread the key can read with `allThreads`, of any service', async () => {
    const { api } = fakeApi();
    render(
      <Assistant
        api={api}
        layout={state('without-filter').layout}
        service="ka"
        tenant="digdir"
        allThreads
      />,
    );
    expect(await screen.findByRole('link', { name: /En annen tjenestes tråd/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /En gammel tråd/ })).toBeTruthy();
  });
});

// kunnskapsassistenten's own arrangement, as the UI blocks preview draws it: its template.
describe('the assistant with kunnskapsassistenten’s choices', () => {
  const kaLayout = fromTemplate('knowledge-assistant').layout;
  const memory = () => {
    const kept = new Map<string, unknown>();
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    return { kept, storage };
  };
  const hostSignOut = vi.fn();
  const profile: AssistantProfile = {
    assistantName: 'KA',
    signedInAs: 'Testidentitet: test',
    signOut: { href: '/auth/logout', onSignOut: hostSignOut },
    settingsNote: 'Valgene huskes i denne nettleseren.',
    experiments: [
      { id: 'year-ranges', title: 'Årsfilter med perioder' },
      { id: 'filters-right-panel', title: 'Filtreringen i høyre panel' },
    ],
  };
  const drawKa = (storage: AssistantStorage, layout = kaLayout, api = fakeApi().api) =>
    render(
      <Assistant
        api={api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={profile}
        storage={storage}
        threadInUrl
      />,
    );

  // On a hostname the host's tenant is the organisation number, and Kudos is digdir's.
  const drawHosted = (storage: AssistantStorage, api: AssistantApi) =>
    render(
      <Assistant
        api={api}
        layout={kaLayout}
        service="ka"
        tenant="991825827"
        profile={profile}
        storage={storage}
        threadInUrl
      />,
    );

  it('asks a shared collection’s facets under the tenant that owns it, not the host’s', async () => {
    const { api } = fakeApi();
    drawHosted(memory().storage, api);
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'kudos', tenant: 'digdir' },
        expect.anything(),
      ),
    );
    const tenants = vi.mocked(api.loadFacets).mock.calls.map(([, dataset]) => dataset.tenant);
    expect(tenants.filter((t) => t !== 'digdir')).toEqual([]);
  });

  it('asks a chosen collection’s facets only once genki has said who owns it', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api } = fakeApi();
    let list: (found: { key: string; label: string; tenant: string }[]) => void = () => {};
    api.loadCorpora = vi.fn(() => new Promise((resolve) => (list = resolve)));
    drawHosted(storage, api);
    await waitFor(() => expect(api.loadFields).toHaveBeenCalledWith('genki-docs'));
    await screen.findByRole('textbox', { name: questionField });
    expect(api.loadFacets).not.toHaveBeenCalled();
    list([{ key: 'genki-docs', label: 'GenKI-dokumentasjon', tenant: 'genki' }]);
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'genki-docs', tenant: 'genki' },
        expect.anything(),
      ),
    );
    expect(vi.mocked(api.loadFacets).mock.calls).toHaveLength(1);
  });

  it('a question to a chosen shared collection carries that collection’s owner', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api, asked } = fakeApi();
    api.loadCorpora = vi.fn(async () => [
      { key: 'kudos', label: 'Kudos', tenant: 'digdir' },
      { key: 'genki-docs', label: 'GenKI-dokumentasjon', tenant: 'genki' },
    ]);
    drawHosted(storage, api);
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'genki-docs', tenant: 'genki' },
        expect.anything(),
      ),
    );
    await ask();
    expect(asked[0]?.dataset).toEqual({ key: 'genki-docs', tenant: 'genki' });
  });

  it('a question to a chosen collection with no owner named goes under the host’s tenant, not the service’s own collection’s owner', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api, asked } = fakeApi();
    drawHosted(storage, api);
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'genki-docs', tenant: '991825827' },
        expect.anything(),
      ),
    );
    await ask();
    expect(asked[0]?.dataset).toEqual({ key: 'genki-docs', tenant: '991825827' });
  });

  it('takes a chosen collection’s owner from /v1/models when /api/datasets fails', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api } = fakeApi();
    const row = rows[0] as ModelRow;
    api.loadModels = vi.fn(async () => [
      {
        ...row,
        _datasets: [
          ...(row._datasets ?? []),
          { tenant: 'genki', 'dataset-config-key': 'genki-docs', filters: [] },
        ],
      },
    ]);
    api.loadCorpora = vi.fn(async () => {
      throw new Error('genki answered 500');
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    drawHosted(storage, api);
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'genki-docs', tenant: 'genki' },
        expect.anything(),
      ),
    );
    const tenants = vi.mocked(api.loadFacets).mock.calls.map(([, dataset]) => dataset.tenant);
    expect(tenants.filter((t) => t !== 'genki')).toEqual([]);
  });

  // The list of collections fails once, and answers with genki-docs's owner the next time.
  const listFailsOnce = (api: AssistantApi) => {
    api.loadCorpora = vi
      .fn<AssistantApi['loadCorpora']>()
      .mockRejectedValueOnce(new Error('genki answered 500'))
      .mockResolvedValue([{ key: 'genki-docs', label: 'GenKI-dokumentasjon', tenant: 'genki' }]);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
  };

  it('never asks a chosen collection’s facets under the host’s tenant when /api/datasets fails', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api } = fakeApi();
    listFailsOnce(api);
    drawHosted(storage, api);
    expect(await screen.findByText('Klarte ikke å hente filtrene.')).toBeTruthy();
    expect(api.loadFacets).not.toHaveBeenCalled();
  });

  it('reloads the collections on the filter’s Try again and asks the facets under their owner', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api } = fakeApi();
    listFailsOnce(api);
    drawHosted(storage, api);
    await screen.findByText('Klarte ikke å hente filtrene.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    });
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        expect.anything(),
        { key: 'genki-docs', tenant: 'genki' },
        expect.anything(),
      ),
    );
    expect(api.loadCorpora).toHaveBeenCalledTimes(2);
    const tenants = vi.mocked(api.loadFacets).mock.calls.map(([, dataset]) => dataset.tenant);
    expect(tenants).not.toContain('991825827');
  });

  it('holds a question to a chosen collection until genki has said who owns it', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api, asked } = fakeApi();
    let list: (found: { key: string; label: string; tenant: string }[]) => void = () => {};
    api.loadCorpora = vi.fn(() => new Promise((resolve) => (list = resolve)));
    drawHosted(storage, api);
    await send();
    expect(asked).toEqual([]);
    await act(async () =>
      list([{ key: 'genki-docs', label: 'GenKI-dokumentasjon', tenant: 'genki' }]),
    );
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.dataset).toEqual({ key: 'genki-docs', tenant: 'genki' });
  });

  it('never sends a question to a chosen collection under the host’s tenant when /api/datasets fails, and asks the list again', async () => {
    const { kept, storage } = memory();
    kept.set('corpus', 'genki-docs');
    const { api, asked } = fakeApi();
    api.loadCorpora = vi.fn(async () => {
      throw new Error('genki answered 500');
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    drawHosted(storage, api);
    await screen.findByText('Klarte ikke å hente filtrene.');
    await send();
    await waitFor(() => expect(api.loadCorpora).toHaveBeenCalledTimes(2));
    await screen.findByText('Klarte ikke å hente filtrene.');
    expect(asked).toEqual([]);
  });

  it('keeps Kilder’s own heading when it is the secondary panel’s only tool', async () => {
    drawKa(memory().storage);
    await screen.findByRole('textbox', { name: questionField });
    expect(document.querySelector('.uib-shell-tools')).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Kilder', hidden: true })).toBeTruthy();
  });

  it('offers the profile’s experiments in «Innstillinger», with its note, and keeps the choice', async () => {
    const { kept, storage } = memory();
    drawKa(storage);
    fireEvent.click(await screen.findByRole('link', { name: 'Innstillinger' }));
    expect(location.hash).toBe('#innstillinger');
    expect(await screen.findByText('Valgene huskes i denne nettleseren.')).toBeTruthy();
    const trial = screen.getByRole('switch', { name: /Årsfilter med perioder/ });
    fireEvent.click(trial);
    expect(kept.get('flags')).toEqual(['year-ranges']);
  });

  it('does not count a field with every value chosen as narrowing, under the answer or in the strip', async () => {
    const both = () => {
      const { api } = fakeApi();
      api.loadFacets = vi.fn(twoTypes);
      const { storage } = memory();
      storage.write('filter', { type: ['Årsrapport', 'Tildelingsbrev'] });
      return { api, storage };
    };
    // The field's one chip, «Alle dokumenttyper», once the facets are in.
    const shown = () => screen.findByText(/Alle dokumenttyper/);
    const ka = both();
    const { unmount } = drawKa(ka.storage, kaLayout, ka.api);
    await shown();
    await ask();
    expect(screen.queryByText(/Avgrenset til/)).toBeNull();
    unmount();
    const strip = both();
    drawKa(strip.storage, placeIn(state('sources-only'), 'filter', 'main').layout, strip.api);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre' }));
    await shown();
    expect(document.querySelector('.uia-filter-strip')?.textContent).not.toMatch(/Avgrenset til/);
  });

  it('names chosen years as periods, under the answer and in the strip', async () => {
    const years = () => {
      const { api } = fakeApi();
      api.loadFields = vi.fn(async () => [{ id: 'year', label: 'År', kind: 'year' as const }]);
      api.loadFacets = vi.fn(async () => [
        {
          id: 'year',
          label: 'År',
          kind: 'year' as const,
          options: Array.from({ length: 8 }, (_, i) => ({ value: String(2018 + i), count: 1 })),
        },
      ]);
      const { storage } = memory();
      storage.write('filter', { year: ['2020', '2021', '2022', '2025'] });
      return { api, storage };
    };
    const ka = years();
    const { unmount } = drawKa(ka.storage, kaLayout, ka.api);
    await waitFor(() => expect(ka.api.loadFacets).toHaveBeenCalled());
    await act(async () => {});
    await ask();
    expect(screen.getByText('Avgrenset til: 2020–2022 · 2025')).toBeTruthy();
    unmount();
    const strip = years();
    drawKa(strip.storage, placeIn(state('sources-only'), 'filter', 'main').layout, strip.api);
    await waitFor(() =>
      expect(document.querySelector('.uia-filter-strip')?.textContent).toContain(
        'Avgrenset til: 2020–2022 · 2025',
      ),
    );
  });

  it('puts the filter over Kilder with the trial «filters-right-panel», and only threads on the left', async () => {
    const { storage } = memory();
    storage.write('flags', ['filters-right-panel']);
    drawKa(storage);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.getByRole('navigation', { name: 'Tråder' })).toBeTruthy();
    expect(
      screen.getByRole('complementary', { name: 'Filter og kilder', hidden: true }),
    ).toBeTruthy();
  });

  it('keeps the filter, and forgets it, the trials, the collection and the threads’ filters on «Logg ut», which goes to the host’s sign-out', async () => {
    const { kept, storage } = memory();
    storage.write('filter', { type: ['Årsrapport'], bad: [1] });
    storage.write('flags', ['year-ranges']);
    storage.write('corpus', 'kudos');
    storage.write('threadFilters', { 't-old': { type: ['Årsrapport'] } });
    const { api } = fakeApi();
    api.loadFacets = vi.fn(twoTypes);
    drawKa(storage, kaLayout, api);
    // Kept: the facets are asked for the stored filter, without the field that is not all strings.
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        { type: ['Årsrapport'] },
        { key: 'kudos', tenant: 'digdir' },
        expect.anything(),
        expect.anything(),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Tråder/ }));
    const signOut = await screen.findByRole('link', { name: 'Logg ut' });
    expect(signOut.getAttribute('href')).toBe('/auth/logout');
    signOut.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(signOut);
    expect([...kept.keys()]).toEqual([]);
    expect(hostSignOut).toHaveBeenCalled();
  });

  it('says who is signed in, with no «Logg ut», when the host gives no sign-out', async () => {
    render(
      <Assistant
        api={fakeApi().api}
        layout={kaLayout}
        service="ka"
        tenant="digdir"
        profile={{ ...profile, signOut: undefined }}
        storage={memory().storage}
        threadInUrl
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Tråder/ }));
    expect(await screen.findByText('Testidentitet: test')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Logg ut' })).toBeNull();
  });

  // A host that is only the assistant: a path per page, as the UI blocks preview has them.
  const paths = { home: '/', settings: '/innstillinger' };
  const drawWithPaths = () =>
    render(
      <Assistant
        api={fakeApi().api}
        layout={kaLayout}
        service="ka"
        tenant="digdir"
        profile={profile}
        threadInUrl
        paths={paths}
      />,
    );

  it('pins «Innstillinger» at the panel’s foot under the threads, however few they are', async () => {
    history.replaceState(null, '', '/?model=ka__default');
    drawWithPaths();
    const settings = await screen.findByRole('link', { name: 'Innstillinger' });
    // A pinned foot stands in the panel's box, outside the content that scrolls.
    expect(settings.closest('.uib-shell-foot')?.parentElement?.classList).toContain(
      'uib-shell-box',
    );
    history.replaceState(null, '', '/');
  });

  it('gives «Innstillinger» its own path with `paths`, and a thread the home path with only `?t=`', async () => {
    history.replaceState(null, '', '/?model=ka__default');
    drawWithPaths();
    const settings = await screen.findByRole('link', { name: 'Innstillinger' });
    expect(settings.getAttribute('href')).toBe('/innstillinger');
    fireEvent.click(settings);
    expect(`${location.pathname}${location.search}${location.hash}`).toBe('/innstillinger');
    expect(await screen.findByRole('heading', { level: 1, name: 'Innstillinger' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tråder/ }));
    const thread = await screen.findByRole('link', { name: /En gammel tråd/ });
    expect(thread.getAttribute('href')).toBe('/?t=t-old');
    fireEvent.click(thread);
    expect(`${location.pathname}${location.search}`).toBe('/?t=t-old');
    expect(screen.queryByRole('heading', { level: 1, name: 'Innstillinger' })).toBeNull();
  });

  it('opens «Innstillinger» when the page is opened at its path with `paths`', async () => {
    history.replaceState(null, '', '/innstillinger');
    drawWithPaths();
    expect(await screen.findByRole('heading', { level: 1, name: 'Innstillinger' })).toBeTruthy();
  });

  it('keeps «Innstillinger» at `#innstillinger` without `paths`, and the rest of the host’s address', async () => {
    history.replaceState(null, '', '/prov?layout=abc');
    drawKa(memory().storage);
    const settings = await screen.findByRole('link', { name: 'Innstillinger' });
    expect(settings.getAttribute('href')).toBe('#innstillinger');
    fireEvent.click(settings);
    expect(`${location.pathname}${location.search}${location.hash}`).toBe(
      '/prov?layout=abc#innstillinger',
    );
    fireEvent.click(screen.getByRole('button', { name: /Tråder/ }));
    const thread = await screen.findByRole('link', { name: /En gammel tråd/ });
    expect(thread.getAttribute('href')).toBe('/prov?layout=abc&t=t-old');
  });

  it('reads and writes the choices as JSON under the host’s prefix, so the keys it already has carry over', async () => {
    localStorage.clear();
    localStorage.setItem('preview.filter', JSON.stringify({ type: ['Årsrapport'] }));
    localStorage.setItem('preview.flags', JSON.stringify(['filters-right-panel']));
    const { api } = fakeApi();
    api.loadFacets = vi.fn(twoTypes);
    render(
      <Assistant
        api={api}
        layout={kaLayout}
        service="ka"
        tenant="digdir"
        profile={profile}
        storage={browserStorage('preview.')}
        threadInUrl
      />,
    );
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        { type: ['Årsrapport'] },
        { key: 'kudos', tenant: 'digdir' },
        expect.anything(),
        expect.anything(),
      ),
    );
    expect(
      screen.getByRole('complementary', { name: 'Filter og kilder', hidden: true }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Innstillinger' }));
    fireEvent.click(await screen.findByRole('switch', { name: /Årsfilter med perioder/ }));
    expect(JSON.parse(localStorage.getItem('preview.flags') ?? 'null')).toEqual([
      'filters-right-panel',
      'year-ranges',
    ]);
    localStorage.clear();
  });

  it('says so when a new collection starts a new thread', async () => {
    const notices: string[] = [];
    render(
      <Assistant
        api={fakeApi().api}
        layout={kaLayout}
        service="ka"
        tenant="digdir"
        profile={profile}
        onNotice={(text) => notices.push(text)}
      />,
    );
    const choice = await screen.findByRole('combobox', { name: 'Dokumentsamling' });
    fireEvent.change(choice, { target: { value: 'genki-docs' } });
    expect(notices).toEqual([
      'Byttet til GenKI-dokumentasjon. Du har fått en ny tråd, og filteret er tømt.',
    ]);
  });
});

// The «_Ready for dev» boards' frame (dev-navbar, dev-innstillinger-0-start), behind its template.
describe('kunnskapsassistenten’s next look, `knowledge-assistant-next`', () => {
  const nextLayout = fromTemplate('knowledge-assistant-next').layout;
  // The template's panel with Fremgangsmåte also as a tool, as another service may place it.
  const threeTools: AssistantLayout = {
    ...nextLayout,
    zones: {
      ...nextLayout.zones,
      secondary: [{ block: 'approach' }, ...nextLayout.zones.secondary],
    },
  };
  // Fremgangsmåte and Kilder alone in the secondary panel: two tools, two joined buttons.
  const twoTools: AssistantLayout = {
    ...threeTools,
    zones: {
      ...threeTools.zones,
      secondary: threeTools.zones.secondary.filter((placed) => placed.block !== 'document-view'),
    },
  };
  const reader: AssistantProfile = {
    assistantName: 'KA',
    signedInAs: 'Kari Marie Nordmann',
    organisation: 'Digitaliseringsdirektoratet',
    signOut: { href: '/auth/logout' },
  };
  const drawNext = (profile: AssistantProfile = reader, layout = nextLayout) =>
    render(
      <Assistant
        api={fakeApi().api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={profile}
        threadInUrl
      />,
    );
  const opened = async () => screen.findByRole('textbox', { name: questionField });
  const menu = () => document.querySelector<HTMLElement>('.uib-shell-profile-menu');
  const entries = () =>
    [...(menu()?.querySelectorAll('li .uib-shell-profile-label') ?? [])].map((e) => e.textContent);

  it('draws the cards frame, with no top bar, and lands on «Tråder», titled so, not on the filter', async () => {
    drawNext();
    await opened();
    expect(document.querySelector('.uib-shell')?.getAttribute('data-frame')).toBe('cards');
    const nav = screen.getByRole('navigation', { name: 'Tråder og filter' });
    expect(within(nav).getByRole('heading', { level: 2, name: 'Tråder' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Ny tråd' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Kunnskapsassistenten' })).toBeNull();
  });

  it('titles the tool panel «Verktøy» over Fremgangsmåte and Kilder as two joined buttons (dev-verktoy-2)', async () => {
    drawNext(reader, twoTools);
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Vis verktøypanelet' }));
    const tools = screen.getByRole('complementary', { name: 'Verktøypanelet' });
    expect(
      within(tools)
        .getAllByRole('heading')
        .map((h) => `${h.tagName} ${h.textContent}`),
    ).toEqual(['H2 Verktøy']);
    const tablist = within(tools).getByRole('tablist', { name: 'Verktøy' });
    expect(tablist.getAttribute('data-variant')).toBe('tinted');
    expect(
      within(tablist)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Fremgangsmåte', 'Kilder']);
    // Each with its icon, as the board draws them.
    expect(
      within(tablist)
        .getAllByRole('tab')
        .every((tab) => tab.querySelector('svg')),
    ).toBe(true);
  });

  it('makes one tool’s name the panel’s title, with no switcher (dev-verktoy-1)', async () => {
    drawNext(reader, {
      ...nextLayout,
      zones: { ...nextLayout.zones, secondary: [{ block: 'approach' }] },
    });
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Vis verktøypanelet' }));
    const tools = screen.getByRole('complementary', { name: 'Verktøypanelet' });
    expect(within(tools).getByRole('heading', { level: 2 }).textContent).toBe('Fremgangsmåte');
    expect(within(tools).queryByRole('tablist')).toBeNull();
    expect(within(tools).queryByRole('button', { name: /velg verktøy/ })).toBeNull();
  });

  it('offers three tools in a tinted button that opens a menu of them (dev-verktoy-3)', async () => {
    drawNext(reader, threeTools);
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Vis verktøypanelet' }));
    const tools = screen.getByRole('complementary', { name: 'Verktøypanelet' });
    const trigger = within(tools).getByRole('button', { name: 'Fremgangsmåte, velg verktøy' });
    expect(trigger.className).toContain('uib-shell-tools-trigger');
    const menu = document.querySelector<HTMLElement>('.uib-shell-tools-menu');
    expect([...(menu?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual([
      'Fremgangsmåte',
      'Kilder',
      'Dokumentvisning',
    ]);
    const kilder = [...(menu?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Kilder',
    );
    if (!kilder) throw new Error('Kilder is not in the menu');
    fireEvent.click(kilder);
    expect(within(tools).getByRole('button', { name: 'Kilder, velg verktøy' })).toBeTruthy();
  });

  it('folds the tool panel to its button alone, with no tool icons (dev-verktoy-4)', async () => {
    drawNext();
    await opened();
    const tools = screen.getByRole('complementary', { name: 'Verktøypanelet' });
    expect(tools.querySelector('.uib-shell-rail')).toBeNull();
    expect(
      within(tools)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Vis verktøypanelet']);
  });

  it('folds the threads’ panel to its button and «Ny tråd», with no avatar (dev-navbar)', async () => {
    drawNext();
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Skjul tråder og filter' }));
    const nav = screen.getByRole('navigation', { name: 'Tråder og filter' });
    const rail = nav.querySelector<HTMLElement>('.uib-shell-rail');
    if (!rail) throw new Error('The folded panel has no rail');
    expect(within(rail).getByRole('link', { name: 'Ny tråd' }).getAttribute('href')).toBe('/');
    expect(nav.querySelector('.uib-shell-rail-foot')).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Kari Marie Nordmann' })).toBeNull();
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Vis tråder og filter']);
  });

  it("closes the folded panel's «Ny tråd» tooltip when the window loses focus", async () => {
    drawNext();
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Skjul tråder og filter' }));
    const rail = document.querySelector<HTMLElement>('.uib-shell-rail');
    act(() =>
      within(rail as HTMLElement)
        .getByRole('link', { name: 'Ny tråd' })
        .focus(),
    );
    const tooltip = document.querySelector<HTMLElement>('.ds-tooltip');
    expect(tooltip?.textContent).toBe('Ny tråd');
    expect(tooltip?.matches(':popover-open')).toBe(true);
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'));
    });
    expect(tooltip?.matches(':popover-open')).toBe(false);
    // The shell's toggle holds the window too, so only this tells Designsystemet's own apart.
    expect(vi.mocked(Tooltip).mock.calls.some(([props]) => props.content === 'Ny tråd')).toBe(true);
  });

  it('starts a new thread from «Ny tråd» on the folded threads’ panel', async () => {
    drawNext();
    fireEvent.click(await screen.findByRole('link', { name: 'En gammel tråd' }));
    await screen.findByRole('heading', { level: 1, name: 'En gammel tråd' });
    fireEvent.click(screen.getByRole('button', { name: 'Skjul tråder og filter' }));
    const rail = document.querySelector<HTMLElement>('.uib-shell-rail');
    fireEvent.click(within(rail as HTMLElement).getByRole('link', { name: 'Ny tråd' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ny tråd' })).toBeTruthy();
    expect(location.search).toBe('');
  });

  it('titles a thread named by its whole question with its first sentence, cut on a word at 80', async () => {
    const question =
      'Hvordan har lønnsutgiftene i Digitaliseringsdirektoratet utviklet seg fra 2020 til 2024, fordelt på kvinner og menn?';
    const { api } = fakeApi();
    api.loadThreads = vi.fn(async () => [
      { id: 't-long', title: question, updatedAt: Date.now(), service: 'ka' },
    ]);
    const stored = await api.loadThread('t-old');
    api.loadThread = vi.fn(async () => ({
      ...stored,
      title: question,
      turns: stored.turns.map((turn) => ({ ...turn, question })),
    }));
    render(
      <Assistant
        api={api}
        layout={nextLayout}
        service="ka"
        tenant="digdir"
        profile={reader}
        threadInUrl
      />,
    );
    fireEvent.click(await screen.findByRole('link', { name: question }));
    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'Hvordan har lønnsutgiftene i Digitaliseringsdirektoratet utviklet seg fra 2020 …',
    });
    expect(heading).toBeTruthy();
  });

  it.each([
    [
      120,
      'Hvilke erfaringer har statlige virksomheter gjort med å innføre digitale selvbetjeningsløsninger for innbyggere, og hvo…',
    ],
    [60, 'Hvilke erfaringer har statlige virksomheter gjort med å inn…'],
  ])(
    'titles a thread named by its question cut at %i with «…» with the question’s first sentence, cut on a word at 80',
    async (_, title) => {
      const question =
        'Hvilke erfaringer har statlige virksomheter gjort med å innføre digitale selvbetjeningsløsninger for innbyggere, og hvordan måler de nytten når de bruker kunstig intelligens i saksbehandlingen?';
      const { api } = fakeApi();
      api.loadThreads = vi.fn(async () => [
        { id: 't-long', title, updatedAt: Date.now(), service: 'ka' },
      ]);
      const stored = await api.loadThread('t-old');
      api.loadThread = vi.fn(async () => ({
        ...stored,
        title,
        turns: stored.turns.map((turn) => ({ ...turn, question })),
      }));
      render(
        <Assistant
          api={api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={reader}
          threadInUrl
        />,
      );
      fireEvent.click(await screen.findByRole('link', { name: title }));
      const heading = await screen.findByRole('heading', {
        level: 1,
        name: 'Hvilke erfaringer har statlige virksomheter gjort med å innføre digitale …',
      });
      expect(heading).toBeTruthy();
    },
  );

  it('leaves a click for a new tab on the rail’s «Ny tråd» to the browser', async () => {
    drawNext();
    fireEvent.click(await screen.findByRole('link', { name: 'En gammel tråd' }));
    await screen.findByRole('heading', { level: 1, name: 'En gammel tråd' });
    fireEvent.click(screen.getByRole('button', { name: 'Skjul tråder og filter' }));
    const rail = document.querySelector<HTMLElement>('.uib-shell-rail');
    const link = within(rail as HTMLElement).getByRole('link', { name: 'Ny tråd' });
    // Records whether the page took each click; `stay` then keeps jsdom from following the link.
    const taken: boolean[] = [];
    const record = (event: Event) => taken.push(event.defaultPrevented);
    const stay = (event: Event) => event.preventDefault();
    document.body.addEventListener('click', record);
    document.addEventListener('click', stay);
    onTestFinished(() => {
      document.body.removeEventListener('click', record);
      document.removeEventListener('click', stay);
    });
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ])
      fireEvent.click(link, init);
    expect(taken).toEqual([false, false, false, false, false]);
    expect(location.search).toBe('?t=t-old');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('En gammel tråd');
  });

  it('gives Kilder Aksel’s FileSearch icon in the switcher (dev-verktoy-2)', async () => {
    drawNext(reader, twoTools);
    await opened();
    fireEvent.click(screen.getByRole('button', { name: 'Vis verktøypanelet' }));
    const tab = within(screen.getByRole('tablist', { name: 'Verktøy' })).getByRole('tab', {
      name: 'Kilder',
    });
    const drawn = render(<FileSearchIcon aria-hidden />).container.querySelector('svg');
    expect(tab.querySelector('svg')?.innerHTML).toBe(drawn?.innerHTML);
  });

  it('draws the reader’s question in neutral grey, not the accent’s tint', async () => {
    drawNext();
    await ask();
    const question = document.querySelector('.uib-conversation-question');
    expect(question?.getAttribute('data-variant')).toBe('tinted');
    expect(question?.getAttribute('data-color')).toBe('neutral');
    // Lighter than the summaries' surface-tinted, so the question is not read as one of them.
    const chat = document.querySelector<HTMLElement>('.uia-chat');
    expect(chat?.style.getPropertyValue('--genai-conversation-question-background')).toBe(
      'var(--ds-color-neutral-background-tinted)',
    );
  });

  it('draws the answer with no name over it (dev-kilder-hoyre)', async () => {
    drawNext();
    await ask();
    expect(document.querySelector('.uib-answer')?.hasAttribute('data-plain')).toBe(true);
    expect(document.querySelector('.uib-conversation-label')).toBeNull();
  });

  it('draws the footnote marks 16 px tall, through --genai-answer-footnote-size (dev-kilder-hoyre)', async () => {
    drawNext();
    await opened();
    expect(
      document
        .querySelector<HTMLElement>('.uia-chat')
        ?.style.getPropertyValue('--genai-answer-footnote-size'),
    ).toBe('var(--ds-size-4)');
  });

  it('lists the steps of a question asked here in «Fremgangsmåte», each with its mark', async () => {
    drawNext(reader, twoTools);
    await ask();
    // The sources may have opened it already.
    const show = screen.queryByRole('button', { name: 'Vis verktøypanelet' });
    if (show) fireEvent.click(show);
    const tools = screen.getByRole('complementary', { name: 'Verktøypanelet' });
    fireEvent.click(within(tools).getByRole('tab', { name: 'Fremgangsmåte' }));
    const panel = within(tools).getByRole('tabpanel', { name: 'Fremgangsmåte' });
    expect(within(panel).getByText('Slik jobbet assistenten med svaret')).toBeTruthy();
    const steps = within(panel).getByRole('list', { name: 'Fremgangsmåte' });
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((step) => step.getAttribute('data-status')),
    ).toEqual(['done', 'done']);
  });

  it('makes the thread’s title the page’s one h1, «Ny tråd» before, the thread’s own after', async () => {
    drawNext();
    await opened();
    const h1 = () => screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent);
    expect(h1()).toEqual(['Ny tråd']);
    fireEvent.click(await screen.findByRole('link', { name: /En gammel tråd/ }));
    await waitFor(() =>
      expect(document.querySelector('.uib-answer')?.textContent).toContain(
        'Rapporteringen er fast',
      ),
    );
    expect(h1()).toEqual(['En gammel tråd']);
    // Named once: the conversation draws no title of its own under it.
    expect(screen.getAllByRole('heading', { name: 'En gammel tråd' })).toHaveLength(1);
  });

  it('puts the reader at the panel’s foot, pinned, in place of «Innlogget som» and the links', async () => {
    drawNext();
    await opened();
    const nav = screen.getByRole('navigation', { name: 'Tråder og filter' });
    const button = within(nav).getByRole('button', { name: 'Kari Marie Nordmann' });
    expect(button.closest('.uib-shell-foot')?.parentElement?.classList).toContain('uib-shell-box');
    expect(document.querySelector('.uib-threads-signed-in')).toBeNull();
    expect(document.querySelector('.uib-settings-links')).toBeNull();
  });

  it('offers «Innstillinger» and «Logg ut» in the menu, with the reader’s organisation, and no page the host does not give', async () => {
    drawNext();
    await opened();
    expect(entries()).toEqual(['Innstillinger', 'Logg ut']);
    expect(menu()?.querySelector('a[href="/auth/logout"]')?.textContent).toContain('Logg ut');
    expect(menu()?.querySelector('.uib-shell-profile-who')?.textContent).toContain(
      'Digitaliseringsdirektoratet',
    );
    expect(menu()?.querySelector('.uib-shell-profile-news')).toBeNull();
  });

  it('leaves «Logg ut» out of the menu when the host gives no sign-out', async () => {
    drawNext({ ...reader, signOut: undefined });
    await opened();
    expect(entries()).toEqual(['Innstillinger']);
  });

  it('offers the host’s pages from the profile, in the design’s order, with the dot only when it says so', async () => {
    drawNext({
      ...reader,
      menu: {
        changelog: { href: '/endringslogg', news: true },
        about: { href: '/om' },
        contact: { href: 'mailto:post@digdir.no', to: 'Digdir' },
      },
    });
    await opened();
    expect(entries()).toEqual([
      'Innstillinger',
      'Endringslogg',
      'Om tjenesten',
      'Kontakt Digdir',
      'Logg ut',
    ]);
    expect(menu()?.querySelector('.uib-shell-profile-news')).toBeTruthy();
  });

  it('adds the host’s own entries from the profile’s menu, before «Logg ut»', async () => {
    const back = vi.fn();
    drawNext({
      ...reader,
      menu: {
        about: { href: '/om' },
        extra: [
          { id: 'old', label: 'Tilbake til gammel versjon', href: '/gammel', onSelect: back },
        ],
      },
    });
    await opened();
    expect(entries()).toEqual([
      'Innstillinger',
      'Om tjenesten',
      'Tilbake til gammel versjon',
      'Logg ut',
    ]);
    fireEvent.click(
      within(menu() as HTMLElement).getByRole('link', {
        name: 'Tilbake til gammel versjon',
        hidden: true,
      }),
    );
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('opens «Innstillinger» from the menu', async () => {
    drawNext();
    await opened();
    const settings = within(menu() as HTMLElement).getByRole('link', {
      name: 'Innstillinger',
      hidden: true,
    });
    fireEvent.click(settings);
    expect(location.hash).toBe('#innstillinger');
    // On «Generelt», the settings menu titled «Innstillinger» beside it (dev-innstillinger-0).
    expect(await screen.findByRole('heading', { level: 1, name: 'Generelt' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Innstillinger' })).toBeTruthy();
  });

  // dev-innstillinger-1 to -4: the primary panel is the settings menu, each page in the main card.
  describe('«Innstillinger»', () => {
    const settingsProfile: AssistantProfile = {
      ...reader,
      experiments: [
        { id: 'year-ranges', title: 'Årsfilter med perioder' },
        { id: 'compact-filter-chips', title: 'Samlede merkelapper i filteret' },
      ],
      menu: { feedback: { href: '/tilbakemelding' } },
    };
    const kept = new Map<string, unknown>();
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    const drawSettings = (onColorSchemeChange = vi.fn()) => {
      history.replaceState(null, '', '/#innstillinger');
      render(
        <Assistant
          api={fakeApi().api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={settingsProfile}
          storage={storage}
          threadInUrl
          colorScheme="dark"
          onColorSchemeChange={onColorSchemeChange}
        />,
      );
      return onColorSchemeChange;
    };
    const settingsNav = () => screen.getByRole('navigation', { name: 'Innstillinger' });
    const go = (name: RegExp) =>
      fireEvent.click(within(settingsNav()).getByRole('button', { name }));
    beforeEach(() => kept.clear());

    it('turns the primary panel into the settings menu, with no secondary panel, and Generelt in the main card', async () => {
      drawSettings();
      expect(await screen.findByRole('heading', { level: 1, name: 'Generelt' })).toBeTruthy();
      const nav = settingsNav();
      expect(within(nav).getByRole('heading', { level: 2, name: 'Innstillinger' })).toBeTruthy();
      expect(within(nav).getByRole('link', { name: 'Tilbake til trådene' })).toBeTruthy();
      const pages = within(within(nav).getByRole('list', { name: 'Sidene i innstillingene' }));
      expect(pages.getAllByRole('button').map((page) => page.getAttribute('aria-current'))).toEqual(
        ['page', null, null, null],
      );
      expect(screen.queryByRole('link', { name: 'Ny tråd' })).toBeNull();
      expect(document.querySelector('.uib-shell-side[data-side="secondary"]')).toBeNull();
      // The reader stays at the panel's foot.
      expect(within(nav).getByRole('button', { name: 'Kari Marie Nordmann' })).toBeTruthy();
    });

    it('draws the settings menu 252 wide, as the threads start, when opened from a thread, not as wide as the threads and their filter, and keeps no width for it', async () => {
      render(
        <Assistant
          api={fakeApi().api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={settingsProfile}
          storage={storage}
          threadInUrl
        />,
      );
      fireEvent.click(await screen.findByRole('link', { name: /En gammel tråd/ }));
      await screen.findByRole('heading', { level: 1, name: 'En gammel tråd' });
      const width = () =>
        document
          .querySelector<HTMLElement>('.uib-shell')
          ?.style.getPropertyValue('--uib-shell-primary-width');
      // The threads with the filter's panel in their card, 252 + 312 (kunnskapsassistenten#263).
      expect(width()).toBe('564px');
      fireEvent.click(
        within(menu() as HTMLElement).getByRole('link', { name: 'Innstillinger', hidden: true }),
      );
      expect(await screen.findByRole('heading', { level: 1, name: 'Generelt' })).toBeTruthy();
      // dev-innstillinger-1: the menu alone, the board's 220 + 32, with no filter column beside it.
      expect(width()).toBe('252px');
      expect(screen.queryByRole('region', { name: 'Filter for tråden' })).toBeNull();
      // The reader dragged nothing, so the host keeps no width for the next visit.
      expect((kept.get('layout') as { widths?: object } | undefined)?.widths ?? {}).toEqual({});
    });

    it('draws on «Generelt» only «Utseende», which the host keeps, and hands the choice to it', async () => {
      const onColorSchemeChange = drawSettings();
      const group = await screen.findByRole('group', { name: 'Utseende' });
      expect(within(group).getByRole<HTMLInputElement>('radio', { name: 'Mørkt' }).checked).toBe(
        true,
      );
      fireEvent.click(within(group).getByRole('radio', { name: 'Lyst' }));
      expect(onColorSchemeChange).toHaveBeenLastCalledWith('light');
      // What genki cannot honour yet is not drawn, nor the level no board has.
      for (const missing of ['Språk i svarene', 'Svarlengde', 'Tekststørrelse', 'Svar'])
        expect(screen.queryByText(missing)).toBeNull();
      expect(screen.getAllByRole('radio')).toHaveLength(3);
    });

    it('promises under «Generelt», in the menu and over the page, only «Utseende», which the host keeps', async () => {
      drawSettings();
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      expect(
        within(settingsNav()).getByRole('button', { name: 'Generelt', description: 'Utseende' }),
      ).toBeTruthy();
      expect(document.querySelector('.uib-settings-page-lead')?.textContent).toBe(
        'Hvordan tjenesten ser ut.',
      );
    });

    it('promises nothing under «Generelt» for a host that keeps no colour scheme', async () => {
      history.replaceState(null, '', '/#innstillinger');
      render(
        <Assistant
          api={fakeApi().api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={settingsProfile}
          storage={storage}
          threadInUrl
        />,
      );
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      const general = within(settingsNav()).getByRole('button', { name: 'Generelt' });
      expect(general.hasAttribute('aria-describedby')).toBe(false);
      expect(screen.getByText('Ingen valg her ennå.')).toBeTruthy();
      expect(document.querySelector('.uib-settings-page-lead')).toBeNull();
    });

    it('shows the reader from the sign-in on «Om deg», and says «Personvern og data» has nothing yet', async () => {
      drawSettings();
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      go(/^Om deg/);
      expect(await screen.findByRole('heading', { level: 1, name: 'Om deg' })).toBeTruthy();
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Navn' }).value).toBe(
        'Kari Marie Nordmann',
      );
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Virksomhet' }).readOnly).toBe(
        true,
      );
      go(/^Personvern og data/);
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Personvern og data' }),
      ).toBeTruthy();
      expect(screen.getByText('Ingen valg her ennå.')).toBeTruthy();
    });

    it('lists the profile’s trials and genki’s «Tekniske detaljer» on «Beta-funksjoner», counts those on in the menu, and turns them all off at once', async () => {
      kept.set('flags', ['year-ranges', 'compact-filter-chips']);
      drawSettings();
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      go(/^Beta-funksjoner ?\(2 slått på\)$/);
      await screen.findByRole('heading', { level: 1, name: 'Beta-funksjoner' });
      expect(document.querySelector('.uib-settings-count')?.textContent).toContain(
        '2 av 3 slått på',
      );
      expect(
        screen.getByRole<HTMLInputElement>('switch', { name: 'Tekniske detaljer' }).checked,
      ).toBe(false);
      expect(screen.getByRole('link', { name: 'Gi tilbakemelding' }).getAttribute('href')).toBe(
        '/tilbakemelding',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Slå av alle' }));
      expect(kept.get('flags')).toEqual([]);
      expect(screen.getAllByRole<HTMLInputElement>('switch').map((one) => one.checked)).toEqual([
        false,
        false,
        false,
      ]);
      expect(within(settingsNav()).getByRole('button', { name: 'Beta-funksjoner' })).toBeTruthy();
    });

    it('lists only genki’s «Tekniske detaljer» when the profile offers a trial with the same id', async () => {
      history.replaceState(null, '', '/#innstillinger');
      render(
        <Assistant
          api={fakeApi().api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={{
            ...settingsProfile,
            experiments: [{ id: 'technical-details', title: 'Rammene' }],
          }}
          storage={storage}
          threadInUrl
          colorScheme="dark"
          onColorSchemeChange={vi.fn()}
        />,
      );
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      go(/^Beta-funksjoner/);
      await screen.findByRole('heading', { level: 1, name: 'Beta-funksjoner' });
      expect(screen.getAllByRole('switch')).toHaveLength(1);
      expect(screen.getByRole('switch', { name: 'Tekniske detaljer' })).toBeTruthy();
      expect(screen.queryByText('Rammene')).toBeNull();
    });

    it('ends «Generelt» and «Beta-funksjoner» with the profile’s note, not the pages kept outside the browser', async () => {
      const settingsNote = 'Valgene huskes i denne nettleseren.';
      history.replaceState(null, '', '/#innstillinger');
      render(
        <Assistant
          api={fakeApi().api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={{ ...settingsProfile, settingsNote }}
          storage={storage}
          threadInUrl
          colorScheme="dark"
          onColorSchemeChange={vi.fn()}
        />,
      );
      const pageEnd = () =>
        document.querySelector('.uib-settings-page')?.lastElementChild?.textContent;
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      expect(pageEnd()).toBe(settingsNote);
      go(/^Om deg/);
      await screen.findByRole('heading', { level: 1, name: 'Om deg' });
      expect(screen.queryByText(settingsNote)).toBeNull();
      go(/^Beta-funksjoner/);
      await screen.findByRole('heading', { level: 1, name: 'Beta-funksjoner' });
      expect(pageEnd()).toBe(settingsNote);
      // genki keeps no privacy choice yet, so the page says so and the note has nothing to speak of.
      go(/^Personvern og data/);
      expect(await screen.findByText('Ingen valg her ennå.')).toBeTruthy();
      expect(screen.queryByText(settingsNote)).toBeNull();
    });

    it('goes back to the thread list and the panels with «Tilbake til trådene»', async () => {
      drawSettings();
      await screen.findByRole('heading', { level: 1, name: 'Generelt' });
      fireEvent.click(screen.getByRole('link', { name: 'Tilbake til trådene' }));
      expect(location.hash).toBe('');
      expect(await screen.findByRole('link', { name: 'Ny tråd' })).toBeTruthy();
      expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([
        'Ny tråd',
      ]);
    });

    it('leaves «Kunnskapsassistenten»’s settings page as it was, one page with no menu', async () => {
      history.replaceState(null, '', '/#innstillinger');
      render(
        <Assistant
          api={fakeApi().api}
          layout={fromTemplate('knowledge-assistant').layout}
          service="ka"
          tenant="digdir"
          profile={settingsProfile}
          threadInUrl
        />,
      );
      expect(await screen.findByRole('heading', { level: 1, name: 'Innstillinger' })).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Fargemodus' })).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Tilbake til trådene' })).toBeNull();
      expect(document.querySelector('.uib-settings-menu')).toBeNull();
    });
  });

  it('keeps the greeting and the suggestions while the reader writes a question', async () => {
    drawNext({ ...reader, suggestions: ['Hva er fast?'] });
    const field = await opened();

    field.focus();
    fireEvent.change(field, { target: { value: 'H' } });
    expect(screen.getByRole('heading', { name: /Hva lurer du på/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hva er fast?' })).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(document.querySelector('.uia-chat')?.hasAttribute('data-typing')).toBe(false);

    // A picked suggestion fills the field and puts the caret there, and the list stays.
    fireEvent.click(screen.getByRole('button', { name: 'Hva er fast?' }));
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('button', { name: 'Hva er fast?' })).toBeTruthy();
  });

  it('keeps the links in the foot when the host names no reader, so «Innstillinger» stays in reach', async () => {
    drawNext({ assistantName: 'KA' });
    await opened();
    expect(screen.queryByRole('button', { name: 'Kari Marie Nordmann' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Innstillinger' })).toBeTruthy();
  });

  it('stands the docked field on the main card’s ground, not the page’s', async () => {
    drawNext();
    await opened();
    expect(
      document
        .querySelector<HTMLElement>('.uia-chat')
        ?.style.getPropertyValue('--genai-composer-sticky-background'),
    ).toBe('var(--genai-shell-card-background, var(--ds-color-neutral-surface-default))');
  });

  it('names the field «Still et spørsmål», «Skriv her …», on a new thread and «Spør videre» in a conversation', async () => {
    drawNext();
    const field = await screen.findByRole('textbox', { name: 'Still et spørsmål' });
    expect(field.getAttribute('placeholder')).toBe('Skriv her …');
    await ask();
    const followUp = await screen.findByRole('textbox', { name: 'Spør videre' });
    expect(followUp.getAttribute('placeholder')).toBe('Spør videre …');
  });

  it('draws the big field on the start page, and in a conversation one row with send as an arrow, one line high', async () => {
    drawNext();
    await opened();
    const frame = () => document.querySelector('.uib-composer-frame');
    // #1170 Q13: the start page's field is the stacked one, with «+» and send under it.
    expect(frame()?.getAttribute('data-variant')).toBe('stacked');
    const chat = () => document.querySelector<HTMLElement>('.uia-chat');
    expect(chat()?.style.getPropertyValue('--genai-composer-field-min-block-size')).toBe('');
    await ask();
    expect(frame()?.getAttribute('data-variant')).toBe('inline');
    expect(chat()?.style.getPropertyValue('--genai-composer-field-min-block-size')).toBe('0px');
    expect(chat()?.style.getPropertyValue('--genai-composer-field-min-block-size-floor')).toBe(
      '0px',
    );
  });

  it('leaves «Kunnskapsassistenten»’s field stacked, named for the assistant', async () => {
    drawNext(reader, fromTemplate('knowledge-assistant').layout);
    const field = await screen.findByRole('textbox', { name: 'Spørsmål til KA' });
    expect(field.getAttribute('placeholder')).toBe('Hva vil du vite mer om?');
    expect(document.querySelector('.uib-composer-frame')?.getAttribute('data-variant')).toBe(
      'stacked',
    );
  });

  it('draws the profile’s fixed follow-ups over the field only in the current look, once the owner turns follow-ups on', async () => {
    const followUps = { ...reader, followUps: ['Kan du utdype?'] };
    const { unmount } = drawNext(
      followUps,
      withSetting(fromTemplate('knowledge-assistant'), 'chat', 'followUps', true).layout,
    );
    await ask();
    expect(await screen.findByRole('button', { name: 'Kan du utdype?' })).toBeTruthy();
    unmount();
    history.replaceState(null, '', '/');
    drawNext(
      followUps,
      withSetting(fromTemplate('knowledge-assistant-next'), 'chat', 'followUps', true).layout,
    );
    await ask();
    await screen.findByRole('button', { name: 'Kopier' });
    expect(screen.queryByRole('button', { name: 'Kan du utdype?' })).toBeNull();
    expect(document.querySelector('.uib-composer-follow-ups')).toBeNull();
  });

  it('draws the look the layout names, whatever its template, and so offers no follow-ups in the next one', async () => {
    const followUps = { ...reader, followUps: ['Kan du utdype?'] };
    const { unmount } = drawNext(followUps, {
      ...fromTemplate('knowledge-assistant').layout,
      look: 'next',
    });
    await opened();
    expect(document.querySelector('.uib-shell')?.getAttribute('data-frame')).toBe('cards');
    await ask();
    await screen.findByRole('button', { name: 'Kopier' });
    expect(screen.queryByRole('button', { name: 'Kan du utdype?' })).toBeNull();
    unmount();
    history.replaceState(null, '', '/');
    drawNext(reader, { ...nextLayout, look: 'current' });
    await opened();
    expect(document.querySelector('.uib-shell')?.getAttribute('data-frame')).not.toBe('cards');
  });

  it('draws no time under an answer, where only the actions stand', async () => {
    drawNext();
    await ask();
    await screen.findByRole('button', { name: 'Kopier' });
    expect(document.querySelector('.uib-answer-row-slot time')).toBeNull();
    expect(document.querySelector('.uib-answer-actions time')).toBeNull();
  });

  it('copies the thread’s link with no note that it works only here, in the next look', async () => {
    const clipboard: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void clipboard.push(text) },
    });
    history.replaceState(null, '', '/?t=t-old');
    drawNext();
    const copyLink = await screen.findByRole('button', { name: 'Lenke til tråden', hidden: true });
    expect(copyLink.hasAttribute('aria-describedby')).toBe(false);
    await act(async () => {
      fireEvent.click(copyLink);
    });
    expect(clipboard).toEqual([new URL('/?t=t-old', location.href).href]);
    expect(document.querySelector('.uib-answer-actions-receipt')?.textContent).toBe(
      'Lenken til tråden er kopiert.',
    );
    expect(document.body.textContent).not.toContain('Virker bare for deg');
  });

  it('puts no note on the thread’s link in «Kunnskapsassistenten» either', async () => {
    history.replaceState(null, '', '/?t=t-old');
    drawNext(reader, fromTemplate('knowledge-assistant').layout);
    const copyLink = await screen.findByRole('button', { name: 'Lenke til tråden', hidden: true });
    expect(copyLink.hasAttribute('aria-describedby')).toBe(false);
    expect(document.body.textContent).not.toContain('Virker bare for deg');
  });

  it('leaves «Kunnskapsassistenten» as it was: flush, the hidden name as the h1, the filter first, the links in the foot', async () => {
    drawNext(reader, fromTemplate('knowledge-assistant').layout);
    await opened();
    expect(document.querySelector('.uib-shell')?.hasAttribute('data-frame')).toBe(false);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['KA']);
    expect(screen.queryByRole('heading', { level: 2, name: 'Tråder' })).toBeNull();
    expect(screen.getByRole('button', { name: /Tråder/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Innstillinger' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Kari Marie Nordmann' })).toBeNull();
    expect(document.querySelector('.uia-chat')?.getAttribute('style')).toBeNull();
  });

  it('leaves «Kunnskapsassistenten»’s folded panels and answer as they were: no rails, a card with no label', async () => {
    drawNext(reader, fromTemplate('knowledge-assistant').layout);
    await ask();
    fireEvent.click(screen.getByRole('button', { name: 'Skjul tråder og filter' }));
    expect(document.querySelector('.uib-shell-rail, .uib-shell-rail-foot')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Ny tråd' })).toBeNull();
    expect(document.querySelector('.uib-answer')?.hasAttribute('data-plain')).toBe(false);
    expect(document.querySelector('.uib-conversation-label')).toBeNull();
    expect(document.querySelector('.uia-chat')?.getAttribute('style')).toBeNull();
    expect(document.querySelector('.uib-conversation-question')?.hasAttribute('data-color')).toBe(
      false,
    );
  });
});

describe('the filter in the next look (dev-filter-panel)', () => {
  const nextLayout = fromTemplate('knowledge-assistant-next').layout;
  const counted = () => {
    const fake = fakeApi();
    fake.api.loadFields = vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
    ]);
    fake.api.loadFacets = vi.fn(async () => [
      {
        id: 'type',
        label: 'Dokumenttyper',
        heading: 'Dokumenttype',
        options: [
          { value: 'Årsrapport', count: 3 },
          { value: 'Tildelingsbrev', count: 2 },
        ],
      },
    ]);
    return fake;
  };
  const drawNext = (api: AssistantApi, layout = nextLayout, storage?: AssistantStorage) =>
    render(
      <Assistant
        api={api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={{
          assistantName: 'KA',
          signedInAs: 'Kari Marie Nordmann',
          // The field each document has one value in, which the filter counts exactly by.
          corpora: { kudos: { typeField: 'type' } },
        }}
        storage={storage}
        threadInUrl
      />,
    );
  // What the browser kept from an earlier visit: the last filter on screen, and a thread's own.
  const keptFromBefore = () => {
    const kept = new Map<string, unknown>([
      ['filter', { type: ['Årsrapport'] }],
      ['threadFilters', { 't-old': { type: ['Årsrapport'] } }],
    ]);
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    return { kept, storage };
  };
  const filterPanel = () => screen.getByRole('region', { name: 'Filter for tråden' });
  const tick = async (name: RegExp) => {
    const box = await within(filterPanel()).findByRole('checkbox', { name });
    await act(async () => {
      fireEvent.click(box);
    });
  };
  const answers = () => document.querySelectorAll('.uib-answer').length;
  /** Asks, and waits until the answers on screen are one more. */
  const askMore = async (question: string) => {
    const before = answers();
    const field = await screen.findByRole('textbox', { name: questionField });
    fireEvent.change(field, { target: { value: question } });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Send spørsmålet' }).hasAttribute('aria-disabled'),
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
    });
    await waitFor(() => expect(answers()).toBe(before + 1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Avbryt/ })).toBeNull());
  };
  const note = () => document.querySelector('.uib-filter-next')?.textContent;

  it('draws the filter as its own panel in the threads’ card, for the next question', async () => {
    drawNext(counted().api);
    const nav = await screen.findByRole('navigation', { name: 'Tråder og filter' });
    expect(nav.contains(filterPanel())).toBe(true);
    expect(within(filterPanel()).getByRole('heading', { level: 2, name: 'Filter' })).toBeTruthy();
    expect(within(filterPanel()).getByText('Gjelder neste spørsmål')).toBeTruthy();
    expect(
      await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' }),
    ).toBeTruthy();
    expect(within(filterPanel()).getByRole('checkbox', { name: /^Årsrapport/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Filtrer dokumenter' })).toBeNull();
    expect(document.querySelector('.uib-documents-scope-summary')?.textContent).toBe(
      'Assistenten leser fra 5 av 5 dokumenter i Kudos',
    );
  });

  it('takes periods in the year field and says «Alle år» with none chosen, with no trial on', async () => {
    const fake = counted();
    const years = { id: 'concerned_years', label: 'År', heading: 'År', kind: 'year' as const };
    fake.api.loadFields = vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
      years,
    ]);
    fake.api.loadFacets = vi.fn(async () => [
      {
        id: 'type',
        label: 'Dokumenttyper',
        heading: 'Dokumenttype',
        options: [{ value: 'Årsrapport', count: 3 }],
      },
      {
        ...years,
        options: Array.from({ length: 20 }, (_, n) => ({ value: String(2006 + n), count: 1 })),
      },
    ]);
    drawNext(fake.api);
    const row = await within(filterPanel()).findByRole('button', { name: 'År Alle år' });
    await act(async () => {
      fireEvent.click(row);
    });
    const input = filterPanel().querySelector<HTMLInputElement>(
      '.uib-filter-row-body:not([hidden]) input',
    );
    if (!input) throw new Error('the year row opened to no field');
    await act(async () => {
      input.value = '20-22';
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '20-22' }),
      );
    });
    expect(
      screen.getByRole('option', { name: '2020–2022 (3 år med dokumenter)', hidden: true }),
    ).toBeTruthy();
  });

  it('draws no line under the field about what the next question reads from (dev-filter-panel)', async () => {
    drawNext(counted().api);
    await screen.findByRole('textbox', { name: questionField });
    await tick(/^Årsrapport/);
    await waitFor(() =>
      expect(document.querySelector('.uib-documents-scope-summary')?.textContent).toBe(
        'Assistenten leser fra 3 av 5 dokumenter i Kudos',
      ),
    );
    expect(note()).toBeUndefined();
    expect(screen.queryByText(/Neste spørsmål leser fra/)).toBeNull();
  });

  // «Filteret svaret bygger på» in each answer's card, as rows of label and value.
  const bases = () =>
    [...document.querySelectorAll('.uib-approach .uib-filter-basis')].map((basis) =>
      [...basis.querySelectorAll('dt')].map(
        (label) => `${label.textContent}: ${label.nextElementSibling?.textContent}`,
      ),
    );

  it('draws Fremgangsmåte as Card and Details, with the filter the answer built on over «Prosess» (dev-fremgangsmate-1)', async () => {
    drawNext(counted().api);
    await screen.findByRole('textbox', { name: questionField });
    await tick(/^Årsrapport/);
    await askMore('Hva er fast?');
    const card = document.querySelector<HTMLElement>('.uib-approach');
    expect(card?.getAttribute('data-variant')).toBe('sections');
    expect(card?.querySelector('.ds-card > details summary')?.textContent).toBe('Fremgangsmåte');
    const basis = within(card as HTMLElement).getByRole('region', {
      name: 'Filteret svaret bygger på',
      hidden: true,
    });
    expect(basis.querySelector('.uib-filter-basis-lead')?.textContent).toBe(
      'Leste fra 3 dokumenter. 1 av dem er brukt i svaret.',
    );
    expect(bases()).toEqual([['Dokumenttype: Årsrapport']]);
    expect(basis.querySelector('dd .ds-tag')?.textContent).toBe('Årsrapport');
    expect(
      within(card as HTMLElement).getByRole('list', { name: 'Prosess', hidden: true }),
    ).toBeTruthy();
    expect(card?.querySelector('.uib-approach-footer')?.textContent).toMatch(/^Tok \d+ sekund/);
    // Not said again under the answer: the filter is in Fremgangsmåte.
    expect(screen.queryByText(/Avgrenset til/)).toBeNull();
  });

  it('shows the filters a research run searched by in the filter the answer built on, not «Alle»', async () => {
    const fake = counted();
    const ask = fake.api.ask;
    fake.api.ask = async function* (params) {
      yield {
        type: 'step',
        step: {
          stage: 'documents',
          label: 'Fant 2 dokumenter',
          count: 2,
          filters: { type: ['Årsrapport'], concerned_years: ['2023'] },
        },
      };
      yield* ask(params);
    };
    drawNext(fake.api);
    await screen.findByRole('textbox', { name: questionField });
    await askMore('Hva sier årsrapportene?');

    expect(bases()).toEqual([['Dokumenttype: Årsrapport']]);
    expect(document.querySelector('.uib-filter-basis-lead')?.textContent).toMatch(
      /^Leste fra 2 dokumenter/,
    );
  });

  it('says what changed in the filter since the answer before, and nothing when it did not', async () => {
    const { api, asked } = counted();
    drawNext(api);
    await screen.findByRole('textbox', { name: questionField });
    await tick(/^Årsrapport/);
    await askMore('Hva er fast?');
    await tick(/^Tildelingsbrev/);
    await askMore('Og i år?');
    await askMore('Og neste år?');
    expect(asked).toHaveLength(3);
    expect(bases()).toEqual([
      ['Dokumenttype: Årsrapport'],
      // Every type ticked narrows nothing, so the field reads «Alle».
      ['Dokumenttype: Alle', 'Endret siden forrige svar: Årsrapport er tatt ut'],
      ['Dokumenttype: Alle'],
    ]);
  });

  it('keeps the filter in full and the totals in the tool when the layout also puts Fremgangsmåte there', async () => {
    const withTool = {
      ...nextLayout,
      zones: {
        ...nextLayout.zones,
        secondary: [{ block: 'approach' as const }, ...nextLayout.zones.secondary],
      },
    };
    drawNext(counted().api, withTool);
    await screen.findByRole('textbox', { name: questionField });
    await tick(/^Årsrapport/);
    await askMore('Hva er fast?');
    const tool = document.querySelector('aside .uib-approach[data-variant="list"]');
    await waitFor(() =>
      expect(tool?.querySelector('.uib-approach-scope')?.textContent).toBe(
        'Leste fra 3 dokumenter:Årsrapport',
      ),
    );
    expect(tool?.querySelector('.uib-approach-footer')?.textContent).toMatch(/^Brukte 1 kilde/);
    expect(bases()).toEqual([['Dokumenttype: Årsrapport']]);
  });

  it('brings back a thread’s last filter when the thread is opened again', async () => {
    drawNext(counted().api);
    fireEvent.click(await screen.findByRole('link', { name: /En gammel tråd/ }));
    await waitFor(() => expect(answers()).toBe(1));
    await tick(/^Årsrapport/);
    await askMore('Og i år?');
    // «Ny tråd» starts with no filter, as kunnskapsassistenten's does.
    fireEvent.click(screen.getByRole('link', { name: 'Ny tråd' }));
    expect(within(filterPanel()).getByRole('button', { name: 'Dokumenttype Alle' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'En gammel tråd' }));
    await waitFor(() =>
      expect(
        within(filterPanel()).getByRole('button', { name: 'Dokumenttype Årsrapport' }),
      ).toBeTruthy(),
    );
  });

  it('opens a page on a new thread with no filter, as «Ny tråd» starts one', async () => {
    const fake = counted();
    drawNext(fake.api, nextLayout, keptFromBefore().storage);
    expect(
      await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' }),
    ).toBeTruthy();
    expect(fake.api.loadFacets).not.toHaveBeenCalledWith(
      { type: ['Årsrapport'] },
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('leaves the stored filter alone when a page opens on a new thread', async () => {
    const { kept, storage } = keptFromBefore();
    drawNext(counted().api, nextLayout, storage);
    await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' });
    expect(kept.get('filter')).toEqual({ type: ['Årsrapport'] });
  });

  it('opens a page on a thread with the thread’s own filter', async () => {
    history.replaceState(null, '', '/?t=t-old');
    const { kept, storage } = keptFromBefore();
    kept.set('filter', { type: ['Tildelingsbrev'] });
    drawNext(counted().api, nextLayout, storage);
    await waitFor(() => expect(answers()).toBe(1));
    expect(
      await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Årsrapport' }),
    ).toBeTruthy();
  });

  it('shows a thread asked elsewhere with the filter it was opened with, after a reload too', async () => {
    const { kept, storage } = keptFromBefore();
    kept.delete('threadFilters');
    const { unmount } = drawNext(counted().api, nextLayout, storage);
    await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' });
    fireEvent.click(await screen.findByRole('link', { name: /En gammel tråd/ }));
    await waitFor(() => expect(answers()).toBe(1));
    expect(within(filterPanel()).getByRole('button', { name: 'Dokumenttype Alle' })).toBeTruthy();
    unmount();
    drawNext(counted().api, nextLayout, storage);
    await waitFor(() => expect(answers()).toBe(1));
    expect(
      await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' }),
    ).toBeTruthy();
  });

  it('starts «Ny tråd» with no filter after a page opened on a thread with one', async () => {
    history.replaceState(null, '', '/?t=t-old');
    drawNext(counted().api, nextLayout, keptFromBefore().storage);
    await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Årsrapport' });
    fireEvent.click(screen.getByRole('link', { name: 'Ny tråd' }));
    expect(
      await within(filterPanel()).findByRole('button', { name: 'Dokumenttype Alle' }),
    ).toBeTruthy();
  });

  it('keeps the filter of a thread asked in while genki names another thread out of sight', async () => {
    const fake = counted();
    const answered = fake.api.ask;
    let name = () => {};
    let calls = 0;
    // The first question's new thread is named only when the test says so.
    fake.api.ask = (params) =>
      (calls += 1) > 1
        ? answered(params)
        : (async function* (): AsyncGenerator<StreamEvent, void> {
            await new Promise<void>((resolve, reject) => {
              name = resolve;
              params.signal.addEventListener('abort', () => reject(new Error('aborted')));
            });
            yield { type: 'conversation', conversationId: 't-new' };
            yield* answered({ ...params, conversationId: 't-new' });
          })();
    drawNext(fake.api);
    await tick(/^Årsrapport/);
    await typeInField('Hva er nytt?');
    await pressSend();
    fireEvent.click(await screen.findByRole('link', { name: /En gammel tråd/ }));
    await waitFor(() => expect(answers()).toBe(1));
    await askMore('Og i år?');
    await act(async () => name());
    fireEvent.click(screen.getByRole('link', { name: 'Ny tråd' }));
    expect(within(filterPanel()).getByRole('button', { name: 'Dokumenttype Alle' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'En gammel tråd' }));
    await waitFor(() =>
      expect(
        within(filterPanel()).getByRole('button', { name: 'Dokumenttype Årsrapport' }),
      ).toBeTruthy(),
    );
  });

  it('reads no kept filter for a thread whose id every object has as a property, such as constructor', async () => {
    const fake = counted();
    fake.api.loadThreads = vi.fn(async () => [
      { id: 'constructor', title: 'En tråd fra adressen', updatedAt: Date.now(), service: 'ka' },
    ]);
    drawNext(fake.api);
    await screen.findByRole('textbox', { name: questionField });
    await tick(/^Årsrapport/);
    fireEvent.click(await screen.findByRole('link', { name: 'En tråd fra adressen' }));
    await waitFor(() => expect(answers()).toBe(1));
    expect(
      within(filterPanel()).getByRole('button', { name: 'Dokumenttype Årsrapport' }),
    ).toBeTruthy();
  });

  // kunnskapsassistenten#263 and #264: the filter 312 wide by standard, the threads 252 to 400.
  describe('the threads’ and the filter’s widths', () => {
    const drawWidths = (flags: string[] = [], layout = nextLayout) => {
      const kept = new Map<string, unknown>([['flags', flags]]);
      render(
        <Assistant
          api={counted().api}
          layout={layout}
          service="ka"
          tenant="digdir"
          profile={{
            assistantName: 'KA',
            signedInAs: 'Kari Marie Nordmann',
            corpora: { kudos: { typeField: 'type' } },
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
    const card = () =>
      screen
        .getByRole('navigation', { name: 'Tråder og filter' })
        .querySelector<HTMLElement>('.uib-shell-box');
    const edge = (name = 'Endre bredde på tråder og filter') =>
      screen.getByRole('separator', { name });
    const columns = () =>
      filterPanel()
        .querySelector<HTMLElement>('[style*="--genai-filter-checkboxes-columns"]')
        ?.style.getPropertyValue('--genai-filter-checkboxes-columns');
    const shown = () => within(filterPanel()).findByRole('checkbox', { name: /^Årsrapport/ });
    // The filter 312 beside the rest; under the card's 564 it gives way first, down to 280.
    const threadsBesideFilter = 'calc(100% - clamp(280px, calc(100% - 252px), 312px))';

    it('draws the filter 312 wide with its ticks in one column, and the threads 252 beside it', async () => {
      drawWidths();
      await shown();
      expect(card()?.style.getPropertyValue('--uib-shell-lead-width')).toBe(threadsBesideFilter);
      expect(columns()).toBe('1');
      expect(edge().getAttribute('aria-valuenow')).toBe('564');
    });

    it('lets the reader widen the threads from 252 to 400, and narrow the card to 532 by the filter', async () => {
      drawWidths();
      await shown();
      expect(edge().getAttribute('aria-valuemin')).toBe('532');
      fireEvent.keyDown(edge(), { key: 'End' });
      expect(edge().getAttribute('aria-valuenow')).toBe('712');
      fireEvent.keyDown(edge(), { key: 'ArrowRight', shiftKey: true });
      expect(edge().getAttribute('aria-valuenow')).toBe('712');
      fireEvent.keyDown(edge(), { key: 'Home' });
      expect(edge().getAttribute('aria-valuenow')).toBe('532');
      expect(card()?.style.getPropertyValue('--uib-shell-lead-width')).toBe(threadsBesideFilter);
    });

    it('docks the threads and filter at a 1280 px window, as before the wider filter', async () => {
      const window1280 = 1280;
      window.matchMedia = ((media: string) => {
        const below = /\(width < (\d+(?:\.\d+)?)px\)/.exec(media);
        return {
          media,
          matches: below ? window1280 < Number(below[1]) : false,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
      }) as unknown as typeof window.matchMedia;
      Object.defineProperty(document.documentElement, 'clientWidth', {
        configurable: true,
        get: () => window1280,
      });
      drawWidths();
      await shown();
      const nav = screen.getByRole('navigation', { name: 'Tråder og filter' });
      expect(nav.hasAttribute('data-drawer')).toBe(false);
      expect(nav.hasAttribute('data-collapsed')).toBe(false);
      // 1280 less the frame's 2 × 16, a 12 gap, the conversation's 600 and the tools' rail and gap.
      expect(edge().getAttribute('aria-valuenow')).toBe('548');
      // So the filter is 296, the threads keeping their 252.
      expect(card()?.style.getPropertyValue('--uib-shell-lead-width')).toBe(threadsBesideFilter);
    });

    it('draws the same for a reader who had turned on the old trial «compact-filter»', async () => {
      drawWidths(['compact-filter']);
      await shown();
      expect(card()?.style.getPropertyValue('--uib-shell-lead-width')).toBe(threadsBesideFilter);
      expect(edge().getAttribute('aria-valuenow')).toBe('564');
    });

    it('keeps the threads alone between 252 and 400 where there is no filter beside them', async () => {
      const zones = nextLayout.zones;
      drawWidths([], {
        ...nextLayout,
        zones: { ...zones, primary: zones.primary.filter(({ block }) => block !== 'filter') },
      });
      const threads = await screen.findByRole('separator', {
        name: /^Endre bredde på tråder/,
      });
      expect(threads.getAttribute('aria-valuenow')).toBe('252');
      expect(threads.getAttribute('aria-valuemin')).toBe('252');
      fireEvent.keyDown(threads, { key: 'End' });
      expect(threads.getAttribute('aria-valuenow')).toBe('400');
    });
  });

  // As Kudos's «Virksomhet» (457): 300 long names in one address pass Node's 16 KB, answered 431.
  describe('a field with hundreds of values', () => {
    const agencies = Array.from(
      { length: 300 },
      (_, i) => `Direktoratet for forvaltning og økonomistyring nr. ${i + 1}`,
    );
    const types = [
      { value: 'Årsrapport', count: 3 },
      { value: 'Tildelingsbrev', count: 2 },
    ];
    let sent: string[] = [];
    const filterOf = (url: string) =>
      new URL(url, 'http://localhost').searchParams.get('filter') ?? '';
    /** `answered`: how many requests genki answers before it is unavailable. */
    const drawWide = (stored?: Record<string, readonly string[]>, answered = Infinity) => {
      sent = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          const url = String(input);
          sent.push(url);
          if (sent.length > answered) return new Response(null, { status: 503 });
          if (url.length > 16_384)
            return new Response(null, {
              status: 431,
              statusText: 'Request Header Fields Too Large',
            });
          const field = new URL(url, 'http://localhost').searchParams.get('fields');
          const options =
            field === 'virksomhet' ? agencies.map((value) => ({ value, count: 1 })) : types;
          return Response.json({ fields: [{ field, options }] });
        }),
      );
      const fake = fakeApi();
      fake.api.loadFields = vi.fn(async () => [
        { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
        { id: 'virksomhet', label: 'Virksomheter', heading: 'Virksomhet' },
      ]);
      fake.api.loadFacets = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' }).loadFacets;
      const kept = new Map<string, unknown>(stored ? [['filter', stored]] : []);
      // A new thread starts with no filter; a thread asked elsewhere keeps the one stored.
      if (stored) history.replaceState(null, '', '/?t=t-old');
      render(
        <Assistant
          api={fake.api}
          layout={nextLayout}
          service="ka"
          tenant="digdir"
          profile={{
            assistantName: 'KA',
            signedInAs: 'Kari Marie Nordmann',
            corpora: { kudos: { typeField: 'type' } },
          }}
          storage={{
            read: (key) => kept.get(key),
            write: (key, value) => void kept.set(key, value),
            remove: (key) => void kept.delete(key),
          }}
          threadInUrl
        />,
      );
      return fake;
    };
    afterEach(() => vi.unstubAllGlobals());
    const failed = () => within(filterPanel()).queryByText('Klarte ikke å hente filtrene.');
    const row = (name: RegExp) => within(filterPanel()).queryByRole('button', { name });
    /** The filter has drawn its fields, or said it could not fetch them. */
    const settled = () => waitFor(() => expect(failed() ?? row(/^Virksomhet /)).toBeTruthy());

    it('leaves a field with every value chosen out of the facets request', async () => {
      drawWide();
      fireEvent.click(
        await within(filterPanel()).findByRole('button', { name: 'Virksomhet Alle' }),
      );
      const from = sent.length;
      await act(async () => {
        fireEvent.click(
          within(filterPanel()).getByRole('button', { name: 'Velg alle virksomheter' }),
        );
      });
      await waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(from + 2));
      await settled();
      expect(failed()).toBeNull();
      expect(sent.slice(from).filter((url) => filterOf(url).includes('virksomhet'))).toEqual([]);
      expect(row(/^Virksomhet Alle/)).toBeTruthy();
      expect(row(/^Dokumenttype Alle/)).toBeTruthy();
    });

    it('leaves it out of the question’s filter', async () => {
      const { asked } = drawWide({ virksomhet: agencies });
      await settled();
      await askMore('Hva er fast?');
      expect(asked).toHaveLength(1);
      expect(asked[0]?.filters).toBeUndefined();
    });

    it('keeps every value ticked after a question asked without the field', async () => {
      const { asked } = drawWide();
      fireEvent.click(
        await within(filterPanel()).findByRole('button', { name: 'Virksomhet Alle' }),
      );
      await act(async () => {
        fireEvent.click(
          within(filterPanel()).getByRole('button', { name: 'Velg alle virksomheter' }),
        );
      });
      await settled();
      await askMore('Hva er fast?');
      expect(asked[0]?.filters).toBeUndefined();
      expect(
        within(filterPanel()).queryByRole('button', {
          name: 'Velg alle virksomheter',
          hidden: true,
        }),
      ).toBeNull();
    });

    it('leaves it out of the question’s filter while the facets cannot be fetched, by the collection’s values', async () => {
      // The collection's values come back, one request per field; then genki is unavailable.
      const { asked } = drawWide({ virksomhet: agencies }, 2);
      await settled();
      expect(failed()).toBeTruthy();
      await askMore('Hva er fast?');
      expect(asked).toHaveLength(1);
      expect(asked[0]?.filters).toBeUndefined();
    });

    it('refuses a facets request longer than the server takes, with the error the filter already shows', async () => {
      // 100 names, as many as genki takes, each long enough that together they pass the limit.
      const long = Array.from(
        { length: 100 },
        (_, i) =>
          `Direktoratet for forvaltning og økonomistyring, avdeling for samordning nr. ${i}`,
      );
      drawWide({ virksomhet: long });
      await settled();
      expect(failed()).toBeTruthy();
      expect(sent.filter((url) => url.length > FACETS_URL_LIMIT)).toEqual([]);
    });

    // genki's filter takes at most 100 values a field (`maxOptions` in adapter-rest).
    const leftOut = (filter: string) =>
      (JSON.parse(filter || '{"fields":[]}') as { fields: Record<string, unknown>[] }).fields.find(
        (field) => field.field === 'virksomhet',
      );

    it('asks the facets with more than 100 chosen and at most 100 left out as the values left out', async () => {
      drawWide({ virksomhet: agencies.slice(1) });
      await settled();
      expect(failed()).toBeNull();
      const asked = sent.filter((url) => filterOf(url).includes('virksomhet'));
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.map((url) => leftOut(filterOf(url)))).toEqual(
        asked.map(() => ({
          field: 'virksomhet',
          type: 'not-in-set',
          'value-type': 'string',
          'selected-options': [agencies[0]],
        })),
      );
    });

    it('asks the question with them as the values left out', async () => {
      const { asked } = drawWide({ virksomhet: agencies.slice(1) });
      await settled();
      await askMore('Hva er fast?');
      expect(asked[0]?.filters).toEqual({
        fields: [
          {
            field: 'virksomhet',
            type: 'not-in-set',
            'value-type': 'string',
            'selected-options': [agencies[0]],
          },
        ],
      });
    });

    const tooMany =
      'Virksomheter: for mange er valgt. Velg høyst 100, eller alle unntatt høyst 100.';

    it('says why in the filter, and asks nothing with it, when more than 100 are chosen and more than 100 left out', async () => {
      drawWide({ virksomhet: agencies.slice(0, 150) });
      expect(await within(filterPanel()).findByText(tooMany)).toBeTruthy();
      expect(sent.filter((url) => filterOf(url).includes('virksomhet'))).toEqual([]);
      expect(within(filterPanel()).queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    });

    it('fails a question with that filter before sending it, saying why', async () => {
      const { asked } = drawWide({ virksomhet: agencies.slice(0, 150) });
      await within(filterPanel()).findByText(tooMany);
      await askMore('Hva er fast?');
      expect(asked).toEqual([]);
      const answer = [...document.querySelectorAll<HTMLElement>('.uib-answer')].at(-1);
      expect(answer?.textContent).toContain('Filteret kan ikke brukes');
      expect(answer?.textContent).toContain(tooMany);
    });
  });

  it('leaves «Kunnskapsassistenten»’s filter as it was: a view of the panel, no line under the field', async () => {
    drawNext(counted().api, fromTemplate('knowledge-assistant').layout);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.queryByRole('region', { name: 'Filter for tråden' })).toBeNull();
    expect(document.querySelector('.uib-filter-next')).toBeNull();
    expect(document.querySelector('.uib-filter-rows')).toBeNull();
  });
});

describe('Dokumentvisning in the assistant', () => {
  // The stored thread, whose answer cites the excerpt c1 of «Tildelingsbrev 2022».
  const stored = async (layout: AssistantLayout, api = fakeApi().api) => {
    history.replaceState(null, '', '/?t=t-old');
    draw(layout, api, true);
    await waitFor(() => expect(footnotes()).toHaveLength(1));
    return footnotes()[0] as HTMLElement;
  };
  const withView = () => turnOn(state('sources-only'), 'document-view');
  const withoutSources = () => turnOff(withView(), 'sources');
  const tab = (name: string) => screen.getByRole('tab', { name, hidden: true });
  const documentTitle = () => screen.findByRole('heading', { name: 'Tildelingsbrev 2022' });

  it('opens the document from «Vis i dokumentet» on an excerpt in Kilder, on its own tool', async () => {
    const footnote = await stored(withView().layout);
    fireEvent.click(footnote);
    const show = await screen.findByRole('button', { name: /Vis i dokumentet/ });
    fireEvent.click(show);
    await waitFor(() => expect(tab('Dokumentvisning').getAttribute('aria-selected')).toBe('true'));
    expect(await documentTitle()).toBeTruthy();
  });

  it('names «Vis i dokumentet» in one piece, the words seen and then the document', async () => {
    const footnote = await stored(withView().layout);
    fireEvent.click(footnote);
    const show = await screen.findByRole('button', {
      name: 'Vis i dokumentet, Tildelingsbrev 2022',
    });
    // No hidden box after the words, which a browser reads with a space before the comma.
    expect(show.querySelector('.ds-sr-only')).toBeNull();
    expect(show.textContent).toBe('Vis i dokumentet');
  });

  it('names in its hint what opens a document here: «Vis i dokumentet» with Kilder, a footnote without', async () => {
    const hint = () => document.querySelector('.uib-document-view')?.textContent ?? '';
    const withKilder = draw(withView().layout, fakeApi().api);
    await waitFor(() =>
      expect(hint()).toContain(
        'Åpne et utdrag i kildene og velg «Vis i dokumentet», så vises dokumentet her.',
      ),
    );
    withKilder.unmount();
    draw(withoutSources().layout, fakeApi().api);
    await waitFor(() =>
      expect(hint()).toContain('Velg en fotnote i svaret, så vises dokumentet her.'),
    );
    expect(hint()).not.toContain('kildene');
  });

  // A stored answer that cites a data tool's lookup, as stortinget@1 gives one.
  const lookupApi = () => {
    const made = fakeApi();
    made.api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva skjedde med saken?',
          askedAt: 1,
          answer: {
            text: 'Forslaget ble ikke vedtatt [1].',
            status: 'complete' as const,
            sources: [
              {
                index: 1,
                title: 'Stortinget, sak 100032: Grunnlovsforslag',
                url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Saker/Sak/?p=100032',
                documentId: 'tool:run-1:1',
                kind: 'lookup' as const,
                credit: { text: 'NLOD' },
                excerpts: [{ chunkId: 'tool:run-1:1', text: '- **Status:** ferdigbehandlet' }],
              },
            ],
            markers: [{ marker: '1', chunkId: 'tool:run-1:1', documentId: 'tool:run-1:1' }],
            created: 2,
          },
        },
      ],
    }));
    return made.api;
  };
  const lookupTitle = () =>
    screen.findByRole('heading', { name: 'Stortinget, sak 100032: Grunnlovsforslag' });

  it('opens a lookup in Dokumentvisning from «Vis i dokumentet» in Kilder, like a document', async () => {
    const footnote = await stored(withView().layout, lookupApi());
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: /Vis i dokumentet/ }));
    await waitFor(() => expect(tab('Dokumentvisning').getAttribute('aria-selected')).toBe('true'));
    expect(await lookupTitle()).toBeTruthy();
    expect(await screen.findByText('Her er det som ble slått opp i dataene.')).toBeTruthy();
  });

  it('opens a lookup from its footnote in Dokumentvisning without Kilder, like a document', async () => {
    const footnote = await stored(withoutSources().layout, lookupApi());
    fireEvent.click(footnote);
    expect(await lookupTitle()).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Åpne dataene hos kilden/ })).toBeTruthy();
  });

  it('gives the focus back to «Vis i dokumentet» on «Tilbake til kildene», with Kilder shown', async () => {
    const footnote = await stored(withView().layout);
    fireEvent.click(footnote);
    const show = await screen.findByRole('button', { name: /Vis i dokumentet/ });
    show.focus();
    fireEvent.click(show);
    fireEvent.click(await screen.findByRole('button', { name: 'Tilbake til kildene' }));
    await waitFor(() => expect(document.activeElement).toBe(show));
    expect(tab('Kilder').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the footnotes without Kilder when Dokumentvisning is on, and a footnote opens the document', async () => {
    const footnote = await stored(withoutSources().layout);
    expect(screen.queryByRole('complementary', { name: 'Kilder', hidden: true })).toBeNull();
    fireEvent.click(footnote);
    expect(await documentTitle()).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tilbake til svaret' })).toBeTruthy();
  });

  it('gives the focus back to the footnote on «Tilbake til svaret»', async () => {
    const footnote = await stored(withoutSources().layout);
    footnote.focus();
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: 'Tilbake til svaret' }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe(
        footnote.getAttribute('aria-label'),
      ),
    );
  });

  it('prevents Escape’s default in the document, which would also close a panel that fills the shell around it, but not in its question field', async () => {
    const footnote = await stored(withView().layout);
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: /Vis i dokumentet/ }));
    const field = await screen.findByRole('textbox', { name: 'Spør om dette dokumentet' });
    // `fireEvent` says false when the default was prevented.
    expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(true);
    const title = await documentTitle();
    expect(fireEvent.keyDown(title, { key: 'Escape' })).toBe(false);
    await waitFor(() => expect(tab('Kilder').getAttribute('aria-selected')).toBe('true'));
  });

  const askInDocument = async (question = 'Hvor ofte rapporteres det?') => {
    const field = await screen.findByRole('textbox', { name: 'Spør om dette dokumentet' });
    fireEvent.change(field, { target: { value: question } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Spør' }));
    });
  };

  it('asks a question from the document in the thread, naming the document', async () => {
    const { api, asked } = fakeApi();
    const footnote = await stored(withoutSources().layout, api);
    fireEvent.click(footnote);
    await askInDocument();
    await waitFor(() => expect(asked).toHaveLength(1));
    const named = 'Om «Tildelingsbrev 2022»: Hvor ofte rapporteres det?';
    expect(asked[0]?.question).toBe(named);
    expect(asked[0]?.conversationId).toBe('t-old');
    expect(await screen.findByText(named)).toBeTruthy();
  });

  it('searches only the document a question is asked in, where the collection declares its number as a filter', async () => {
    const { api, asked } = fakeApi();
    const declared: ModelRow = {
      ...(rows[0] as ModelRow),
      _datasets: [
        {
          tenant: 'digdir',
          'dataset-config-key': 'kudos',
          filters: [
            { field: 'type', kinds: ['multiselect'], 'value-type': 'string' },
            { field: 'doc_num', kinds: ['multiselect'], 'value-type': 'string' },
          ],
        },
      ],
    };
    api.loadModels = vi.fn(async () => [declared]);
    history.replaceState(null, '', '/?t=t-old');
    render(
      <Assistant
        api={api}
        layout={withoutSources().layout}
        service="ka"
        tenant="digdir"
        profile={{
          assistantName: 'KA',
          corpora: { kudos: { about: { idField: 'doc_num', fields: ['type'] } } },
        }}
        threadInUrl
      />,
    );
    await waitFor(() => expect(footnotes()).toHaveLength(1));
    fireEvent.click(footnotes()[0] as HTMLElement);
    await askInDocument();
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.filters).toEqual({
      fields: [
        {
          field: 'doc_num',
          type: 'multiselect',
          'value-type': 'string',
          'selected-options': ['42'],
        },
      ],
    });
    expect(await screen.findByText(/Avgrenset til: Tildelingsbrev 2022/)).toBeTruthy();
  });

  it('narrows nothing by the document where the collection does not declare its number as a filter', async () => {
    const { api, asked } = fakeApi();
    history.replaceState(null, '', '/?t=t-old');
    render(
      <Assistant
        api={api}
        layout={withoutSources().layout}
        service="ka"
        tenant="digdir"
        profile={{
          assistantName: 'KA',
          corpora: { kudos: { about: { idField: 'doc_num', fields: ['type'] } } },
        }}
        threadInUrl
      />,
    );
    await waitFor(() => expect(footnotes()).toHaveLength(1));
    fireEvent.click(footnotes()[0] as HTMLElement);
    await askInDocument();
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(JSON.stringify(asked[0]?.filters ?? {})).not.toContain('doc_num');
  });

  // The secondary panel starts folded, as in kunnskapsassistenten, so its tools are hidden.
  const tools = () => document.querySelector<HTMLElement>('.uib-shell-tools');

  it('is one of the secondary panel’s tools: a heading alone, tabs with one more, a dropdown with two', async () => {
    const api = fakeApi().api;
    const alone = draw(turnOn(state('chat-only'), 'document-view').layout, api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('heading'));
    expect(screen.getByRole('heading', { name: 'Dokumentvisning', hidden: true })).toBeTruthy();
    alone.unmount();
    const two = draw(withView().layout, api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('tabs'));
    expect(screen.getAllByRole('tab', { hidden: true }).map((t) => t.textContent)).toEqual([
      'Kilder',
      'Dokumentvisning',
    ]);
    two.unmount();
    draw(placeIn(withView(), 'approach', 'secondary').layout, api);
    await waitFor(() => expect(tools()?.dataset.mode).toBe('dropdown'));
    const options = [...document.querySelectorAll('.uib-shell-tools-choice option')].map(
      (o) => o.textContent,
    );
    expect(options).toEqual(['Fremgangsmåte', 'Kilder', 'Dokumentvisning']);
  });

  it('stops its jumps under the secondary panel’s pinned switcher, at the height the shell measures', async () => {
    // Every element 52 px tall. The ResizeObserver stub never reports: the height is the one the
    // shell sets as the panel opens, and the assembly measures nothing of its own.
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52);
    try {
      draw(withView().layout, fakeApi().api);
      await waitFor(() => expect(tools()?.dataset.mode).toBe('tabs'));
      const view = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('.uib-document-view');
        expect(found).not.toBeNull();
        return found;
      });
      const region = view?.closest<HTMLElement>('.uib-shell-content');
      expect(region?.style.getPropertyValue('--uib-shell-pinned-block-size')).toBe('52px');
      expect(view?.parentElement?.style.getPropertyValue('--genai-document-view-jumps-inset')).toBe(
        'var(--uib-shell-pinned-block-size, 0px)',
      );
      // The variable the block stops its jumps at, so a rename in the block fails here.
      expect(
        readFileSync(
          `${import.meta.dirname}/../../ui-blocks/src/document-view/document-view.css`,
          'utf8',
        ),
      ).toMatch(/inset-block-start:\s*var\(--genai-document-view-jumps-inset\b/);
    } finally {
      height.mockRestore();
    }
  });

  it('leaves a folded panel’s scroll padding to the shell, which has it as the document opens', async () => {
    // The ResizeObserver stub never reports, as the shell's comes a frame too late.
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52);
    try {
      const footnote = await stored(withoutSources().layout);
      fireEvent.click(footnote);
      await documentTitle();
      const region = document
        .querySelector('.uib-document-view')
        ?.closest<HTMLElement>('.uib-shell-content');
      expect(region?.style.scrollPaddingBlockStart).toBe('52px');
    } finally {
      height.mockRestore();
    }
  });

  it('stands in «Innhold» in the conversation’s place while a document is open, and gives it back', async () => {
    const inMain = placeIn(withoutSources(), 'document-view', 'main');
    const footnote = await stored(inMain.layout);
    const chat = () => document.querySelector<HTMLElement>('.uia-main-chat');
    expect(screen.queryByRole('heading', { name: 'Dokumentvisning' })).toBeNull();
    fireEvent.click(footnote);
    expect(await screen.findByRole('heading', { level: 2, name: 'Dokumentvisning' })).toBeTruthy();
    expect(chat()?.hidden).toBe(true);
    expect(document.querySelector('.uib-shell-tools')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret' }));
    await waitFor(() => expect(chat()?.hidden).toBe(false));
    expect(screen.queryByRole('heading', { name: 'Dokumentvisning' })).toBeNull();
  });

  it('is not in kunnskapsassistenten’s template: Kilder has no «Vis i dokumentet»', async () => {
    const footnote = await stored(state('knowledge-assistant').layout);
    fireEvent.click(footnote);
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Kilder' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: /Vis i dokumentet/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Dokumentvisning', hidden: true })).toBeNull();
  });
});

// A stored thread opened from the address, with its one footnote.
const openStored = async (layout: AssistantLayout, api = fakeApi().api) => {
  history.replaceState(null, '', '/?t=t-old');
  draw(layout, api, true);
  await waitFor(() => expect(footnotes()).toHaveLength(1));
  return footnotes()[0] as HTMLElement;
};
const focusIsOn = (footnote: HTMLElement) =>
  waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      footnote.getAttribute('aria-label'),
    ),
  );
const typeInField = async (text: string) => {
  const field = await screen.findByRole('textbox', { name: questionField });
  fireEvent.change(field, { target: { value: text } });
  return field as HTMLTextAreaElement;
};
const pressSend = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });

describe('the whole document in Dokumentvisning, from the host', () => {
  const pdf = (id: string) => ({ url: `/files/${id}`, mediaType: 'application/pdf' });
  const second = {
    index: 2,
    title: 'Årsrapport 2021',
    documentId: '43',
    excerpts: [{ chunkId: 'c2', text: 'Årsrapporten sier det samme.' }],
  };
  // A stored thread whose answer cites one excerpt in each of two documents.
  const twoDocuments = () => {
    const { api } = fakeApi();
    api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva er fast?',
          askedAt: 1,
          answer: {
            text: 'Rapporteringen er fast [1], hvert år [2].',
            status: 'complete' as const,
            sources: [source, second],
            markers: [
              { marker: '1', chunkId: 'c1', documentId: '42' },
              { marker: '2', chunkId: 'c2', documentId: '43' },
            ],
            created: 2,
          },
        },
      ],
    }));
    return api;
  };
  // Dokumentvisning without Kilder: a footnote opens its document there.
  const withView = (file = true) =>
    withSetting(
      turnOff(turnOn(state('sources-only'), 'document-view'), 'sources'),
      'document-view',
      'file',
      file,
    ).layout;
  const open = async (
    documentFile: AssistantProfile['documentFile'],
    layout = withView(),
    api = fakeApi().api,
  ) => {
    history.replaceState(null, '', '/?t=t-old');
    render(
      <Assistant
        api={api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA', documentFile }}
        threadInUrl
      />,
    );
    await waitFor(() => expect(footnotes().length).toBeGreaterThan(0));
    fireEvent.click(footnotes()[0] as HTMLElement);
    await screen.findByRole('heading', { name: 'Tildelingsbrev 2022' });
  };
  const frame = () => document.querySelector('iframe');
  const excerptsShown = () => document.querySelectorAll('.uib-document-view-passage').length;

  it('asks the host for the opened document’s file and shows the PDF, the option on by default', async () => {
    const documentFile = vi.fn(async (id: string) => pdf(id));
    await open(documentFile, withView());
    await waitFor(() => expect(frame()?.getAttribute('src')).toBe('/files/42'));
    expect(documentFile).toHaveBeenCalledTimes(1);
    expect(documentFile.mock.calls[0]?.[0]).toBe('42');
    expect(frame()?.getAttribute('title')).toBe('Dokumentet Tildelingsbrev 2022 som PDF');
    expect(excerptsShown()).toBe(0);
  });

  it('asks nothing and shows the excerpts as before with the option off', async () => {
    const documentFile = vi.fn(async (id: string) => pdf(id));
    await open(documentFile, withView(false));
    await waitFor(() => expect(excerptsShown()).toBe(1));
    expect(documentFile).not.toHaveBeenCalled();
    expect(frame()).toBeNull();
    expect(screen.queryByText(/Hele dokumentet|hele dokumentet/)).toBeNull();
  });

  it('shows the excerpts as before without a host function, as the portal’s preview has none', async () => {
    await open(undefined);
    await waitFor(() => expect(excerptsShown()).toBe(1));
    expect(frame()).toBeNull();
    expect(screen.queryByText(/hele dokumentet/i)).toBeNull();
  });

  it('shows the excerpts, and says so, when the host has no file for the document', async () => {
    await open(async () => undefined);
    expect(await screen.findByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
    expect(excerptsShown()).toBe(1);
  });

  it('shows the excerpts, and says so, when the host’s call fails', async () => {
    await open(async () => {
      throw new Error('no file');
    });
    expect(await screen.findByText('Fikk ikke vist hele dokumentet.')).toBeTruthy();
    expect(excerptsShown()).toBe(1);
  });

  it('aborts the call for a document no longer open, and shows only the open one’s file', async () => {
    const calls: { id: string; signal: AbortSignal; done: (file: unknown) => void }[] = [];
    const documentFile = (id: string, signal: AbortSignal) =>
      new Promise<ReturnType<typeof pdf> | undefined>((done) => {
        calls.push({ id, signal, done: done as (file: unknown) => void });
      });
    await open(documentFile, withView(), twoDocuments());
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.getByText('Henter dokumentet …')).toBeTruthy();
    // The second footnote opens the other document while the first file is still on its way.
    fireEvent.click(footnotes()[1] as HTMLElement);
    await screen.findByRole('heading', { name: 'Årsrapport 2021' });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map(({ id }) => id)).toEqual(['42', '43']);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(calls[1]?.signal.aborted).toBe(false);
    await act(async () => calls[0]?.done(pdf('42')));
    expect(frame()).toBeNull();
    await act(async () => calls[1]?.done(pdf('43')));
    await waitFor(() => expect(frame()?.getAttribute('src')).toBe('/files/43'));
  });

  describe('a source clicked in the answer while a document shows', () => {
    const withKilder = () => turnOn(state('sources-only'), 'document-view');
    const tab = (name: string) => screen.getByRole('tab', { name, hidden: true });
    const chosen = (name: string) => tab(name).getAttribute('aria-selected') === 'true';
    const shownDocument = (name: string) =>
      waitFor(() =>
        expect(
          document.querySelector('.uib-document-view h3, .uib-document-view h4')?.textContent,
        ).toBe(name),
      );
    const openTwo = async (layout: AssistantLayout) => {
      history.replaceState(null, '', '/?t=t-old');
      draw(layout, twoDocuments(), true);
      await waitFor(() => expect(footnotes()).toHaveLength(2));
    };
    // The first footnote opens Kilder, and «Vis i dokumentet» there opens its document.
    const fromKilder = async (layout: AssistantLayout) => {
      await openTwo(layout);
      fireEvent.click(footnotes()[0] as HTMLElement);
      const show = (
        await screen.findAllByRole('button', {
          name: 'Vis i dokumentet, Tildelingsbrev 2022',
          hidden: true,
        })
      )[0] as HTMLElement;
      show.focus();
      fireEvent.click(show);
      await shownDocument('Tildelingsbrev 2022');
      return show;
    };

    it('keeps Dokumentvisning open and shows the clicked source there', async () => {
      await fromKilder(withKilder().layout);
      fireEvent.click(footnotes()[1] as HTMLElement);
      await waitFor(() =>
        expect(document.querySelector('.uib-document-view')?.textContent).toContain(
          'Årsrapporten sier det samme.',
        ),
      );
      expect(chosen('Dokumentvisning')).toBe(true);
    });

    it('keeps the panel on Chat’s own tool when the document shows in the main column', async () => {
      const layout = placeIn(
        placeIn(withKilder(), 'document-view', 'main'),
        'chat',
        'secondary',
      ).layout;
      await fromKilder(layout);
      fireEvent.click(tab('Samtale'));
      fireEvent.click(footnotes()[1] as HTMLElement);
      await waitFor(() =>
        expect(document.querySelector('.uia-main-document')?.textContent).toContain(
          'Årsrapporten sier det samme.',
        ),
      );
      expect(chosen('Samtale')).toBe(true);
    });

    it('opens Kilder as before when the reader has left Dokumentvisning for another tool', async () => {
      await fromKilder(withKilder().layout);
      fireEvent.click(tab('Kilder'));
      fireEvent.click(footnotes()[1] as HTMLElement);
      await waitFor(() => expect(chosen('Kilder')).toBe(true));
      expect(document.querySelector('.uib-document-view')?.textContent).not.toContain(
        'Årsrapporten sier det samme.',
      );
    });

    it('goes back to Kilder, where the reader started, on «Tilbake» after several sources', async () => {
      const show = await fromKilder(withKilder().layout);
      for (const next of [1, 0, 1]) fireEvent.click(footnotes()[next] as HTMLElement);
      fireEvent.click(await screen.findByRole('button', { name: 'Tilbake til kildene' }));
      await waitFor(() => expect(chosen('Kilder')).toBe(true));
      await waitFor(() => expect(document.activeElement).toBe(show));
    });

    it('opens a source clicked in another answer of the thread, and still goes back to the excerpt it started from', async () => {
      const api = twoDocuments();
      const load = api.loadThread;
      api.loadThread = vi.fn(async (...args: Parameters<typeof load>) => {
        const thread = await load(...args);
        return {
          ...thread,
          turns: [
            ...(thread?.turns ?? []),
            {
              id: 'm2',
              question: 'Hva mer?',
              askedAt: 3,
              answer: {
                text: 'Noe annet gjelder [1].',
                status: 'complete' as const,
                sources: [
                  {
                    index: 1,
                    title: 'Notat 2020',
                    documentId: '44',
                    excerpts: [{ chunkId: 'c9', text: 'Notatet sier noe annet.' }],
                  },
                ],
                markers: [{ marker: '1', chunkId: 'c9', documentId: '44' }],
                created: 4,
              },
            },
          ],
        };
      }) as unknown as typeof load;
      history.replaceState(null, '', '/?t=t-old');
      draw(withKilder().layout, api, true);
      await waitFor(() => expect(footnotes()).toHaveLength(3));
      fireEvent.click(footnotes()[0] as HTMLElement);
      const show = (
        await screen.findAllByRole('button', {
          name: 'Vis i dokumentet, Tildelingsbrev 2022',
          hidden: true,
        })
      )[0] as HTMLElement;
      show.focus();
      fireEvent.click(show);
      await shownDocument('Tildelingsbrev 2022');
      fireEvent.click(footnotes()[2] as HTMLElement);
      await shownDocument('Notat 2020');
      fireEvent.click(screen.getByRole('button', { name: 'Tilbake til kildene' }));
      await waitFor(() => expect(document.activeElement).toBe(show));
    });

    it('goes back to the tool shown before, not an empty Dokumentvisning, after a change of thread', async () => {
      const api = twoDocuments();
      api.loadThreads = vi.fn(async () => [
        { id: 't-old', title: 'Tråd A', service: 'ka', updated: 2 },
        { id: 't-b', title: 'Tråd B', service: 'ka', updated: 1 },
      ]) as unknown as typeof api.loadThreads;
      const layout = placeIn(turnOff(withKilder(), 'sources'), 'approach', 'secondary').layout;
      history.replaceState(null, '', '/?t=t-old');
      draw(layout, api, true);
      await waitFor(() => expect(footnotes()).toHaveLength(2));
      fireEvent.click(tab('Fremgangsmåte'));
      fireEvent.click(footnotes()[0] as HTMLElement);
      await shownDocument('Tildelingsbrev 2022');
      fireEvent.click(screen.getByRole('button', { name: 'Tråder', hidden: true }));
      fireEvent.click((await screen.findAllByText('Tråd B'))[0] as HTMLElement);
      await waitFor(() => expect(location.search).toContain('t-b'));
      await screen.findByText('Ingen dokument er åpnet');
      await waitFor(() => expect(footnotes()).toHaveLength(2));
      fireEvent.click(footnotes()[0] as HTMLElement);
      await shownDocument('Tildelingsbrev 2022');
      fireEvent.click(footnotes()[1] as HTMLElement);
      await shownDocument('Årsrapport 2021');
      fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret' }));
      await waitFor(() => expect(chosen('Fremgangsmåte')).toBe(true));
    });

    it('goes back to the tool chosen before the reader opened the empty Dokumentvisning tab', async () => {
      const layout = placeIn(turnOff(withKilder(), 'sources'), 'approach', 'secondary').layout;
      await openTwo(layout);
      // The arrows choose each tab they pass, so the reader's own choice is Fremgangsmåte first.
      fireEvent.click(tab('Dokumentvisning'));
      fireEvent.click(tab('Fremgangsmåte'));
      fireEvent.click(tab('Dokumentvisning'));
      fireEvent.click(footnotes()[0] as HTMLElement);
      await shownDocument('Tildelingsbrev 2022');
      fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret' }));
      await waitFor(() => expect(chosen('Fremgangsmåte')).toBe(true));
    });

    it('unfolds the panel on Dokumentvisning when it was folded with a document open', async () => {
      await fromKilder(withKilder().layout);
      fireEvent.click(screen.getByRole('button', { name: 'Skjul kilder og dokumentvisning' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Skjul kilder og dokumentvisning' }),
        ).toBeNull(),
      );
      fireEvent.click(footnotes()[1] as HTMLElement);
      expect(
        await screen.findByRole('button', { name: 'Skjul kilder og dokumentvisning' }),
      ).toBeTruthy();
      await shownDocument('Årsrapport 2021');
      expect(chosen('Dokumentvisning')).toBe(true);
    });

    it('goes back to the last footnote followed and the tool shown before on «Tilbake» after several sources', async () => {
      const layout = placeIn(turnOff(withKilder(), 'sources'), 'approach', 'secondary').layout;
      await openTwo(layout);
      fireEvent.click(tab('Fremgangsmåte'));
      fireEvent.click(footnotes()[0] as HTMLElement);
      await shownDocument('Tildelingsbrev 2022');
      fireEvent.click(footnotes()[1] as HTMLElement);
      await shownDocument('Årsrapport 2021');
      fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret' }));
      await waitFor(() => expect(chosen('Fremgangsmåte')).toBe(true));
      // The way back to the answer is the last footnote followed, not the first.
      await focusIsOn(footnotes()[1] as HTMLElement);
    });
  });

  it('asks nothing again for another excerpt of the document already open', async () => {
    const documentFile = vi.fn(async (id: string) => pdf(id));
    await open(documentFile);
    await waitFor(() => expect(frame()).toBeTruthy());
    fireEvent.click(footnotes()[0] as HTMLElement);
    await waitFor(() => expect(frame()).toBeTruthy());
    expect(documentFile).toHaveBeenCalledTimes(1);
  });

  describe("at the excerpt's page", () => {
    const main = 'https://kudos.dfo.no/dokument/42/filer/hoved.pdf';
    const attachment = 'https://kudos.dfo.no/dokument/42/filer/vedlegg.pdf';
    // One document, cited at page 12 and page 20 of its main PDF, and at page 3 of an attachment.
    const paged = () => {
      const { api } = fakeApi();
      api.loadThread = vi.fn(async () => ({
        title: 'En gammel tråd',
        turns: [
          {
            id: 'm1',
            question: 'Hva er fast?',
            askedAt: 1,
            answer: {
              text: 'Fast [1], hvert år [2], i vedlegget [3].',
              status: 'complete' as const,
              sources: [
                {
                  ...source,
                  excerpts: [
                    { chunkId: 'c1', text: 'Fast.', page: 12, url: `${main}#page=12` },
                    { chunkId: 'c3', text: 'Hvert år.', page: 20, url: `${main}#page=20` },
                    { chunkId: 'c4', text: 'Vedlegget.', page: 3, url: `${attachment}#page=3` },
                  ],
                },
              ],
              markers: [
                { marker: '1', chunkId: 'c1', documentId: '42' },
                { marker: '2', chunkId: 'c3', documentId: '42' },
                { marker: '3', chunkId: 'c4', documentId: '42' },
              ],
              created: 2,
            },
          },
        ],
      }));
      return api;
    };
    // The host's own address for a file of the document, as kunnskapsassistenten's server gives it.
    const served = (file: string | undefined, source = file) => ({
      url: `/files/42?file=${encodeURIComponent(file ?? 'first')}`,
      mediaType: 'application/pdf',
      ...(source ? { source } : {}),
    });

    it('the assembly asks the host for the file of the excerpt it opens', async () => {
      const documentFile = vi.fn(async (_id: string, _s: AbortSignal, at?: { file?: string }) =>
        served(at?.file),
      );
      await open(documentFile, withView(), paged());
      await waitFor(() => expect(frame()).toBeTruthy());
      expect(documentFile.mock.calls.map(([id, , at]) => [id, at])).toEqual([
        ['42', { file: main }],
      ]);
    });

    it("the document view frames the excerpt's own file at its page", async () => {
      await open(async (_id, _s, at) => served(at?.file), withView(), paged());
      await waitFor(() =>
        expect(frame()?.getAttribute('src')).toBe(
          `/files/42?file=${encodeURIComponent(main)}#page=12`,
        ),
      );
    });

    it("the document view keeps the frame at its start when the host's file is not the excerpt's", async () => {
      // A host that serves the document's first PDF whatever it is asked, and says so or not.
      for (const said of [attachment, undefined]) {
        cleanup();
        await open(async () => served(undefined, said), withView(), paged());
        await waitFor(() => expect(frame()?.getAttribute('src')).toBe('/files/42?file=first'));
      }
    });

    it('a footnote to another page in the same file opens the frame at that page', async () => {
      const documentFile = vi.fn(async (_id: string, _s: AbortSignal, at?: { file?: string }) =>
        served(at?.file),
      );
      await open(documentFile, withView(), paged());
      await waitFor(() => expect(frame()?.getAttribute('src')).toMatch(/#page=12$/));
      fireEvent.click(footnotes()[1] as HTMLElement);
      await waitFor(() => expect(frame()?.getAttribute('src')).toMatch(/#page=20$/));
      expect(documentFile).toHaveBeenCalledTimes(1);
      // The attachment is another file: asked for, and framed at its own page.
      fireEvent.click(footnotes()[2] as HTMLElement);
      await waitFor(() =>
        expect(frame()?.getAttribute('src')).toBe(
          `/files/42?file=${encodeURIComponent(attachment)}#page=3`,
        ),
      );
      expect(documentFile.mock.calls.map(([, , at]) => at?.file)).toEqual([main, attachment]);
    });
  });

  // The hosted assistant: the file is asked for at genki's own route, through createGenkiApi.
  describe('through genki’s file route', () => {
    const route = '/genki/api/datasets/kudos/documents/42/file';
    const main = 'https://kudos.dfo.no/dokument/42/filer/hoved.pdf';
    const attachment = 'https://kudos.dfo.no/dokument/42/filer/vedlegg.pdf';
    afterEach(() => vi.unstubAllGlobals());
    // genki's route, answering each question for a file as `answer` says.
    const genki = (answer: (file: string | null) => object) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const address = new URL(url, 'http://localhost');
          if (address.pathname !== route) return new Response('{}', { status: 404 });
          return new Response(JSON.stringify(answer(address.searchParams.get('file'))), {
            headers: { 'content-type': 'application/json' },
          });
        }),
      );
    const viaGenki = () =>
      createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', profile: { corpora: { kudos: {} } } })
        .documentFile;
    // One stored answer citing the document `cited`, at the excerpts its footnotes name.
    const citing = (cited: typeof source & { url?: string }) => {
      const { api } = fakeApi();
      api.loadThread = vi.fn(async () => ({
        title: 'En gammel tråd',
        turns: [
          {
            id: 'm1',
            question: 'Hva er fast?',
            askedAt: 1,
            answer: {
              text: cited.excerpts.map((_, i) => `Utdrag [${i + 1}].`).join(' '),
              status: 'complete' as const,
              sources: [cited],
              markers: cited.excerpts.map((e, i) => ({
                marker: String(i + 1),
                chunkId: e.chunkId,
                documentId: '42',
              })),
              created: 2,
            },
          },
        ],
      }));
      return api;
    };
    const kudosDocument = {
      ...source,
      url: 'https://kudos.dfo.no/dokument/42',
      excerpts: [
        { chunkId: 'c1', text: 'Fast.', page: 12, url: `${main}#page=12` },
        { chunkId: 'c4', text: 'Vedlegget.', page: 3, url: `${attachment}#page=3` },
      ],
    };

    it("opens a PDF on a listed site at the excerpt's page in its own file, not the document's first PDF", async () => {
      genki((file) => ({ kind: 'served', mediaType: 'application/pdf', source: file ?? main }));
      await open(viaGenki(), withView(), citing(kudosDocument));
      fireEvent.click(footnotes()[1] as HTMLElement);
      await waitFor(() =>
        expect(frame()?.getAttribute('src')).toBe(
          `${route}?file=${encodeURIComponent(attachment)}#page=3`,
        ),
      );
    });

    it('shows the excerpts and a «Les dokumentet» link and frames nothing for a PDF on a site not on the list', async () => {
      const elsewhere = 'https://annen.example/dokument/42.pdf';
      genki(() => ({ kind: 'source', url: elsewhere, mediaType: 'application/pdf' }));
      await open(viaGenki(), withView(), citing({ ...source, url: elsewhere }));
      expect(await screen.findByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
      expect(excerptsShown()).toBe(1);
      expect(screen.getByRole('link', { name: /^Les dokumentet/ }).getAttribute('href')).toBe(
        elsewhere,
      );
      expect(frame()).toBeNull();
    });

    it('still shows an uploaded PDF', async () => {
      genki(() => ({ kind: 'original', mediaType: 'application/pdf', name: 'notat.pdf' }));
      await open(viaGenki());
      await waitFor(() => expect(frame()?.getAttribute('src')).toBe(route));
      expect(excerptsShown()).toBe(0);
    });

    it('shows a document that is not a PDF as its excerpts in order', async () => {
      genki(() => ({
        kind: 'original',
        mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        name: 'notat.docx',
      }));
      const word = {
        ...source,
        excerpts: [
          { chunkId: 'c1', text: 'Det tredje avsnittet.', position: 3 },
          { chunkId: 'c2', text: 'Det første avsnittet.', position: 1 },
        ],
      };
      await open(viaGenki(), withView(), citing(word));
      expect(await screen.findByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
      expect(
        [...document.querySelectorAll('.uib-document-view-quote')].map((q) => q.textContent),
      ).toEqual(['Det første avsnittet.', 'Det tredje avsnittet.']);
      expect(frame()).toBeNull();
    });
  });
});

describe('asking, whatever genki has said of the service', () => {
  it('sends a question asked before genki has said what the service backs, once it has', async () => {
    const { api, asked } = fakeApi();
    let answerModels: (found: ModelRow[]) => void = () => {};
    api.loadModels = vi.fn(
      () =>
        new Promise<ModelRow[]>((resolve) => {
          answerModels = resolve;
        }),
    );
    draw(state('sources-only').layout, api);
    await typeInField('Hva er fast?');
    await pressSend();
    expect(asked).toHaveLength(0);
    await act(async () => answerModels(rows));
    await screen.findByText(/Rapporteringen er fast/);
    expect(asked[0]?.dataset).toEqual({ tenant: 'digdir', key: 'kudos' });
  });

  it('asks a service that answers in a chat of its own with no collection', async () => {
    const { api, asked } = fakeApi();
    api.loadModels = vi.fn(async () => [
      { id: 'chat__default', _service: 'chat', _pickable: true, _chat: true },
    ]);
    render(
      <Assistant
        api={api}
        layout={state('chat-only').layout}
        service="chat"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
      />,
    );
    await ask();
    expect(asked[0]?.dataset).toBeUndefined();
  });

  it('says so when genki cannot say what the service backs, and tries again when a question is sent', async () => {
    const { api, asked } = fakeApi();
    api.loadModels = vi
      .fn<() => Promise<ModelRow[]>>()
      .mockRejectedValueOnce(new HttpError(502, '502 Bad Gateway'))
      .mockResolvedValue(rows);
    draw(state('sources-only').layout, api);
    expect(
      await screen.findByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' }),
    ).toBeTruthy();
    expect(screen.getByText(/Den svarte med feilkode 502\./)).toBeTruthy();
    await typeInField('Hva er fast?');
    await pressSend();
    await screen.findByText(/Rapporteringen er fast/);
    expect(api.loadModels).toHaveBeenCalledTimes(2);
    expect(asked).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' })).toBeNull();
  });

  it('says in the reader’s language why genki cannot be reached, never the browser’s or genki’s own words', async () => {
    const { api } = fakeApi();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    api.loadModels = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    draw(state('sources-only').layout, api);
    const alert = (
      await screen.findByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' })
    ).closest('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toContain('Spørsmål kan ikke sendes før tjenesten svarer.');
    expect(alert.textContent).not.toMatch(/Failed to fetch|Feilen var/);
    cleanup();
    api.loadModels = vi.fn(async () => {
      throw new HttpError(503, '503 Service Unavailable: upstream connect error');
    });
    draw(state('sources-only').layout, api);
    const again = (
      await screen.findByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' })
    ).closest('[role="alert"]') as HTMLElement;
    expect(again.textContent).toContain(
      'Spørsmål kan ikke sendes før tjenesten svarer. Den svarte med feilkode 503.',
    );
    expect(again.textContent).not.toMatch(/Service Unavailable|upstream/);
    quiet.mockRestore();
  });

  it('says in the reader’s language why a thread could not be loaded, never the browser’s or genki’s own words', async () => {
    const { api } = fakeApi();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    api.loadThread = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    history.replaceState(null, '', '/?t=t-old');
    draw(state('sources-only').layout, api, true);
    const alert = (await screen.findByRole('heading', { name: 'Kunne ikke hente tråden' })).closest(
      '[role="alert"]',
    ) as HTMLElement;
    expect(alert.textContent).toContain('Fikk ikke kontakt med tjenesten.');
    expect(alert.textContent).not.toMatch(/Failed to fetch/);
    cleanup();
    api.loadThread = vi.fn(async () => {
      throw new HttpError(500, '500 Internal Server Error');
    });
    draw(state('sources-only').layout, api, true);
    const again = (await screen.findByRole('heading', { name: 'Kunne ikke hente tråden' })).closest(
      '[role="alert"]',
    ) as HTMLElement;
    expect(again.textContent).toContain('Tjenesten svarte med feilkode 500.');
    expect(again.textContent).not.toMatch(/Internal Server Error/);
    quiet.mockRestore();
  });

  it('keeps the question in the field when genki still cannot be reached', async () => {
    const { api, asked } = fakeApi();
    api.loadModels = vi.fn(async () => {
      throw new Error('502 Bad Gateway');
    });
    draw(state('sources-only').layout, api);
    await screen.findByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' });
    const field = await typeInField('Hva er fast?');
    await pressSend();
    await waitFor(() => expect(api.loadModels).toHaveBeenCalledTimes(2));
    await screen.findByRole('heading', { name: 'Fikk ikke kontakt med tjenesten' });
    expect(asked).toHaveLength(0);
    expect(field.value).toBe('Hva er fast?');
  });

  it('leaves the field’s text alone when an answer is asked again, and empties it for the question sent from it', async () => {
    const { api, asked } = fakeApi();
    // The first question fails, so its answer offers «Prøv igjen».
    const answers = api.ask;
    api.ask = (params) =>
      asked.length === 0
        ? (async function* (): AsyncGenerator<StreamEvent, void> {
            asked.push(params);
            yield { type: 'conversation', conversationId: 't-new' };
            throw new HttpError(503, '503 Service Unavailable');
          })()
        : answers(params);
    draw(state('sources-only').layout, api);
    await typeInField('Hva er fast?');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy(),
    );
    await pressSend();
    const again = await screen.findByRole('button', { name: 'Prøv igjen' });
    const field = await typeInField('Et halvt spørs');
    await act(async () => {
      fireEvent.click(again);
    });
    await screen.findByText(/Rapporteringen er fast/);
    expect(asked.map((one) => one.question)).toEqual(['Hva er fast?', 'Hva er fast?']);
    expect(field.value).toBe('Et halvt spørs');
    await pressSend();
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(field.value).toBe('');
  });

  it('stops its answer when it goes, and reports nothing after', async () => {
    const { api } = fakeApi();
    const signals: AbortSignal[] = [];
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      signals.push(params.signal);
      yield { type: 'step', step: { tool: 'search' } };
      await new Promise((_, reject) =>
        params.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    };
    const reported = vi.fn();
    const { unmount } = render(
      <Assistant
        api={api}
        layout={state('knowledge-assistant').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        onStepsReported={reported}
      />,
    );
    await typeInField('Hva er fast?');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy(),
    );
    await pressSend();
    await waitFor(() => expect(signals).toHaveLength(1));
    unmount();
    expect(signals[0]?.aborted).toBe(true);
    expect(reported).not.toHaveBeenCalled();
  });
});

describe('a question the service would not take', () => {
  // A host's service that refuses a question about what is new, before it sends anything or after.
  const refusing = (late = false) => {
    const { api, asked } = fakeApi();
    const answers = api.ask;
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      if (!params.question.includes('nytt')) return yield* answers(params);
      asked.push(params);
      if (late) yield { type: 'conversation', conversationId: 't-new' };
      throw new NotAsked('Invalid setup');
    };
    return { api, asked };
  };
  const questions = (text: string) => screen.queryAllByText(text, { selector: 'p' });
  const answers = () =>
    [...document.querySelectorAll('.uib-answer-text')].map((text) => text.textContent);

  it('is taken back into the field, with its thread’s turns as they were and no failed answer', async () => {
    const logged = vi.spyOn(console, 'error');
    onTestFinished(() => logged.mockRestore());
    const { api, asked } = refusing();
    history.replaceState(null, '', '/?t=t-old');
    draw(state('without-filter').layout, api, true);
    await waitFor(() => expect(answers()).toHaveLength(1));
    await send('Hva er nytt?');
    expect(asked).toHaveLength(1);
    await screen.findByRole('button', { name: 'Send spørsmålet' });
    expect(questions('Hva er nytt?')).toHaveLength(0);
    expect(questions('Hva er fast?')).toHaveLength(1);
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toContain('Rapporteringen er fast');
    expect(screen.queryByText('Svaret kom ikke fram')).toBeNull();
    const field = screen.getByRole('textbox', { name: questionField }) as HTMLTextAreaElement;
    expect(field.value).toBe('Hva er nytt?');
    expect(logged).not.toHaveBeenCalledWith('[assistant] ask', 'Invalid setup');
  });

  it('leaves a new thread at its start, not an empty thread', async () => {
    const { api, asked } = refusing();
    draw(state('without-filter').layout, api);
    await send('Hva er nytt?');
    expect(asked).toHaveLength(1);
    await screen.findByRole('button', { name: 'Send spørsmålet' });
    expect(questions('Hva er nytt?')).toHaveLength(0);
    expect(screen.queryByText('Tråden har ingen meldinger ennå')).toBeNull();
    expect(screen.queryByText('Svaret kom ikke fram')).toBeNull();
  });

  it('is a failed answer when the service refuses it after it has sent something', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    const { api } = refusing(true);
    draw(state('without-filter').layout, api);
    await send('Hva er nytt?');
    expect((await screen.findAllByText('Svaret kom ikke fram')).length).toBeGreaterThan(0);
    expect(questions('Hva er nytt?')).toHaveLength(1);
  });
});

describe('leaving a thread while its answer streams', () => {
  // genki's answer, sent a piece at a time by the test; an abort rejects it, as fetch does.
  const streaming = () => {
    const { api, asked } = fakeApi();
    let made = false;
    api.loadThreads = vi.fn(async () => [
      ...(made ? [{ id: 't-new', title: 'Hva er nytt?', updatedAt: 2, service: 'ka' }] : []),
      { id: 't-old', title: 'En gammel tråd', updatedAt: 1, service: 'ka' },
    ]);
    // genki stores the answer once it is done, so the new thread holds the question alone.
    api.loadThread = vi.fn(async (id: string) =>
      id === 't-new'
        ? { title: 'Hva er nytt?', turns: [{ id: 'n1', question: 'Hva er nytt?', askedAt: 1 }] }
        : {
            title: 'En gammel tråd',
            turns: [
              {
                id: 'o1',
                question: 'Hva var gammelt?',
                askedAt: 1,
                answer: { text: 'Det gamle svaret.', status: 'complete' as const, created: 2 },
              },
            ],
          },
    );
    const streams: {
      params: AskParams;
      send: (...events: (StreamEvent | Error)[]) => Promise<void>;
    }[] = [];
    api.ask = (params) => {
      asked.push(params);
      made = true;
      const queue: (StreamEvent | Error)[] = [];
      let wake = () => {};
      streams.push({
        params,
        // Every event is read, and what it changes drawn, before the test goes on.
        send: (...events) =>
          act(async () => {
            queue.push(...events);
            wake();
            await new Promise((resolve) => setTimeout(resolve, 0));
          }),
      });
      return (async function* (): AsyncGenerator<StreamEvent, void> {
        for (;;) {
          const next = queue.shift();
          if (next instanceof Error) throw next;
          if (next) {
            yield next;
            if (next.type === 'done') return;
            continue;
          }
          await new Promise<void>((resolve, reject) => {
            const stop = () => reject(new DOMException('aborted', 'AbortError'));
            if (params.signal.aborted) stop();
            params.signal.addEventListener('abort', stop);
            wake = resolve;
          });
        }
      })();
    };
    return { api, asked, streams };
  };
  const named = { type: 'conversation', conversationId: 't-new' } as const;
  const done = (text: string, sources: (typeof source)[] = []): StreamEvent => ({
    type: 'done',
    answer: { id: 'a1', text, sources, citations: [], noAnswer: false },
  });
  const open = async (name: RegExp | string) => {
    const link = await screen.findByRole('link', { name });
    await act(async () => {
      fireEvent.click(link);
    });
  };
  // The browser's Back or Forward to this address.
  const travel = async (address: string) => {
    history.replaceState(null, '', address);
    await act(async () => {
      fireEvent(window, new PopStateEvent('popstate'));
    });
  };
  const stop = () => screen.getByRole('button', { name: 'Avbryt genereringen' });
  const answerText = () =>
    [...document.querySelectorAll('.uib-answer-text')].map((text) => text.textContent).join(' ');
  const region = () =>
    document.querySelector('.uib-conversation > [aria-live="polite"]')?.textContent;

  it('draws the figures an answer ends with, right after the paragraph that names them', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva ligger under DFD?');
    const text = 'Det er 17 virksomheter (figur 1).\n\nDigdir samordner.';
    const figure = {
      title: { nb: 'Virksomheter under DFD', en: 'Units under DFD' },
      table: { columns: [{ key: 'name', label: { nb: 'Navn', en: 'Name' } }], rows: [] },
      source: { cite: { nb: 'Kilde: Enhetsregisteret.', en: 'Source: Enhetsregisteret.' } },
    };
    const end = done(text);
    if (end.type === 'done') end.answer.figures = [figure];
    await streams[0]?.send(named, { type: 'text', text }, end);
    const drawn = await screen.findByRole('figure', { name: 'Virksomheter under DFD' });
    expect(drawn.previousElementSibling?.textContent).toContain('(figur 1)');
  });

  it('keeps reading an answer while the reader is in another thread, and shows it as far as it has come on the way back, not the thread genki has stored without it', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    const [stream] = streams;
    // genki names the new thread twice: the assembly's POST, then the stream itself.
    await stream?.send(named, named, { type: 'text', text: 'Det nye ' });
    await waitFor(() => expect(answerText()).toContain('Det nye'));
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await stream?.send({ type: 'text', text: 'svaret kom' });
    expect(answerText()).not.toContain('svaret kom');
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toContain('Det nye svaret kom'));
    expect(screen.queryByText('Det gamle svaret.')).toBeNull();
    expect(screen.queryByText('Hva var gammelt?')).toBeNull();
    expect(stream?.params.signal.aborted).toBe(false);
    expect(stop()).toBeTruthy();
    await stream?.send({ type: 'text', text: ' fram.' }, done('Det nye svaret kom fram.'));
    await waitFor(() => expect(answerText()).toBe('Det nye svaret kom fram.'));
    expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy();
  });

  it('asks a question sent while genki reads the thread once it is read, after the turns genki has stored', async () => {
    const { api, asked, streams } = streaming();
    const stored = api.loadThread;
    let read = () => {};
    api.loadThread = vi.fn(
      (id: string) =>
        new Promise<Awaited<ReturnType<typeof stored>>>((resolve) => {
          read = () => resolve(stored(id));
        }),
    );
    history.replaceState(null, '', '/?t=t-old');
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    expect(asked).toHaveLength(0);
    await act(async () => read());
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.conversationId).toBe('t-old');
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret.' }, done('Det nye svaret.'));
    await waitFor(() => expect(answerText()).toBe('Det gamle svaret. Det nye svaret.'));
  });

  it('sends no question that waits for a thread genki cannot read, and keeps it in the field', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    const { api, asked } = streaming();
    let fail = () => {};
    api.loadThread = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          fail = () => reject(new HttpError(500, '500 Internal Server Error'));
        }),
    );
    history.replaceState(null, '', '/?t=t-old');
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await act(async () => fail());
    expect(await screen.findByRole('heading', { name: 'Kunne ikke hente tråden' })).toBeTruthy();
    expect(asked).toHaveLength(0);
    const field = screen.getByRole('textbox', { name: questionField }) as HTMLTextAreaElement;
    expect(field.value).toBe('Hva er nytt?');
  });

  it('shows an answer that finished while the reader was in another thread, though genki has not stored it yet', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    const [stream] = streams;
    await stream?.send(named);
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await stream?.send({ type: 'text', text: 'Det nye svaret.' }, done('Det nye svaret.'));
    expect(screen.getByText('Det gamle svaret.')).toBeTruthy();
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toBe('Det nye svaret.'));
    expect(screen.queryByText('Det gamle svaret.')).toBeNull();
  });

  it('reads a thread from genki again once the answer that ended out of sight has been seen in it', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/En gammel tråd/);
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret.' }, done('Det nye svaret.'));
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toBe('Det nye svaret.'));
    expect(api.loadThread).not.toHaveBeenCalledWith('t-new');
    await open(/En gammel tråd/);
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(api.loadThread).toHaveBeenLastCalledWith('t-new'));
  });

  it('shows the failure of an answer that failed while the reader was in another thread, and asks again in its place', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    const { api, asked, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    const [stream] = streams;
    await stream?.send(named, { type: 'text', text: 'Det nye ' });
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await stream?.send(new HttpError(503, '503 Service Unavailable'));
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
    await open(/Hva er nytt\?/);
    const again = await screen.findByRole('button', { name: 'Prøv igjen' });
    const failure = () => screen.queryAllByText('Svaret kom ikke fram');
    expect(failure().length).toBeGreaterThan(0);
    expect(screen.queryByText('Det gamle svaret.')).toBeNull();
    await act(async () => {
      fireEvent.click(again);
    });
    expect(asked[1]?.conversationId).toBe('t-new');
    expect(screen.getAllByText('Hva er nytt?', { selector: 'p' })).toHaveLength(1);
    expect(failure()).toHaveLength(0);
  });

  it('takes back a question the service would not take while the reader was in another thread, so its thread is as it was on return', async () => {
    const { api, streams } = streaming();
    history.replaceState(null, '', '/?t=t-old');
    draw(state('without-filter').layout, api, true);
    await screen.findByText('Det gamle svaret.');
    await send('Hva er nytt?');
    await open('Ny tråd');
    await streams[0]?.send(new NotAsked('Invalid setup'));
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    expect(screen.queryAllByText('Hva er nytt?', { selector: 'p' })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy();
  });

  it('lets an answer go on when the reader starts a new thread and asks there', async () => {
    const { api, asked, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open('Ny tråd');
    await send('Hva er annet?');
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.conversationId).toBeUndefined();
    expect(streams[0]?.params.signal.aborted).toBe(false);
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret.' }, done('Det nye svaret.'));
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toBe('Det nye svaret.'));
  });

  it('keeps the answer on screen coming when an answer in another thread ends', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open('Ny tråd');
    await send('Hva er annet?');
    await waitFor(() => expect(streams).toHaveLength(2));
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret.' }, done('Det nye svaret.'));
    expect(stop()).toBeTruthy();
    expect(region()).toBe('Henter svar.');
  });

  it('stops only the answer on screen on «Avbryt genereringen»', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open('Ny tråd');
    await send('Hva er annet?');
    await waitFor(() => expect(streams).toHaveLength(2));
    await act(async () => {
      fireEvent.click(stop());
    });
    expect(streams[1]?.params.signal.aborted).toBe(true);
    expect(streams[0]?.params.signal.aborted).toBe(false);
  });

  it('stopping an answer cancels its run on the server once', async () => {
    const { api, streams } = streaming();
    const cancel = vi.fn(async () => {});
    api.cancel = cancel;
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(
      named,
      { type: 'task', taskId: 'task-1' },
      { type: 'text', text: 'Det' },
    );
    await act(async () => {
      fireEvent.click(stop());
    });
    expect(streams[0]?.params.signal.aborted).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Avbryt genereringen' })).toBeNull(),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith('task-1');
  });

  it('stopping before genki names the run shows the answer as stopped at once', async () => {
    const { api, streams } = streaming();
    const cancel = vi.fn(async () => {});
    api.cancel = cancel;
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await act(async () => {
      fireEvent.click(stop());
    });
    expect(screen.queryByRole('button', { name: 'Avbryt genereringen' })).toBeNull();
    expect(screen.getByText('Du stoppet søket før svaret begynte.')).toBeTruthy();
    expect(streams[0]?.params.signal.aborted).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('stopping before genki names the run cancels the run once genki names it, and shows nothing more of it', async () => {
    const { api, streams } = streaming();
    const cancel = vi.fn(async () => {});
    api.cancel = cancel;
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await act(async () => {
      fireEvent.click(stop());
    });
    await streams[0]?.send({ type: 'task', taskId: 'task-2' }, { type: 'text', text: 'Mer' });
    expect(streams[0]?.params.signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith('task-2');
    expect(answerText()).not.toContain('Mer');
    expect(screen.getByText('Du stoppet søket før svaret begynte.')).toBeTruthy();
  });

  it('an answer stopped before genki names its run stays stopped when genki refuses it', async () => {
    const { api, streams } = streaming();
    api.cancel = vi.fn(async () => {});
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await act(async () => {
      fireEvent.click(stop());
    });
    await streams[0]?.send(new Error('429 quota_exceeded'));
    expect(screen.getByText('Du stoppet søket før svaret begynte.')).toBeTruthy();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it('keeps following the answer on screen when the reader opens its thread from the list', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/Hva er nytt\?/);
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret' });
    expect(answerText()).toBe('Det nye svaret');
    expect(stop()).toBeTruthy();
  });

  it('keeps an answer coming when the browser goes back to another thread, and shows it on the way forward', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await waitFor(() => expect(location.search).toBe('?t=t-new'));
    await travel('/?t=t-old');
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret' });
    expect(answerText()).toBe('Det gamle svaret.');
    await travel('/?t=t-new');
    await waitFor(() => expect(answerText()).toBe('Det nye svaret'));
    expect(streams[0]?.params.signal.aborted).toBe(false);
    expect(stop()).toBeTruthy();
  });

  it('keeps following the answer on screen when the browser goes back within its thread', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await waitFor(() => expect(location.search).toBe('?t=t-new'));
    await travel('/?t=t-new');
    await streams[0]?.send({ type: 'text', text: 'Det nye svaret' });
    expect(answerText()).toBe('Det nye svaret');
    expect(stop()).toBeTruthy();
  });

  it('starts a new thread on «Ny tråd» before genki has named the thread of the answer on screen', async () => {
    const { api } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await waitFor(() => expect(region()).toBe('Henter svar.'));
    expect(screen.getByText('Hva er nytt?', { selector: 'p' })).toBeTruthy();
    await open('Ny tråd');
    await waitFor(() => expect(screen.queryByText('Hva er nytt?', { selector: 'p' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy();
  });

  it('leaves the address and the screen as they are when genki names a thread the reader has left, and keeps its answer for it', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await waitFor(() => expect(region()).toBe('Henter svar.'));
    await open('Ny tråd');
    await waitFor(() => expect(screen.queryByText('Hva er nytt?', { selector: 'p' })).toBeNull());
    await streams[0]?.send(
      named,
      { type: 'text', text: 'Det nye svaret.' },
      done('Det nye svaret.'),
    );
    expect(location.search).toBe('');
    expect(screen.queryByText('Hva er nytt?', { selector: 'p' })).toBeNull();
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toBe('Det nye svaret.'));
  });

  it('keeps the collection a thread was read with when the reader comes back to an answer asked in it', async () => {
    const { api } = streaming();
    const stored = api.loadThread;
    api.loadThread = vi.fn(async (id: string) => ({ ...(await stored(id)), corpus: 'genki-docs' }));
    history.replaceState(null, '', '/?t=t-old');
    draw(state('without-filter').layout, api, true);
    expect(await screen.findByText(/Hentet fra genki-docs/)).toBeTruthy();
    await send('Hva er nytt?');
    await open('Ny tråd');
    await waitFor(() => expect(screen.queryByText('Det gamle svaret.')).toBeNull());
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    expect(screen.getByText(/Hentet fra genki-docs/)).toBeTruthy();
    expect(api.loadThread).toHaveBeenCalledTimes(1);
  });

  it('offers Kilder for an answer whose sources came out of sight only once the reader comes back to it', async () => {
    const { api, streams } = streaming();
    const storage: AssistantStorage = {
      read: (key) => (key === 'layout' ? { collapsed: { secondary: true } } : undefined),
      write: () => {},
      remove: () => {},
    };
    render(
      <Assistant
        api={api}
        layout={state('without-filter').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        storage={storage}
        threadInUrl
      />,
    );
    const folded = () =>
      screen
        .getByRole('complementary', { name: /Kilder/, hidden: true })
        .hasAttribute('data-collapsed');
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await streams[0]?.send(
      { type: 'sources', sources: [source], citations: [] },
      done(answer, [source]),
    );
    expect(folded()).toBe(true);
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(folded()).toBe(false));
  });

  it('says an answer is coming when the reader comes back to it on its way, and nothing of it from another thread', async () => {
    const { api, streams } = streaming();
    draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    const [stream] = streams;
    await stream?.send(named);
    await waitFor(() => expect(region()).toBe('Henter svar.'));
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    expect(region()).toBe('');
    await stream?.send({ type: 'text', text: 'Det nye ' });
    expect(region()).toBe('');
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(region()).toBe('Henter svar.'));
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await stream?.send({ type: 'text', text: 'svaret.' }, done('Det nye svaret.'));
    expect(region()).toBe('');
    // Back in a thread whose answer finished elsewhere, as in a thread read back.
    await open(/Hva er nytt\?/);
    await waitFor(() => expect(answerText()).toBe('Det nye svaret.'));
    expect(region()).toBe('');
  });

  it('asks a question waiting to go in no other thread once the reader opens one, and keeps it in the field', async () => {
    const { api, asked } = streaming();
    let answerModels: (found: ModelRow[]) => void = () => {};
    api.loadModels = vi.fn(
      () =>
        new Promise<ModelRow[]>((resolve) => {
          answerModels = resolve;
        }),
    );
    draw(state('without-filter').layout, api, true);
    const field = await typeInField('Hva er nytt?');
    await pressSend();
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await act(async () => answerModels(rows));
    await act(async () => {});
    expect(asked).toHaveLength(0);
    expect(field.value).toBe('Hva er nytt?');
  });

  it('stops every answer still coming when it goes, those of threads the reader left too', async () => {
    const { api, streams } = streaming();
    const { unmount } = draw(state('without-filter').layout, api, true);
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    unmount();
    expect(streams[0]?.params.signal.aborted).toBe(true);
  });

  it('stops every answer still coming on «Logg ut»', async () => {
    const { api, streams } = streaming();
    render(
      <Assistant
        api={api}
        layout={state('without-filter').layout}
        service="ka"
        tenant="digdir"
        profile={{
          assistantName: 'KA',
          signedInAs: 'Testidentitet: test',
          signOut: { href: '/auth/logout' },
        }}
        threadInUrl
      />,
    );
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/En gammel tråd/);
    await send('Hva var gammelt igjen?');
    await waitFor(() => expect(streams).toHaveLength(2));
    const signOut = await screen.findByRole('link', { name: 'Logg ut' });
    signOut.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(signOut);
    expect(streams.map((stream) => stream.params.signal.aborted)).toEqual([true, true]);
  });

  it('sends no question still waiting to go after «Logg ut»', async () => {
    const { api, asked } = streaming();
    let answerModels: (found: ModelRow[]) => void = () => {};
    api.loadModels = vi.fn(
      () =>
        new Promise<ModelRow[]>((resolve) => {
          answerModels = resolve;
        }),
    );
    render(
      <Assistant
        api={api}
        layout={state('without-filter').layout}
        service="ka"
        tenant="digdir"
        profile={{
          assistantName: 'KA',
          signedInAs: 'Testidentitet: test',
          signOut: { href: '/auth/logout' },
        }}
        threadInUrl
      />,
    );
    await typeInField('Hva er nytt?');
    await pressSend();
    const signOut = await screen.findByRole('link', { name: 'Logg ut' });
    signOut.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(signOut);
    await act(async () => answerModels(rows));
    await act(async () => {});
    expect(asked).toHaveLength(0);
  });

  it('stops the answer still coming in a thread the reader deletes from another', async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    const { api, streams } = streaming();
    render(
      <Assistant
        api={api}
        layout={state('without-filter').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        onDelete={async () => {}}
        threadInUrl
      />,
    );
    await send('Hva er nytt?');
    await streams[0]?.send(named);
    await open(/En gammel tråd/);
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    const menu = await screen.findByRole('button', { name: 'Flere valg for Hva er nytt?' });
    fireEvent.click(menu);
    const row = menu.closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Slett', hidden: true }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Slett tråden' }));
    });
    expect(streams[0]?.params.signal.aborted).toBe(true);
    expect(screen.getByText('Det gamle svaret.')).toBeTruthy();
  });
});

// genki goes on with an answer when the page that asked is reloaded, and stores it once it is done.
describe('a thread whose last question genki has stored no answer for yet', () => {
  const asked = Date.parse('2026-11-14T12:00:00Z');
  const minutes = (n: number) => n * 60_000;
  const questionAlone = {
    title: 'Hva er nytt?',
    turns: [{ id: 'n1', question: 'Hva er nytt?', askedAt: asked }],
  };
  const answered = {
    title: 'Hva er nytt?',
    turns: [
      {
        id: 'n1',
        question: 'Hva er nytt?',
        askedAt: asked,
        answer: { text: 'Det nye svaret.', status: 'complete' as const, created: asked + 1 },
      },
    ],
  };
  const oldThread = {
    title: 'En gammel tråd',
    turns: [
      {
        id: 'o1',
        question: 'Hva var gammelt?',
        askedAt: asked - minutes(60),
        answer: { text: 'Det gamle svaret.', status: 'complete' as const, created: asked },
      },
    ],
  };
  /** A read the test answers when it says. */
  const later = () => {
    let settle: { answer: (thread: typeof answered) => void; refuse: (error: Error) => void } = {
      answer: () => {},
      refuse: () => {},
    };
    const read = new Promise<typeof answered>((answer, refuse) => {
      settle = { answer, refuse };
    });
    return { read, settle: () => settle };
  };
  /** The thread at `address`, read at `at()` after the question. */
  const open = (read: AssistantApi['loadThread'], at: () => number, address = '/?t=t-new') => {
    const fake = fakeApi();
    fake.api.loadThread = vi.fn(read);
    history.replaceState(null, '', address);
    render(
      <Assistant
        api={fake.api}
        layout={fromTemplate('knowledge-assistant-next').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        threadInUrl
        now={() => new Date(asked + at())}
      />,
    );
    return fake;
  };
  const stillComing = 'Svaret kan fortsatt være på vei. Hent det på nytt om litt.';
  const failed = 'Dette spørsmålet fikk ikke noe svar. Noe gikk galt underveis.';
  const fetchAgain = () => screen.findByRole('button', { name: 'Hent på nytt' });

  it('says the answer to a question asked a minute ago may still come, rather than that it failed', async () => {
    open(
      async () => questionAlone,
      () => minutes(1),
    );
    expect(await fetchAgain()).toBeTruthy();
    expect(screen.getByText(stillComing)).toBeTruthy();
    expect(screen.queryByText(failed)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Generer på nytt' })).toBeNull();
  });

  it('reads the thread again with «Hent på nytt» and shows the answer genki has stored, asking nothing', async () => {
    let reads = 0;
    const fake = open(
      async () => (++reads > 1 ? answered : questionAlone),
      () => minutes(1),
    );
    const button = await fetchAgain();
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByText('Det nye svaret.')).toBeTruthy();
    expect(screen.queryByText(stillComing)).toBeNull();
    expect(fake.asked).toEqual([]);
    expect((document.activeElement as HTMLElement | null)?.dataset.kind).toBe('answer');
  });

  it('keeps saying the answer may come, with the focus on «Hent på nytt», while genki has stored none', async () => {
    const fake = open(
      async () => questionAlone,
      () => minutes(2),
    );
    const button = await fetchAgain();
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(fake.api.loadThread).toHaveBeenCalledTimes(2);
    expect(screen.getByText(stillComing)).toBeTruthy();
    expect(document.activeElement).toBe(button);
  });

  it('says the question got no answer once genki’s deadline for a run has passed', async () => {
    open(
      async () => questionAlone,
      () => minutes(6),
    );
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Generer på nytt' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hent på nytt' })).toBeNull();
  });

  it('says it got no answer when «Hent på nytt» finds none after the deadline', async () => {
    let at = minutes(4);
    open(
      async () => questionAlone,
      () => at,
    );
    const button = await fetchAgain();
    at = minutes(6);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hent på nytt' })).toBeNull();
  });

  it('drops a «Hent på nytt» read that comes after the reader opened another thread', async () => {
    const second = later();
    let reads = 0;
    open(
      async (id) => (id === 't-old' ? oldThread : ++reads > 1 ? second.read : questionAlone),
      () => minutes(1),
    );
    fireEvent.click(await fetchAgain());
    fireEvent.click(await screen.findByRole('link', { name: 'En gammel tråd' }));
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await act(async () => second.settle().answer(answered));
    expect(screen.queryByText('Det nye svaret.')).toBeNull();
    expect(screen.getByText('Det gamle svaret.')).toBeTruthy();
  });

  it('drops a «Hent på nytt» read that comes after a question asked meanwhile', async () => {
    const second = later();
    let reads = 0;
    const fake = open(
      async () => (++reads > 1 ? second.read : questionAlone),
      () => minutes(1),
    );
    fireEvent.click(await fetchAgain());
    fake.api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'text', text: 'Et raskt svar.' };
      yield {
        type: 'done',
        answer: { id: 'a2', text: 'Et raskt svar.', sources: [], citations: [], noAnswer: false },
      };
    };
    await send('Og nå?');
    expect(await screen.findByText('Et raskt svar.')).toBeTruthy();
    await act(async () => second.settle().answer(answered));
    expect(screen.getByText('Et raskt svar.')).toBeTruthy();
    expect(screen.queryByText('Det nye svaret.')).toBeNull();
  });

  it('keeps the thread on screen when «Hent på nytt» cannot read it', async () => {
    let reads = 0;
    open(
      async () => {
        if (++reads > 1) throw new HttpError(503, '503 Service Unavailable');
        return questionAlone;
      },
      () => minutes(1),
    );
    const button = await fetchAgain();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(reads).toBe(2);
    expect(screen.getByText('Hva er nytt?')).toBeTruthy();
    expect(screen.getByText(stillComing)).toBeTruthy();
  });

  it('says a question whose answer failed on this page got no answer, though it was asked a minute ago', async () => {
    const fake = open(
      async (id) => (id === 't-old' ? oldThread : questionAlone),
      () => minutes(1),
      '/',
    );
    fake.api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'conversation', conversationId: 't-new' };
      throw new HttpError(503, '503 Service Unavailable');
    };
    await send('Hva er nytt?');
    fireEvent.click(await screen.findByRole('link', { name: 'En gammel tråd' }));
    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    history.replaceState(null, '', '/?t=t-new');
    await act(async () => {
      fireEvent(window, new PopStateEvent('popstate'));
    });
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hent på nytt' })).toBeNull();
  });

  const cutStream = (fake: ReturnType<typeof fakeApi>) => {
    fake.api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'task', taskId: 'run-1' };
      yield {
        type: 'step',
        step: { stage: 'row', row: { at: 0, document: 'Rapport', values: ['Ja'] }, items: 3 },
      };
      throw new TypeError('network error');
    };
  };

  it('shows the stored answer when the stream is cut after genki took the question, not that it failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      let reads = 0;
      const fake = open(
        async (id) => (id === 't-old' ? oldThread : ++reads > 1 ? answered : questionAlone),
        () => minutes(1),
        '/',
      );
      cutStream(fake);
      await send('Hva er nytt?');
      expect(await screen.findByText(stillComing)).toBeTruthy();
      expect(screen.queryByText('Svaret kom ikke fram.')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(screen.getByText(stillComing)).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(await screen.findByText('Det nye svaret.')).toBeTruthy();
      expect(screen.queryByText(stillComing)).toBeNull();
      expect(screen.queryByText(failed)).toBeNull();
      expect(fake.asked).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the question got no answer when a cut stream’s answer is still not stored at genki’s deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      let at = minutes(1);
      const fake = open(
        async (id) => (id === 't-old' ? oldThread : questionAlone),
        () => at,
        '/',
      );
      cutStream(fake);
      await send('Hva er nytt?');
      expect(await screen.findByText(stillComing)).toBeTruthy();
      at = minutes(6);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(await screen.findByText(failed)).toBeTruthy();
      expect(screen.queryByText(stillComing)).toBeNull();
      const reads = vi.mocked(fake.api.loadThread).mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(vi.mocked(fake.api.loadThread).mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the way back to the answer', () => {
  const tab = (name: string) => screen.getByRole('tab', { name, hidden: true });
  const chatBesideSources = () => placeIn(state('sources-only'), 'chat', 'secondary');

  it('shows Chat’s own tool again, with the footnote focused, on «Tilbake til svaret» from Kilder in the same panel', async () => {
    const footnote = await openStored(chatBesideSources().layout);
    footnote.focus();
    fireEvent.click(footnote);
    await waitFor(() => expect(tab('Kilder').getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret', hidden: true }));
    await waitFor(() => expect(tab('Samtale').getAttribute('aria-selected')).toBe('true'));
    await focusIsOn(footnote);
  });

  it('shows Chat’s own tool when a question is asked from Dokumentvisning in the same panel', async () => {
    const { api, asked } = fakeApi();
    const footnote = await openStored(turnOn(chatBesideSources(), 'document-view').layout, api);
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: /Vis i dokumentet/, hidden: true }));
    const choice = () =>
      document.querySelector<HTMLSelectElement>('.uib-shell-tools-choice select')?.value;
    await waitFor(() => expect(choice()).toBe('document-view'));
    const field = await screen.findByRole('textbox', {
      name: 'Spør om dette dokumentet',
      hidden: true,
    });
    fireEvent.change(field, { target: { value: 'Hvor ofte?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Spør', hidden: true }));
    });
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(choice()).toBe('chat');
  });

  it('moves the focus on to Chat’s field when a question from Dokumentvisning in the same panel hides the field it was typed in, while the answer comes', async () => {
    const { api } = fakeApi();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked: AskParams[] = [];
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      yield { type: 'text', text: 'Rapporteringen' };
      await held;
      yield {
        type: 'done',
        answer: { id: 'a2', text: answer, sources: [source], citations: [], noAnswer: false },
      };
    };
    const footnote = await openStored(turnOn(chatBesideSources(), 'document-view').layout, api);
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: /Vis i dokumentet/, hidden: true }));
    const field = await screen.findByRole('textbox', {
      name: 'Spør om dette dokumentet',
      hidden: true,
    });
    field.focus();
    fireEvent.change(field, { target: { value: 'Hvor ofte?' } });
    await act(async () => {
      fireEvent.submit(field.closest('form') as HTMLFormElement);
    });
    await waitFor(() => expect(asked).toHaveLength(1));
    // The answer is still coming, and the focus is in Chat's field, not on the page.
    expect(screen.getByRole('button', { name: 'Avbryt genereringen', hidden: true })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: questionField, hidden: true }),
      ),
    );
    await act(async () => release());
  });

  it('closes a document standing in the conversation’s place on Kilder’s way back, with the footnote focused', async () => {
    const layout = placeIn(turnOn(state('sources-only'), 'document-view'), 'document-view', 'main');
    const footnote = await openStored(layout.layout);
    footnote.focus();
    fireEvent.click(footnote);
    fireEvent.click(await screen.findByRole('button', { name: /Vis i dokumentet/ }));
    const chat = () => document.querySelector<HTMLElement>('.uia-main-chat');
    await waitFor(() => expect(chat()?.hidden).toBe(true));
    // The document came from Kilder, so its own way back is «Tilbake til kildene»: this is Kilder's.
    fireEvent.click(screen.getByRole('button', { name: 'Tilbake til svaret', hidden: true }));
    await waitFor(() => expect(chat()?.hidden).toBe(false));
    await focusIsOn(footnote);
  });
});

describe('footnotes per document in the next look, until genki cites excerpts', () => {
  const documentMarks = () =>
    [...document.querySelectorAll<HTMLElement>('.uib-answer-mark')].map((mark) =>
      mark.getAttribute('aria-label'),
    );

  it('draws a mark per cited document, which opens the document in Kilder', async () => {
    draw(fromTemplate('knowledge-assistant-next').layout, fakeApi().api, true);
    await ask();
    await waitFor(() => expect(documentMarks()).toEqual(['Kilde 1: Tildelingsbrev 2022']));
    fireEvent.click(screen.getByRole('link', { name: 'Kilde 1: Tildelingsbrev 2022' }));
    // The template's two tools are joined buttons, with Kilder's chosen.
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Kilder' }).getAttribute('aria-selected')).toBe(
        'true',
      ),
    );
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Tildelingsbrev 2022'));
    // One of the document's excerpts whole, as for a footnote that names an excerpt.
    expect(screen.getByRole('button', { name: 'Alle kilder' })).toBeTruthy();
    expect(document.querySelector('.uib-sources-ex-number')?.textContent).toBe('1');
  });

  it('copies the marks as drawn, with a numbered line per document', async () => {
    const clipboard: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void clipboard.push(text) },
    });
    draw(fromTemplate('knowledge-assistant-next').layout, fakeApi().api, true);
    await ask();
    await act(async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Svaret med kildeliste', hidden: true }),
      );
    });
    expect(clipboard).toEqual([
      'Rapporteringen er fast [1].\n\n**Kilder**\n\n- [1] Tildelingsbrev 2022.',
    ]);
  });

  it('puts the Kildeliste under the answer, which copies itself as Markdown', async () => {
    const clipboard: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void clipboard.push(text) },
    });
    draw(fromTemplate('knowledge-assistant-next').layout, fakeApi().api, true);
    await ask();
    expect(screen.queryByText('Kilder brukt i svaret')).toBeNull();
    fireEvent.click(await screen.findByText('Kildeliste'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kopier kildeliste' }));
    });
    expect(clipboard).toEqual(['- [1] *Tildelingsbrev 2022*.']);
    expect(screen.getByRole('button', { name: 'Kopiert' })).toBeTruthy();
  });

  it('offers «Kopier kildeliste» only when the layout lets the answer be copied', async () => {
    const off = withSetting(fromTemplate('knowledge-assistant-next'), 'chat', 'copy', false).layout;
    draw(off, fakeApi().api, true);
    await ask();
    fireEvent.click(await screen.findByText('Kildeliste'));
    expect(screen.queryByRole('button', { name: 'Kopier kildeliste' })).toBeNull();
  });

  it('numbers each footnote as it stands for an answer that cites excerpts', async () => {
    await openStored(fromTemplate('knowledge-assistant-next').layout);
    expect(documentMarks()).toEqual(['Fotnote 1: Tildelingsbrev 2022']);
  });

  it('leaves «Kunnskapsassistenten» drawing no mark for a document', async () => {
    draw(fromTemplate('knowledge-assistant').layout, fakeApi().api, true);
    await ask();
    expect((await screen.findAllByText('Tildelingsbrev 2022')).length).toBeGreaterThan(0);
    expect(documentMarks()).toEqual([]);
  });
});

describe('copying from an answer', () => {
  let clipboard: string[] = [];
  beforeEach(() => {
    clipboard = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void clipboard.push(text) },
    });
  });

  it('copies «Svaret med kildeliste» as markdown: the footnotes numbered as drawn, and a line per numbered excerpt', async () => {
    await openStored(state('sources-only').layout);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Svaret med kildeliste', hidden: true }));
    });
    const markers = [{ marker: '1', chunkId: 'c1', documentId: '42' }];
    expect(clipboard).toEqual([
      answerCopy(answer, { sources: [source], markers, format: 'markdown' }).text,
    ]);
    expect(clipboard[0]).toBe(
      'Rapporteringen er fast [1].\n\n**Kilder**\n\n- [1] Tildelingsbrev 2022.',
    );
  });

  it('copies an answer whose footnotes name only documents without them, with a line per document', async () => {
    draw(state('sources-only').layout, fakeApi().api);
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Svaret med kildeliste', hidden: true }));
    });
    expect(clipboard).toEqual(['Rapporteringen er fast.\n\n**Kilder**\n\n- Tildelingsbrev 2022.']);
  });

  it('copies «Kun svaret» as the words alone, without footnotes or «Kilder»', async () => {
    await openStored(state('sources-only').layout);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kun svaret', hidden: true }));
    });
    expect(clipboard).toEqual(['Rapporteringen er fast.']);
    expect(document.querySelector('.uib-answer-actions-receipt')?.textContent).toBe(
      'Svaret er kopiert.',
    );
  });

  it('offers «Lenke til tråden» only where the thread is in the address, and copies a link that opens it', async () => {
    const { unmount } = draw(state('knowledge-assistant').layout, fakeApi().api);
    await ask();
    await screen.findByRole('button', { name: 'Kun svaret', hidden: true });
    expect(screen.queryByRole('button', { name: 'Lenke til tråden', hidden: true })).toBeNull();
    unmount();
    history.replaceState(null, '', '/?t=t-old');
    draw(state('knowledge-assistant').layout, fakeApi().api, true);
    const copyLink = await screen.findByRole('button', { name: 'Lenke til tråden', hidden: true });
    await act(async () => {
      fireEvent.click(copyLink);
    });
    expect(clipboard).toEqual([new URL('/?t=t-old', location.href).href]);
  });
});

describe('Kilder in the next look', () => {
  const read = {
    index: 2,
    title: 'Årsrapport 2021',
    documentId: '43',
    excerpts: [{ chunkId: 'c2', text: 'Lest, men ikke brukt i svaret.' }],
  };
  const drawStored = (
    template: 'knowledge-assistant' | 'knowledge-assistant-next',
    citesExcerpts = true,
    shellSizes?: ShellSizes,
  ) => {
    const { api } = fakeApi();
    api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva er fast?',
          askedAt: 1,
          answer: {
            text: answer,
            status: 'complete' as const,
            sources: [read, source],
            ...(citesExcerpts
              ? { markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }] }
              : {}),
            created: 2,
          },
        },
      ],
    }));
    history.replaceState(null, '', '/?t=t-old');
    draw(fromTemplate(template).layout, api, true, shellSizes);
  };
  const showKilder = async () => {
    await waitFor(() => expect(document.querySelectorAll('.uib-answer-mark')).toHaveLength(1));
    const shown = screen.queryByRole('button', { name: 'Vis verktøypanelet' });
    if (shown) fireEvent.click(shown);
    chooseTool('Kilder');
  };
  const fold = () => document.querySelector<HTMLDetailsElement>('details.uib-sources-others');

  it('marks the words a footnote rests on in a streamed answer too', async () => {
    const quote = {
      type: 'TextQuoteSelector' as const,
      exact: 'Rapporteringen skjer hvert år.',
      prefix: '',
      suffix: '',
    };
    draw(
      fromTemplate('knowledge-assistant-next').layout,
      fakeApi([{ marker: '1', chunkId: 'c1', documentId: '42', quote }]).api,
    );
    await send();
    await showKilder();
    fireEvent.click(document.querySelector('.uib-answer-mark') as HTMLElement);

    await waitFor(() =>
      expect(document.querySelector('mark.uib-sources-cited')?.textContent).toBe(
        'Rapporteringen skjer hvert år.',
      ),
    );
  });

  it('marks the words a followed footnote rests on in its excerpt, in kunnskapsassistenten’s next look', async () => {
    const quote = {
      type: 'TextQuoteSelector' as const,
      exact: 'Rapporteringen skjer hvert år.',
      prefix: '',
      suffix: '',
    };
    const { api } = fakeApi();
    api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva er fast?',
          askedAt: 1,
          answer: {
            text: answer,
            status: 'complete' as const,
            sources: [read, source],
            markers: [{ marker: '1', chunkId: 'c1', documentId: '42', quote }],
            created: 2,
          },
        },
      ],
    }));
    history.replaceState(null, '', '/?t=t-old');
    draw(fromTemplate('knowledge-assistant-next').layout, api, true);
    await showKilder();
    fireEvent.click(document.querySelector('.uib-answer-mark') as HTMLElement);

    await waitFor(() =>
      expect(document.querySelector('mark.uib-sources-cited')?.textContent).toBe(
        'Rapporteringen skjer hvert år.',
      ),
    );
  });

  it('shows each cited excerpt under its document, and a footnote shows it whole, marked in the answer', async () => {
    drawStored('knowledge-assistant-next');
    await showKilder();
    const cards = await screen.findByRole('region', { name: 'Fra kunnskapsbasen' });
    expect(
      within(cards)
        .getAllByRole('button')
        .map((card) => card.getAttribute('aria-label')),
    ).toEqual(['Fotnote 1: Utdrag, Tildelingsbrev 2022']);
    expect(screen.queryByText(read.title)).toBeNull();
    expect(fold()).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();

    const mark = screen.getByRole('link', { name: 'Fotnote 1: Tildelingsbrev 2022' });
    fireEvent.click(mark);
    await screen.findByText('Utdrag 1 av 1');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Tildelingsbrev 2022' }),
      ),
    );
    expect(mark.getAttribute('aria-current')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Alle kilder' }));
    await waitFor(() => expect(mark.getAttribute('aria-current')).toBeNull());
    expect(screen.getByRole('region', { name: 'Fra kunnskapsbasen' })).toBeTruthy();
  });

  it('draws the threads beside their filter, the tools and the main column at the theme’s shell sizes', async () => {
    drawStored('knowledge-assistant-next', true, {
      primaryWidth: 300,
      secondaryWidth: 320,
      mainMaxWidth: 960,
    });
    await showKilder();
    const shell = document.querySelector<HTMLElement>('.uib-shell');
    expect(shell?.style.getPropertyValue('--uib-shell-primary-width')).toBe(`${300 + 312}px`);
    expect(shell?.style.getPropertyValue('--uib-shell-main-max-width')).toBe('960px');
    const edge = screen.getByRole('separator', { name: 'Endre bredde på verktøypanelet' });
    expect(edge.getAttribute('aria-valuenow')).toBe('320');
  });

  it('opens the tool panel 482 px wide in the next look, as dev-kilder-hoyre draws it', async () => {
    drawStored('knowledge-assistant-next');
    await showKilder();
    const edge = screen.getByRole('separator', { name: 'Endre bredde på verktøypanelet' });
    expect(edge.getAttribute('aria-valuenow')).toBe('482');
  });

  it('fills the footnote of an excerpt opened from its row in Kilder, as one followed from the answer', async () => {
    drawStored('knowledge-assistant-next');
    await showKilder();
    const cards = await screen.findByRole('region', { name: 'Fra kunnskapsbasen' });
    const mark = screen.getByRole('link', { name: 'Fotnote 1: Tildelingsbrev 2022' });
    expect(mark.getAttribute('aria-current')).toBeNull();

    fireEvent.click(
      within(cards).getByRole('button', { name: 'Fotnote 1: Utdrag, Tildelingsbrev 2022' }),
    );
    await screen.findByText('Utdrag 1 av 1');
    await waitFor(() => expect(mark.getAttribute('aria-current')).toBe('true'));
  });

  it('keeps the earlier answers’ sources after a follow-up, under «Hele tråden» and a step back', async () => {
    const { api } = fakeApi();
    const turn = (
      id: string,
      question: string,
      chunkId: string,
      documentId: string,
      at: number,
    ) => ({
      id,
      question,
      askedAt: at,
      answer: {
        text: answer,
        status: 'complete' as const,
        sources: [read, source],
        markers: [{ marker: '1', chunkId, documentId }],
        created: at + 1,
      },
    });
    api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        turn('m1', 'Hva er fast?', 'c1', '42', 1),
        turn('m2', 'Og hva ble lest?', 'c2', '43', 3),
      ],
    }));
    history.replaceState(null, '', '/?t=t-old');
    draw(fromTemplate('knowledge-assistant-next').layout, api, true);
    await waitFor(() => expect(document.querySelectorAll('.uib-answer-mark')).toHaveLength(2));
    // The second answer's footnote numbers on from the first's: never a second footnote 1.
    expect([...document.querySelectorAll('.uib-answer-mark')].map((m) => m.textContent)).toEqual([
      '[1]',
      '[2]',
    ]);
    const shown = screen.queryByRole('button', { name: 'Vis verktøypanelet' });
    if (shown) fireEvent.click(shown);
    chooseTool('Kilder');

    await screen.findByText('Kilder til svar 2');
    expect(screen.getByText('«Og hva ble lest?»')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Hele tråden' }));
    expect(
      [...document.querySelectorAll('.uib-sources-ex-in-answer')].map((n) => n.textContent),
    ).toEqual(['Svar 1', 'Svar 2']);
    expect(
      [...document.querySelectorAll('.uib-sources-ex-numbers')].map((n) => n.textContent),
    ).toEqual(['1', '2']);
    fireEvent.click(screen.getByRole('radio', { name: 'Enkelte svar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forrige svar' }));
    await screen.findByText('Kilder til svar 1');
    expect(screen.getByRole('heading', { name: source.title })).toBeTruthy();
  });

  it('keeps the thread’s sources the same between renders while no answer changes', async () => {
    const { api } = fakeApi();
    api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'm1',
          question: 'Hva er fast?',
          askedAt: 1,
          answer: {
            text: answer,
            status: 'complete' as const,
            sources: [read, source],
            markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }],
            created: 2,
          },
        },
      ],
    }));
    // Made once: the hook reads a new api or layout as a new setup.
    const options = {
      api,
      layout: fromTemplate('knowledge-assistant-next').layout,
      service: 'ka',
      tenant: 'digdir',
      openThread: 't-old',
    };
    const { result, rerender } = renderHook(() => useAssistant(options));
    await waitFor(() => expect(result.current.thread).toHaveLength(1));
    const thread = result.current.thread;
    rerender();
    expect(result.current.thread).toBe(thread);
  });

  it('lists only the documents the answer cites, under their number, when it cites documents', async () => {
    drawStored('knowledge-assistant-next', false);
    await showKilder();
    const base = await screen.findByRole('region', { name: 'Fra kunnskapsbasen' });
    expect(within(base).getByRole('heading', { name: source.title })).toBeTruthy();
    expect(within(base).queryByRole('heading', { name: read.title })).toBeNull();
    expect(fold()).toBeNull();
    expect([...base.querySelectorAll('.uib-sources-ex-numbers')].map((n) => n.textContent)).toEqual(
      ['1'],
    );
  });

  it('leaves «Kunnskapsassistenten»’s Kilder listing every source together', async () => {
    drawStored('knowledge-assistant');
    await showKilder();
    await screen.findByRole('heading', { name: read.title });
    expect(fold()).toBeNull();
  });
});

// genki takes feedback on a run, so the host is handed the run behind the answer it is on.
describe('feedback on an answer', () => {
  // The next look asks for more in a dialog.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  const withFeedback = withSetting(state('knowledge-assistant'), 'chat', 'feedback', true).layout;
  const drawWith = (api: AssistantApi, onFeedback: (feedback: AssistantFeedback) => void) =>
    render(
      <Assistant
        api={api}
        layout={withFeedback}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA', suggestions: ['Hva er fast?'] }}
        threadInUrl
        onFeedback={onFeedback}
      />,
    );
  // The thumbs stand in the actions' row; the form and the status come under it, in the block.
  const rate = async (name = 'Svaret var nyttig') => {
    const thumbs = await screen.findByRole('group', { name: 'Var svaret nyttig?' });
    await act(async () => {
      fireEvent.click(within(thumbs).getByRole('button', { name }));
    });
    return thumbs.closest('.uib-answer-actions') as HTMLElement;
  };
  const withRun = (taskId?: string): AssistantApi => {
    const { api } = fakeApi();
    return {
      ...api,
      ask: async function* (): AsyncGenerator<StreamEvent, void> {
        yield { type: 'conversation', conversationId: 't-new' };
        yield { type: 'text', text: answer };
        yield {
          type: 'done',
          answer: {
            id: 'a1',
            text: answer,
            sources: [source],
            citations: [],
            noAnswer: false,
            ...(taskId ? { taskId } : {}),
          },
        };
      },
    };
  };

  it('hands the host the run id of an answer asked here, with the rating', async () => {
    const given: AssistantFeedback[] = [];
    drawWith(withRun('task-1'), (feedback) => void given.push(feedback));
    await ask();
    await rate();
    expect(given).toEqual([expect.objectContaining({ runId: 'task-1', rating: 'up' })]);
  });

  it('sends the rating on the click, and a comment after it as the whole feedback again', async () => {
    const given: AssistantFeedback[] = [];
    drawWith(withRun('task-1'), (feedback) => void given.push(feedback));
    await ask();
    const group = await rate();
    expect(given).toEqual([
      { answerId: expect.any(String), runId: 'task-1', rating: 'up', reasons: [], comment: '' },
    ]);
    fireEvent.change(within(group).getByRole('textbox', { name: 'Kommentar (valgfritt)' }), {
      target: { value: 'Godt svar' },
    });
    await act(async () => {
      fireEvent.click(within(group).getByRole('button', { name: 'Send' }));
    });
    expect(given).toHaveLength(2);
    expect(given[1]).toEqual({
      answerId: given[0]?.answerId,
      runId: 'task-1',
      rating: 'up',
      reasons: [],
      comment: 'Godt svar',
    });
  });

  it('thanks no one while the form under the row is still open for a comment', async () => {
    drawWith(withRun('task-1'), () => {});
    await ask();
    const group = await rate();
    expect(within(group).getByRole('textbox', { name: 'Kommentar (valgfritt)' })).toBeTruthy();
    expect(within(group).getByRole('status').textContent).toBe('');
  });

  it('names the service the host draws in the thanks after «Send»', async () => {
    drawWith(withRun('task-1'), () => {});
    await ask();
    const group = await rate();
    await act(async () => {
      fireEvent.click(within(group).getByRole('button', { name: 'Send' }));
    });
    const thanks = await within(group).findByText('Takk! Tilbakemeldingen din gjør KA bedre.');
    expect(thanks.closest('.ds-validation-message')?.getAttribute('data-color')).toBe('success');
  });

  it('hands the host the run id of a stored answer in a thread opened again', async () => {
    const { api } = fakeApi();
    const stored = await api.loadThread('t-old');
    const turn = stored.turns[0];
    if (!turn?.answer) throw new Error('the fake thread has an answer');
    const given: AssistantFeedback[] = [];
    history.replaceState(null, '', '/?t=t-old');
    drawWith(
      {
        ...api,
        loadThread: async () => ({
          ...stored,
          turns: [{ ...turn, answer: { ...turn.answer, runId: 'task-old' } }],
        }),
      },
      (feedback) => void given.push(feedback),
    );
    await rate();
    expect(given).toEqual([expect.objectContaining({ answerId: 'm1', runId: 'task-old' })]);
  });

  it('still offers feedback without a run id, and leaves it out, so the host decides', async () => {
    const given: AssistantFeedback[] = [];
    drawWith(withRun(), (feedback) => void given.push(feedback));
    await ask();
    await rate();
    expect(given).toHaveLength(1);
    expect(given[0]).not.toHaveProperty('runId');
  });

  it('offers feedback in a layout straight from knowledge-assistant-next, with no option set by the host', async () => {
    const given: AssistantFeedback[] = [];
    render(
      <Assistant
        api={withRun('task-1')}
        layout={fromTemplate('knowledge-assistant-next').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        threadInUrl
        onFeedback={(feedback) => void given.push(feedback)}
      />,
    );
    await ask();
    await rate();
    expect(given).toEqual([expect.objectContaining({ runId: 'task-1', rating: 'up' })]);
  });

  it('asks for more in a «Tilbakemelding» dialog in the next look, and sends the reasons and the comment with the rating', async () => {
    const given: AssistantFeedback[] = [];
    render(
      <Assistant
        api={withRun('task-1')}
        layout={fromTemplate('knowledge-assistant-next').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        threadInUrl
        onFeedback={(feedback) => void given.push(feedback)}
      />,
    );
    await ask();
    const group = await rate('Svaret var ikke nyttig');
    expect(group.getAttribute('data-feedback-form')).toBe('dialog');
    expect(group.querySelector('.uib-answer-actions-form')).toBeNull();
    const dialog = within(screen.getByRole('dialog', { name: 'Tilbakemelding' }));
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Mangler kilde' }));
    fireEvent.change(dialog.getByRole('textbox', { name: /^Fortell oss mer/ }), {
      target: { value: 'Mangler årstall' },
    });
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: 'Send' }));
    });
    expect(given.at(-1)).toEqual(
      expect.objectContaining({
        runId: 'task-1',
        rating: 'down',
        reasons: ['Mangler kilde'],
        comment: 'Mangler årstall',
      }),
    );
    await within(group).findByText('Takk for tilbakemeldingen!');
    expect(screen.queryByRole('dialog', { name: 'Tilbakemelding' })).toBeNull();
  });
});

describe('the page around the blocks', () => {
  it('is the chat everywhere without Innstillinger, even at its address', async () => {
    history.replaceState(null, '', '/#innstillinger');
    draw(turnOff(state('knowledge-assistant'), 'settings').layout, fakeApi().api, true);
    await screen.findByRole('textbox', { name: questionField });
    expect(document.title).toBe('Ny tråd – KA');
    expect(screen.getByRole('link', { name: /Hopp til skrivefeltet/ })).toBeTruthy();
  });

  it('keeps no thread in the address without Tråder', async () => {
    history.replaceState(null, '', '/?t=t-old&layout=abc');
    draw(state('chat-only').layout, fakeApi().api, true);
    await screen.findByRole('textbox', { name: questionField });
    await waitFor(() => expect(location.search).toBe('?layout=abc'));
  });

  // The main column's headings, and the page's h1s that a reader can reach.
  const outline = () => {
    const main = document.querySelector('main');
    const shown = (element: Element) => element.closest('[hidden]') === null;
    return {
      h1s: [...document.querySelectorAll('h1')].filter(shown),
      first: [...(main?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])].find(shown),
    };
  };

  it('has one h1 with Chat in the right panel, first in the main column', async () => {
    draw(placeIn(state('sources-only'), 'chat', 'secondary').layout, fakeApi().api);
    await screen.findByRole('textbox', { name: questionField, hidden: true });
    expect(outline().h1s.map((h) => h.textContent)).toEqual(['KA']);
    expect(outline().first?.tagName).toBe('H1');
  });

  it('puts the h1 before the filter strip opened over Chat, and before Fremgangsmåte over it', async () => {
    const strip = placeIn(state('knowledge-assistant'), 'filter', 'main');
    const { unmount } = draw(strip.layout, fakeApi().api);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre' }));
    await screen.findByRole('heading', { name: 'Filtrering' });
    expect(outline().h1s).toHaveLength(1);
    expect(outline().first?.tagName).toBe('H1');
    unmount();
    draw(placeIn(state('knowledge-assistant'), 'chat', 'secondary').layout, fakeApi().api);
    await screen.findByText('Fremgangsmåten vises her når du stiller et spørsmål.');
    expect(outline().h1s).toHaveLength(1);
    expect(outline().first?.tagName).toBe('H1');
  });

  it('names Fremgangsmåte by a heading at the head of the main column without Chat, as the secondary panel names it', async () => {
    const approachInMain = placeIn(state('knowledge-assistant'), 'chat', 'secondary');
    draw(approachInMain.layout, fakeApi().api);
    const note = await screen.findByText('Fremgangsmåten vises her når du stiller et spørsmål.');
    const region = screen.getByRole('region', { name: 'Fremgangsmåte' });
    expect(region.contains(note)).toBe(true);
    expect(within(region).getByRole('heading', { level: 2, name: 'Fremgangsmåte' })).toBeTruthy();
    // The column's head, after the page's h1 and before the rest of the column.
    const main = document.getElementById('main-content') as HTMLElement;
    expect(main.contains(region)).toBe(true);
    expect(
      [...main.querySelectorAll('h1, h2')].map((h) => `${h.tagName} ${h.textContent}`).slice(0, 2),
    ).toEqual(['H1 KA', 'H2 Fremgangsmåte']);
  });

  it('keeps the h1 while a document stands in the conversation’s place', async () => {
    const inMain = placeIn(
      turnOff(turnOn(state('sources-only'), 'document-view'), 'sources'),
      'document-view',
      'main',
    );
    const footnote = await openStored(inMain.layout);
    fireEvent.click(footnote);
    await screen.findByRole('heading', { level: 2, name: 'Dokumentvisning' });
    expect(outline().h1s).toHaveLength(1);
    expect(outline().first?.tagName).toBe('H1');
  });

  it('opens the panel Chat stands in from the start, over the whole shell on a phone, so there is a field to ask in', async () => {
    window.matchMedia = ((media: string) => {
      const below = /\(width < (\d+(?:\.\d+)?)px\)/.exec(media);
      return {
        media,
        matches: below ? 390 < Number(below[1]) : false,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    }) as unknown as typeof window.matchMedia;
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      get: () => 390,
    });
    draw(placeIn(state('sources-only'), 'chat', 'secondary').layout, fakeApi().api);
    const field = await screen.findByRole('textbox', { name: questionField });
    expect(field.closest<HTMLElement>('.uib-shell-fill')?.hidden).toBe(false);
    expect(field.closest('dialog')).toBeNull();
  });

  it('names a panel of three tools as one phrase', async () => {
    const three = placeIn(turnOn(state('sources-only'), 'document-view'), 'approach', 'secondary');
    draw(three.layout, fakeApi().api);
    expect(
      await screen.findByRole('complementary', {
        name: 'Fremgangsmåte, kilder og dokumentvisning',
        hidden: true,
      }),
    ).toBeTruthy();
  });

  it('says in Fremgangsmåte’s panel that stored answers keep no steps, on a thread that has answers', async () => {
    await openStored(turnOn(state('approach-only'), 'sources').layout);
    expect(
      screen.getByText(
        'Fremgangsmåten lagres ikke med svarene i tråden. Den vises her når du stiller et nytt spørsmål.',
      ),
    ).toBeTruthy();
  });

  it('draws the collection’s line once when the strip’s filter is open', async () => {
    draw(placeIn(state('knowledge-assistant'), 'filter', 'main').layout, fakeApi().api);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre' }));
    await screen.findByRole('heading', { name: 'Filtrering' });
    const strip = screen.getByRole('region', { name: 'Filter' });
    await waitFor(() =>
      expect(strip.querySelectorAll('.uib-corpus-line, [class*="corpus-line"]').length).toBe(1),
    );
  });

  it('starts at the standard level when a stored layout holds a level that does not exist', async () => {
    const layout = state('knowledge-assistant').layout;
    const zones = Object.fromEntries(
      Object.entries(layout.zones).map(([zone, placed]) => [
        zone,
        placed.map((block) =>
          block.block === 'approach' ? { ...block, settings: { level: 'x' } } : block,
        ),
      ]),
    ) as AssistantLayout['zones'];
    // Made once: the hook reads a new api or layout as a new setup.
    const options = {
      api: fakeApi().api,
      layout: { ...layout, zones },
      service: 'ka',
      tenant: 'digdir',
    };
    const { result } = renderHook(() => useAssistant(options));
    await waitFor(() => expect(result.current.facts).toBeDefined());
    expect(result.current.level).toBe('standard');
  });

  it('reads the collection’s values again when the collection changes, so another’s never leave a field out', async () => {
    const { api } = fakeApi();
    api.loadFields = vi.fn(async () => [
      { id: 'type', label: 'Dokumenttyper' },
      { id: 'year', label: 'År' },
    ]);
    // Both chosen types are every type in Kudos, and two of three in the other collection.
    api.loadFacets = vi.fn(async (_selection: unknown, dataset: DatasetRef) => [
      {
        id: 'type',
        label: 'Dokumenttyper',
        options: [
          ...(dataset.key === 'kudos' ? [] : [{ value: 'Evaluering', count: 1 }]),
          { value: 'Årsrapport', count: 3 },
          { value: 'Tildelingsbrev', count: 2 },
        ],
      },
      { id: 'year', label: 'År', options: [{ value: '2024', count: 5 }] },
    ]);
    const kept = new Map<string, unknown>([
      ['corpus', 'genki-docs'],
      ['filter', { type: ['Årsrapport', 'Tildelingsbrev'] }],
    ]);
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    const ka = state('knowledge-assistant');
    const setup = (layout: AssistantLayout) => ({
      api,
      layout,
      service: 'ka',
      tenant: 'digdir',
      storage,
    });
    // Without the choice of collection, the service's own: Kudos.
    const { rerender } = renderHook((options) => useAssistant(options), {
      initialProps: setup(withSetting(ka, 'filter', 'corpus', false).layout),
    });
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        { type: [] },
        { key: 'kudos', tenant: 'digdir' },
        expect.anything(),
        expect.anything(),
      ),
    );
    rerender(setup(ka.layout));
    await waitFor(() =>
      expect(api.loadFacets).toHaveBeenCalledWith(
        { type: ['Årsrapport', 'Tildelingsbrev'] },
        expect.objectContaining({ key: 'genki-docs' }),
        expect.anything(),
        expect.anything(),
      ),
    );
  });

  it('offers in the picker the variants the facts count, one rule for both', async () => {
    const { api } = fakeApi();
    const kudos = rows[0]?._datasets;
    api.loadModels = vi.fn(async (): Promise<ModelRow[]> => [
      {
        id: 'ka__default',
        _service: 'ka',
        _variant_title: 'KA standard',
        _pickable: true,
        _chat: true,
        _datasets: kudos,
      },
      {
        id: 'ka__fast',
        _service: 'ka',
        _variant_title: 'KA rask',
        _pickable: true,
        _chat: true,
        _datasets: kudos,
      },
      {
        id: 'other__a',
        _service: 'other',
        _variant_title: 'Annen A',
        _pickable: true,
        _chat: true,
      },
      {
        id: 'other__b',
        _service: 'other',
        _variant_title: 'Annen B',
        _pickable: true,
        _chat: true,
      },
    ]);
    render(
      <Assistant
        api={api}
        layout={state('knowledge-assistant').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA', family: (other) => other === 'other' }}
      />,
    );
    await waitFor(() => expect(screen.getByText('Annen A', { exact: false })).toBeTruthy());
    expect(screen.getByText('Annen B', { exact: false })).toBeTruthy();
    expect(screen.queryByText('KA rask', { exact: false })).toBeNull();
  });

  it('keeps one observer on the docked field while an answer streams, rather than one per render', async () => {
    const Real = globalThis.ResizeObserver;
    const observed: Element[] = [];
    globalThis.ResizeObserver = class {
      observe(element: Element) {
        observed.push(element);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const docks = () => observed.filter((element) => element.classList.contains('uia-composer'));
    try {
      draw(state('knowledge-assistant').layout, fakeApi().api);
      await ask();
      const before = docks().length;
      expect(before).toBeGreaterThan(0);
      await typeInField('Hva mer er fast?');
      await pressSend();
      await waitFor(() => expect(document.querySelectorAll('.uib-answer')).toHaveLength(2));
      expect(docks()).toHaveLength(before);
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });

  it('leaves the docked field’s room to the field’s own scroll margin, and pads the main column with nothing', async () => {
    // A ResizeObserver that reports at once, and every element 52 px tall.
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe() {
        this.callback([], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52);
    // jsdom loads no stylesheet: the docked field reads as sticky, as the browser draws it.
    const real = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = real(element, pseudo);
      if (!element.classList.contains('uia-composer')) return style;
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'position') return 'sticky';
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
        },
      });
    });
    try {
      draw(state('knowledge-assistant').layout, fakeApi().api);
      await ask();
      const field = document.querySelector<HTMLElement>('.uia-composer[data-sticky]');
      await waitFor(() =>
        expect(field?.parentElement?.style.getPropertyValue('--uib-composer-block-size')).toBe(
          '52px',
        ),
      );
      // Scroll padding would cover the field too, and in Chrome it also pulls a footnote that is
      // centred on the way back from Kilder up under the top of the column.
      const main = document.querySelector<HTMLElement>('main');
      expect(main).not.toBeNull();
      expect(main?.style.scrollPaddingBlockEnd).toBe('');
    } finally {
      styles.mockRestore();
      height.mockRestore();
      globalThis.ResizeObserver = Real;
    }
  });
});

// The same assistant on an English page, with English data, so any Norwegian is the assembly's.
describe('the assistant in English', () => {
  const english = () => {
    const { api } = fakeApi();
    const sourceEn = {
      index: 1,
      title: 'Allocation letter 2022',
      documentId: '42',
      excerpts: [{ chunkId: 'c1', text: 'Reporting happens every year.' }],
    };
    api.loadThreads = vi.fn(async () => [
      { id: 't-old', title: 'An old thread', updatedAt: Date.now(), service: 'ka' },
    ]);
    api.loadThread = vi.fn(async () => ({
      title: 'An old thread',
      turns: [
        {
          id: 'm1',
          question: 'What is fixed?',
          askedAt: 1,
          answer: {
            text: 'Reporting is fixed [1].',
            status: 'complete' as const,
            sources: [sourceEn],
            markers: [{ marker: '1', chunkId: 'c1', documentId: '42' }],
            created: 2,
          },
        },
      ],
    }));
    api.loadFields = vi.fn(async () => [{ id: 'type', label: 'Document types' }]);
    api.loadFacets = vi.fn(async () => [
      { id: 'type', label: 'Document types', options: [{ value: 'Annual report', count: 3 }] },
    ]);
    api.loadCorpora = vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]);
    return api;
  };
  const norwegian =
    /[æøåÆØÅ]|\b(?:Kilder|Endre|Lukk|Innstillinger|Hopp|Tekniske|Ingen|Legg|Uten|Fant|Kunne|Venter|Byttet|Avgrenset|Dokumentvisning|Spørsmål|Tråd)/;
  const words = () => [
    document.body.textContent ?? '',
    document.title,
    ...[...document.querySelectorAll('[aria-label]')].map(
      (e) => e.getAttribute('aria-label') ?? '',
    ),
  ];
  const drawEnglish = (layout: AssistantLayout) =>
    render(
      <InLocale locale="en">
        <Assistant
          api={english()}
          layout={layout}
          service="ka"
          tenant="digdir"
          profile={{ assistantName: 'KA' }}
          threadInUrl
        />
      </InLocale>,
    );

  it('draws every word of kunnskapsassistenten’s template in the reader’s language', async () => {
    history.replaceState(null, '', '/?t=t-old');
    drawEnglish(state('knowledge-assistant').layout);
    await waitFor(() =>
      expect(document.querySelector('.uib-answer')?.textContent).toContain('Reporting is fixed'),
    );
    expect(screen.getByRole('navigation', { name: 'Threads and filter' })).toBeTruthy();
    expect(document.title).toBe('An old thread – KA');
    expect(words().filter((text) => norwegian.test(text))).toEqual([]);
  });

  it('names the tab in the same commit that draws the thread', async () => {
    history.replaceState(null, '', '/?t=t-old');
    const titleWhenDrawn = new Promise<string>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.uib-answer')?.textContent?.includes('Reporting is fixed'))
          return;
        observer.disconnect();
        resolve(document.title);
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    drawEnglish(state('knowledge-assistant').layout);
    expect(await titleWhenDrawn).toBe('An old thread – KA');
  });

  it('draws every word of the builder’s own arrangements in the reader’s language', async () => {
    const layout = placeIn(
      placeIn(turnOn(state('knowledge-assistant'), 'document-view'), 'filter', 'main'),
      'approach',
      'secondary',
    ).layout;
    drawEnglish(layout);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    expect(
      screen.getByRole('complementary', {
        name: 'Approach, sources and document view',
        hidden: true,
      }),
    ).toBeTruthy();
    expect(screen.getByText('The approach shows here when you ask a question.')).toBeTruthy();
    expect(words().filter((text) => norwegian.test(text))).toEqual([]);
  });

  it('says a missing thread is missing in the reader’s language', async () => {
    history.replaceState(null, '', '/?t=t-gone');
    const api = english();
    api.loadThread = vi.fn(async () => {
      throw new HttpError(404, '404 Not Found');
    });
    render(
      <InLocale locale="en">
        <Assistant
          api={api}
          layout={state('knowledge-assistant').layout}
          service="ka"
          tenant="digdir"
          threadInUrl
        />
      </InLocale>,
    );
    expect(await screen.findByRole('heading', { name: 'Thread not found' })).toBeTruthy();
    expect(document.title).toMatch(/^Thread not found – /);
  });
});

describe('Fremgangsmåte as the card, the tool or both', () => {
  // genki's agent loop says how long each tool call took when the turn completes.
  const timedApi = () => {
    const fake = fakeApi();
    const plain = fake.api.ask;
    fake.api.ask = async function* (params) {
      for await (const event of plain(params)) {
        if (event.type === 'text' && params.steps)
          yield {
            type: 'step',
            step: {
              event: 'agent/turn-completed',
              'tool-calls': [
                { tool: 'search', 'duration-ms': 2400 },
                { tool: 'generate_response', 'duration-ms': 900 },
              ],
            },
          };
        yield event;
      }
    };
    return fake;
  };
  const inMain = () =>
    [...document.querySelectorAll('.uib-approach')].filter((one) => one.closest('main'));
  const inPanel = () =>
    [...document.querySelectorAll('.uib-approach')].filter((one) => one.closest('aside'));
  const times = (root: Element) =>
    [...root.querySelectorAll('.uib-approach-step-time')].map((time) => time.textContent);
  const frames = (root: Element) =>
    root.parentElement?.querySelector('.uia-frames') ? 'frames' : 'none';
  // A reader who turned on the trial «Tekniske detaljer» in Innstillinger.
  const drawWithFlags = (layout: AssistantLayout, api: AssistantApi, flags: string[]) => {
    const kept = new Map<string, unknown>([['flags', flags]]);
    render(
      <Assistant
        api={api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA', suggestions: ['Hva er fast?'] }}
        storage={{
          read: (key) => kept.get(key),
          write: (key, value) => void kept.set(key, value),
          remove: (key) => void kept.delete(key),
        }}
      />,
    );
  };

  it('draws the card alone, as before, when Fremgangsmåte stands only in the main column', async () => {
    draw(state('knowledge-assistant').layout, timedApi().api);
    await ask();
    expect(inMain()).toHaveLength(1);
    expect(inPanel()).toHaveLength(0);
    expect(screen.queryByRole('tab', { name: 'Fremgangsmåte', hidden: true })).toBeNull();
    const [card] = inMain();
    if (!card) throw new Error('no card');
    expect(times(card)).toEqual([]);
    expect(card.querySelector('.uib-approach-footer')?.textContent).toMatch(
      /^Brukte 1 kilde · tok/,
    );
  });

  it('draws the tool alone, with each step’s time and the totals, when it stands only in the secondary panel', async () => {
    draw(turnOn(state('approach-only'), 'sources').layout, timedApi().api);
    await ask();
    expect(inMain()).toHaveLength(0);
    expect(inPanel()).toHaveLength(1);
    const [tool] = inPanel();
    if (!tool) throw new Error('no tool');
    expect(times(tool)).toEqual([' · 2,4 s', ' · 0,9 s']);
    expect(tool.querySelector('.uib-approach-footer')?.textContent).toMatch(
      /^Brukte 1 kilde · tok/,
    );
  });

  it('draws both when it stands in both, the card compact and the tool with the detail', async () => {
    const both = withSetting(
      placeIn(state('knowledge-assistant'), 'approach', 'both'),
      'approach',
      'level',
      'detailed',
    );
    drawWithFlags(both.layout, timedApi().api, ['technical-details']);
    await ask();
    const [card] = inMain();
    const [tool] = inPanel();
    if (!card || !tool) throw new Error('not in both places');
    expect(card.closest('.uib-conversation')).not.toBeNull();
    expect(times(card)).toEqual([]);
    expect(frames(card)).toBe('none');
    expect(times(tool)).toEqual([' · 2,4 s', ' · 0,9 s']);
    expect(frames(tool)).toBe('frames');
    expect(screen.getByRole('tab', { name: 'Fremgangsmåte', hidden: true })).toBeTruthy();
  });

  it('keeps the frames in the card when the card stands alone and «Tekniske detaljer» is on', async () => {
    drawWithFlags(state('knowledge-assistant').layout, timedApi().api, ['technical-details']);
    await ask();
    const [card] = inMain();
    if (!card) throw new Error('no card');
    expect(frames(card)).toBe('frames');
  });

  it('hides the step frames from a reader who has not turned on «Tekniske detaljer», even at the detailed level', async () => {
    const detailed = withSetting(state('knowledge-assistant'), 'approach', 'level', 'detailed');
    drawWithFlags(detailed.layout, timedApi().api, []);
    await ask();
    const [card] = inMain();
    if (!card) throw new Error('no card');
    expect(frames(card)).toBe('none');
    expect(screen.queryByText('Tekniske detaljer')).toBeNull();
  });

  it('hides the step frames without Innstillinger, where no reader can turn them on', async () => {
    const { layout } = state('knowledge-assistant');
    const zones = Object.fromEntries(
      Object.entries(layout.zones).map(([zone, placed]) => [
        zone,
        placed.filter((one) => one.block !== 'settings'),
      ]),
    ) as AssistantLayout['zones'];
    drawWithFlags({ ...layout, zones }, timedApi().api, ['technical-details']);
    await ask();
    const [card] = inMain();
    if (!card) throw new Error('no card');
    expect(frames(card)).toBe('none');
  });
});

describe('a year field’s values', () => {
  const noisy = ['12', '1985', '1990', '2025', '2026', '2027', '2252'];
  const setup = (fields: readonly FieldSpec[], chosen?: Record<string, string[]>) => {
    const { api } = fakeApi();
    api.loadFields = vi.fn(async () => fields);
    api.loadFacets = vi.fn(async () =>
      fields.map((field) => ({
        id: field.id,
        label: field.label,
        ...(field.kind ? { kind: field.kind } : {}),
        options: noisy.map((value) => ({ value, count: 1 })),
      })),
    );
    const kept = new Map<string, unknown>(chosen ? [['filter', chosen]] : []);
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    // Made once: the hook reads a new api or layout as a new setup.
    const options = {
      api,
      layout: state('knowledge-assistant').layout,
      service: 'ka',
      tenant: 'digdir',
      storage,
      now: () => new Date('2026-11-13T12:00:00Z'),
    };
    return renderHook(() => useAssistant(options)).result;
  };
  const valuesOf = (
    field: string,
    facets: readonly { id: string; options: readonly { value: string }[] }[] | undefined,
  ) => facets?.find((one) => one.id === field)?.options.map((option) => option.value);

  it('offers a year field 1900 up to this year, newest first, whatever else genki returns', async () => {
    const result = setup([
      { id: 'concerned_years', label: 'År', kind: 'year' },
      { id: 'pages', label: 'Sider' },
    ]);
    await waitFor(() => expect(result.current.facets).toBeDefined());
    expect(valuesOf('concerned_years', result.current.facets)).toEqual([
      '2026',
      '2025',
      '1990',
      '1985',
    ]);
    // A field that is not a year field keeps every value.
    expect(valuesOf('pages', result.current.facets)).toEqual(noisy);
  });

  it('keeps a chosen year outside the bounds listed when every year inside them is chosen too', async () => {
    const result = setup(
      [{ id: 'concerned_years', label: 'År', kind: 'year', years: { first: 2025 } }],
      { concerned_years: ['2252', '2025', '2026'] },
    );
    await waitFor(() =>
      expect(valuesOf('concerned_years', result.current.facets)).toEqual(['2252', '2026', '2025']),
    );
  });

  it('offers a year field the years its profile gives, and keeps a chosen value outside them', async () => {
    const result = setup(
      [{ id: 'concerned_years', label: 'År', kind: 'year', years: { first: 1990 } }],
      {
        concerned_years: ['2252'],
      },
    );
    await waitFor(() =>
      expect(valuesOf('concerned_years', result.current.facets)).toEqual([
        '2252',
        '2026',
        '2025',
        '1990',
      ]),
    );
  });
});

describe('in a host’s preview', () => {
  it('hangs the Christmas lights but lets no snow fall over the host’s page', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 10, 12));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    onTestFinished(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
    const drawn = async (frameWidth: number | undefined) => {
      render(
        <Assistant
          api={fakeApi().api}
          layout={fromTemplate('knowledge-assistant-next').layout}
          service="ka"
          tenant="digdir"
          decorations={{ christmas: true }}
          frameWidth={frameWidth}
        />,
      );
      await screen.findByRole('textbox', { name: questionField });
      const found = {
        lights: document.querySelector('.christmas-lights') !== null,
        snow: document.querySelector('.christmas-snow') !== null,
      };
      cleanup();
      return found;
    };

    expect(await drawn(1280)).toEqual({ lights: true, snow: false });
    expect(await drawn(undefined)).toEqual({ lights: true, snow: true });
  });

  it('draws no `h1` and no main landmark of its own, since the page is the host’s', async () => {
    const { api } = fakeApi();
    render(
      <Assistant
        api={api}
        layout={fromTemplate('knowledge-assistant').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA', suggestions: ['Hva er fast?'] }}
        frameWidth={1280}
      />,
    );
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.queryAllByRole('heading', { level: 1 })).toEqual([]);
    expect(screen.queryByRole('main')).toBeNull();
  });

  it('titles «Innstillinger» below the host’s own `h1`', async () => {
    const { api } = fakeApi();
    render(
      <Assistant
        api={api}
        layout={fromTemplate('knowledge-assistant').layout}
        service="ka"
        tenant="digdir"
        frameWidth={1280}
      />,
    );
    fireEvent.click(await screen.findByRole('link', { name: 'Innstillinger' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Innstillinger' })).toBeTruthy();
    expect(screen.queryAllByRole('heading', { level: 1 })).toEqual([]);
  });

  it('draws its name as the page’s `h1` on a page of its own', async () => {
    draw(fromTemplate('knowledge-assistant').layout, fakeApi().api);
    await screen.findByRole('textbox', { name: questionField });
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['KA']);
  });
});

// A service made in the builder has no host code: its words come with its layout.
describe('the profile a layout carries', () => {
  const data: ProfileData = {
    assistantName: 'Kunnskapsassistenten',
    suggestions: ['Hva handler dokumentene i Kudos om?'],
    settingsNote: 'Valgene huskes i denne nettleseren.',
  };
  const layout: AssistantLayout = { ...state('knowledge-assistant').layout, profile: data };

  it('draws the layout’s name, suggestions and settings note when the host passes no profile', async () => {
    render(<Assistant api={fakeApi().api} layout={layout} service="ka" tenant="digdir" />);
    expect(
      await screen.findByRole('textbox', { name: /Spørsmål til Kunnskapsassistenten/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Hva handler dokumentene i Kudos om?' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Innstillinger' }));
    expect(await screen.findByText('Valgene huskes i denne nettleseren.')).toBeTruthy();
  });

  it('draws the host’s name over the layout’s, and the layout’s suggestions where the host gives none', async () => {
    render(
      <Assistant
        api={fakeApi().api}
        layout={layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
      />,
    );
    expect(await screen.findByRole('textbox', { name: questionField })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Kunnskapsassistenten/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Hva handler dokumentene i Kudos om?' }),
    ).toBeTruthy();
  });

  it('hands on the host’s own profile when the layout carries none, and both together when it does', async () => {
    const family = (other: string) => other === 'other';
    const host: AssistantProfile = { assistantName: 'KA', family };
    // Made once: the hook reads a new api or layout as a new setup.
    const own = { api: fakeApi().api, layout: state('knowledge-assistant').layout };
    const carried = { api: fakeApi().api, layout };
    const hostOnly = renderHook(() =>
      useAssistant({ ...own, service: 'ka', tenant: 'digdir', profile: host }),
    ).result;
    const both = renderHook(() =>
      useAssistant({ ...carried, service: 'ka', tenant: 'digdir', profile: host }),
    ).result;
    await waitFor(() => expect(hostOnly.current.facts).toBeDefined());
    await waitFor(() => expect(both.current.facts).toBeDefined());
    expect(hostOnly.current.profile).toBe(host);
    expect(both.current.profile).toEqual({ ...data, assistantName: 'KA', family });
    expect(both.current.assistantName).toBe('KA');
  });
});

describe('an answer that came while the reader was away', () => {
  const asked = Date.now();
  const stored = (unseen: Record<string, unknown>) => {
    const kept = new Map<string, unknown>([['unseen', unseen]]);
    const storage: AssistantStorage = {
      read: (key) => kept.get(key),
      write: (key, value) => void kept.set(key, value),
      remove: (key) => void kept.delete(key),
    };
    return { kept, storage };
  };
  const draw = (storage: AssistantStorage, read: AssistantApi['loadThread']) => {
    const fake = fakeApi();
    fake.api.loadThread = vi.fn(read);
    history.replaceState(null, '', '/');
    render(
      <Assistant
        api={fake.api}
        layout={fromTemplate('knowledge-assistant-next').layout}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        storage={storage}
        threadInUrl
      />,
    );
    return fake;
  };
  const question = { id: 'o1', question: 'Hva var gammelt?', askedAt: asked };
  const done = {
    title: 'En gammel tråd',
    turns: [
      {
        ...question,
        answer: { text: 'Det gamle svaret.', status: 'complete' as const, created: asked + 1 },
      },
    ],
  };
  const notice = 'Svaret i «En gammel tråd» er klart.';

  it('marks its thread «Ferdig» and says so until the reader opens it', async () => {
    const { kept, storage } = stored({ 't-old': { at: asked } });
    draw(storage, async () => done);

    expect(await screen.findByText(notice)).toBeTruthy();
    const row = await screen.findByRole('link', { name: 'En gammel tråd' });
    expect(within(row).getByText('Ferdig')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Åpne' }));

    expect(await screen.findByText('Det gamle svaret.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
    expect(
      within(screen.getByRole('link', { name: 'En gammel tråd' })).queryByText('Ferdig'),
    ).toBeNull();
    expect(kept.get('unseen')).toEqual({});
  });

  it('keeps the «Ferdig» mark but not the notice once the reader closes it', async () => {
    const { kept, storage } = stored({ 't-old': { at: asked } });
    draw(storage, async () => done);

    await screen.findByText(notice);
    fireEvent.click(screen.getByRole('button', { name: 'Lukk' }));

    await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
    const row = screen.getByRole('link', { name: 'En gammel tråd' });
    expect(within(row).getByText('Ferdig')).toBeTruthy();
    expect(kept.get('unseen')).toEqual({
      't-old': expect.objectContaining({ done: true, noticed: true }),
    });
  });

  it('marks nothing while the question still has no answer', async () => {
    const { kept, storage } = stored({ 't-old': { at: asked } });
    const fake = draw(storage, async () => ({ title: 'En gammel tråd', turns: [question] }));

    await waitFor(() => expect(fake.api.loadThread).toHaveBeenCalledWith('t-old'));
    const row = await screen.findByRole('link', { name: 'En gammel tråd' });
    expect(within(row).queryByText('Ferdig')).toBeNull();
    expect(screen.queryByText(notice)).toBeNull();
    expect(kept.get('unseen')).toEqual({ 't-old': { at: asked } });
  });

  it('marks a thread «Ferdig» when its answer ends while the reader is in another thread', async () => {
    const { kept, storage } = stored({});
    const fake = draw(storage, async () => done);
    fake.api.loadThreads = vi.fn(async () => [
      { id: 't-old', title: 'En gammel tråd', updatedAt: Date.now(), service: 'ka' },
      { id: 't-new', title: 'Hva er nytt?', updatedAt: Date.now(), service: 'ka' },
    ]);
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    fake.api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      yield { type: 'conversation', conversationId: 't-new' };
      await gate;
      yield { type: 'text', text: 'Det nye svaret.' };
      yield {
        type: 'done',
        answer: { id: 'a', text: 'Det nye svaret.', sources: [], citations: [], noAnswer: false },
      };
    };

    await send('Hva er nytt?');
    expect(kept.get('unseen')).toEqual({
      't-new': expect.objectContaining({ at: expect.any(Number) }),
    });
    fireEvent.click(await screen.findByRole('link', { name: 'En gammel tråd' }));
    await screen.findByText('Det gamle svaret.');
    await act(async () => {
      open();
      await gate;
    });

    expect(await screen.findByText('Svaret i «Hva er nytt?» er klart.')).toBeTruthy();
    expect(
      within(screen.getByRole('link', { name: 'Hva er nytt?' })).getByText('Ferdig'),
    ).toBeTruthy();
  });

  it('clears the mark when the answer ends with the reader in its thread', async () => {
    const { kept, storage } = stored({});
    draw(storage, async () => done);

    await send('Hva er nytt?');

    await waitFor(() => expect(kept.get('unseen')).toEqual({}));
    expect(screen.queryByText(/er klart\./)).toBeNull();
  });

  it('forgets a thread that is no longer in the list, or waited more than a week', async () => {
    const { kept, storage } = stored({
      gone: { at: asked },
      't-old': { at: asked - 8 * 24 * 60 * 60_000 },
    });
    const fake = draw(storage, async () => done);

    await screen.findByRole('link', { name: 'En gammel tråd' });
    await waitFor(() => expect(kept.get('unseen')).toEqual({}));
    expect(fake.api.loadThread).not.toHaveBeenCalled();
  });
});

describe('honest answer states', () => {
  const stateRows: ModelRow[] = [
    {
      id: 'ka__default',
      _service: 'ka',
      _service_title: 'KA',
      _variant_title: 'Svar med kilder',
      _pickable: true,
      _chat: true,
      _datasets: [{ tenant: 'digdir', 'dataset-config-key': 'kudos', filters: [] }],
    },
  ];

  const sources = [
    {
      index: 1,
      title: 'Årsrapport 2023',
      documentId: '1',
      document_type: 'Årsrapport',
      excerpts: [{ chunkId: 'c1', text: 'Data deles lite.' }],
    },
    {
      index: 2,
      title: 'Tildelingsbrev 2023',
      documentId: '2',
      document_type: 'Tildelingsbrev',
      excerpts: [{ chunkId: 'c2', text: 'Del mer data.' }],
    },
  ];

  const figure = {
    title: { nb: 'Ansatte', en: 'Staff' },
    table: { columns: [{ key: 'n', label: { nb: 'Antall', en: 'Count' } }], rows: [{ n: 1000 }] },
    source: { cite: { nb: 'Kilde: årsrapporten.', en: 'Source: the annual report.' } },
  };

  type Script = (params: AskParams) => AsyncGenerator<StreamEvent, void>;

  const fake = (script: Script, thread?: () => Promise<{ title: string; turns: Turn[] }>) => {
    const api: AssistantApi = {
      loadModels: vi.fn(async () => stateRows),
      loadThreads: vi.fn(async () => []),
      loadThread: vi.fn(thread ?? (async () => ({ title: 'Tråd', turns: [] }))),
      loadCorpora: vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]),
      loadFields: vi.fn(async () => []),
      loadFacets: vi.fn(async () => []),
      loadAbout: vi.fn(async () => undefined),
      ask: script,
    };
    return api;
  };

  const done = (
    answer: Partial<Extract<StreamEvent, { type: 'done' }>['answer']>,
  ): StreamEvent => ({
    type: 'done',
    answer: {
      id: 'a',
      text: 'Svar [1].',
      sources: [],
      citations: [],
      noAnswer: false,
      taskId: 'task-1',
      ...answer,
    },
  });

  const layout = withSetting(fromTemplate('knowledge-assistant'), 'chat', 'refine', true).layout;

  const draw = (api: AssistantApi, now?: () => Date) =>
    render(
      <Assistant
        api={api}
        layout={layout}
        service="ka"
        tenant="digdir"
        threadInUrl
        {...(now ? { now } : {})}
      />,
    );

  const ask = async (question: string) => {
    const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy(),
    );
    fireEvent.change(field, { target: { value: question } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
    });
  };

  const answered = () =>
    waitFor(() => expect(document.querySelector('.uib-answer-text')).toBeTruthy());
  const noSourcesNote = /Svaret har ingen kilder/;

  describe('the answer states a reader can meet', () => {
    it('a decline genki flags as no_answer gets no «no sources» note and no refine chips', async () => {
      draw(
        fake(async function* () {
          yield { type: 'conversation', conversationId: 't-new' };
          yield done({ text: 'Kildene i Kudos dekker ikke dette.', noAnswer: true });
        }),
      );
      await ask('Hva koster kantina?');
      await answered();
      expect(screen.getByText('Kildene i Kudos dekker ikke dette.')).toBeTruthy();
      expect(screen.queryByText(noSourcesNote)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Kortere' })).toBeNull();
    });

    it('a decline genki does not flag yet still reads as an answer without sources', async () => {
      draw(
        fake(async function* () {
          yield { type: 'conversation', conversationId: 't-new' };
          yield done({ text: 'Kildene i Kudos dekker ikke dette.' });
        }),
      );
      await ask('Hva koster kantina?');
      await answered();
      expect(screen.getAllByText(noSourcesNote).length).toBeGreaterThan(0);
    });

    it('an answer with figures gets no refine chips, so a rewrite cannot drop its table', async () => {
      draw(
        fake(async function* () {
          yield { type: 'conversation', conversationId: 't-new' };
          yield done({
            text: 'Digdir hadde 1000 ansatte [1] (figur 1).',
            sources,
            figures: [figure],
          });
        }),
      );
      await ask('Hvor mange ansatte?');
      await screen.findByRole('figure', { name: 'Ansatte' });
      expect(screen.queryByRole('button', { name: 'Kortere' })).toBeNull();
    });

    it('an answer with sources and no figures keeps its refine chips, the type chip in the plural the profile gives', async () => {
      const api = fake(async function* () {
        yield { type: 'conversation', conversationId: 't-new' };
        yield done({ sources: [...sources, { ...sources[0], index: 3, documentId: '3' }] });
      });
      render(
        <Assistant
          api={api}
          layout={layout}
          service="ka"
          tenant="digdir"
          profile={{ corpora: { kudos: { typePlurals: { Årsrapport: 'Årsrapporter' } } } }}
        />,
      );
      await ask('Hva hindrer datadeling?');
      expect(await screen.findByRole('button', { name: 'Kortere' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Bare årsrapporter' })).toBeTruthy();
    });

    it('stopping during the check keeps the draft, says it was not checked, and marks the step stopped', async () => {
      draw(
        fake(async function* (params) {
          yield { type: 'conversation', conversationId: 't-new' };
          yield { type: 'step', step: { tool: 'generate_response' } };
          yield { type: 'text', text: 'Utkastet sier 1000 ansatte [1].' };
          yield { type: 'step', step: { stage: 'answer-written' } };
          yield { type: 'task', taskId: 'task-1' };
          await new Promise<void>((_, reject) => {
            const stop = () => reject(new DOMException('aborted', 'AbortError'));
            if (params.signal.aborted) stop();
            params.signal.addEventListener('abort', stop);
          });
        }),
      );
      await ask('Hvor mange ansatte?');
      await screen.findByText('Kontrollerer svaret mot kildene …');
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Avbryt genereringen' }));
      });
      expect(
        await screen.findByText('Du stoppet kontrollen, så svaret er ikke sjekket mot kildene.'),
      ).toBeTruthy();
      expect(document.querySelector('.uib-answer-text')?.textContent).toContain('1000 ansatte');
      expect(document.querySelector('.uib-approach-card')?.textContent).toContain('stoppet');
    });

    it('a run that fails marks the step it failed on as failed in Fremgangsmåte', async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      draw(
        fake(async function* () {
          yield { type: 'conversation', conversationId: 't-new' };
          yield { type: 'step', step: { tool: 'search' } };
          throw new Error('model_error');
        }),
      );
      await ask('Hva er nytt?');
      await waitFor(() =>
        expect(document.querySelector('.uib-approach-card')?.textContent).toContain('feilet'),
      );
      quiet.mockRestore();
    });

    it('a check skipped for time shows in Fremgangsmåte', async () => {
      draw(
        fake(async function* () {
          yield { type: 'conversation', conversationId: 't-new' };
          yield { type: 'step', step: { tool: 'generate_response' } };
          yield { type: 'step', step: { stage: 'time-budget', reason: 'finalize' } };
          yield done({ sources });
        }),
      );
      await ask('Hva er nytt?');
      await answered();
      expect(document.querySelector('.uib-approach-card')?.textContent).toContain(
        'Hoppet over kontrollen, tiden var ute',
      );
    });

    it('keeps fetching a reloaded question genki says is still running past the default deadline', async () => {
      const asked = Date.UTC(2026, 11, 9, 12);
      let reads = 0;
      const api = fake(
        async function* () {},
        async () => {
          reads += 1;
          return {
            title: 'Tråd',
            turns: [{ id: 'q', question: 'Lang analyse?', askedAt: asked, running: true }],
          };
        },
      );
      history.replaceState(null, '', '/?t=t-1');
      draw(api, () => new Date(asked + 20 * 60_000));
      expect(await screen.findByRole('button', { name: 'Hent på nytt' })).toBeTruthy();
      await waitFor(() => expect(reads).toBeGreaterThan(1), { timeout: 7_000 });
    }, 10_000);
  });

  describe('«Om deg» when genki does not answer', () => {
    const view = (): MemoryView => ({
      offers: { about: true, learn: true },
      about: { role: 'Rådgiver' },
      remember: true,
      memories: [],
    });
    const memoryApi = (over: Partial<MemoryApi> = {}): MemoryApi => ({
      load: vi.fn(async () => view()),
      saveAbout: vi.fn(async () => {}),
      setRemember: vi.fn(async () => {}),
      edit: vi.fn(async () => {}),
      forget: vi.fn(async () => {}),
      forgetAll: vi.fn(async () => {}),
      ...over,
    });

    it('says a rejected save was not saved, and keeps what the reader typed', async () => {
      const api = memoryApi({ saveAbout: vi.fn(async () => Promise.reject(new Error('500'))) });
      const { result } = renderHook(() => useUserMemory(api, 'ka'));
      await waitFor(() => expect(result.current).toBeDefined());
      act(() => result.current?.changeAbout({ role: 'Seniorrådgiver' }, 0));
      await waitFor(() => expect(result.current?.failed).toBe('save'));
      expect(result.current?.about.role).toBe('Seniorrådgiver');
    });

    it('keeps the last good view when a later load fails, and says so', async () => {
      const load = vi.fn(async () => view());
      const api = memoryApi({ load });
      const { result } = renderHook(() => useUserMemory(api, 'ka'));
      await waitFor(() => expect(result.current).toBeDefined());
      load.mockRejectedValueOnce(new Error('401'));
      await act(async () => {
        await result.current?.refresh();
      });
      expect(result.current?.about.role).toBe('Rådgiver');
      expect(result.current?.failed).toBe('load');
    });
  });
});
