import type { RegionBox } from '@genai/contracts';
import type { SourceExcerpt, TextQuote } from '../sources/types.js';

/** A box on a page, with the words it is drawn round, for a reader who cannot see the page. */
export interface CitedBox {
  box: RegionBox;
  text: string;
}

export interface CitedPage {
  page: number;
  boxes: CitedBox[];
}

export interface CitedPlaces {
  /** `cited`: only what holds the footnote's words; `excerpt`: all of it, when it names none. */
  marks: 'cited' | 'excerpt';
  pages: CitedPage[];
}

const points = (text: string) => [...text].length;

/** Where a footnote's words are in the excerpt's text, in code points; what stands round them picks the copy. */
const quoted = (text: string, quote: TextQuote | undefined) => {
  const exact = quote?.exact.trim();
  if (!quote || !exact) return undefined;
  const known = text.indexOf(quote.prefix + exact + quote.suffix);
  const placed = known < 0 ? text.indexOf(quote.prefix + exact) : known;
  const at = placed < 0 ? text.indexOf(exact) : placed + quote.prefix.length;
  if (at < 0) return undefined;
  const start = points(text.slice(0, at));
  return { start, end: start + points(exact) };
};

/** The boxes to draw for a footnote, page by page; none when its place has no box (ADR 0095). */
export const citedPlaces = (
  excerpt: SourceExcerpt | undefined,
  quote: TextQuote | undefined,
): CitedPlaces | undefined => {
  const regions = excerpt?.regions ?? [];
  if (!excerpt || regions.length === 0) return undefined;
  const words = quoted(excerpt.text, quote);
  const marked = words
    ? regions.filter((r) => r.start < words.end && r.end > words.start)
    : regions;
  if (marked.length === 0) return undefined;
  const text = [...excerpt.text];
  const pages = new Map<number, CitedBox[]>();
  for (const r of marked) {
    const boxes = pages.get(r.page) ?? [];
    boxes.push({ box: r.box, text: text.slice(r.start, r.end).join('').trim() });
    pages.set(r.page, boxes);
  }
  return {
    marks: words ? 'cited' : 'excerpt',
    pages: [...pages].sort(([a], [b]) => a - b).map(([page, boxes]) => ({ page, boxes })),
  };
};
