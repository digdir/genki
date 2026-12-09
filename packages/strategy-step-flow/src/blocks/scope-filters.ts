import { z } from 'zod';

export const scopeSchema = z
  .looseObject({
    brief: z.string().nullish(),
    term: z.string().nullish(),
    subQuestions: z.array(z.string()).nullish(),
    filters: z
      .looseObject({
        types: z.array(z.string()).nullish(),
        years: z
          .looseObject({ from: z.number().int().nullish(), to: z.number().int().nullish() })
          .nullish(),
        orgs: z.array(z.string()).nullish(),
      })
      .nullish(),
  })
  .nullish();

export type Scope = z.infer<typeof scopeSchema>;

const unmatchedSchema = z.looseObject({
  types: z.array(z.string()).nullish(),
  orgs: z.array(z.string()).nullish(),
});

export const unmatchedOf = (filters: unknown) =>
  unmatchedSchema.safeParse((filters as { unmatched?: unknown } | null | undefined)?.unmatched)
    .data;

export const scopeFieldParams = {
  typeField: z.string().min(1).optional(),
  yearField: z.string().min(1).optional(),
  organisationFields: z.array(z.string().min(1)).min(1).max(4).optional(),
};

export interface ScopeFields {
  typeField?: string | undefined;
  yearField?: string | undefined;
  organisationFields?: string[] | undefined;
}

export interface ScopeFilters {
  types: string[];
  years: number[];
  orgs: string[];
  filters: Record<string, (string | number)[]>;
  organisationFields: string[];
  unmatched: { types: string[]; orgs: string[] };
  wider?: { filters: Record<string, (string | number)[]>; organisationFields: string[] };
}

export const minQueries = 3;
export const maxQueries = 6;
const earliestYear = 1990;
const mostYears = 100;

const fold = (text: string) => text.normalize('NFC').toLowerCase();

const wordsOf = (text: string) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

export const namedTypes = (query: string, types: string[]) => {
  const words = wordsOf(query);
  return [...new Set(types)].filter((type) => {
    const name = fold(type.trim());
    return name.length >= 4 && words.some((w) => w.startsWith(name));
  });
};

const yearPattern = /(?<![\p{L}\p{N}])((?:19|20)\d{2})(?![\p{L}\p{N}])/gu;
const unitAfter = /^\s*([\p{L}%]+)/u;
const currencyBefore = /(?:kr|nok|eur|usd|\$|€)\.?\s*$/u;
const amountUnits = new Set(
  'kr krone kroner nok mnok eur euro usd dollar % prosent tusen mill million millioner mrd milliard milliarder ansatte årsverk stillinger personer saker timer dager stk'.split(
    ' ',
  ),
);

export const namedYears = (query: string, now: Date) => {
  const latest = now.getUTCFullYear() + 1;
  const years = new Set<number>();
  for (const m of query.matchAll(yearPattern)) {
    const end = m.index + m[0].length;
    const unit = unitAfter.exec(query.slice(end, end + 16))?.[1];
    if (unit && amountUnits.has(fold(unit))) continue;
    if (currencyBefore.test(fold(query.slice(Math.max(0, m.index - 8), m.index)))) continue;
    const year = Number(m[1]);
    if (year >= earliestYear && year <= latest) years.add(year);
  }
  return [...years].toSorted((a, b) => a - b);
};

const nameParts = (whole: string) => {
  const open = whole.lastIndexOf('(');
  if (open < 1 || !whole.endsWith(')')) return [];
  const inner = whole.slice(open + 1, -1);
  const outer = whole.slice(0, open).trimEnd();
  return inner && outer && !/[()]/.test(inner) ? [outer, inner] : [];
};

const namesOf = (value: string) => {
  const whole = value.trim();
  return new Set([whole, ...nameParts(whole)].map(fold));
};

const endings = ['ens', 'ets', 'en', 'et', 'e', 'a', 's'];

export const stemOf = (word: string) => {
  const ending = endings.find((e) => word.endsWith(e) && word.length - e.length >= 3);
  return ending ? word.slice(0, -ending.length) : word;
};

const minPhraseStem = 6;

const sameName = (value: string, known: string) => {
  const asked = fold(value.trim());
  const name = fold(known.trim());
  if (!asked || !name) return false;
  if (name.startsWith(`${asked} `) || name.endsWith(` ${asked}`)) return true;
  const words = wordsOf(asked);
  if (words.length !== 1) return false;
  const stem = stemOf(words[0] as string);
  const own = wordsOf(name);
  if (own.length === 1) return stemOf(own[0] as string) === stem;
  return stem.length >= minPhraseStem && own.some((w) => stemOf(w) === stem);
};

const matchOne = (value: string, known: string[]) => {
  const asked = namesOf(value);
  const same = known.filter((k) => [...namesOf(k)].some((n) => asked.has(n)));
  if (same.length > 0) return same;
  const words = new Set(wordsOf(value));
  const loose = [
    ...namedTypes(value, known),
    ...known.filter((k) => fold(k.trim()).length < 4 && words.has(fold(k.trim()))),
  ];
  if (loose.length > 0) return loose;
  return known.filter((k) => sameName(value, k));
};

export const mentions = (text: string, value: string) => {
  const stems = new Set(wordsOf(text).map(stemOf));
  const asked = wordsOf(value)
    .map(stemOf)
    .filter((w) => w.length >= 3);
  return asked.length > 0 && asked.every((w) => stems.has(w));
};

export const matchValues = (asked: string[], known: string[]) => {
  const found = asked.map((value) => ({ value, same: matchOne(value, known) }));
  return {
    matched: [...new Set(found.flatMap((f) => f.same))],
    unmatched: found.filter((f) => f.same.length === 0).map((f) => f.value),
  };
};

export const knownValues = (asked: string[], known: string[]) => matchValues(asked, known).matched;

export const namesFilters = (scope: Scope) => {
  const f = scope?.filters;
  const unmatched = unmatchedOf(f);
  return Boolean(
    f &&
    (f.types?.some((t) => t.trim()) ||
      f.orgs?.some((o) => o.trim()) ||
      unmatched?.types?.some((t) => t.trim()) ||
      unmatched?.orgs?.some((o) => o.trim()) ||
      typeof f.years?.from === 'number' ||
      typeof f.years?.to === 'number'),
  );
};

export const questionScope = (
  query: string,
  fields: ScopeFields,
  typeValues: string[],
  now: Date,
): Scope => {
  const types = fields.typeField ? namedTypes(query, typeValues) : [];
  const years = fields.yearField ? namedYears(query, now) : [];
  if (types.length === 0 && years.length === 0) return undefined;
  return {
    from: 'question',
    filters: {
      ...(types.length > 0 ? { types } : {}),
      ...(years.length > 0 ? { years: { from: years[0], to: years.at(-1) } } : {}),
    },
  };
};

const clean = (values: (string | null | undefined)[] | null | undefined) => [
  ...new Set((values ?? []).flatMap((v) => (v?.trim() ? [v.trim()] : []))),
];

const yearsOf = (
  range: { from?: number | null | undefined; to?: number | null | undefined },
  now: Date,
) => {
  const to = range.to ?? now.getUTCFullYear();
  const from = range.from ?? Math.max(earliestYear, to - mostYears + 1);
  const [low, high] = from <= to ? [from, to] : [to, from];
  const first = Math.max(low, high - mostYears + 1);
  return Array.from({ length: high - first + 1 }, (_, i) => first + i);
};

export const scopeFilters = (
  scope: Scope,
  fields: ScopeFields,
  now: Date,
): ScopeFilters | undefined => {
  const wanted = scope?.filters;
  if (!wanted) return undefined;
  const types = clean(wanted.types);
  const orgs = clean(wanted.orgs);
  const range = wanted.years;
  const years =
    range && (typeof range.from === 'number' || typeof range.to === 'number')
      ? yearsOf(range, now)
      : [];
  const asked = unmatchedOf(wanted);
  const unmatched = { types: clean(asked?.types), orgs: clean(asked?.orgs) };
  if (
    types.length === 0 &&
    years.length === 0 &&
    orgs.length === 0 &&
    unmatched.types.length === 0 &&
    unmatched.orgs.length === 0
  )
    return undefined;
  const need = (named: unknown[], field: unknown, what: string, param: string) => {
    if (named.length > 0 && !field)
      throw new Error(`the plan narrows by ${what}, and the step sets no ${param}`);
  };
  need(types, fields.typeField, 'document type', 'typeField');
  need(years, fields.yearField, 'year', 'yearField');
  need(orgs, fields.organisationFields?.length, 'organisation', 'organisationFields');
  const narrowed = (byType: string[], byOrg: string[]) => ({
    filters: {
      ...(byType.length > 0 && fields.typeField ? { [fields.typeField]: byType } : {}),
      ...(years.length > 0 && fields.yearField ? { [fields.yearField]: years } : {}),
    },
    organisationFields: byOrg.length > 0 ? (fields.organisationFields ?? []) : [],
  });
  const widen =
    (unmatched.types.length > 0 && types.length > 0) ||
    (unmatched.orgs.length > 0 && orgs.length > 0);
  return {
    types,
    years,
    orgs,
    ...narrowed(types, orgs),
    unmatched,
    ...(widen
      ? {
          wider: narrowed(
            unmatched.types.length > 0 ? [] : types,
            unmatched.orgs.length > 0 ? [] : orgs,
          ),
        }
      : {}),
  };
};

const lookupsOf = (
  filters: Record<string, (string | number)[]>,
  organisationFields: string[],
  orgs: string[],
  base: Record<string, unknown>,
) =>
  organisationFields.length === 0
    ? [{ ...base, ...filters }]
    : organisationFields.map((field) => ({ ...base, ...filters, [field]: orgs }));

export const scopeLookupGroups = (scoped: ScopeFilters, base: Record<string, unknown> = {}) => ({
  primary: lookupsOf(scoped.filters, scoped.organisationFields, scoped.orgs, base),
  wider: scoped.wider
    ? lookupsOf(scoped.wider.filters, scoped.wider.organisationFields, scoped.orgs, base)
    : [],
});

export const scopeLookups = (
  scoped: ScopeFilters,
  base: Record<string, unknown> = {},
): Record<string, unknown>[] => {
  const groups = scopeLookupGroups(scoped, base);
  return [...groups.primary, ...groups.wider];
};

const yearSpan =
  /(?:(?<![\p{L}\p{N}])(?:fra|from|i|in|mellom|between)\s+)?(?<![\p{L}\p{N}])(?:19|20)\d{2}(?:\s*(?:-|\u2013|til|to|og|and)\s*(?:19|20)\d{2})?(?![\p{L}\p{N}])/giu;

export const scopedQuery = (query: string, scope: Scope, scoped: ScopeFilters | undefined) => {
  const plain = scoped?.years.length
    ? query
        .replace(yearSpan, ' ')
        .replace(/\s+([?.!,])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
    : query;
  const term = scope?.term?.trim();
  const named = term && !fold(plain).includes(fold(term)) ? `${plain} ${term}`.trim() : plain;
  return named || query;
};

export const scopeQueries = (scope: Scope, query: string) => {
  const asked = clean(scope?.subQuestions);
  if (asked.length === 0) return [];
  const take = Math.min(Math.max(asked.length + 1, minQueries), maxQueries);
  return clean([query, ...asked, scope?.brief]).slice(0, take);
};

export const scopeSummary = (scoped: ScopeFilters) => ({
  ...(scoped.types.length > 0 ? { types: scoped.types } : {}),
  ...(scoped.years.length > 0 ? { years: { from: scoped.years[0], to: scoped.years.at(-1) } } : {}),
  ...(scoped.orgs.length > 0 ? { orgs: scoped.orgs } : {}),
});

export const unmatchedValues = (scoped: ScopeFilters) => [
  ...scoped.unmatched.types,
  ...scoped.unmatched.orgs,
];

export const unmatchedNote = (scoped: ScopeFilters) => {
  const missed = unmatchedValues(scoped);
  return missed.length === 0
    ? ''
    : `${missed.join(', ')} matched no value in the dataset, so the search for ${missed.length === 1 ? 'it' : 'them'} ran without that filter. Do not say the sources lack ${missed.length === 1 ? 'it' : 'them'} unless the documents show it.`;
};

export const scopeLabel = (scoped: ScopeFilters) => {
  const first = scoped.years[0];
  const last = scoped.years.at(-1);
  return [
    ...scoped.types,
    ...(first === undefined ? [] : [first === last ? `${first}` : `${first} to ${last}`]),
    ...scoped.orgs,
  ].join(', ');
};
