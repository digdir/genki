import type { Workspace } from './workspace.js';

export interface DeclineNoteText {
  searched?: string | undefined;
  closest?: string | undefined;
}

const most = 3;

const tidy = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 120 ? `${one.slice(0, 119).trimEnd()}…` : one;
};

const distinct = (items: (string | null | undefined)[]) => [
  ...new Set(items.flatMap((i) => (i && i.trim() ? [tidy(i)] : []))),
];

export const declineNote = (
  text: DeclineNoteText,
  workspace: Workspace,
  language: 'nb' | 'nn' | 'en',
): string => {
  const quote = (s: string) => (language === 'en' ? `"${s}"` : `«${s}»`);
  const queries = distinct(workspace.searches.flatMap((s) => s.queries)).slice(0, most);
  const read = workspace.readChunkIds();
  const readTitles = distinct(
    [...workspace.chunks.values()].filter((c) => read.has(c.chunkId)).map((c) => c.title),
  );
  const titles = (
    readTitles.length
      ? readTitles
      : distinct(workspace.searches.flatMap((s) => s.summaries.map((h) => h.title)))
  ).slice(0, most);
  return [
    text.searched && queries.length
      ? text.searched.replaceAll('{queries}', queries.map(quote).join(', '))
      : undefined,
    text.closest && titles.length
      ? text.closest.replaceAll('{documents}', titles.map(quote).join(', '))
      : undefined,
  ]
    .filter(Boolean)
    .join(' ');
};
