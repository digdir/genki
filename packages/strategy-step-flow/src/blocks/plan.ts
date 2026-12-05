import {
  maxPlanQuestions,
  planFormats,
  planOf,
  type PlanDepth,
  type ResearchPlan,
} from '@genai/contracts';
import { untrustedData } from '@genai/port-model';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import { callModel, withUntrustedNote } from './model.js';

const planInput = z.looseObject({
  query: z.string(),
  history: z.array(z.looseObject({ role: z.string(), text: z.string() })).nullish(),
  plan: z.unknown().optional(),
  refine: z.unknown().optional(),
});

const planParams = z.strictObject({
  mode: z.enum(['auto', 'always', 'never']).default('auto'),
  depth: z.enum(['fast', 'thorough']).default('thorough'),
  maxQuestions: z.number().int().min(1).max(maxPlanQuestions).default(5),
  secondsPerQuestion: z.number().int().min(1).max(600).default(15),
  temperature: z.number().min(0).max(2).default(0),
});

export type PlanNext = 'plan' | 'run' | 'direct' | 'refine';

const draftSchema = {
  type: 'object',
  properties: {
    broad: { type: 'boolean' },
    questions: { type: 'array', items: { type: 'string' } },
    types: { type: 'array', items: { type: 'string' } },
    bodies: { type: 'array', items: { type: 'string' } },
    years: { type: 'array', items: { type: 'integer' } },
    format: { type: 'string', enum: [...planFormats] },
  },
  required: ['broad', 'questions', 'types', 'bodies', 'years', 'format'],
  additionalProperties: false,
};

export const planSystemPrompt = (always: boolean, maxQuestions: number) =>
  [
    'You decide whether a question needs a research plan before it is answered from documents.',
    always
      ? 'Always draft a plan.'
      : 'A question is broad when it spans several documents, several years or several public bodies, or asks for a comparison or an overview. A question about one thing in one document is narrow: set broad to false and leave the lists empty.',
    `For a broad question, split it into at most ${maxQuestions} short sub-questions in the language of the question, and name the scope it states: document types, public bodies and years. Never add a scope the question does not state.`,
    'Choose format table when the question asks for a table or a comparison across bodies or years, bullets when it asks for a list, else answer.',
  ].join('\n\n');

export const planLead = {
  nb: 'Forslag til plan. Endre den om du vil, og trykk Start.',
  en: 'A suggested plan. Change it if you like, then press Start.',
};

const languageOf = (ctx: BlockContext) => {
  const languages = (ctx.config as { languages?: unknown }).languages;
  return Array.isArray(languages) && languages[0] === 'en' ? 'en' : 'nb';
};

const asPlanner = (ctx: BlockContext): BlockContext => {
  const roles = (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)
    ?.roles;
  const id = roles?.planner;
  return id && ctx.config.model
    ? { ...ctx, config: { ...ctx.config, model: { ...ctx.config.model, primary: id } } }
    : ctx;
};

const isRefine = (raw: unknown) =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'ask' in raw;

const historyText = (history: { role: string; text: string }[] | null | undefined) =>
  (history ?? [])
    .slice(-4)
    .map((h) => `${h.role}: ${h.text.slice(0, 600)}`)
    .join('\n');

export const planBlock: Block<z.infer<typeof planInput>, z.infer<typeof planParams>> = {
  name: 'plan',
  version: '1',
  models: [{ use: 'planner', fallback: 'primary' }],
  description:
    'Decide whether a question needs a plan first, and draft one the user edits and starts',
  input: planInput,
  params: planParams,
  output: z.looseObject({ next: z.enum(['plan', 'run', 'direct', 'refine']) }),
  part: 'plan',
  run: async function* (ctx, input, params) {
    if (isRefine(input.refine)) return { next: 'refine' as PlanNext };
    if (planOf(input.plan)) return { next: 'run' as PlanNext };
    if (params.mode === 'never') return { next: 'direct' as PlanNext };
    const context = historyText(input.history);
    const reply = yield* callModel(asPlanner(ctx), {
      messages: [
        {
          role: 'system',
          content: withUntrustedNote(
            ctx,
            planSystemPrompt(params.mode === 'always', params.maxQuestions),
          ),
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
      jsonSchema: { name: 'research_plan', schema: draftSchema },
      temperature: params.temperature,
      maxTokens: 800,
    });
    let draft: Record<string, unknown>;
    try {
      draft = JSON.parse(reply.content) as Record<string, unknown>;
    } catch {
      return { next: 'direct' as PlanNext };
    }
    if (params.mode === 'auto' && draft.broad !== true) return { next: 'direct' as PlanNext };
    const drafted = planOf({
      questions: Array.isArray(draft.questions)
        ? draft.questions.slice(0, params.maxQuestions)
        : [],
      scope: { types: draft.types, bodies: draft.bodies, years: draft.years },
      format: draft.format,
      depth: params.depth satisfies PlanDepth,
    });
    if (!drafted) return { next: 'direct' as PlanNext };
    const plan: ResearchPlan = {
      ...drafted,
      estimateSeconds: Math.max(30, drafted.questions.length * params.secondsPerQuestion),
    };
    return { next: 'plan' as PlanNext, plan, text: planLead[languageOf(ctx)] };
  },
};
