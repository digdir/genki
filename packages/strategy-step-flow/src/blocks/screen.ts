import { untrustedData } from '@genai/port-model';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import type { FlowChunk, FlowDocument } from '../services.js';
import { callModel, withUntrustedNote } from './model.js';
import { chunkSchema } from './retrieval.js';

const documentSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().optional(),
  url: z.string().optional(),
  publishedAt: z.string().optional(),
}) as unknown as z.ZodType<FlowDocument>;

const scopeSchema = z.looseObject({
  brief: z.string().optional(),
  term: z.string().optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  subQuestions: z.array(z.string()).optional(),
});

const screenInput = z.looseObject({
  documents: z.array(documentSchema),
  chunks: z.array(chunkSchema).nullish(),
  scope: scopeSchema.nullish(),
  query: z.string().nullish(),
  keep: z.array(z.string()).nullish(),
});

const screenParams = z.strictObject({
  floor: z.number().min(0).max(1).default(0.5),
  batch: z.number().int().min(1).max(60).default(20),
  temperature: z.number().min(0).max(2).default(0),
});

export const maxReasonLength = 200;
export const maxDroppedListed = 60;
const excerptLength = 400;

const verdictSchema = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' },
          keep: { type: 'boolean' },
          relevance: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['n', 'keep', 'relevance', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
};

export const screenSystemPrompt = [
  'You screen candidate documents for a research question before anyone reads them.',
  'For each numbered candidate, judge from its title and excerpt whether it meets the scope: it must fit the brief and the include rules and match none of the exclude rules. A word that only looks the same in another sense does not count.',
  'Give keep, a relevance from 0 to 1, and a reason of at most one short sentence in the language of the question.',
].join('\n\n');

type Scope = z.infer<typeof scopeSchema>;

const scopeText = (scope: Scope | null | undefined, query: string | null | undefined) =>
  [
    scope?.brief ? `Brief: ${scope.brief}` : query ? `Question: ${query}` : '',
    scope?.term ? `Term: ${scope.term}` : '',
    scope?.include?.length ? `Include:\n${scope.include.map((r) => `- ${r}`).join('\n')}` : '',
    scope?.exclude?.length ? `Exclude:\n${scope.exclude.map((r) => `- ${r}`).join('\n')}` : '',
    scope?.subQuestions?.length
      ? `Sub-questions:\n${scope.subQuestions.map((q) => `- ${q}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > maxReasonLength ? `${line.slice(0, maxReasonLength - 1)}…` : line;
};

const asScreener = (ctx: BlockContext): BlockContext => {
  const roles = (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)
    ?.roles;
  const id = roles?.screener ?? roles?.verifier;
  return id && ctx.config.model
    ? { ...ctx, config: { ...ctx.config, model: { ...ctx.config.model, primary: id } } }
    : ctx;
};

interface Verdict {
  keep: boolean;
  relevance: number;
  reason: string;
}

const verdictsOf = (content: string, size: number): Map<number, Verdict> => {
  const out = new Map<number, Verdict>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return out;
  }
  const list = (parsed as { verdicts?: unknown }).verdicts;
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    const v = raw as Partial<Record<keyof Verdict | 'n', unknown>>;
    if (typeof v.n !== 'number' || v.n < 1 || v.n > size || out.has(v.n)) continue;
    if (typeof v.keep !== 'boolean' || typeof v.relevance !== 'number') continue;
    out.set(v.n, {
      keep: v.keep,
      relevance: v.relevance,
      reason: typeof v.reason === 'string' ? oneLine(v.reason) : '',
    });
  }
  return out;
};

const bestExcerpt = (chunks: FlowChunk[]) => {
  const byDocument = new Map<string, string>();
  for (const chunk of chunks)
    if (chunk.document && chunk.content && !byDocument.has(chunk.document))
      byDocument.set(chunk.document, chunk.content.replace(/\s+/g, ' ').slice(0, excerptLength));
  return byDocument;
};

const listed = (d: FlowDocument) => ({
  id: d.id,
  ...(d.title ? { title: d.title } : {}),
  ...(d.url ? { url: d.url } : {}),
});

export interface Dropped {
  doc: FlowDocument;
  reason: string;
}

export const screenBlock: Block<z.infer<typeof screenInput>, z.infer<typeof screenParams>> = {
  name: 'screen',
  version: '1',
  models: [{ use: 'verifier', fallback: 'primary' }],
  description:
    'Keep or drop each candidate document against the scope with a one-line reason, before any is read',
  input: screenInput,
  params: screenParams,
  output: z.looseObject({
    kept: z.array(documentSchema),
    dropped: z.array(z.looseObject({ doc: documentSchema, reason: z.string() })),
  }),
  run: async function* (ctx, input, params) {
    const seen = new Set<string>();
    const candidates = input.documents.filter((d) => !seen.has(d.id) && seen.add(d.id));
    const addedBack = new Set(input.keep ?? []);
    const toJudge = candidates.filter((d) => !addedBack.has(d.id));
    const excerpts = bestExcerpt(input.chunks ?? []);
    const scope = scopeText(input.scope, input.query);
    const verdicts = new Map<string, Verdict>();
    for (let at = 0; at < toJudge.length; at += params.batch) {
      const batch = toJudge.slice(at, at + params.batch);
      const list = batch
        .map((d, i) =>
          untrustedData(`candidate ${i + 1}`, `${d.title ?? d.id}\n${excerpts.get(d.id) ?? ''}`),
        )
        .join('\n\n');
      const reply = yield* callModel(asScreener(ctx), {
        messages: [
          { role: 'system', content: withUntrustedNote(ctx, screenSystemPrompt) },
          { role: 'user', content: `${untrustedData('scope', scope)}\n\nCandidates:\n\n${list}` },
        ],
        jsonSchema: { name: 'screening', schema: verdictSchema },
        temperature: params.temperature,
        maxTokens: 120 * batch.length + 200,
      });
      const said = verdictsOf(reply.content, batch.length);
      batch.forEach((d, i) => {
        const verdict = said.get(i + 1);
        if (verdict) verdicts.set(d.id, verdict);
      });
    }
    const kept: FlowDocument[] = [];
    const dropped: Dropped[] = [];
    for (const doc of candidates) {
      const verdict = addedBack.has(doc.id) ? undefined : verdicts.get(doc.id);
      if (!verdict || (verdict.keep && verdict.relevance >= params.floor)) kept.push(doc);
      else dropped.push({ doc, reason: verdict.reason });
    }
    yield {
      type: 'kernel.notice',
      data: {
        kind: 'screened',
        step: ctx.step,
        count: candidates.length,
        kept: kept.length,
        dropped: dropped
          .slice(0, maxDroppedListed)
          .map((d) => ({ ...listed(d.doc), reason: d.reason })),
      },
    };
    return { kept, dropped };
  },
};
