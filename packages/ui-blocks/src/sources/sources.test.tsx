// @vitest-environment jsdom
import { catalogueProblems } from '@genai/i18n';
import { InLocale } from '@genai/i18n/react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nb as sharedNb } from '../i18n.js';
import { en, nb } from './i18n.js';
import { pairCitations, type SourceCitation } from './pairing.js';
import { distinctNames, Sources, type SourcesProps } from './Sources.js';
import type { SourceDocument } from './types.js';

document.getAnimations ??= () => [];
afterEach(cleanup);

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

const nkom: SourceDocument = {
  index: 1,
  title: 'Årsrapport Nasjonal kommunikasjonsmyndighet 2021',
  url: 'https://kudos.dfo.no/dokument/2021',
  documentId: 'kudos::2021',
  publishedAt: '2022-03-01',
  excerpts: [
    {
      chunkId: 'kudos::2021-1',
      text: 'Nkoms totale utgiftsbevilgning for 2021 var på **594,2 mill. kroner**.',
      heading: 'Del III › Ressursbruk og måloppnåelse',
      page: 12,
      url: 'https://kudos.dfo.no/dokument/2021#page=12',
      position: 0,
    },
    {
      chunkId: 'kudos::2021-2',
      text: 'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.',
      heading: 'Internkontroll og risikovurdering',
      position: 1,
    },
    { chunkId: 'kudos::2021-3', text: 'Ledelsen vurderer måloppnåelsen som god.', position: 2 },
  ],
};

const memo: SourceDocument = {
  index: 2,
  title: 'Internt notat',
  documentId: 'attached:abc',
  excerpts: [{ chunkId: 'attached:abc:0', text: 'Notatet beskriver rutinen.' }],
};

const cite = (...chunks: string[]): SourceCitation[] => chunks.map((chunkId) => ({ chunkId }));

const draw = (props: Partial<SourcesProps> = {}) =>
  render(<Sources sources={[nkom, memo]} corpus="Kudos" {...props} />);

const rowOf = (name: RegExp | string) =>
  screen.getByRole('heading', { name }).closest('.uib-sources-excerpt') as HTMLElement;
const toggleOf = (name: RegExp | string) =>
  within(rowOf(name)).getByRole('button', { name: /^(Åpne|Lukk|Open|Close) / });

describe('the sources block', () => {
  it('a tool result is headed by its tool, says it came from a tool and that it is not a document, in bokmål and English', () => {
    const tool: SourceDocument = {
      index: 1,
      title: 'Statens organisering',
      documentId: 'tool:1',
      excerpts: [{ chunkId: 'tool:1', text: 'Digdir ligger under Digitaliseringsdepartementet.' }],
    };
    draw({ sources: [tool], citations: cite('tool:1') });
    expect(screen.getByText('Svar fra et verktøy')).toBeTruthy();
    expect(screen.getByText('Dette er det verktøyet svarte, ikke et dokument.')).toBeTruthy();
    cleanup();
    render(
      <InLocale locale="en">
        <Sources sources={[tool]} citations={cite('tool:1')} />
      </InLocale>,
    );
    expect(screen.getByText('Result from a tool')).toBeTruthy();
    expect(screen.getByText('This is what the tool returned, not a document.')).toBeTruthy();
  });

  it('heads its documents with «Kilder» one level up, as kunnskapsassistenten’s outline does', () => {
    draw({ citations: cite('kudos::2021-1') });
    expect(screen.getByRole('heading', { level: 2, name: 'Kilder' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: nkom.title })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: /^Utdrag 1/ })).toBeTruthy();
    cleanup();
    draw({ headingLevel: 4 });
    expect(screen.getByRole('heading', { level: 3, name: 'Kilder' })).toBeTruthy();
  });

  it('shows a publish date only for a document that has one', () => {
    const undated: SourceDocument = {
      index: 3,
      title: 'Udatert rapport',
      documentId: 'kudos::u',
      excerpts: [{ chunkId: 'kudos::u-1', text: 'Rapporten har ingen dato.' }],
    };
    render(<Sources sources={[nkom, undated]} corpus="Kudos" />);

    expect(screen.getAllByText(/Publisert/)).toHaveLength(1);
    expect(screen.getByText(/Publisert 1\. mars 2022/)).toBeTruthy();
  });

  it('says which year a document concerns beside when it was published', () => {
    render(<Sources sources={[{ ...nkom, concernedYear: 2021 }]} corpus="Kudos" />);
    expect(screen.getByText(/Gjelder 2021 · Publisert 1\. mars 2022/)).toBeTruthy();
  });

  it('names each document by its title and never by a number', () => {
    draw({ citations: cite('kudos::2021-2') });
    const heading = screen.getByRole('heading', { level: 3, name: nkom.title });
    expect(heading.textContent).toBe(nkom.title);
    expect(document.body.textContent).not.toMatch(/\[\d\]|Kilde \d/);
  });

  it('titles an excerpt by its section, with its number before it, as D1 draws it', () => {
    draw({ citations: cite('kudos::2021-1') });
    const title = screen.getByRole('heading', {
      level: 4,
      name: 'Utdrag 1: Ressursbruk og måloppnåelse',
    });
    expect([...title.children].map((part) => part.textContent)).toEqual([
      'Utdrag 1',
      'Ressursbruk og måloppnåelse',
    ]);
    // The heading keeps its name with the links back beside the number.
    cleanup();
    draw({ citations: cite('kudos::2021-1'), onShowUse: () => {} });
    expect(
      screen.getByRole('heading', { level: 4, name: 'Utdrag 1: Ressursbruk og måloppnåelse' }),
    ).toBeTruthy();
  });

  it('shows a closed excerpt’s first lines, and all of it once opened', () => {
    draw({ citations: cite('kudos::2021-2') });
    const toggle = toggleOf(/Internkontroll/);
    const quote = () => rowOf(/Internkontroll/).querySelector('.uib-sources-quote') as HTMLElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(quote().classList.contains('uib-sources-preview')).toBe(true);
    expect(quote().textContent).toContain('veilederne fra DFØ');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toBe(
      quote().parentElement,
    );
    expect(quote().classList.contains('uib-sources-preview')).toBe(false);
  });

  it('shows «side 12–13» for an excerpt that runs on to the next page, and «Les side 12» only with a link', () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    // An excerpt on pages 12 and 13 of a PDF with a link to its page, and one on page 14 without.
    const evaluering: SourceDocument = {
      index: 1,
      title: 'Evaluering av tilskudd',
      url: 'https://kudos.dfo.no/dokument/d1',
      documentId: 'kudos:d1',
      excerpts: [
        {
          chunkId: 'c1',
          text: 'Kommunene rapporterer at ordningen virker.',
          heading: '3 Funn',
          page: 12,
          pageEnd: 13,
          url: `${pdf}#page=12`,
        },
        { chunkId: 'c2', text: 'Ordningen bør fortsette.', heading: '4 Råd', page: 14 },
      ],
    };
    render(<Sources sources={[evaluering]} corpus="Kudos" />);
    fireEvent.click(toggleOf(/3 Funn/));
    fireEvent.click(toggleOf(/4 Råd/));
    expect(within(rowOf(/3 Funn/)).getByText('side 12–13')).toBeTruthy();
    expect(
      within(rowOf(/3 Funn/))
        .getByRole('link', { name: /^Les side 12 på Kudos/ })
        .getAttribute('href'),
    ).toBe(`${pdf}#page=12`);
    // A page with no link to it: «side 14», and no «Les side».
    expect(within(rowOf(/4 Råd/)).getByText('side 14')).toBeTruthy();
    expect(within(rowOf(/4 Råd/)).queryByRole('link', { name: /Les side/ })).toBeNull();
  });

  const aiAct: SourceDocument = {
    index: 1,
    title: 'AI-forordningen',
    url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
    documentId: 'eu:32024R1689',
    excerpts: [
      {
        chunkId: 'a26',
        text: 'Idriftsettere skal treffe egnede tekniske og organisatoriske tiltak.',
        heading: 'Artikkel 26',
        url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj#art_26',
      },
      { chunkId: 'a27', text: 'Vurdering av grunnleggende rettigheter.', heading: 'Artikkel 27' },
    ],
  };

  it('Sources draws «Les avsnittet» for an excerpt whose url opens its element', () => {
    render(<Sources sources={[aiAct]} corpus="EUR-Lex" />);
    fireEvent.click(toggleOf(/Artikkel 26/));
    fireEvent.click(toggleOf(/Artikkel 27/));
    const link = within(rowOf(/Artikkel 26/)).getByRole('link', {
      name: /^Les avsnittet på EUR-Lex, .*AI-forordningen \(åpnes i ny fane\)$/,
    });
    expect(link.getAttribute('href')).toBe('https://eur-lex.europa.eu/eli/reg/2024/1689/oj#art_26');
    // An excerpt with no id has no link of its own, and no page either.
    expect(within(rowOf(/Artikkel 27/)).queryByRole('link')).toBeNull();
    expect(within(rowOf(/Artikkel 26/)).queryByText(/^side/)).toBeNull();
    cleanup();
    render(
      <InLocale locale="en">
        <Sources sources={[aiAct]} />
      </InLocale>,
    );
    fireEvent.click(toggleOf(/Artikkel 26/));
    expect(
      within(rowOf(/Artikkel 26/)).getByRole('link', { name: /^Read the section,/ }),
    ).toBeTruthy();
  });

  it('Sources draws «Les avsnittet» only for an http(s) address with an element', () => {
    const [excerpt] = aiAct.excerpts;
    if (!excerpt) throw new Error('aiAct has an excerpt');
    for (const url of [
      'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
      'https://eur-lex.europa.eu/eli/reg/2024/1689/oj#',
      'javascript:alert(1)#art_26',
      'mailto:x@example.org#art_26',
    ]) {
      render(
        <Sources sources={[{ ...aiAct, excerpts: [{ ...excerpt, url }] }]} corpus="EUR-Lex" />,
      );
      fireEvent.click(toggleOf(/Artikkel 26/));
      expect(within(rowOf(/Artikkel 26/)).queryByRole('link'), url).toBeNull();
      cleanup();
    }
  });

  it("«Les dokumentet» still opens the document's page", () => {
    render(<Sources sources={[aiAct]} corpus="EUR-Lex" />);
    expect(
      screen.getByRole('link', { name: /^Les dokumentet på EUR-Lex/ }).getAttribute('href'),
    ).toBe('https://eur-lex.europa.eu/eli/reg/2024/1689/oj');
  });

  it('keeps the page link and the actions for an open excerpt', () => {
    draw({ citations: cite('kudos::2021-1'), excerptActions: () => <button>Lagre</button> });
    expect(screen.queryByRole('link', { name: /Les side 12 på Kudos/ })).toBeNull();
    fireEvent.click(toggleOf(/Ressursbruk/));
    expect(screen.getByRole('link', { name: /Les side 12 på Kudos/ }).getAttribute('href')).toBe(
      'https://kudos.dfo.no/dokument/2021#page=12',
    );
    expect(screen.getByRole('button', { name: 'Lagre' })).toBeTruthy();
    expect(screen.getByText('Del III › Ressursbruk og måloppnåelse')).toBeTruthy();
  });
});

describe('numbered excerpts, linked both ways', () => {
  it('numbers only cited excerpts, 1, 2, 3 in the order the answer first cites them', () => {
    draw({ citations: cite('kudos::2021-2', 'kudos::2021-1', 'kudos::2021-2') });
    expect(screen.getByRole('heading', { name: /Utdrag 1.*Internkontroll/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Utdrag 2.*Ressursbruk/ })).toBeTruthy();
    expect(screen.queryByText('Utdrag 3')).toBeNull();
  });

  it('uncited excerpts are unnumbered and come last in their card', () => {
    // The report cites only its last part, and nothing cites the memo.
    draw({ citations: cite('kudos::2021-3') });
    const read = [...document.querySelectorAll<HTMLElement>('.uib-sources-excerpt')].map((row) => [
      within(row).getByRole('heading').textContent,
      row.dataset.uncited ?? 'cited',
    ]);
    expect(read).toEqual([
      ['Utdrag 1', 'cited'],
      ['Ressursbruk og måloppnåelse', 'true'],
      ['Internkontroll og risikovurdering', 'true'],
      ['Utdrag', 'true'],
    ]);
    for (const row of document.querySelectorAll<HTMLElement>(
      '.uib-sources-excerpt[data-uncited]',
    )) {
      expect(row.querySelector('.uib-sources-excerpt-number')).toBeNull();
      expect(within(row).getByText('Ikke vist til i svaret')).toBeTruthy();
    }
    expect(screen.getAllByText(/^Utdrag \d+$/).map((label) => label.textContent)).toEqual([
      'Utdrag 1',
    ]);
  });

  it('names an unnumbered excerpt’s button as it is titled, with no number from its place', () => {
    draw({ citations: cite('kudos::2021-3') });
    const names = [...document.querySelectorAll<HTMLElement>('.uib-sources-excerpt')].map(
      (row) => within(row).getByRole('button', { name: /^Åpne / }).textContent,
    );
    expect(names).toEqual([
      'Åpne utdrag 1',
      'Åpne utdrag fra Ressursbruk og måloppnåelse',
      'Åpne utdrag fra Internkontroll og risikovurdering',
      'Åpne utdrag',
    ]);
    // Nor when the answer cites documents, and no excerpt has a number.
    cleanup();
    draw({ citations: [{ index: 1 }] });
    expect(document.querySelectorAll('.uib-sources-excerpt')).toHaveLength(4);
    expect(document.body.textContent).not.toMatch(/utdrag \d/i);
  });

  it('names its links in one piece, so no browser reads a space before the comma', () => {
    draw({ citations: cite('kudos::2021-1') });
    fireEvent.click(toggleOf(/Ressursbruk/));
    const page = screen.getByRole('link', { name: /^Les side 12 på Kudos/ });
    expect(page.getAttribute('aria-label')).toBe(
      `Les side 12 på Kudos, utdrag 1, ${nkom.title} (åpnes i ny fane)`,
    );
    const whole = screen.getAllByRole('link', { name: /^Les dokumentet på Kudos/ })[0];
    expect(whole?.getAttribute('aria-label')).toBe(
      `Les dokumentet på Kudos, ${nkom.title} (åpnes i ny fane)`,
    );
    // The words seen start the name (WCAG 2.5.3), and nothing hidden follows them in the link.
    for (const link of [page, whole]) {
      expect(link?.getAttribute('aria-label')?.startsWith(link?.textContent ?? '-')).toBe(true);
      expect(link?.querySelector('.ds-sr-only')).toBeNull();
    }
  });

  it('keeps «Les dokumentet»’s and «Les side N»’s words in a span before the icon, so the icon stands off as in kunnskapsassistenten', () => {
    // Designsystemet spaces the icon only after a span (`.ds-link:has(> span) > svg:last-child`).
    draw({ citations: cite('kudos::2021-1') });
    fireEvent.click(toggleOf(/Ressursbruk/));
    const page = screen.getByRole('link', { name: /^Les side 12 på Kudos/ });
    const whole = screen.getAllByRole('link', { name: /^Les dokumentet på Kudos/ })[0];
    const wordsThenIcon = (link?: HTMLElement) => {
      const [words, icon, ...rest] = [...(link?.children ?? [])];
      return { words: words?.tagName, text: words?.textContent, icon: icon?.tagName, rest };
    };
    expect(wordsThenIcon(page)).toEqual({
      words: 'SPAN',
      text: 'Les side 12 på Kudos',
      icon: 'svg',
      rest: [],
    });
    expect(wordsThenIcon(whole)).toEqual({
      words: 'SPAN',
      text: 'Les dokumentet på Kudos',
      icon: 'svg',
      rest: [],
    });
  });

  it('an uncited excerpt has no way back to the answer', () => {
    const onShowUse = vi.fn();
    draw({
      citations: cite('kudos::2021-2'),
      onShowUse,
      citationHref: (citation) => `#fotnote-${citation}`,
    });
    const uncited = [
      ...document.querySelectorAll<HTMLElement>('.uib-sources-excerpt[data-uncited]'),
    ];
    expect(uncited).toHaveLength(3);
    for (const row of uncited) {
      expect(within(row).queryAllByRole('link')).toEqual([]);
      expect(row.querySelector('[href^="#"]')).toBeNull();
      // Neither the mouse nor the keyboard leads to the answer from it.
      fireEvent.click(within(row).getByRole('heading'));
      fireEvent.click(row.querySelector('.uib-sources-quote') as HTMLElement);
      fireEvent.click(row);
      fireEvent.click(within(row).getByRole('button', { name: /^Åpne / }));
      fireEvent.keyDown(row, { key: 'Enter' });
      fireEvent.keyDown(row, { key: 'Escape' });
      // Open, its one link is to its page in the document, in a new tab.
      for (const link of within(row).queryAllByRole('link'))
        expect(link.getAttribute('target')).toBe('_blank');
    }
    expect(onShowUse).not.toHaveBeenCalled();
    // Designsystemet's `Card` clicks the first link in a heading on a click anywhere on it.
    for (const card of document.querySelectorAll('.uib-sources-document'))
      expect(card.hasAttribute('data-clickdelegatefor')).toBe(false);
    // The cited excerpt's own link still leads back.
    fireEvent.click(within(rowOf(/Utdrag 1/)).getByRole('link', { name: '1: fotnote 1 i svaret' }));
    expect(onShowUse).toHaveBeenCalledTimes(1);
  });

  it('reads «Utdrag 1», 2, 3 from the top: the cards by their lowest number, and the cited excerpts in each by number before the rest', () => {
    // The report cites its third part before its first, and the memo comes first of all.
    draw({ citations: cite('attached:abc:0', 'kudos::2021-3', 'kudos::2021-1') });
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual([memo.title, nkom.title]);
    const read = [...document.querySelectorAll('.uib-sources-excerpt')].map((row) => [
      row.querySelector('.uib-sources-excerpt-number')?.textContent,
      row.querySelector('.uib-sources-quote')?.textContent,
    ]);
    expect(read).toEqual([
      ['Utdrag 1', 'Notatet beskriver rutinen.'],
      ['Utdrag 2', 'Ledelsen vurderer måloppnåelsen som god.'],
      ['Utdrag 3', 'Nkoms totale utgiftsbevilgning for 2021 var på 594,2 mill. kroner.'],
      [undefined, 'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.'],
    ]);
  });

  it('keeps each document’s own order of excerpts when nothing is numbered', () => {
    for (const citations of [undefined, [{ index: 2 }, { index: 1 }]]) {
      draw({ citations });
      expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
        nkom.title,
        memo.title,
      ]);
      expect(
        [...document.querySelectorAll('.uib-sources-quote')].map((quote) => quote.textContent),
      ).toEqual([
        'Nkoms totale utgiftsbevilgning for 2021 var på 594,2 mill. kroner.',
        'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.',
        'Ledelsen vurderer måloppnåelsen som god.',
        'Notatet beskriver rutinen.',
      ]);
      expect(screen.queryByText(/^Utdrag \d/)).toBeNull();
      cleanup();
    }
  });

  it('runs the cards in the order of their numbers, 1, 2, 3, as the footnotes do', () => {
    const third: SourceDocument = {
      index: 3,
      title: 'Tildelingsbrev Nkom 2022',
      documentId: 'kudos::2022',
      excerpts: [{ chunkId: 'kudos::2022-1', text: 'Nkom skal rapportere kvartalsvis.' }],
    };
    draw({
      sources: [nkom, third, memo],
      citations: cite('attached:abc:0', 'kudos::2021-2', 'attached:abc:0'),
    });
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    // The memo has «Utdrag 1», the annual report «Utdrag 2», and nothing cites the letter.
    expect(titles).toEqual([memo.title, nkom.title, third.title]);
  });

  it('labels nothing uncited when no footnote in the answer pairs', () => {
    const { unmount } = draw({ citations: [] });
    expect(screen.queryByText('Ikke vist til i svaret')).toBeNull();
    expect(screen.queryByText(/^Utdrag \d/)).toBeNull();
    unmount();

    draw({ citations: cite('kudos::gone-1') });
    expect(screen.queryByText('Ikke vist til i svaret')).toBeNull();
    expect(screen.queryByText(/^Utdrag \d/)).toBeNull();
  });

  it('reads as an answer without footnotes when no footnote pairs, its passages in view', () => {
    const plain = draw();
    const without = document.body.textContent;
    plain.unmount();
    for (const citations of [[], cite('kudos::gone-1'), [{ index: 99 }]]) {
      const { unmount } = draw({ citations });
      expect(screen.queryByText('Ikke vist til i svaret')).toBeNull();
      expect(screen.queryByText(/^Utdrag \d/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Vis utdrag fra dokumentet/ })).toBeNull();
      expect(document.body.textContent).toBe(without);
      unmount();
    }
  });

  it('numbers nothing and links nothing back without the answer’s footnotes', () => {
    draw({ onShowUse: () => {} });
    expect(screen.queryByText(/^Utdrag \d/)).toBeNull();
    expect(screen.queryByText('Ikke vist til i svaret')).toBeNull();
    expect(screen.queryByRole('link', { name: /^\d+: fotnote \d/ })).toBeNull();
  });
});

describe('the way back to the answer, beside the excerpt’s title', () => {
  const links = (row: HTMLElement) =>
    within(row).getAllByRole('link', { name: /^\d+: fotnote \d/ });
  // «Utdrag 1» is cited by footnotes 0, 2 and 3 of four; «Utdrag 2» by footnote 1 alone.
  const thrice = cite('kudos::2021-1', 'kudos::2021-2', 'kudos::2021-1', 'kudos::2021-1');

  it('keeps «Utdrag N» a title and not a link, with every link back beside it', () => {
    draw({ citations: thrice, onShowUse: () => {} });
    const row = rowOf(/Utdrag 1/);
    const title = row.querySelector('.uib-sources-excerpt-number') as HTMLElement;
    expect(title.textContent).toBe('Utdrag 1');
    expect(title.closest('a')).toBeNull();
    expect(within(title).queryByRole('link')).toBeNull();
    const line = row.querySelector('.uib-sources-excerpt-line') as HTMLElement;
    for (const link of links(row)) expect(line.contains(link)).toBe(true);
    // No arrow, nor any other icon, before the links.
    expect(line.querySelector('svg')).toBeNull();
  });

  it('gives an excerpt cited three times three links, 1, 2, 3 in the answer’s order, each named apart', () => {
    const onShowUse = vi.fn();
    draw({ citations: thrice, onShowUse });
    const all = links(rowOf(/Utdrag 1/));
    expect(all.map((link) => link.textContent)).toEqual(['1', '2', '3']);
    expect(all.map((link) => link.getAttribute('aria-label'))).toEqual([
      '1: fotnote 1, første sted i svaret',
      '2: fotnote 1, andre sted i svaret',
      '3: fotnote 1, tredje sted i svaret',
    ]);
    for (const link of [all[2], all[0], all[1]]) fireEvent.click(link as HTMLElement);
    expect(onShowUse.mock.calls.map(([citation]) => citation)).toEqual([3, 0, 2]);
  });

  it('starts each link’s name with the number seen (WCAG 2.5.3)', () => {
    draw({ citations: thrice, onShowUse: () => {} });
    for (const link of screen.getAllByRole('link', { name: /fotnote \d/ }))
      expect(link.getAttribute('aria-label')?.startsWith(`${link.textContent}:`)).toBe(true);
  });

  it('keeps each link back at least 24 px both ways, by its class, and draws them as links only', () => {
    draw({ citations: thrice, onShowUse: () => {} });
    for (const link of links(rowOf(/Utdrag 1/))) {
      expect(link.classList.contains('uib-sources-use')).toBe(true);
      expect(link.querySelector('svg, [class*="mark"]')).toBeNull();
    }
  });

  it('names the one link of an excerpt cited once by its footnote alone', () => {
    const onShowUse = vi.fn();
    draw({ citations: thrice, onShowUse });
    const [only, ...more] = links(rowOf(/Utdrag 2/));
    expect(more).toEqual([]);
    expect(only?.getAttribute('aria-label')).toBe('1: fotnote 2 i svaret');
    expect(only?.textContent).toBe('1');
    fireEvent.click(only as HTMLElement);
    expect(onShowUse).toHaveBeenCalledWith(1, { source: nkom, excerpt: nkom.excerpts[1] });
  });

  it('draws no control for the way back at the top: not on a document’s head, nor over the list', () => {
    draw({
      citations: cite('kudos::2021-1', 'kudos::2021-1', 'kudos::2021-2', 'attached:abc:0'),
      onShowUse: () => {},
    });
    for (const head of document.querySelectorAll<HTMLElement>(
      '.uib-sources-head, .uib-sources-document-head',
    ))
      expect(within(head).queryByRole('link')).toBeNull();
    // Every link back is in an excerpt's title line.
    for (const link of screen.getAllByRole('link', { name: /^\d+: fotnote \d/ }))
      expect(link.closest('.uib-sources-excerpt-line')).toBeTruthy();
  });

  it('makes each link back a real link to the footnote’s address, which the app passes', () => {
    draw({
      citations: cite('kudos::2021-1', 'kudos::2021-1'),
      citationHref: (citation) => `#fotnote-${citation}`,
    });
    expect(links(rowOf(/Utdrag 1/)).map((link) => link.getAttribute('href'))).toEqual([
      '#fotnote-0',
      '#fotnote-1',
    ]);
  });

  it('says which answer a link leads to when the thread has several', () => {
    draw({
      citations: cite('kudos::2021-1', 'kudos::2021-1'),
      onShowUse: () => {},
      answerIndex: 1,
      answerCount: 3,
      onAnswerChange: () => {},
    });
    expect(screen.getByRole('link', { name: '2: fotnote 1, andre sted i svar 2' })).toBeTruthy();
  });

  it('pairs every footnote with a numbered excerpt shown, and every numbered excerpt with a footnote', () => {
    const citations = cite('kudos::2021-3', 'kudos::2021-1', 'kudos::2021-3', 'attached:abc:0');
    draw({ citations, onShowUse: () => {} });
    const pairing = pairCitations([nkom, memo], citations);
    const cited = screen
      .getAllByText(/^Utdrag \d+$/)
      .filter((label) => !label.closest<HTMLElement>('.uib-sources-excerpt')?.dataset.uncited);
    expect(cited.map((label) => label.textContent).sort()).toEqual(
      [...new Set(pairing.numbers.values())].map((n) => `Utdrag ${n}`).sort(),
    );
    for (const label of cited) {
      const row = label.closest('.uib-sources-excerpt') as HTMLElement;
      expect(links(row).length).toBeGreaterThan(0);
    }
    // Every footnote leads to a cited excerpt shown with its number, and to no uncited one.
    pairing.targets.forEach((chunk, i) => {
      const n = pairing.numbers.get(chunk ?? '');
      const row = rowOf(new RegExp(`^Utdrag ${n}(:|$)`));
      expect(row.dataset.uncited).toBeUndefined();
      expect(pairing.uses.get(chunk ?? '')).toContain(i);
    });
    expect(pairing.unpaired).toEqual([]);
  });
});

describe('footnotes that name only documents', () => {
  const citations: SourceCitation[] = [{ index: 1 }, { index: 1 }];

  const cardOf = (title: string) =>
    screen
      .getByRole('heading', { name: new RegExp(`${title}$`) })
      .closest('.uib-sources-document') as HTMLElement;

  it('number nothing, neither the documents nor a guessed excerpt, and link nothing back', () => {
    const tildeling: SourceDocument = {
      index: 4,
      title: 'Tildelingsbrev Nkom 2022',
      documentId: 'kudos::2022',
      excerpts: [{ chunkId: 'kudos::2022-1', text: 'Nkom skal rapportere kvartalsvis.' }],
    };
    draw({
      sources: [nkom, tildeling, memo],
      citations: [{ index: 4 }, { index: 1 }, { index: 4 }],
      onShowUse: () => {},
    });
    expect(screen.getByRole('heading', { level: 3, name: tildeling.title })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: nkom.title })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Kilde \d|Utdrag \d/);
    expect(screen.queryByRole('link', { name: /^\d+: fotnote \d/ })).toBeNull();
  });

  it('number nothing even when some footnotes name excerpts', () => {
    draw({ citations: [{ chunkId: 'kudos::2021-1' }, { index: 2 }], onShowUse: () => {} });
    expect(document.body.textContent).not.toMatch(/Kilde \d|Utdrag \d/);
  });

  it('keep the passages, which nothing cites alone, unnumbered and closed behind one button', () => {
    draw({ citations });
    const card = cardOf(nkom.title);
    const toggle = within(card).getByRole('button', { name: 'Vis utdrag fra dokumentet (3)' });
    const passages = card.querySelector('.uib-sources-passages') as HTMLElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(passages.id);
    expect(passages.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(passages.hidden).toBe(false);
    expect(toggle.textContent).toBe('Skjul utdrag fra dokumentet (3)');
    expect(within(passages).queryByText(/^Utdrag \d/)).toBeNull();
  });

  it('show the passages that hold a search hit', () => {
    draw({ citations });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'internkontroll' } });
    expect((cardOf(nkom.title).querySelector('.uib-sources-passages') as HTMLElement).hidden).toBe(
      false,
    );
  });

  it('say which documents no footnote names', () => {
    draw({ citations });
    const card = screen.getByRole('heading', { name: memo.title }).closest('.uib-sources-document');
    expect(within(card as HTMLElement).getByText('Ikke vist til i svaret')).toBeTruthy();
    expect(within(cardOf(nkom.title)).queryByText('Ikke vist til i svaret')).toBeNull();
  });

  it('offer no switch to number documents', () => {
    draw({ citations: cite('kudos::2021-1') });
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('the documents the answer read but cites nowhere, `foldUncited`', () => {
  const report: SourceDocument = {
    index: 3,
    title: 'Tildelingsbrev Nkom 2022',
    documentId: 'kudos::2022',
    excerpts: [{ chunkId: 'kudos::2022-1', text: 'Nkom skal rapportere kvartalsvis.' }],
  };
  const others = () => document.querySelector<HTMLDetailsElement>('details.uib-sources-others');
  const titlesIn = (element: Element | null | undefined) =>
    [...(element?.querySelectorAll('.uib-sources-document-toggle') ?? [])].map(
      (title) => title.textContent,
    );

  it('folds them under «Andre kilder som ble lest (N)», closed, after the documents it cites', () => {
    draw({ sources: [memo, nkom, report], citations: cite('kudos::2021-1'), foldUncited: true });
    const fold = others();
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector('summary')?.textContent).toBe('Andre kilder som ble lest (2)');
    expect(titlesIn(fold)).toEqual([memo.title, report.title]);
    const cited = screen.getByRole('list', { name: 'Kilder' });
    expect(titlesIn(cited)).toEqual([nkom.title]);
    expect(screen.getByRole('list', { name: 'Andre kilder som ble lest' })).toBeTruthy();
  });

  it('folds them by document when the footnotes name only documents, the cited ones first', () => {
    draw({ sources: [memo, report, nkom], citations: [{ index: 1 }], foldUncited: true });
    expect(titlesIn(screen.getByRole('list', { name: 'Kilder' }))).toEqual([nkom.title]);
    expect(titlesIn(others())).toEqual([memo.title, report.title]);
  });

  it('steps through a search’s hits in the order drawn, the cited documents first', () => {
    draw({ sources: [report, nkom], citations: [{ index: 1 }], foldUncited: true });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Nkom' } });
    const current = document.querySelector('.uib-sources-mark[data-current="true"]');
    expect(current?.closest('details')).toBeNull();
    expect(current?.closest('.uib-sources-document')?.textContent).toContain(nkom.title);
  });

  it('folds every one when the answer cites none, with no empty list over them', () => {
    draw({ variant: 'tool', citations: [], foldUncited: true });
    expect(others()?.querySelector('summary')?.textContent).toBe('Andre kilder som ble lest (2)');
    expect(titlesIn(others())).toEqual([nkom.title, memo.title]);
    expect(screen.queryByText('Utdrag svaret bygger på')).toBeNull();
    expect(document.querySelectorAll('ol.uib-sources-documents')).toHaveLength(1);
  });

  it('folds nothing without the answer’s footnotes, or while the answer streams', () => {
    draw({ foldUncited: true });
    expect(others()).toBeNull();
    cleanup();
    draw({ citations: [], answerStatus: 'streaming', foldUncited: true });
    expect(others()).toBeNull();
    expect(titlesIn(screen.getByRole('list', { name: 'Kilder' }))).toEqual([
      nkom.title,
      memo.title,
    ]);
  });

  it('unfolds them for a search hit in one of them, and not for a hit in a cited one', () => {
    draw({ sources: [memo, nkom], citations: [{ index: 1 }], foldUncited: true });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Nkom' } });
    expect(others()?.open).toBe(false);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rutinen' } });
    expect(others()?.open).toBe(true);
  });

  it('unfolds them for a search hit found while the answer streamed, once it ends', () => {
    const props = { sources: [nkom, memo], citations: cite('kudos::2021-1'), foldUncited: true };
    const { rerender } = render(<Sources {...props} answerStatus="streaming" />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rutinen' } });
    expect(others()).toBeNull();
    rerender(<Sources {...props} answerStatus="complete" />);
    expect(others()?.open).toBe(true);
  });

  it('unfolds them for a target in one of them, and moves focus there', async () => {
    draw({
      citations: cite('kudos::2021-1'),
      target: { chunkId: 'attached:abc:0' },
      foldUncited: true,
    });
    await frame();
    expect(others()?.open).toBe(true);
    expect(document.activeElement?.closest('details')).toBe(others());
  });

  it('lists every document together without it, as before', () => {
    draw({ citations: cite('kudos::2021-1') });
    expect(others()).toBeNull();
    expect(titlesIn(screen.getByRole('list', { name: 'Kilder' }))).toEqual([
      nkom.title,
      memo.title,
    ]);
  });
});

describe('following a footnote', () => {
  it('opens and marks the excerpt it names, moves focus there, and goes back on Escape', async () => {
    const onReturn = vi.fn();
    draw({
      citations: cite('kudos::2021-2'),
      target: { chunkId: 'kudos::2021-2' },
      onReturn,
    });
    await frame();
    const row = rowOf(/Internkontroll/);
    expect(row.dataset.active).toBe('true');
    expect(toggleOf(/Internkontroll/).getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(row);
    expect(within(row).getByRole('button', { name: /Tilbake til svaret/ })).toBeTruthy();
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(onReturn).toHaveBeenCalledOnce();
  });

  it('reports a footnote whose excerpt is not shown, and marks nothing else', async () => {
    const onTargetMissing = vi.fn();
    draw({ target: { chunkId: 'kudos::gone' }, onTargetMissing });
    await frame();
    expect(onTargetMissing).toHaveBeenCalledWith({ chunkId: 'kudos::gone' });
    expect(document.querySelector('[data-active]')).toBeNull();
  });

  it('lands on the document’s heading when the target names only the document', async () => {
    draw({ target: { documentId: 'kudos::2021' }, onReturn: () => {} });
    await frame();
    expect(document.activeElement?.textContent).toBe(nkom.title);
    expect(screen.getByRole('button', { name: /Tilbake til svaret/ })).toBeTruthy();
  });

  it('follows a target once, so new sources with the target still held move no focus', async () => {
    const target = { documentId: 'kudos::2021' };
    const { rerender } = render(<Sources sources={[nkom, memo]} target={target} />);
    await frame();
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    // Another answer's sources: every card remounts, with the same target object still passed.
    const again = { ...nkom, excerpts: nkom.excerpts.slice(0, 1) };
    rerender(<Sources sources={[again, memo]} target={target} />);
    await frame();
    expect(document.activeElement).toBe(outside);
    // A new target object, as a new footnote press gives, is followed.
    rerender(<Sources sources={[again, memo]} target={{ documentId: 'kudos::2021' }} />);
    await frame();
    expect(document.activeElement?.textContent).toBe(nkom.title);
    outside.remove();
  });
});

describe('the cards and the search', () => {
  it('lets every document card be closed', () => {
    draw();
    const head = screen.getByRole('button', { name: nkom.title });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(head.getAttribute('aria-controls') ?? '')?.hidden).toBe(true);
  });

  it('finds words across the excerpts, opens the rows that hold them, and counts the hits', () => {
    draw();
    fireEvent.change(screen.getByLabelText('Søk i kildene'), { target: { value: 'dfø' } });
    expect(screen.getByText('1 av 1 treff')).toBeTruthy();
    expect(toggleOf(/Internkontroll/).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('mark.uib-sources-mark')?.textContent).toBe('DFØ');
  });

  it('gives the reader’s own document no link, and says why', () => {
    draw();
    expect(
      screen.getByText('Bare du har dette dokumentet, så det finnes ingen lenke til det.'),
    ).toBeTruthy();
  });

  it('shows the document and chunk ids behind the info control', () => {
    draw({ details: true });
    const info = screen.getByRole('button', { name: `Detaljer om ${nkom.title}` });
    const region = document.getElementById(info.getAttribute('aria-controls') ?? '');
    expect(region?.hidden).toBe(true);
    fireEvent.click(info);
    expect(region?.hidden).toBe(false);
    expect(within(region as HTMLElement).getByText(/kudos::2021-3/)).toBeTruthy();
  });

  it('tells two documents with one title apart by their order, never by their ids', () => {
    render(
      <Sources
        sources={[
          { ...nkom, documentId: 'kudos:eadad713-5b1e-4f0e-9d2c-1a2b3c4d5e6f' },
          { ...nkom, documentId: 'kudos::90777', excerpts: [] },
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: `${nkom.title}, dokument 1` })).toBeTruthy();
    expect(screen.getByRole('heading', { name: `${nkom.title}, dokument 2` })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/eadad713|90777/);
  });
});

describe('one answer at a time', () => {
  const stepper = (index: number, onAnswerChange = vi.fn()) =>
    draw({ answerIndex: index, answerCount: 3, onAnswerChange });

  it('says which answer’s sources these are, of how many, and steps with «Forrige» and «Neste»', () => {
    const onAnswerChange = vi.fn();
    stepper(1, onAnswerChange);
    const count = screen.getByText('Kilder til svar 2 av 3', { selector: 'p' });
    expect(count.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('Kilder til svar 2 av 3', { selector: 'output' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige svar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neste svar' }));
    expect(onAnswerChange.mock.calls).toEqual([[0], [2]]);
  });

  it('keeps the step at an end focusable but inert, so focus stays where the reader pressed', () => {
    const onAnswerChange = vi.fn();
    stepper(0, onAnswerChange);
    const previous = screen.getByRole('button', { name: 'Forrige svar' });
    expect(previous.getAttribute('aria-disabled')).toBe('true');
    expect(previous.hasAttribute('disabled')).toBe(false);
    fireEvent.click(previous);
    expect(onAnswerChange).not.toHaveBeenCalled();
  });

  it('says the new answer in a live region that is in the page from the start', () => {
    const { rerender } = draw({ answerIndex: 0, answerCount: 1, onAnswerChange: () => {} });
    const region = document.querySelector('output') as HTMLElement;
    expect(region.textContent).toBe('');
    rerender(
      <Sources
        sources={[nkom]}
        corpus="Kudos"
        answerIndex={1}
        answerCount={2}
        onAnswerChange={() => {}}
      />,
    );
    expect(document.querySelector('output')).toBe(region);
    expect(region.textContent).toBe('Kilder til svar 2 av 2');
  });

  it('draws no steps for a thread with one answer, or when the app cannot change answer', () => {
    draw({ answerIndex: 0, answerCount: 1, onAnswerChange: () => {} });
    expect(screen.queryByRole('button', { name: 'Neste svar' })).toBeNull();
    cleanup();
    draw({ answerIndex: 0, answerCount: 3 });
    expect(screen.queryByRole('button', { name: 'Neste svar' })).toBeNull();
  });

  it('starts a fresh search on another answer', () => {
    const { rerender } = draw({ answerIndex: 0, answerCount: 2, onAnswerChange: () => {} });
    const field = screen.getByRole('searchbox') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'internkontroll' } });
    expect(field.value).toBe('internkontroll');
    rerender(
      <Sources
        sources={[nkom, memo]}
        corpus="Kudos"
        answerIndex={1}
        answerCount={2}
        onAnswerChange={() => {}}
      />,
    );
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('keeps the steps when the answer on screen has no sources, since stepping back is the point', () => {
    draw({ sources: [], answerIndex: 1, answerCount: 2, onAnswerChange: () => {} });
    expect(screen.getByRole('button', { name: 'Forrige svar' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Ingen kilder til dette svaret' })).toBeTruthy();
  });
});

describe('a panel with no sources says why', () => {
  const titleFor = (props: Partial<SourcesProps>) => {
    cleanup();
    draw({ sources: [], ...props });
    return screen.getByRole('heading', { level: 3 }).textContent;
  };

  it('per what became of the answer', () => {
    expect(titleFor({ answerStatus: 'unasked' })).toBe('Ingen kilder ennå');
    expect(titleFor({ answerStatus: 'complete' })).toBe('Ingen kilder til dette svaret');
    expect(titleFor({})).toBe('Ingen kilder til dette svaret');
    expect(titleFor({ answerStatus: 'aborted' })).toBe('Svaret ble avbrutt før kildene kom');
    expect(titleFor({ answerStatus: 'failed' })).toBe('Svaret kom ikke fram');
    expect(titleFor({ answerStatus: 'clarification', assistantName: 'Kunnskapsassistenten' })).toBe(
      'Kunnskapsassistenten spurte om en avklaring',
    );
  });

  it('names the corpus before the first question, and with no answer yet draws no search', () => {
    draw({ sources: undefined, answerStatus: 'unasked' });
    expect(document.body.textContent).toContain(
      'Hvert utdrag er et sitat fra et dokument på Kudos, med samme nummer som markøren i svaret.',
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.querySelector('.uib-sources-disclaimer')).toBeNull();
  });

  it('tells sources lost on the way to the store from an answer that cited none', () => {
    const lost = () => {
      cleanup();
      draw({ sources: [], answerStatus: 'complete', citations: cite('kudos::2021-1') });
      return document.body.textContent;
    };
    expect(lost()).toContain('Kildene er ikke lagret for denne samtalen');
    expect(lost()).toContain('Svaret viser til utdrag, men de ble ikke lagret');
    cleanup();
    draw({ sources: [], answerStatus: 'complete', sourcesNotStored: true });
    expect(document.body.textContent).toContain('Kildene blir ikke lagret sammen med samtalen.');
  });

  it('shows the loading state while the answer is still on its way', () => {
    draw({ sources: undefined, answerStatus: 'streaming' });
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    // «Kilder» only: no empty state under it.
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Kilder',
    ]);
  });

  it('says the answer is being checked instead of drawing skeletons while the checks run', () => {
    draw({ sources: undefined, answerStatus: 'checking' });
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
      'Kontrollerer svaret mot kildene',
    );
  });

  it('says a plan has no sources yet, never that the answer has none', () => {
    draw({ sources: [], answerStatus: 'plan' });
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Ingen kilder ennå');
    expect(document.body.textContent).not.toContain('Ingen kilder til dette svaret');
  });

  it('draws nothing when the app passes neither sources nor a status', () => {
    const { container } = draw({ sources: undefined });
    expect(container.innerHTML).toBe('');
  });
});

describe('the catalogue', () => {
  it('speaks English when the reader does', () => {
    render(
      <InLocale locale="en">
        <Sources sources={[nkom]} citations={cite('kudos::2021-1')} onShowUse={() => {}} />
      </InLocale>,
    );
    expect(screen.getByRole('heading', { name: /Excerpt 1.*Ressursbruk/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: '1: footnote 1 in the answer' })).toBeTruthy();
  });

  it('has an English text for every Norwegian one', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });

  it('keeps its words to itself, out of the shared catalogue that Approach loads', () => {
    expect(Object.keys(nb)).toEqual(['sources']);
    expect(sharedNb).not.toHaveProperty('sources');
  });
});

describe('the dev boards’ «Kilder» tool, `variant="tool"` (dev-kilder-hoyre)', () => {
  it('names the search «Søk i utdragene» in the field, and the list «Utdrag svaret bygger på»', () => {
    draw({ variant: 'tool', title: false, citations: cite('kudos::2021-1') });
    const field = screen.getByRole('searchbox', { name: 'Søk i utdragene' });
    expect(field.getAttribute('placeholder')).toBe('Søk i utdragene');
    expect(document.querySelector('.uib-sources-search label')?.className).toContain('ds-sr-only');
    expect(screen.getByRole('list', { name: 'Utdrag svaret bygger på' })).toBeTruthy();
  });

  it('titles a cited excerpt by its section, with its links back, and one without a section «Utdrag N»', () => {
    draw({
      variant: 'tool',
      citations: cite('kudos::2021-1', 'kudos::2021-3'),
      onShowUse: () => {},
    });
    const bySection = screen.getByRole('heading', {
      name: 'Utdrag 1: Ressursbruk og måloppnåelse',
    });
    expect(bySection.querySelector('.uib-sources-excerpt-number')?.textContent).toBe(
      'Ressursbruk og måloppnåelse',
    );
    expect(within(bySection).getByRole('link', { name: '1: fotnote 1 i svaret' })).toBeTruthy();
    expect(bySection.textContent).not.toContain('Utdrag 1');
    expect(screen.getByRole('heading', { name: 'Utdrag 2' })).toBeTruthy();
  });

  it('shows a document’s excerpts in its card when the footnotes name only documents', () => {
    draw({ variant: 'tool', citations: [{ index: 1 }] });
    expect(screen.queryByRole('button', { name: /Vis utdrag fra dokumentet/ })).toBeNull();
    expect(document.querySelector('.uib-sources-passages')).toBeNull();
    expect(document.querySelectorAll('.uib-sources-excerpt').length).toBe(4);
  });

  it('leaves the panel as it was without the variant', () => {
    draw({ citations: cite('kudos::2021-1') });
    expect(screen.getByRole('searchbox', { name: 'Søk i kildene' })).toBeTruthy();
    expect(screen.queryByText('Utdrag svaret bygger på')).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Utdrag 1: Ressursbruk og måloppnåelse' }).textContent,
    ).toContain('Utdrag 1');
  });
});

describe('the words a footnote rests on', () => {
  const findings: SourceDocument = {
    index: 3,
    title: 'Evaluering av E6 Ranheim–Værnes',
    documentId: 'kudos:842734b0',
    excerpts: [
      {
        chunkId: 'kudos:842734b0-12',
        text: '# 7. Hovedfunn\n\nHovedfunnene er inndelt i tre deler. Valget av **kontraktstrategi** var en direkte årsak, jf. kap. 5. Makspris ble satt for lavt.\n\n| Post | 2023 |\n| --- | --- |\n| Drift | 1 204 |',
        position: 12,
      },
    ],
  };
  const quote = (exact: string, prefix = '', suffix = '') => ({
    type: 'TextQuoteSelector' as const,
    exact,
    prefix,
    suffix,
  });
  const marks = () =>
    [...document.querySelectorAll('mark.uib-sources-cited')].map((m) => m.textContent).join('');

  it('«Kilder» marks the quoted words in the excerpt a footnote opens', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{
          chunkId: 'kudos:842734b0-12',
          quote: quote(
            'Valget av **kontraktstrategi** var en direkte årsak, jf. kap. 5.',
            'tre deler. ',
            ' Makspris',
          ),
        }}
      />,
    );
    await frame();

    expect(marks()).toBe('Valget av kontraktstrategi var en direkte årsak, jf. kap. 5.');
  });

  it('marks a cited table row', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{ chunkId: 'kudos:842734b0-12', quote: quote('| Drift | 1 204 |') }}
      />,
    );
    await frame();

    expect(marks()).toBe('Drift1\u00a0204');
    expect(document.querySelector('mark.uib-sources-cited')?.closest('td')).not.toBeNull();
  });

  it('marks a cited figure in a table cell', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{ chunkId: 'kudos:842734b0-12', quote: quote('1 204') }}
      />,
    );
    await frame();

    expect(marks()).toBe('1\u00a0204');
  });

  it('«Kilder» shows the excerpt unmarked when the marker has no quote', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{ chunkId: 'kudos:842734b0-12' }}
      />,
    );
    await frame();

    expect(document.querySelector('mark')).toBeNull();
  });

  it('marks nothing when the quoted words are not in the excerpt', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{ chunkId: 'kudos:842734b0-12', quote: quote('Ord som ikke står der.') }}
      />,
    );
    await frame();

    expect(document.querySelector('mark')).toBeNull();
  });

  it('a search highlight and a citation highlight in the same excerpt both show', async () => {
    render(
      <Sources
        sources={[findings]}
        citations={cite('kudos:842734b0-12')}
        target={{
          chunkId: 'kudos:842734b0-12',
          quote: quote('Valget av **kontraktstrategi** var en direkte årsak, jf. kap. 5.'),
        }}
      />,
    );
    await frame();
    fireEvent.change(screen.getByLabelText('Søk i kildene'), { target: { value: 'årsak' } });

    expect(document.querySelector('mark.uib-sources-mark')?.textContent).toBe('årsak');
    expect(marks()).toBe('Valget av kontraktstrategi var en direkte , jf. kap. 5.');
  });

  it('marks the copy the prefix names when the same words are in the excerpt twice', async () => {
    const twice: SourceDocument = {
      ...findings,
      excerpts: [
        {
          chunkId: 'kudos:842734b0-12',
          text: '- Det gjelder **lønn**.\n- Annet.\n- Det gjelder **lønn**.',
          position: 12,
        },
      ],
    };
    render(
      <Sources
        sources={[twice]}
        citations={cite('kudos:842734b0-12')}
        target={{
          chunkId: 'kudos:842734b0-12',
          quote: quote('- Det gjelder **lønn**.', '- Annet.\n', ''),
        }}
      />,
    );
    await frame();

    const html = document.querySelector('.uib-sources-quote')?.innerHTML ?? '';
    expect(html.indexOf('uib-sources-cited')).toBeGreaterThan(html.indexOf('Annet.'));
    expect(marks()).toBe('Det gjelder lønn.');
  });
});

describe('a source from a tool with its own data (#758)', () => {
  const sum: SourceDocument = {
    index: 1,
    title: 'Statsregnskapet (DFØ), 2022: sum',
    url: 'https://statsregnskapet.dfo.no/',
    documentId: 'tool:ab12cd34:1',
    kind: 'lookup',
    excerpts: [
      {
        chunkId: 'tool:ab12cd34:1',
        text: '| Måned | Utgifter |\n| --- | --- |\n| 2022-12 | 245 913,00 kr |\n\nKilde: Statsregnskapet (DFØ), 2022.',
      },
    ],
  };

  it('tells two tool entries with the same title apart by their order, never by their id', () => {
    const uncited = { ...sum, index: undefined };
    const again: SourceDocument = {
      ...uncited,
      documentId: 'tool:ab12cd34:2',
      excerpts: [{ chunkId: 'tool:ab12cd34:2', text: 'Utgifter: 1 kr' }],
    };
    render(<Sources sources={[uncited, again]} corpus="Kudos" />);

    expect(screen.getByRole('heading', { level: 3, name: `${sum.title} (1)` })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: `${sum.title} (2)` })).toBeTruthy();
    expect(document.body.textContent).not.toContain('tool:');
  });

  it('draws a tool entry as «Oppslag n» with its Markdown table', () => {
    render(
      <Sources
        sources={[sum, { ...nkom, index: 2 }]}
        corpus="Kudos"
        citations={cite('tool:ab12cd34:1', 'kudos::2021-1')}
      />,
    );

    expect(screen.getByRole('heading', { level: 4, name: /^Oppslag 1/ })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: /^Utdrag 2/ })).toBeTruthy();
    fireEvent.click(toggleOf(/^Oppslag 1/));
    expect(within(rowOf(/^Oppslag 1/)).getByRole('table')).toBeTruthy();
    expect(within(rowOf(/^Oppslag 1/)).getByRole('cell', { name: '245 913,00 kr' })).toBeTruthy();
  });

  it("puts a tool entry's table in a named box that scrolls sideways, so its amounts do not break", () => {
    render(<Sources sources={[sum]} corpus="Kudos" citations={cite('tool:ab12cd34:1')} />);
    fireEvent.click(toggleOf(/^Oppslag 1/));

    const box = within(rowOf(/^Oppslag 1/)).getByRole('group', {
      name: 'Tabell fra Statsregnskapet (DFØ), 2022: sum',
    });
    expect(box.classList.contains('uib-markdown-table-scroll')).toBe(true);
    expect(within(box).getByRole('table')).toBeTruthy();
  });

  it("puts an open document excerpt's table in a named box that scrolls sideways", () => {
    const table: SourceDocument = {
      ...nkom,
      excerpts: [
        {
          chunkId: 'kudos::2021-1',
          text: '| År | 2022 | 2023 |\n|---|--:|--:|\n| Lønn | 640 120 | 671 004 |',
          heading: 'Lønn',
        },
      ],
    };
    render(<Sources sources={[table]} corpus="Kudos" citations={cite('kudos::2021-1')} />);
    expect(within(rowOf(/^Utdrag 1/)).queryByRole('group')).toBeNull();
    fireEvent.click(toggleOf(/^Utdrag 1/));

    const box = within(rowOf(/^Utdrag 1/)).getByRole('group', {
      name: `Tabell fra ${nkom.title}`,
    });
    expect(box.classList.contains('uib-markdown-table-scroll')).toBe(true);
    expect(within(box).getByRole('cell', { name: '671\u00a0004' })).toBeTruthy();
  });

  it('names each of two tables in an open document excerpt by its number', () => {
    const tables: SourceDocument = {
      ...nkom,
      excerpts: [{ chunkId: 'kudos::2021-1', text: '| a | 1 |\n\nTekst.\n\n| b | 2 |' }],
    };
    render(<Sources sources={[tables]} corpus="Kudos" citations={cite('kudos::2021-1')} />);
    fireEvent.click(toggleOf(/^Utdrag 1/));
    expect(screen.getByRole('group', { name: `Tabell 1 av 2 fra ${nkom.title}` })).toBeTruthy();
    expect(screen.getByRole('group', { name: `Tabell 2 av 2 fra ${nkom.title}` })).toBeTruthy();
  });

  it("keeps a closed tool entry's table out of the tab order, in no named box", () => {
    render(<Sources sources={[sum]} corpus="Kudos" citations={cite('tool:ab12cd34:1')} />);

    expect(within(rowOf(/^Oppslag 1/)).queryByRole('group')).toBeNull();
  });

  it('names a lone tool entry by its title alone when a document has the same title', () => {
    const uncited = { ...sum, index: undefined };
    render(<Sources sources={[{ ...nkom, title: sum.title }, uncited]} corpus="Kudos" />);

    expect(screen.getAllByRole('heading', { level: 3, name: sum.title })).toHaveLength(1);
    expect(screen.queryByRole('heading', { level: 3, name: `${sum.title} (1)` })).toBeNull();
  });

  it("names two same-titled tool entries' tables by their own names", () => {
    const again: SourceDocument = {
      ...sum,
      index: 2,
      documentId: 'tool:ab12cd34:2',
      excerpts: [{ chunkId: 'tool:ab12cd34:2', text: sum.excerpts[0]?.text ?? '' }],
    };
    render(
      <Sources
        sources={[sum, again]}
        corpus="Kudos"
        citations={cite('tool:ab12cd34:1', 'tool:ab12cd34:2')}
      />,
    );
    fireEvent.click(toggleOf(/^Oppslag 1/));
    fireEvent.click(toggleOf(/^Oppslag 2/));

    expect(
      within(rowOf(/^Oppslag 1/)).getByRole('group', { name: `Tabell fra ${sum.title} (1)` }),
    ).toBeTruthy();
    expect(
      within(rowOf(/^Oppslag 2/)).getByRole('group', { name: `Tabell fra ${sum.title} (2)` }),
    ).toBeTruthy();
  });

  it('says quotes or data in the footer when a tool entry is listed', () => {
    const footer = () => document.querySelector('.uib-sources-disclaimer')?.textContent;

    render(<Sources sources={[nkom, sum]} corpus="Kudos" />);
    expect(footer()).toBe(
      'All tekst er sitater fra dokumentene fra Kudos eller hentet uendret fra dataene. Ikke generert av kunstig intelligens.',
    );
    cleanup();
    render(<Sources sources={[nkom]} corpus="Kudos" />);
    expect(footer()).toBe(
      'All tekst er sitater fra dokumentene fra Kudos. Ikke generert av kunstig intelligens.',
    );
    cleanup();
    render(
      <InLocale locale="en">
        <Sources sources={[sum]} />
      </InLocale>,
    );
    expect(footer()).toBe(
      'All text is quoted from the documents or taken unchanged from the data. Not generated by artificial intelligence.',
    );
  });

  it('names a tool entry the answer does not cite «Oppslag», and its link the data, not a document or a tool result', () => {
    render(<Sources sources={[sum, { ...nkom, index: undefined }]} corpus="Kudos" />);
    const card = screen
      .getByRole('heading', { level: 3, name: sum.title })
      .closest('.uib-sources-document') as HTMLElement;

    expect(within(card).getByRole('link', { name: /^Åpne dataene hos kilden, / })).toBeTruthy();
    expect(within(card).queryByText(/Les dokumentet/)).toBeNull();
    expect(within(card).queryByText(/Utdrag/)).toBeNull();
    expect(within(card).getByText('Oppslag')).toBeTruthy();
    expect(within(card).queryByText(/Svar fra verktøyet|ikke et dokument/)).toBeNull();
  });

  it('offers «Vis i dokumentet» on a tool entry too, so a lookup opens in the document view like a document', () => {
    render(
      <Sources
        sources={[sum, { ...nkom, index: 2 }]}
        corpus="Kudos"
        citations={cite('tool:ab12cd34:1', 'kudos::2021-1')}
        excerptActions={() => <button>Vis i dokumentet</button>}
      />,
    );
    fireEvent.click(toggleOf(/^Oppslag 1/));
    fireEvent.click(toggleOf(/^Utdrag 2/));

    expect(
      within(rowOf(/^Oppslag 1/)).getByRole('button', { name: 'Vis i dokumentet' }),
    ).toBeTruthy();
    expect(
      within(rowOf(/^Utdrag 2/)).getByRole('button', { name: 'Vis i dokumentet' }),
    ).toBeTruthy();
  });
});

describe("the person's own documents (#1377)", () => {
  const kept = (id: string): SourceDocument => ({
    title: 'Eget dokument',
    documentId: id,
    own: 'kept',
    excerpts: [{ chunkId: `${id}#0`, text: 'Tekst.' }],
  });

  it('two kept documents with the same title are still told apart by their order', () => {
    expect(distinctNames([kept('k1'), kept('k2')], (title, n) => `${title} (${n})`)).toEqual([
      'Eget dokument (1)',
      'Eget dokument (2)',
    ]);
  });

  it("a kept document's card says it is the person's own", () => {
    render(<Sources sources={[kept('k1')]} corpus="Kudos" />);

    expect(screen.getAllByText('Ditt dokument').length).toBeGreaterThan(0);
  });
});
