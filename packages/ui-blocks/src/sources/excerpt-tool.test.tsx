// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceCitation } from './pairing.js';
import { Sources, type SourcesProps } from './Sources.js';
import type { SourceDocument } from './types.js';

document.getAnimations ??= () => [];
afterEach(cleanup);

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

const r2021: SourceDocument = {
  index: 1,
  title: 'Årsrapport Nkom 2021',
  documentId: 'kudos::2021',
  publishedAt: '2022-03-01',
  documentType: 'Årsrapport',
  excerpts: [
    {
      chunkId: 'kudos::2021-1',
      text: 'Nkoms totale utgiftsbevilgning for 2021 var på 594,2 mill. kroner.',
      heading: 'Del III › Ressursbruk og måloppnåelse',
      page: 32,
      pageEnd: 33,
    },
    {
      chunkId: 'kudos::2021-2',
      text: 'Arbeidet med internkontroll tar utgangspunkt i veilederne fra DFØ.',
      heading: 'Internkontroll og risikovurdering',
      page: 41,
    },
  ],
};

const r2022: SourceDocument = {
  index: 2,
  title: 'Årsrapport Nkom 2022',
  documentId: 'kudos::2022',
  excerpts: [{ chunkId: 'kudos::2022-1', text: 'Se tabell 3.1.', heading: 'Ressursbruk' }],
};

const r2023: SourceDocument = {
  index: 3,
  title: 'Årsrapport Nkom 2023',
  documentId: 'kudos::2023',
  excerpts: [{ chunkId: 'kudos::2023-1', text: 'Et kapittel om ressursbruk.' }],
};

const cite = (...chunks: string[]): SourceCitation[] => chunks.map((chunkId) => ({ chunkId }));

// Footnotes 1 and 4 cite the same excerpt.
const citations = cite('kudos::2021-1', 'kudos::2022-1', 'kudos::2021-2', 'kudos::2021-1');

const Host = (props: Partial<SourcesProps> & { start?: number | undefined }) => {
  const { start, ...rest } = props;
  const [footnote, setFootnote] = useState<number | undefined>(start);
  return (
    <Sources
      variant="tool"
      title={false}
      disclaimer={false}
      sources={[r2021, r2022, r2023]}
      citations={citations}
      answerStatus="complete"
      footnote={footnote}
      onFootnoteChange={setFootnote}
      {...rest}
    />
  );
};

const rows = () => [...document.querySelectorAll<HTMLElement>('button.uib-sources-ex-row')];
const labels = () => rows().map((row) => row.getAttribute('aria-label'));
const group = (name: string) => screen.getByRole('region', { name });

describe('the excerpts in Kilder (dev-kilder-hoyre-h1b)', () => {
  it('lists each cited excerpt once under its document, in the order of its first footnote', () => {
    render(<Host />);
    const base = group('Fra kunnskapsbasen');
    expect(
      within(base)
        .getAllByRole('heading', { level: 4 })
        .map((heading) => heading.textContent),
    ).toEqual(['Årsrapport Nkom 2021', 'Årsrapport Nkom 2022']);
    expect(labels()).toEqual([
      'Fotnoter 1 og 4: Ressursbruk og måloppnåelse, Årsrapport Nkom 2021, (side 32–33)',
      'Fotnote 3: Internkontroll og risikovurdering, Årsrapport Nkom 2021, (side 41)',
      'Fotnote 2: Ressursbruk, Årsrapport Nkom 2022',
    ]);
  });

  it('shows the keyboard focus on each row with Designsystemet’s inset focus', () => {
    render(<Host />);
    expect(rows().length).toBeGreaterThan(0);
    for (const row of rows()) expect(row.classList.contains('ds-focus--inset')).toBe(true);
  });

  it('gives a row its footnotes on top, its heading, a preview and «(Side N)» on a line of its own', () => {
    render(<Host />);
    const [first] = rows() as [HTMLElement];
    expect(first.querySelector('.uib-sources-ex-label')?.textContent).toBe('Fotnoter');
    expect([...first.querySelectorAll('.uib-sources-ex-number')].map((n) => n.textContent)).toEqual(
      ['1', '4'],
    );
    expect(first.querySelector('.uib-sources-ex-title')?.textContent).toBe(
      'Ressursbruk og måloppnåelse',
    );
    expect(first.querySelector('.uib-sources-ex-preview')?.textContent).toContain('594,2');
    expect(first.querySelector('.uib-sources-ex-page')?.textContent).toBe('(Side 32–33)');
    expect(rows()[2]?.querySelector('.uib-sources-ex-page')).toBeNull();
  });

  it('puts the person’s own documents first, under «Fra dine dokumenter», marked «Lastet opp av deg»', () => {
    const own: SourceDocument = {
      index: 1,
      title: 'Innspill til nasjonal KI-strategi',
      documentId: 'attached:abc',
      own: 'conversation',
      excerpts: [
        { chunkId: 'attached:abc:s1', text: 'Vi støtter.', heading: '2 Kompetanse', page: 2 },
      ],
    };
    render(<Host sources={[r2021, own]} citations={cite('kudos::2021-1', 'attached:abc:s1')} />);

    const sections = screen
      .getAllByRole('region')
      .map((section) => section.getAttribute('aria-labelledby'));
    expect(sections).toHaveLength(2);
    const [mine, base] = screen.getAllByRole('region') as [HTMLElement, HTMLElement];
    expect(within(mine).getByRole('heading', { level: 3 }).textContent).toBe('Fra dine dokumenter');
    expect(within(base).getByRole('heading', { level: 3 }).textContent).toBe('Fra kunnskapsbasen');
    expect(within(mine).getByRole('img', { name: 'Lastet opp av deg' })).toBeTruthy();
    expect(within(base).queryByRole('img', { name: 'Lastet opp av deg' })).toBeNull();
    expect(labels()[0]).toContain('2 Kompetanse');
  });

  it('a searched or kept own file is marked by its own field, whatever its id', () => {
    const kept: SourceDocument = {
      index: 1,
      title: 'Eget dokument',
      documentId: '@kept::k1',
      own: 'kept',
      excerpts: [{ chunkId: '@kept::k1#0', text: 'Ferieplan.', page: 3 }],
    };
    render(<Host sources={[kept]} citations={cite('@kept::k1#0')} />);
    expect(
      within(group('Fra dine dokumenter')).getByRole('img', { name: 'Lastet opp av deg' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Fra kunnskapsbasen' })).toBeNull();
  });

  it('an excerpt with no heading is titled «Utdrag» (#1377)', () => {
    render(<Host sources={[r2023]} citations={cite('kudos::2023-1')} />);
    expect(rows()[0]?.querySelector('.uib-sources-ex-title')?.textContent).toBe('Utdrag');
  });

  it('draws no search, no fold of the sources nothing cites and no choice of scope for one answer', () => {
    render(<Host />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByText(/Andre kilder som ble lest/)).toBeNull();
    expect(screen.queryByText('Årsrapport Nkom 2023')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Hele tråden' })).toBeNull();
  });

  it('opens an excerpt whole from its row, at its first footnote, with the focus on its document', async () => {
    render(<Host />);
    fireEvent.click(rows()[0] as HTMLElement);
    await frame();
    expect(screen.getByText('Utdrag 1 av 3')).toBeTruthy();
    const title = screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2021' });
    expect(document.activeElement).toBe(title);
    expect(
      screen.getByRole('heading', { level: 4, name: 'Ressursbruk og måloppnåelse' }),
    ).toBeTruthy();
    expect(screen.getByText(/594,2 mill\. kroner/)).toBeTruthy();
  });

  it('puts the table of an excerpt shown whole in a named box that scrolls sideways', () => {
    const table: SourceDocument = {
      ...r2021,
      excerpts: [
        {
          chunkId: 'kudos::2021-1',
          text: '| Lønn | 640 120 | 671 004 |\n| Sum | 802 380 | 841 495 |',
        },
      ],
    };
    render(<Host start={0} sources={[table]} citations={cite('kudos::2021-1')} />);
    const box = screen.getByRole('group', { name: 'Tabell fra Årsrapport Nkom 2021' });
    expect(box.classList.contains('uib-markdown-table-scroll')).toBe(true);
    expect(within(box).getByRole('cell', { name: '841\u00a0495' })).toBeTruthy();
  });

  it('previews a table excerpt with its cells set apart and its rows and items on lines of their own', () => {
    const table: SourceDocument = {
      ...r2021,
      excerpts: [
        {
          chunkId: 'kudos::2021-1',
          text: '| Lønn | 640 120 | 671 004 |\n| Sum | 802 380 | 841 495 |',
        },
        { chunkId: 'kudos::2021-2', text: '- Første punkt\n- Andre punkt' },
      ],
    };
    render(<Host sources={[table]} citations={cite('kudos::2021-1', 'kudos::2021-2')} />);
    const [first, second] = rows().map((row) => row.querySelector('.uib-sources-ex-preview'));
    expect(first?.textContent).toBe(
      'Lønn · 640\u00a0120 · 671\u00a0004\nSum · 802\u00a0380 · 841\u00a0495',
    );
    expect(second?.textContent).toBe('Første punkt\nAndre punkt');
  });

  it('names each of two tables in one excerpt by its number', () => {
    const tables: SourceDocument = {
      ...r2021,
      excerpts: [{ chunkId: 'kudos::2021-1', text: '| a | 1 |\n\nTekst.\n\n| b | 2 |' }],
    };
    render(<Host start={0} sources={[tables]} citations={cite('kudos::2021-1')} />);
    expect(
      screen.getByRole('group', { name: 'Tabell 1 av 2 fra Årsrapport Nkom 2021' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('group', { name: 'Tabell 2 av 2 fra Årsrapport Nkom 2021' }),
    ).toBeTruthy();
  });

  it('offers no «Meld fra om feil kilde» and no line of where the excerpt is used, in an excerpt shown whole', () => {
    render(<Host start={0} />);
    expect(screen.queryByText(/Meld fra/)).toBeNull();
    expect(screen.queryByText(/Brukt (ved|i)/)).toBeNull();
  });

  it('gives an excerpt shown whole its document type, year and pages, as «Årsrapport, 2022 (side 32–33)»', () => {
    render(<Host start={0} />);
    expect(screen.getByText('Årsrapport, 2022 (side 32–33)')).toBeTruthy();
  });

  it('leaves out of the line under the document what the source does not give', () => {
    render(<Host start={1} />);
    expect(screen.queryByText(/side /)).toBeNull();
    cleanup();
    render(<Host start={2} sources={[{ ...r2021, documentType: undefined }, r2022, r2023]} />);
    expect(screen.getByText('2022 (side 41)')).toBeTruthy();
  });

  it('steps through the excerpts in the order the list draws them, and wraps at both ends', () => {
    render(<Host start={0} />);
    const next = screen.getByRole('button', { name: 'Neste utdrag' });
    const previous = screen.getByRole('button', { name: 'Forrige utdrag' });
    fireEvent.click(next);
    expect(screen.getByText('Utdrag 2 av 3')).toBeTruthy();
    expect(
      screen.getByRole('heading', { level: 4, name: 'Internkontroll og risikovurdering' }),
    ).toBeTruthy();
    fireEvent.click(next);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2022' })).toBeTruthy();
    fireEvent.click(next);
    expect(screen.getByText('Utdrag 1 av 3')).toBeTruthy();
    fireEvent.click(previous);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
  });

  it('steps past a footnote whose excerpt never arrived', () => {
    render(<Host start={0} citations={cite('kudos::2021-1', 'kudos::lost', 'kudos::2022-1')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Neste utdrag' }));
    expect(screen.getByText('Utdrag 2 av 2')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2022' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige utdrag' }));
    expect(screen.getByText('Utdrag 1 av 2')).toBeTruthy();
  });

  it('goes back to all sources with the focus on the row it came from', async () => {
    render(<Host start={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Alle kilder' }));
    await frame();
    expect(document.activeElement).toBe(rows()[1]);
  });

  it('gives the focus to the row it came from even after a step that had nowhere to go', async () => {
    render(<Host start={0} citations={cite('kudos::2021-1')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Neste utdrag' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alle kilder' }));
    await frame();
    fireEvent.click(rows()[0] as HTMLElement);
    await frame();
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2021' }),
    );
  });

  it('gives the year a document was published as the Kildeliste does, in UTC', () => {
    const late = { ...r2021, publishedAt: '2021-12-31T23:30:00Z' };
    render(<Host start={0} sources={[late, r2022, r2023]} />);
    expect(screen.getByText('Årsrapport, 2021 (side 32–33)')).toBeTruthy();
  });

  it('goes back to the answer on Escape', () => {
    const back = vi.fn();
    render(<Host start={1} onReturn={back} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Neste utdrag' }), { key: 'Escape' });
    expect(back).toHaveBeenCalledOnce();
  });

  it('offers «Åpne i dokumentvisning» only when the app can open the document', () => {
    const open = vi.fn();
    render(<Host start={1} onOpenDocument={open} />);
    fireEvent.click(screen.getByRole('button', { name: 'Åpne i dokumentvisning' }));
    expect(open).toHaveBeenCalledWith({ source: r2022, excerpt: r2022.excerpts[0] });
    cleanup();
    render(<Host start={1} />);
    expect(screen.queryByRole('button', { name: 'Åpne i dokumentvisning' })).toBeNull();
  });

  it('keeps the footnote shown when the same answer’s sources come again', () => {
    const { rerender } = render(<Host start={1} />);
    rerender(<Host start={1} sources={[{ ...r2021 }, { ...r2022 }, { ...r2023 }]} />);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
  });

  it('keeps the documents’ cards when the footnotes name only documents', () => {
    render(<Host citations={[{ index: 1, documentId: 'kudos::2021' }]} />);
    expect(rows()).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Årsrapport Nkom 2021' })).toBeTruthy();
  });

  it('keeps the documents’ cards for an app that does not hold the footnote shown', () => {
    render(
      <Sources
        variant="tool"
        sources={[r2021, r2022]}
        citations={citations}
        answerStatus="complete"
      />,
    );
    expect(rows()).toHaveLength(0);
    expect(screen.getByRole('searchbox')).toBeTruthy();
  });
});

describe('the sources of the whole thread in Kilder (dev-kilder-hoyre-h1b)', () => {
  const thread = [
    {
      question: 'Hva brukte Nkom i 2021, og på hva, fordelt på de største postene?',
      sources: [r2021, r2022],
      citations: cite('kudos::2021-1', 'kudos::2022-1'),
    },
    {
      question: 'Og i 2023?',
      sources: [r2023],
      citations: cite('kudos::2023-1'),
      footnoteOffset: 2,
    },
  ];
  const ThreadHost = ({ first = 1 }: { first?: number }) => {
    const [answer, setAnswer] = useState(first);
    const [footnote, setFootnote] = useState<number | undefined>();
    const shown = thread[answer] ?? thread[0];
    return (
      <Sources
        variant="tool"
        title={false}
        disclaimer={false}
        sources={shown?.sources}
        citations={shown?.citations}
        answerStatus="complete"
        thread={thread}
        answerIndex={answer}
        answerCount={thread.length}
        onAnswerChange={(index) => {
          setAnswer(index);
          setFootnote(undefined);
        }}
        footnote={footnote}
        onFootnoteChange={setFootnote}
      />
    );
  };
  const checked = (name: string) =>
    (screen.getByRole('radio', { name }) as HTMLInputElement).checked;

  it('offers «Hele tråden» and «Enkelte svar», with «Enkelte svar» chosen', () => {
    render(<ThreadHost />);
    expect(checked('Enkelte svar')).toBe(true);
    expect(checked('Hele tråden')).toBe(false);
  });

  it('heads one answer’s sources «Kilder til svar N», «Svar N av M», with the whole question under', () => {
    render(<ThreadHost first={0} />);
    expect(screen.getByText('Kilder til svar 1')).toBeTruthy();
    expect(screen.getByText('Svar 1 av 2')).toBeTruthy();
    expect(
      screen.getByText('«Hva brukte Nkom i 2021, og på hva, fordelt på de største postene?»'),
    ).toBeTruthy();
    expect(labels()).toHaveLength(2);
  });

  it('keeps an earlier answer’s sources after a follow-up, and steps between the answers, wrapping', () => {
    render(<ThreadHost />);
    expect(screen.getByText('Kilder til svar 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige svar' }));
    expect(screen.getByText('Svar 1 av 2')).toBeTruthy();
    expect(screen.getByText('Årsrapport Nkom 2021')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige svar' }));
    expect(screen.getByText('Svar 2 av 2')).toBeTruthy();
  });

  it('lists every answer’s sources in «Hele tråden», each row with its «Svar N»', () => {
    render(<ThreadHost />);
    fireEvent.click(screen.getByRole('radio', { name: 'Hele tråden' }));
    expect(screen.queryByText('Kilder til svar 2')).toBeNull();
    expect(
      rows().map((row) => row.querySelector('.uib-sources-ex-in-answer')?.textContent),
    ).toEqual(['Svar 1', 'Svar 1', 'Svar 2']);
    expect(labels()[2]).toContain('svar 2');
  });

  it('numbers the footnotes on through the thread, never a second footnote 1', () => {
    render(<ThreadHost />);
    fireEvent.click(screen.getByRole('radio', { name: 'Hele tråden' }));
    expect(rows().map((row) => row.querySelector('.uib-sources-ex-numbers')?.textContent)).toEqual([
      '1',
      '2',
      '3',
    ]);
    fireEvent.click(rows()[2] as HTMLElement);
    expect(document.querySelector('.uib-sources-ex-head .uib-sources-ex-number')?.textContent).toBe(
      '3',
    );
  });

  it('lists the excerpts of each document an answer cites whole, under the document’s number', () => {
    const answered = {
      question: 'Hva sier rapportene?',
      sources: [r2021, r2022, r2023],
      citations: [{ documentId: 'kudos::2022' }, { documentId: 'kudos::2021' }],
      footnoteOffset: 0,
    };
    const documents = [answered];
    const Documents = () => {
      const [footnote, setFootnote] = useState<number | undefined>();
      return (
        <Sources
          variant="tool"
          title={false}
          disclaimer={false}
          sources={answered.sources}
          citations={answered.citations}
          answerStatus="complete"
          thread={documents}
          answerIndex={0}
          answerCount={1}
          onAnswerChange={() => {}}
          footnote={footnote}
          onFootnoteChange={setFootnote}
        />
      );
    };
    render(<Documents />);
    const base = group('Fra kunnskapsbasen');
    // The cited documents in the order of their numbers; 2023, which nothing cites, is left out.
    expect(
      within(base)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['Årsrapport Nkom 2022', 'Årsrapport Nkom 2021']);
    expect(rows().map((row) => row.querySelector('.uib-sources-ex-numbers')?.textContent)).toEqual([
      '1',
      '2',
      '2',
    ]);
    // The second excerpt of 2021 whole: the one chosen, not the document's first.
    fireEvent.click(rows()[2] as HTMLElement);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
    expect(screen.getByText(/internkontroll tar utgangspunkt/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige utdrag' }));
    expect(screen.getByText('Utdrag 2 av 3')).toBeTruthy();
    expect(screen.getByText(/594,2 mill/)).toBeTruthy();
  });

  it('opens the excerpt a figure cell’s mark asks for, not its document’s first, also after a step', () => {
    const answered = {
      question: 'Hva sier rapportene?',
      sources: [r2021, r2022],
      citations: [{ documentId: 'kudos::2022' }, { documentId: 'kudos::2021' }],
    };
    // The app keeps each request until the next, as the assembly does.
    const cell = { documentId: 'kudos::2021', chunkId: 'kudos::2021-2' };
    const Asked = ({ target }: { target: typeof cell }) => {
      const [footnote, setFootnote] = useState<number | undefined>(1);
      return (
        <Sources
          variant="tool"
          title={false}
          disclaimer={false}
          sources={answered.sources}
          citations={answered.citations}
          answerStatus="complete"
          thread={[answered]}
          answerIndex={0}
          answerCount={1}
          onAnswerChange={() => {}}
          footnote={footnote}
          onFootnoteChange={setFootnote}
          target={target}
        />
      );
    };
    const { rerender } = render(<Asked target={cell} />);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
    expect(screen.getByText(/internkontroll tar utgangspunkt/)).toBeTruthy();
    // A step chooses the document's other excerpt; the cell's mark followed again wins over that choice.
    fireEvent.click(screen.getByRole('button', { name: 'Forrige utdrag' }));
    expect(screen.getByText(/594,2 mill/)).toBeTruthy();
    rerender(<Asked target={{ ...cell }} />);
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
    expect(screen.getByText(/internkontroll tar utgangspunkt/)).toBeTruthy();
  });

  it('shows a document the app asks for that the answer cites nowhere in the cards, not the list', () => {
    const asked = { question: 'Hva?', sources: [r2021, r2023], citations: cite('kudos::2021-1') };
    const one = [asked];
    render(
      <Sources
        variant="tool"
        title={false}
        disclaimer={false}
        sources={asked.sources}
        citations={asked.citations}
        answerStatus="complete"
        thread={one}
        answerIndex={0}
        answerCount={1}
        onAnswerChange={() => {}}
        footnote={undefined}
        onFootnoteChange={() => {}}
        target={{ documentId: 'kudos::2023' }}
      />,
    );
    expect(screen.queryByRole('radio', { name: 'Hele tråden' })).toBeNull();
    expect(document.querySelector('.uib-sources-document')).not.toBeNull();
  });

  it('draws no answer pager in the tool for a document the shown answer cites nowhere', () => {
    const first = { question: 'Hva?', sources: [r2021], citations: cite('kudos::2021-1') };
    const asked = { question: 'Og?', sources: [r2021, r2023], citations: cite('kudos::2021-1') };
    render(
      <Sources
        variant="tool"
        title={false}
        disclaimer={false}
        sources={asked.sources}
        citations={asked.citations}
        answerStatus="complete"
        thread={[first, asked]}
        answerIndex={1}
        answerCount={2}
        onAnswerChange={() => {}}
        footnote={undefined}
        onFootnoteChange={() => {}}
        target={{ documentId: 'kudos::2023' }}
      />,
    );
    expect(document.querySelector('.uib-sources-document')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Forrige svar' })).toBeNull();
    expect(screen.queryByText('Kilder til svar 2 av 2')).toBeNull();
  });

  it('opens a row of another answer at that answer, and steps across the answers', () => {
    render(<ThreadHost />);
    fireEvent.click(screen.getByRole('radio', { name: 'Hele tråden' }));
    fireEvent.click(rows()[0] as HTMLElement);
    expect(screen.getByText('Utdrag 1 av 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2021' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige utdrag' }));
    expect(screen.getByText('Utdrag 3 av 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Årsrapport Nkom 2023' })).toBeTruthy();
  });
});

describe('the words a footnote rests on, in an excerpt shown whole', () => {
  const quote = (exact: string) => ({
    type: 'TextQuoteSelector' as const,
    exact,
    prefix: '',
    suffix: '',
  });
  // Footnotes 1 and 4 cite the same excerpt, each for its own words.
  const quoted: SourceCitation[] = [
    { chunkId: 'kudos::2021-1', quote: quote('Nkoms totale utgiftsbevilgning for 2021') },
    { chunkId: 'kudos::2022-1' },
    { chunkId: 'kudos::2021-2' },
    { chunkId: 'kudos::2021-1', quote: quote('594,2 mill. kroner.') },
  ];
  const cited = () =>
    [...document.querySelectorAll('mark.uib-sources-cited')].map((m) => m.textContent);

  it('marks the words of the footnote shown, and the other footnote’s words when it steps there', () => {
    const { rerender } = render(<Host citations={quoted} start={0} />);
    expect(cited()).toEqual(['Nkoms totale utgiftsbevilgning for 2021']);

    rerender(<Host citations={quoted} start={3} key="4" />);
    expect(cited()).toEqual(['594,2 mill. kroner.']);
  });

  it('shows the excerpt unmarked for a footnote without a quote', () => {
    render(<Host citations={quoted} start={1} />);
    expect(document.querySelector('mark')).toBeNull();
  });
});
