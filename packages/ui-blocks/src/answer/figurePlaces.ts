import { blocksOf, type Block } from '../markdown/Markdown.js';
import type { Figure } from '@genai/contracts/figures';
import type { SourceCitation } from '../sources/pairing.js';
import type { SourceDocument } from '../sources/types.js';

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

/** A number for each excerpt the figures' cells cite: the answer's own where it has one, else the next free one. */
export const cellNumbers = (
  figures: readonly Figure[],
  known: (chunkId: string) => number | undefined,
  used = 0,
): Map<string, number> => {
  const ids = figures.flatMap((figure) =>
    figure.origin === 'extracted'
      ? figure.table.rows.flatMap((_, r) =>
          figure.table.columns.flatMap((c) => figure.table.cites?.[String(r)]?.[c.key] ?? []),
        )
      : [],
  );
  const numbers = new Map<string, number>();
  for (const id of ids) {
    const n = known(id);
    if (n !== undefined) numbers.set(id, n);
  }
  let next = Math.max(used, ...numbers.values()) + 1;
  for (const id of ids)
    if (!numbers.has(id)) {
      numbers.set(id, next);
      next += 1;
    }
  return numbers;
};

/** The excerpts the figures' cells cite, after the text's own, so «Kilder» shows them as cited. */
export const withFigureCitations = (
  citations: readonly SourceCitation[],
  figures: readonly Figure[] | undefined,
  sources: readonly SourceDocument[] | undefined,
): SourceCitation[] => {
  if (!figures?.length) return [...citations];
  const named = new Set(citations.flatMap((c) => (c.chunkId ? [c.chunkId] : [])));
  const added = [...cellNumbers(figures, () => undefined).keys()].flatMap((chunkId) => {
    if (named.has(chunkId)) return [];
    const source = sources?.find((s) => s.excerpts.some((e) => e.chunkId === chunkId));
    return source
      ? [{ chunkId, ...(source.documentId ? { documentId: source.documentId } : {}) }]
      : [];
  });
  return [...citations, ...added];
};
