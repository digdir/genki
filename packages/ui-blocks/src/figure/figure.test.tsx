// @vitest-environment jsdom
import type { Figure } from '@genai/contracts/figures';
import { catalogueProblems } from '@genai/i18n';
import { InLocale } from '@genai/i18n/react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Answer } from '../answer/Answer.js';
import { answerCitations } from '../answer/citations.js';
import { figurePlaces, withFigureCitations } from '../answer/figurePlaces.js';
import { AnswerFigure, figureViews } from './Figure.js';
import { en, nb } from './i18n.js';

document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};
afterEach(cleanup);

const units = ['Digdir', 'DFØ', 'Datatilsynet', 'Personvernnemnda', 'Statsbygg', 'DSS', 'STAF'];

const figure: Figure = {
  title: { nb: 'Virksomheter under DFD', en: 'Units under DFD' },
  tree: { root: 'Digitaliserings- og forvaltningsdepartementet', items: units },
  table: {
    columns: [
      { key: 'name', label: { nb: 'Navn', en: 'Name' } },
      { key: 'staff', label: { nb: 'Ansatte', en: 'Staff' }, numeric: true },
    ],
    rows: [
      { name: 'Statsbygg', staff: 900 },
      { name: 'Digdir', staff: 1200 },
      { name: 'Datatilsynet', staff: 80 },
    ],
  },
  chart: {
    bars: [
      { label: 'Statsforvaltere', value: 10 },
      { label: 'Nemnder', value: 1 },
    ],
    note: { nb: 'Antall per type', en: 'Count per type' },
  },
  source: {
    cite: { nb: 'Kilde: Enhetsregisteret, per 17.11.2026.', en: 'Source: Enhetsregisteret.' },
    credit: { nb: 'Inneholder data under NLOD.', en: 'Contains data under NLOD.' },
  },
};

const tableOnly: Figure = { title: figure.title, table: figure.table, source: figure.source };

const columnText = (column: number) =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[column]?.textContent?.replace(/\s/g, ' '));

describe('a figure under an answer', () => {
  it('offers a table always, and a tree and a chart only when the data has them', () => {
    expect(figureViews(figure)).toEqual(['tree', 'table', 'chart']);
    expect(figureViews(tableOnly)).toEqual(['table']);
  });

  it('draws a table alone without the «Vis som» choice', () => {
    render(<AnswerFigure figure={tableOnly} number={1} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('names itself by its number and title, and says where the data comes from', () => {
    render(<AnswerFigure figure={figure} number={2} />);
    expect(screen.getByRole('figure', { name: 'Virksomheter under DFD' })).toBeTruthy();
    expect(screen.getByText('Figur 2')).toBeTruthy();
    const source = screen.getByText('Kilde:').parentElement?.textContent ?? '';
    expect(source).toContain('Enhetsregisteret, per 17.11.2026. Inneholder data under NLOD.');
    expect(source).toContain('ikke skrevet av kunstig intelligens');
  });

  it('starts as a tree with five units, and «Vis alle» shows the rest', () => {
    render(<AnswerFigure figure={figure} number={1} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    const more = screen.getByRole('button', { name: 'Vis alle 7' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    expect(screen.getByRole('button', { name: 'Vis færre' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('sorts the table by a column, ascending first and then descending, numbers as numbers', () => {
    render(<AnswerFigure figure={figure} number={1} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Tabell' }));
    expect(columnText(1)).toEqual(['900', '1 200', '80']);
    const staff = screen.getByRole('columnheader', { name: 'Ansatte' });
    fireEvent.click(within(staff).getByRole('button'));
    expect(staff.getAttribute('aria-sort')).toBe('ascending');
    expect(columnText(1)).toEqual(['80', '900', '1 200']);
    fireEvent.click(within(staff).getByRole('button'));
    expect(staff.getAttribute('aria-sort')).toBe('descending');
    expect(columnText(0)).toEqual(['Digdir', 'Statsbygg', 'Datatilsynet']);
  });

  it('lets a keyboard reach the table’s scroll box, named by the figure', () => {
    render(<AnswerFigure figure={tableOnly} number={1} />);
    const box = screen.getByRole('group', { name: 'Virksomheter under DFD, tabell' });
    expect(box.tabIndex).toBe(0);
  });

  it('gives the chart its values in words, as one image', () => {
    render(<AnswerFigure figure={figure} number={1} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Diagram' }));
    expect(
      screen.getByRole('img', { name: 'Søylediagram: Statsforvaltere 10 og Nemnder 1' }),
    ).toBeTruthy();
    expect(screen.getByText('Antall per type')).toBeTruthy();
  });

  it('opens the same figure in a large format, whole, and closes it back to its button', () => {
    render(<AnswerFigure figure={figure} number={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Åpne figuren i stort format' }));
    const dialog = screen.getByRole('dialog', { name: 'Virksomheter under DFD' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(7);
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Tabell' }));
    expect(within(dialog).getByRole('table')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lukk figuren' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Åpne figuren i stort format' }),
    );
  });

  it('speaks English in an English page', () => {
    render(
      <InLocale locale="en">
        <AnswerFigure figure={figure} number={1} />
      </InLocale>,
    );
    expect(screen.getByRole('figure', { name: 'Units under DFD' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Tree' })).toBeTruthy();
    expect(screen.getByText('Source:')).toBeTruthy();
  });

  it('has the same words in bokmål and English', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });
});

describe('where an answer draws its figures', () => {
  it('puts each after the first paragraph that names it, and the rest after the last', () => {
    const text = 'Først.\n\nSe figur 2 her.\n\nOg (figur 1).\n\nSlutt.';
    expect([...figurePlaces(text, 3)]).toEqual([
      [2, [1]],
      [1, [2]],
      [3, [3]],
    ]);
  });

  it('does not take «figur 12» for figure 1', () => {
    expect([...figurePlaces('Se figur 12.\n\nSlutt.', 1)]).toEqual([[1, [1]]]);
  });

  it('draws the figure in the answer right after the paragraph that names it', () => {
    const { container } = render(
      <Answer text={'Det er 17 virksomheter (figur 1).\n\nDigdir samordner.'} figures={[figure]} />,
    );
    const text = container.querySelector('.uib-answer-text');
    const children = [...(text?.children ?? [])].map((c) => c.tagName.toLowerCase());
    expect(children).toEqual(['p', 'figure', 'p']);
  });

  it('lists the figures as «Data i figurer» in the reference list, by their numbers', () => {
    render(<Answer text="Det er 17 (figur 1)." figures={[figure]} variant="plain" />);
    const list = screen.getByRole('list', { name: 'Data i figurer' });
    expect(screen.getByRole('heading', { name: 'Data i figurer' })).toBeTruthy();
    expect(list.textContent).toContain('Figur 1');
    expect(list.textContent).toContain('Virksomheter under DFD. Kilde: Enhetsregisteret');
  });

  it('copies the figures with the reference list, even when no document is listed', async () => {
    const onCopyReferences = vi.fn(async () => {});
    render(
      <Answer
        text="Det er 17 (figur 1)."
        figures={[figure]}
        variant="plain"
        onCopyReferences={onCopyReferences}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kopier kildeliste' }));
    });
    expect(onCopyReferences).toHaveBeenCalledWith(
      '- Figur 1 *Virksomheter under DFD*. Kilde: Enhetsregisteret, per 17.11.2026. Inneholder data under NLOD.',
    );
  });
});

describe('a figure extracted from the sources', () => {
  const extracted: Figure = {
    title: { nb: 'KI i årsrapportene', en: 'AI in the annual reports' },
    origin: 'extracted',
    table: {
      columns: [
        { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
        { key: 'goal', label: { nb: 'Mål', en: 'Goal' } },
        { key: 'result', label: { nb: 'Resultat', en: 'Result' } },
      ],
      rows: [{ document: 'Årsrapport Nav', goal: 'Mer deling', result: null }],
      cites: { '0': { goal: ['nav-3'] } },
    },
    source: { cite: { nb: 'Kilde: 1 dokument.', en: 'Source: 1 document.' } },
  };
  const sources = [
    {
      index: 1,
      title: 'Årsrapport Nav 2023',
      documentId: 'nav',
      excerpts: [{ chunkId: 'nav-3', text: 'Målet er mer deling.' }],
    },
  ];

  it('the excerpts a cell cites count as cited in Kilder, after the text’s own', () => {
    expect(withFigureCitations([{ index: 1 }], [extracted], sources)).toEqual([
      { index: 1 },
      { chunkId: 'nav-3', documentId: 'nav' },
    ]);
    expect(
      withFigureCitations([{ chunkId: 'nav-3', documentId: 'nav' }], [extracted], sources),
    ).toHaveLength(1);
  });

  it('an extracted figure says it was extracted by AI, a tool’s figure says it was not', () => {
    const { container } = render(
      <>
        <AnswerFigure figure={extracted} number={1} />
        <AnswerFigure figure={tableOnly} number={2} />
      </>,
    );
    const [ai, data] = [...container.querySelectorAll('.uib-figure-source')].map(
      (p) => p.textContent,
    );
    expect(ai).toContain('Hentet ut av KI fra kildene. Hver celle viser kilden.');
    expect(ai).not.toContain('ikke skrevet av kunstig intelligens');
    expect(data).toContain('ikke skrevet av kunstig intelligens');
  });

  it('shows «Ikke funnet» for a cell the sources do not support', () => {
    render(<AnswerFigure figure={extracted} number={1} />);
    expect(columnText(2)).toEqual(['Ikke funnet']);
  });

  it('a cell footnote opens its excerpt in Kilder even when the text cites it nowhere', () => {
    const onOpenCitation = vi.fn();
    const text = 'Nav vil dele mer [1] (figur 1).';
    const withOther = [
      ...sources,
      {
        index: 2,
        title: 'Årsrapport Skatt',
        documentId: 'skd',
        excerpts: [{ chunkId: 'skd-1', text: 'Skatt.' }],
      },
    ];
    render(
      <Answer
        text={text}
        figures={[extracted]}
        sources={withOther}
        onOpenCitation={onOpenCitation}
      />,
    );
    const cell = screen
      .getAllByRole('link', { name: /Årsrapport Nav 2023/ })
      .find((l) => l.closest('td'));
    if (!cell) throw new Error('no cell footnote');
    fireEvent.click(cell);
    const [citation, target] = onOpenCitation.mock.calls.at(-1) ?? [];
    const kilder = withFigureCitations(answerCitations(text, withOther), [extracted], withOther);
    expect(target).toMatchObject({ chunkId: 'nav-3', documentId: 'nav' });
    expect(citation).toBeGreaterThanOrEqual(0);
    expect(kilder[citation as number]).toMatchObject({ chunkId: 'nav-3' });
  });

  it('gives a cell footnote no number the text uses for another source with `numberEachFootnote`', () => {
    // Text footnotes 1-3 (Nav, Nav, Skatt); the cell keeps Skatt's 3, not 2, and gives SPK 4.
    const docs = [
      {
        index: 1,
        title: 'Årsrapport Nav 2023',
        documentId: 'nav',
        excerpts: [{ chunkId: 'nav-1', text: 'Nav deler mer.' }],
      },
      {
        index: 2,
        title: 'Årsrapport Skatt 2023',
        documentId: 'skd',
        excerpts: [{ chunkId: 'skd-1', text: 'Skatt prøver KI.' }],
      },
      {
        index: 3,
        title: 'Årsrapport SPK 2023',
        documentId: 'spk',
        excerpts: [{ chunkId: 'spk-1', text: 'SPK har en KI-assistent.' }],
      },
    ];
    const table: Figure = {
      ...extracted,
      table: {
        ...extracted.table,
        rows: [{ document: 'Årsrapport SPK', goal: 'KI-assistent', result: 'Piloter' }],
        cites: { '0': { goal: ['spk-1'], result: ['skd-1'] } },
      },
    };
    render(
      <Answer
        text="Nav deler mer [1]. Nav peker på deling [1]. Skatt prøver KI [2] (figur 1)."
        sources={docs}
        markers={[
          { marker: '1', chunkId: 'nav-1', documentId: 'nav' },
          { marker: '2', chunkId: 'skd-1', documentId: 'skd' },
        ]}
        figures={[table]}
        numberEachFootnote
      />,
    );
    const titles = new Map<string, Set<string>>();
    for (const mark of document.querySelectorAll('.uib-answer-mark')) {
      const [, n, title] =
        /^Fotnote (\d+): (.+)$/.exec(mark.getAttribute('aria-label') ?? '') ?? [];
      if (n && title) titles.set(n, new Set([...(titles.get(n) ?? []), title]));
    }
    expect(Object.fromEntries([...titles].map(([n, t]) => [n, [...t]]))).toEqual({
      '1': ['Årsrapport Nav 2023'],
      '2': ['Årsrapport Nav 2023'],
      '3': ['Årsrapport Skatt 2023'],
      '4': ['Årsrapport SPK 2023'],
    });
  });

  describe('with footnotes that name documents', () => {
    // The text cites Skatt (index 2) before Nav (index 1); SPK only a cell cites, in two excerpts.
    const docs = [
      {
        index: 1,
        title: 'Årsrapport Nav 2023',
        documentId: 'nav',
        excerpts: [{ chunkId: 'nav-1', text: 'Nav deler mer.' }],
      },
      {
        index: 2,
        title: 'Årsrapport Skatt 2023',
        documentId: 'skd',
        excerpts: [{ chunkId: 'skd-1', text: 'Skatt prøver KI.' }],
      },
      {
        index: 3,
        title: 'Årsrapport SPK 2023',
        documentId: 'spk',
        excerpts: [
          { chunkId: 'spk-1', text: 'SPK har en KI-assistent.' },
          { chunkId: 'spk-2', text: 'SPK piloterer.' },
        ],
      },
    ];
    const table: Figure = {
      ...extracted,
      table: {
        ...extracted.table,
        rows: [
          { document: 'Årsrapport Nav', goal: 'Mer deling', result: 'Deler mer' },
          { document: 'Årsrapport SPK', goal: 'KI-assistent', result: 'Piloter' },
        ],
        cites: {
          '0': { goal: ['nav-1'], result: ['skd-1'] },
          '1': { goal: ['spk-1'], result: ['spk-2'] },
        },
      },
    };
    const text = 'Skatt prøver KI [2]. Nav deler mer [1] (figur 1).';
    // Each drawn number with the titles it names, from the text's marks and the cells' alike.
    const drawn = () => {
      const titles = new Map<string, Set<string>>();
      const words = new Set<string>();
      for (const mark of document.querySelectorAll('.uib-answer-mark')) {
        const [, word, n, title] =
          /^(\S+) (\d+): (.+)$/.exec(mark.getAttribute('aria-label') ?? '') ?? [];
        if (!word || !n || !title) continue;
        words.add(word);
        titles.set(n, new Set([...(titles.get(n) ?? []), title]));
      }
      return {
        numbers: Object.fromEntries([...titles].map(([n, t]) => [n, [...t]])),
        words: [...words],
      };
    };

    it.each([
      ['`documentFootnotes` and `numberEachFootnote`', { numberEachFootnote: true }],
      ['`documentFootnotes` alone', {}],
    ])(
      'gives a cell its document’s number from the text, and a document only cells cite the next, with %s',
      (_, flags) => {
        render(
          <Answer text={text} sources={docs} figures={[table]} documentFootnotes {...flags} />,
        );
        expect(drawn()).toEqual({
          numbers: {
            '1': ['Årsrapport Skatt 2023'],
            '2': ['Årsrapport Nav 2023'],
            '3': ['Årsrapport SPK 2023'],
          },
          words: ['Kilde'],
        });
      },
    );

    it('keeps the source’s own number in a cell with `numberEachFootnote` alone, where the text draws none', () => {
      render(<Answer text={text} sources={docs} figures={[table]} numberEachFootnote />);
      expect(drawn()).toEqual({
        numbers: {
          '1': ['Årsrapport Nav 2023'],
          '2': ['Årsrapport Skatt 2023'],
          '3': ['Årsrapport SPK 2023'],
        },
        words: ['Fotnote'],
      });
    });
  });
});
