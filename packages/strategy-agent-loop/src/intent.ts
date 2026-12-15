import { z } from 'zod';
import type { ConversationTurn } from './workspace.js';

const terms = z.array(z.string().min(1).max(200)).max(50);

export const queryVocabulary = z.strictObject({
  metrics: terms.optional(),
  documentFamilies: z
    .array(z.strictObject({ name: z.string().min(1).max(200), terms }))
    .max(50)
    .optional(),
  countedFamily: z.string().min(1).max(200).optional(),
  datedTerms: terms.optional(),
  organisations: terms.optional(),
  wholeOrganisationTerms: terms.optional(),
  qualifiers: terms.optional(),
  norwegianWords: terms.optional(),
  expansions: z
    .array(z.strictObject({ term: z.string().min(1).max(200), alternatives: terms }))
    .max(100)
    .optional(),
});
export type QueryVocabulary = z.infer<typeof queryVocabulary>;

export type AnswerType = 'numeric-fact' | 'comparison' | 'definition' | 'explanation' | 'lookup';

export interface QueryIntent {
  'answer-type': AnswerType;
  entity: string | null;
  'year-or-date': string | null;
  metric: string | null;
  'doc-family-preference': string | null;
  'scope-signals': string[];
}

const yearPattern = /\b(?:19|20)\d{2}\b/;

export const extractTargetYear = (text: string): string | null =>
  yearPattern.exec(text)?.[0] ?? null;

const historyText = (history: ConversationTurn[]) => history.map((m) => m.text).join(' ');

const mentions = (text: string, list: readonly string[] | undefined) =>
  (list ?? []).some((t) => text.includes(t.toLowerCase()));

const inferTargetMetric = (query: string, vocabulary: QueryVocabulary): string | null => {
  const q = query.toLowerCase();
  return vocabulary.metrics?.find((m) => q.includes(m.toLowerCase())) ?? null;
};

export const questionWords = new Set(
  (
    'Hva Hvem Hvor Hvordan Hvorfor Hvilke Hvilken Hvilket Når Har Hadde Er Var Finnes Fins Kan Kunne Skal Bør Må Gi Vis Finn List ' +
    'Kva Kven Kvar Kor Korleis Kvifor Finst Gje ' +
    'What Who Where How Why When Which Has Have Had Is Are Was Were Does Do Did Can Could Should Give Show Find List Compare Sammenlign Samanlikn'
  ).split(' '),
);

const capitalised = /[A-ZÆØÅ][A-Za-zÆØÅæøå0-9.-]+/g;

const inferTargetEntity = (query: string): string | null => {
  const primary = query.split(/(?:\?\s+|(?<!\S)(?:Hvis|If)\b)/, 2)[0] ?? '';
  const words = (primary.match(capitalised) ?? []).filter((w) => !questionWords.has(w));
  return words.length ? words.join(' ') : null;
};

const inferAnswerType = (query: string): AnswerType => {
  const q = query.toLowerCase();
  if (
    ['hvor mange', 'kor mange', 'how many', 'antall', 'hva er tallet', 'what is the number'].some(
      (t) => q.includes(t),
    )
  )
    return 'numeric-fact';
  if (['sammenlign', 'compare', 'forskjell', 'versus', 'vs'].some((t) => q.includes(t)))
    return 'comparison';
  if (
    q.startsWith('hva er') ||
    q.startsWith('what is') ||
    q.includes('definisjon') ||
    q.includes('definition')
  )
    return 'definition';
  if (['hvorfor', 'why', 'hvordan', 'how'].some((t) => q.startsWith(t))) return 'explanation';
  return 'lookup';
};

const inferDocFamilyPreference = (
  query: string,
  history: ConversationTurn[],
  vocabulary: QueryVocabulary,
): string | null => {
  const combined = `${query.toLowerCase()} ${historyText(history).toLowerCase()}`;
  const family = vocabulary.documentFamilies?.find((f) => mentions(combined, f.terms));
  if (family) return family.name;
  if (extractTargetYear(query) && inferTargetMetric(query, vocabulary))
    return vocabulary.countedFamily ?? null;
  return null;
};

const inferScopeSignals = (
  query: string,
  history: ConversationTurn[],
  vocabulary: QueryVocabulary,
): string[] => {
  const text = `${query} ${historyText(history)}`;
  const c = text.toLowerCase();
  return [
    ...(extractTargetYear(text) ? ['year-bounded'] : []),
    ...(mentions(c, vocabulary.organisations) ? ['organization-bounded'] : []),
    ...(c.includes('2022') || c.includes('2021') || c.includes('2020') ? ['time-specific'] : []),
    ...(mentions(c, vocabulary.wholeOrganisationTerms) ? ['group-scope'] : []),
    ...(mentions(c, vocabulary.qualifiers) ? ['qualified-metric'] : []),
  ];
};

export const inferQueryIntent = (
  query: string,
  history: ConversationTurn[],
  vocabulary: QueryVocabulary = {},
): QueryIntent => ({
  'answer-type': inferAnswerType(query),
  entity: inferTargetEntity(query) ?? inferTargetEntity(historyText(history)),
  'year-or-date': extractTargetYear(query) ?? extractTargetYear(historyText(history)),
  metric:
    inferTargetMetric(query, vocabulary) ?? inferTargetMetric(historyText(history), vocabulary),
  'doc-family-preference': inferDocFamilyPreference(query, history, vocabulary),
  'scope-signals': inferScopeSignals(query, history, vocabulary),
});

export const normalizeQueryText = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const extractYears = (text: string) => [
  ...new Set([...text.matchAll(/\b(19|20)\d{2}\b/g)].map((m) => m[0])),
];

const detectNorwegianQuery = (text: string, vocabulary: QueryVocabulary) => {
  const n = normalizeQueryText(text);
  return (
    /[æøå]/.test(n) ||
    [
      ' hvordan ',
      ' hva ',
      ' hvor ',
      ' hvilke ',
      ...(vocabulary.norwegianWords ?? []).map((w) => ` ${w.toLowerCase()}`),
    ].some((t) => n.includes(t))
  );
};

export const queryExpansionTerms = (text: string, vocabulary: QueryVocabulary = {}): string[] => {
  const n = normalizeQueryText(text);
  const expansions = (vocabulary.expansions ?? []).flatMap(({ term, alternatives }) =>
    new RegExp(`(?<!\\p{L})${escapeRegex(normalizeQueryText(term))}(?!\\p{L})`, 'u').test(n)
      ? alternatives
      : [],
  );
  const focus = [
    ...(/\b(hvor mange|antall|how many|number of)\b/.test(n)
      ? ['eksakt tall', 'oppgitt', 'reported figure']
      : []),
    ...(extractYears(n).length ? (vocabulary.datedTerms ?? []) : []),
    ...(/\b(når|when|date|dato)\b/.test(n) ? ['tidslinje', 'date', 'published'] : []),
  ];
  return [...new Set([...expansions, ...focus])];
};

const joinQueryParts = (...parts: (string | null | undefined)[]) =>
  parts
    .map((p) => (p ?? '').trim())
    .filter((p) => p.length > 0)
    .join(' ');

export const uniqueNormalizedQueries = (queries: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of queries) {
    const n = normalizeQueryText(q);
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
};

const intentAwareQueryVariants = (
  query: string,
  intent: QueryIntent,
  extraTerms: string[],
  vocabulary: QueryVocabulary,
) => {
  const { metric, entity } = intent;
  const year = intent['year-or-date'];
  const metricExpansions = queryExpansionTerms(metric ?? query, vocabulary).filter(
    (t) => normalizeQueryText(t) !== normalizeQueryText(metric ?? ''),
  );
  const metricSpecific = metricExpansions[0];
  const disambiguating = metricExpansions[1] ?? extraTerms[0];
  const numericFocus =
    intent['answer-type'] === 'numeric-fact'
      ? detectNorwegianQuery(query, vocabulary)
        ? 'oppgitt tall'
        : 'reported figure'
      : undefined;
  return uniqueNormalizedQueries([
    joinQueryParts(metric, entity, year),
    joinQueryParts(metricSpecific, entity, year),
    joinQueryParts(entity, intent['doc-family-preference'], year, metric),
    joinQueryParts(entity, disambiguating, metric, year),
    joinQueryParts(entity, metric, year, numericFocus),
  ]);
};

export const plannedQueryBatch = (
  query: string,
  history: ConversationTurn[],
  plannerPhrases: string[],
  extraTerms: string[] = [],
  vocabulary: QueryVocabulary = {},
): string[] => {
  const generated = intentAwareQueryVariants(
    query,
    inferQueryIntent(query, history, vocabulary),
    extraTerms,
    vocabulary,
  );
  return uniqueNormalizedQueries([...plannerPhrases, ...generated]).slice(0, 6);
};
