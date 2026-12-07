import type { OwnDocument, SourceDocument } from '@genai/ui-blocks';
import type { Turn } from './api.js';

/** What genki titles a cited kept document, since a run never carries its file name (ADR 0077). */
export const keptSourceTitle = 'Eget dokument';

/**
 * A file name made readable, as the platform names a file without a title (#1377 Q6): no extension,
 * underscores or dashes, single spaces. A copy of `cleanFileName` in `@genai/ingest`, which the
 * browser does not load; a name that would be left empty stays as it was.
 */
export const cleanOwnName = (name: string): string => {
  const dot = name.lastIndexOf('.');
  const cleaned = (dot > 0 ? name.slice(0, dot) : name)
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || name;
};

/** A kept document's id in a citation: bare, or `@kept::<id>` where datasets are searched beside it. */
const ownIdOf = (documentId: string) => {
  const at = documentId.lastIndexOf('::');
  return at < 0 ? documentId : documentId.slice(at + 2);
};

/**
 * The answers' cited own documents named by their file names, which only the reader's own lists
 * hold: «Dine dokumenter» and the open project's documents. A document the page does not know keeps
 * «Eget dokument» (#1171 Q9).
 */
export const withOwnNames = (turns: Turn[], lists: Iterable<readonly OwnDocument[]>): Turn[] => {
  const names = new Map<string, string>();
  for (const rows of lists) for (const row of rows) names.set(row.id, row.name);
  if (names.size === 0) return turns;
  const named = (source: SourceDocument) => {
    if (source.title !== keptSourceTitle || !source.documentId) return source;
    const name = names.get(ownIdOf(source.documentId));
    return name ? { ...source, title: cleanOwnName(name) } : source;
  };
  return turns.map((turn) => {
    const answer = turn.answer;
    if (!answer?.sources?.some((s) => s.title === keptSourceTitle)) return turn;
    return { ...turn, answer: { ...answer, sources: answer.sources.map(named) } };
  });
};
