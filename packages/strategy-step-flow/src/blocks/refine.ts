import { untrustedData } from '@genai/port-model';
import { documentKey } from '@genai/strategy-agent-loop';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import type { FlowChunk } from '../services.js';
import { callModel, withUntrustedNote } from './model.js';
import { chunkSchema } from './retrieval.js';

export const refineAsks = ['shorter', 'longer', 'bullets', 'table', 'scope'] as const;
export type RefineAsk = (typeof refineAsks)[number];

const refineInput = z.looseObject({
  query: z.string().nullish(),
  refine: z.looseObject({
    ask: z.enum(refineAsks),
    scope: z.string().max(100).optional(),
    citeBy: z.enum(['document', 'excerpt']).default('document'),
    text: z.string(),
    chunks: z.array(chunkSchema),
  }),
});

const refineParams = z.strictObject({
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().positive().default(1500),
  instructions: z
    .string()
    .max(64 * 1024)
    .optional(),
});

const keepForm = 'Keep its form: a table stays a table, a list stays a list.';

const asks: Record<RefineAsk, string> = {
  shorter: `Make it much shorter: keep only the main points. ${keepForm}`,
  longer: `Make it fuller: add the details the excerpts give that the answer left out. ${keepForm}`,
  bullets: 'Write it as a bulleted list.',
  table:
    'Write it as a Markdown table, one row per document or body, with the columns the answer suggests.',
  scope: `Keep only what the excerpts below say. ${keepForm}`,
};

export const refineSystemPrompt = (ask: RefineAsk, instructions?: string) =>
  [
    'Rewrite the previous answer from the numbered excerpts only. Write in the language of the previous answer.',
    asks[ask],
    'Cite every claim with the number of the excerpt it comes from, as [1]. Never add a fact no excerpt states, and never cite a number that is not listed.',
    'Where the previous answer gives a page after a number, as in [2] (s. 25), keep that page after the number of the same excerpt.',
    ...(instructions?.trim() ? [instructions.trim()] : []),
  ].join('\n\n');

const notCovered = {
  nb: 'Kildene i forrige svar dekker ikke dette.',
  en: 'The sources of the previous answer do not cover this.',
};

const languageOf = (ctx: BlockContext) => {
  const languages = (ctx.config as { languages?: unknown }).languages;
  return Array.isArray(languages) && languages[0] === 'en' ? 'en' : 'nb';
};

const asWriter = (ctx: BlockContext): BlockContext => {
  const roles = (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)
    ?.roles;
  const id = roles?.synthesis;
  return id && ctx.config.model
    ? { ...ctx, config: { ...ctx.config, model: { ...ctx.config.model, primary: id } } }
    : ctx;
};

const byDocument = (chunks: FlowChunk[]): FlowChunk[] => {
  const groups = new Map<string, FlowChunk[]>();
  for (const c of chunks) groups.set(documentKey(c), [...(groups.get(documentKey(c)) ?? []), c]);
  return [...groups.values()].map((group) => ({
    ...(group[0] as FlowChunk),
    content: group.map((c) => c.content ?? '').join('\n\n'),
  }));
};

const headerOf = (c: FlowChunk, i: number, citeBy: 'document' | 'excerpt') =>
  `[${i + 1}] ${c.title ?? c.chunkId}${citeBy === 'excerpt' && c.page !== undefined ? ` (s. ${c.page})` : ''}`;

const sameType = (scope: string) => (chunk: FlowChunk) =>
  chunk.documentType?.trim().toLocaleLowerCase('nb') === scope.trim().toLocaleLowerCase('nb');

export const refineBlock: Block<z.infer<typeof refineInput>, z.infer<typeof refineParams>> = {
  name: 'refine',
  version: '1',
  models: [{ use: 'synthesis', fallback: 'primary' }],
  description:
    'Rewrite the previous answer from the excerpts it already read, without a new search',
  input: refineInput,
  params: refineParams,
  output: z.looseObject({
    text: z.string(),
    chunks: z.array(z.unknown()),
    sources: z.array(z.unknown()),
    citeBy: z.enum(['document', 'excerpt']),
    fallback: z.string(),
    cut: z.boolean(),
  }),
  run: async function* (ctx, input, params) {
    const { ask, scope, text, citeBy } = input.refine;
    const fallback = notCovered[languageOf(ctx)];
    const sources =
      ask === 'scope' && scope ? input.refine.chunks.filter(sameType(scope)) : input.refine.chunks;
    if (sources.length === 0)
      return { text: '', chunks: [], sources, citeBy, fallback, cut: false };
    const chunks = citeBy === 'excerpt' ? sources : byDocument(sources);
    const excerpts = chunks
      .map((c, i) => untrustedData(headerOf(c, i, citeBy), c.content ?? ''))
      .join('\n\n');
    const reply = yield* callModel(asWriter(ctx), {
      messages: [
        {
          role: 'system',
          content: withUntrustedNote(ctx, refineSystemPrompt(ask, params.instructions)),
        },
        {
          role: 'user',
          content: `${untrustedData('previous-answer', text)}\n\nExcerpts:\n\n${excerpts}`,
        },
      ],
      purpose: 'answer',
      temperature: params.temperature,
      maxTokens: params.maxTokens,
    });
    const cut = reply.finishReason === 'length';
    if (cut)
      yield {
        type: 'kernel.notice',
        data: { stage: 'answer-truncated', step: ctx.step, maxTokens: params.maxTokens },
      };
    return { text: reply.content, chunks, sources, citeBy, fallback, cut };
  },
};
