import type { PageRun } from '../answer/referenceList.js';

/** A document the note cites, kept with the note so the list outlives the thread it came from. */
export interface NoteSource {
  /** The document's key: the same document from two answers is one source. */
  key: string;
  /** The document in the collection, for Dokumentvisning; a web page has only its address. */
  documentId?: string | undefined;
  title: string;
  year?: number | undefined;
  publisher?: string | undefined;
  url?: string | undefined;
  /** The pages the brought-in text cites, joined where they touch. */
  pages: readonly PageRun[];
}

/** Where brought-in text came from, so the answer can mark it and the note can lead back. */
export interface NoteOrigin {
  /** The thread, when the host has one: a note is the reader's across threads. */
  threadId?: string | undefined;
  /** The answer's turn. */
  turnId: string;
  /** The words as they stand in the answer, without its footnotes: what the answer marks. */
  text: string;
  /** The keys of the documents the text cites: listed while the text is in the note. */
  sources?: readonly string[] | undefined;
}

/** Chosen text cut to a chip's length, on a word, with an ellipsis when cut. */
export const quoteLabel = (text: string, max = 60) => {
  const words = text.replace(/\s+/g, ' ').trim();
  if (words.length <= max) return `«${words}»`;
  const cut = words.slice(0, max);
  return `«${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max)} …»`;
};

/** Text chosen in an answer, as the answer hands it to the note. */
export interface NoteExcerpt {
  /** Clean HTML: the blocks the note allows, without footnotes. */
  html: string;
  /** The words, without footnotes, for the answer to find them again. */
  text: string;
  /** The documents its footnotes cited, in the order they first appear. */
  sources: readonly NoteSource[];
}

export interface Note {
  id: string;
  /** Clean HTML, as the editor holds it. */
  html: string;
  /** Every document the note has cited, by key; the list shows those of text still in it. */
  sources: Readonly<Record<string, NoteSource>>;
  /** What was brought in, by the index each section's `data-origin` names. */
  origins: readonly NoteOrigin[];
}

/** The reader's notes. One for now; a list, so more can come without a new stored shape. */
export interface NoteBook {
  notes: readonly Note[];
  current: string;
}

export const emptyNote = (id = 'note-1'): Note => ({ id, html: '', sources: {}, origins: [] });

export const emptyBook = (): NoteBook => {
  const note = emptyNote();
  return { notes: [note], current: note.id };
};

export const currentNote = (book: NoteBook): Note =>
  book.notes.find((note) => note.id === book.current) ?? book.notes[0] ?? emptyNote();

export const withNote = (book: NoteBook, note: Note): NoteBook => ({
  ...book,
  notes: book.notes.some((one) => one.id === note.id)
    ? book.notes.map((one) => (one.id === note.id ? note : one))
    : [...book.notes, note],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

const readRuns = (value: unknown): PageRun[] =>
  Array.isArray(value)
    ? value.flatMap((run): PageRun[] =>
        Array.isArray(run) &&
        run.length === 2 &&
        Number.isInteger(run[0]) &&
        Number.isInteger(run[1])
          ? [[run[0] as number, run[1] as number]]
          : [],
      )
    : [];

const readSource = (key: string, value: unknown): NoteSource | undefined => {
  if (!isRecord(value)) return undefined;
  const year = typeof value.year === 'number' ? value.year : undefined;
  const url = str(value.url);
  return {
    key,
    ...(str(value.documentId) ? { documentId: str(value.documentId) } : {}),
    title: str(value.title) ?? '',
    ...(year === undefined ? {} : { year }),
    ...(str(value.publisher) ? { publisher: str(value.publisher) } : {}),
    // Only a web address: the list draws it as a link.
    ...(url && /^https?:\/\//i.test(url) ? { url } : {}),
    pages: readRuns(value.pages),
  };
};

const readOrigin = (value: unknown): NoteOrigin[] => {
  if (!isRecord(value)) return [];
  const turnId = str(value.turnId);
  const text = str(value.text);
  if (!turnId || text === undefined) return [];
  const threadId = str(value.threadId);
  const sources = Array.isArray(value.sources)
    ? value.sources.filter((key): key is string => typeof key === 'string')
    : [];
  return [
    { turnId, text, ...(threadId ? { threadId } : {}), ...(sources.length ? { sources } : {}) },
  ];
};

/** Reads a stored note book, leaving out what it cannot read; the editor cleans the HTML. */
export const readBook = (stored: unknown): NoteBook => {
  if (!isRecord(stored) || !Array.isArray(stored.notes)) return emptyBook();
  const notes = stored.notes.flatMap((value): Note[] => {
    if (!isRecord(value) || !str(value.id)) return [];
    const sources = isRecord(value.sources)
      ? Object.fromEntries(
          Object.entries(value.sources).flatMap(([key, one]) => {
            const source = readSource(key, one);
            return source ? [[key, source] as const] : [];
          }),
        )
      : {};
    return [
      {
        id: str(value.id) as string,
        html: str(value.html) ?? '',
        sources,
        origins: Array.isArray(value.origins) ? value.origins.flatMap(readOrigin) : [],
      },
    ];
  });
  const [first] = notes;
  if (!first) return emptyBook();
  const current = str(stored.current);
  return {
    notes,
    current: current && notes.some((note) => note.id === current) ? current : first.id,
  };
};

/** Pages joined where they touch or overlap. */
export const joinPages = (runs: readonly PageRun[]): PageRun[] => {
  const joined: [number, number][] = [];
  for (const [from, to] of runs.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = joined.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
};

const attribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Adds an excerpt at the note's end, in a section naming its origin, and merges its sources. */
export const addExcerpt = (
  note: Note,
  excerpt: NoteExcerpt,
  origin: Omit<NoteOrigin, 'text'>,
): Note => {
  const at = note.origins.length;
  const sources = { ...note.sources };
  for (const source of excerpt.sources) {
    const had = sources[source.key];
    sources[source.key] = had
      ? { ...had, pages: joinPages([...had.pages, ...source.pages]) }
      : { ...source, pages: joinPages(source.pages) };
  }
  return {
    ...note,
    html: `${note.html}<section data-origin="${attribute(String(at))}">${excerpt.html}</section>`,
    sources,
    origins: [
      ...note.origins,
      { ...origin, text: excerpt.text, sources: excerpt.sources.map((source) => source.key) },
    ],
  };
};
