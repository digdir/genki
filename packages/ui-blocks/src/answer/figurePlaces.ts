import { blocksOf, type Block } from '../markdown/Markdown.js';

const wordsOf = (block: Block): string => {
  switch (block.kind) {
    case 'paragraph':
      return block.lines.join(' ');
    case 'heading':
      return block.text;
    case 'list':
      return block.items.join(' ');
    case 'table':
      return [...block.head, ...block.rows.flat()].join(' ');
    default:
      return '';
  }
};

/** The block each figure is drawn after: the first that names it, «(figur 2)», or else the last. */
export const figurePlaces = (text: string, count: number): Map<number, number[]> => {
  const blocks = blocksOf(text);
  const places = new Map<number, number[]>();
  if (blocks.length === 0) return places;
  const words = blocks.map(wordsOf);
  for (let n = 1; n <= count; n += 1) {
    const named = new RegExp(`(?<![\\p{L}\\p{N}])fig(?:ur|ure)\\s+${n}(?![\\p{N}])`, 'iu');
    const found = words.findIndex((w) => named.test(w));
    const at = found < 0 ? blocks.length - 1 : found;
    places.set(at, [...(places.get(at) ?? []), n]);
  }
  return places;
};
