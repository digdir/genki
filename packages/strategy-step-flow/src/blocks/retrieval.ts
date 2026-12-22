import type { Part } from '@genai/contracts';
import { defaultMaxOutputTokens, normaliseCitationMarkers, untrustedData } from '@genai/port-model';
import { placeExcerpts, truncatedNotes } from '@genai/strategy-agent-loop';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import {
  buildGenerationPrompt,
  detectInsufficientContext,
  insufficientSentinel,
  systemPromptWithDate,
} from '../prompts.js';
import type { FlowChunk, FlowRetrieval } from '../services.js';
import { contextFromChunks } from './context.js';
import { languageOf } from './plan.js';
import { callModel, withUntrustedNote } from './model.js';
import {
  matchValues,
  namesFilters,
  questionScope,
  scopeFieldParams,
  scopeFilters,
  scopeLookups,
  scopeQueries,
  scopedQuery,
  scopeSchema,
  scopeSummary,
  unmatchedOf,
  unmatchedValues,
  type Scope,
} from './scope-filters.js';

export { contextFromChunks, formatHeaders } from './context.js';

export const SOURCES_MIME = 'application/vnd.genai.sources+json';

const overrides = z.record(z.string(), z.unknown()).optional();

export const chunkSchema = z.looseObject({
  chunkId: z.string(),
}) as unknown as z.ZodType<FlowChunk>;

export const retrievalFor = async (
  ctx: BlockContext,
  extra: Record<string, unknown> | undefined,
): Promise<FlowRetrieval> => {
  if (!ctx.services.retrieval)
    throw new Error(`step ${ctx.step} needs retrieval, and none is configured`);
  const base = ctx.config.knowledge ?? {};
  const config = extra
    ? { ...ctx.config, knowledge: { ...base, retrieval: { ...(base.retrieval ?? {}), ...extra } } }
    : ctx.config;
  return ctx.services.retrieval(ctx.invocation, config);
};

const hits = (chunks: FlowChunk[]) =>
  chunks.map((c) => ({
    id: c.chunkId,
    ...(c.document === undefined ? {} : { document: c.document }),
    ...(c.position === undefined ? {} : { position: c.position }),
    ...(c.page === undefined ? {} : { page: c.page }),
    ...(c.pageEnd === undefined ? {} : { pageEnd: c.pageEnd }),
    ...(c.score === undefined ? {} : { score: c.score }),
    ...(c.title === undefined ? {} : { title: c.title }),
  }));

const retrieveInput = z.looseObject({
  query: z.string().min(1),
  queries: z.array(z.string()).optional(),
  history: z.array(z.looseObject({ role: z.string(), text: z.string() })).optional(),
  scope: scopeSchema,
});
const retrieveParams = z.strictObject({
  plan: z.boolean().default(true),
  retrieval: overrides,
  ...scopeFieldParams,
  scopeFromQuestion: z.boolean().default(false),
  inOrder: z
    .strictObject({
      field: z.string().min(1),
      values: z.array(z.union([z.string().min(1), z.number()])),
    })
    .optional(),
});

const searchInOrder = async (
  retrieval: FlowRetrieval,
  queries: string[],
  userIntent: string | undefined,
  order: { field: string; values: (string | number)[] },
  signal: AbortSignal,
) => {
  const seen = new Set<string>();
  const chunks: FlowChunk[] = [];
  for (const value of order.values) {
    const found = await retrieval.retrieve(
      queries,
      { ...(userIntent ? { userIntent } : {}), filters: { [order.field]: [value] } },
      signal,
    );
    for (const chunk of found.chunks)
      if (!seen.has(chunk.chunkId)) {
        seen.add(chunk.chunkId);
        chunks.push(chunk);
      }
  }
  return { chunks };
};

const interleaved = (lists: FlowChunk[][]) => {
  const seen = new Set<string>();
  const out: FlowChunk[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i += 1)
    for (const list of lists) {
      const c = list[i];
      if (c && !seen.has(c.chunkId)) {
        seen.add(c.chunkId);
        out.push(c);
      }
    }
  return out;
};

const documentCount = (chunks: FlowChunk[]) =>
  new Set(chunks.map((c) => c.document ?? c.chunkId)).size;

const searchEach = async (
  retrieval: FlowRetrieval,
  queries: string[],
  userIntent: string | undefined,
  lookups: Record<string, unknown>[],
  signal: AbortSignal,
) => {
  const searches = await Promise.all(
    queries.map(async (query) => {
      const found = await Promise.all(
        lookups.map((filters) =>
          retrieval.retrieve(
            [query],
            {
              ...(userIntent ? { userIntent } : {}),
              ...(Object.keys(filters).length > 0 ? { filters } : {}),
            },
            signal,
          ),
        ),
      );
      const chunks = interleaved(found.map((f) => f.chunks));
      const detections = found.flatMap(
        (f) => (f.attribution as { detections?: unknown[] } | undefined)?.detections ?? [],
      );
      return { query, chunks, detections, attribution: found[0]?.attribution };
    }),
  );
  const chunks = interleaved(searches.map((s) => s.chunks));
  const detections = [
    ...new Map(searches.flatMap((s) => s.detections).map((d) => [JSON.stringify(d), d])).values(),
  ];
  const first = searches.find((s) => s.attribution !== undefined)?.attribution;
  return {
    chunks,
    ...(first === undefined && detections.length === 0
      ? {}
      : { attribution: { ...(first as object | undefined), detections } }),
    searches: searches.map((s) => ({
      query: s.query,
      hits: s.chunks.length,
      documents: documentCount(s.chunks),
    })),
  };
};

const fieldValues = async (retrieval: FlowRetrieval, fields: string[], signal: AbortSignal) => {
  if (!retrieval.facets || fields.length === 0) return undefined;
  try {
    const found = await retrieval.facets(fields, signal);
    return fields.flatMap((f) => (found[f] ?? []).map((v) => String(v.value)));
  } catch (error) {
    if (signal.aborted) throw error;
    return undefined;
  }
};

const datasetScope = async (
  retrieval: FlowRetrieval,
  scope: Scope,
  params: z.infer<typeof retrieveParams>,
  signal: AbortSignal,
): Promise<Scope> => {
  const filters = scope?.filters;
  if (!filters) return scope;
  const match = async (asked: string[] | null | undefined, fields: string[]) => {
    if (!asked?.length) return { values: asked, unmatched: [] };
    const known = await fieldValues(retrieval, fields, signal);
    if (!known) return { values: asked, unmatched: [] };
    const found = matchValues(asked, known);
    return { values: found.matched, unmatched: found.unmatched };
  };
  const types = await match(filters.types, params.typeField ? [params.typeField] : []);
  const orgs = await match(filters.orgs, params.organisationFields ?? []);
  const unmatched = {
    types: [...(unmatchedOf(filters)?.types ?? []), ...types.unmatched],
    orgs: [...(unmatchedOf(filters)?.orgs ?? []), ...orgs.unmatched],
  };
  return {
    ...scope,
    filters: {
      ...filters,
      types: types.values,
      orgs: orgs.values,
      ...(unmatched.types.length > 0 || unmatched.orgs.length > 0 ? { unmatched } : {}),
    },
  };
};

const askedScope = async (
  retrieval: FlowRetrieval,
  input: z.infer<typeof retrieveInput>,
  params: z.infer<typeof retrieveParams>,
  now: Date,
  signal: AbortSignal,
) => {
  if (namesFilters(input.scope)) return datasetScope(retrieval, input.scope, params, signal);
  if (!params.scopeFromQuestion) return input.scope;
  const types =
    (params.typeField && (await fieldValues(retrieval, [params.typeField], signal))) || [];
  const named = questionScope(input.query, params, types, now);
  return named ? { ...input.scope, ...named } : input.scope;
};

export const retrieveBlock: Block<z.infer<typeof retrieveInput>, z.infer<typeof retrieveParams>> = {
  name: 'retrieve',
  version: '1',
  seconds: () => 25,
  needsDataset: true,
  models: [{ use: 'planner', fallback: 'primary' }],
  description: 'Plan queries and retrieve chunks from the service dataset',
  input: retrieveInput,
  params: retrieveParams,
  output: z.looseObject({ queries: z.array(z.string()), chunks: z.array(chunkSchema) }),
  run: async function* (ctx, input, params) {
    const retrieval = await retrievalFor(ctx, params.retrieval);
    const signal = ctx.invocation.signal;
    const scope = await askedScope(retrieval, input, params, ctx.services.now(), signal);
    const scoped = scopeFilters(scope, params, ctx.services.now());
    let queries = input.queries?.filter((q) => q.trim()) ?? [];
    if (queries.length === 0) queries = scopeQueries(scope, input.query);
    const scopedSearch = scoped !== undefined || (queries.length > 0 && !input.queries?.length);
    let userIntent: string | undefined;
    if (queries.length === 0 && params.plan) {
      const started = Date.now();
      try {
        const plan = await retrieval.plan(input.query, input.history ?? [], signal);
        queries = plan.queries.filter((q) => q.trim());
        userIntent = plan.userIntent;
      } catch (error) {
        if (signal.aborted) throw error;
      }
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'plan',
          queries,
          ...(userIntent ? { userIntent } : {}),
          ms: Date.now() - started,
        },
      };
    }
    if (queries.length === 0) queries = [input.query];
    if (scope) queries = [...new Set(queries.map((q) => scopedQuery(q, scope, scoped)))];
    if (scopedSearch) {
      const base = scoped ? scopeLookups(scoped) : [{}];
      const order = params.inOrder;
      const lookups = order?.values.length
        ? base.flatMap((filters) =>
            order.values.map((value) => ({ ...filters, [order.field]: [value] })),
          )
        : base;
      const found = await searchEach(retrieval, queries, userIntent, lookups, signal);
      const detections = (found.attribution as { detections?: unknown[] } | undefined)?.detections;
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'retrieval',
          hits: hits(found.chunks),
          queries,
          ...(detections?.length ? { detections } : {}),
          ...(scoped ? { filters: scopeSummary(scoped) } : {}),
          ...(scoped && unmatchedValues(scoped).length > 0
            ? { unmatched: unmatchedValues(scoped) }
            : {}),
          searches: found.searches,
          documents: documentCount(found.chunks),
        },
      };
      return {
        queries,
        ...(userIntent ? { userIntent } : {}),
        chunks: found.chunks,
        ...(found.attribution === undefined ? {} : { attribution: found.attribution }),
        ...(scoped ? { scope } : {}),
      };
    }
    const found: { chunks: FlowChunk[]; attribution?: unknown } = params.inOrder?.values.length
      ? await searchInOrder(retrieval, queries, userIntent, params.inOrder, signal)
      : await retrieval.retrieve(queries, userIntent ? { userIntent } : {}, signal);
    const detections = (found.attribution as { detections?: unknown[] } | undefined)?.detections;
    yield {
      type: 'kernel.notice',
      data: {
        kind: 'retrieval',
        hits: hits(found.chunks),
        queries,
        ...(detections?.length ? { detections } : {}),
      },
    };
    return {
      queries,
      ...(userIntent ? { userIntent } : {}),
      chunks: found.chunks,
      ...(found.attribution === undefined ? {} : { attribution: found.attribution }),
    };
  },
};

const rerankInput = z.looseObject({ query: z.string().min(1), chunks: z.array(chunkSchema) });
const rerankParams = z.strictObject({
  contextTopK: z.number().int().positive().default(10),
  maxContextLength: z.number().int().positive().default(8000),
  keepOrder: z.boolean().default(false),
  retrieval: overrides,
});

export const rerankBlock: Block<z.infer<typeof rerankInput>, z.infer<typeof rerankParams>> = {
  name: 'rerank',
  version: '1',
  seconds: (params) => (params.keepOrder === true ? 0 : 8),
  needsDataset: true,
  description: 'Rerank chunks and assemble the context the model reads',
  input: rerankInput,
  params: rerankParams,
  output: z.looseObject({ chunks: z.array(chunkSchema), contextDocs: z.array(z.unknown()) }),
  run: async function* (ctx, input, params) {
    const retrieval = await retrievalFor(ctx, params.retrieval);
    let ranked = input.chunks;
    let failed = false;
    try {
      if (!params.keepOrder)
        ranked = await retrieval.rerank(input.query, input.chunks, ctx.invocation.signal, () => {
          failed = true;
        });
    } catch (error) {
      if (ctx.invocation.signal.aborted) throw error;
      failed = true;
    }
    if (failed)
      yield {
        type: 'kernel.notice',
        data: { kind: 'step', step: ctx.step, stage: 'rerank-failed' },
      };
    const context = contextFromChunks(ranked, params.contextTopK, params.maxContextLength);
    return {
      chunks: ranked,
      contextChunks: context.used,
      contextDocs: context.docs,
      contextLength: context.length,
    };
  },
};

const citationPattern = /\[(\d+)\]/g;

export const parseCitations = (text: string, index: Record<number, string>) => {
  const found = new Map<number, string>();
  for (const m of text.matchAll(citationPattern)) {
    const n = Number(m[1]);
    const chunkId = index[n];
    if (chunkId !== undefined) found.set(n, chunkId);
  }
  return [...found.entries()]
    .sort(([a], [b]) => a - b)
    .map(([n, chunkId]) => ({ index: n, chunkId }));
};

export const renumberCitations = (
  text: string,
  citations: { index: number; chunkId: string }[],
  index: Record<number, string>,
) => {
  if (citations.length === 0) return { text, citations, index };
  const old = [...new Set(citations.map((c) => c.index))].sort((a, b) => a - b);
  const map = new Map(old.map((o, i) => [o, i + 1]));
  if (old.every((o, i) => o === i + 1)) return { text, citations, index };
  return {
    text: text.replace(citationPattern, (full, n: string) => {
      const next = map.get(Number(n));
      return next === undefined ? full : `[${next}]`;
    }),
    citations: citations.map((c) => ({ ...c, index: map.get(c.index) ?? c.index })),
    index: Object.fromEntries(old.map((o) => [map.get(o), index[o]])) as Record<number, string>,
  };
};

export const validateCitations = (text: string, index: Record<number, string>) => {
  const referenced = new Set([...text.matchAll(citationPattern)].map((m) => Number(m[1])));
  const valid = [...referenced].filter((n) => index[n] !== undefined).sort((a, b) => a - b);
  const invalid = [...referenced].filter((n) => index[n] === undefined).sort((a, b) => a - b);
  return {
    validIndices: valid,
    invalidIndices: invalid,
    allValid: invalid.length === 0,
    totalReferences: referenced.size,
    grounded: valid.length > 0,
  };
};

const contextDoc = z.looseObject({ content: z.string(), source: z.string() });
const synthesizeInput = z.looseObject({
  query: z.string().min(1),
  contextDocs: z.array(contextDoc),
});
const synthesizeParams = z.strictObject({
  generationPrompt: z.string().min(1).optional(),
  systemPrompt: z.string().min(1).optional(),
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().positive().optional(),
  maxDocs: z.number().int().positive().optional(),
  answerLength: z.enum(['short', 'medium', 'long']).optional(),
});

const lengthRules = {
  short: 'Answer briefly: at most three sentences.',
  medium: 'Answer in one or two short paragraphs.',
  long: 'Answer thoroughly, and cover every relevant point in the sources.',
};

export const synthesizeBlock: Block<
  z.infer<typeof synthesizeInput>,
  z.infer<typeof synthesizeParams>
> = {
  name: 'synthesize',
  version: '1',
  seconds: (params) =>
    params.answerLength === 'long' ? 65 : params.answerLength === 'medium' ? 25 : 12,
  models: [{ use: 'primary' }],
  instructionsParam: 'generationPrompt',
  description: 'Answer from numbered context with [N] citations, as headless-rag synthesis does',
  input: synthesizeInput,
  params: synthesizeParams,
  output: z.looseObject({ response: z.string(), citations: z.array(z.unknown()) }),
  run: async function* (ctx, input, params) {
    const docs = params.maxDocs ? input.contextDocs.slice(0, params.maxDocs) : input.contextDocs;
    const index: Record<number, string> = Object.fromEntries(docs.map((d, i) => [i + 1, d.source]));
    const context = docs
      .map((d, i) => `[${i + 1}] ${untrustedData('source', d.content, { id: d.source })}`)
      .join('\n\n');
    const result = yield* callModel(ctx, {
      purpose: 'answer',
      messages: [
        {
          role: 'system',
          content: withUntrustedNote(
            ctx,
            params.systemPrompt ?? systemPromptWithDate(ctx.services.now()),
          ),
        },
        {
          role: 'user',
          content:
            buildGenerationPrompt(params.generationPrompt, context, input.query) +
            (params.answerLength ? `\n\n${lengthRules[params.answerLength]}` : ''),
        },
      ],
      temperature: params.temperature,
      maxTokens: params.maxTokens ?? defaultMaxOutputTokens,
    });
    const cut = result.finishReason === 'length';
    if (cut)
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'answer-truncated',
          step: ctx.step,
          maxTokens: params.maxTokens ?? defaultMaxOutputTokens,
        },
      };
    const content = cut
      ? `${result.content}\n\n${truncatedNotes[languageOf(ctx)]}`
      : result.content;
    const answer = normaliseCitationMarkers(content, (n) => n in index);
    const renumbered = renumberCitations(answer, parseCitations(answer, index), index);
    const insufficiency = detectInsufficientContext(renumbered.text);
    return {
      response: renumbered.text,
      citations: renumbered.citations,
      citationIndex: renumbered.index,
      citationValidation: validateCitations(renumbered.text, renumbered.index),
      insufficientContext: insufficiency.insufficient,
      insufficientContextSignal: insufficiency.signal,
    };
  },
};

const gateDefaults = {
  minContextDocs: 2,
  minSupportingChunks: 2,
  supportScoreRatio: 0.6,
  minDistinctDocuments: 1,
};

const gateInput = z.looseObject({ chunks: z.array(chunkSchema), contextDocs: z.array(contextDoc) });
const gateParams = z.strictObject({
  minContextDocs: z.number().int().min(0).default(gateDefaults.minContextDocs),
  minSupportingChunks: z.number().int().min(0).default(gateDefaults.minSupportingChunks),
  supportScoreRatio: z.number().min(0).max(1).default(gateDefaults.supportScoreRatio),
  minDistinctDocuments: z.number().int().min(0).default(gateDefaults.minDistinctDocuments),
  minTopScore: z.number().optional(),
});

export const evaluateEvidence = (
  chunks: FlowChunk[],
  contextDocs: unknown[],
  params: z.infer<typeof gateParams>,
) => {
  const docCount = contextDocs.length;
  const scores = chunks.map((c) => c.rerankScore).filter((s): s is number => typeof s === 'number');
  const scored = scores.length > 0;
  const top = scored ? Math.max(...scores) : undefined;
  const supporting =
    top === undefined
      ? undefined
      : scores.filter((s) => s >= params.supportScoreRatio * top).length;
  const documents = new Set(chunks.map((c) => c.document).filter((d) => d !== undefined)).size;
  const reason =
    docCount === 0
      ? 'no-evidence'
      : docCount < params.minContextDocs
        ? 'too-few-sources'
        : scored && params.minTopScore !== undefined && (top as number) < params.minTopScore
          ? 'below-score-floor'
          : scored && (supporting as number) < params.minSupportingChunks
            ? 'uncorroborated'
            : documents > 0 && documents < params.minDistinctDocuments
              ? 'single-document'
              : null;
  return {
    sufficient: reason === null,
    reason,
    summary: {
      contextDocCount: docCount,
      scored,
      topScore: top ?? null,
      supportingChunkCount: supporting ?? null,
      distinctDocumentCount: documents,
      thresholds: params,
    },
  };
};

export const evidenceGateBlock: Block<z.infer<typeof gateInput>, z.infer<typeof gateParams>> = {
  name: 'evidence-gate',
  version: '1',
  description: 'Decide before any model call whether the evidence is thick enough for an overview',
  input: gateInput,
  params: gateParams,
  output: z.looseObject({ sufficient: z.boolean(), gatedContextDocs: z.array(z.unknown()) }),
  run: async function* (_ctx, input, params) {
    yield* [];
    const decision = evaluateEvidence(input.chunks, input.contextDocs, params);
    return { ...decision, gatedContextDocs: decision.sufficient ? input.contextDocs : [] };
  },
};

const finalizeInput = z.looseObject({
  sufficient: z.boolean(),
  declineReason: z.string().nullish(),
  response: z.string().nullish(),
  citations: z.array(z.unknown()).nullish(),
  citationIndex: z.record(z.string(), z.unknown()).nullish(),
  citationValidation: z.looseObject({ allValid: z.boolean() }).nullish(),
  insufficientContext: z.boolean().nullish(),
});

const punctuationOrSpace = /^[\p{P}\s]$/u;

const trimPunctuation = (text: string) => {
  const chars = Array.from(text);
  let start = 0;
  let end = chars.length;
  while (start < end && punctuationOrSpace.test(chars[start] ?? '')) start += 1;
  while (end > start && punctuationOrSpace.test(chars[end - 1] ?? '')) end -= 1;
  return chars.slice(start, end).join('');
};

const sentinelOnly = (text: string) => trimPunctuation(text).toUpperCase() === insufficientSentinel;

export const overviewFinalizeBlock: Block<z.infer<typeof finalizeInput>, Record<string, never>> = {
  name: 'overview-finalize',
  version: '1',
  description: 'Suppress an overview that is declined, uncited or cites sources that do not exist',
  input: finalizeInput,
  params: z.strictObject({}),
  output: z.looseObject({ response: z.string(), declined: z.boolean() }),
  run: async function* (_ctx, input) {
    yield* [];
    const text = input.response ?? '';
    const reason = !input.sufficient
      ? (input.declineReason ?? 'no-evidence')
      : !text.trim() || sentinelOnly(text) || input.insufficientContext === true
        ? 'model-declined'
        : (input.citations ?? []).length === 0
          ? 'uncited'
          : input.citationValidation?.allValid === false
            ? 'invalid-citations'
            : null;
    return reason
      ? {
          response: '',
          overview: null,
          declined: true,
          declineReason: reason,
          citations: [],
          citationIndex: {},
        }
      : {
          response: text,
          overview: text,
          declined: false,
          declineReason: null,
          citations: input.citations ?? [],
          citationIndex: input.citationIndex ?? {},
        };
  },
};

const answerInput = z.looseObject({
  text: z.string().nullish(),
  chunks: z.array(chunkSchema).nullish(),
  citations: z.array(z.looseObject({ index: z.number(), chunkId: z.string() })).nullish(),
  meta: z.record(z.string(), z.unknown()).nullish(),
});

export const sourceRecord = (c: FlowChunk) => ({
  chunkId: c.chunkId,
  ...(c.title === undefined ? {} : { title: c.title }),
  ...(c.url === undefined ? {} : { url: c.url }),
  ...(c.content === undefined ? {} : { text: c.content }),
  ...(c.headers === undefined ? {} : { headers: c.headers }),
  ...(c.page === undefined ? {} : { page: c.page }),
  ...(c.pageEnd === undefined ? {} : { pageEnd: c.pageEnd }),
  ...(c.fileUrl === undefined ? {} : { fileUrl: c.fileUrl }),
  ...(c.regions === undefined ? {} : { regions: c.regions }),
  ...(c.elementId === undefined ? {} : { elementId: c.elementId }),
  ...(c.document === undefined ? {} : { document: c.document }),
  ...(c.position === undefined ? {} : { position: c.position }),
  ...(c.publisher === undefined ? {} : { publisher: c.publisher }),
  ...(c.documentType === undefined ? {} : { documentType: c.documentType }),
  ...(c.publishedAt === undefined ? {} : { publishedAt: c.publishedAt }),
  ...(c.version === undefined ? {} : { version: c.version }),
  ...(c.concernedYear === undefined ? {} : { concernedYear: c.concernedYear }),
  ...(c.own === undefined ? {} : { own: c.own }),
  ...(c.kind === undefined ? {} : { kind: c.kind }),
  ...(c.credit === undefined ? {} : { credit: c.credit }),
});

/** The records with their boxes, where the flow has a dataset; a rewrite has none and keeps its own. */
const placed = async (ctx: BlockContext, records: ReturnType<typeof sourceRecord>[]) => {
  const signal = ctx.invocation.signal;
  const unplaced = records.some((r) => r.fileUrl !== undefined && r.regions === undefined);
  if (!ctx.services.retrieval || !unplaced) return records;
  try {
    const retrieval = await retrievalFor(ctx, undefined);
    return await placeExcerpts(records, {
      readParts: retrieval.readParts?.bind(retrieval),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return records;
  }
};

const answerParams = z.strictObject({ sources: z.enum(['read', 'cited']).default('read') });

export const answerBlock: Block<z.infer<typeof answerInput>, z.infer<typeof answerParams>> = {
  name: 'answer',
  version: '1',
  seconds: () => 2,
  description: 'Shape the final answer: text with citations, plus the sources it drew on',
  input: answerInput,
  params: answerParams,
  output: z.looseObject({ parts: z.array(z.unknown()) }),
  run: async function* (ctx, input, params) {
    yield* [];
    const cited = new Set((input.citations ?? []).map((c) => c.chunkId));
    const chunks = (input.chunks ?? []).filter(
      (c) => params.sources === 'read' || cited.has(c.chunkId),
    );
    const meta = {
      ...(input.meta ?? {}),
      ...(input.citations?.length ? { citations: input.citations } : {}),
    };
    const parts: Part[] = [
      {
        mime: 'text/plain',
        body: { kind: 'text', text: input.text ?? '' },
        ...(Object.keys(meta).length ? { meta } : {}),
      },
      {
        mime: SOURCES_MIME,
        body: { kind: 'json', json: { sources: await placed(ctx, chunks.map(sourceRecord)) } },
      },
    ];
    return { parts };
  },
};
