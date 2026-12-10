import { untrustedData } from '@genai/port-model';
import { norwegianDate } from './prompts.js';
import type { SourceFactsReport } from './source-facts.js';
import { fileSourceLine, firstSentence } from './source-list.js';
import type { AgentRetrieval, RunSource } from './workspace.js';

export interface CardSource {
  /** The id `search` narrows to with `sources` (#1528). */
  id: string;
  name: string;
  /** The first sentence of the dataset's description. */
  description?: string;
  inScope: boolean;
  documents?: number;
  years?: { field: string; from: string; to: string };
}

export interface CardFacts {
  sources: CardSource[];
  filterFields: string[];
  complete: boolean;
}

export interface ServiceCard extends CardFacts {
  name: string;
  purpose?: string;
  searchable: boolean;
  languages: readonly string[];
  filtered: boolean;
  today: Date;
  /**
   * The run's sources, read fresh on every run; their files are listed by name (#1528). Without it
   * the run knows no ids, and `search` cannot be narrowed.
   */
  runSources?: RunSource[];
}

const languageNames: Record<string, string> = {
  nb: 'Norwegian bokmål',
  nn: 'Norwegian nynorsk',
  en: 'English',
};

export const cardSourcesOf = (facts: SourceFactsReport[]): CardSource[] =>
  facts.map((fact) => {
    const years = (fact.yearField ? (fact.filterValues[fact.yearField] ?? []) : [])
      .map((v) => v.value)
      .filter((v) => /^\d{4}$/.test(v))
      .sort();
    const from = years[0];
    const to = years.at(-1);
    const description = fact.description?.trim() ? firstSentence(fact.description) : undefined;
    return {
      id: fact.id,
      name: fact.name ?? fact.id,
      ...(description ? { description } : {}),
      inScope: fact.inScope,
      ...(fact.documents === undefined ? {} : { documents: fact.documents }),
      ...(fact.yearField && from && to ? { years: { field: fact.yearField, from, to } } : {}),
    };
  });

export const collectCardFacts = async (
  retrieval: AgentRetrieval,
  signal: AbortSignal,
): Promise<CardFacts> => {
  const [facts, fields] = await Promise.all([
    retrieval.sourceFacts
      ? retrieval.sourceFacts({ newest: 0, maxValues: 50 }, signal).then(
          (found) => ({ ok: true, sources: cardSourcesOf(found) }),
          () => ({ ok: false, sources: [] }),
        )
      : Promise.resolve({ ok: true, sources: [] }),
    retrieval.filterFields(signal).then(
      (found) => ({ ok: true, names: found.map((f) => f.field) }),
      () => ({ ok: false, names: [] as string[] }),
    ),
  ]);
  return { sources: facts.sources, filterFields: fields.names, complete: facts.ok && fields.ok };
};

const sourceLine = (source: CardSource) => {
  const named = `- ${JSON.stringify(source.id)}: ${JSON.stringify(source.name)}`;
  if (!source.inScope) return `${named}, outside the active filters`;
  const parts = [
    source.documents === undefined
      ? 'number of documents unknown'
      : `${source.documents} documents`,
    ...(source.years
      ? [
          source.years.from === source.years.to
            ? `${source.years.field} ${source.years.from}`
            : `${source.years.field} from ${source.years.from} to ${source.years.to}`,
        ]
      : []),
  ];
  return `${named}, ${parts.join(', ')}.${source.description ? ` ${source.description}` : ''}`;
};

/** The card's list of sources: its datasets, then the project's files and the person's own. */
const sourceLines = (card: ServiceCard) => {
  const known = new Set(card.sources.map((s) => s.id));
  const listed = card.runSources ?? [];
  return [
    ...card.sources.map(sourceLine),
    // A dataset the facts left out is still a source the search can be narrowed to.
    ...listed
      .filter((s) => s.kind === 'dataset' && !known.has(s.id))
      .map((s) => `- ${JSON.stringify(s.id)}`),
    ...listed.filter((s) => s.kind !== 'dataset').map(fileSourceLine),
  ];
};

const choosingNote =
  'search takes sources, a list of these ids, to search only those; without it, it searches all of them. Files attached to this conversation are always searched.';

const missingNote =
  'Excerpts come from a search over these sources, or from files attached to this conversation. A listed file that no search found is still there: the search did not find it.';

export const serviceCardText = (card: ServiceCard, forAnswer = false): string => {
  const languages = card.languages.map((l) => languageNames[l] ?? l);
  const lines = sourceLines(card);
  return [
    'About this service:',
    `You are the service ${JSON.stringify(card.name)}.${card.purpose?.trim() ? ` Its purpose: ${card.purpose.trim()}` : ''}`,
    `When the user says "du", "dere" or "you", they mean this service${card.searchable ? ' and its document collection' : ''}, not this conversation.${card.searchable ? ' A question such as "what is the newest document you have" asks about the collection.' : ''}`,
    ...(lines.length
      ? [
          `Its document collection${card.filtered ? ', within the active filters' : ''}:`,
          untrustedData('sources', lines.join('\n')),
          ...(card.runSources?.length ? [...(forAnswer ? [] : [choosingNote]), missingNote] : []),
        ]
      : []),
    ...(card.filterFields.length && !forAnswer
      ? [
          `Fields the collection can be filtered on: ${card.filterFields.join(', ')}. inspect_filters gives their values.`,
        ]
      : []),
    ...(languages.length ? [`Answer languages: ${languages.join(', ')}.`] : []),
    ...(forAnswer ? [] : [`Today's date is ${norwegianDate(card.today)} (Norwegian time).`]),
  ].join('\n');
};

const cardTtlMs = 5 * 60_000;
const cardCacheSize = 200;

export const cardFactsCache = (now: () => Date) => {
  const entries = new Map<string, { at: number; facts: CardFacts }>();
  return async (key: string, collect: () => Promise<CardFacts>): Promise<CardFacts> => {
    const at = now().getTime();
    const hit = entries.get(key);
    if (hit && at - hit.at < cardTtlMs) return hit.facts;
    const facts = await collect();
    if (facts.complete) {
      if (entries.size >= cardCacheSize) entries.clear();
      entries.set(key, { at, facts });
    }
    return facts;
  };
};
