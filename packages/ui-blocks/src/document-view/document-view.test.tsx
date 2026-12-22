// @vitest-environment jsdom
import { catalogueProblems } from '@genai/i18n';
import { InLocale } from '@genai/i18n/react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en, nb } from './i18n.js';
import { propsMissingFromPage } from '../docs-props.test-utils.js';
import type { SourceCitation } from '../sources/pairing.js';
import { Sources } from '../sources/Sources.js';
import type { SourceDocument } from '../sources/types.js';
import { DocumentView, type DocumentViewProps } from './DocumentView.js';

document.getAnimations ??= () => [];
afterEach(cleanup);

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

// The service sends the cited chunk first, then the document's other retrieved chunks.
const report: SourceDocument = {
  index: 1,
  title: 'Årsrapport Nasjonal kommunikasjonsmyndighet 2021',
  url: 'https://kudos.dfo.no/dokument/2021',
  documentId: 'kudos::2021',
  publishedAt: '2022-03-01',
  excerpts: [
    {
      chunkId: 'kudos::2021-9',
      text: 'Ledelsen vurderer måloppnåelsen som **god**.',
      position: 9,
    },
    {
      chunkId: 'kudos::2021-2',
      text: 'Nkoms totale utgiftsbevilgning for 2021 var på 594,2 mill. kroner.',
      heading: 'Del III › Ressursbruk',
      page: 12,
      url: 'https://kudos.dfo.no/dokument/2021#page=12',
      position: 2,
    },
    {
      chunkId: 'kudos::2021-3',
      text: 'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.',
      heading: 'Internkontroll',
      position: 3,
    },
  ],
};

const memo: SourceDocument = {
  index: 2,
  title: 'Internt notat',
  documentId: 'attached:abc',
  excerpts: [{ chunkId: 'attached:abc:0', text: 'Notatet beskriver rutinen.' }],
};

const cite = (...chunks: string[]): SourceCitation[] => chunks.map((chunkId) => ({ chunkId }));

const draw = (props: Partial<DocumentViewProps> = {}) =>
  render(
    <DocumentView
      sources={[report, memo]}
      target={{ documentId: 'kudos::2021' }}
      corpus="Kudos"
      {...props}
    />,
  );

const passages = () => [...document.querySelectorAll<HTMLElement>('.uib-document-view-passage')];
const passageOf = (text: RegExp) => {
  const found = passages().find((p) => text.test(p.textContent ?? ''));
  if (!found) throw new Error(`no excerpt with ${text}`);
  return found;
};
const marked = () => passages().filter((p) => p.dataset.current === 'true');
const nameOf = (part: Element | null | undefined) => part?.getAttribute('aria-labelledby');
const quoteOf = (exact: string) => ({ exact, prefix: '', suffix: '' });
// Each marked word run, with the excerpt it is in.
const citedWords = () =>
  [...document.querySelectorAll('mark.uib-document-view-cited')].map(
    (mark) => `${nameOf(mark.closest('.uib-document-view-passage'))}: ${mark.textContent}`,
  );
// Each «Valgt utdrag» note, with the excerpt it is in; the excerpt is described by it.
const selectedNotes = () =>
  [...document.querySelectorAll<HTMLElement>('.uib-document-view-selected')].map((note) => {
    const part = note.closest<HTMLElement>('.uib-document-view-passage');
    expect(part?.getAttribute('aria-describedby')).toBe(note.id);
    return `${nameOf(part)}: ${note.textContent}`;
  });

describe('the cited excerpt', () => {
  it('says in words, not by colour alone, which excerpt the reader came to', async () => {
    draw({ target: { chunkId: 'kudos::2021-2' }, citations: cite('kudos::2021-2') });
    await frame();
    const part = passageOf(/594,2/);
    expect(marked()).toEqual([part]);
    expect(selectedNotes()).toEqual([`${nameOf(part)}: Valgt utdrag`]);
  });

  it('marks the words the footnote rests on inside the targeted excerpt, and says they are marked', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3', quote: quoteOf('veilederne fra DFØ') },
      citations: cite('kudos::2021-3'),
    });
    await frame();
    const part = passageOf(/internkontroll/);
    expect(citedWords()).toEqual([`${nameOf(part)}: veilederne fra DFØ`]);
    expect(selectedNotes()).toEqual([
      `${nameOf(part)}: Valgt utdrag. Ordene svaret viser til, er markert.`,
    ]);
  });

  it('marks no words in excerpts the footnote does not target, though they hold them too', async () => {
    const twice: SourceDocument = {
      index: 1,
      title: 'Tildelingsbrev',
      documentId: 'kudos::brev',
      excerpts: [
        { chunkId: 'kudos::brev-1', text: 'Målet er bedre tjenester i 2021.', position: 1 },
        { chunkId: 'kudos::brev-2', text: 'Rapporten for bedre tjenester kommer.', position: 2 },
      ],
    };
    render(
      <DocumentView
        sources={[twice]}
        target={{ chunkId: 'kudos::brev-2', quote: quoteOf('bedre tjenester') }}
        citations={cite('kudos::brev-2', 'kudos::brev-1')}
      />,
    );
    await frame();
    const part = passageOf(/Rapporten/);
    expect(citedWords()).toEqual([`${nameOf(part)}: bedre tjenester`]);
    expect(passageOf(/Målet/).querySelector('mark')).toBeNull();
    expect(passageOf(/Målet/).dataset.current).toBeUndefined();
  });

  it('marks the words its footnote rests on when the reader comes from Kilder, which names only the excerpt', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3' },
      citations: [{ chunkId: 'kudos::2021-3', quote: quoteOf('veilederne fra DFØ') }],
    });
    await frame();
    expect(citedWords()).toEqual([`${nameOf(passageOf(/internkontroll/))}: veilederne fra DFØ`]);
  });

  it('keeps the excerpt mark, and marks no words, when the quote is not in the excerpt', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3', quote: quoteOf('står ikke i utdraget') },
      citations: cite('kudos::2021-3'),
    });
    await frame();
    expect(marked()).toEqual([passageOf(/internkontroll/)]);
    expect(citedWords()).toEqual([]);
    expect(selectedNotes()).toEqual([`${nameOf(passageOf(/internkontroll/))}: Valgt utdrag`]);
  });

  it('moves both marks to the next footnote’s excerpt, and leaves none behind', async () => {
    const citations = cite('kudos::2021-3', 'kudos::2021-2');
    const { rerender } = render(
      <DocumentView
        sources={[report]}
        target={{ chunkId: 'kudos::2021-3', quote: quoteOf('internkontroll') }}
        citations={citations}
      />,
    );
    await frame();
    rerender(
      <DocumentView
        sources={[report]}
        target={{ chunkId: 'kudos::2021-2', quote: quoteOf('594,2 mill. kroner') }}
        citations={citations}
      />,
    );
    await frame();
    const part = passageOf(/594,2/);
    expect(marked()).toEqual([part]);
    expect(citedWords()).toEqual([`${nameOf(part)}: 594,2 mill. kroner`]);
    expect(selectedNotes()).toEqual([
      `${nameOf(part)}: Valgt utdrag. Ordene svaret viser til, er markert.`,
    ]);
  });

  it('says it in English too', async () => {
    render(
      <InLocale locale="en">
        <DocumentView
          sources={[report]}
          target={{ chunkId: 'kudos::2021-3', quote: quoteOf('veilederne fra DFØ') }}
        />
      </InLocale>,
    );
    await frame();
    expect(document.querySelector('.uib-document-view-selected')?.textContent).toBe(
      'Selected excerpt. The words the answer points to are marked.',
    );
  });
});

describe('the document view', () => {
  it('shows the document the target names, under «Dokumentvisning» one level up', () => {
    draw();
    expect(screen.getByRole('heading', { level: 2, name: 'Dokumentvisning' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: report.title })).toBeTruthy();
    expect(screen.queryByText(memo.title)).toBeNull();
    cleanup();
    draw({ target: { chunkId: 'attached:abc:0' } });
    expect(screen.getByRole('heading', { level: 3, name: memo.title })).toBeTruthy();
  });

  it('reads the excerpts in the document’s own order, by position, not the service’s', () => {
    draw();
    expect(passages().map((p) => p.querySelector('.uib-document-view-quote')?.textContent)).toEqual(
      [
        'Nkoms totale utgiftsbevilgning for 2021 var på 594,2 mill. kroner.',
        'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.',
        'Ledelsen vurderer måloppnåelsen som god.',
      ],
    );
  });

  it('says what it shows: the retrieved excerpts, and that the rest of the document is not here', () => {
    draw();
    expect(
      screen.getByText(
        'Her er de 3 utdragene som ble hentet fra dokumentet, i den rekkefølgen de står der. Resten av dokumentet er ikke med her.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/All tekst er sitater fra dokumentet/)).toBeTruthy();
  });

  it('marks where text is left out, from the positions, and claims nothing without them', () => {
    draw();
    const gaps = [...document.querySelectorAll('.uib-document-view-gap')];
    // Before part 2 (the document starts at 0), and between parts 3 and 9; 2 and 3 run on.
    expect(gaps).toHaveLength(2);
    expect(gaps.every((gap) => gap.textContent?.includes('Tekst som ikke er med'))).toBe(true);
    cleanup();
    const unordered = { ...report, excerpts: report.excerpts.map(({ position: _, ...e }) => e) };
    draw({ sources: [unordered] });
    expect(document.querySelectorAll('.uib-document-view-gap')).toHaveLength(0);
    expect(
      screen.getByText(/^Her er de 3 utdragene som ble hentet fra dokumentet\. Resten/),
    ).toBeTruthy();
  });

  it('cleans each excerpt as Sources does, and shows its section and page', () => {
    draw();
    const part = passageOf(/594,2/);
    expect(within(part).getByRole('heading', { name: 'Ressursbruk' })).toBeTruthy();
    expect(part.textContent).toContain('Del III › Ressursbruk');
    expect(part.textContent).toContain('side 12');
    expect(passageOf(/måloppnåelsen/).textContent).not.toContain('**');
  });
});

describe('a table in a document excerpt', () => {
  it('sits in a box named «Tabell fra {title}» that scrolls sideways', () => {
    const table: SourceDocument = {
      ...report,
      excerpts: [{ chunkId: 'kudos::2021-9', text: '| Lønn | 640 120 | 671 004 |', position: 9 }],
    };
    draw({ sources: [table] });
    const box = screen.getByRole('group', { name: `Tabell fra ${report.title}` });
    expect(box.classList.contains('uib-markdown-table-scroll')).toBe(true);
    expect(within(box).getByRole('table')).toBeTruthy();
  });

  it('names each of two tables in one excerpt by its number', () => {
    const tables: SourceDocument = {
      ...report,
      excerpts: [
        { chunkId: 'kudos::2021-9', text: '| a | 1 |\n\nTekst.\n\n| b | 2 |', position: 9 },
      ],
    };
    draw({ sources: [tables] });
    expect(screen.getByRole('group', { name: `Tabell 1 av 2 fra ${report.title}` })).toBeTruthy();
    expect(screen.getByRole('group', { name: `Tabell 2 av 2 fra ${report.title}` })).toBeTruthy();
  });
});

describe('the excerpt the reader came for', () => {
  it('is marked, scrolled to the top and focused, and Escape goes back', async () => {
    const scrolled: Element[] = [];
    const scroll = vi.fn(function (this: Element, options?: ScrollIntoViewOptions) {
      if (options?.block === 'start') scrolled.push(this);
    });
    Element.prototype.scrollIntoView = scroll;
    const onReturn = vi.fn();
    draw({ target: { chunkId: 'kudos::2021-3' }, citations: cite('kudos::2021-3'), onReturn });
    await frame();
    const part = passageOf(/internkontroll/);
    expect(marked()).toEqual([part]);
    expect(scrolled).toEqual([part]);
    expect(document.activeElement).toBe(part);
    fireEvent.keyDown(part, { key: 'Escape' });
    expect(onReturn).toHaveBeenCalledOnce();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('never marks a passage of the next document by the last one’s place, not even for a render', async () => {
    const other: SourceDocument = {
      title: 'Tildelingsbrev 2022',
      documentId: 'kudos::2022',
      excerpts: [
        { chunkId: 'kudos::2022-1', text: 'Første del av brevet.', position: 1 },
        { chunkId: 'kudos::2022-4', text: 'Andre del av brevet.', position: 4 },
        { chunkId: 'kudos::2022-7', text: 'Tredje del av brevet.', position: 7 },
      ],
    };
    const { rerender, container } = render(
      <DocumentView sources={[report, other]} target={{ chunkId: 'kudos::2021-3' }} />,
    );
    await frame();
    const records: MutationRecord[] = [];
    const changes = new MutationObserver((list) => records.push(...list));
    changes.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-current'],
      attributeOldValue: true,
    });
    rerender(<DocumentView sources={[report, other]} target={{ chunkId: 'kudos::2022-7' }} />);
    await frame();
    records.push(...changes.takeRecords());
    const unmarked = records
      .filter((r) => r.attributeName === 'data-current' && r.oldValue === 'true')
      .map((r) => r.target.textContent);
    changes.disconnect();
    // Only the old document's mark went away; no passage of the new one had it and lost it.
    expect(unmarked.filter((text) => text?.includes('brevet'))).toEqual([]);
    expect(marked()).toEqual([passageOf(/Tredje del/)]);
  });

  it('is none when the target names only the document, which lands on the title', async () => {
    draw({ onReturn: () => {} });
    await frame();
    expect(marked()).toEqual([]);
    expect(document.activeElement?.textContent).toBe(report.title);
    expect(screen.getByRole('button', { name: /Tilbake til svaret/ })).toBeTruthy();
  });

  it('is followed once per target, so new sources with the target still held move no focus', async () => {
    const target = { chunkId: 'kudos::2021-3' };
    const { rerender } = render(<DocumentView sources={[report]} target={target} />);
    await frame();
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    rerender(<DocumentView sources={[{ ...report }]} target={target} />);
    await frame();
    expect(document.activeElement).toBe(outside);
    rerender(<DocumentView sources={[{ ...report }]} target={{ chunkId: 'kudos::2021-2' }} />);
    await frame();
    expect(document.activeElement).toBe(passageOf(/594,2/));
    outside.remove();
  });

  it('goes back on Escape anywhere on the document, but not from the question field', () => {
    const onReturn = vi.fn();
    draw({ onReturn, onAsk: () => {}, citations: cite('kudos::2021-2') });
    fireEvent.keyDown(screen.getByRole('button', { name: /^Utdrag 1/ }), { key: 'Escape' });
    expect(onReturn).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onReturn).toHaveBeenCalledOnce();
  });

  it('says «Tilbake til kildene» when the reader came from Sources', () => {
    const onReturn = vi.fn();
    draw({ onReturn, returnTo: 'sources' });
    fireEvent.click(screen.getByRole('button', { name: /Tilbake til kildene/ }));
    expect(onReturn).toHaveBeenCalledOnce();
  });
});

describe('«Utdrag i svaret»: jumping straight to a cited excerpt', () => {
  const jumps = () => screen.queryByRole('group', { name: 'Utdrag i svaret:' });
  const chips = () =>
    within(jumps() as HTMLElement)
      .getAllByRole('button')
      .map((chip) => chip.getAttribute('aria-label'));

  it('has one chip per cited excerpt, by its «Utdrag N» number, and none for what nothing cites', () => {
    draw({ citations: cite('kudos::2021-3', 'kudos::2021-2', 'kudos::2021-3') });
    expect(chips()).toEqual(['Utdrag 1', 'Utdrag 2, side 12']);
    expect(screen.getByRole('heading', { name: 'Utdrag 1: Internkontroll' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Utdrag 2: Ressursbruk' })).toBeTruthy();
    // «måloppnåelsen» is cited by nothing: reached by scrolling, in the document's order.
    expect(passageOf(/måloppnåelsen/).textContent).toContain('Ikke vist til i svaret');
  });

  it('jumps straight to the excerpt, marks it and lands focus on it, named by its title', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3' },
      citations: cite('kudos::2021-3', 'kudos::2021-2'),
    });
    await frame();
    const chip = within(jumps() as HTMLElement).getByRole('button', { name: /^Utdrag 2/ });
    fireEvent.click(chip);
    await frame();
    const part = passageOf(/594,2/);
    expect(marked()).toEqual([part]);
    expect(chip.getAttribute('aria-current')).toBe('true');
    expect(document.activeElement).toBe(part);
    expect(screen.getByRole('group', { name: 'Utdrag 2: Ressursbruk' })).toBe(part);
  });

  it('says the page on a chip only when the excerpt has one, and never makes one up', () => {
    draw({ citations: cite('kudos::2021-3', 'kudos::2021-2') });
    const [first, second] = within(jumps() as HTMLElement).getAllByRole('button');
    expect(first?.textContent).toBe('1');
    expect(second?.textContent).toBe('2s. 12');
  });

  it('marks, in a chip’s excerpt, the words its own footnote rests on, not the followed footnote’s', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3', quote: quoteOf('2021') },
      citations: [
        { chunkId: 'kudos::2021-3', quote: quoteOf('2021') },
        { chunkId: 'kudos::2021-2', quote: quoteOf('594,2 mill. kroner') },
      ],
    });
    await frame();
    fireEvent.click(within(jumps() as HTMLElement).getByRole('button', { name: /^Utdrag 2/ }));
    await frame();
    const part = passageOf(/594,2/);
    expect(marked()).toEqual([part]);
    expect(citedWords()).toEqual([`${nameOf(part)}: 594,2 mill. kroner`]);
  });

  it('marks no words in a chip’s excerpt whose footnote has none, though it holds the followed footnote’s words', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3', quote: quoteOf('2021') },
      citations: cite('kudos::2021-3', 'kudos::2021-2'),
    });
    await frame();
    fireEvent.click(within(jumps() as HTMLElement).getByRole('button', { name: /^Utdrag 2/ }));
    await frame();
    expect(marked()).toEqual([passageOf(/594,2/)]);
    expect(citedWords()).toEqual([]);
    expect(selectedNotes()).toEqual([`${nameOf(passageOf(/594,2/))}: Valgt utdrag`]);
  });

  it('keeps the followed footnote’s words marked when its own excerpt’s chip is pressed', async () => {
    draw({
      target: { chunkId: 'kudos::2021-3', quote: quoteOf('veilederne fra DFØ') },
      citations: cite('kudos::2021-3', 'kudos::2021-2'),
    });
    await frame();
    fireEvent.click(within(jumps() as HTMLElement).getByRole('button', { name: /^Utdrag 1/ }));
    await frame();
    expect(citedWords()).toEqual([`${nameOf(passageOf(/internkontroll/))}: veilederne fra DFØ`]);
  });

  it('opens a cited excerpt in another of the answer’s documents, and says which document', async () => {
    draw({
      target: { chunkId: 'kudos::2021-2' },
      citations: cite('attached:abc:0', 'kudos::2021-2'),
    });
    await frame();
    fireEvent.click(screen.getByRole('button', { name: 'Utdrag 1, i Internt notat' }));
    await frame();
    expect(screen.getByRole('heading', { level: 3, name: memo.title })).toBeTruthy();
    expect(document.activeElement).toBe(passageOf(/rutinen/));
    expect(document.querySelector('output')?.textContent).toBe('Viser dokumentet Internt notat.');
    expect(screen.getByRole('button', { name: 'Utdrag 1' }).getAttribute('aria-current')).toBe(
      'true',
    );
  });

  it('leads a run of chips into another document with its name in sight, and a run back into this one too, without reading either twice', () => {
    draw({
      target: { chunkId: 'kudos::2021-2' },
      citations: cite('attached:abc:0', 'kudos::2021-2'),
    });
    const row = jumps() as HTMLElement;
    expect(row.textContent).toBe('Utdrag i svaret:i Internt notat:1i dette dokumentet:2s. 12');
    for (const lead of row.querySelectorAll('.uib-document-view-jump-doc'))
      expect(lead.getAttribute('aria-hidden')).toBe('true');
    // The names say where each chip goes, and the one into another document has it on hover too.
    expect(chips()).toEqual(['Utdrag 1, i Internt notat', 'Utdrag 2, side 12']);
    expect(within(row).getByRole('button', { name: /^Utdrag 1/ }).title).toBe(
      'Utdrag 1, i Internt notat',
    );
  });

  it('leads no chip when every cited excerpt is in the document open', () => {
    draw({ citations: cite('kudos::2021-3', 'kudos::2021-2') });
    expect((jumps() as HTMLElement).querySelector('.uib-document-view-jump-doc')).toBeNull();
  });

  it('lets a new target from the host win over an excerpt the reader jumped to', async () => {
    const citations = cite('attached:abc:0', 'kudos::2021-2');
    const { rerender } = render(
      <DocumentView
        sources={[report, memo]}
        target={{ chunkId: 'kudos::2021-2' }}
        citations={citations}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Utdrag 1, i Internt notat' }));
    expect(screen.getByRole('heading', { level: 3, name: memo.title })).toBeTruthy();
    rerender(
      <DocumentView
        sources={[report, memo]}
        target={{ chunkId: 'kudos::2021-3' }}
        citations={citations}
      />,
    );
    await frame();
    expect(screen.getByRole('heading', { level: 3, name: report.title })).toBeTruthy();
    expect(marked()).toEqual([passageOf(/internkontroll/)]);
  });

  it('draws no chips, no stepper and no count when the footnotes name only documents', async () => {
    draw({ target: { chunkId: 'kudos::2021-3' }, citations: [{ index: 1 }] });
    await frame();
    expect(jumps()).toBeNull();
    expect(screen.queryByRole('button', { name: /Neste|Forrige/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d av \d/);
    // It opens at the passage the reader came from, and marks it.
    expect(marked()).toEqual([passageOf(/internkontroll/)]);
    expect(document.activeElement).toBe(passageOf(/internkontroll/));
  });

  it('stops an excerpt landed on under the row, measured before the scroll, however tall the row is drawn', async () => {
    const observers: (() => void)[] = [];
    // A resize is reported a frame after the landing's scroll, or never.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: () => void) {
          observers.push(() => this.report());
        }
        observe() {}
        disconnect() {}
      },
    );
    const height = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 76 } as DOMRect);
    const room = () =>
      screen
        .getByRole('region', { name: 'Dokumentvisning' })
        .style.getPropertyValue('--_scroll-room');
    let atScroll = '';
    Element.prototype.scrollIntoView = () => {
      atScroll = room();
    };
    draw({
      target: { chunkId: 'kudos::2021-2' },
      citations: cite('kudos::2021-3', 'kudos::2021-2'),
    });
    await frame();
    expect(atScroll).toBe('calc(76px + var(--ds-size-2))');
    // Two lines of chips at a narrow width: the room follows.
    height.mockReturnValue({ height: 120 } as DOMRect);
    act(() => observers.forEach((report) => report()));
    expect(room()).toBe('calc(120px + var(--ds-size-2))');
    height.mockRestore();
    vi.unstubAllGlobals();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
});

describe('numbers and links back, as in Sources', () => {
  it('numbers only cited excerpts «Utdrag N», by the whole answer’s footnotes', () => {
    // Footnote 1 cites the memo, so this document's first cited excerpt is «Utdrag 2».
    draw({ citations: cite('attached:abc:0', 'kudos::2021-9', 'kudos::2021-2') });
    expect(screen.getByRole('heading', { name: 'Utdrag 2' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Utdrag 3: Ressursbruk' })).toBeTruthy();
    const uncited = passageOf(/internkontroll/);
    expect(within(uncited).getByRole('heading').textContent).toBe('Internkontroll');
    expect(uncited.textContent).toContain('Ikke vist til i svaret');
  });

  it('puts every link back beside the cited excerpt’s title, and none on an uncited one', () => {
    const onShowUse = vi.fn();
    draw({ citations: cite('kudos::2021-2', 'kudos::2021-2'), onShowUse });
    const cited = passageOf(/594,2/);
    const links = within(cited).getAllByRole('link', { name: /fotnote/ });
    expect(links.map((l) => l.getAttribute('aria-label'))).toEqual([
      '1: fotnote 1, første sted i svaret',
      '2: fotnote 1, andre sted i svaret',
    ]);
    fireEvent.click(links[1] as HTMLElement);
    expect(onShowUse).toHaveBeenCalledWith(1, {
      source: report,
      excerpt: expect.objectContaining({ chunkId: 'kudos::2021-2' }),
    });
    expect(within(passageOf(/internkontroll/)).queryByRole('link')).toBeNull();
  });

  it('labels nothing uncited when no footnote in the answer pairs', () => {
    for (const citations of [[], cite('kudos::gone-1')]) {
      const { unmount } = draw({ citations });
      expect(document.body.textContent).not.toMatch(/Utdrag \d|Ikke vist til i svaret/);
      unmount();
    }
  });

  it('numbers nothing and links nothing back when the footnotes name only documents', () => {
    draw({ citations: [{ index: 1 }], onShowUse: () => {} });
    expect(document.body.textContent).not.toMatch(/Utdrag \d|Ikke vist til i svaret/);
    expect(screen.queryByRole('link', { name: /fotnote/ })).toBeNull();
  });
});

describe('asking about the document', () => {
  it('hands the question to the host with the document and the excerpt the reader stands on', async () => {
    const onAsk = vi.fn();
    draw({ target: { chunkId: 'kudos::2021-3' }, onAsk });
    await frame();
    const field = screen.getByRole('textbox', { name: 'Spør om dette dokumentet' });
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.change(field, { target: { value: '  Hva sier rapporten om DFØ?  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Spør' }));
    expect(onAsk).toHaveBeenCalledWith({
      question: 'Hva sier rapporten om DFØ?',
      source: report,
      excerpt: expect.objectContaining({ chunkId: 'kudos::2021-3' }),
    });
    expect((field as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Spørsmålet er sendt til tråden.')).toBeTruthy();
  });

  it('forgets a question written about one document when another opens', async () => {
    const { rerender } = render(
      <DocumentView
        sources={[report, memo]}
        target={{ chunkId: 'kudos::2021-3' }}
        onAsk={() => {}}
      />,
    );
    const field = () => screen.getByRole('textbox', { name: 'Spør om dette dokumentet' });
    fireEvent.change(field(), { target: { value: 'Hva sier rapporten om DFØ?' } });
    rerender(
      <DocumentView
        sources={[report, memo]}
        target={{ chunkId: 'attached:abc:0' }}
        onAsk={() => {}}
      />,
    );
    await frame();
    expect((field() as HTMLInputElement).value).toBe('');
  });

  it('keeps the question while the reader jumps between excerpts of the same document', async () => {
    draw({ onAsk: () => {}, citations: cite('kudos::2021-3', 'kudos::2021-2') });
    const field = screen.getByRole('textbox', { name: 'Spør om dette dokumentet' });
    fireEvent.change(field, { target: { value: 'Hva sier rapporten om DFØ?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Utdrag 2/ }));
    await frame();
    expect((field as HTMLInputElement).value).toBe('Hva sier rapporten om DFØ?');
  });

  it('sends nothing while the field is empty, and keeps the button focusable', () => {
    const onAsk = vi.fn();
    draw({ onAsk });
    const button = screen.getByRole('button', { name: 'Spør' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('draws no question field when the host takes no questions', () => {
    draw();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('shared with Sources', () => {
  it('titles and links an excerpt exactly as Sources does, from the same parts', async () => {
    const citations = cite('kudos::2021-2');
    const named = (root: HTMLElement) => ({
      titles: within(root)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.getAttribute('aria-label') ?? h.textContent),
      pageLink: within(root)
        .getByRole('link', { name: /^Les side 12/ })
        .getAttribute('aria-label'),
    });
    const inSources = render(
      <Sources
        sources={[report]}
        citations={citations}
        corpus="Kudos"
        target={{ chunkId: 'kudos::2021-2' }}
      />,
    );
    await frame();
    const fromSources = named(inSources.container);
    cleanup();
    const inView = render(
      <DocumentView
        sources={[report]}
        citations={citations}
        corpus="Kudos"
        target={{ chunkId: 'kudos::2021-2' }}
      />,
    );
    const fromView = named(inView.container);
    expect(fromView.pageLink).toBe(fromSources.pageLink);
    expect(fromView.titles.toSorted()).toEqual(fromSources.titles.toSorted());
  });
});

describe('the link to the original', () => {
  it('reads «Les dokumentet på Kudos», named apart by the title, in a new tab', () => {
    draw();
    const link = screen.getByRole('link', { name: /^Les dokumentet på Kudos/ });
    expect(link.getAttribute('aria-label')).toBe(
      `Les dokumentet på Kudos, ${report.title} (åpnes i ny fane)`,
    );
    expect(link.querySelector('.ds-sr-only')).toBeNull();
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('href')).toBe(report.url);
  });

  it('says why the reader’s own document has none', () => {
    draw({ target: { documentId: 'attached:abc' } });
    expect(screen.queryByRole('link', { name: /Les dokumentet/ })).toBeNull();
    expect(screen.getByText(/Bare du har dette dokumentet/)).toBeTruthy();
  });

  it('links to the page when the address reaches it', () => {
    draw();
    expect(
      within(passageOf(/594,2/)).getByRole('link', { name: /^Les side 12 på Kudos/ }),
    ).toBeTruthy();
  });

  it('links to the element a web page excerpt starts in, and only through an http(s) #id', () => {
    const act: SourceDocument = {
      index: 1,
      title: 'AI-forordningen',
      url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
      documentId: 'eu:32024R1689',
      excerpts: [
        {
          chunkId: 'a26',
          text: 'Idriftsettere skal treffe egnede tiltak.',
          heading: 'Artikkel 26',
          url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj#art_26',
        },
        {
          chunkId: 'a27',
          text: 'Vurdering av grunnleggende rettigheter.',
          heading: 'Artikkel 27',
          url: 'javascript:alert(1)#art_27',
        },
      ],
    };
    render(
      <DocumentView sources={[act]} target={{ documentId: 'eu:32024R1689' }} corpus="EUR-Lex" />,
    );
    const link = within(passageOf(/Idriftsettere/)).getByRole('link', {
      name: /^Les avsnittet på EUR-Lex/,
    });
    expect(link.getAttribute('href')).toBe('https://eur-lex.europa.eu/eli/reg/2024/1689/oj#art_26');
    expect(within(passageOf(/Vurdering/)).queryByRole('link')).toBeNull();
  });

  it('names the page link in one piece, so no browser reads a space before the comma', () => {
    draw();
    const link = within(passageOf(/594,2/)).getByRole('link', { name: /^Les side 12/ });
    expect(link.getAttribute('aria-label')).toBe(
      `Les side 12 på Kudos, utdrag fra Ressursbruk, ${report.title} (åpnes i ny fane)`,
    );
    expect(link.querySelector('.ds-sr-only')).toBeNull();
  });
});

describe('a source from a tool', () => {
  const lookup: SourceDocument = {
    index: 3,
    title: 'Stortinget, sak 100032: Grunnlovsforslag om endring i §§ 25 og 26',
    url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Saker/Sak/?p=100032',
    documentId: 'tool:run-1:1',
    kind: 'lookup',
    credit: { text: 'Inneholder data under NLOD tilgjengeliggjort av Stortinget.' },
    excerpts: [
      {
        chunkId: 'tool:run-1:1',
        text: '- **Sesjon:** 2025-2026\n- **Komité:** Kontroll- og konstitusjonskomiteen\n\n**Voteringer**\n\n| Tema | Resultat |\n| --- | --- |\n| Grunnlovsforslaget | Ikke vedtatt |\n\nKilde: Stortinget (data.stortinget.no), sesjon 2025-2026.',
      },
    ],
  };
  const result: SourceDocument = {
    index: 4,
    title: 'Saksregister',
    documentId: 'tool:run-1:2',
    excerpts: [
      {
        chunkId: 'tool:run-1:2',
        heading: 'action: question, id: 107546',
        text: '{"source":"Saksregister","question":{"id":107546,"title":"Om KI i skolen"}}',
      },
    ],
  };
  const documentWords =
    /utdrag(et|ene)? som ble hentet fra dokumentet|sitater fra dokumentet|i dette dokumentet/i;
  const drawTool = (props: Partial<DocumentViewProps> = {}) =>
    render(<DocumentView sources={[report, lookup, result]} corpus="Kudos" {...props} />);

  it('says a lookup was looked up in the data, never that it is quoted from a document', () => {
    drawTool({
      target: { chunkId: 'tool:run-1:1' },
      citations: cite('kudos::2021-9', 'tool:run-1:1'),
    });
    expect(screen.getByText('Her er det som ble slått opp i dataene.')).toBeTruthy();
    expect(
      screen.getByText(
        'All tekst er hentet uendret fra dataene. Ikke generert av kunstig intelligens.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('i dette oppslaget:')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(documentWords);
  });

  it('numbers a cited lookup «Oppslag N», on its title and its chip', () => {
    drawTool({ target: { chunkId: 'tool:run-1:1' }, citations: cite('tool:run-1:1') });
    expect(screen.getByRole('heading', { name: 'Oppslag 1' })).toBeTruthy();
    const chips = within(screen.getByRole('group', { name: 'Utdrag i svaret:' })).getAllByRole(
      'button',
    );
    expect(chips.map((c) => c.getAttribute('aria-label'))).toEqual(['Oppslag 1']);
  });

  it('draws a lookup’s labelled fields as a list, each label set off from its value', () => {
    drawTool({ target: { chunkId: 'tool:run-1:1' } });
    const items = passageOf(/Voteringer/).querySelectorAll('li');
    expect([...items].map((li) => li.querySelector('strong')?.textContent)).toEqual([
      'Sesjon:',
      'Komité:',
    ]);
    expect(items[1]?.textContent).toBe('Komité: Kontroll- og konstitusjonskomiteen');
  });

  it('draws a lookup’s table as a table, as Sources does', () => {
    drawTool({ target: { chunkId: 'tool:run-1:1' } });
    const table = screen.getByRole('table');
    expect(within(table).getByRole('cell', { name: 'Ikke vedtatt' })).toBeTruthy();
  });

  it('links a lookup to its data in a new tab', () => {
    drawTool({ target: { chunkId: 'tool:run-1:1' } });
    const link = screen.getByRole('link', { name: /^Åpne dataene hos kilden/ });
    expect(link.getAttribute('href')).toBe(lookup.url);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('draws what a tool returned as JSON as labelled fields, nested ones inside their field', () => {
    drawTool({ target: { chunkId: 'tool:run-1:2' } });
    const passage = passageOf(/107546/);
    const terms = [...passage.querySelectorAll('dt')].map((dt) => dt.textContent);
    expect(terms).toEqual(['source', 'question', 'id', 'title']);
    const question = [...passage.querySelectorAll('dt')].find(
      (dt) => dt.textContent === 'question',
    );
    expect(question?.nextElementSibling?.querySelector('dl')?.textContent).toContain(
      'Om KI i skolen',
    );
    expect(passage.querySelector('pre')).toBeNull();
    expect(passage.textContent).not.toContain('{"');
  });

  it('draws a list of objects that share their keys as a table, and other lists as lists', () => {
    const listed: SourceDocument = {
      ...result,
      excerpts: [
        {
          chunkId: 'tool:run-1:2',
          text: JSON.stringify({
            hits: [
              { id: 1, title: 'Om KI' },
              { id: 2, title: 'Om skolen', date: '2025-10-20' },
            ],
            topics: ['KI', 'skole'],
          }),
        },
      ],
    };
    render(<DocumentView sources={[listed]} target={{ chunkId: 'tool:run-1:2' }} />);
    const table = screen.getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['id', 'title', 'date']);
    expect(within(table).getByRole('cell', { name: 'Om skolen' })).toBeTruthy();
    const list = document.querySelector<HTMLElement>('.uib-document-view-tool-list');
    expect(
      within(list as HTMLElement)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['KI', 'skole']);
  });

  it('draws markup in what a tool returned as text, never as markup', () => {
    const marked: SourceDocument = {
      ...result,
      excerpts: [
        {
          chunkId: 'tool:run-1:2',
          text: JSON.stringify({
            '<b>key</b>': '<img src=x onerror=alert(1)> **fet** [lenke](https://x.example)',
          }),
        },
      ],
    };
    render(<DocumentView sources={[marked]} target={{ chunkId: 'tool:run-1:2' }} />);
    const passage = passageOf(/onerror/);
    expect(passage.querySelector('img, b, strong, a')).toBeNull();
    expect(passage.querySelector('dt')?.textContent).toBe('<b>key</b>');
  });

  it('says a tool result is what the tool returned, never that it is quoted from a document', () => {
    drawTool({
      target: { chunkId: 'tool:run-1:2' },
      citations: cite('kudos::2021-9', 'tool:run-1:2'),
    });
    expect(screen.getByText('Her er det verktøyet svarte.')).toBeTruthy();
    expect(
      screen.getByText(
        'All tekst er det verktøyet svarte. KI-assistenten har ikke skrevet den om.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('i dette verktøysvaret:')).toBeTruthy();
    expect(screen.getByText('Dette er det verktøyet svarte, ikke et dokument.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(documentWords);
  });

  it('shows a tool result that is not JSON, such as one cut short, as plain text as it came', () => {
    const cut: SourceDocument = {
      ...result,
      excerpts: [{ chunkId: 'tool:run-1:2', text: '{"question":{"id":107546,"title":"**Om** K…' }],
    };
    render(<DocumentView sources={[cut]} target={{ chunkId: 'tool:run-1:2' }} />);
    const passage = passageOf(/107546/);
    expect(passage.querySelector('.uib-document-view-tool-text')?.textContent).toBe(
      '{"question":{"id":107546,"title":"**Om** K…',
    );
    expect(passage.querySelector('strong, dl')).toBeNull();
  });

  it('draws each part a tool returned on its own: fields for one that is JSON, text for one cut short', () => {
    const parts: SourceDocument = {
      ...result,
      excerpts: [
        {
          chunkId: 'tool:run-1:2',
          text: '{"status":"funnet"}\n\nSvaret kom i to deler.\n\n{"question":{"id":107546,"title":"Om K…',
        },
      ],
    };
    render(<DocumentView sources={[parts]} target={{ chunkId: 'tool:run-1:2' }} />);
    const passage = passageOf(/funnet/);
    expect([...passage.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['status']);
    expect(
      [...passage.querySelectorAll('.uib-document-view-tool-text')].map((p) => p.textContent),
    ).toEqual(['Svaret kom i to deler.', '{"question":{"id":107546,"title":"Om K…']);
  });

  it('says it shows the source, not a document, when a chip opens a tool’s source', async () => {
    drawTool({
      target: { chunkId: 'kudos::2021-9' },
      citations: cite('kudos::2021-9', 'tool:run-1:1'),
    });
    await frame();
    fireEvent.click(screen.getByRole('button', { name: `Oppslag 2, i ${lookup.title}` }));
    await frame();
    expect(document.querySelector('output')?.textContent).toBe(`Viser kilden ${lookup.title}.`);
  });

  it('shows a value nested deeper than six levels as its JSON text, an empty list, object or null as a dash', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 'bunn' } } } } } } };
    const shaped: SourceDocument = {
      ...result,
      excerpts: [
        { chunkId: 'tool:run-1:2', text: JSON.stringify({ deep, tom: [], ingen: {}, null: null }) },
      ],
    };
    render(<DocumentView sources={[shaped]} target={{ chunkId: 'tool:run-1:2' }} />);
    const passage = passageOf(/bunn/);
    expect(passage.querySelector('dd code')?.textContent).toBe('{"f":{"g":"bunn"}}');
    const value = (term: string) =>
      [...passage.querySelectorAll('dt')].find((dt) => dt.textContent === term)?.nextElementSibling
        ?.textContent;
    expect([value('tom'), value('ingen'), value('null')]).toEqual(['–', '–', '–']);
  });

  it('draws a list of objects with more than eight keys as a list, not a table too wide to read', () => {
    const wide = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]));
    const listed: SourceDocument = {
      ...result,
      excerpts: [{ chunkId: 'tool:run-1:2', text: JSON.stringify({ rader: [wide, wide] }) }],
    };
    render(<DocumentView sources={[listed]} target={{ chunkId: 'tool:run-1:2' }} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.querySelectorAll('.uib-document-view-tool-list > li')).toHaveLength(2);
  });

  it('links a tool result to its address in a new tab when it has one', () => {
    const linked = { ...result, url: 'https://data.example.no/sak/107546' };
    render(<DocumentView sources={[linked]} target={{ chunkId: 'tool:run-1:2' }} />);
    const link = screen.getByRole('link', { name: /^Åpne dataene hos kilden/ });
    expect(link.getAttribute('href')).toBe(linked.url);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.queryByText('Dette er det verktøyet svarte, ikke et dokument.')).toBeNull();
  });

  it('asks about the source, not a document, for a tool’s source', () => {
    drawTool({ target: { chunkId: 'tool:run-1:2' }, onAsk: () => {} });
    expect(screen.getByRole('textbox', { name: 'Spør om denne kilden' })).toBeTruthy();
  });

  it('speaks English for a tool’s source when the reader does', () => {
    render(
      <InLocale locale="en">
        <DocumentView sources={[lookup]} target={{ chunkId: 'tool:run-1:1' }} />
      </InLocale>,
    );
    expect(screen.getByText('Here is what was looked up in the data.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Open the data at its source/ })).toBeTruthy();
  });
});

describe('with no document to show', () => {
  it('says how to open one before anything is chosen, with no way back to nowhere', () => {
    render(<DocumentView sources={[report]} onReturn={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Ingen dokument er åpnet' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Tilbake/ })).toBeNull();
    expect(passages()).toEqual([]);
  });

  it('names the control that opens a document where the host has it: in Sources, or a footnote', () => {
    const hint = () => document.querySelector('.uib-document-view-empty p')?.textContent;
    const { rerender } = render(<DocumentView sources={[report]} opensFrom="sources" />);
    expect(hint()).toBe(
      'Åpne et utdrag i kildene og velg «Vis i dokumentet», så vises dokumentet her.',
    );
    rerender(<DocumentView sources={[report]} opensFrom="answer" />);
    expect(hint()).toBe('Velg en fotnote i svaret, så vises dokumentet her.');
    rerender(<DocumentView sources={[report]} />);
    expect(hint()).toMatch(/«Vis i dokumentet», eller velg en fotnote i svaret/);
  });

  it('reports a target the sources do not hold, and says so', async () => {
    const onTargetMissing = vi.fn();
    draw({ target: { documentId: 'kudos::gone' }, onTargetMissing });
    await frame();
    expect(onTargetMissing).toHaveBeenCalledWith({ documentId: 'kudos::gone' });
    expect(screen.getByRole('heading', { name: 'Fant ikke dokumentet' })).toBeTruthy();
  });

  it('reports a footnote whose excerpt the document does not hold, and marks nothing', async () => {
    const onTargetMissing = vi.fn();
    draw({ target: { chunkId: 'kudos::gone' }, onTargetMissing });
    await frame();
    expect(onTargetMissing).toHaveBeenCalledWith({ chunkId: 'kudos::gone' });
    expect(marked()).toEqual([]);
  });
});

describe('the whole document from the host', () => {
  const pdf = { url: '/api/files/2021', mediaType: 'application/pdf' };
  const ready = { status: 'ready' as const, file: pdf };
  const frameOf = () => document.querySelector('iframe');
  const pdfViewer = Object.getOwnPropertyDescriptor(Navigator.prototype, 'pdfViewerEnabled');
  const media = window.matchMedia;
  afterEach(() => {
    if (pdfViewer) Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', pdfViewer);
    else delete (Navigator.prototype as { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
    window.matchMedia = media;
  });
  const viewer = (enabled: boolean) =>
    Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', {
      configurable: true,
      get: () => enabled,
    });
  const smallScreen = () => {
    window.matchMedia = ((query: string) => ({
      media: query,
      matches: query === '(width < 40rem), (height < 30rem)',
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  };

  it('shows a PDF in the browser’s own viewer, titled by the document, in place of the excerpts', () => {
    draw({ file: ready });
    const frame = screen.getByTitle(`Dokumentet ${report.title} som PDF`);
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('src')).toBe('/api/files/2021');
    expect(passages()).toEqual([]);
    expect(screen.queryByText(/utdragene som ble hentet/)).toBeNull();
    expect(screen.queryByText(/All tekst er sitater/)).toBeNull();
  });

  it('keeps the way back, the head, the link to the original and the question with a PDF', () => {
    const onReturn = vi.fn();
    const onAsk = vi.fn();
    draw({ file: ready, onReturn, onAsk, citations: cite('kudos::2021-9', 'kudos::2021-3') });
    expect(screen.getByRole('button', { name: 'Tilbake til svaret' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: report.title })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Les dokumentet på Kudos/ })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /Spør om dette dokumentet/ })).toBeTruthy();
    // No excerpt is marked in the file yet, so no chip jumps to one.
    expect(screen.queryByRole('group', { name: 'Utdrag i svaret:' })).toBeNull();
  });

  it('lands the focus on the document’s title once the file is there', async () => {
    const { rerender } = draw({ file: { status: 'loading' } });
    await frame();
    expect(document.activeElement?.tagName).not.toBe('H3');
    rerender(
      <DocumentView
        sources={[report, memo]}
        target={{ documentId: 'kudos::2021' }}
        corpus="Kudos"
        file={ready}
      />,
    );
    await frame();
    expect(document.activeElement?.textContent).toBe(report.title);
  });

  it('says it is fetching the document, and shows no excerpts while it does', () => {
    draw({ file: { status: 'loading' } });
    expect(screen.getByText('Henter dokumentet …')).toBeTruthy();
    expect(document.querySelector('article')?.getAttribute('aria-busy')).toBe('true');
    expect(passages()).toEqual([]);
    expect(frameOf()).toBeNull();
  });

  it('links to the PDF instead where the browser has no viewer of its own', () => {
    viewer(false);
    draw({ file: ready });
    expect(frameOf()).toBeNull();
    const link = screen.getByRole('link', {
      name: `Åpne dokumentet (PDF), ${report.title} (åpnes i ny fane)`,
    });
    expect(link.getAttribute('href')).toBe('/api/files/2021');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toBe('Åpne dokumentet (PDF)');
  });

  it('links to the PDF instead on a phone’s small screen', () => {
    viewer(true);
    smallScreen();
    draw({ file: ready });
    expect(frameOf()).toBeNull();
    expect(screen.getByRole('link', { name: /^Åpne dokumentet \(PDF\)/ })).toBeTruthy();
  });

  it("opens the PDF at the shown excerpt's page when the host's file is that excerpt's, framed or linked", () => {
    const own = {
      status: 'ready' as const,
      file: { ...pdf, source: 'https://kudos.dfo.no/dokument/2021' },
    };
    const target = { documentId: 'kudos::2021', chunkId: 'kudos::2021-2' };
    const { unmount } = draw({ file: own, target });
    expect(frameOf()?.getAttribute('src')).toBe('/api/files/2021#page=12');
    unmount();
    // Another file, or one the host does not name, stays at its start.
    for (const file of [pdf, { ...pdf, source: 'https://kudos.dfo.no/dokument/vedlegg' }]) {
      const other = draw({ file: { status: 'ready', file }, target });
      expect(frameOf()?.getAttribute('src')).toBe('/api/files/2021');
      other.unmount();
    }
    viewer(true);
    smallScreen();
    draw({ file: own, target });
    expect(
      screen.getByRole('link', { name: /^Åpne dokumentet \(PDF\)/ }).getAttribute('href'),
    ).toBe('/api/files/2021#page=12');
  });

  it('asks the PDF viewer to find the cited words on that page, as one phrase, where the viewer can', () => {
    const file = {
      status: 'ready' as const,
      file: { ...pdf, source: 'https://kudos.dfo.no/dokument/2021' },
    };
    const quote = { exact: '594,2 mill. kroner', prefix: '', suffix: '' };
    const { unmount } = draw({
      file,
      target: { documentId: 'kudos::2021', chunkId: 'kudos::2021-2', quote },
    });
    expect(frameOf()?.getAttribute('src')).toBe(
      '/api/files/2021#page=12&search=594%2C2%20mill.%20kroner&phrase=true',
    );
    unmount();
    viewer(true);
    smallScreen();
    draw({ file, target: { documentId: 'kudos::2021', chunkId: 'kudos::2021-2', quote } });
    expect(
      screen.getByRole('link', { name: /^Åpne dokumentet \(PDF\)/ }).getAttribute('href'),
    ).toBe('/api/files/2021#page=12&search=594%2C2%20mill.%20kroner&phrase=true');
  });

  it('asks the PDF viewer to find nothing when the quoted words are not in the excerpt', () => {
    const file = {
      status: 'ready' as const,
      file: { ...pdf, source: 'https://kudos.dfo.no/dokument/2021' },
    };
    const quote = { exact: 'står ikke i utdraget', prefix: '', suffix: '' };
    draw({ file, target: { documentId: 'kudos::2021', chunkId: 'kudos::2021-2', quote } });
    expect(frameOf()?.getAttribute('src')).toBe('/api/files/2021#page=12');
  });

  it('opens the PDF at the page when the excerpt names its file in another spelling than the host', () => {
    const named = 'https://KUDOS.dfo.no/dokument/2021/filer/Årsrapport 2021.pdf';
    const sources = [
      {
        ...report,
        excerpts: report.excerpts.map((e) =>
          e.chunkId === 'kudos::2021-2' ? { ...e, url: `${named}#page=12` } : e,
        ),
      },
    ];
    const file = {
      status: 'ready' as const,
      file: {
        ...pdf,
        source: 'https://kudos.dfo.no/dokument/2021/filer/%C3%85rsrapport%202021.pdf',
      },
    };
    draw({ sources, file, target: { documentId: 'kudos::2021', chunkId: 'kudos::2021-2' } });
    expect(frameOf()?.getAttribute('src')).toBe('/api/files/2021#page=12');
  });

  it('shows the excerpts as before, and says so, when the host has no file for the document', () => {
    draw({ file: { status: 'none' } });
    expect(screen.getByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
    expect(passages()).toHaveLength(3);
    expect(frameOf()).toBeNull();
  });

  it('shows the excerpts as before, and says so, when the file could not be found', () => {
    draw({ file: { status: 'failed' } });
    expect(screen.getByText('Fikk ikke vist hele dokumentet.')).toBeTruthy();
    expect(passages()).toHaveLength(3);
  });

  it('shows a file that is not a PDF, or not at a web address, as none', () => {
    for (const file of [
      { url: '/api/files/2021', mediaType: 'text/html' },
      { url: 'javascript:alert(1)', mediaType: 'application/pdf' },
      { url: 'data:application/pdf;base64,JVBERi0=', mediaType: 'application/pdf' },
    ]) {
      const { unmount } = draw({ file: { status: 'ready', file } });
      expect(frameOf()).toBeNull();
      expect(screen.queryByRole('link', { name: /Åpne dokumentet/ })).toBeNull();
      expect(screen.getByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
      unmount();
    }
  });

  it('takes a PDF’s media type with parameters and in any case', () => {
    draw({
      file: {
        status: 'ready',
        file: { url: pdf.url, mediaType: 'Application/PDF; charset=binary' },
      },
    });
    expect(frameOf()).toBeTruthy();
  });

  it('draws the excerpts as before, with no line about the file, without a file from the host', () => {
    draw();
    expect(passages()).toHaveLength(3);
    expect(screen.getByText(/Her er de 3 utdragene/)).toBeTruthy();
    expect(frameOf()).toBeNull();
    expect(document.querySelector('.uib-document-view-file-note')).toBeNull();
  });

  it('shows the file only for the targeted document, not for another one jumped to', async () => {
    const otherReport: SourceDocument = {
      ...memo,
      excerpts: [{ chunkId: 'attached:abc:0', text: 'Notatet beskriver rutinen.' }],
    };
    draw({
      sources: [report, otherReport],
      file: { status: 'none' },
      citations: cite('kudos::2021-9', 'attached:abc:0'),
    });
    expect(screen.getByText('Hele dokumentet kan ikke vises her.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Utdrag 2, i Internt notat/ }));
    await frame();
    expect(screen.getByRole('heading', { level: 3, name: 'Internt notat' })).toBeTruthy();
    expect(screen.queryByText('Hele dokumentet kan ikke vises her.')).toBeNull();
  });
});

describe('the catalogue', () => {
  it('speaks English when the reader does', () => {
    render(
      <InLocale locale="en">
        <DocumentView
          sources={[report]}
          target={{ chunkId: 'kudos::2021-2' }}
          citations={cite('kudos::2021-2')}
          onAsk={() => {}}
        />
      </InLocale>,
    );
    expect(screen.getByRole('heading', { name: 'Document view' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Excerpt 1: Ressursbruk' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Ask about this document' })).toBeTruthy();
  });

  it('has an English text for every Norwegian one', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });
});

const read = (path: string) => readFileSync(`${import.meta.dirname}/${path}`, 'utf8');

describe('the document view styles', () => {
  const css = read('document-view.css').replace(/\s+/g, ' ');

  it('follow the host’s colour family, but for the marks of the excerpt the reader is on and the chips’ numbers (accent) and the quiet notes (neutral)', () => {
    const pinned = [
      ...css.matchAll(
        /var\(\s?(--genai-[a-z-]+),\s?var\(--ds-color-(accent|neutral|brand\d|success|warning|danger|info)-/g,
      ),
    ].map((match) => `${match[1]} ${match[2]}`);
    expect([...new Set(pinned)].sort()).toEqual([
      '--genai-document-view-box-border-color accent',
      '--genai-document-view-box-tint accent',
      '--genai-document-view-cited-background accent',
      '--genai-document-view-cited-color accent',
      '--genai-document-view-cited-underline-color accent',
      '--genai-document-view-jump-current-background accent',
      '--genai-document-view-jump-current-border-color accent',
      '--genai-document-view-jump-current-number-background accent',
      '--genai-document-view-jump-current-number-color accent',
      '--genai-document-view-jump-number-background accent',
      '--genai-document-view-jump-number-color accent',
      '--genai-document-view-note-color neutral',
      '--genai-document-view-pages-background neutral',
      '--genai-document-view-pages-color neutral',
      '--genai-document-view-passage-current-background accent',
      '--genai-document-view-passage-current-border-color accent',
      '--genai-document-view-passage-current-marker-color accent',
      '--genai-document-view-selected-color accent',
    ]);
  });

  it('mark the excerpt the reader is on with a band and a ring, and the cited words with an underline, so not by colour alone', () => {
    const current =
      css.match(/\.uib-document-view-passage\[data-current='true'\] \{([^}]*)\}/)?.[1] ?? '';
    expect(current).toMatch(
      /box-shadow: inset var\(--genai-document-view-passage-current-marker-width/,
    );
    expect(current).toMatch(
      /inset 0 0 0 var\(\s?--genai-document-view-passage-current-border-width/,
    );
    const cited = css.match(/\.uib-document-view-cited \{([^}]*)\}/)?.[1] ?? '';
    expect(cited).toContain('text-decoration-line: underline;');
    expect(cited).toMatch(
      /text-decoration-color: var\(\s*--genai-document-view-cited-underline-color,\s*var\(--ds-color-accent-border-strong\)\s*\)/,
    );
    expect(cited).toMatch(
      /text-decoration-thickness: var\(\s?--genai-document-view-cited-underline-width,\s?var\(--ds-border-width-focus\)\s?\)/,
    );
  });

  it('mark the cited place on the page with a ring and a tint, so not by colour alone', () => {
    const box = css.match(/\.uib-document-view-box \{([^}]*)\}/)?.[1] ?? '';
    expect(box).toMatch(/outline: var\(--genai-document-view-box-border-width/);
    expect(box).toMatch(/background: color-mix\(/);
  });

  it('keep «Utdrag i svaret» in reach while the document scrolls, and what is scrolled to clear of it', () => {
    const row = css.match(/\.uib-document-view-jumps \{([^}]*)\}/)?.[1] ?? '';
    expect(row).toContain('position: sticky');
    const passage = css.match(/\.uib-document-view-passage \{([^}]*)\}/)?.[1] ?? '';
    expect(passage).toMatch(
      /scroll-margin-block-start: var\(\s?--genai-document-view-passage-scroll-margin,\s?var\(--_scroll-room\)\s?\)/,
    );
  });

  it('flow «Utdrag i svaret» as one line of text that wraps, so a document’s long name shares its line with its chips', () => {
    const rule = (selector: string) =>
      css.match(
        new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`),
      )?.[1] ?? '';
    // No flex box on the way: each would put a name that wraps on a line of its own.
    expect(rule('.uib-document-view-jumps')).not.toContain('display');
    expect(rule('.uib-document-view-jump-list')).toContain('display: inline;');
    expect(rule('.uib-document-view-jump-item')).toContain('display: inline;');
    expect(rule('.uib-document-view-jump')).toContain('display: inline-flex;');
  });
});

describe('the Document view page', () => {
  it('names every prop the block takes', () => {
    expect(
      propsMissingFromPage(
        read('DocumentView.tsx'),
        'DocumentViewProps',
        read('../../../../docs/components/document-view.html'),
      ),
    ).toEqual([]);
  });
});
