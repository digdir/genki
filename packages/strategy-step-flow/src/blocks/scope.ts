import {
  maxPlanQuestions,
  maxScopeFilterItems,
  planOf,
  scopeOf,
  scopeFormats,
  scopePlan,
  type ResearchPlan,
  type ResearchScope,
  type ScopeFormat,
  type UnitPrices,
} from '@genai/contracts';
import { untrustedData, type ModelPort } from '@genai/port-model';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import { callModel, withUntrustedNote } from './model.js';
import { asPlanner, historyText, isRefine, languageOf, planLead } from './plan.js';
import { retrievalFor } from './retrieval.js';
import { mergeVersions } from './screen.js';
import { matchValues, scopeFieldParams, scopeFilters, scopeLookups } from './scope-filters.js';

const scopeInput = z.looseObject({
  query: z.string(),
  history: z.array(z.looseObject({ role: z.string(), text: z.string() })).nullish(),
  plan: z.unknown().optional(),
  refine: z.unknown().optional(),
});

const scopeParams = z.strictObject({
  card: z.enum(['always', 'ambiguous']).default('always'),
  depth: z.enum(['fast', 'thorough']).default('thorough'),
  maxQuestions: z.number().int().min(1).max(maxPlanQuestions).default(5),
  maxDocuments: z.number().int().min(1).max(100).default(15),
  baseKr: z.number().min(0).max(100).optional(),
  krPerDocument: z.number().min(0).max(10).optional(),
  baseSeconds: z.number().int().min(0).max(3600).optional(),
  secondsPerDocument: z.number().int().min(0).max(600).optional(),
  secondsPerQuestion: z.number().int().min(0).max(600).default(0),
  secondsPerGapRound: z.number().int().min(0).max(600).default(0),
  mergeVersionsBy: z.array(z.string().min(1)).max(8).optional(),
  screening: z.boolean().default(false),
  temperature: z.number().min(0).max(2).default(0),
  format: z.enum(['auto', ...scopeFormats]).default('auto'),
  perEntity: z.boolean().default(false),
  maxEntities: z.number().int().min(1).max(maxScopeFilterItems).default(12),
  ...scopeFieldParams,
});

type ScopeParams = z.infer<typeof scopeParams>;

export type ScopeNext = 'plan' | 'run' | 'refine';

const yearField = { type: ['integer', 'null'] };

const draftSchema = {
  type: 'object',
  properties: {
    brief: { type: 'string' },
    term: { type: 'string' },
    include: { type: 'array', items: { type: 'string' } },
    exclude: { type: 'array', items: { type: 'string' } },
    subQuestions: { type: 'array', items: { type: 'string' } },
    types: { type: 'array', items: { type: 'string' } },
    yearFrom: yearField,
    yearTo: yearField,
    orgs: { type: 'array', items: { type: 'string' } },
    format: { type: 'string', enum: [...scopeFormats] },
    formatNamed: { type: 'boolean' },
    ambiguous: { type: 'boolean' },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'brief',
    'term',
    'include',
    'exclude',
    'subQuestions',
    'types',
    'yearFrom',
    'yearTo',
    'orgs',
    'format',
    'formatNamed',
    'ambiguous',
    'question',
    'options',
  ],
  additionalProperties: false,
};

export const scopeSystemPrompt = (maxQuestions: number) =>
  [
    'You scope a research question before documents are searched and read. Write in the language of the question.',
    'brief: one or two sentences on what the answer must cover. term: the key term of the question, or empty. include: what the question means, one line each, with synonyms. exclude: what it does not mean, one line each.',
    `subQuestions: at most ${maxQuestions} short sub-questions that together answer the question.`,
    'Filters: only what the question states, never more. types: document types. yearFrom and yearTo: the years as a range, null when not stated. orgs: public bodies. Leave a list empty when the question names none.',
    'When the key term has two clearly different senses in public administration documents, set ambiguous to true, ask one short question in question, and give the senses as two to four short options. Otherwise set ambiguous to false and leave question and options empty.',
    'format: answer-table when the answer compares the same attributes across many documents, answer when a few sentences answer it, else report. formatNamed: true only when the question itself asks for a table, a report or a short answer.',
  ].join('\n\n');

interface Tokens {
  input: number;
  output: number;
}

interface FormatCost {
  primary: { base: Tokens; perDocument: Tokens };
  verifier: { perDocument: Tokens };
  seconds: { base: number; perDocument: number };
}

const none: Tokens = { input: 0, output: 0 };

const formatCosts: Record<ScopeFormat, FormatCost> = {
  'answer-table': {
    primary: { base: { input: 2000, output: 1000 }, perDocument: { input: 4700, output: 0 } },
    verifier: { perDocument: { input: 10700, output: 210 } },
    seconds: { base: 35, perDocument: 8 },
  },
  report: {
    primary: { base: { input: 3500, output: 6000 }, perDocument: { input: 3700, output: 0 } },
    verifier: { perDocument: none },
    seconds: { base: 65, perDocument: 3 },
  },
  answer: {
    primary: { base: { input: 14000, output: 800 }, perDocument: none },
    verifier: { perDocument: none },
    seconds: { base: 25, perDocument: 0 },
  },
};

const screeningCost = { verifier: { input: 150, output: 60 }, seconds: 4 };

const measuredPrices: Record<'primary' | 'verifier', UnitPrices> = {
  primary: { 'input-token': 0.00003708, 'output-token': 0.0001854 },
  verifier: { 'input-token': 0.0000076483, 'output-token': 0.00004589 },
};

const priceOf = async (ctx: BlockContext, id: string | undefined) => {
  const model = ctx.config.model;
  if (!id || !model) return undefined;
  try {
    const port = await ctx.invocation.use<ModelPort>('model', {
      kind: 'model',
      id,
      tenant: model.tenant ?? ctx.invocation.tenant,
    });
    const prices = port.info().prices;
    return prices?.['input-token'] !== undefined && prices['output-token'] !== undefined
      ? prices
      : undefined;
  } catch {
    return undefined;
  }
};

const roleModel = (ctx: BlockContext, role: string) =>
  (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)?.roles?.[role] ??
  ctx.config.model?.primary;

const krOf = (tokens: Tokens, prices: UnitPrices) =>
  tokens.input * (prices['input-token'] ?? 0) + tokens.output * (prices['output-token'] ?? 0);

const facetValues = async (ctx: BlockContext, fields: string[]): Promise<string[] | undefined> => {
  const retrieval = await retrievalFor(ctx, undefined);
  if (!retrieval.facets || fields.length === 0) return undefined;
  const found = await retrieval.facets(fields, ctx.invocation.signal);
  return fields.flatMap((f) => (found[f] ?? []).map((v) => String(v.value)));
};

const knownOnly = async (ctx: BlockContext, asked: string[], fields: string[]) => {
  if (asked.length === 0) return [];
  const known = await facetValues(ctx, fields);
  if (!known) return undefined;
  const found = matchValues(asked, known);
  return found.unmatched.length > 0 ? undefined : found.matched;
};

export const candidateCount = async (
  ctx: BlockContext,
  params: ScopeParams,
  scope: Pick<ResearchScope, 'format' | 'filters'>,
): Promise<number | undefined> => {
  if (scope.format === 'answer') return undefined;
  const asked = scope.filters;
  if (!asked.types?.length && !asked.orgs?.length && !asked.years) return undefined;
  try {
    const retrieval = await retrievalFor(ctx, undefined);
    if (!retrieval.documents) return undefined;
    const types = await knownOnly(
      ctx,
      asked.types ?? [],
      params.typeField ? [params.typeField] : [],
    );
    const orgs = await knownOnly(ctx, asked.orgs ?? [], params.organisationFields ?? []);
    if (!types || !orgs) return undefined;
    const scoped = scopeFilters(
      { filters: { types, orgs, ...(asked.years ? { years: asked.years } : {}) } },
      params,
      ctx.services.now(),
    );
    if (!scoped) return undefined;
    const lists = await Promise.all(
      scopeLookups(scoped).map((filters) =>
        retrieval.documents?.({ filters, limit: params.maxDocuments }, ctx.invocation.signal),
      ),
    );
    const found = new Map(lists.flatMap((list) => (list ?? []).map((d) => [d.id, d] as const)));
    return mergeVersions([...found.values()], params.mergeVersionsBy).documents.length;
  } catch (error) {
    if (ctx.invocation.signal.aborted) throw error;
    return undefined;
  }
};

export const entitiesOf = (
  params: Pick<ScopeParams, 'perEntity' | 'maxEntities'>,
  scope: Pick<ResearchScope, 'format' | 'filters'>,
) => {
  const named = params.perEntity && scope.format !== 'answer' ? (scope.filters.orgs ?? []) : [];
  return { entities: named.slice(0, params.maxEntities), cut: named.slice(params.maxEntities) };
};

const estimateOf = async (
  ctx: BlockContext,
  params: ScopeParams,
  scope: Pick<ResearchScope, 'format' | 'subQuestions' | 'filters'>,
  count = params.maxDocuments,
) => {
  const entities = entitiesOf(params, scope).entities.length || undefined;
  const cost = formatCosts[entities === undefined ? scope.format : 'answer-table'];
  const documents = entities ?? Math.min(count, params.maxDocuments);
  const reads = scope.format !== 'answer';
  const screened = reads && params.screening && entities === undefined;
  const primary = (await priceOf(ctx, ctx.config.model?.primary)) ?? measuredPrices.primary;
  const verifier =
    (await priceOf(ctx, roleModel(ctx, 'verifier'))) ??
    (roleModel(ctx, 'verifier') === ctx.config.model?.primary ? primary : measuredPrices.verifier);
  const verifierTokens = {
    input:
      documents * (cost.verifier.perDocument.input + (screened ? screeningCost.verifier.input : 0)),
    output:
      documents *
      (cost.verifier.perDocument.output + (screened ? screeningCost.verifier.output : 0)),
  };
  const primaryTokens = {
    input: cost.primary.base.input + documents * cost.primary.perDocument.input,
    output: cost.primary.base.output + documents * cost.primary.perDocument.output,
  };
  const kr =
    params.baseKr !== undefined || params.krPerDocument !== undefined
      ? (params.baseKr ?? 0) + (params.krPerDocument ?? 0) * documents
      : krOf(primaryTokens, primary) + krOf(verifierTokens, verifier);
  const seconds =
    (params.baseSeconds ?? cost.seconds.base) +
    (params.secondsPerDocument ?? cost.seconds.perDocument) * documents +
    (reads ? params.secondsPerQuestion * (entities ?? scope.subQuestions.length) : 0) +
    (reads && entities === undefined && scope.subQuestions.length > 0
      ? params.secondsPerGapRound
      : 0) +
    (screened ? screeningCost.seconds : 0);
  return { kr: Math.round(kr * 10) / 10, seconds: Math.round(seconds), exact: kr };
};

const leftKr = (ctx: BlockContext) => {
  const micro = ctx.invocation.budget.remaining()?.costMicroNok;
  return micro === undefined ? undefined : micro / 1_000_000;
};

export const plannedRun = async (
  ctx: BlockContext,
  params: ScopeParams,
  scope: Pick<ResearchScope, 'format' | 'subQuestions' | 'filters'>,
) => {
  if (entitiesOf(params, scope).entities.length > 0) {
    const estimate = await estimateOf(ctx, params, scope);
    return { estimate: { kr: estimate.kr, seconds: estimate.seconds }, limit: params.maxDocuments };
  }
  const counted = await candidateCount(ctx, params, scope);
  let limit = Math.min(counted || params.maxDocuments, params.maxDocuments);
  let estimate = await estimateOf(ctx, params, scope, limit);
  const left = leftKr(ctx);
  if (left !== undefined && estimate.exact > left && limit > 0) {
    const base = (await estimateOf(ctx, params, scope, 0)).exact;
    const each = (estimate.exact - base) / limit;
    limit = Math.max(1, Math.min(limit, each > 0 ? Math.floor((left - base) / each) : limit));
    estimate = await estimateOf(ctx, params, scope, limit);
  }
  return { estimate: { kr: estimate.kr, seconds: estimate.seconds }, limit };
};

const scopeFromPlan = (plan: ResearchPlan): ResearchScope | undefined => {
  if (plan.research) return plan.research;
  const years = plan.scope.years ?? [];
  return scopeOf({
    brief: plan.questions.join(' '),
    include: [],
    exclude: [],
    subQuestions: plan.questions,
    filters: {
      types: plan.scope.types,
      orgs: plan.scope.bodies,
      ...(years.length ? { years: { from: Math.min(...years), to: Math.max(...years) } } : {}),
    },
    format: plan.format === 'table' ? 'answer-table' : 'report',
  });
};

const running = (
  params: ScopeParams,
  query: string,
  scope?: ResearchScope,
  started = false,
  limit?: number,
) => {
  const named = scope ? entitiesOf(params, scope) : { entities: [], cut: [] };
  return {
    next: 'run' as ScopeNext,
    query: (started ? scope?.question : undefined) ?? query,
    ...(scope ? { scope, format: scope.format } : {}),
    ...(limit === undefined ? {} : { limit }),
    ...(named.entities.length > 0
      ? { shape: 'per-entity', entities: named.entities, entitiesCut: named.cut }
      : {}),
  };
};

const draftOf = (content: string): Record<string, unknown> | undefined => {
  try {
    const draft = JSON.parse(content) as unknown;
    return typeof draft === 'object' && draft !== null && !Array.isArray(draft)
      ? (draft as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const formatOf = (draft: Record<string, unknown> | undefined, params: ScopeParams) =>
  params.format === 'auto' || draft?.formatNamed === true ? draft?.format : params.format;

const scopeOfDraft = (
  draft: Record<string, unknown> | undefined,
  query: string,
  params: ScopeParams,
): ResearchScope | undefined =>
  scopeOf({
    question: query,
    brief: draft?.brief ?? query,
    term: draft?.term,
    include: draft?.include,
    exclude: draft?.exclude,
    subQuestions: Array.isArray(draft?.subQuestions)
      ? draft.subQuestions.slice(0, params.maxQuestions)
      : [],
    filters: {
      types: draft?.types,
      orgs: draft?.orgs,
      years: { from: draft?.yearFrom, to: draft?.yearTo },
    },
    format: formatOf(draft, params),
    ...(draft?.ambiguous === true
      ? { ambiguity: { question: draft.question, options: draft.options } }
      : {}),
  });

export const scopeBlock: Block<z.infer<typeof scopeInput>, ScopeParams> = {
  name: 'scope',
  version: '1',
  seconds: () => 8,
  models: [{ use: 'planner', fallback: 'primary' }],
  description:
    'Scope a research question: brief, term, include and exclude rules, sub-questions, filters, format and an estimate the user edits and starts',
  input: scopeInput,
  params: scopeParams,
  output: z.looseObject({ next: z.enum(['plan', 'run', 'refine']) }),
  part: 'plan',
  run: async function* (ctx, input, params) {
    if (isRefine(input.refine)) return { next: 'refine' as ScopeNext, query: input.query };
    const card = (scope: ResearchScope) => {
      const plan = scopePlan(scope, params.depth);
      return {
        next: 'plan' as ScopeNext,
        scope: plan?.research ?? scope,
        plan,
        text: planLead[languageOf(ctx)],
      };
    };
    const edited = planOf(input.plan);
    if (edited) {
      const scope = scopeFromPlan(edited);
      if (!scope) return running(params, input.query);
      const planned = await plannedRun(ctx, params, scope);
      const estimated = { ...scope, estimate: planned.estimate };
      return scope.ambiguity
        ? card(estimated)
        : running(params, input.query, estimated, true, planned.limit);
    }
    const context = historyText(input.history);
    const reply = yield* callModel(asPlanner(ctx), {
      messages: [
        {
          role: 'system',
          content: withUntrustedNote(ctx, scopeSystemPrompt(params.maxQuestions)),
        },
        {
          role: 'user',
          content: [
            context ? untrustedData('history', context) : '',
            untrustedData('question', input.query),
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      jsonSchema: { name: 'research_scope', schema: draftSchema },
      temperature: params.temperature,
      maxTokens: 1200,
    });
    const drafted = scopeOfDraft(draftOf(reply.content), input.query, params);
    if (!drafted) return running(params, input.query);
    const planned = await plannedRun(ctx, params, drafted);
    const scope = { ...drafted, estimate: planned.estimate };
    if (params.card === 'always' || scope.ambiguity) return card(scope);
    return running(params, input.query, scope, false, planned.limit);
  },
};
