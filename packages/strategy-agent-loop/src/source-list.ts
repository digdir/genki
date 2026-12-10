import { normalizeQueryText } from './intent.js';
import type { AgentRetrieval, ChunkSummary, RunSource } from './workspace.js';

/** ` title="…"`, with a quote in the title escaped so it cannot end the attribute (#1528). */
export const titleText = (title: string | undefined) =>
  title ? ` title=${JSON.stringify(title)}` : '';

/** The title the model sees: a kept file's own name, else the title the source gave (#1528). */
export const shownTitle = (c: {
  title?: string | null | undefined;
  fileName?: string | undefined;
}): string | undefined => c.fileName ?? c.title ?? undefined;

/** The most file names one source shows in the card; the rest are counted (#1528). */
export const maxListedFiles = 30;

/** The most characters of a dataset's description the card shows. */
export const maxDescription = 200;

/** Abbreviations whose full stop ends no sentence, in lower case without that stop. */
const abbreviations = new Set([
  'bl.a',
  'f.eks',
  'm.m',
  'osv',
  'dvs',
  'ca',
  'jf',
  'nr',
  'e.g',
  'i.e',
  'etc',
]);

/** A description's first sentence, ended by `.!?` before a capital, at most 200 characters. */
export const firstSentence = (text: string): string => {
  const whole = text.trim().replace(/\s+/g, ' ');
  const end = [...whole.matchAll(/[.!?](?=\s+[A-ZÆØÅ«"(]|$)/gu)].find(
    (m) =>
      m[0] !== '.' ||
      !abbreviations.has((/[\p{L}.]*$/u.exec(whole.slice(0, m.index))?.[0] ?? '').toLowerCase()),
  );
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

/** The ids in `sources` that the run's list does not name. */
export const unknownSources = (sources: readonly string[], known: readonly string[]) =>
  sources.filter((id) => !known.includes(id));

/** Search arguments as a step records them: an unlisted source id becomes `unknown` (#1528). */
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

/** A step's copy of a value with each listed file name replaced by «Eget dokument» (#1528). */
export const withoutFileNames = (sources: RunSource[] | undefined) => {
  const names = [
    ...new Set((sources ?? []).flatMap((s) => (s.files ?? []).map((f) => f.name))),
  ].filter((n) => n.trim().length > 0);
  // Whole names only, as written or JSON-escaped: a file named «a» leaves «faktura» as it is.
  // And as a planner's query is normalised, so «28045427.pdf» goes in «28045427 pdf» too.
  const forms = [
    ...new Set(names.flatMap((n) => [n, JSON.stringify(n).slice(1, -1), normalizeQueryText(n)])),
  ]
    .filter((f) => f.trim().length > 0)
    .sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${forms.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`,
    'gu',
  );
  const text = (value: string) => value.replace(pattern, keptTitle);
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

/** The retrieval with each kept excerpt carrying its file's name in `fileName` (#1528). */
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
