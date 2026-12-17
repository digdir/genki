// The answer marks the text the reader has brought into the note, with the CSS Custom Highlight
// API: nothing in the answer's DOM changes, so React, search and selection are left alone.

const NAME = 'uib-noted';
const FLASH = 'uib-noted-shown';

interface Flat {
  /** The text's non-space characters, footnotes and screen-reader words left out. */
  text: string;
  /** For each of them, its node and offset. */
  at: { node: Text; offset: number }[];
}

const flatten = (root: Element): Flat => {
  const at: Flat['at'] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('sup, .ds-sr-only, [aria-hidden="true"]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent ?? '';
    for (let i = 0; i < value.length; i += 1) {
      if (/\s/.test(value[i] ?? '')) continue;
      text += value[i];
      at.push({ node: node as Text, offset: i });
    }
  }
  return { text, at };
};

/** The ranges in `root` that hold each of `quotes`, matched without regard to spacing. */
export const quoteRanges = (root: Element, quotes: readonly string[]): Range[] => {
  const flat = flatten(root);
  return quotes.flatMap((quote) => {
    const wanted = quote.replace(/\s+/g, '');
    if (!wanted) return [];
    const start = flat.text.indexOf(wanted);
    if (start < 0) return [];
    const first = flat.at[start];
    const last = flat.at[start + wanted.length - 1];
    if (!first || !last) return [];
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
    return [range];
  });
};

type Highlights = Map<string, unknown> & { delete(name: string): boolean };
const registry = () => (globalThis as { CSS?: { highlights?: Highlights } }).CSS?.highlights;
const HighlightClass = () =>
  (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

const owned = new Map<object, Range[]>();
const redraw = (name: string, sets: Map<object, Range[]>) => {
  const highlights = registry();
  const Highlight = HighlightClass();
  if (!highlights || !Highlight) return;
  const ranges = [...sets.values()].flat();
  if (ranges.length === 0) highlights.delete(name);
  else highlights.set(name, new Highlight(...ranges));
};

/**
 * Marks `ranges` under the answer's own name, replacing what it marked before; gives the undo.
 * Each answer keeps its own set, joined into one highlight for the page.
 */
export const markNoted = (owner: object, ranges: Range[]) => {
  owned.set(owner, ranges);
  redraw(NAME, owned);
  return () => {
    owned.delete(owner);
    redraw(NAME, owned);
  };
};

const flashed = new Map<object, Range[]>();
/** Marks one range more strongly for a moment, as «Vis i svaret» finds it. */
export const flashNoted = (range: Range, ms = 2000) => {
  const key = {};
  flashed.set(key, [range]);
  redraw(FLASH, flashed);
  setTimeout(() => {
    flashed.delete(key);
    redraw(FLASH, flashed);
  }, ms);
};
