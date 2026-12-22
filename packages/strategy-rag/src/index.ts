import { textPart, type Input, type Part } from '@genai/contracts';
import type { InvocationContext, Strategy } from '@genai/kernel';
import {
  baseInstructions,
  defaultMaxOutputTokens,
  instructionsConfig,
  languageInstructionsConfig,
  normaliseCitationMarkers,
  untrustedDataNote,
} from '@genai/port-model';
import {
  attachedChunks,
  citedExcerpts,
  defaultGenerationPrompt,
  documentKey,
  dropUnknownMarkers,
  generationPromptFor,
  modelRoles,
  sessionFor,
  locateSentences,
  numberByDocument,
  numberByExcerpt,
  unlocated,
  runtimeSkills,
  skillsSection,
  parseCitations,
  placeExcerpts,
  readInput,
  readRetrievalRequest,
  retrievalHits,
  sentenceIdFilter,
  sourceRecord,
  sourceListFilter,
  sourcesPart,
  stripSourceLists,
  systemPromptWithDate,
  withDeltas,
  withoutSentenceIds,
  type AgentRetrieval,
  type Chunk,
  type ConversationTurn,
  type RetrievalRequest,
  type SearchAttribution,
} from '@genai/strategy-agent-loop';
import { z } from 'zod';

export const RETRIEVAL_MIME = 'application/vnd.genai.retrieval+json';

export interface RagRetrieval {
  plan(
    query: string,
    history: ConversationTurn[],
    signal: AbortSignal,
  ): Promise<{ queries: string[]; userIntent?: string }>;
  retrieve(
    queries: string[],
    options: { userIntent?: string },
    signal: AbortSignal,
  ): Promise<{ chunks: Chunk[]; attribution?: SearchAttribution }>;
  /** `onDegraded` hears the reranker's message when it failed and the search order was kept. */
  rerank(
    query: string,
    chunks: Chunk[],
    signal: AbortSignal,
    onDegraded?: (message: string) => void,
  ): Promise<Chunk[]>;
  /** False when the service has no reranker: the search order stays and no rerank step is shown. */
  reranks: boolean;
  /** Absent when the dataset's engine cannot read parts: then no excerpt gets a box (ADR 0095). */
  readParts?: AgentRetrieval['readParts'];
}

export const ragConfig = z.strictObject({
  generate: z.boolean().optional(),
  topK: z.number().int().min(1).max(100).optional(),
  instructions: instructionsConfig.optional(),
  languageInstructions: languageInstructionsConfig.optional(),
  generationPrompt: z.string().min(1).optional(),
  synthesisTemperature: z.number().min(0).max(2).optional(),
  synthesisMaxTokens: z.number().int().positive().optional(),
  contextTopK: z.number().int().min(1).max(100).optional(),
  maxDocs: z.number().int().min(1).max(100).optional(),
  citeBy: z.enum(['document', 'excerpt']).optional(),
  budget: z
    .strictObject({
      searches: z.number().int().positive().optional(),
      reads: z.number().int().positive().optional(),
      readChars: z.number().int().positive().optional(),
    })
    .optional(),
});

export type RagConfig = z.infer<typeof ragConfig>;

export const ragRuntimeConfig = z.looseObject({
  strategy: ragConfig,
  model: z
    .looseObject({
      primary: z.string().min(1),
      fallback: z.string().min(1).optional(),
      tenant: z.string().min(1).optional(),
      roles: modelRoles.optional(),
    })
    .optional(),
  skills: runtimeSkills,
});

export type RagRuntimeConfig = z.infer<typeof ragRuntimeConfig>;

export interface RagOptions {
  retrieval: (
    ctx: InvocationContext,
    config: RagRuntimeConfig,
    request: RetrievalRequest,
  ) => RagRetrieval | Promise<RagRetrieval>;
  now?: () => Date;
}

const withinDocuments = (chunks: Chunk[], maxDocs: number) => {
  const kept = new Set<string>();
  return chunks.filter((c) => {
    const document = c.document ?? c.chunkId;
    if (kept.has(document)) return true;
    if (kept.size >= maxDocs) return false;
    kept.add(document);
    return true;
  });
};

const planned = async (
  retrieval: RagRetrieval,
  query: string,
  history: ConversationTurn[],
  signal: AbortSignal,
) => {
  try {
    const plan = await retrieval.plan(query, history, signal);
    const queries = plan.queries.filter((q) => q.trim().length > 0);
    return {
      queries: queries.length ? queries : [query],
      ...(plan.userIntent ? { userIntent: plan.userIntent } : {}),
    };
  } catch (error) {
    if (signal.aborted) throw error;
    return { queries: [query] };
  }
};

export const createRagSingleShot = (options: RagOptions): Strategy<RagRuntimeConfig> => ({
  id: 'rag-single-shot',
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },

  run: async function* (ctx: InvocationContext, input: Input, raw: RagRuntimeConfig) {
    const config = ragRuntimeConfig.parse(raw);
    const settings = config.strategy;
    if (settings.generate && !config.model)
      throw new Error('rag-single-shot needs a model to generate');
    const generating = settings.generate !== false && Boolean(config.model);
    const { query, history } = readInput(input);
    const retrieval = await options.retrieval(ctx, config, readRetrievalRequest(input));

    const planStarted = Date.now();
    const plan = await planned(retrieval, query, history, ctx.signal);
    yield {
      type: 'kernel.notice',
      data: { kind: 'plan', ...plan, ms: Date.now() - planStarted },
    };
    const found = await retrieval.retrieve(
      plan.queries,
      plan.userIntent ? { userIntent: plan.userIntent } : {},
      ctx.signal,
    );
    yield {
      type: 'kernel.notice',
      data: {
        kind: 'retrieval',
        hits: retrievalHits(found.chunks),
        queries: plan.queries,
        ...(found.attribution?.detections?.length
          ? { detections: found.attribution.detections }
          : {}),
      },
    };

    let ranked = found.chunks;
    if (retrieval.reranks) {
      const rerankStarted = Date.now();
      let fallback = false;
      try {
        ranked = await retrieval.rerank(query, found.chunks, ctx.signal, () => {
          fallback = true;
        });
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        fallback = true;
      }
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'rerank',
          ms: Date.now() - rerankStarted,
          fallback,
          count: ranked.length,
          hits: retrievalHits(ranked.slice(0, 5)),
        },
      };
    }
    const window = ranked.slice(
      0,
      (generating ? settings.contextTopK : undefined) ?? settings.topK ?? 10,
    );
    const context = [
      ...attachedChunks(input),
      ...(settings.maxDocs ? withinDocuments(window, settings.maxDocs) : window),
    ];
    yield { type: 'kernel.notice', data: { kind: 'read', chunks: retrievalHits(context) } };
    const retrievalPart: Part = {
      mime: RETRIEVAL_MIME,
      body: {
        kind: 'json',
        json: {
          queries: plan.queries,
          ...(plan.userIntent ? { userIntent: plan.userIntent } : {}),
          ...(found.attribution ? { attribution: found.attribution } : {}),
        },
      },
    };

    if (!generating || !config.model) {
      yield {
        type: 'kernel.result',
        data: [sourcesPart(context.map(sourceRecord)), retrievalPart],
      };
      return;
    }

    const session = sessionFor(ctx, config.model, 'synthesis');
    const citeBy = settings.citeBy ?? 'document';
    const numbered = citeBy === 'excerpt' ? numberByExcerpt(context) : numberByDocument(context);
    const prompt = generationPromptFor(
      settings.generationPrompt ?? defaultGenerationPrompt,
      numbered.context,
      query,
      citeBy,
    );
    const generated = yield* withDeltas(async (push) => {
      const ids = citeBy === 'excerpt' ? sentenceIdFilter(push) : { push, end: () => undefined };
      const filter = sourceListFilter(ids.push);
      const full = await session.text(
        {
          purpose: 'answer',
          messages: [
            {
              role: 'system',
              content:
                (settings.instructions
                  ? baseInstructions(settings.instructions)
                  : systemPromptWithDate((options.now ?? (() => new Date()))())) +
                skillsSection(config.skills) +
                `\n\n${untrustedDataNote(config.languages)}`,
            },
            { role: 'user', content: prompt },
          ],
          temperature: settings.synthesisTemperature ?? 0.1,
          maxTokens: settings.synthesisMaxTokens ?? defaultMaxOutputTokens,
        },
        filter.push,
      );
      filter.end();
      ids.end();
      return full;
    });
    const written = stripSourceLists(
      normaliseCitationMarkers(generated, (n) => numbered.index.has(n)),
    );
    const located =
      citeBy === 'excerpt'
        ? locateSentences(written, numbered.index, numbered.chunks)
        : unlocated(written, numbered.index);
    // In excerpt mode, a [N] that names no excerpt leads nowhere, so it is dropped, as agent-loop does.
    const text =
      citeBy === 'excerpt' ? dropUnknownMarkers(located.text, located.index) : located.text;
    const citations = parseCitations(text, located.index);
    const byId = new Map(numbered.chunks.map((c) => [c.chunkId, c]));
    // Resolving sentence ids renumbers the footnotes, and dropping a marker changes the text,
    // so the streamed text is replaced once.
    const streamed = withoutSentenceIds(written);
    if (citeBy === 'excerpt' && text !== streamed) {
      const reason = located.text !== streamed ? 'renumbered' : 'unknown-markers';
      yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason } };
      yield { type: 'kernel.part.delta', data: { text } };
    }
    const published = await placeExcerpts(
      (citeBy === 'excerpt' ? citedExcerpts(numbered.chunks, citations) : numbered.chunks).map(
        sourceRecord,
      ),
      { readParts: retrieval.readParts?.bind(retrieval), signal: ctx.signal },
    );
    yield {
      type: 'kernel.result',
      data: [
        {
          ...textPart(text),
          meta: {
            citations: citations.map((c) => {
              const chunk = byId.get(c.chunkId);
              const quote = located.quotes.get(c.index);
              return {
                index: c.index,
                chunkId: c.chunkId,
                ...(citeBy === 'excerpt' && chunk ? { document: documentKey(chunk) } : {}),
                ...(citeBy === 'excerpt' && quote ? { quote } : {}),
              };
            }),
            ...(citeBy === 'excerpt' ? { citeBy } : {}),
          },
        },
        sourcesPart(published),
        retrievalPart,
      ],
    };
  },
});
export * from './schema-labels.js';
