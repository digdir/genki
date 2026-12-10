import type { AgentRetrieval, ChunkSummary, RunSource } from './workspace.js';

/** The title the model sees: a kept file's own name, else the title the source gave (#1528). */
export const shownTitle = (c: {
  title?: string | null | undefined;
  fileName?: string | undefined;
}): string | undefined => c.fileName ?? c.title ?? undefined;

/** The most file names one source shows in the card; the rest are counted (#1528). */
export const maxListedFiles = 30;

/** The most characters of a dataset's description the card shows. */
export const maxDescription = 200;

/**
 * A description's first sentence, at most 200 characters. A sentence ends at `.`, `!` or `?` before
 * a capital letter or the end, so «fra 1. oktober» and «kudos.dfo.no» do not end it.
 */
export const firstSentence = (text: string): string => {
  const whole = text.trim().replace(/\s+/g, ' ');
  const end = /[.!?](?=\s+[A-ZÆØÅ«"(]|$)/u.exec(whole);
  const sentence = end ? whole.slice(0, end.index + 1) : whole;
  return sentence.length <= maxDescription
    ? sentence
    : `${sentence.slice(0, maxDescription - 1).trimEnd()}…`;
};

const fileKinds: Record<string, string> = {
  project: 'the documents of this project',
  own: "the user's own documents (Dine dokumenter)",
};

/** A project's or the person's own files as one card line, at most 30 names. */
export const fileSourceLine = (source: RunSource) => {
  const files = source.files ?? [];
  const what = fileKinds[source.kind] ?? source.kind;
  if (files.length === 0) return `- ${JSON.stringify(source.id)}: ${what}, no files`;
  const shown = files.slice(0, maxListedFiles).map((f) => f.name);
  const rest = files.length - shown.length;
  return (
    `- ${JSON.stringify(source.id)}: ${what}, ${files.length} ${files.length === 1 ? 'file' : 'files'}: ` +
    `${shown.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`
  );
};

/**
 * The ids `sources` names that the run's list does not, in the order given. A run without a list
 * knows no ids, so every id it is given is unknown.
 */
export const unknownSources = (sources: readonly string[], known: readonly string[]) =>
  sources.filter((id) => !known.includes(id));

/**
 * The search arguments as a step records them: an id the list does not name is recorded as
 * `unknown`, since the model may have written a file's name there (#1528).
 */
export const recordedSearchArgs = (args: unknown, known: readonly string[]): unknown => {
  if (!args || typeof args !== 'object' || !('sources' in args)) return args;
  const sources = (args as { sources: unknown }).sources;
  if (!Array.isArray(sources)) return { ...args, sources: 'unknown' };
  return {
    ...args,
    sources: sources.map((id) => (typeof id === 'string' && known.includes(id) ? id : 'unknown')),
  };
};

/** What a step shows in place of a kept file's name: the title ADR 0077 gives it. */
export const keptTitle = 'Eget dokument';

/**
 * A step's copy of what the model saw or wrote, with every listed file's name replaced by
 * «Eget dokument»: the names are for the model only (#1528). Strings are replaced inside objects and
 * lists too, longest name first, so a name that holds a shorter one is replaced whole.
 */
export const withoutFileNames = (sources: RunSource[] | undefined) => {
  const names = [...new Set((sources ?? []).flatMap((s) => (s.files ?? []).map((f) => f.name)))]
    .filter((n) => n.trim().length > 0)
    .sort((a, b) => b.length - a.length);
  const text = (value: string) =>
    names.reduce((out, name) => out.split(name).join(keptTitle), value);
  const redact = (value: unknown): unknown =>
    typeof value === 'string'
      ? text(value)
      : Array.isArray(value)
        ? value.map(redact)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]))
          : value;
  return names.length === 0 ? <T>(value: T) => value : <T>(value: T) => redact(value) as T;
};

/**
 * The run's retrieval with each kept excerpt carrying its file's name in `fileName`, from the run's
 * source list. Only the model's view uses it: the chunk's title stays «Eget dokument» (ADR 0077).
 */
export const withFileNames = (retrieval: AgentRetrieval, sources: RunSource[]): AgentRetrieval => {
  const names = new Map(sources.flatMap((s) => (s.files ?? []).map((f) => [f.document, f.name])));
  if (names.size === 0) return retrieval;
  const named = <C extends ChunkSummary>(c: C): C => {
    const name = c.own === 'kept' && c.document !== undefined ? names.get(c.document) : undefined;
    return name === undefined ? c : { ...c, fileName: name };
  };
  const wrapped = Object.create(retrieval) as AgentRetrieval;
  wrapped.search = async (queries, options, signal) => {
    const outcome = await retrieval.search(queries, options, signal);
    return { ...outcome, chunks: outcome.chunks.map(named) };
  };
  wrapped.read = async (ids, signal) => (await retrieval.read(ids, signal)).map(named);
  wrapped.readRange = async (document, from, to, signal) =>
    (await retrieval.readRange(document, from, to, signal)).map(named);
  wrapped.rerank = async (query, chunks, signal, onDegraded) =>
    (await retrieval.rerank(query, chunks, signal, onDegraded)).map(named);
  return wrapped;
};
