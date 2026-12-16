const endings = ['ene', 'ane', 'er', 'en', 'et', 'a', 'e'];
const shortestStem = 4;
const shortestTail = 5;

/** A word without its bokmål ending: «rapporter» becomes «rapport». */
export const stem = (word: string) => {
  const ending = endings.find((e) => word.endsWith(e) && word.length - e.length >= shortestStem);
  return ending ? word.slice(0, -ending.length) : word;
};

export interface Span {
  at: number;
  end: number;
}

/** Where a query word hits: as typed, or when its stem and a text word's stem are one, or one ends the other. */
export const findWord = (word: string, text: string): Span | undefined => {
  const lower = text.toLowerCase();
  const typed = word.toLowerCase();
  const at = lower.indexOf(typed);
  if (at >= 0) return { at, end: at + typed.length };
  const root = stem(typed);
  for (const m of lower.matchAll(/[\p{L}\p{N}]+/gu)) {
    const tail = stem(m[0]);
    if (tail.endsWith(root) || (tail.length >= shortestTail && root.endsWith(tail)))
      return { at: m.index, end: m.index + m[0].length };
  }
  return undefined;
};

export const queryWords = (query: string) => query.trim().split(/\s+/).filter(Boolean);

export const matchesWords = (query: string, text: string) =>
  queryWords(query).every((w) => findWord(w, text));
