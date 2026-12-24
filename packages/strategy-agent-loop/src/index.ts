import {
  figuresPart,
  maxFiguresPerAnswer,
  modelContextKind,
  textPart,
  type Figure,
  type Input,
  type Part,
  type Ref,
} from '@genai/contracts';
import type { Emitted, InvocationContext, Strategy } from '@genai/kernel';
import {
  baseInstructions,
  claimCoverage,
  defaultMaxOutputTokens,
  dropFootnoteMarks,
  instructionsConfig,
  languageInstructionsConfig,
  maxInstructionChars,
  ModelError,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ModelPort,
  type ToolSpec,
  normaliseCitationMarkers,
  untrustedData,
  untrustedDataNote,
} from '@genai/port-model';
import { textOf, toolRef, type ToolPort } from '@genai/port-tools';
import { z } from 'zod';
import { runtimeSkills } from '@genai/strategy-single-call';
import { inferQueryIntent, queryVocabulary, type QueryVocabulary } from './intent.js';
import { ContextLedger, contextPolicies } from './context-ledger.js';
import { declineNote } from './decline-note.js';
import { parallelRetrieval } from './parallel-fetches.js';
import { placeExcerpts } from './place-excerpts.js';
import {
  maxPlanNudges,
  planNote,
  planNudge,
  planOfTurn,
  stopRules,
  uncoveredNote,
  uncoveredQuestions,
} from './plan-coverage.js';
import {
  activeFiltersInstruction,
  agentToolsFor,
  cutOffToolCallNudge,
  answerInstructionsLead,
  composeSystemPrompt,
  promptSectionIds,
  searchPromptSectionsFor,
  type ActiveFilter,
  answerTurnGaps,
  exhaustionDefaults,
  exhaustionNudge,
  honestMisses,
  isFallbackText,
  modelRefusals,
  truncatedNotes,
  markedLanguage,
  questionLanguage,
  remainingBudgetNote,
  type AnswerLanguage,
  noToolCallNudge,
  readBeforeAnswerNudge,
  readBeforeDeclineNudge,
  readUnreadHitsNudge,
  searchScaffold,
  smallTalkCheck,
  systemPromptWithDate,
  toolsOnlyPromptSections,
} from './prompts.js';
import { cardFactsCache, collectCardFacts, serviceCardText } from './service-card.js';
import { recordedSearchArgs, withFileNames, withoutFileNames } from './source-list.js';
import { executionMetadata, judgedInsufficient } from './execution.js';
import { evaluateRead, type ReadSignal } from './read-signals.js';
import {
  backfillCitations,
  citationsFor,
  resolveReadNumbers,
  settleCitations,
  soundsLikeRefusal,
} from './citation-backfill.js';
import { attachedChunks, attachedNote } from './attached.js';
import { seedFollowUp } from './follow-up.js';
import {
  isLookup,
  lookupRecord,
  lookupLabel,
  plainSourceRecord,
  uncitedLookups,
} from './lookups.js';
import {
  chunkIdsToMarkers,
  documentKey,
  dropUnknownMarkers,
  numberByAppearance,
  numberByPublished,
  parseCitations,
  sentenceIdFilter,
  sourcesFirst,
  stripPageMarkers,
  validateCitations,
  type Citation,
} from './citations.js';
import {
  gapNote,
  mergeVerdicts,
  parseVerdict,
  partialPolicies,
  runEvidence,
  segmentAnswer,
  verificationModes,
  verdictBatches,
  verifiedAnswer,
  verifierRequest,
  type Evidence,
  type Verification,
  type VerifierOutcome,
} from './verifier.js';
import { verifierText } from './verifier-text.js';
import { citeGaps } from './citation-gaps.js';
import { endsAsCut } from './truncation.js';
import {
  continuedOnce,
  efforts,
  plainWrite,
  judged,
  outputCapDefaults,
  outputRoles,
  thinkingReserve,
  type OutputRole,
} from './output-caps.js';
import { skillCatalog, useSkill, useSkillTool, withLoadedSkills } from './skills.js';
import { sourcesPart, type SourceRecord } from './sources.js';
import {
  claimsToolId,
  citesTools,
  citeToolSources,
  informative,
  dropUnknownToolMarkers,
  plainToolMarkers,
  toolCiteNote,
  toolSource,
  toolSourceId,
} from './tool-sources.js';
import type { Evaluator } from './structured.js';
import {
  buildEvidenceSummary,
  asksWithoutQuestion,
  clarificationRequest,
  enforceSufficiencyLimit,
  evaluateSufficiency,
  gateSystemHint,
  groundingDecision,
  responseValidationHint,
  confidentReadSignalFinalize,
  shadowGateDecision,
  shouldRunResponseValidation,
  standsWhenUnsure,
  type ClarificationRequest,
  type SufficiencyDecision,
} from './sufficiency.js';
import {
  isServiceFactsRef,
  runServiceFacts,
  serviceFactsTool,
  type ServiceFactsLookup,
} from './service-facts.js';
import { isSourceFactsRef, runSourceFacts, sourceFactsTool } from './source-facts.js';
import {
  defaultSearchSettings,
  insufficientContextResponse,
  isBuiltinTool,
  parseArguments,
  runBuiltinTool,
  type BuiltinToolName,
  type ToolEnvironment,
  type ToolOutcome,
} from './tools.js';
import {
  aggregateReadSignals,
  filtersApplied,
  rangeReadHintText,
  rangeReadSuggestion,
  recordReadEvaluation,
  Workspace,
  type AgentRetrieval,
  type Chunk,
  type ConversationTurn,
} from './workspace.js';

export * from './attached.js';
export * from './lookups.js';
export * from './citation-backfill.js';
export * from './citations.js';
export * from './context-ledger.js';
export * from './execution.js';
export * from './intent.js';
export * from './parallel-fetches.js';
export * from './phases.js';
export * from './place-excerpts.js';
export * from './output-caps.js';
export * from './plan-coverage.js';
export * from './prompts.js';
export * from './service-card.js';
export * from './tool-sources.js';
export * from './read-signals.js';
export * from './skills.js';
export * from './service-facts.js';
export * from './source-facts.js';
export * from './sources.js';

export const figureNote = (n: number) =>
  `The reader sees this data under the answer as figure ${n} (bokmål «figur ${n}»), with its source and credit. Refer to it as «(figur ${n})» in the answer's language, and do not repeat its rows.`;
export * from './structured.js';
export * from './sufficiency.js';
export * from './tools.js';
export * from './verifier.js';
export * from './workspace.js';

export const ablatableStages = [
  'read-signal-eval',
  'sufficiency-gate',
  'grounding-gate',
  'response-validation',
] as const;

export const modelRoles = z.looseObject({
  synthesis: z.string().min(1).optional(),
  planner: z.string().min(1).optional(),
  judge: z.string().min(1).optional(),
  verifier: z.string().min(1).optional(),
});

interface Refusal {
  category?: string;
}

/** A blank answer the provider filtered: the model refused, and asking again gets the same. */
const refusalOf = (result: ChatResult): Refusal | undefined =>
  result.finishReason === 'content_filter' && result.toolCalls.length === 0 && blank(result.content)
    ? result.stopDetail?.category
      ? { category: result.stopDetail.category }
      : {}
    : undefined;

const refusedNotice = (refusal: Refusal, iteration: number): Emitted => ({
  type: 'kernel.notice',
  data: { stage: 'model-refused', iteration, ...refusal },
});

export const sessionFor = (
  ctx: InvocationContext,
  model: AgentLoopRuntimeConfig['model'],
  role: 'synthesis' | 'planner' | 'judge' | 'verifier',
  shared?: ModelSession,
  signal?: AbortSignal,
) => {
  const id = model.roles?.[role];
  if (id && id !== model.primary) return new ModelSession(ctx, { ...model, primary: id }, signal);
  return shared ?? new ModelSession(ctx, model, signal);
};

const outputCap = (role: OutputRole) =>
  z.number().int().positive().meta({ 'x-fallback': outputCapDefaults[role] }).optional();

export const outputCapsOf = (settings: {
  synthesisMaxTokens?: number | undefined;
  maxOutputTokens?: Partial<Record<OutputRole, number | undefined>> | undefined;
}): Record<OutputRole, number> =>
  Object.fromEntries(
    outputRoles.map((role) => [
      role,
      settings.maxOutputTokens?.[role] ??
        (role === 'agent' || role === 'writer' ? settings.synthesisMaxTokens : undefined) ??
        outputCapDefaults[role],
    ]),
  ) as Record<OutputRole, number>;

export const runDeadlineSeconds = 300;

export const agentLoopConfig = z.strictObject({
  instructions: instructionsConfig.optional(),
  promptSections: z
    .partialRecord(z.enum(promptSectionIds), z.string().max(maxInstructionChars))
    .optional(),
  languageInstructions: languageInstructionsConfig.optional(),
  generationPrompt: z.string().min(1).optional(),
  budget: z
    .strictObject({
      searches: z.number().int().positive().optional(),
      reads: z.number().int().positive().optional(),
      readChars: z.number().int().positive().optional(),
      chunksPerRead: z.number().int().min(1).max(50).optional(),
      seconds: z
        .number()
        .int()
        .min(10)
        .max(runDeadlineSeconds, {
          message: `budget.seconds can be at most ${runDeadlineSeconds}: every run stops after ${runDeadlineSeconds} seconds`,
        })
        .optional(),
      answerSeconds: z.number().int().min(0).max(300).optional(),
    })
    .optional(),
  maxIterations: z.number().int().min(1).max(30).meta({ 'x-fallback': 10 }).optional(),
  temperature: z.number().min(0).max(2).meta({ 'x-fallback': 0.1 }).optional(),
  synthesisTemperature: z.number().min(0).max(2).meta({ 'x-fallback': 0.1 }).optional(),
  synthesisMaxTokens: z
    .number()
    .int()
    .positive()
    .meta({ 'x-fallback': defaultMaxOutputTokens })
    .optional(),
  maxOutputTokens: z
    .strictObject({
      agent: outputCap('agent'),
      writer: outputCap('writer'),
      judge: outputCap('judge'),
      verifier: outputCap('verifier'),
    })
    .optional(),
  effort: z.enum(efforts).optional(),
  continueCutAnswers: z.boolean().optional(),
  followUpSources: z.boolean().optional(),
  evaluatorTemperature: z.number().min(0).max(2).meta({ 'x-fallback': 0 }).optional(),
  noToolCallRetry: z.boolean().optional(),
  noAnswerText: z.string().min(1).max(500).optional(),
  readBeforeDecline: z.boolean().optional(),
  exitGuards: z.boolean().optional(),
  declineNote: z
    .strictObject({
      searched: z.string().min(1).max(300).optional(),
      closest: z.string().min(1).max(300).optional(),
    })
    .optional(),
  gapCitations: z.enum(['writer', 'judge', 'pages']).optional(),
  instructionsInAnswer: z.boolean().optional(),
  citeBy: z.enum(['document', 'excerpt']).optional(),
  sources: z.enum(['cited', 'read']).optional(),
  strictAnswers: z.boolean().optional(),
  context: z.enum(contextPolicies).optional(),
  search: z
    .strictObject({
      titleOverlapWeight: z.number().min(0).max(20).optional(),
      strategyQuota: z.number().int().min(0).max(10).optional(),
      autoReadTopK: z.number().int().min(0).max(10).optional(),
      displayLimit: z.number().int().min(1).max(100).optional(),
      snippets: z.boolean().optional(),
    })
    .optional(),
  ablate: z.array(z.enum(ablatableStages)).optional(),
  verification: z.enum(verificationModes).optional(),
  abstain: z.strictObject({ partial: z.enum(partialPolicies).optional() }).optional(),
  stopRule: z.enum(stopRules).optional(),
  vocabulary: queryVocabulary.optional(),
});

export type AgentLoopConfig = z.infer<typeof agentLoopConfig>;

export const agentLoopRuntimeConfig = z.looseObject({
  strategy: agentLoopConfig,
  model: z.looseObject({
    primary: z.string().min(1),
    fallback: z.string().min(1).optional(),
    tenant: z.string().min(1).optional(),
    roles: modelRoles.optional(),
  }),
  tools: z.array(z.string().min(1)).optional(),
  skills: runtimeSkills,
});

export type AgentLoopRuntimeConfig = z.infer<typeof agentLoopRuntimeConfig>;

export interface RetrievalRequest {
  overrides?: Record<string, unknown>;
}

export type RetrievalFactory = (
  ctx: InvocationContext,
  config: AgentLoopRuntimeConfig,
  request: RetrievalRequest,
) => AgentRetrieval | undefined | Promise<AgentRetrieval | undefined>;

const noDataset = () => Promise.reject(new Error('the service has no dataset to search'));

const withoutDataset: AgentRetrieval = {
  search: noDataset,
  read: noDataset,
  readRange: noDataset,
  plan: noDataset,
  rerank: noDataset,
  reranks: false,
  filterFields: noDataset,
  facets: noDataset,
};

export const readRetrievalRequest = (input: Input): RetrievalRequest => {
  const data = input.data as Record<string, unknown> | undefined;
  const overrides = data && typeof data === 'object' ? data.overrides : undefined;
  return overrides && typeof overrides === 'object' && !Array.isArray(overrides)
    ? { overrides: overrides as Record<string, unknown> }
    : {};
};

export const activeFiltersOf = (request: RetrievalRequest): ActiveFilter[] => {
  const map = request.overrides?.['retrieve-filter-by'] as { fields?: unknown } | undefined;
  return (Array.isArray(map?.fields) ? map.fields : []).flatMap((raw): ActiveFilter[] => {
    const f = (raw ?? {}) as Record<string, unknown>;
    const listed = f['selected-options'] ?? f.selected_options ?? f.options;
    const options = (Array.isArray(listed) ? listed : [])
      .filter((o) => typeof o === 'string' || typeof o === 'number')
      .map(String);
    return typeof f.field === 'string' && options.length
      ? [{ field: f.field, ...(typeof f.type === 'string' ? { type: f.type } : {}), options }]
      : [];
  });
};

export interface AgentLoopOptions {
  retrieval: RetrievalFactory;
  now?: () => Date;
  /** Looks up what service-facts@1 tells that the run itself does not know. */
  serviceFacts?: ServiceFactsLookup;
  defaultVocabulary?: QueryVocabulary;
}

const inputSchema = z.looseObject({
  query: z.string().optional(),
  history: z.array(z.looseObject({ role: z.string(), text: z.string() })).optional(),
});

export const readInput = (input: Input): { query: string; history: ConversationTurn[] } => {
  const data = inputSchema.safeParse(input.data ?? {});
  const fromParts = (input.parts ?? [])
    .flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : []))
    .join('\n')
    .trim();
  const query = (data.success ? data.data.query?.trim() : undefined) || fromParts;
  if (!query) throw new Error('the agent needs a question');
  const history = (data.success ? (data.data.history ?? []) : []).flatMap(
    (m): ConversationTurn[] => {
      const role = m.role === 'user' || m.role === 'assistant' ? m.role : undefined;
      const text = m.text.trim();
      return role && text ? [{ role, text }] : [];
    },
  );
  const last = history.at(-1);
  return {
    query,
    history: last?.role === 'user' && last.text === query ? history.slice(0, -1) : history,
  };
};

const retryable = (error: unknown) =>
  error instanceof ModelError && (error.code === 'rate_limited' || error.code === 'unavailable');

export class ModelSession {
  #port: ModelPort | undefined;
  #fallback: Promise<ModelPort> | undefined;

  constructor(
    private readonly ctx: InvocationContext,
    private readonly model: AgentLoopRuntimeConfig['model'],
    private readonly signal?: AbortSignal,
  ) {}

  #ref(id: string): Ref {
    return { kind: 'model', id, tenant: this.model.tenant ?? this.ctx.tenant };
  }

  #open(id: string): Promise<ModelPort> {
    return this.ctx.use<ModelPort>(
      'model',
      this.#ref(id),
      this.signal ? { signal: this.signal } : undefined,
    );
  }

  async #current(): Promise<ModelPort> {
    this.#port ??= await this.#open(this.model.primary);
    return this.#port;
  }

  async #withFallback<T>(
    run: (port: ModelPort) => Promise<T>,
    allowFallback: () => boolean,
  ): Promise<T> {
    const port = await this.#current();
    try {
      return await run(port);
    } catch (error) {
      const fallbackId = this.model.fallback;
      if (
        !fallbackId ||
        !retryable(error) ||
        this.ctx.signal.aborted ||
        this.signal?.aborted ||
        !allowFallback()
      )
        throw error;
      // A call that ran alongside may have switched already; it then retries on the same one.
      this.#fallback ??= this.#open(fallbackId).then((fallback) => (this.#port = fallback));
      const fallback = await this.#fallback;
      if (port === fallback) throw error;
      return run(fallback);
    }
  }

  chat(asked: ChatRequest, onDelta?: (text: string) => void): Promise<ChatResult> {
    let delivered = false;
    return this.#withFallback(
      async (port) => {
        const { reasoning, ...plain } = asked;
        const request =
          reasoning && !port.info().capabilities.includes('reasoning') ? plain : asked;
        if (!onDelta || !port.info().capabilities.includes('stream')) return port.chat(request);
        for await (const chunk of port.chatStream(request)) {
          if (chunk.kind === 'done') return chunk.result;
          if (chunk.text === '') continue;
          delivered = true;
          onDelta(chunk.text);
        }
        throw new ModelError('unavailable', 'the stream ended without a result');
      },
      () => !delivered,
    );
  }

  async text(request: ChatRequest, onDelta?: (text: string) => void): Promise<string> {
    return (await this.chat(request, onDelta)).content;
  }
}

export async function* withDeltas<T>(
  work: (push: (text: string) => void) => Promise<T>,
): AsyncGenerator<Emitted, T> {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  let failure: { error: unknown } | undefined;
  let value: T | undefined;
  const running = work((text) => {
    queue.push(text);
    wake?.();
  }).then(
    (v) => {
      value = v;
    },
    (error: unknown) => {
      failure = { error };
    },
  );
  void running.finally(() => {
    done = true;
    wake?.();
  });
  for (;;) {
    while (queue.length > 0)
      yield { type: 'kernel.part.delta', data: { text: queue.shift() as string } };
    if (done) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
    wake = undefined;
  }
  await running;
  if (failure) throw failure.error;
  return value as T;
}

/** What the answer call got from the sources, for the audit log and the trace, never a client. */
const contextNotice = (outcome: ToolOutcome): Emitted[] =>
  outcome.context?.length
    ? [
        {
          type: 'kernel.notice',
          audience: 'audit',
          data: { kind: modelContextKind, items: outcome.context },
        },
      ]
    : [];

export const sourceRecord = (c: Chunk): SourceRecord => ({
  chunkId: c.chunkId,
  ...(c.title === undefined ? {} : { title: c.title }),
  ...(c.url === undefined ? {} : { url: c.url }),
  text: stripPageMarkers(c.content).trim(),
  ...(c.headers?.length ? { headers: c.headers } : {}),
  ...(c.page === undefined ? {} : { page: c.page }),
  ...(c.pageEnd === undefined ? {} : { pageEnd: c.pageEnd }),
  ...(c.fileUrl === undefined ? {} : { fileUrl: c.fileUrl }),
  ...(c.elementId === undefined ? {} : { elementId: c.elementId }),
  ...(c.document === undefined ? {} : { document: c.document }),
  ...(c.position === undefined ? {} : { position: c.position }),
  ...(c.version === undefined ? {} : { version: c.version }),
  ...(c.publishedAt === undefined ? {} : { publishedAt: c.publishedAt }),
  ...(c.publisher === undefined ? {} : { publisher: c.publisher }),
  ...(c.documentType === undefined ? {} : { documentType: c.documentType }),
  ...(c.concernedYear === undefined ? {} : { concernedYear: c.concernedYear }),
  ...(c.own === undefined ? {} : { own: c.own }),
});

const blank = (text: string | undefined) => !text || text.trim().length === 0;

export const failureReasons = (failed: unknown[]) =>
  [
    ...new Set(
      failed.map((f) =>
        (f instanceof Error ? f.message : String(f)).replace(/\s+/g, ' ').trim().slice(0, 300),
      ),
    ),
  ].slice(0, 3);

// A second sentence explains more than that nothing was found.
const onlySaysNothingFound = (text: string) =>
  text.trim().length <= 200 &&
  text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 0).length <= 1;

/** `citesTool`: the answer cites a tool source, so it does not rest on the snippets alone (#758). */
export const answersFromSnippets = (workspace: Workspace, text: string, citesTool = false) => {
  if (blank(text) || soundsLikeRefusal(text)) return false;
  if (workspace.attached.length || citesTool || workspace.sourceFactsRead) return false;
  if (workspace.searches.length === 0 || workspace.readChunkIds().size > 0) return false;
  const budget = workspace.budget();
  return (
    !budget.readsExhausted &&
    !budget.readCharsExhausted &&
    workspace.searches.some((s) => s.chunkIds.length > 0)
  );
};

const unreadTitleShortest = 12;

export const unreadTitlesUsed = (workspace: Workspace, text: string): string[] => {
  const read = workspace.readChunkIds();
  const readDocuments = new Set(
    [...workspace.chunks.values()].filter((c) => read.has(c.chunkId)).map((c) => c.document),
  );
  const lower = text.toLowerCase();
  return [
    ...new Set(
      workspace.searches.flatMap((s) =>
        s.summaries.flatMap((h) =>
          h.title &&
          h.title.trim().length >= unreadTitleShortest &&
          !read.has(h['chunk-id']) &&
          !(h['doc-num'] && readDocuments.has(h['doc-num'])) &&
          lower.includes(h.title.trim().toLowerCase())
            ? [h.title.trim()]
            : [],
        ),
      ),
    ),
  ];
};

export const declinesUnread = (workspace: Workspace, text: string, noAnswerText?: string) => {
  if (!soundsLikeRefusal(text) && text.trim() !== noAnswerText) return false;
  if (workspace.attached.length || workspace.sourceFactsRead) return false;
  if (workspace.readChunkIds().size > 0) return false;
  const budget = workspace.budget();
  return (
    !budget.readsExhausted &&
    !budget.readCharsExhausted &&
    workspace.searches.some((s) => s.chunkIds.length > 0)
  );
};

export const actNowNudge =
  'Your last message described a next step or wrote a tool call as text. That text would reach the user as the answer. Do not say what you will do: call the tool now. If you already have what you need, write the answer itself.';

export const searchBeforeDeclineNudge =
  'You said the sources do not cover the question without searching them. A lookup in a registry or a facts tool is not a search of the documents. Search the knowledge base with the search tool now, and decline only if the results do not answer the question.';

const nextStepAnnouncement =
  /(?<![\p{L}\p{N}])(?<!(?<![\p{L}\p{N}])(?:at|om|hvis|dersom|if|whether)\s+)(?:(?:jeg|eg)\s+(?:vil|skal)|vil\s+(?:jeg|eg)|skal\s+(?:jeg|eg)|la\s+meg|i\s+will|i'll|let\s+me)\s+(?:(?:nå|no|derfor|først|deretter|now|first|then)\s+)?(?:søke|lese|hente|sjekke|undersøke|sammenligne|slå\s+opp|se\s+på|finne|search|read|look|check|fetch|compare|find|call)(?![\p{L}\p{N}])/iu;

const escapedName = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const announcesNextStep = (text: string, toolNames: readonly string[]): boolean => {
  if (blank(text)) return false;
  const statements = text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !sentence.trim().endsWith('?'));
  if (statements.some((sentence) => nextStepAnnouncement.test(sentence))) return true;
  if (searchScaffold.test(text)) return true;
  if (!toolNames.length) return false;
  const names = toolNames.map(escapedName).join('|');
  const written = new RegExp(`(?<![\\w])(?:${names})\\s*\\(`);
  const fenced = [...text.matchAll(/```[\s\S]*?```/g)].map((m) => m[0]);
  return written.test(text) || fenced.some((block) => new RegExp(`\\b(?:${names})\\b`).test(block));
};

export const declinesBeforeSearch = (workspace: Workspace, text: string, noAnswerText?: string) =>
  !blank(text) &&
  workspace.searches.length === 0 &&
  workspace.attached.length === 0 &&
  (soundsLikeRefusal(text) || text.trim() === noAnswerText);

const quotedName = /[«“"]([^«»“”"\n]{8,160})[»”"]/gu;

export const namesUnseenDocument = (workspace: Workspace, text: string): boolean => {
  const seen = [
    ...workspace.searches.flatMap((s) => s.summaries.map((h) => h.title ?? '')),
    ...[...workspace.chunks.values()].map((c) => c.title ?? ''),
  ]
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return [...text.matchAll(quotedName)].some((m) => {
    const name = (m[1] ?? '').trim().toLowerCase();
    return !seen.some((title) => title.includes(name) || name.includes(title));
  });
};

export const citedOnly = (chunks: Chunk[], workspace: Workspace, strict = false): Chunk[] => {
  if (workspace.citations.length === 0) return strict ? [] : chunks;
  const cited = new Set(
    workspace.citations.map((c) => documentKey(workspace.chunks.get(c.chunkId) ?? c)),
  );
  return chunks.filter((c) => cited.has(documentKey(c)));
};

// Each footnote points to one passage, so only the cited passages are sources, in footnote order.
export const citedExcerpts = (
  chunks: Chunk[],
  citations: Citation[],
  known: (chunkId: string) => Chunk | undefined = () => undefined,
  strict = false,
): Chunk[] => {
  if (citations.length === 0) return strict ? [] : chunks;
  const byId = new Map(chunks.map((c) => [c.chunkId, c]));
  const ids = [...citations]
    .sort((a, b) => a.index - b.index)
    .map((c) => c.chunkId)
    .filter((id, i, all) => all.indexOf(id) === i);
  return ids.flatMap((id) => {
    const chunk = byId.get(id) ?? known(id);
    return chunk ? [chunk] : [];
  });
};

interface ExtraTool {
  spec: ToolSpec;
  port: ToolPort;
  citable: boolean;
}

const openExtraTools = async (
  ctx: InvocationContext,
  config: AgentLoopRuntimeConfig,
): Promise<ExtraTool[]> => {
  const refs = (config.tools ?? []).filter(
    (r) => !r.startsWith('rag@') && !isSourceFactsRef(r) && !isServiceFactsRef(r),
  );
  const tools: ExtraTool[] = [];
  for (const ref of refs) {
    const at = ref.lastIndexOf('@');
    const port = await ctx.use<ToolPort>(
      'tools',
      toolRef(ref.slice(0, at), ref.slice(at + 1), config.model.tenant ?? ctx.tenant),
    );
    const definition = port.definition();
    if (
      isBuiltinTool(definition.name) ||
      definition.name === useSkillTool.name ||
      definition.name === sourceFactsTool.name ||
      definition.name === serviceFactsTool.name
    )
      throw new Error(`tool ${ref} collides with the built-in tool ${definition.name}`);
    tools.push({
      port,
      citable: definition.origin === 'builtin' || definition.citable === true,
      spec: {
        name: definition.name,
        description: definition.description,
        parameters: definition.input,
      },
    });
  }
  return tools;
};

interface ToolCallResult {
  name: string;
  callId: string;
  content: string;
}

const gateRelevant = (results: ToolCallResult[]) =>
  results.some(
    (r) =>
      r.name === 'read_chunks' || r.name === 'rerank_results' || r.name === 'generate_response',
  );

const cardCaches = new WeakMap<AgentLoopOptions, ReturnType<typeof cardFactsCache>>();

const cardCacheFor = (options: AgentLoopOptions) => {
  const found = cardCaches.get(options) ?? cardFactsCache(options.now ?? (() => new Date()));
  cardCaches.set(options, found);
  return found;
};

const withGateHint = (results: ToolCallResult[], hint: string) =>
  results.map((r) =>
    r.name === 'generate_response' ? { ...r, content: `${r.content}\n\n${hint}` } : r,
  );

export const threadEvidenceTitle = 'Earlier answer in this conversation, not a source document';

const threadEvidence = (history: ConversationTurn[]): Evidence[] =>
  history.flatMap((turn, i) =>
    turn.role === 'assistant'
      ? [
          {
            id: `turn-${i + 1}`,
            title: threadEvidenceTitle,
            text: turn.text,
            markers: [],
          },
        ]
      : [],
  );

const statesOwnGap = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .some((p) => p !== '' && soundsLikeRefusal(p));

const latestGaps = (workspace: Workspace) =>
  [
    ...new Set(
      [...workspace.sufficiencyDecisions, ...workspace.responseValidations]
        .filter((d) => d.status !== 'sufficient')
        .flatMap((d) => d.missingInfo),
    ),
  ].slice(-5);

const heldUntilChecked = async function* (events: AsyncIterable<Emitted>) {
  for await (const event of events) {
    if (event.type === 'kernel.part.delta') continue;
    if (event.type === 'kernel.result') {
      const parts = Array.isArray(event.data) ? (event.data as Part[]) : [];
      const answer = parts.find((p) => p.mime === 'text/plain' && p.body.kind === 'text');
      const text = answer?.body.kind === 'text' ? answer.body.text : '';
      if (!blank(text)) yield { type: 'kernel.part.delta', data: { text } };
    }
    yield event;
  }
};

export const createAgentLoop = (options: AgentLoopOptions): Strategy<AgentLoopRuntimeConfig> => ({
  id: 'agent-loop',
  version: '1',
  requires: { kernel: 1, ports: ['model', 'tools'], features: [] },

  run: async function* agentLoopRun(
    ctx: InvocationContext,
    input: Input,
    raw: AgentLoopRuntimeConfig,
    held = false,
  ): AsyncGenerator<Emitted> {
    if (!held && raw.strategy?.verification === 'final') {
      yield* heldUntilChecked(agentLoopRun(ctx, input, raw, true));
      return;
    }
    const runStarted = Date.now();
    const config = agentLoopRuntimeConfig.parse(raw);
    const settings = config.strategy;
    const vocabulary = settings.vocabulary ?? options.defaultVocabulary;
    const citeBy = settings.citeBy ?? 'document';
    const strict = settings.strictAnswers === true;
    const ablated = new Set(settings.ablate ?? []);
    const { query, history } = readInput(input);
    const plan = planOfTurn(ctx);
    const planStop = settings.stopRule === 'plan-covered' && plan !== undefined;
    const workspace = new Workspace({
      searches: settings.budget?.searches ?? 4,
      reads: settings.budget?.reads ?? 6,
      readChars: settings.budget?.readChars ?? 12000,
      ...(settings.budget?.chunksPerRead === undefined
        ? {}
        : { chunksPerRead: settings.budget.chunksPerRead }),
    });
    workspace.queryIntent = inferQueryIntent(query, history, vocabulary);
    workspace.attached = attachedChunks(input);
    const retrievalRequest = readRetrievalRequest(input);
    const activeFilters = activeFiltersOf(retrievalRequest);
    const opened = await options.retrieval(ctx, config, retrievalRequest);
    // Read fresh on every run, never from the card cache: the files change between turns (#1528).
    let sourcesError: string | undefined;
    const runSources = opened?.runSources
      ? await opened.runSources(ctx.signal).catch((error: unknown) => {
          if (ctx.signal.aborted) throw error;
          sourcesError = error instanceof Error ? error.message : String(error);
          return undefined;
        })
      : undefined;
    const searchable = opened && runSources ? withFileNames(opened, runSources) : opened;
    workspace.sourceIds = (runSources ?? []).map((s) => s.id);
    const recorded = withoutFileNames(runSources);
    const followUp =
      settings.followUpSources && searchable
        ? await seedFollowUp(workspace, input.data, searchable, ctx.signal, citeBy === 'excerpt')
        : undefined;
    if (followUp?.chunkIds.length)
      yield { type: 'x.follow-up.sources', audience: 'audit', data: { chunks: followUp.chunkIds } };
    // The card then names no files and search takes no sources: the audit log says why.
    if (sourcesError)
      yield { type: 'x.sources.error', audience: 'audit', data: { error: sourcesError } };
    const retrieval = searchable ?? withoutDataset;
    let turnRetrieval = retrieval;
    const ledger = settings.context === 'ledger' ? new ContextLedger() : undefined;
    const extra = await openExtraTools(ctx, config);
    const clock = options.now ?? (() => new Date());
    const startedAt = clock().getTime();
    const seconds = settings.budget?.seconds;
    const runStop = new AbortController();
    let runTimer: ReturnType<typeof setTimeout> | undefined;
    const armRunStop = () => {
      if (seconds === undefined || runStop.signal.aborted) return;
      clearTimeout(runTimer);
      const endsAt = startedAt + seconds * 1000;
      runTimer = setTimeout(() => runStop.abort(), Math.max(0, endsAt - clock().getTime()));
      runTimer.unref?.();
    };
    armRunStop();
    const stoppedAtBudget = () => runStop.signal.aborted && !ctx.signal.aborted;
    const runSignal = seconds === undefined ? undefined : runStop.signal;
    const session = new ModelSession(ctx, config.model, runSignal);
    const synthesisSession = sessionFor(ctx, config.model, 'synthesis', session, runSignal);
    const judgeSession = sessionFor(ctx, config.model, 'judge', session, runSignal);
    const verifierSession = config.model.roles?.verifier
      ? sessionFor(ctx, config.model, 'verifier', session, runSignal)
      : judgeSession;
    const finalCheck = settings.verification === 'final';
    const maxIterations = settings.maxIterations ?? 10;
    const toolRounds = Math.max(1, maxIterations - 1);
    const secondsLeft = () =>
      seconds === undefined
        ? undefined
        : Math.max(0, seconds - Math.floor((clock().getTime() - startedAt) / 1000));
    const reserved = settings.budget?.answerSeconds;
    const timedFinish = seconds !== undefined && reserved !== undefined;
    const answerSeconds = seconds === undefined ? 0 : Math.min(reserved ?? 0, seconds);
    const loopSecondsLeft = () => {
      const left = secondsLeft();
      return left === undefined ? undefined : Math.max(0, left - answerSeconds);
    };
    const outOfTime = () => loopSecondsLeft() === 0;
    const loopStop = new AbortController();
    let loopTimer: ReturnType<typeof setTimeout> | undefined;
    const armLoopStop = () => {
      if (seconds === undefined || loopStop.signal.aborted) return;
      clearTimeout(loopTimer);
      const endsAt = startedAt + (seconds - answerSeconds) * 1000;
      loopTimer = setTimeout(() => loopStop.abort(), Math.max(0, endsAt - clock().getTime()));
    };
    const stoppedForTime = () => loopStop.signal.aborted && !ctx.signal.aborted;
    const loopSession =
      seconds === undefined ? session : new ModelSession(ctx, config.model, loopStop.signal);
    const loopJudge =
      seconds === undefined
        ? judgeSession
        : sessionFor(ctx, config.model, 'judge', loopSession, loopStop.signal);
    const caps = outputCapsOf(settings);
    const effort = settings.effort;
    const continueCut = settings.continueCutAnswers === true;
    const cutAt = new Map<string, number>();
    const markCut = (text: string, cap: number) => {
      workspace.cutAnswers.push(text);
      cutAt.set(text, cap);
    };
    const language = questionLanguage(
      query,
      Array.isArray(config.languages) ? config.languages[0] : undefined,
    );
    const noAnswerIn = (lang: AnswerLanguage) => {
      const own = settings.noAnswerText;
      const ownLanguage = own === undefined ? undefined : markedLanguage(own);
      return ownLanguage === undefined || (ownLanguage === 'en') === (lang === 'en')
        ? own
        : undefined;
    };
    const temperature = settings.temperature ?? 0.1;
    const skills = config.skills ?? [];
    const sourceFactsOn = Boolean(
      searchable?.sourceFacts && (config.tools ?? []).some(isSourceFactsRef),
    );
    const serviceFactsLookup = options.serviceFacts;
    const serviceFactsOn = Boolean(
      serviceFactsLookup && (config.tools ?? []).some(isServiceFactsRef),
    );
    const toolSpecs = [
      ...(searchable
        ? agentToolsFor(citeBy, { around: Boolean(searchable.readParts) }).filter(
            (t) => t.name !== 'rerank_results' || searchable.reranks,
          )
        : []),
      ...(sourceFactsOn ? [sourceFactsTool] : []),
      ...(serviceFactsOn ? [serviceFactsTool] : []),
      ...(skills.length ? [useSkillTool] : []),
      ...extra.map((t) => t.spec),
    ];
    const searchSettings = {
      titleOverlapWeight:
        settings.search?.titleOverlapWeight ?? defaultSearchSettings.titleOverlapWeight,
      strategyQuota: settings.search?.strategyQuota ?? defaultSearchSettings.strategyQuota,
      autoReadTopK: settings.search?.autoReadTopK ?? defaultSearchSettings.autoReadTopK,
      displayLimit: settings.search?.displayLimit ?? defaultSearchSettings.displayLimit,
      showSnippets: settings.search?.snippets ?? defaultSearchSettings.showSnippets,
    };
    const cardFacts = searchable
      ? await cardCacheFor(options)(
          JSON.stringify([
            ctx.tenant,
            ctx.principal,
            ctx.capability.id,
            ctx.capability.version,
            config['knowledge'] ?? null,
            retrievalRequest.overrides?.['retrieve-filter-by'] ?? null,
          ]),
          () => collectCardFacts(searchable, ctx.signal),
        )
      : { sources: [], filterFields: [], complete: true };
    const card = {
      ...cardFacts,
      name: ctx.capability.title,
      ...(ctx.capability.description ? { purpose: ctx.capability.description } : {}),
      searchable: Boolean(searchable),
      languages: Array.isArray(config.languages) ? (config.languages as string[]) : [],
      filtered: activeFilters.length > 0,
      today: clock(),
      ...(runSources ? { runSources } : {}),
    };
    const serviceCard = serviceCardText(card);
    const initialMessages: ChatMessage[] = [
      {
        role: 'system',
        content:
          `${serviceCard}\n\n` +
          composeSystemPrompt(
            searchable
              ? searchPromptSectionsFor(toolSpecs.map((t) => t.name))
              : toolsOnlyPromptSections,
            settings.promptSections,
            settings.instructions ? baseInstructions(settings.instructions) : undefined,
          ) +
          skillCatalog(skills) +
          (activeFilters.length ? `\n\n${activeFiltersInstruction(activeFilters)}` : '') +
          attachedNote(workspace.attached, Boolean(searchable), input) +
          (followUp ? `\n\n${followUp.note}` : '') +
          (plan ? `\n\n${planNote(plan)}` : '') +
          `\n\n${untrustedDataNote(config.languages)}`,
      },
      ...history.map((h) => ({ role: h.role, content: h.text })),
      { role: 'user', content: query },
    ];
    let messages = [...initialMessages];
    const extraSources: SourceRecord[] = [];
    const figures: Figure[] = [];
    const toolEvidence: Evidence[] = [];
    const toolSources: SourceRecord[] = [];
    const isExcerpt = (n: number) => workspace.citationIndex.has(n);
    // A plain [n] stands for a tool only in an answer the model wrote itself with no excerpt read,
    // where it cannot name a document (#758); a written answer numbers excerpts alone.
    // `written`: the raw answer is generate_response's, before its markers were normalised.
    const toolMarked = (text: string, written: boolean) =>
      written || workspace.readChunkIds().size > 0 || workspace.attached.length > 0
        ? text
        : plainToolMarkers(text, toolSources.length, isExcerpt);
    const citesToolSource = (text: string) =>
      citesTools(toolMarked(normaliseCitationMarkers(text, isExcerpt), false), toolSources.length);
    const lookups: SourceRecord[] = [];
    const toolRun = crypto.randomUUID().slice(0, 8);
    let toolCalled = false;
    const evaluator: Evaluator = async (system, user, schema) =>
      (
        await judged(
          (request) => loopJudge.chat(request),
          {
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            ...(schema ? { jsonSchema: schema } : {}),
            temperature: settings.evaluatorTemperature ?? 0,
          },
          caps.judge,
        )
      ).content;

    let smallTalk: Promise<boolean> | undefined;
    const isSmallTalk = (text: string) =>
      // The question is data, so it cannot answer the check.
      (smallTalk ??= evaluator(smallTalkCheck, untrustedData('user-message', text)).then(
        (verdict) => /^\s*SMALL_TALK\b/i.test(verdict),
        () => false,
      ));

    const environment = (push: (text: string) => void, onStream: () => void): ToolEnvironment => ({
      workspace,
      retrieval: turnRetrieval,
      query,
      history,
      signal: ctx.signal,
      // The untrusted-data note comes last, as in the agent's prompt.
      systemPrompt:
        systemPromptWithDate(clock()) +
        `\n\n${serviceCardText(card, true)}` +
        (settings.instructionsInAnswer && settings.instructions
          ? `\n\n${answerInstructionsLead}\n\n${baseInstructions(settings.instructions)}`
          : '') +
        `\n\n${untrustedDataNote(config.languages)}`,
      search: searchSettings,
      ...(vocabulary ? { vocabulary } : {}),
      toolSources,
      synthesize: async (system, user, writesAnswer = false, maxTokens) => {
        const shown =
          citeBy === 'excerpt' ? sentenceIdFilter(push) : { push, end: () => undefined };
        const write = (request: ChatRequest, onDelta?: (text: string) => void) =>
          synthesisSession.chat(request, onDelta);
        const cap = Math.max(caps.writer, maxTokens ?? 0);
        const request: ChatRequest = {
          purpose: 'answer',
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          temperature: settings.synthesisTemperature ?? 0.1,
          maxTokens: cap,
        };
        const streamed = (text: string) => {
          onStream();
          shown.push(text);
        };
        const written =
          writesAnswer && continueCut
            ? await continuedOnce(write, request, streamed)
            : await write(request, streamed);
        shown.end();
        if (writesAnswer && written.finishReason === 'length') markCut(written.content, cap);
        const refused = refusalOf(written);
        refusal ??= refused;
        return refused ? undefined : written.content;
      },
      ...(settings.generationPrompt ? { generationPrompt: settings.generationPrompt } : {}),
      ...(settings.citeBy ? { citeBy: settings.citeBy } : {}),
      ...(ledger ? { dedupeReads: true } : {}),
    });

    const gapEnvironment = (env: ToolEnvironment): ToolEnvironment =>
      settings.gapCitations === 'judge'
        ? {
            ...env,
            synthesize: async (system, user) => {
              const reply = await judgeSession.chat({
                messages: [
                  { role: 'system', content: system },
                  { role: 'user', content: user },
                ],
                temperature: settings.evaluatorTemperature ?? 0,
                maxTokens: caps.writer,
              });
              return refusalOf(reply) || reply.finishReason === 'length'
                ? undefined
                : reply.content;
            },
          }
        : env;

    let answer: string | undefined;
    let clarification: ClarificationRequest | undefined;
    let fallbackMessages: ChatMessage[] = initialMessages;
    let phase: 'default' | 'finalize' = 'default';
    let finalized = false;
    let refusal: Refusal | undefined;
    let iteration = 0;
    let lastIteration = 0;
    let readNudges = 0;
    let exitNudges = 0;
    let planNudges = 0;
    let draftRepairs = 0;
    let writeFailed = false;
    let writeError: string | undefined;
    const reactStarted = Date.now();
    const budgetNote = () => {
      const b = workspace.budget();
      return remainingBudgetNote([
        ['rounds', Math.max(0, toolRounds - iteration - 1), toolRounds],
        ...(searchable
          ? ([
              ['searches', b.searchesRemaining, b.maxSearches],
              ['reads', b.readsRemaining, b.maxReads],
              ['characters', b.readCharsRemaining, b.maxReadChars],
            ] as const)
          : []),
        ...(seconds === undefined
          ? []
          : ([['seconds', loopSecondsLeft() ?? 0, seconds - answerSeconds]] as const)),
      ]);
    };
    const readTexts = () =>
      [...workspace.readChunkIds()].flatMap((id) => {
        const c = workspace.chunks.get(id);
        return c ? [`${c.title ?? ''}\n${c.content}`] : [];
      });
    const planWaits = () => {
      if (!planStop || planNudges >= maxPlanNudges || iteration >= toolRounds - 1) return [];
      if (workspace.budget().searchExhausted) return [];
      return uncoveredQuestions(plan?.questions ?? [], readTexts());
    };
    const judgesOff = () => {
      const b = workspace.budget();
      return (
        iteration >= toolRounds - 1 ||
        loopSecondsLeft() === 0 ||
        (b.searchExhausted && (b.readsExhausted || b.readCharsExhausted))
      );
    };

    // The read check of the chunks read in one turn runs alongside the model's next turn (#984).
    let readCheck:
      { chunkIds: string[]; roundsLeft: number; signal: Promise<ReadSignal> } | undefined;
    let rangeHint: ReturnType<typeof rangeReadSuggestion>;
    const startReadCheck = () => {
      const pending = workspace.drainPendingEval();
      if (!pending.length) return;
      const signal = evaluateRead({
        query,
        intent: workspace.queryIntent ?? inferQueryIntent(query, history, vocabulary),
        plan: workspace.evidencePlan,
        openClaims: workspace.readEvaluations.length
          ? workspace.openGaps
          : (workspace.evidencePlan?.requiredClaims ?? []),
        chunks: pending,
        llm: evaluator,
        signal: ctx.signal,
      });
      // A run that ends while the check runs (cancelled, failed) leaves no unhandled rejection.
      signal.catch(() => undefined);
      const roundsLeft = toolRounds - iteration - 1;
      readCheck = { chunkIds: pending.map((c) => c.chunkId), roundsLeft, signal };
    };
    const applyReadCheck = async (): Promise<Emitted | undefined> => {
      const check = readCheck;
      if (!check) return undefined;
      readCheck = undefined;
      const signal = await check.signal;
      recordReadEvaluation(workspace, { ...signal, chunkIds: check.chunkIds });
      workspace.shadowDecisions.push(
        aggregateReadSignals(workspace, { roundsLeft: check.roundsLeft }),
      );
      // Taken now, while the last read is still the one the check looked at.
      const suggestion =
        signal.status === 'gap-remaining' ||
        signal.status === 'unclear' ||
        signal.status === 'conflicting'
          ? rangeReadSuggestion(workspace)
          : undefined;
      rangeHint = suggestion;
      return {
        type: 'kernel.notice',
        data: { stage: 'read-signal', status: signal.status, degraded: signal.degraded },
      };
    };

    for (; iteration < toolRounds && !finalized; iteration += 1) {
      if (ctx.signal.aborted) throw new Error('cancelled');
      if (outOfTime()) {
        yield {
          type: 'kernel.notice',
          data: { stage: 'time-budget', reason: 'loop', seconds, answerSeconds, iteration },
        };
        break;
      }
      armLoopStop();
      const tools =
        phase === 'finalize'
          ? agentToolsFor(citeBy).filter((t) => t.name === 'generate_response')
          : toolSpecs;
      lastIteration = iteration;
      yield {
        type: 'kernel.notice',
        data: { event: 'agent/iteration-started', iteration, 'max-iterations': maxIterations },
      };
      const turnRequest: ChatRequest = {
        purpose: 'answer',
        messages: [...messages],
        tools,
        temperature,
        maxTokens: caps.agent + (effort ? thinkingReserve[effort] : 0),
        ...(effort ? { reasoning: effort } : {}),
      };
      let turn: ChatResult;
      try {
        turn = continueCut
          ? await continuedOnce((request) => loopSession.chat(request), turnRequest)
          : await loopSession.chat(turnRequest);
      } catch (error) {
        if (!stoppedForTime()) throw error;
        yield {
          type: 'kernel.notice',
          data: {
            stage: 'time-budget',
            reason: 'loop',
            seconds,
            answerSeconds,
            iteration,
            stopped: 'model-call',
          },
        };
        break;
      }
      if (turn.finishReason === 'length' && turn.toolCalls.length === 0)
        markCut(turn.content, turnRequest.maxTokens ?? caps.agent);
      const assistant: ChatMessage = {
        role: 'assistant',
        content: turn.content,
        ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}),
        ...(turn.continuation === undefined ? {} : { continuation: turn.continuation }),
      };

      // A refusal is not asked again: the same messages get the same refusal.
      refusal ??= refusalOf(turn);
      if (refusal) {
        yield refusedNotice(refusal, iteration);
        break;
      }

      if (
        turn.toolCalls.length === 0 ||
        !(turn.finishReason === 'tool_calls' || turn.finishReason === 'stop')
      ) {
        // An answer before any search comes from the model's own knowledge.
        const cutOff = turn.toolCalls.length > 0;
        const guard =
          Boolean(settings.noToolCallRetry) &&
          Boolean(searchable) &&
          workspace.searches.length === 0 &&
          !citesToolSource(turn.content) &&
          !workspace.sourceFactsRead &&
          !workspace.serviceFactsRead &&
          (cutOff || !(await isSmallTalk(query)));
        if (guard && workspace.noToolCallRetries < 2 && !outOfTime()) {
          workspace.noToolCallRetries += 1;
          messages = cutOff
            ? [...messages, { role: 'system', content: cutOffToolCallNudge }]
            : [...messages, assistant, { role: 'system', content: noToolCallNudge }];
          continue;
        }
        const declinedUnsearched =
          !cutOff &&
          Boolean(settings.exitGuards) &&
          Boolean(searchable) &&
          declinesBeforeSearch(workspace, turn.content, settings.noAnswerText) &&
          !(await isSmallTalk(query));
        const announced =
          !cutOff &&
          Boolean(settings.exitGuards) &&
          !declinedUnsearched &&
          announcesNextStep(
            turn.content,
            toolSpecs.map((t) => t.name),
          );
        const namedUnseen =
          !cutOff &&
          Boolean(settings.exitGuards) &&
          !declinedUnsearched &&
          !announced &&
          soundsLikeRefusal(turn.content) &&
          namesUnseenDocument(workspace, turn.content);
        if (
          ((declinedUnsearched && !guard) || announced) &&
          exitNudges < 2 &&
          iteration < toolRounds - 1 &&
          !outOfTime()
        ) {
          exitNudges += 1;
          messages = [
            ...messages,
            assistant,
            { role: 'system', content: announced ? actNowNudge : searchBeforeDeclineNudge },
          ];
          continue;
        }
        if (announced && (workspace.searches.length > 0 || toolSources.length > 0)) {
          fallbackMessages = messages;
          break;
        }
        const planOpen =
          cutOff || guard || declinedUnsearched || announced || outOfTime() ? [] : planWaits();
        if (planOpen.length) {
          planNudges += 1;
          messages = [
            ...messages,
            assistant,
            { role: 'system', content: planNudge(planOpen, plan?.questions ?? []) },
          ];
          continue;
        }
        if (
          !cutOff &&
          readNudges < 2 &&
          iteration < toolRounds - 1 &&
          !outOfTime() &&
          answersFromSnippets(workspace, turn.content, citesToolSource(turn.content))
        ) {
          readNudges += 1;
          messages = [...messages, assistant, { role: 'system', content: readBeforeAnswerNudge }];
          continue;
        }
        const unreadUsed = cutOff ? [] : unreadTitlesUsed(workspace, turn.content);
        if (
          unreadUsed.length &&
          readNudges < 2 &&
          iteration < toolRounds - 1 &&
          !outOfTime() &&
          !workspace.budget().readsExhausted
        ) {
          readNudges += 1;
          messages = [
            ...messages,
            assistant,
            { role: 'system', content: readUnreadHitsNudge(unreadUsed) },
          ];
          continue;
        }
        if (
          !cutOff &&
          settings.readBeforeDecline &&
          readNudges < 2 &&
          iteration < toolRounds - 1 &&
          !outOfTime() &&
          declinesUnread(workspace, turn.content, settings.noAnswerText)
        ) {
          readNudges += 1;
          messages = [...messages, assistant, { role: 'system', content: readBeforeDeclineNudge }];
          continue;
        }
        // An answer right after a read waits for its check, so a gap's range-read hint still comes.
        if (!cutOff && readCheck && iteration < toolRounds - 1) {
          const checkedPlain = await applyReadCheck();
          if (checkedPlain) yield checkedPlain;
          const suggested = rangeHint;
          rangeHint = undefined;
          const rangeRead = workspace.reads.some(
            (r) => r.mode === 'doc-range' && r.document === suggested?.document,
          );
          if (suggested && !rangeRead && !outOfTime()) {
            const content = rangeReadHintText(suggested).trim();
            messages = [...messages, assistant, { role: 'system', content }];
            continue;
          }
        }
        answer =
          (guard && (history.length === 0 || searchScaffold.test(turn.content))) ||
          declinedUnsearched ||
          announced ||
          namedUnseen
            ? (noAnswerIn(language) ?? honestMisses[language])
            : turn.content;
        if (!blank(answer)) yield { type: 'kernel.part.delta', data: { text: answer } };
        // A retry keeps a citable tool result and its [T1] marker.
        fallbackMessages = toolSources.length ? messages : initialMessages;
        finalized = true;
        break;
      }

      if (!blank(turn.content))
        yield {
          type: 'kernel.notice',
          data: { event: 'agent/thinking', iteration, reasoning: recorded(turn.content) },
        };
      // Apply the previous turn's read check before this turn's tools and gates.
      const checkedFirst = await applyReadCheck();
      if (checkedFirst) yield checkedFirst;
      let results: ToolCallResult[] = [];
      const toolCalls: Record<string, unknown>[] = [];
      let generated = false;
      let drafted: string | undefined;
      let streamed = false;
      if (searchable)
        turnRetrieval = parallelRetrieval(
          { workspace, retrieval, ...(ledger ? { dedupeReads: true } : {}) },
          turn.toolCalls,
          ctx.signal,
        );
      for (const call of turn.toolCalls) {
        toolCalled = true;
        const args = parseArguments(call.arguments);
        yield {
          type: 'kernel.notice',
          data: {
            stage: 'tool',
            tool: call.name,
            iteration,
            event: 'tool/call',
            'tool-call': {
              tool: call.name,
              args: recorded(
                args.ok
                  ? call.name === 'search'
                    ? recordedSearchArgs(args.value, workspace.sourceIds)
                    : args.value
                  : call.arguments,
              ),
              iteration,
            },
          },
        };
        const started = Date.now();
        let content: string;
        let evidence = false;
        let returned: string | undefined;
        let pieces: string[] = [];
        let lookup: SourceRecord | undefined;
        if (!args.ok) content = `Error: ${args.error}`;
        else if (searchable && isBuiltinTool(call.name)) {
          const readsBefore = workspace.reads.length;
          const outcome: ToolOutcome = yield* withDeltas((push) =>
            runBuiltinTool(
              call.name as BuiltinToolName,
              environment(push, () => {
                streamed = true;
              }),
              args.value,
            ),
          );
          content = outcome.content;
          if (call.name === 'read_chunks')
            ledger?.record(
              call.id,
              workspace.reads.slice(readsBefore).flatMap((r) => r.returnedChunkIds),
              workspace,
            );
          if (outcome.planned)
            yield { type: 'kernel.notice', data: { kind: 'plan', ...recorded(outcome.planned) } };
          if (outcome.retrieved)
            yield {
              type: 'kernel.notice',
              data: { kind: 'retrieval', hits: outcome.retrieved, ...recorded(outcome.search) },
            };
          if (outcome.searchError)
            yield {
              type: 'x.search.error',
              audience: 'audit',
              data: { error: outcome.searchError },
            };
          if (outcome.read)
            yield { type: 'kernel.notice', data: { kind: 'read', ...outcome.read } };
          if (outcome.rerankFailed)
            yield { type: 'kernel.notice', data: { stage: 'rerank-failed' } };
          if (call.name === 'generate_response') {
            generated = true;
            drafted = outcome.generated;
            yield* contextNotice(outcome);
          }
        } else if (sourceFactsOn && call.name === sourceFactsTool.name) {
          const facts = await runSourceFacts(retrieval, args.value, ctx.signal);
          content = facts.content;
          evidence = facts.ok;
          returned = facts.text;
          pieces = facts.text === undefined ? [] : [facts.text];
          if (facts.ok) workspace.sourceFactsRead = true;
        } else if (serviceFactsLookup && serviceFactsOn && call.name === serviceFactsTool.name) {
          const facts = await runServiceFacts(ctx, serviceFactsLookup, {
            model: config.model.primary,
            languages: Array.isArray(config.languages) ? (config.languages as string[]) : [],
          });
          content = facts.content;
          evidence = facts.ok;
          returned = facts.text;
          pieces = facts.text === undefined ? [] : [facts.text];
          if (facts.ok) workspace.serviceFactsRead = true;
        } else if (skills.length && call.name === useSkillTool.name) {
          content = useSkill(skills, args.value, workspace.loadedSkills);
        } else {
          const tool = extra.find((t) => t.spec.name === call.name);
          if (!tool)
            content = `Unknown tool: ${call.name}. Available tools: ${toolSpecs.map((t) => t.name).join(', ')}`;
          else {
            const result = await tool.port.call(args.value);
            const fetched = result.parts.some((part) => part.meta?.untrusted === true);
            if (tool.citable && result.isError !== true) {
              const kept = result.parts.filter((part) => part.meta?.taskState !== true);
              returned = textOf({ ...result, parts: kept });
              pieces = kept.map((part) => textOf({ parts: [part] }));
            }
            content = fetched ? untrustedData(`tool:${call.name}`, textOf(result)) : textOf(result);
            for (const figure of result.figures ?? []) {
              if (figures.length >= maxFiguresPerAnswer) break;
              figures.push(figure);
              content = `${content}\n\n${figureNote(figures.length)}`;
            }
            evidence = true;
            const found = tool.citable ? (result.sources ?? []).filter(isLookup) : [];
            if (found[0]) {
              lookup = lookupRecord(found[0], language);
              yield {
                type: 'kernel.notice',
                data: {
                  event: 'tool/looked-up',
                  tool: call.name,
                  iteration,
                  label: lookupLabel(language, found[0].lookup.source),
                },
              };
            }
            for (const s of (result.sources ?? []).filter((s) => !claimsToolId(s) && !isLookup(s)))
              extraSources.push(plainSourceRecord(s));
          }
        }
        const cited =
          returned !== undefined && informative(pieces, args.ok ? args.value : {}, query)
            ? `\n\n${toolCiteNote(toolSources.length + 1)}`
            : '';
        if (cited) {
          const id = toolSourceId(toolRun, toolSources.length + 1);
          // A data tool's lookup is its tool source: what was looked up, its table and its credit (#758).
          const source = lookup
            ? { ...lookup, chunkId: id, document: id, tool: call.name }
            : toolSource(
                id,
                call.name,
                args.ok ? args.value : {},
                returned ?? '',
                language === 'en' ? 'en' : 'nb',
              );
          toolSources.push(source);
          if (lookup) lookups.push(source);
        } else if (lookup) lookups.push({ ...lookup, tool: call.name });
        results.push({ name: call.name, callId: call.id, content: `${content}${cited}` });
        if (finalCheck && evidence)
          toolEvidence.push({
            id: `tool-${toolEvidence.length + 1}`,
            title: call.name,
            text: content,
            markers: [],
          });
        toolCalls.push({
          tool: call.name,
          args: recorded(
            args.ok
              ? call.name === 'search'
                ? recordedSearchArgs(args.value, workspace.sourceIds)
                : args.value
              : call.arguments,
          ),
          'ok?': args.ok,
          'duration-ms': Date.now() - started,
          'result-summary': recorded(content).slice(0, 400),
        });
      }
      turnRetrieval = retrieval;
      yield {
        type: 'kernel.notice',
        data: { event: 'agent/turn-completed', iteration, 'tool-calls': toolCalls },
      };
      if (refusal) {
        yield refusedNotice(refusal, iteration);
        break;
      }

      const spent = finalCheck || judgesOff();
      if (!ablated.has('read-signal-eval') && !spent) startReadCheck();
      // An answer is judged on all its reads; the turn before the last has no judged turn after.
      const checkedNow =
        generated || iteration + 1 >= toolRounds - 1 ? await applyReadCheck() : undefined;
      if (checkedNow) yield checkedNow;
      const checked = Boolean(checkedFirst ?? checkedNow);
      // This turn's reads unchecked: no gates unless a check was applied, no sufficiency gate.
      const unchecked = readCheck !== undefined;
      const gatesWait = unchecked && !checked;

      const relevant = !gatesWait && (gateRelevant(results) || checked);
      const draft = blank(drafted) ? undefined : drafted;
      const citedDraft = draft !== undefined && Boolean(workspace.citationValidation?.grounded);
      const repairsCitedDraft = (d: SufficiencyDecision): SufficiencyDecision =>
        citedDraft && d.suggestedStrategy === 'ask-clarification'
          ? { ...d, suggestedStrategy: 're-search' }
          : d;
      const draftJudged =
        generated &&
        !spent &&
        (citedDraft ? draftRepairs === 0 : draft === undefined || ablated.has('grounding-gate'));
      // A verdict applied this turn was taken while the judges were on, so it still gates.
      const shadowRaw =
        relevant && (!spent || Boolean(checkedFirst)) ? shadowGateDecision(workspace) : undefined;
      const shadowCounted =
        shadowRaw &&
        (generated ||
          shadowRaw.status === 'sufficient' ||
          shadowRaw.suggestedStrategy === 're-search' ||
          shadowRaw.suggestedStrategy === 'ask-clarification')
          ? enforceSufficiencyLimit(workspace, shadowRaw)
          : undefined;
      const weakSufficient =
        shadowCounted?.status === 'sufficient' && !confidentReadSignalFinalize(workspace);
      const shadow =
        shadowCounted && !weakSufficient && !(citedDraft && shadowCounted.status !== 'sufficient')
          ? shadowCounted
          : undefined;
      const lastStatus = workspace.lastReadSignal?.status;
      const suggested = rangeHint;
      const rangeReadNow = workspace.reads.some(
        (r) => r.mode === 'doc-range' && r.document === suggested?.document,
      );
      if (checked && suggested && !rangeReadNow) {
        // On this turn's read, else its last result that is not a written answer.
        const hint = rangeReadHintText(suggested);
        const readAt = results.findIndex((r) => r.name === 'read_chunks');
        const other = results.map((r) => r.name !== 'generate_response').lastIndexOf(true);
        const index = readAt === -1 ? other : readAt;
        results = results.map((r, i) => (i === index ? { ...r, content: r.content + hint } : r));
      }
      rangeHint = undefined;

      const summary =
        relevant && !shadow && !spent ? buildEvidenceSummary(workspace, query) : undefined;
      const hasUnread = Boolean(
        summary && (summary['unread-chunk-ids'].length || summary['unread-range']),
      );
      const keepable =
        Boolean(summary) &&
        !unchecked &&
        !ablated.has('sufficiency-gate') &&
        (generated ? draftJudged : !hasUnread);
      let sufficiency: SufficiencyDecision | undefined = shadow;
      if (!sufficiency && keepable && summary) {
        const judged = await evaluateSufficiency(query, summary, evaluator, ctx.signal, draft);
        if (judged) {
          workspace.gateVerdicts.push(judged);
          const decision = enforceSufficiencyLimit(workspace, {
            ...(generated ? repairsCitedDraft(standsWhenUnsure(judged)) : judged),
            source: 'llm-sufficiency-gate',
          });
          if (generated || (decision.status === 'sufficient' && !hasUnread)) sufficiency = decision;
        }
      }
      const draftRead = generated && sufficiency !== undefined && sufficiency !== shadow;
      const grounding =
        generated && !finalCheck && !ablated.has('grounding-gate')
          ? groundingDecision(workspace)
          : undefined;
      const gated = grounding ?? sufficiency;
      const effective = gated && asksWithoutQuestion(gated);
      const hint = effective
        ? gateSystemHint(query, effective, summary ?? buildEvidenceSummary(workspace, query))
        : undefined;
      if (effective && effective.status !== 'sufficient' && generated && hint !== undefined)
        results = withGateHint(results, hint);
      if (effective)
        workspace.sufficiencyDecisions.push({
          ...effective,
          ...(hint === undefined ? {} : { message: hint }),
        });

      let validation: SufficiencyDecision | undefined;
      let validationHint: string | undefined;
      if (
        !ablated.has('response-validation') &&
        draftJudged &&
        !draftRead &&
        (!effective || effective.status === 'sufficient') &&
        shouldRunResponseValidation(workspace)
      ) {
        const s2 = buildEvidenceSummary(workspace, query);
        const judged = await evaluateSufficiency(query, s2, evaluator, ctx.signal, draft);
        if (judged) {
          validation = asksWithoutQuestion(
            enforceSufficiencyLimit(workspace, {
              ...repairsCitedDraft(standsWhenUnsure(judged)),
              source: 'response-validation',
            }),
          );
          validationHint = responseValidationHint(query, validation, s2);
          if (validation.status !== 'sufficient') results = withGateHint(results, validationHint);
          workspace.responseValidations.push({ ...validation, message: validationHint });
        }
      }

      const active = validation ?? effective;
      const activeHint = validationHint ?? hint;
      const overriddenReadStatus =
        active?.status === 'sufficient' &&
        lastStatus !== undefined &&
        lastStatus !== 'support-found'
          ? lastStatus
          : undefined;
      if (active)
        yield {
          type: 'kernel.notice',
          data: {
            stage: 'gate',
            source: active.source,
            status: active.status,
            strategy: active.suggestedStrategy,
            ...(active.degraded ? { degraded: true } : {}),
            ...(overriddenReadStatus ? { overriddenReadStatus } : {}),
          },
        };

      const remaining = budgetNote();
      const turnStart = messages.length;
      messages = [
        ...messages,
        assistant,
        ...results.map((r): ChatMessage => ({
          role: 'tool',
          toolCallId: r.callId,
          content: `${r.content}\n\n${remaining}`,
        })),
      ];
      const cleared = ledger?.clear(messages, turnStart);
      if (cleared) {
        messages = cleared.messages;
        yield {
          type: 'kernel.notice',
          data: {
            stage: 'context-cleared',
            iteration,
            results: cleared.results,
            'tokens-before': cleared.tokensBefore,
            'tokens-after': cleared.tokensAfter,
          },
        };
      }
      fallbackMessages = messages;
      const generatedResponse = draft;
      const needsRetry = draft === undefined || insufficientContextResponse(draft);
      if (generated) {
        writeFailed = draft === undefined;
        workspace.lastGenerateInsufficient =
          needsRetry || Boolean(active && active.status !== 'sufficient');
      }
      const rejected = generated && Boolean(active && active.status !== 'sufficient');
      if (rejected && citedDraft) draftRepairs += 1;
      if (rejected && streamed)
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', iteration } };

      const planOpen =
        (generated && !needsRetry) || active?.suggestedStrategy === 'finalize' ? planWaits() : [];
      if (active?.suggestedStrategy === 'ask-clarification') {
        clarification = clarificationRequest(active);
        answer = clarification.question;
        finalized = true;
      } else if (planOpen.length) {
        planNudges += 1;
        if (streamed && !rejected)
          yield { type: 'kernel.notice', data: { stage: 'answer-discarded', iteration } };
        messages = [
          ...messages,
          { role: 'system', content: planNudge(planOpen, plan?.questions ?? []) },
        ];
        phase = 'default';
      } else if (generated && !active && !needsRetry && !blank(generatedResponse)) {
        answer = generatedResponse;
        finalized = true;
      } else if (active?.suggestedStrategy === 'finalize' && !generated) {
        // The check of this turn's reads runs alongside the answer and is applied after the loop.
        const outcome: ToolOutcome = yield* withDeltas((push) =>
          runBuiltinTool(
            'generate_response',
            environment(push, () => undefined),
            { query },
          ),
        );
        yield* contextNotice(outcome);
        if (strict) yield { type: 'kernel.notice', data: { stage: 'answer-written', iteration } };
        if (refusal) {
          yield refusedNotice(refusal, iteration);
          break;
        }
        writeFailed = blank(outcome.generated);
        if (writeFailed) writeError = outcome.content;
        else answer = outcome.generated;
        finalized = true;
      } else if (active?.status === 'sufficient' && generated && !needsRetry) {
        answer = generatedResponse ?? '';
        finalized = true;
      } else if (
        active &&
        active.status !== 'sufficient' &&
        active.suggestedStrategy === 'finalize' &&
        generated &&
        !blank(generatedResponse)
      ) {
        answer = generatedResponse;
        finalized = true;
      } else if (active) {
        phase =
          active.suggestedStrategy === 'finalize' && (active.status === 'sufficient' || !generated)
            ? 'finalize'
            : 'default';
        messages = [...messages, { role: 'system', content: activeHint ?? '' }];
      } else phase = 'default';
    }

    // A check still running when the loop ends is applied, so the run's trace has its verdict.
    const lastCheck = await applyReadCheck();
    if (lastCheck) yield lastCheck;
    clearTimeout(loopTimer);
    armRunStop();
    const finalizeStarted = Date.now();
    const skippedForTime: string[] = [];
    const timeUp = (step: string) => {
      if (!timedFinish || secondsLeft() !== 0) return false;
      skippedForTime.push(step);
      return true;
    };
    if (!clarification && blank(answer)) {
      const stored = workspace.lastGeneratedResponse?.trim()
        ? workspace.lastGeneratedResponse
        : undefined;
      const cited = Boolean(stored && workspace.citationValidation?.grounded);
      const usable =
        stored && !writeFailed && (cited || !workspace.lastGenerateInsufficient)
          ? stored
          : undefined;
      if (usable) answer = usable;
      else if (refusal) {
        answer = modelRefusals[language];
        yield { type: 'kernel.part.delta', data: { text: answer } };
      } else {
        yield {
          type: 'kernel.notice',
          data: {
            stage: finalized ? 'recovered-empty' : 'exhausted',
            iterations: iteration,
            ...(writeError ? { error: writeError } : {}),
          },
        };
        const gaps = answerTurnGaps(latestGaps(workspace));
        try {
          const fallback = yield* withDeltas((push) =>
            (continueCut ? continuedOnce : plainWrite)(
              (request, onDelta) => session.chat(request, onDelta),
              {
                purpose: 'answer',
                messages: [
                  ...withLoadedSkills(fallbackMessages, workspace.loadedSkills),
                  ...(gaps ? [{ role: 'system' as const, content: gaps }] : []),
                  { role: 'system', content: exhaustionNudge },
                ],
                temperature,
                ...(strict || continueCut ? { maxTokens: caps.writer } : {}),
              },
              push,
            ),
          );
          if (strict)
            yield {
              type: 'kernel.notice',
              data: { stage: 'answer-written', iteration: lastIteration },
            };
          if (fallback.finishReason === 'length') markCut(fallback.content, caps.writer);
          refusal = refusalOf(fallback);
          if (refusal) {
            yield refusedNotice(refusal, iteration);
            answer = modelRefusals[language];
            yield { type: 'kernel.part.delta', data: { text: answer } };
          } else answer = blank(fallback.content) ? exhaustionDefaults[language] : fallback.content;
        } catch (error) {
          if (stoppedAtBudget()) {
            skippedForTime.push('answer');
            answer = stored && !writeFailed ? stored : exhaustionDefaults[language];
            yield {
              type: 'kernel.notice',
              data: { stage: 'answer-discarded', reason: 'time-budget' },
            };
            yield { type: 'kernel.part.delta', data: { text: answer } };
          } else {
            if (!stored || writeFailed || ctx.signal.aborted) throw error;
            yield {
              type: 'kernel.notice',
              data: {
                stage: 'answer-discarded',
                reason: 'write-failed',
                error: error instanceof Error ? error.message : String(error),
              },
            };
            yield { type: 'kernel.part.delta', data: { text: stored } };
            answer = stored;
          }
        }
      }
    }

    if (settings.exitGuards && !clarification && answer !== undefined && !blank(answer)) {
      const miss = noAnswerIn(language) ?? honestMisses[language];
      const unsearched =
        Boolean(searchable) &&
        declinesBeforeSearch(workspace, answer, settings.noAnswerText) &&
        !(await isSmallTalk(query));
      const unseen = soundsLikeRefusal(answer) && namesUnseenDocument(workspace, answer);
      if (answer !== miss && (unsearched || unseen)) {
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'exit-guard' } };
        yield { type: 'kernel.part.delta', data: { text: miss } };
        answer = miss;
      }
    }

    if (!clarification && answer !== undefined)
      answer = dropUnknownToolMarkers(
        toolMarked(
          normaliseCitationMarkers(answer, isExcerpt),
          answer === workspace.lastGeneratedResponse,
        ),
        toolSources.length,
      );

    let deadMarkers = 0;
    if (strict && !clarification && answer !== undefined) {
      const footnotes = dropFootnoteMarks(answer);
      if (footnotes.dropped) {
        if (workspace.quotedText === answer) workspace.quotedText = footnotes.text;
        if (workspace.lastGeneratedResponse === answer)
          workspace.lastGeneratedResponse = footnotes.text;
        deadMarkers = footnotes.dropped;
        answer = footnotes.text;
        yield {
          type: 'kernel.notice',
          data: { stage: 'answer-discarded', reason: 'dead-markers', count: deadMarkers },
        };
        yield { type: 'kernel.part.delta', data: { text: answer } };
      }
    }

    if (
      !clarification &&
      answer !== undefined &&
      parseCitations(answer, workspace.citationIndex).length === 0
    ) {
      const marked = chunkIdsToMarkers(answer, [...workspace.chunks.values()], citeBy, (id) =>
        workspace.numberExcerpt(id),
      );
      if (marked) {
        workspace.citationIndex = marked.index;
        workspace.citationQuotes = new Map();
        workspace.sentenceIds = { located: 0, missed: 0 };
        workspace.sourceOrder = marked.chunks;
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'chunk-ids' } };
        yield { type: 'kernel.part.delta', data: { text: marked.text } };
        answer = marked.text;
      }
    }

    if (
      citeBy === 'excerpt' &&
      !clarification &&
      answer !== undefined &&
      answer !== workspace.lastGeneratedResponse
    ) {
      const own = resolveReadNumbers(answer, workspace);
      if (own) {
        if (own.text !== answer) {
          yield {
            type: 'kernel.notice',
            data: { stage: 'answer-discarded', reason: 'renumbered' },
          };
          yield { type: 'kernel.part.delta', data: { text: own.text } };
        }
        answer = own.text;
      }
    }

    if (
      !clarification &&
      answer !== undefined &&
      !(refusal && answer === modelRefusals[language])
    ) {
      const settlement: ReturnType<typeof settleCitations> = citesTools(answer, toolSources.length)
        ? { action: 'keep', reason: 'tool-cited' }
        : settleCitations(answer, workspace, {
            noAnswerText: settings.noAnswerText,
            declines: finalCheck,
          });
      let settled: string | undefined;
      let settleError: string | undefined;
      let uncited = 0;
      if (settlement.action === 'carry-through') settled = workspace.lastGeneratedResponse;
      else if (settlement.action === 'decline') settled = settlement.text;
      else if (settlement.action === 'backfill' && !timeUp('citations')) {
        try {
          settled = await backfillCitations(
            environment(
              () => undefined,
              () => undefined,
            ),
            settlement.readFirst,
            settlement.fresh,
            answer,
          );
        } catch (error) {
          if (ctx.signal.aborted) throw error;
          if (stoppedAtBudget()) skippedForTime.push('citations');
          else settleError = error instanceof Error ? error.message : String(error);
        }
      }
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'citations',
          action: settlement.action,
          ...(settleError === undefined ? {} : { error: settleError }),
          ...(settlement.action === 'keep' ? { reason: settlement.reason } : {}),
          ...(settlement.action === 'backfill' ? { adopted: settled !== undefined } : {}),
          ...(settlement.refusal === undefined ? {} : { refusal: settlement.refusal }),
        },
      };
      let resent = false;
      let gapsFilled: number | undefined;
      let gapsError: string | undefined;
      if (settled !== undefined && settled !== answer) {
        const reason = settlement.action === 'decline' ? 'beyond-decline' : 'uncited';
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason } };
        yield { type: 'kernel.part.delta', data: { text: settled } };
        answer = settled;
        resent = true;
      }
      // Only cited excerpts are published, so each factual block needs its own [N] (#1051).
      if (
        citeBy === 'excerpt' &&
        validateCitations(answer, workspace.citationIndex).grounded &&
        !timeUp('citation-gaps')
      ) {
        const filled = await citeGaps(
          gapEnvironment(
            environment(
              () => undefined,
              () => undefined,
            ),
          ),
          answer,
          settings.gapCitations !== 'pages',
        );
        uncited = filled.uncited;
        gapsFilled = filled.filled;
        if (filled.failed !== undefined && stoppedAtBudget()) skippedForTime.push('citation-gaps');
        else gapsError = filled.failed;
        if (filled.text !== answer) {
          if (answer === workspace.quotedText) workspace.quotedText = filled.text;
          yield {
            type: 'kernel.notice',
            data: { stage: 'answer-discarded', reason: 'uncited-blocks' },
          };
          yield { type: 'kernel.part.delta', data: { text: filled.text } };
          answer = filled.text;
          resent = true;
        }
      }
      // Quotes belong to the answer they were read from, never to one the loop wrote itself.
      if (answer !== workspace.quotedText) {
        workspace.citationQuotes = new Map();
        workspace.sentenceIds = { located: 0, missed: 0 };
      } else if (workspace.restream && !resent) {
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'renumbered' } };
        yield { type: 'kernel.part.delta', data: { text: answer } };
      }
      if (citeBy === 'excerpt') {
        const shown = dropUnknownMarkers(answer, workspace.citationIndex);
        if (shown !== answer) {
          yield {
            type: 'kernel.notice',
            data: { stage: 'answer-discarded', reason: 'unknown-markers' },
          };
          yield { type: 'kernel.part.delta', data: { text: shown } };
          answer = shown;
        }
      }
      workspace.citations = citationsFor(answer, workspace);
      if (
        citeBy === 'excerpt' &&
        (workspace.citations.length || (strict && !soundsLikeRefusal(answer)))
      ) {
        const toolCited = strict
          ? citeToolSources(answer, toolSources, workspace.citationIndex, workspace.citations)
          : undefined;
        const toolNumbers = new Set(toolCited?.citations.map((c) => c.index));
        const coverage = toolCited
          ? claimCoverage(
              toolCited.text,
              (n) => workspace.citationIndex.has(n) || toolNumbers.has(n),
            )
          : undefined;
        yield {
          type: 'kernel.notice',
          data: {
            stage: 'sentence-citations',
            located: workspace.citations.filter((c) => workspace.citationQuotes.has(c.index))
              .length,
            missed: workspace.sentenceIds.missed,
            cited: workspace.citations.length,
            uncited,
            ...(gapsFilled === undefined ? {} : { filled: gapsFilled }),
            ...(gapsError === undefined ? {} : { error: gapsError }),
            ...(coverage
              ? {
                  claims: coverage.claims,
                  uncitedClaims: coverage.claims - coverage.cited,
                  ...(deadMarkers ? { deadMarkers } : {}),
                }
              : {}),
          },
        };
      }
    }

    let body = answer;
    let verifiedOutcome: VerifierOutcome | undefined;
    if (
      finalCheck &&
      !clarification &&
      answer !== undefined &&
      !(refusal && answer === modelRefusals[language])
    ) {
      const noteLanguage = markedLanguage(answer) ?? language;
      const t = verifierText(noteLanguage === 'en' ? 'en' : 'nb');
      const called = !(blank(answer) || isFallbackText(answer) || answer === settings.noAnswerText);
      const fromThread =
        history.length > 0 &&
        workspace.searches.length === 0 &&
        workspace.readChunkIds().size === 0 &&
        workspace.attached.length === 0;
      let degraded = false;
      let failures: string[] = [];
      let verification: Verification = {
        outcome: 'not-covered',
        text: answer,
        gaps: [],
        claims: 0,
        checked: 0,
        removed: 0,
      };
      if (called) {
        const { evidence, rules } = runEvidence(workspace, citeBy, extraSources, [
          ...toolEvidence,
          ...threadEvidence(history),
        ]);
        const readIds = workspace.readChunkIds();
        const batches = verdictBatches(segmentAnswer(answer));
        const late = timeUp('verifier');
        const settled = await Promise.allSettled(
          batches.map(async (lines) => {
            if (late) throw new Error('the time budget ran out before the verifier');
            const reply = await judged(
              (request) => verifierSession.chat(request),
              verifierRequest(query, lines, evidence, settings.evaluatorTemperature ?? 0),
              caps.verifier,
            );
            return parseVerdict(reply.content, evidence);
          }),
        );
        const failed = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason] : []));
        if (failed.length && stoppedAtBudget() && !late) skippedForTime.push('verifier');
        if (failed.length && ctx.signal.aborted) throw failed[0];
        const unchecked = new Set(
          batches.flatMap((lines, i) =>
            settled[i]?.status === 'rejected'
              ? lines.flatMap((l) => l.segments.map((s) => s.id))
              : [],
          ),
        );
        verification = verifiedAnswer(
          answer,
          mergeVerdicts(
            batches.flatMap((lines, i) => {
              const s = settled[i];
              return s?.status === 'fulfilled' ? [{ lines, verdict: s.value }] : [];
            }),
          ),
          rules,
          query,
          unchecked,
          citeBy === 'excerpt'
            ? (id) => (readIds.has(id) ? workspace.numberExcerpt(id) : undefined)
            : undefined,
        );
        if (verification.marked) {
          workspace.citationIndex = workspace.excerptIndex();
          workspace.citationQuotes = new Map();
          workspace.sentenceIds = { located: 0, missed: 0 };
          workspace.sourceOrder = [...workspace.citationIndex.values()].flatMap((id) => {
            const chunk = workspace.chunks.get(id);
            return chunk ? [chunk] : [];
          });
        }
        degraded = failed.length > 0 && failed.length === batches.length;
        failures = failureReasons(failed);
        if (degraded) verification = { ...verification, outcome: 'partial' };
      }
      verifiedOutcome =
        verification.outcome === 'partial' && settings.abstain?.partial === 'not-covered'
          ? 'not-covered'
          : verification.outcome;
      const builtOnThread = called && fromThread && verifiedOutcome !== 'not-covered';
      const partlyChecked = !degraded && verification.checked < verification.claims;
      const gapsShown =
        verification.claims > 0 && !statesOwnGap(verification.text) ? verification.gaps : [];
      const note = degraded
        ? t('verifier.unchecked')
        : [
            gapNote(
              t('verifier.partialLead'),
              gapsShown,
              verification.removed
                ? t('verifier.removedClaims', { count: verification.removed })
                : undefined,
            ),
            ...(partlyChecked
              ? [
                  t('verifier.partlyChecked', {
                    checked: verification.checked,
                    claims: verification.claims,
                  }),
                ]
              : []),
            ...(builtOnThread ? [t('verifier.fromThread')] : []),
          ]
            .filter(Boolean)
            .join('\n\n');
      const shown =
        verifiedOutcome === 'not-covered'
          ? called
            ? (noAnswerIn(noteLanguage) ?? t('verifier.notCovered'))
            : answer
          : (verifiedOutcome === 'partial' || builtOnThread) && note
            ? `${verification.text}\n\n${note}`
            : verification.text;
      body = verifiedOutcome === 'not-covered' ? shown : verification.text;
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'verifier',
          outcome: verifiedOutcome,
          verdict: verification.outcome,
          called,
          claims: verification.claims,
          checked: verification.checked,
          removed: verification.removed,
          gaps: verification.gaps,
          ...(verification.marked ? { marked: verification.marked } : {}),
          ...(degraded ? { degraded } : {}),
          ...(failures.length ? { errors: failures } : {}),
        },
      };
      if (shown !== answer) {
        if (shown.startsWith(answer))
          yield { type: 'kernel.part.delta', data: { text: shown.slice(answer.length) } };
        else {
          yield {
            type: 'kernel.notice',
            data: {
              stage: 'answer-discarded',
              reason:
                verifiedOutcome === 'not-covered'
                  ? 'not-covered'
                  : verification.removed
                    ? 'unsupported-claims'
                    : 'uncited-blocks',
            },
          };
          yield { type: 'kernel.part.delta', data: { text: shown } };
        }
        answer = shown;
      }
      workspace.citations = citationsFor(answer, workspace);
    }

    const cutFrom =
      clarification || body === undefined
        ? undefined
        : workspace.cutAnswers.find((c) => endsAsCut(body as string, c));
    const wasCut = cutFrom !== undefined;

    if (skippedForTime.length)
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'time-budget',
          reason: 'finalize',
          seconds,
          skipped: skippedForTime,
          ...(stoppedAtBudget() ? { stopped: 'model-call' } : {}),
        },
      };

    const foundNothing =
      verifiedOutcome === 'not-covered' ||
      (!clarification &&
        workspace.citations.length === 0 &&
        !citesTools(answer ?? '', toolSources.length) &&
        (soundsLikeRefusal(answer ?? '') ||
          (settings.noAnswerText !== undefined && answer === settings.noAnswerText)));
    const ownNoAnswer = noAnswerIn(markedLanguage(answer ?? '') ?? language);
    // Only a plain miss in the sources gets the service's own words.
    if (
      foundNothing &&
      ownNoAnswer &&
      answer !== settings.noAnswerText &&
      answer !== exhaustionDefaults[language] &&
      onlySaysNothingFound(answer ?? '') &&
      workspace.searches.length > 0
    ) {
      yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'no-answer' } };
      yield { type: 'kernel.part.delta', data: { text: ownNoAnswer } };
      answer = ownNoAnswer;
    }
    if (
      foundNothing &&
      settings.declineNote &&
      answer !== undefined &&
      answer === settings.noAnswerText &&
      workspace.searches.length > 0
    ) {
      const note = declineNote(settings.declineNote, workspace, language);
      if (note) {
        yield { type: 'kernel.part.delta', data: { text: ` ${note}` } };
        answer = `${answer} ${note}`;
      }
    }

    const cut =
      wasCut &&
      verifiedOutcome !== 'not-covered' &&
      !(settings.noAnswerText !== undefined && answer === settings.noAnswerText);
    if (cut) {
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'answer-truncated',
          maxTokens: (cutFrom === undefined ? undefined : cutAt.get(cutFrom)) ?? caps.writer,
        },
      };
      const note = `\n\n${truncatedNotes[language]}`;
      yield { type: 'kernel.part.delta', data: { text: note } };
      answer = `${answer ?? ''}${note}`;
    }

    if (planStop && !clarification && !foundNothing && !blank(answer)) {
      const cited = workspace.citations.flatMap((c) => {
        const chunk = workspace.chunks.get(c.chunkId);
        return chunk ? [`${chunk.title ?? ''}\n${chunk.content}`] : [];
      });
      const open = uncoveredQuestions(plan?.questions ?? [], cited.length ? cited : readTexts());
      yield {
        type: 'kernel.notice',
        data: { stage: 'plan-coverage', questions: plan?.questions.length ?? 0, uncovered: open },
      };
      if (open.length) {
        const note = `\n\n${uncoveredNote(open, language === 'en' ? 'en' : 'nb')}`;
        yield { type: 'kernel.part.delta', data: { text: note } };
        answer = `${answer ?? ''}${note}`;
      }
    }

    const outputChunks = () =>
      sourcesFirst(
        workspace.sourceOrder.map((c) => workspace.chunks.get(c.chunkId) ?? c),
        workspace.chunksForOutput(),
      );
    const incomplete = outputChunks()
      .filter((c) => c.title === undefined && c.url === undefined)
      .map((c) => c.chunkId);
    if (incomplete.length && searchable) {
      try {
        for (const full of await retrieval.read(incomplete, ctx.signal)) {
          const known = workspace.chunks.get(full.chunkId);
          if (known)
            workspace.chunks.set(full.chunkId, {
              ...full,
              ...known,
              ...(full.title === undefined ? {} : { title: full.title }),
              ...(full.url === undefined ? {} : { url: full.url }),
            });
        }
      } catch (error) {
        if (ctx.signal.aborted) throw error;
      }
    }
    if (!clarification && citeBy === 'excerpt' && answer && workspace.citations.length) {
      const shown = numberByAppearance(answer, workspace.citations, workspace.citationQuotes);
      workspace.citations = shown.citations;
      workspace.citationIndex = shown.index;
      workspace.citationQuotes = shown.quotes;
      if (shown.text !== answer) {
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'renumbered' } };
        yield { type: 'kernel.part.delta', data: { text: shown.text } };
        answer = shown.text;
      }
    }
    const publishedChunks =
      settings.sources === 'read'
        ? outputChunks()
        : citeBy === 'excerpt'
          ? citedExcerpts(
              outputChunks(),
              workspace.citations,
              (id) => workspace.chunks.get(id),
              strict,
            )
          : citedOnly(outputChunks(), workspace, strict);
    if (!clarification && citeBy !== 'excerpt' && answer && workspace.citations.length) {
      const numbered = numberByPublished(answer, workspace.citations, publishedChunks, (id) =>
        workspace.chunks.get(id),
      );
      workspace.citations = numbered.citations;
      workspace.citationIndex = numbered.index;
      workspace.citationQuotes = new Map();
      if (numbered.text !== answer) {
        yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'renumbered' } };
        yield { type: 'kernel.part.delta', data: { text: numbered.text } };
        answer = numbered.text;
      }
    }
    const tooled = clarification
      ? { text: answer ?? '', citations: [], cited: [] }
      : citeToolSources(answer ?? '', toolSources, workspace.citationIndex, workspace.citations);
    if (answer !== undefined && tooled.text !== answer) {
      yield { type: 'kernel.notice', data: { stage: 'answer-discarded', reason: 'renumbered' } };
      yield { type: 'kernel.part.delta', data: { text: tooled.text } };
      answer = tooled.text;
    }
    const smallTalkReply =
      !clarification &&
      !foundNothing &&
      !refusal &&
      !toolCalled &&
      !blank(answer) &&
      workspace.citations.length === 0 &&
      workspace.searches.length === 0 &&
      workspace.reads.length === 0 &&
      workspace.attached.length === 0 &&
      smallTalk !== undefined &&
      (await smallTalk);
    clearTimeout(runTimer);
    const published = await placeExcerpts(publishedChunks.map(sourceRecord), {
      readParts: searchable?.readParts?.bind(searchable),
      read: workspace.partsRead,
      signal: ctx.signal,
    });
    yield {
      type: 'kernel.notice',
      data: {
        event: 'agent/finalized',
        iteration: lastIteration,
        'response-length': (answer ?? '').length,
      },
    };

    yield {
      type: 'kernel.result',
      data: [
        {
          ...textPart(answer ?? ''),
          meta: {
            citations: clarification
              ? []
              : [
                  ...workspace.citations.map((c) => {
                    const chunk = workspace.chunks.get(c.chunkId);
                    const quote = workspace.citationQuotes.get(c.index);
                    return {
                      index: c.index,
                      chunkId: c.chunkId,
                      ...(citeBy === 'excerpt' && chunk ? { document: documentKey(chunk) } : {}),
                      ...(citeBy === 'excerpt' && quote ? { quote } : {}),
                    };
                  }),
                  ...tooled.citations.map((c) => ({
                    ...c,
                    ...(citeBy === 'excerpt' ? { document: c.chunkId } : {}),
                  })),
                ],
            ...(citeBy === 'excerpt' ? { citeBy } : {}),
            ...(foundNothing ? { noAnswer: true } : {}),
            ...(smallTalkReply ? { smallTalk: true } : {}),
            ...(cut ? { truncated: true } : {}),
          },
        },
        sourcesPart(
          verifiedOutcome === 'not-covered'
            ? []
            : [
                ...[...published, ...extraSources].filter(
                  (s) => !claimsToolId({ id: s.chunkId, document: s.document }),
                ),
                ...tooled.cited,
                ...uncitedLookups(lookups, tooled.cited),
              ],
          clarification,
          {
            filtersApplied: filtersApplied(workspace.searches),
            insufficient: judgedInsufficient(workspace),
            excerptsRead: workspace.readChunkIds().size,
            executionMetadata: executionMetadata({
              setup: reactStarted - runStarted,
              react: finalizeStarted - reactStarted,
              finalize: Date.now() - finalizeStarted,
            }),
          },
        ),
        ...(figures.length && verifiedOutcome !== 'not-covered' && !clarification
          ? [figuresPart(figures)]
          : []),
      ],
    };
  },
});
export * from './schema-labels.js';
