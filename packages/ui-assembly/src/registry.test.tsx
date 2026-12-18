// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  blockCatalogue,
  fromTemplate,
  type AssistantLayout,
  type ModelRow,
  type PlacedBlock,
} from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { RefBlockPayload } from '@genai/contracts';
import type { AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';
import { blockRegistry, resolveBlock } from './registry.js';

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

const api: AssistantApi = {
  loadModels: vi.fn(async () => rows),
  loadThreads: vi.fn(async () => []),
  loadThread: vi.fn(async () => ({ title: '', turns: [] })),
  loadCorpora: vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]),
  loadFields: vi.fn(async () => [{ id: 'type', label: 'Dokumenttyper' }]),
  loadFacets: vi.fn(async () => []),
  loadAbout: vi.fn(async () => undefined),
  ask: async function* () {},
};

const draw = (layout: AssistantLayout, refBlocks?: Record<string, RefBlockPayload>) =>
  render(
    <Assistant
      api={api}
      layout={layout}
      refBlocks={refBlocks}
      service="ka"
      tenant="digdir"
      profile={{ assistantName: 'KA' }}
    />,
  );

const pinned = (layout: AssistantLayout): AssistantLayout => ({
  ...layout,
  zones: {
    primary: layout.zones.primary.map((p) => ({ ...p, ref: `991825827/${p.block}@1` })),
    main: layout.zones.main.map((p) => ({ ...p, ref: `991825827/${p.block}@1` })),
    secondary: layout.zones.secondary.map((p) => ({ ...p, ref: `991825827/${p.block}@1` })),
  },
});

const withEntry = (
  layout: AssistantLayout,
  zone: 'primary' | 'main' | 'secondary',
  entry: object,
) => ({
  ...layout,
  zones: { ...layout.zones, [zone]: [...layout.zones[zone], entry as PlacedBlock] },
});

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

describe('the block registry', () => {
  it('has a built-in block for every built catalogue block, and none for a planned one', () => {
    expect([...blockRegistry.keys()]).toEqual(
      blockCatalogue.filter((spec) => spec.status === 'built').map((spec) => spec.id),
    );
  });

  it('resolves an entry that pins a Block definition by ref to the built-in block it names', () => {
    expect(resolveBlock({ block: 'chat', ref: '991825827/chat@1' })).toMatchObject({
      kind: 'built-in',
      block: { id: 'chat' },
    });
  });

  it("resolves a host's own block without a ref to nothing, so it is not drawn, as before", () => {
    expect(resolveBlock({ block: 'x-ka-glossary' } as unknown as PlacedBlock)).toBeUndefined();
  });

  it.each(['knowledge-assistant', 'knowledge-assistant-next'] as const)(
    'draws the %s layout pinned by ref exactly as it draws it by id',
    async (template) => {
      const settled = async (layout: AssistantLayout) => {
        const { container, unmount } = draw(layout);
        await screen.findByRole('textbox', { name: /^(Spørsmål til KA|Still et spørsmål)$/ });
        await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull());
        await waitFor(() =>
          expect(
            container.querySelector('[style*="--genai-document-view-jumps-inset"]:empty'),
          ).toBeNull(),
        );
        const ids = new Map<string, string>();
        const html = container.innerHTML.replace(/_r_[0-9a-z]+_/g, (id) => {
          if (!ids.has(id)) ids.set(id, `id-${ids.size}`);
          return ids.get(id) ?? id;
        });
        unmount();
        return html;
      };
      const layout = fromTemplate(template).layout;

      expect(await settled(pinned(layout))).toBe(await settled(layout));
    },
  );

  it('draws a placeholder in the main column for a ref this host has no component for, and keeps Chat beside it', async () => {
    draw(
      withEntry(fromTemplate('knowledge-assistant').layout, 'main', {
        block: 'kart',
        ref: '991825827/kart@2',
      }),
    );

    const main = await screen.findByRole('main');
    expect(within(main).getByRole('heading', { name: 'Blokken kan ikke vises' })).toBeTruthy();
    expect(
      within(main).getByText('Denne verten har ingen innebygd blokk for 991825827/kart@2.'),
    ).toBeTruthy();
    expect(within(main).getByRole('textbox', { name: 'Spørsmål til KA' })).toBeTruthy();
  });

  it('draws a placeholder as a tool of the secondary panel for a ref this host has no component for', async () => {
    draw(
      withEntry(fromTemplate('chat-only').layout, 'secondary', {
        block: 'kart',
        ref: '991825827/kart@2',
      }),
    );

    const panel = await screen.findByRole('complementary', { hidden: true });
    expect(
      within(panel).getByText('Denne verten har ingen innebygd blokk for 991825827/kart@2.'),
    ).toBeTruthy();
  });

  it('draws a placeholder in the primary panel for a ref this host has no component for, also without one', async () => {
    draw(
      withEntry(fromTemplate('chat-only').layout, 'primary', {
        block: 'notes',
        ref: '991825827/notes@1',
      }),
    );

    const panel = await screen.findByRole('navigation', { hidden: true });
    expect(
      within(panel).getByText('Denne verten har ingen innebygd blokk for 991825827/notes@1.'),
    ).toBeTruthy();
  });

  it("draws a placeholder under the primary panel's blocks for a ref this host has no component for", async () => {
    draw(
      withEntry(fromTemplate('knowledge-assistant').layout, 'primary', {
        block: 'notes',
        ref: '991825827/notes@1',
      }),
    );

    const panel = await screen.findByRole('navigation', { hidden: true });
    expect(
      within(panel).getByText('Denne verten har ingen innebygd blokk for 991825827/notes@1.'),
    ).toBeTruthy();
    expect(within(panel).getAllByText('Filtrering').length).toBeGreaterThan(0);
  });
  const tenantBlock = (ref: string): RefBlockPayload => ({
    ref,
    tier: 'declarative',
    publisher: '999888777',
    title: { nb: 'Kilder fra etaten', en: 'Sources from the agency' },
    zones: ['main', 'secondary'],
    events: [],
    states: ['filled'],
    reads: ['sources.title'],
    template: { version: 1, root: { type: 'paragraph', text: { t: 'label' } } },
    texts: { nb: { label: 'Kilder fra etaten' } },
  });

  it('draws a ref the interface did not resolve as a placeholder', async () => {
    draw(
      withEntry(fromTemplate('knowledge-assistant').layout, 'main', {
        block: 'ref',
        ref: '999888777/kort@1',
      }),
    );

    const main = await screen.findByRole('main');
    expect(
      within(main).getByText('Denne verten har ingen innebygd blokk for 999888777/kort@1.'),
    ).toBeTruthy();
  });

  it('never draws a tenant block named like a built-in block as the built-in block', () => {
    const ref = '999888777/sources@1';
    const placed = { block: 'ref', ref } as unknown as PlacedBlock;

    expect(resolveBlock(placed, { [ref]: tenantBlock(ref) })).toMatchObject({ kind: 'ref' });
    expect(resolveBlock(placed)).toMatchObject({ kind: 'unavailable', ref });
  });

  it("puts an answer's ref blocks on a line of their own, apart from the answer's buttons", async () => {
    const ref = '999888777/kilder@1';
    const answered: AssistantApi = {
      ...api,
      loadThreads: vi.fn(async () => [
        { id: 't1', title: 'Klarspråk', updatedAt: 1, service: 'ka' },
      ]),
      loadThread: vi.fn(async () => ({
        title: 'Klarspråk',
        turns: [
          {
            id: 'm1',
            question: 'Hva er klarspråk?',
            askedAt: 1,
            answer: { text: 'Svar', status: 'complete' as const, sources: [], created: 2 },
          },
        ],
      })),
    };
    history.replaceState(null, '', '/?t=t1');
    render(
      <Assistant
        api={answered}
        layout={withEntry(fromTemplate('knowledge-assistant').layout, 'main', {
          block: 'ref',
          ref,
        })}
        refBlocks={{ [ref]: tenantBlock(ref) }}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        threadInUrl
      />,
    );

    const block = await screen.findByText('Kilder fra etaten');
    const line = block.closest('.uia-answer-blocks');
    expect(line).not.toBeNull();
    expect(within(line as HTMLElement).queryAllByRole('button')).toEqual([]);
    history.replaceState(null, '', '/');
  });

  it('draws a resolved ref block in the secondary panel as a tool titled by the block', async () => {
    const ref = '999888777/kilder@1';
    draw(withEntry(fromTemplate('chat-only').layout, 'secondary', { block: 'ref', ref }), {
      [ref]: tenantBlock(ref),
    });

    const panel = await screen.findByRole('complementary', { hidden: true });
    expect(within(panel).getAllByText('Kilder fra etaten').length).toBeGreaterThan(0);
  });

  it('draws a declarative ref block under each answer of a hosted assistant', async () => {
    const ref = '991825827/sporsmal-kort@1';
    const card: RefBlockPayload = {
      ref,
      tier: 'declarative',
      publisher: '991825827',
      title: { nb: 'Spørsmålskort' },
      zones: ['main'],
      events: ['ask'],
      states: ['filled'],
      reads: ['question.text'],
      texts: { nb: { label: 'Spørsmålet ditt:', again: 'Spør igjen' } },
      template: {
        version: 1,
        root: {
          type: 'card',
          children: [
            { type: 'paragraph', text: [{ t: 'label' }, ' ', { bind: 'question.text' }] },
            {
              type: 'button',
              text: { t: 'again' },
              event: { name: 'ask', question: { bind: 'question.text' } },
            },
          ],
        },
      },
    };
    const turn = (id: string, question: string) => ({
      id,
      question,
      askedAt: 1,
      answer: { text: `Svar på ${question}`, status: 'complete' as const, sources: [], created: 2 },
    });
    const asked: string[] = [];
    const hosted: AssistantApi = {
      ...api,
      loadThreads: vi.fn(async () => [
        { id: 't1', title: 'Klarspråk', updatedAt: 1, service: 'ka' },
      ]),
      loadThread: vi.fn(async () => ({
        title: 'Klarspråk',
        turns: [turn('m1', 'Hva er klarspråk?'), turn('m2', 'Hvem bestemmer?')],
      })),
      ask: (params) => {
        asked.push(params.question);
        return api.ask(params);
      },
    };
    history.replaceState(null, '', '/?t=t1');
    render(
      <Assistant
        api={hosted}
        layout={withEntry(fromTemplate('knowledge-assistant').layout, 'main', {
          block: 'ref',
          ref,
        })}
        refBlocks={{ [ref]: card }}
        service="ka"
        tenant="digdir"
        profile={{ assistantName: 'KA' }}
        threadInUrl
      />,
    );

    expect(await screen.findByText('Spørsmålet ditt: Hva er klarspråk?')).toBeTruthy();
    expect(screen.getByText('Spørsmålet ditt: Hvem bestemmer?')).toBeTruthy();
    screen.getAllByRole('button', { name: 'Spør igjen' })[0]?.click();
    await waitFor(() => expect(asked).toEqual(['Hva er klarspråk?']));
    history.replaceState(null, '', '/');
  });

  describe('the events of a declarative block hosted by the assistant', () => {
    const ref = '991825827/handlinger@1';
    const sourced = {
      ...api,
      loadFacets: vi.fn(async () => [
        {
          id: 'type',
          label: 'Dokumenttyper',
          options: [
            { value: 'Årsrapport', count: 3 },
            { value: 'Tildelingsbrev', count: 2 },
          ],
        },
      ]),
      loadThreads: vi.fn(async () => [
        { id: 't1', title: 'Klarspråk', updatedAt: 1, service: 'ka' },
      ]),
      loadThread: vi.fn(async () => ({
        title: 'Klarspråk',
        turns: [
          {
            id: 'm1',
            question: 'Hva er klarspråk?',
            askedAt: 1,
            answer: {
              text: 'Klarspråk er viktig [1][2].',
              status: 'complete' as const,
              sources: [
                {
                  index: 1,
                  title: 'Tildelingsbrev 2022',
                  documentId: '42',
                  excerpts: [{ chunkId: 'c1', text: 'Rapporteringen skjer hvert år.' }],
                },
                {
                  index: 2,
                  title: 'Årsrapport 2023',
                  documentId: '43',
                  excerpts: [{ chunkId: 'c2', text: 'Året var godt.' }],
                },
              ],
              created: 2,
            },
          },
        ],
      })),
    } satisfies AssistantApi;
    const button = (text: string, event: object) => ({ type: 'button', text, event });
    const block: RefBlockPayload = {
      ref,
      tier: 'declarative',
      publisher: '991825827',
      title: { nb: 'Handlinger' },
      zones: ['main'],
      events: ['set-filter', 'open-page', 'open-document'],
      states: ['filled'],
      reads: ['sources'],
      template: {
        version: 1,
        root: {
          type: 'card',
          children: [
            button('Bare årsrapporter', {
              name: 'set-filter',
              field: 'type',
              values: ['Årsrapport'],
            }),
            button('Om tjenesten', { name: 'open-page', page: 'om-tjenesten' }),
            {
              type: 'each',
              of: 'sources',
              as: 'source',
              children: [button('Åpne kilde', { name: 'open-document', source: 'source.index' })],
            },
          ],
        },
      },
    } as RefBlockPayload;

    const drawHosted = async () => {
      history.replaceState(null, '', '/?t=t1');
      render(
        <Assistant
          api={sourced}
          layout={withEntry(fromTemplate('knowledge-assistant-next').layout, 'main', {
            block: 'ref',
            ref,
          })}
          refBlocks={{ [ref]: block }}
          service="ka"
          tenant="digdir"
          profile={{ assistantName: 'KA' }}
          threadInUrl
        />,
      );
      return screen.findAllByRole('button', { name: 'Åpne kilde' });
    };

    it("a block's set-filter button selects that filter in the assistant", async () => {
      await drawHosted();
      const chosen = () =>
        screen
          .getAllByRole('checkbox', { name: /^Årsrapport/ })
          .map((box) => (box as HTMLInputElement).checked);
      await waitFor(() => expect(chosen()).toEqual([false]));

      fireEvent.click(screen.getByRole('button', { name: 'Bare årsrapporter' }));

      await waitFor(() => expect(chosen()).toEqual([true]));
    });

    it("a block's open-page button goes to that page", async () => {
      await drawHosted();
      const assign = vi.fn();
      vi.stubGlobal('location', { ...window.location, assign });
      onTestFinished(() => vi.unstubAllGlobals());

      fireEvent.click(screen.getByRole('button', { name: 'Om tjenesten' }));

      expect(assign).toHaveBeenCalledWith('/om-tjenesten');
    });

    it("a block's open-document button shows the source of that index in Kilder", async () => {
      const buttons = await drawHosted();

      fireEvent.click(buttons[1] as HTMLElement);

      const tab = await screen.findByRole('tab', { name: 'Kilder', hidden: true });
      await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
      // The answer cites it, so Kilder's list has it: the focus goes to its first row.
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('aria-label')).toBe(
          'Fotnote 2: Utdrag, Årsrapport 2023',
        ),
      );
    });

    it("a block's open-document button opens its own source, not the footnote of the same number", async () => {
      const buttons = await drawHosted();

      // Source 1 is footnote 1: an index taken as a footnote would show source 2 whole.
      fireEvent.click(buttons[0] as HTMLElement);

      await waitFor(() =>
        expect(document.activeElement?.getAttribute('aria-label')).toBe(
          'Fotnote 1: Utdrag, Tildelingsbrev 2022',
        ),
      );
      expect(document.querySelector('.uib-sources-ex-detail')).toBeNull();
    });
  });
});
