// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExcerptRegion } from '@genai/contracts';
import type { SourceDocument, SourceTarget, TextQuote } from '../sources/types.js';
import { DocumentView, type DocumentFileStatus } from './DocumentView.js';
import { citedPlaces } from './cited-boxes.js';
import { openPdf } from './pdfjs.js';

vi.mock('./pdfjs.js', () => ({ openPdf: vi.fn() }));

const draw = vi.fn(async (_page: number, _canvas: HTMLCanvasElement, _width: number) => {});
const close = vi.fn();
const media = window.matchMedia;
beforeEach(() => {
  vi.mocked(openPdf).mockReset().mockResolvedValue({ draw, close });
  draw.mockReset().mockResolvedValue(undefined);
  close.mockReset();
});
afterEach(() => {
  cleanup();
  window.matchMedia = media;
});

const source = 'https://kudos.dfo.no/dokument/2023/filer/rapport.pdf';
const heading = '2.2 Organisasjon og ledelse';
const staff = 'DFØ hadde 838 ansatte 🙂 ved utgangen av 2023.';
const towns = 'De fordeler seg på tre byer.';
const text = [heading, staff, towns].join('\n\n');
const at = (part: string) => [...text.slice(0, text.indexOf(part))].length;
const region = (part: string, page: number, top: number): ExcerptRegion => ({
  page,
  box: [0.1, top, 0.9, top + 0.05],
  start: at(part),
  end: at(part) + [...part].length,
});
const regions = [region(heading, 5, 0.5), region(staff, 5, 0.6), region(towns, 6, 0.1)];

const reportWith = (own: ExcerptRegion[] | undefined): SourceDocument => ({
  index: 1,
  title: 'Årsrapport DFØ 2023',
  url: 'https://kudos.dfo.no/dokument/2023',
  documentId: 'kudos::2023',
  excerpts: [
    {
      chunkId: 'c1',
      text,
      page: 5,
      pageEnd: 6,
      url: `${source}#page=5`,
      ...(own ? { regions: own } : {}),
    },
  ],
});

const file: DocumentFileStatus = {
  status: 'ready',
  file: { url: '/api/file?file=f1', mediaType: 'application/pdf', source },
};
const quote = (exact: string): TextQuote => ({
  type: 'TextQuoteSelector',
  exact,
  prefix: '',
  suffix: '',
});
const targeted = (words?: string): SourceTarget => ({
  documentId: 'kudos::2023',
  chunkId: 'c1',
  ...(words ? { quote: quote(words) } : {}),
});

const view = (target: SourceTarget, own: ExcerptRegion[] | undefined = regions) => (
  <DocumentView sources={[reportWith(own)]} target={target} file={file} corpus="Kudos" />
);
const open = async (target: SourceTarget, own?: ExcerptRegion[]) => {
  const out = render(own === undefined ? view(target) : view(target, own));
  await act(async () => {});
  return out;
};

const frame = () => document.querySelector('iframe');
const boxes = () =>
  [...document.querySelectorAll<HTMLElement>('.uib-document-view-box')].map((box) => [
    Number(box.parentElement?.querySelector('canvas')?.dataset.page),
    box.textContent,
  ]);

describe('the cited place on its PDF page', () => {
  it('only the paragraph with the cited words is boxed, and only its pages show', async () => {
    await open(targeted('838 ansatte 🙂 ved'));
    expect(boxes()).toEqual([[5, staff]]);
    expect(draw.mock.calls.map(([page]) => page)).toEqual([5]);
    expect(openPdf).toHaveBeenCalledWith('/api/file?file=f1');
    expect(screen.getByText('Side 5')).toBeTruthy();
    expect(screen.getByText('Avsnittet svaret viser til, er markert.')).toBeTruthy();
    expect(frame()).toBeNull();
  });

  it('places the box by its fractions of the page', async () => {
    await open(targeted('838 ansatte'));
    const style = document.querySelector<HTMLElement>('.uib-document-view-box')?.style;
    const edges = [style?.left, style?.top, style?.width, style?.height];
    expect(edges.map((edge) => parseFloat(edge ?? ''))).toEqual([
      10,
      60,
      expect.closeTo(80),
      expect.closeTo(5),
    ]);
  });

  it('a footnote without cited words boxes every paragraph on every page of the excerpt', async () => {
    await open(targeted());
    expect(boxes()).toEqual([
      [5, heading],
      [5, staff],
      [6, towns],
    ]);
    expect(screen.getByText('Side 5 og 6')).toBeTruthy();
    expect(screen.getByText('Side 6')).toBeTruthy();
    expect(screen.getByText('Utdraget svaret bygger på, er markert.')).toBeTruthy();
  });

  it('boxes the whole excerpt when the cited words are not in it', async () => {
    await open(targeted('står ikke her'));
    expect(boxes()).toHaveLength(3);
    expect(screen.getByText('Utdraget svaret bygger på, er markert.')).toBeTruthy();
  });

  it('a footnote without words boxes the whole excerpt, though another footnote to it has words', async () => {
    const drawn = (target: SourceTarget) => (
      <DocumentView
        sources={[reportWith(regions)]}
        target={target}
        file={file}
        citations={[{ chunkId: 'c1', quote: quote('838 ansatte') }, { chunkId: 'c1' }]}
      />
    );
    const { rerender } = render(drawn({ ...targeted(), quote: null }));
    await act(async () => {});
    expect(boxes()).toHaveLength(3);
    // Kilder names only the excerpt: there the first footnote's words are boxed.
    rerender(drawn(targeted()));
    await act(async () => {});
    expect(boxes()).toEqual([[5, staff]]);
  });

  it('tells copies of the same words apart by what stands after them', () => {
    const same = 'Se tabellen. Tallet er 5.';
    const twice = `${same} A.\n\n${same} B.`;
    const second = twice.lastIndexOf(same);
    const region = { page: 5, box: [0.1, 0.1, 0.9, 0.2] as [number, number, number, number] };
    const excerpt = {
      chunkId: 'c1',
      text: twice,
      regions: [
        { ...region, start: 0, end: second - 2 },
        { ...region, start: second, end: twice.length },
      ],
    };
    const words = { ...quote('Tallet er 5.'), prefix: 'Se tabellen. ', suffix: ' B.' };
    expect(citedPlaces(excerpt, words)?.pages[0]?.boxes.map((b) => b.text)).toEqual([`${same} B.`]);
  });

  it('cited words that cross a page break get a box on each page', async () => {
    const start = at(staff);
    const split = [
      { ...region(staff, 5, 0.9), end: start + 9 },
      { ...region(staff, 6, 0.05), start: start + 10 },
    ];
    await open(targeted('hadde 838 ansatte'), split);
    expect(boxes()).toEqual([
      [5, 'DFØ hadde'],
      [6, '838 ansatte 🙂 ved utgangen av 2023.'],
    ]);
  });

  it('«Vis hele PDF-en» opens the browser’s viewer at the cited page, and «Vis sitert sted» goes back', async () => {
    await open(targeted('838 ansatte'));
    const button = screen.getByRole('button', { name: 'Vis hele PDF-en' });
    button.focus();
    fireEvent.click(button);
    expect(frame()?.getAttribute('src')).toBe(
      '/api/file?file=f1#page=5&search=838%20ansatte&phrase=true',
    );
    expect(screen.getByText('Hele PDF-en')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('.uib-document-view-cited-pages')?.hidden).toBe(
      true,
    );
    // The same button, so the focus stays where the reader is.
    expect(document.activeElement?.textContent).toBe('Vis sitert sted');
    fireEvent.click(screen.getByRole('button', { name: 'Vis sitert sted' }));
    expect(frame()).toBeNull();
    expect(boxes()).toHaveLength(1);
    // The page is kept, not fetched and drawn again.
    expect(openPdf).toHaveBeenCalledTimes(1);
  });

  it('«Vis hele PDF-en» opens the page the box is on, also when the excerpt starts on an earlier one', async () => {
    await open(targeted('tre byer'));
    fireEvent.click(screen.getByRole('button', { name: 'Vis hele PDF-en' }));
    expect(frame()?.getAttribute('src')).toBe(
      '/api/file?file=f1#page=6&search=tre%20byer&phrase=true',
    );
  });

  it('a footnote followed while the whole PDF is open shows its cited place', async () => {
    const { rerender } = await open(targeted('838 ansatte'));
    fireEvent.click(screen.getByRole('button', { name: 'Vis hele PDF-en' }));
    rerender(view(targeted('tre byer')));
    await waitFor(() => expect(screen.getByText('Side 6')).toBeTruthy());
    expect(boxes()).toEqual([[6, towns]]);
    expect(frame()).toBeNull();
  });

  it('scrolls what is round the view too, so a low window shows the first box', async () => {
    const scrolled: [Element, unknown][] = [];
    Element.prototype.scrollIntoView = function (this: Element, options) {
      scrolled.push([this, options]);
    };
    try {
      await open(targeted('838 ansatte'));
      expect(scrolled.at(-1)).toEqual([
        document.querySelector('.uib-document-view-box'),
        { block: 'nearest' },
      ]);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('scrolls to the box once for each footnote followed, not again when the sources are read anew', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      const target = targeted('838 ansatte');
      const { rerender } = await open(target);
      const area = document.querySelector<HTMLElement>('.uib-document-view-pages');
      if (area) area.scrollTop = 300;
      await new Promise((done) => requestAnimationFrame(done));
      scroll.mockClear();
      rerender(view(target));
      expect(scroll).not.toHaveBeenCalled();
      expect(area?.scrollTop).toBe(300);
      rerender(view(targeted('hadde')));
      expect(scroll).toHaveBeenCalled();
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('a second footnote on a page already drawn ends at its box, not at the top of the view', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const { rerender } = await open(targeted('838 ansatte'));
      rerender(view(targeted('hadde')));
      await act(async () => {
        await new Promise((done) => requestAnimationFrame(done));
      });
      expect(scrolled.at(-1)).toBe(document.querySelector('.uib-document-view-box'));
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('coming back to cited pages that must be drawn anew says it is fetching until they are', async () => {
    const two = [
      reportWith(regions),
      { index: 2, title: 'Notat', documentId: 'n', excerpts: [{ chunkId: 'n1', text: 'Notat.' }] },
    ];
    const drawn = (target: SourceTarget) => (
      <DocumentView sources={two} target={target} file={file} />
    );
    const { rerender } = render(drawn(targeted('838 ansatte')));
    await act(async () => {});
    rerender(drawn({ documentId: 'n', chunkId: 'n1' }));
    await act(async () => {});
    draw.mockImplementation(() => new Promise<void>(() => {}));
    rerender(drawn(targeted('838 ansatte')));
    await act(async () => {});
    expect(screen.getByText('Henter dokumentet …')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Vis hele PDF-en' })).toBeNull();
  });

  it('says it is fetching the document until the page is drawn', async () => {
    let finish = () => {};
    draw.mockImplementation(() => new Promise<void>((done) => (finish = done)));
    await open(targeted('838 ansatte'));
    expect(screen.getByText('Henter dokumentet …')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Vis hele PDF-en' })).toBeNull();
    await act(async () => finish());
    expect(screen.queryByText('Henter dokumentet …')).toBeNull();
    expect(screen.getByRole('button', { name: 'Vis hele PDF-en' })).toBeTruthy();
  });

  it('closes the PDF when the reader leaves', async () => {
    const { unmount } = await open(targeted('838 ansatte'));
    expect(close).not.toHaveBeenCalled();
    unmount();
    expect(close).toHaveBeenCalled();
  });
});

describe('where no box can be drawn', () => {
  const asToday = () => {
    expect(frame()?.getAttribute('src')).toBe(
      '/api/file?file=f1#page=5&search=838%20ansatte&phrase=true',
    );
    expect(screen.queryByRole('button', { name: /PDF|sitert/ })).toBeNull();
    expect(document.querySelector('.uib-document-view-cited-pages')).toBeNull();
  };

  it('an excerpt without boxes shows the browser’s viewer with the search words, and loads no pdf.js', async () => {
    await open(targeted('838 ansatte'), []);
    asToday();
    expect(openPdf).not.toHaveBeenCalled();
  });

  it('cited words in a part without a box show the browser’s viewer, never boxes round other paragraphs', async () => {
    await open(targeted('tre byer'), regions.slice(0, 2));
    expect(boxes()).toEqual([]);
    expect(frame()?.getAttribute('src')).toBe(
      '/api/file?file=f1#page=5&search=tre%20byer&phrase=true',
    );
    expect(openPdf).not.toHaveBeenCalled();
  });

  it('a PDF or a page that cannot be drawn shows the browser’s viewer with the search words', async () => {
    vi.mocked(openPdf).mockRejectedValue(new Error('no such PDF'));
    await open(targeted('838 ansatte'));
    asToday();
    cleanup();
    vi.mocked(openPdf).mockResolvedValue({ draw, close });
    draw.mockRejectedValue(new Error('bad page'));
    await open(targeted('838 ansatte'));
    asToday();
  });

  it('a small screen keeps the link to the PDF', async () => {
    window.matchMedia = ((query: string) => ({
      media: query,
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    await open(targeted('838 ansatte'));
    expect(screen.getByRole('link', { name: /^Åpne dokumentet \(PDF\)/ })).toBeTruthy();
    expect(openPdf).not.toHaveBeenCalled();
  });

  it('pdf.js is loaded only when a PDF with boxes opens: its file imports it on the call', () => {
    const code = readFileSync(`${import.meta.dirname}/pdfjs.ts`, 'utf8');
    expect(code).not.toMatch(/^import(?! type)/m);
    expect(code).toContain("await moving(import('pdfjs-dist'))");
  });
});
