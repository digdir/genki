// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Answer } from '../answer/Answer.js';
import { citedSources, cleanHtml, pastedHtml, plainText } from './clean.js';
import { noteExcerpt } from './excerpt.js';
import { quoteRanges } from './highlight.js';
import { addExcerpt, emptyNote, readBook, type NoteSource } from './model.js';
import { Notes } from './Notes.js';

// jsdom has no modal dialog: open and close set the attribute, as a browser does.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const report: NoteSource = {
  key: 'doc-a',
  title: 'Årsrapport 2024',
  year: 2024,
  pages: [[10, 10]],
};
const strategy: NoteSource = { key: 'doc-b', title: 'Digitaliseringsstrategien', pages: [] };

// An answer as `Answer` draws it: footnotes as `<sup data-citation>`, brackets kept for copying.
const answer = (html: string) => {
  const root = document.createElement('div');
  root.className = 'uib-answer-text';
  root.innerHTML = html;
  document.body.append(root);
  return root;
};
const footnote = (citation: number, n: number) =>
  `<sup class="uib-answer-footnote" data-citation="${citation}"><a class="uib-answer-mark"><span class="uib-answer-copy">[</span>${n}<span class="uib-answer-copy">]</span></a></sup>`;
const sourceOf = (citation: number) => [report, strategy][citation];

const rangeOver = (start: Node, startOffset: number, end: Node, endOffset: number) => {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  return range;
};

describe('the note’s HTML', () => {
  it('keeps only the formatting the answer has, and drops scripts, styles and unsafe links', () => {
    const html = cleanHtml(
      '<h1 style="color:red">Tittel</h1><p onclick="x()">Tekst <b>fet</b> <a href="javascript:alert(1)">lenke</a> <a href="https://digdir.no">trygg</a></p><script>alert(1)</script><button>Kopier</button>',
    );
    expect(html).toBe(
      '<h2>Tittel</h2><p>Tekst <strong>fet</strong> lenke <a href="https://digdir.no" rel="noreferrer">trygg</a></p>',
    );
  });

  it('leaves out a list item or paragraph with no words, the stray bullet of a careless copy', () => {
    expect(cleanHtml('<ul><li>Ett</li><li> </li></ul><p></p><hr>')).toBe(
      '<ul><li>Ett</li></ul><hr>',
    );
  });

  it('keeps no footnote, its own or pasted: the documents are listed under the note', () => {
    expect(cleanHtml('<p>Tekst<sup data-source="doc-a">9</sup><sup>3</sup></p>')).toBe(
      '<p>Tekst</p>',
    );
    expect(pastedHtml('<p>A<sup data-source="doc-a">1</sup> B</p>', '')).toBe('<p>A B</p>');
    expect(pastedHtml('', 'Bare tekst')).toBe('Bare tekst');
  });

  it('makes a line the reader typed, which the browser wraps in a div, a paragraph of its own', () => {
    expect(cleanHtml('<p>Første linje</p><div>Andre linje</div>')).toBe(
      '<p>Første linje</p><p>Andre linje</p>',
    );
    expect(cleanHtml('<div><p>Inni</p></div>')).toBe('<p>Inni</p>');
  });

  it('names the documents of the brought-in text still in the note, once each, in its order', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<section data-origin="1"><p>B</p></section><p>Skrevet</p><section data-origin="0"><p>A</p></section>';
    const origins = [
      { turnId: 't1', text: 'A', sources: ['doc-a', 'doc-b'] },
      { turnId: 't2', text: 'B', sources: ['doc-b'] },
      { turnId: 't3', text: 'Slettet', sources: ['doc-c'] },
    ];
    expect(citedSources(root, origins)).toEqual(['doc-b', 'doc-a']);
  });

  it('copies as plain text with each list item on its own line', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Tekst</p><ul><li>Ett</li><li>To</li></ul>';
    expect(plainText(root)).toBe('Tekst\n- Ett\n- To');
  });
});

describe('text chosen in an answer', () => {
  it('brings the documents its footnotes cite, in the order it first cites them', () => {
    const root = answer(`<p>Først${footnote(1, 1)} og så${footnote(0, 2)}.</p>`);
    const p = root.querySelector('p') as HTMLElement;
    const excerpt = noteExcerpt(rangeOver(p, 0, p, p.childNodes.length), root, sourceOf);
    expect(excerpt?.sources.map((s) => s.key)).toEqual(['doc-b', 'doc-a']);
    expect(excerpt?.html).toBe('<p>Først og så.</p>');
    expect(excerpt?.text).toBe('Først og så.');
  });

  it('takes the footnote that ends the sentence when the chosen text has none', () => {
    const root = answer(`<p>Norge har syv etiske prinsipper for KI.${footnote(0, 1)}</p>`);
    const text = root.querySelector('p')?.firstChild as Text;
    const excerpt = noteExcerpt(rangeOver(text, 0, text, 19), root, sourceOf);
    expect(excerpt?.sources).toEqual([report]);
    expect(excerpt?.html).toBe('<p>Norge har syv etisk</p>');
  });

  it('keeps a list a list when the choice runs over its items', () => {
    const root = answer('<ul><li>Ett</li><li>To</li><li>Tre</li></ul>');
    const items = root.querySelectorAll('li');
    const excerpt = noteExcerpt(
      rangeOver(items[0]?.firstChild as Text, 1, items[1]?.firstChild as Text, 2),
      root,
      sourceOf,
    );
    expect(excerpt?.html).toBe('<ul><li>tt</li><li>To</li></ul>');
  });

  it('brings nothing for a choice with no words', () => {
    const root = answer('<p> </p>');
    const p = root.querySelector('p') as HTMLElement;
    expect(noteExcerpt(rangeOver(p, 0, p, 1), root, sourceOf)).toBeUndefined();
  });

  it('finds the brought-in text in the answer again, whatever its spacing, without the footnotes', () => {
    const root = answer(`<p>Først${footnote(0, 1)} og\n  så.</p>`);
    const [range] = quoteRanges(root, ['Først og så.']);
    expect(range?.toString().replace(/\s+/g, ' ')).toContain('og så.');
    expect(quoteRanges(root, ['Ikke her'])).toEqual([]);
  });
});

describe('the note book', () => {
  it('adds an excerpt in a section that names its origin, and joins a document’s pages', () => {
    const first = addExcerpt(
      emptyNote(),
      { html: '<p>A</p>', text: 'A', sources: [report] },
      { turnId: 't1', threadId: 'th1' },
    );
    const second = addExcerpt(
      first,
      { html: '<p>B</p>', text: 'B', sources: [{ ...report, pages: [[11, 12]] }] },
      { turnId: 't2' },
    );
    expect(second.html).toBe(
      '<section data-origin="0"><p>A</p></section><section data-origin="1"><p>B</p></section>',
    );
    expect(second.sources['doc-a']?.pages).toEqual([[10, 12]]);
    expect(second.origins).toEqual([
      { turnId: 't1', threadId: 'th1', text: 'A', sources: ['doc-a'] },
      { turnId: 't2', text: 'B', sources: ['doc-a'] },
    ]);
  });

  it('reads back only what it can, and an empty book from anything else', () => {
    expect(readBook('nonsense').notes).toHaveLength(1);
    const book = readBook({
      notes: [
        {
          id: 'n',
          html: '<p>x</p>',
          sources: { d: { title: 'T', url: 'javascript:x', pages: [[1, 2], 'bad'] } },
          origins: [{ turnId: 't', text: 'x', sources: ['d', 3] }, { text: 'no turn' }],
        },
      ],
      current: 'missing',
    });
    expect(book.current).toBe('n');
    expect(book.notes[0]?.sources.d).toEqual({ key: 'd', title: 'T', pages: [[1, 2]] });
    expect(book.notes[0]?.origins).toEqual([{ turnId: 't', text: 'x', sources: ['d'] }]);
  });
});

describe('the Notes block', () => {
  it('says how to bring text in while the note is empty, and offers no copy or download', () => {
    render(<Notes note={emptyNote()} onChange={vi.fn()} />);
    expect(screen.getByText(/Marker tekst i et svar/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Kopier notatet' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('lists only the documents of the brought-in text still in the note', () => {
    const note = {
      ...emptyNote(),
      html: '<section data-origin="1"><p>B</p></section><section data-origin="0"><p>A</p></section>',
      sources: {
        'doc-a': report,
        'doc-b': strategy,
        'doc-c': { ...strategy, key: 'doc-c', title: 'Fjernet' },
      },
      origins: [
        { turnId: 't1', text: 'A', sources: ['doc-a'] },
        { turnId: 't2', text: 'B', sources: ['doc-b'] },
        { turnId: 't3', text: 'C', sources: ['doc-c'] },
      ],
    };
    render(<Notes note={note} onChange={vi.fn()} />);
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Digitaliseringsstrategien.', '(2024). Årsrapport 2024. s. 10.']);
  });

  const withSources = (sources: Record<string, NoteSource>) => ({
    ...emptyNote(),
    html: '<section data-origin="0"><p>A</p></section>',
    sources,
    origins: [{ turnId: 't1', text: 'A', sources: Object.keys(sources) }],
  });

  it('opens a document of the collection in Dokumentvisning from the list', () => {
    const onOpenSource = vi.fn();
    const doc = { ...report, documentId: 'doc-a', url: 'https://digdir.no/a' };
    render(
      <Notes note={withSources({ 'doc-a': doc })} onChange={vi.fn()} onOpenSource={onOpenSource} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Årsrapport 2024.' }));
    expect(onOpenSource).toHaveBeenCalledWith(doc);
  });

  it('asks before a web page outside the service opens, and opens it only on «Åpne lenken»', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const page = { ...strategy, url: 'https://www.regjeringen.no/strategi' };
    render(
      <Notes note={withSources({ 'doc-b': page })} onChange={vi.fn()} onOpenSource={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('link', { name: /Digitaliseringsstrategien/ }));
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText(/åpner www.regjeringen.no i en ny fane/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Åpne lenken' }));
    expect(open).toHaveBeenCalledWith(page.url, '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });
});

describe('«Legg til i notat» in an answer', () => {
  const sources = [
    {
      index: 1,
      title: 'Årsrapport 2024',
      documentId: 'doc-a',
      excerpts: [{ chunkId: 'c1', text: 'x' }],
    },
  ];
  // jsdom lays nothing out: the chosen text gets a box, so the button has somewhere to stand.
  const choose = (text: string) =>
    act(() => {
      Range.prototype.getClientRects = () =>
        [{ width: 10, height: 10, top: 10, bottom: 20, right: 300 }] as unknown as DOMRectList;
      const node = screen.getByText(text, { exact: false }).firstChild as Text;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 10);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

  it('adds text chosen in a finished answer with the document its sentence cites', () => {
    const onAddToNote = vi.fn();
    render(
      <Answer
        text="Klarspråk er viktig for alle [1]."
        sources={sources}
        documentFootnotes
        onAddToNote={onAddToNote}
      />,
    );
    choose('Klarspråk er viktig');
    fireEvent.click(screen.getByRole('button', { name: 'Legg til i notat' }));
    expect(onAddToNote).toHaveBeenCalledTimes(1);
    const [excerpt] = onAddToNote.mock.calls[0] ?? [];
    expect(excerpt.text).toBe('Klarspråk');
    expect(excerpt.sources.map((s: NoteSource) => s.key)).toEqual(['doc-a']);
  });

  it('offers «Spør om dette» beside it only when the host asks about chosen text', () => {
    const onAskAbout = vi.fn();
    const { rerender } = render(
      <Answer text="Klarspråk er viktig for alle [1]." sources={sources} onAddToNote={vi.fn()} />,
    );
    choose('Klarspråk er viktig');
    expect(screen.queryByRole('button', { name: 'Spør om dette' })).toBeNull();
    rerender(
      <Answer
        text="Klarspråk er viktig for alle [1]."
        sources={sources}
        onAddToNote={vi.fn()}
        onAskAbout={onAskAbout}
      />,
    );
    choose('Klarspråk er viktig');
    fireEvent.click(screen.getByRole('button', { name: 'Spør om dette' }));
    expect(onAskAbout.mock.calls[0]?.[0].text).toBe('Klarspråk');
  });

  it('offers nothing in an answer that did not finish', () => {
    render(
      <Answer
        text="Klarspråk er viktig for alle [1]."
        status="aborted"
        sources={sources}
        onAddToNote={vi.fn()}
      />,
    );
    choose('Klarspråk er viktig');
    expect(screen.queryByRole('button', { name: 'Legg til i notat' })).toBeNull();
  });
});
