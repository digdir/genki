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
  fromTemplate,
  turnOn,
  withLook,
  type AssistantLayout,
  type ModelRow,
  type OwnDocument,
} from '@genai/ui-blocks';
import type { StreamEvent } from '@genai/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DocumentUploadError,
  type AskParams,
  type AssistantApi,
  type KeptDocumentsApi,
  type Turn,
} from './api.js';
import { Assistant } from './Assistant.js';
import { useAssistant } from './useAssistant.js';

// «Dine dokumenter» in the hosted assistant (#1171): genki's kept documents, wired to OwnDocuments.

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
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  history.replaceState(null, '', '/');
});
afterEach(cleanup);

const keptId = '6f1c2b1e-5d1a-4c55-9a3e-1b2c3d4e5f60';
const notat: OwnDocument = {
  id: keptId,
  name: 'Notat.pdf',
  type: 'PDF',
  size: 400_000,
  status: 'ready',
};

const row: ModelRow = {
  id: 'ka__default',
  _service: 'ka',
  _service_title: 'KA',
  _pickable: true,
  _chat: true,
  _documents: { accepts: ['application/pdf'], max_bytes: 10 * 1024 * 1024, max_count: 5 },
};

const fakes = ({ stored = [] as Turn[], rows = [notat] as OwnDocument[] } = {}) => {
  const asked: AskParams[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => [row]),
    loadThreads: vi.fn(async () =>
      stored.length ? [{ id: 't-1', title: 'Fristen', updatedAt: 1, service: 'ka' }] : [],
    ),
    loadThread: vi.fn(async () => ({ title: 'Fristen', turns: stored })),
    loadCorpora: vi.fn(async () => []),
    loadFields: vi.fn(async () => []),
    loadFacets: vi.fn(async () => []),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield {
        type: 'done',
        answer: {
          id: 'a1',
          text: 'Fristen er 1. mars.',
          sources: [],
          citations: [],
          noAnswer: false,
        },
      };
    },
  };
  let made = 0;
  const kept: KeptDocumentsApi = {
    maxBytes: 10 * 1024 * 1024,
    pollMs: 20,
    list: vi.fn(async () => rows),
    upload: vi.fn(async (file: File) => {
      made += 1;
      const added: OwnDocument = {
        id: `n${made}`,
        name: file.name,
        type: 'PDF',
        size: file.size,
        status: 'reading',
      };
      rows.unshift(added);
      return added;
    }),
    remove: vi.fn(async (id: string) => {
      const at = rows.findIndex((r) => r.id === id);
      if (at >= 0) rows.splice(at, 1);
    }),
  };
  return { api, kept, rows, asked };
};

/** A collection with a field to filter on, so the filter is drawn. */
const withFields = (given: ReturnType<typeof fakes>) => {
  given.api.loadModels = vi.fn(async () => [
    {
      ...row,
      _datasets: [
        {
          tenant: 'digdir',
          'dataset-config-key': 'kudos',
          filters: [{ field: 'type', kinds: ['multiselect'], 'value-type': 'string' }],
        },
      ],
    },
  ]);
  given.api.loadCorpora = vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]);
  given.api.loadFields = vi.fn(async () => [
    { id: 'type', label: 'Dokumenttyper', heading: 'Dokumenttype' },
  ]);
  given.api.loadFacets = vi.fn(async () => [
    {
      id: 'type',
      label: 'Dokumenttyper',
      heading: 'Dokumenttype',
      options: [{ value: 'Årsrapport', count: 3 }],
    },
  ]);
  return given;
};

/** The next look with its filter in the threads' card (dev-filter-panel). */
const withFilter = (): AssistantLayout => fromTemplate('knowledge-assistant-next').layout;
/** A service with threads and no filter at all. */
const withoutFilter = (): AssistantLayout =>
  withLook(turnOn(fromTemplate('chat-only'), 'threads'), 'next').layout;

const draw = (
  given: ReturnType<typeof fakes>,
  layout = withoutFilter(),
  options: { kept?: boolean; threadInUrl?: boolean } = {},
) =>
  render(
    <Assistant
      api={given.api}
      {...(options.kept === false ? {} : { keptDocuments: given.kept })}
      layout={layout}
      service="ka"
      tenant="digdir"
      // The field each document has one value in, which «Dokumentene som blir med» counts by.
      profile={{ assistantName: 'KA', corpora: { kudos: { typeField: 'type' } } }}
      threadInUrl={options.threadInUrl ?? false}
    />,
  );

const ownSection = async () =>
  (await screen.findByRole('heading', { name: 'Dine dokumenter' })).closest(
    'section',
  ) as HTMLElement;
const pickIn = (section: HTMLElement, ...files: File[]) =>
  fireEvent.change(section.querySelector('input[type="file"]') as HTMLInputElement, {
    target: { files },
  });
const pdf = (name: string) => new File(['%PDF-1.7'], name, { type: 'application/pdf' });
/** Asks a question with a file from the field, as a reader does. */
const sendWithFile = async (file: File) => {
  const field = await screen.findByRole('textbox', { name: 'Still et spørsmål' });
  await screen.findByRole('button', { name: 'Last opp dokumenter' });
  const composerPicker = [
    ...document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
  ].find((input) => !input.closest('.uib-documents-own')) as HTMLInputElement;
  fireEvent.change(composerPicker, { target: { files: [file] } });
  fireEvent.change(field, { target: { value: 'Når er fristen?' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

describe('«Dine dokumenter» in the hosted assistant', () => {
  it('«Dine dokumenter» is not shown when the service does not keep documents', async () => {
    const given = fakes();
    draw(given, withFilter(), { kept: false });
    await screen.findByRole('textbox', { name: 'Still et spørsmål' });
    expect(screen.queryByRole('heading', { name: 'Dine dokumenter' })).toBeNull();
    expect(given.kept.list).not.toHaveBeenCalled();
  });

  it('«Dine dokumenter» sits in the filter above «Dokumentene som blir med», and in the primary panel without a filter', async () => {
    draw(withFields(fakes()), withFilter());
    const inFilter = await ownSection();
    await waitFor(() => expect(document.querySelector('.uib-documents-scope')).toBeTruthy());
    const scope = document.querySelector('.uib-documents-scope') as HTMLElement;
    expect(scope.textContent).toContain('Dokumentene som blir med');
    expect(inFilter.closest('[aria-label="Filter for tråden"]')).toBeTruthy();
    expect(inFilter.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();

    draw(fakes(), withoutFilter());
    const inPanel = await ownSection();
    expect(inPanel.closest('.uib-filter')).toBeNull();
    expect(inPanel.closest('[data-zone="primary"], .uib-shell-primary, nav, aside')).toBeTruthy();
    expect(within(inPanel).getByText('Notat.pdf')).toBeTruthy();
  });

  it('a refused file shows why', async () => {
    const given = fakes({
      rows: [{ ...notat, id: 'r1', name: 'Hemmelig.pdf', status: 'failed', error: 'encrypted' }],
    });
    draw(given);
    const section = await ownSection();
    expect(await within(section).findByText('Hemmelig.pdf')).toBeTruthy();
    expect(within(section).getByText('Filen er beskyttet med passord.')).toBeTruthy();
  });

  it('a file being read is asked about again until it is ready or refused', async () => {
    const given = fakes({ rows: [{ ...notat, status: 'reading' }] });
    draw(given);
    const section = await ownSection();
    expect(await within(section).findByText('PDF · 400 kB · Leses')).toBeTruthy();
    given.rows.splice(0, 1, notat);
    expect(await within(section).findByText('PDF · 400 kB · Klar')).toBeTruthy();
    const asked = vi.mocked(given.kept.list).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(vi.mocked(given.kept.list).mock.calls.length).toBe(asked);
  });

  it('uploads a file to «Dine dokumenter» and shows it being read', async () => {
    const given = fakes({ rows: [] });
    draw(given);
    const section = await ownSection();
    const plan = pdf('Plan.pdf');
    pickIn(section, plan);
    await waitFor(() => expect(given.kept.upload).toHaveBeenCalledWith(plan));
    expect(await within(section).findByText(/Leses/)).toBeTruthy();
  });

  it('deleting a document asks first, and Avbryt keeps it', async () => {
    const given = fakes();
    draw(given);
    const section = await ownSection();
    fireEvent.click(await within(section).findByRole('button', { name: 'Fjern Notat.pdf' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Slette Notat.pdf?' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
    expect(given.kept.remove).not.toHaveBeenCalled();
    expect(within(section).getByText('Notat.pdf')).toBeTruthy();

    fireEvent.click(within(section).getByRole('button', { name: 'Fjern Notat.pdf' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Slett' }),
    );
    await waitFor(() => expect(given.kept.remove).toHaveBeenCalledWith(keptId));
    await waitFor(() => expect(within(section).queryByText('Notat.pdf')).toBeNull());
  });

  it('«Lagre i Dine dokumenter» keeps a chat file', async () => {
    const given = fakes({ rows: [] });
    draw(given);
    await ownSection();
    const rapport = pdf('Rapport.pdf');
    const field = await screen.findByRole('textbox', { name: 'Still et spørsmål' });
    await screen.findByRole('button', { name: 'Last opp dokumenter' });
    const composerPicker = [
      ...document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    ].find((input) => !input.closest('.uib-documents-own')) as HTMLInputElement;
    fireEvent.change(composerPicker, { target: { files: [rapport] } });
    fireEvent.change(field, { target: { value: 'Når er fristen?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
    });
    const save = await screen.findByRole('button', {
      name: 'Lagre i Dine dokumenter: Rapport.pdf',
    });
    fireEvent.click(save);
    await waitFor(() => expect(given.kept.upload).toHaveBeenCalledWith(rapport));
    expect(await screen.findByText('Lagret i Dine dokumenter')).toBeTruthy();
    expect(within(await ownSection()).getByText('Rapport.pdf')).toBeTruthy();
  });

  it('a chat file reads «Lagret» only once genki has it', async () => {
    const given = fakes({ rows: [] });
    let accept: (row: OwnDocument) => void = () => {};
    given.kept.upload = vi.fn(
      (file: File) =>
        new Promise<OwnDocument>((resolve) => {
          accept = (row) => {
            given.rows.unshift(row);
            resolve(row);
          };
          void file;
        }),
    );
    draw(given);
    await ownSection();
    await sendWithFile(pdf('Rapport.pdf'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Lagre i Dine dokumenter: Rapport.pdf' }),
    );
    await waitFor(() => expect(given.kept.upload).toHaveBeenCalled());
    // On its way: no «Lagret» yet, and no second button to send it twice.
    expect(screen.queryByText('Lagret i Dine dokumenter')).toBeNull();
    expect(screen.queryByRole('button', { name: /Lagre i Dine dokumenter/ })).toBeNull();
    await act(async () => {
      accept({ ...notat, id: 'n1', name: 'Rapport.pdf', status: 'reading' });
    });
    expect(await screen.findByText('Lagret i Dine dokumenter')).toBeTruthy();
  });

  it('a chat file the intake refused is not offered again', async () => {
    const given = fakes({ rows: [] });
    given.kept.upload = vi.fn(async () => {
      throw new DocumentUploadError('encrypted');
    });
    draw(given);
    const section = await ownSection();
    await sendWithFile(pdf('Rapport.pdf'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Lagre i Dine dokumenter: Rapport.pdf' }),
    );
    expect(await within(section).findByText('Filen er beskyttet med passord.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lagre i Dine dokumenter/ })).toBeNull();
    expect(screen.queryByText('Lagret i Dine dokumenter')).toBeNull();
  });

  it('a chat file is offered for saving only in the thread it was sent in', async () => {
    const stored: Turn[] = [
      {
        id: 'turn-1',
        question: 'Hva står i rapporten?',
        askedAt: 1,
        attachments: ['Rapport.pdf'],
        answer: { text: 'Fristen er 1. mars.', status: 'complete', created: 1 },
      },
    ];
    const given = fakes({ stored, rows: [] });
    given.api.loadThread = vi.fn(async (id: string) => ({
      title: 'Fristen',
      turns: id === 't-1' ? stored : [],
    }));
    draw(given);
    await ownSection();
    await sendWithFile(pdf('Rapport.pdf'));
    expect(
      await screen.findByRole('button', { name: 'Lagre i Dine dokumenter: Rapport.pdf' }),
    ).toBeTruthy();
    // Another thread, with a file of the same name that this visit never held.
    fireEvent.click(await screen.findByRole('link', { name: /Fristen/ }));
    expect(await screen.findByText('Hva står i rapporten?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lagre i Dine dokumenter/ })).toBeNull();
  });

  it('a chat file whose name is in «Dine dokumenter» reads «Lagret» and has no button, also after a reload', async () => {
    const stored: Turn[] = [
      {
        id: 'turn-1',
        question: 'Hva står i notatet?',
        askedAt: 1,
        attachments: ['Notat.pdf', 'Annet.pdf'],
        answer: { text: 'Fristen er 1. mars.', status: 'complete', created: 1 },
      },
    ];
    history.replaceState(null, '', '/?t=t-1');
    draw(fakes({ stored }), withoutFilter(), { threadInUrl: true });
    expect(await screen.findByText('Lagret i Dine dokumenter')).toBeTruthy();
    // After a reload the page holds no file to send again: the other name has no button either.
    expect(screen.queryByRole('button', { name: /Lagre i Dine dokumenter/ })).toBeNull();
  });

  it('a cited own document is named by its cleaned file name, and «Eget dokument» when the page does not know it', async () => {
    const source = (id: string) => ({
      title: 'Eget dokument',
      documentId: `@kept::${id}`,
      excerpts: [{ chunkId: `${id}#0`, text: 'Fristen er 1. mars.', page: 12 }],
    });
    const stored: Turn[] = [
      {
        id: 'turn-1',
        question: 'Når er fristen?',
        askedAt: 1,
        answer: {
          text: 'Fristen er 1. mars [1][2].',
          status: 'complete',
          created: 1,
          sources: [source(keptId), source('ukjent-dokument')],
        },
      },
    ];
    history.replaceState(null, '', '/?t=t-1');
    draw(withFields(fakes({ stored })), withFilter(), { threadInUrl: true });
    await ownSection();
    // Every text on the page but «Dine dokumenter»'s own list.
    const cited = () =>
      [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((e) => e.children.length === 0 && !e.closest('.uib-documents-own'))
        .map((e) => e.textContent ?? '')
        .join(' | ');
    await waitFor(() => expect(cited()).toContain('Notat'));
    expect(cited()).not.toContain('Notat.pdf');
    expect(cited()).toContain('Eget dokument');
  });

  it('names a cited own document by its file name in every answer of the thread Kilder lists, not only the shown one', async () => {
    const turn = (id: string, at: number, cites: boolean): Turn => ({
      id,
      question: `Spørsmål ${id}`,
      askedAt: at,
      answer: {
        text: cites ? 'Fristen er 1. mars [1].' : 'Ingenting nytt.',
        status: 'complete',
        created: at + 1,
        sources: cites
          ? [
              {
                title: 'Eget dokument',
                documentId: `@kept::${keptId}`,
                excerpts: [{ chunkId: `${keptId}#0`, text: 'Fristen er 1. mars.' }],
              },
            ]
          : [],
      },
    });
    const given = fakes({ stored: [turn('turn-1', 1, true), turn('turn-2', 3, false)] });
    // Made once: the hook reads a new api or layout as a new setup.
    const options = {
      api: given.api,
      keptDocuments: given.kept,
      layout: withFilter(),
      service: 'ka',
      tenant: 'digdir',
      openThread: 't-1',
    };
    const { result } = renderHook(() => useAssistant(options));
    await waitFor(() => expect(result.current.thread[0]?.sources?.[0]?.title).toBe('Notat'));
  });
});
