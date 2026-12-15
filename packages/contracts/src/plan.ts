import type { Part } from './index.js';
import { scopeOf, type ResearchScope } from './scope.js';

/** A research plan shown before a long run; the user edits it and sends it back to start. */

export const PLAN_MIME = 'application/vnd.genai.plan+json';

export const planFormats = ['answer', 'bullets', 'table'] as const;
export type PlanFormat = (typeof planFormats)[number];

export const planDepths = ['fast', 'thorough'] as const;
export type PlanDepth = (typeof planDepths)[number];

export interface PlanScope {
  types?: string[];
  bodies?: string[];
  years?: number[];
}

export interface ResearchPlan {
  questions: string[];
  scope: PlanScope;
  columns?: string[];
  format: PlanFormat;
  depth: PlanDepth;
  estimateSeconds?: number;
  research?: ResearchScope;
}

export const maxPlanQuestions = 10;
export const maxPlanColumns = 12;
export const maxPlanScopeItems = 20;
export const maxPlanText = 500;
export const maxPlanQuestionText = 200;
export const maxPlanScopeText = 100;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const textsOf = (v: unknown, max: number, length = maxPlanText): string[] =>
  Array.isArray(v)
    ? v
        .flatMap((s) => (typeof s === 'string' && s.trim() ? [s.trim().slice(0, length)] : []))
        .slice(0, max)
    : [];

const yearsOf = (v: unknown): number[] =>
  Array.isArray(v)
    ? v
        .filter((y): y is number => Number.isInteger(y) && y >= 1000 && y <= 9999)
        .slice(0, maxPlanScopeItems)
    : [];

const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T =>
  values.includes(v as T) ? (v as T) : fallback;

/** A plan from the wire, or undefined when it has no question; unknown fields are dropped. */
export const planOf = (raw: unknown): ResearchPlan | undefined => {
  if (!isObject(raw)) return undefined;
  const questions = textsOf(raw.questions, maxPlanQuestions, maxPlanQuestionText);
  if (questions.length === 0) return undefined;
  const scope = isObject(raw.scope) ? raw.scope : {};
  const types = textsOf(scope.types, maxPlanScopeItems, maxPlanScopeText);
  const bodies = textsOf(scope.bodies, maxPlanScopeItems, maxPlanScopeText);
  const years = yearsOf(scope.years);
  const columns = textsOf(raw.columns, maxPlanColumns, maxPlanScopeText);
  const estimate = raw.estimateSeconds;
  const research = scopeOf(raw.research);
  return {
    questions,
    scope: {
      ...(types.length ? { types } : {}),
      ...(bodies.length ? { bodies } : {}),
      ...(years.length ? { years } : {}),
    },
    ...(columns.length ? { columns } : {}),
    format: oneOf(raw.format, planFormats, 'answer'),
    depth: oneOf(raw.depth, planDepths, 'thorough'),
    ...(typeof estimate === 'number' && Number.isFinite(estimate) && estimate > 0
      ? { estimateSeconds: Math.round(estimate) }
      : {}),
    ...(research
      ? { research: { ...research, subQuestions: research.subQuestions.length ? questions : [] } }
      : {}),
  };
};

const yearsIn = ({ from, to }: { from?: number; to?: number }): number[] => {
  if (from !== undefined && to !== undefined)
    return Array.from({ length: Math.min(to - from + 1, maxPlanScopeItems) }, (_, i) => from + i);
  const one = from ?? to;
  return one === undefined ? [] : [one];
};

export const scopePlan = (scope: ResearchScope, depth: PlanDepth): ResearchPlan | undefined =>
  planOf({
    questions: scope.subQuestions.length ? scope.subQuestions : [scope.brief],
    scope: {
      types: scope.filters.types,
      bodies: scope.filters.orgs,
      years: scope.filters.years ? yearsIn(scope.filters.years) : [],
    },
    format: scope.format === 'report' ? 'answer' : 'table',
    depth,
    ...(scope.estimate.seconds ? { estimateSeconds: scope.estimate.seconds } : {}),
    research: scope,
  });

export const planPart = (plan: ResearchPlan): Part => ({
  mime: PLAN_MIME,
  body: { kind: 'json', json: { plan } },
});

export const planFrom = (parts: readonly Part[]): ResearchPlan | undefined => {
  for (const p of parts)
    if (p.mime === PLAN_MIME && p.body.kind === 'json' && isObject(p.body.json)) {
      const plan = planOf(p.body.json.plan);
      if (plan) return plan;
    }
  return undefined;
};

export const planLead = {
  nb: 'Forslag til plan. Endre den om du vil, og trykk Start.',
  en: 'A suggested plan. Change it if you like, then press Start.',
};

const planLeads = new Set(Object.values(planLead));

export const isPlanTurn = (parts: readonly Part[]) => {
  const texts = parts.filter((p) => p.mime.startsWith('text/'));
  const [only] = texts;
  return (
    texts.length === 1 &&
    only?.body.kind === 'text' &&
    planLeads.has(only.body.text.trim()) &&
    planFrom(parts) !== undefined
  );
};
