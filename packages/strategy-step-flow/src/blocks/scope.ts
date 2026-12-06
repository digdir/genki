import {
  maxPlanQuestions,
  planOf,
  scopeOf,
  scopeFormats,
  scopePlan,
  type ResearchPlan,
  type ResearchScope,
} from '@genai/contracts';
import { untrustedData } from '@genai/port-model';
import { z } from 'zod';
import type { Block } from '../blocks.js';
import { callModel, withUntrustedNote } from './model.js';
import { asPlanner, historyText, isRefine, languageOf, planLead } from './plan.js';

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
  baseKr: z.number().min(0).max(100).default(1.1),
  krPerDocument: z.number().min(0).max(10).default(0.16),
  baseSeconds: z.number().int().min(0).max(3600).default(20),
  secondsPerDocument: z.number().int().min(0).max(600).default(6),
  temperature: z.number().min(0).max(2).default(0),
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
    'format: report when the question asks for a report or a written overview, else answer-table.',
  ].join('\n\n');

const estimateOf = (params: ScopeParams) => ({
  kr: Math.round((params.baseKr + params.krPerDocument * params.maxDocuments) * 10) / 10,
  seconds: params.baseSeconds + params.secondsPerDocument * params.maxDocuments,
});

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

const scopeOfDraft = (
  draft: Record<string, unknown> | undefined,
  query: string,
  params: ScopeParams,
): ResearchScope | undefined =>
  scopeOf({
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
    format: draft?.format,
    estimate: estimateOf(params),
    ...(draft?.ambiguous === true
      ? { ambiguity: { question: draft.question, options: draft.options } }
      : {}),
  });

export const scopeBlock: Block<z.infer<typeof scopeInput>, ScopeParams> = {
  name: 'scope',
  version: '1',
  models: [{ use: 'planner', fallback: 'primary' }],
  description:
    'Scope a research question: brief, term, include and exclude rules, sub-questions, filters, format and an estimate the user edits and starts',
  input: scopeInput,
  params: scopeParams,
  output: z.looseObject({ next: z.enum(['plan', 'run', 'refine']) }),
  part: 'plan',
  run: async function* (ctx, input, params) {
    if (isRefine(input.refine)) return { next: 'refine' as ScopeNext };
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
      if (!scope) return { next: 'run' as ScopeNext };
      const estimated = { ...scope, estimate: estimateOf(params) };
      return scope.ambiguity ? card(estimated) : { next: 'run' as ScopeNext, scope: estimated };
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
    const scope = scopeOfDraft(draftOf(reply.content), input.query, params);
    if (!scope) return { next: 'run' as ScopeNext };
    if (params.card === 'always' || scope.ambiguity) return card(scope);
    return { next: 'run' as ScopeNext, scope };
  },
};
