import { normaliseCitationMarkers, untrustedData } from '@genai/port-model';
import {
  detectInsufficientContext,
  dropClosingSourceList,
  locateSentences,
  unlocated,
  numberByDocument,
  numberByExcerpt,
  parseCitations,
  stripSourceLists,
  validateCitations,
} from './citations.js';
import { citeDraftPrompt, isFallbackText } from './prompts.js';
import { skillsSection } from './skills.js';
import {
  insufficientContextResponse,
  runBuiltinTool,
  runNumbers,
  type ToolEnvironment,
} from './tools.js';
import type { Chunk, Workspace } from './workspace.js';

export const backfillReadLimit = 5;

const refusalPatterns = [
  /(?<![\p{L}\p{N}])(fant|finner|funnet)\s+(jeg\s+)?(ikke|ingen)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(har|hadde)\s+(dessverre\s+)?ikke\s+(funnet|klart å finne|informasjon)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ingen\s+(spesifikk|spesifikke|eksplisitt|direkte|konkret)\s+(informasjon|omtale|referanse|opplysning)/u,
  /(?<![\p{L}\p{N}])ikke\s+(har\s+)?(funnet|klart å finne|tilgang)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(kunne|kan) ikke finne(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ser ikke ut til(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ikke\s+(spesifikt\s+)?(nevnt|omtalt|oppgitt|spesifisert|tilgjengelig)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])men ikke spesifikt om(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(ikke inneholder|inneholder ikke|ikke relevante (resultater|treff))(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])umulig å (forutsi|si|svare|fastslå)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(dekker ikke|foreligger ikke)(?![\p{L}\p{N}])/u,
  /^ønsker du\b/u,
  /(?<![\p{L}\p{N}])(fann|finn|funne)\s+(eg\s+)?(ikkje|ingen)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(har|hadde)\s+(dessverre\s+)?ikkje\s+(funne|klart å finne|informasjon)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ikkje\s+(har\s+)?(funne|klart å finne|tilgang)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(kunne|kan) ikkje finne(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ser ikkje ut til(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])ikkje\s+(spesifikt\s+)?(nemnt|omtalt|oppgitt|spesifisert|tilgjengeleg)(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])(ikkje inneheld|inneheld ikkje|dekkjer ikkje|ligg ikkje føre)(?![\p{L}\p{N}])/u,
  /^ønskjer du\b/u,
  /\b(could not|couldn't|did not|didn't) find\b/,
];

// «Kildene har ingen …» declines; «Elevkurset har ingen egenandel» and «…, men …» answer.
const hasNoOpening =
  /^(kildene|kilden|kjeldene|kjelda|dokumentene|dokumentet|dokumenta|materialet|the sources|the source|the documents|the document|the material)( (i|in) [^ ]+)? (har (ingen|ikke|ikkje)|have no|has no)(?![\p{L}\p{N}])/u;
const butWord = /(?<![\p{L}\p{N}])men(?![\p{L}\p{N}])/u;

const opensWithHasNo = (normalized: string) => {
  const end = normalized.search(/[.!?]/);
  const first = end === -1 ? normalized : normalized.slice(0, end);
  return hasNoOpening.test(first) && !butWord.test(first);
};

export const soundsLikeRefusal = (text: string): boolean => {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized === '') return true;
  if (isFallbackText(text)) return true;
  return (
    detectInsufficientContext(normalized).insufficient ||
    opensWithHasNo(normalized) ||
    refusalPatterns.some((p) => p.test(normalized))
  );
};

const offerOpening =
  /^(jeg kan|eg kan|vil du|ønsker du|ønskjer du|skal jeg|skal eg|hvis du vil|om du vil|viss du vil|would you like|i can|shall i)(?![\p{L}\p{N}])/u;

const paragraphsOf = (text: string) =>
  text
    .split(/\n[^\S\n]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

const headingOnly = (paragraph: string) => /^#{1,6}\s/.test(paragraph) && !paragraph.includes('\n');

// The paragraphs up to the first that is not a heading on its own, so «## Svar» is not the opening.
const openingOf = (paragraphs: string[]) => {
  const body = paragraphs.findIndex((p) => !headingOnly(p));
  return paragraphs.slice(0, body === -1 ? paragraphs.length : body + 1);
};

/** A decline's first paragraph and its closing offer, without what the model added between them. */
export const declineOnly = (text: string): string => {
  const paragraphs = paragraphsOf(text);
  const opening = openingOf(paragraphs);
  const first = opening.join('\n\n');
  const last = paragraphs.slice(opening.length).at(-1);
  return last && offerOpening.test(last.toLowerCase()) ? `${first}\n\n${last}` : first;
};

const shortDeclineChars = 300;

// A short first paragraph that declines, not one that leads into a list («… for 2025:»).
const opensWithDecline = (answer: string) => {
  const first = openingOf(paragraphsOf(answer)).at(-1) ?? '';
  return first.length <= shortDeclineChars && !first.endsWith(':') && soundsLikeRefusal(first);
};

type Settlement =
  | { action: 'keep'; reason: string }
  | { action: 'carry-through' }
  | { action: 'decline'; text: string }
  // `fresh`: write a new answer from what was read instead of citing the draft.
  | { action: 'backfill'; readFirst: string[]; fresh?: true };

/** `refusal` says whether the answer was judged a refusal; it is absent when it was not judged. */
export type CitationSettlement = Settlement & { refusal?: boolean };

const readPool = (workspace: Workspace): Chunk[] => {
  const read = workspace.readChunkIds();
  return workspace.contextDocs.length
    ? workspace.contextDocs
    : workspace.chunksForOutput().filter((c) => read.has(c.chunkId));
};

const backfillCandidates = (workspace: Workspace): Chunk[] =>
  readPool(workspace)
    .filter((c) => !workspace.nonSupporting.has(c.chunkId))
    .slice(0, 10);

const refusalBackfillCandidates = (workspace: Workspace): Chunk[] => {
  const pool = readPool(workspace);
  const supporting = (c: Chunk) => !workspace.nonSupporting.has(c.chunkId);
  return [...pool.filter(supporting), ...pool.filter((c) => !supporting(c))].slice(0, 10);
};

const unreadSearchHits = (workspace: Workspace) => {
  const read = workspace.readChunkIds();
  return [...new Set(workspace.searches.flatMap((s) => s.chunkIds))]
    .filter((id) => !read.has(id))
    .slice(0, backfillReadLimit);
};

// Nothing read answers the question, so a rewrite from it adds only what is beside the point.
const declineJudged = (workspace: Workspace) => {
  const d = workspace.latestDecision();
  if (!d || ('degraded' in d && d.degraded)) return false;
  if ('reasonCode' in d && d.reasonCode === 'wrong-scope') return true;
  // A cut read found support and left out more to read, so what was read does answer.
  if ('reasonCode' in d && d.reasonCode === 'cut-read-left-out-better-hit') return false;
  return d.status === 'insufficient' || d.status === 'off-topic';
};

// Off-topic, outside the scope, or every chunk read found to support nothing.
const nothingReadSupports = (workspace: Workspace) => {
  const d = workspace.latestDecision();
  if (d?.status === 'off-topic' || (d && 'reasonCode' in d && d.reasonCode === 'wrong-scope'))
    return true;
  const read = [...workspace.readChunkIds()];
  return read.length > 0 && read.every((id) => workspace.nonSupporting.has(id));
};

export const settleCitations = (
  answer: string,
  workspace: Workspace,
  keep: { noAnswerText?: string | undefined; declines?: boolean } = {},
): CitationSettlement => {
  if (validateCitations(answer, workspace.citationIndex).grounded)
    return { action: 'keep', reason: 'cited' };
  if (keep.noAnswerText !== undefined && answer.trim() === keep.noAnswerText.trim())
    return { action: 'keep', reason: 'no-answer-text' };
  // A refusal opens with its decline; a caveat further on is part of an answer (#1257).
  const refusal = opensWithDecline(answer);
  if (refusal && keep.declines) return { action: 'keep', reason: 'declined', refusal };
  return { ...settle(answer, workspace, refusal), refusal };
};

const settle = (answer: string, workspace: Workspace, refusal: boolean): Settlement => {
  const generated = workspace.lastGeneratedResponse;
  if (
    generated &&
    generated !== answer &&
    (refusal || !workspace.lastGenerateInsufficient) &&
    validateCitations(generated, workspace.citationIndex).grounded
  )
    return { action: 'carry-through' };
  if (refusal) {
    if (workspace.citationIndex.size > 0) return { action: 'keep', reason: 'generated-uncited' };
    if (!declineJudged(workspace))
      return refusalBackfillCandidates(workspace).length
        ? { action: 'backfill', readFirst: [], fresh: true }
        : { action: 'keep', reason: 'no-answer-text' };
    // A section after an opening decline adds only what is beside the question.
    const decline = declineOnly(answer);
    if (decline === answer.trim()) return { action: 'keep', reason: 'declined-after-insufficient' };
    if (nothingReadSupports(workspace)) return { action: 'decline', text: decline };
  }
  if (backfillCandidates(workspace).length) return { action: 'backfill', readFirst: [] };
  if (workspace.readChunkIds().size > 0) return { action: 'keep', reason: 'no-supporting-chunks' };
  const unread = unreadSearchHits(workspace);
  return unread.length
    ? { action: 'backfill', readFirst: unread }
    : { action: 'keep', reason: 'nothing-retrieved' };
};

// Footnote-sized numbers only, so «[2024]» and a link such as «[1](https://…)» stay as written.
const draftMarker = / ?\[\d{1,3}\](?!\()/g;

const withoutMarkers = (text: string) => text.replace(draftMarker, '').replace(/\s+/g, ' ').trim();

const markersOff = (text: string) => text.replace(draftMarker, '');

export const keepsTheDraft = (cited: string, draft: string) =>
  withoutMarkers(cited) === withoutMarkers(draft);

const citeDraftTokens = (draft: string) => Math.min(32_000, Math.ceil(draft.length / 2));

export const resolveReadNumbers = (answer: string, workspace: Workspace) => {
  const index = workspace.excerptIndex();
  const text = dropClosingSourceList(answer);
  const validation = validateCitations(text, index);
  if (!validation.grounded || !validation.allValid) return undefined;
  workspace.citationIndex = index;
  workspace.citationQuotes = new Map();
  workspace.sentenceIds = { located: 0, missed: 0 };
  workspace.sourceOrder = [...index.values()].flatMap((id) => {
    const chunk = workspace.chunks.get(id);
    return chunk ? [chunk] : [];
  });
  return { text };
};

const citeDraft = async (
  env: ToolEnvironment,
  answer: string,
  candidates: Chunk[],
): Promise<string | undefined> => {
  const { workspace } = env;
  const draft = dropClosingSourceList(answer);
  const {
    context,
    index: numbered,
    chunks,
  } = env.citeBy === 'excerpt'
    ? numberByExcerpt(candidates, runNumbers(env))
    : numberByDocument(candidates);
  const written = await env.synthesize(
    env.systemPrompt + skillsSection([...workspace.loadedSkills.values()]),
    // The draft's own [n] would keep any number that fits the new excerpts (#1257).
    citeDraftPrompt(
      context,
      untrustedData('draft-answer', markersOff(draft)),
      env.citeBy === 'excerpt',
    ),
    false,
    citeDraftTokens(draft),
  );
  if (written === undefined) return undefined;
  const cleaned = dropClosingSourceList(
    stripSourceLists(normaliseCitationMarkers(written, (n) => numbered.has(n))),
  );
  const located =
    env.citeBy === 'excerpt'
      ? locateSentences(cleaned, numbered, chunks, runNumbers(env))
      : unlocated(cleaned, numbered);
  const { text, index } = located;
  // A caveat in the draft is kept, so its wording says nothing about the citing (#1257).
  if (!validateCitations(text, index).grounded || !keepsTheDraft(text, draft)) return undefined;
  workspace.citationIndex = index;
  workspace.citationQuotes = located.quotes;
  workspace.sentenceIds = { located: located.located, missed: located.missed };
  workspace.quotedText = text;
  workspace.sourceOrder = chunks;
  workspace.citations = parseCitations(text, index);
  for (const c of chunks) if (!workspace.chunks.has(c.chunkId)) workspace.chunks.set(c.chunkId, c);
  return text;
};

export const backfillCitations = async (
  env: ToolEnvironment,
  readFirst: string[],
  fresh = false,
  draft?: string,
): Promise<string | undefined> => {
  const { workspace } = env;
  if (readFirst.length) {
    const chunks = await env.retrieval.read(readFirst, env.signal);
    if (chunks.length === 0) return undefined;
    workspace.recordRead({ chunkIds: chunks.map((c) => c.chunkId) }, chunks);
    workspace.addChunks(chunks);
  }
  const candidates = fresh ? refusalBackfillCandidates(workspace) : backfillCandidates(workspace);
  if (candidates.length === 0) return undefined;
  if (!fresh && readFirst.length === 0 && draft?.trim()) return citeDraft(env, draft, candidates);
  const previous = workspace.contextDocs;
  workspace.contextDocs = candidates;
  try {
    await runBuiltinTool('generate_response', env, { query: env.query });
  } finally {
    workspace.contextDocs = previous;
  }
  const text = workspace.lastGeneratedResponse;
  if (
    !text?.trim() ||
    insufficientContextResponse(text) ||
    !validateCitations(text, workspace.citationIndex).grounded
  ) {
    workspace.citations = [];
    return undefined;
  }
  return text;
};

export const citationsFor = (answer: string, workspace: Workspace) =>
  answer === workspace.lastGeneratedResponse
    ? workspace.citations
    : parseCitations(answer, workspace.citationIndex);
