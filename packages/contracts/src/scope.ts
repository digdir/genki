export const scopeFormats = ['answer-table', 'report', 'answer'] as const;
export type ScopeFormat = (typeof scopeFormats)[number];

export interface ScopeFilters {
  types?: string[];
  years?: { from?: number; to?: number };
  orgs?: string[];
}

export interface ScopeAmbiguity {
  question: string;
  options: string[];
}

export interface ResearchScope {
  question?: string;
  brief: string;
  term?: string;
  include: string[];
  exclude: string[];
  subQuestions: string[];
  filters: ScopeFilters;
  format: ScopeFormat;
  estimate: { kr: number; seconds: number };
  ambiguity?: ScopeAmbiguity;
}

export const maxScopeQuestion = 2000;
export const maxScopeBrief = 500;
export const maxScopeRules = 8;
export const maxScopeRuleText = 200;
export const maxScopeSubQuestions = 10;
export const maxScopeSubQuestionText = 200;
export const maxScopeFilterItems = 20;
export const maxScopeShortText = 100;
export const maxScopeOptions = 4;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const textOf = (v: unknown, length: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, length) : undefined;

const textsOf = (v: unknown, max: number, length: number): string[] =>
  Array.isArray(v)
    ? v.flatMap((s) => (textOf(s, length) ? [textOf(s, length) as string] : [])).slice(0, max)
    : [];

const yearOf = (v: unknown) =>
  Number.isInteger(v) && (v as number) >= 1000 && (v as number) <= 9999 ? (v as number) : undefined;

const yearsOf = (v: unknown): ScopeFilters['years'] => {
  if (!isObject(v)) return undefined;
  let from = yearOf(v.from);
  let to = yearOf(v.to);
  if (from !== undefined && to !== undefined && from > to) [from, to] = [to, from];
  return from === undefined && to === undefined
    ? undefined
    : { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
};

const filtersOf = (v: unknown): ScopeFilters => {
  const raw = isObject(v) ? v : {};
  const types = textsOf(raw.types, maxScopeFilterItems, maxScopeShortText);
  const orgs = textsOf(raw.orgs, maxScopeFilterItems, maxScopeShortText);
  const years = yearsOf(raw.years);
  return {
    ...(types.length ? { types } : {}),
    ...(years ? { years } : {}),
    ...(orgs.length ? { orgs } : {}),
  };
};

const amountOf = (v: unknown, digits: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
    ? Math.round(v * 10 ** digits) / 10 ** digits
    : 0;

const ambiguityOf = (v: unknown): ScopeAmbiguity | undefined => {
  if (!isObject(v)) return undefined;
  const question = textOf(v.question, maxScopeSubQuestionText);
  const options = [...new Set(textsOf(v.options, maxScopeOptions, maxScopeShortText))];
  return question && options.length >= 2 ? { question, options } : undefined;
};

export const scopeOf = (raw: unknown): ResearchScope | undefined => {
  if (!isObject(raw)) return undefined;
  const brief = textOf(raw.brief, maxScopeBrief);
  if (!brief) return undefined;
  const question = textOf(raw.question, maxScopeQuestion);
  const term = textOf(raw.term, maxScopeShortText);
  const estimate = isObject(raw.estimate) ? raw.estimate : {};
  const ambiguity = ambiguityOf(raw.ambiguity);
  return {
    ...(question ? { question } : {}),
    brief,
    ...(term ? { term } : {}),
    include: textsOf(raw.include, maxScopeRules, maxScopeRuleText),
    exclude: textsOf(raw.exclude, maxScopeRules, maxScopeRuleText),
    subQuestions: textsOf(raw.subQuestions, maxScopeSubQuestions, maxScopeSubQuestionText),
    filters: filtersOf(raw.filters),
    format: scopeFormats.includes(raw.format as ScopeFormat)
      ? (raw.format as ScopeFormat)
      : 'answer-table',
    estimate: { kr: amountOf(estimate.kr, 1), seconds: Math.round(amountOf(estimate.seconds, 0)) },
    ...(ambiguity ? { ambiguity } : {}),
  };
};
