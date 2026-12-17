// What the assembly asks genki for, lifted from the UI blocks preview's api.ts. One interface, so
// the wiring can be tested with a fake and run against genki through a host's proxy, or with the
// person's own token from the host: a service key is never in the page.
import {
  ApiError,
  createClient,
  planOf,
  type AnswerPlan,
  type DocumentList,
  type FilterSet,
  type RefineRequest,
  type SearchedDocument,
  type StreamEvent,
} from '@genai/client';
import { figuresFrom, type Figure } from '@genai/contracts/figures';
import { fileType } from '@genai/ui-blocks';
import type {
  AnswerFailure,
  AnswerMarker,
  AnswerStatus,
  CorpusOption,
  DocumentFile,
  FilterField,
  FilterSelection,
  ModelRow,
  OwnDocument,
  ProjectItem,
  SourceDocument,
  AnswerReading,
  TextQuote,
  ThreadItem,
  UploadError,
  DroppedDocument,
  WorkFile,
} from '@genai/ui-blocks';
import { documentLink } from './links.js';
import type { AssistantProfile, CorpusProfile, FieldSpec } from './profile.js';
import type { StepFrame } from './procedure.js';
import type { MemoryApi, MemoryView } from './memory.js';
import type { AssistantFeedback } from './useAssistant.js';

export interface AnswerData {
  text: string;
  status: AnswerStatus;
  sources?: SourceDocument[] | undefined;
  markers?: AnswerMarker[] | undefined;
  figures?: readonly Figure[] | undefined;
  plan?: AnswerPlan | undefined;
  noAnswer?: boolean | undefined;
  created: number;
  error?: string | undefined;
  /** Why it failed, for the answer block's heading and advice. */
  failure?: AnswerFailure | undefined;
  /** genki's id for the run that gave the answer (`genai-task`), which feedback is sent on. */
  runId?: string | undefined;
  /** The conversation's files too long to read whole: searched for it, or still being read (#1170). */
  searched?: readonly SearchedDocument[] | undefined;
  followUps?: readonly string[] | undefined;
  dropped?: readonly DroppedDocument[] | undefined;
  /** The files sent with the question that genki reads before the run starts, since when (#1316). */
  reading?: AnswerReading | undefined;
  checking?: boolean | undefined;
}

export interface Turn {
  id: string;
  question: string;
  askedAt: number;
  /** The names of the files sent with the question (#1170). */
  attachments?: readonly string[] | undefined;
  running?: boolean | undefined;
  /** The plan it started or the answer it rewrote, sent again when it is regenerated. */
  steering?: TurnSteering | undefined;
  mode?: string | false | undefined;
  answer?: AnswerData | undefined;
  /** The step frames of a question asked here, for «Fremgangsmåte». */
  approach?:
    { frames: StepFrame[]; startedAt: number; finishedAt?: number | undefined } | undefined;
  /**
   * What the question was narrowed to, and the collection asked, if any: genki keeps no filter with
   * a turn.
   */
  scope?:
    | {
        narrowedTo: readonly string[];
        corpus?: string | undefined;
        /** The filter it was asked with, as the question narrowed it (the next look). */
        selection?: FilterSelection | undefined;
        /** How many documents that filter read from, counted from the facets. */
        documents?: number | undefined;
      }
    | undefined;
}

/** A thread in the list, with the service it was made for and the reader's project it is in. */
export type ThreadRow = ThreadItem & {
  service?: string | undefined;
  projectId?: string | undefined;
};

/** The reader's own projects (#1172): a name and a goal, and the threads in each. */
export interface ProjectsApi {
  list(): Promise<ProjectItem[]>;
  create(input: { name: string; goal: string }): Promise<ProjectItem>;
  update(id: string, input: { name: string; goal: string }): Promise<ProjectItem>;
  /** Deletes the project; its threads go back to no project. */
  remove(id: string): Promise<{ threads: number }>;
  /** Moves a thread into a project, or out of it with `null`. */
  moveThread(threadId: string, projectId: string | null): Promise<void>;
  /** «Egne dokumenter» (#1188), only where the service and the environment keep them. */
  documents?: ProjectDocumentsApi | undefined;
}

/** A project's own documents, as rows for «Egne dokumenter». */
export interface ProjectDocumentsApi {
  /** The largest file taken, in bytes, as the service's interface gives it. */
  maxBytes: number;
  /** How often rows still being read are asked about again, in milliseconds; 3 s by default. */
  pollMs?: number | undefined;
  list(projectId: string): Promise<OwnDocument[]>;
  /** The new row, `reading`; a refusal rejects with a `DocumentUploadError` that says why. */
  upload(projectId: string, file: File): Promise<OwnDocument>;
  remove(projectId: string, id: string): Promise<void>;
  saveAnswer?(projectId: string, threadId: string, runId: string): Promise<OwnDocument>;
}

export type AnswerDocumentFormat = 'docx' | 'pdf';

/** The reader's own kept documents, «Dine dokumenter» (#1169, #1171). */
export interface KeptDocumentsApi {
  /** The largest file taken, in bytes, as the service's interface gives it. */
  maxBytes: number;
  /** How often rows still being read are asked about again, in milliseconds; 3 s by default. */
  pollMs?: number | undefined;
  list(): Promise<OwnDocument[]>;
  /** The new row, `reading`; a refusal rejects with a `DocumentUploadError` that says why. */
  upload(file: File): Promise<OwnDocument>;
  remove(id: string): Promise<void>;
}

/**
 * The reader's work files, «Arbeidsfiler»: tables and figures the assistant made in their threads,
 * and later their notes. No genki interface gives them yet; a host that has none leaves it out.
 */
export interface WorkFilesApi {
  /** Newest first. */
  list(): Promise<WorkFile[]>;
}

/** An upload genki refused, with the reason a row shows. */
export class DocumentUploadError extends Error {
  constructor(readonly reason: UploadError) {
    super(`upload refused: ${reason}`);
    this.name = 'DocumentUploadError';
  }
}

/** A collection and the tenant that owns it; without one, the host's. */
export interface DatasetRef {
  key: string;
  tenant?: string | undefined;
}

export interface AskParams {
  question: string;
  /** The model id: the service and its variant, `kunnskapsassistenten__default`. */
  model: string;
  conversationId?: string | undefined;
  /** The project a new thread is made in, before its first question, so it has the goal. */
  projectId?: string | undefined;
  filters?: FilterSet | undefined;
  /** The collection asked. Without it, a service that answers in a chat of its own. */
  dataset?: { tenant: string; key: string } | undefined;
  /** Ask for the step frames, for «Fremgangsmåte». */
  steps: boolean;
  /** Files sent with the question, kept for the conversation (#1170). */
  files?: readonly File[] | undefined;
  /** The edited plan this turn starts. */
  plan?: AnswerPlan | undefined;
  /** The earlier answer this turn rewrites. */
  refine?: RefineRequest | undefined;
  followUps?: boolean | undefined;
  mode?: string | undefined;
  keep?: readonly string[] | undefined;
  /** Documents of the filter's selection the reader took out, left out of the search. */
  leftOut?: readonly string[] | undefined;
  signal: AbortSignal;
}

/** One page of the documents a filter keeps, searched in their title and field values. */
export interface DocumentsPage {
  query?: string | undefined;
  limit: number;
  offset: number;
}

export interface AssistantApi {
  loadModels(): Promise<ModelRow[]>;
  loadThreads(): Promise<ThreadRow[]>;
  loadThread(id: string): Promise<{ title: string; turns: Turn[]; corpus?: string | undefined }>;
  loadCorpora(): Promise<CorpusOption[]>;
  /** The collection's filter fields, in the profile's words where it has them. */
  loadFields(dataset: string): Promise<readonly FieldSpec[]>;
  loadFacets(
    selection: FilterSelection,
    dataset: DatasetRef,
    fields: readonly FieldSpec[],
    /** The values each field has, for a field with more chosen than genki takes. */
    lists?: readonly FilterField[],
  ): Promise<FilterField[]>;
  /** The line under a document's title in «Dokumenter», where the profile says how to find it. */
  loadAbout(dataset: DatasetRef, documentId: string): Promise<readonly string[] | undefined>;
  /** The documents a filter keeps, a page at a time, for «Dokumentene som blir med». */
  loadDocuments?(
    dataset: DatasetRef,
    filters: FilterSet | undefined,
    page: DocumentsPage,
  ): Promise<DocumentList>;
  /** Makes the thread first when there is none, then asks into it, as kunnskapsassistenten does. */
  ask(params: AskParams): AsyncGenerator<StreamEvent, void>;
  cancel?(taskId: string): Promise<void>;
  /** «Om deg» and what the assistant remembers, for a service with `spec.memory`. */
  memory?: MemoryApi | undefined;
  answerDocument?(
    threadId: string,
    runId: string,
    format: AnswerDocumentFormat,
  ): Promise<{ blob: Blob; name: string }>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const endedCode = (code: unknown) => code === undefined || code === 'signed-out';

/** A page that holds no token gets a 401 with no other reason only once its session is gone. */
export const isSignedOut = async (response: Response) => {
  if (response.status !== 401) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => undefined)) as { code?: unknown } | undefined;
  return endedCode(body?.code);
};

export const signedOutError = (error: unknown) =>
  (error instanceof ApiError || error instanceof HttpError) &&
  error.status === 401 &&
  endedCode(error.code);

/** Thrown by `ask`, before it yields anything, for a question the service would not take. */
export class NotAsked extends Error {}

export const failureKind = (code: unknown): AnswerFailure['kind'] =>
  code === 'deadline_exceeded' ? 'timeout' : code === 'model_error' ? 'model' : 'unknown';

/** What a failed question's status establishes, in the answer block's words. */
export const failureOf = (error: unknown, mode?: string): AnswerFailure => {
  const status = error instanceof ApiError || error instanceof HttpError ? error.status : undefined;
  switch (status) {
    case 401:
    case 403:
      return error instanceof ApiError && error.code === 'locked-environment'
        ? { kind: 'access', message: error.message }
        : { kind: 'access' };
    case 404:
      return /conversation/i.test(error instanceof Error ? error.message : '')
        ? { kind: 'threadGone' }
        : { kind: 'model' };
    case 408:
    case 504:
      return { kind: 'timeout' };
    case 413:
      return { kind: 'tooLong' };
    case 429:
      if (error instanceof ApiError && error.code === 'research_limit_reached')
        return { kind: 'researchSpent' };
      return error instanceof ApiError && error.code === 'mode_limit_reached'
        ? { kind: mode === 'research' ? 'researchSpent' : 'modeSpent' }
        : { kind: 'busy' };
    default:
      return { kind: failureKind(error instanceof ApiError ? error.code : undefined) };
  }
};

/** The longest facets address sent: Node answers 431 past 16 KB of headers, token included. */
export const FACETS_URL_LIMIT = 8_000;

/** The most values genki's filter takes in a field (`maxOptions` in adapter-rest). */
export const FILTER_VALUES_LIMIT = 100;

/** How many documents «Dokumentene som blir med» lists at first, and «Vis 25 til» adds. */
export const DOCUMENTS_PAGE = 25;

/** A field with more values chosen, and more left out, than genki's filter takes. */
export class FilterTooLarge extends Error {
  constructor(readonly field: string) {
    super(`filter field ${field} has too many values chosen and left out to send`);
  }
}

/** The fields asked with, in genki's shape; past the limit, the values `lists` has left out. */
export const filterSet = (
  selection: FilterSelection,
  fields: readonly FieldSpec[],
  lists?: readonly FilterField[],
): FilterSet | undefined => {
  const chosen = fields.flatMap((f) => {
    const values = selection[f.id] ?? [];
    if (values.length === 0) return [];
    const ticked = new Set(values);
    const leftOut = lists
      ?.find((list) => list.id === f.id)
      ?.options.map((option) => option.value)
      .filter((value) => !ticked.has(value));
    const asLeftOut = values.length > FILTER_VALUES_LIMIT;
    if (asLeftOut && (!leftOut || leftOut.length > FILTER_VALUES_LIMIT))
      throw new FilterTooLarge(f.id);
    // Every value it has is chosen: it narrows nothing.
    if (asLeftOut && leftOut?.length === 0) return [];
    const sent = asLeftOut && leftOut ? leftOut : values;
    return [
      {
        field: f.id,
        type: asLeftOut ? ('not-in-set' as const) : ('multiselect' as const),
        'value-type': f.integer ? ('integer' as const) : ('string' as const),
        'selected-options': f.integer ? sent.map(Number) : [...sent],
      },
    ];
  });
  return chosen.length > 0 ? { fields: chosen } : undefined;
};

// ── Stored threads ──

interface ApiConversation {
  id: string;
  topic: string | null;
  serviceId?: string;
  tags: string[];
  created: number;
  /** Left out by a server from before projects. */
  projectId?: string | null;
}

interface ApiProject {
  id: string;
  name: string;
  goal: string;
  /** When the name or the goal last changed. */
  updated?: number;
  /** How many own documents it has; only where the environment keeps them. */
  documents?: number;
}

const projectOf = (p: ApiProject): ProjectItem => ({
  id: p.id,
  name: p.name,
  goal: p.goal,
  ...(typeof p.updated === 'number' ? { updatedAt: p.updated } : {}),
  ...(typeof p.documents === 'number' ? { documents: p.documents } : {}),
});

interface KeptDocument {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  status: 'reading' | 'ready' | 'refused';
  reason?: string;
}

const refusals: Partial<Record<string, UploadError>> = {
  document_too_large: 'too-large',
  unsupported_document_type: 'wrong-type',
  document_encrypted: 'encrypted',
  document_no_text: 'no-text',
  document_conversion_timeout: 'timeout',
  kept_cap_reached: 'full',
};

const ownDocumentOf = (d: KeptDocument): OwnDocument => ({
  id: d.id,
  name: d.name,
  type: fileType(d.mediaType, d.name),
  size: d.size,
  ...(d.status === 'refused'
    ? { status: 'failed', error: refusals[d.reason ?? ''] ?? 'failed' }
    : { status: d.status }),
});

const refusedWith: Partial<Record<number, UploadError>> = {
  413: 'too-large',
  415: 'wrong-type',
  422: 'encrypted',
  503: 'unavailable',
};

/** Why genki refused an upload: its code first, else what its status means. */
const uploadErrorOf = (error: HttpError): UploadError =>
  (error.code ? refusals[error.code] : undefined) ?? refusedWith[error.status] ?? 'failed';

interface WireSource {
  index?: number;
  title?: string;
  url?: string;
  document_id?: string;
  documentId?: string;
  excerpts?: {
    chunk_id?: string;
    chunkId?: string;
    text?: string;
    position?: number;
    /** Its own section path, which the Sources block titles the excerpt by. */
    heading?: string;
    /** The page of its file it starts on, and ends on when that is a later one. */
    page?: number;
    page_end?: number;
    /** As the blocks name it, for a host that hands its own sources through. */
    pageEnd?: number;
    /** Its PDF opened at `page`, `…#page=N`. */
    url?: string;
    /** The markers that cite this excerpt, from a service that cites excerpts. */
    markers?: string[];
  }[];
  version?: string;
  publishedAt?: string;
  published_at?: string;
  publisher?: string;
  document_type?: string;
  /** `lookup` for a source from a tool's own data, «Oppslag N» in «Kilder» (#758). */
  kind?: string;
  /** The person's own file: «conversation» for one sent in this chat, «kept» for a kept one (#1377). */
  own?: unknown;
  concerned_year?: unknown;
  concernedYear?: unknown;
  documentType?: string;
  credit?: unknown;
}

interface ApiChunk {
  chunkId: string;
  docTitle: string;
  docNum: string | null;
  contentMarkdown: string;
}

interface ApiMessage {
  id: string;
  role: 'user' | 'assistant' | null;
  text: string;
  created: number;
  chunks: ApiChunk[];
  sources?: WireSource[];
  /** The answer's markers, `{ marker, chunk_id, document }`, when the stored turn carries them. */
  markers?: unknown;
  /** The assistant message's run, the id feedback is sent on. */
  task?: string;
  /** The names of the files a question was sent with. */
  attachments?: unknown;
  figures?: unknown;
  /** A user message's input; `refine.of` names the answer a refine turn rewrote. */
  input?: unknown;
  plan?: unknown;
  failure?: { code?: unknown };
  runState?: unknown;
  followUps?: unknown;
  stopped?: boolean;
  noAnswer?: unknown;
  no_answer?: unknown;
}

/** The collection a thread was made in, from its `corpus:` tag. */
const corpusOf = (tags: readonly string[]) =>
  tags.find((tag) => tag.startsWith('corpus:'))?.slice('corpus:'.length) || undefined;

const wholePage = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

const concernedYearField = (raw: unknown) =>
  typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? { concernedYear: raw } : {};

const creditField = (raw: unknown) => {
  if (typeof raw !== 'object' || raw === null) return {};
  const { text, licence, url } = raw as Record<string, unknown>;
  if (typeof text !== 'string' || !text.trim()) return {};
  return {
    credit: {
      text: text.trim(),
      ...(typeof licence === 'string' && licence.trim() ? { licence: licence.trim() } : {}),
      ...(typeof url === 'string' && /^https?:\/\//i.test(url) ? { url } : {}),
    },
  };
};

/**
 * One source as the blocks take it. A title it lacks stays empty, for the blocks to name in the
 * reader's language. An excerpt without an id gets one of its own, the same on every read, since
 * the blocks key, scroll to and number excerpts by it (V2-0010: «an id can be minted per
 * conversation»). `at` is the source's place in the answer's list, which keeps two sources without
 * a document id apart.
 */
export const sourceFromWire = (raw: WireSource, corpus?: CorpusProfile, at = 0): SourceDocument => {
  const documentId = raw.documentId ?? raw.document_id;
  const publishedAt = raw.publishedAt ?? raw.published_at;
  const publisher = typeof raw.publisher === 'string' ? raw.publisher.trim() : undefined;
  const type = raw.documentType ?? raw.document_type;
  const documentType = typeof type === 'string' ? type.trim() : undefined;
  const ownUrl = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url : undefined;
  // A tool's source is in no collection: only a link of its own leads anywhere.
  const url =
    ownUrl ??
    (documentId && !documentId.startsWith('tool:') ? documentLink(corpus, documentId) : undefined);
  const minted = (excerpt: number) => `minted:${documentId ?? `source-${at}`}:${excerpt}`;
  return {
    ...(raw.index !== undefined ? { index: raw.index } : {}),
    title: raw.title?.trim() ?? '',
    ...(url ? { url } : {}),
    ...(documentId ? { documentId } : {}),
    ...(raw.version ? { version: raw.version } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(publisher ? { publisher } : {}),
    ...(documentType ? { documentType } : {}),
    ...(raw.kind === 'lookup' ? { kind: 'lookup' as const } : {}),
    ...(raw.kind === 'lookup' ? creditField(raw.credit) : {}),
    ...concernedYearField(raw.concernedYear ?? raw.concerned_year),
    ...(raw.own === 'conversation' || raw.own === 'kept' ? { own: raw.own } : {}),
    excerpts: (raw.excerpts ?? []).map((e, i) => {
      const text = e.text ?? '';
      const heading: unknown = e.heading;
      const page = wholePage(e.page);
      const pageEnd = page === undefined ? undefined : wholePage(e.page_end ?? e.pageEnd);
      const link: unknown = e.url;
      return {
        chunkId: e.chunkId || e.chunk_id || minted(i),
        text,
        ...(e.position !== undefined ? { position: e.position } : {}),
        ...(typeof heading === 'string' ? { heading } : {}),
        ...(page === undefined ? {} : { page }),
        ...(pageEnd !== undefined && page !== undefined && pageEnd > page ? { pageEnd } : {}),
        ...(typeof link === 'string' &&
        (page !== undefined ? /^https?:\/\//i : /^https?:\/\/[^#]*#./i).test(link)
          ? { url: link }
          : {}),
        ...(text ? {} : { textUnavailable: true }),
      };
    }),
  };
};

// A stored answer without `sources` or markers cites by document: `[n]` is its n-th document.
const fromChunks = (chunks: readonly ApiChunk[], corpus?: CorpusProfile): SourceDocument[] => {
  const documents = new Map<
    string,
    SourceDocument & { excerpts: SourceDocument['excerpts'][number][] }
  >();
  chunks.forEach((chunk, i) => {
    const documentId = chunk.docNum ?? chunk.chunkId;
    let document = documents.get(documentId);
    if (!document) {
      const url =
        chunk.docNum && !chunk.docNum.startsWith('tool:')
          ? documentLink(corpus, chunk.docNum)
          : undefined;
      document = {
        index: documents.size + 1,
        title: chunk.docTitle?.trim() ?? '',
        documentId,
        ...(url ? { url } : {}),
        excerpts: [],
      };
      documents.set(documentId, document);
    }
    document.excerpts.push({ chunkId: chunk.chunkId, text: chunk.contentMarkdown, position: i });
  });
  return [...documents.values()];
};

// A W3C TextQuoteSelector as a stored marker carries it, or none.
const textQuote = (raw: unknown): TextQuote | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { type, exact, prefix, suffix } = raw as Record<string, unknown>;
  return type === 'TextQuoteSelector' &&
    typeof exact === 'string' &&
    exact !== '' &&
    typeof prefix === 'string' &&
    typeof suffix === 'string'
    ? { type, exact, prefix, suffix }
    : undefined;
};

// The turn's own list; a marker that does not name its excerpt and document is left out.
const storedMarkers = (raw: unknown): AnswerMarker[] | undefined => {
  const found = (Array.isArray(raw) ? (raw as unknown[]) : []).flatMap((m) => {
    if (typeof m !== 'object' || m === null) return [];
    const { marker, chunk_id: chunkId, document: documentId, quote } = m as Record<string, unknown>;
    const cited = textQuote(quote);
    return typeof marker === 'string' &&
      typeof chunkId === 'string' &&
      typeof documentId === 'string'
      ? [{ marker, chunkId, documentId, ...(cited ? { quote: cited } : {}) }]
      : [];
  });
  return found.length > 0 ? found : undefined;
};

// A turn stored with markers only on its excerpts: each leads to the excerpt as drawn.
const markersFromSources = (
  wire: readonly WireSource[],
  drawn: readonly SourceDocument[],
): AnswerMarker[] | undefined => {
  const found = wire.flatMap((source, s) =>
    (source.excerpts ?? []).flatMap((excerpt, e) => {
      const shown = drawn[s]?.excerpts[e];
      const markers: unknown = excerpt.markers;
      if (!shown || !Array.isArray(markers)) return [];
      const documentId = drawn[s]?.documentId;
      return markers
        .filter((marker): marker is string => typeof marker === 'string')
        .map((marker) => ({
          marker,
          chunkId: shown.chunkId,
          ...(documentId ? { documentId } : {}),
        }));
    }),
  );
  return found.length > 0 ? found : undefined;
};

export const figuresField = (raw: unknown) => {
  const figures = figuresFrom(raw);
  return figures.length ? { figures } : {};
};

export interface TurnSteering {
  plan?: AnswerPlan;
  refine?: RefineRequest;
}

const refineAsks: readonly string[] = ['shorter', 'longer', 'bullets', 'table', 'scope'];

export const steeringOf = (input: unknown): TurnSteering | undefined => {
  if (typeof input !== 'object' || input === null) return undefined;
  const { plan: rawPlan, refine: raw } = input as { plan?: unknown; refine?: unknown };
  const plan = planOf(rawPlan);
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const refine: RefineRequest | undefined =
    typeof r.of === 'string' && typeof r.ask === 'string' && refineAsks.includes(r.ask)
      ? {
          of: r.of,
          ask: r.ask as RefineRequest['ask'],
          ...(typeof r.scope === 'string' ? { scope: r.scope } : {}),
        }
      : undefined;
  return plan || refine ? { ...(plan ? { plan } : {}), ...(refine ? { refine } : {}) } : undefined;
};

export const followUpsField = (raw: unknown) => {
  const followUps = Array.isArray(raw)
    ? raw.filter((q): q is string => typeof q === 'string' && q.trim() !== '').slice(0, 3)
    : [];
  return followUps.length ? { followUps } : {};
};

export const planField = (raw: unknown) => {
  const plan = planOf(raw);
  return plan ? { plan } : {};
};

const answerFromMessage = (message: ApiMessage, corpus?: CorpusProfile): AnswerData => {
  if (message.failure)
    return {
      text: '',
      status: 'failed',
      created: message.created,
      ...(message.task ? { runId: message.task } : {}),
      failure: { kind: failureKind(message.failure.code) },
    };
  const keptMarkers = storedMarkers(message.markers);
  const stored = {
    text: message.text,
    status: message.stopped === true ? ('aborted' as const) : ('complete' as const),
    created: message.created,
    ...(message.task ? { runId: message.task } : {}),
    ...figuresField(message.figures),
    ...planField(message.plan),
    ...followUpsField(message.followUps),
    ...(message.noAnswer === true || message.no_answer === true ? { noAnswer: true } : {}),
  };
  if (message.sources && message.sources.length > 0) {
    const sources = message.sources.map((s, at) => sourceFromWire(s, corpus, at));
    const markers = keptMarkers ?? markersFromSources(message.sources, sources);
    return { ...stored, sources, ...(markers ? { markers } : {}) };
  }
  if (message.chunks.length > 0) {
    const sources = fromChunks(message.chunks, corpus);
    return { ...stored, sources, ...(keptMarkers ? { markers: keptMarkers } : {}) };
  }
  return stored;
};

const maxThreadTitle = 120;

/** A new thread's name: the first line, its spaces as one (genki's titleOf keeps them), at most 120 characters. */
const threadTitle = (question: string) => {
  const line = [...(question.trim().split('\n')[0] ?? '').replace(/\s+/g, ' ').trim()];
  if (line.length <= maxThreadTitle) return line.join('');
  const cut = line.slice(0, maxThreadTitle - 1).join('');
  return `${cut.trimEnd()}…`;
};

/**
 * The latest attempt per question, as kunnskapsassistenten's `withoutRetriedAttempts`: genki stores
 * a retry as a new turn, so a reload would show a retried question two or three times.
 */
const withoutRetriedAttempts = (messages: readonly ApiMessage[]): ApiMessage[] => {
  const question = (m: ApiMessage) => {
    const refined = (m.input as { refine?: { of?: unknown } } | undefined)?.refine?.of;
    const text = m.text.trim().replace(/\s+/g, ' ');
    return typeof refined === 'string' ? `${text}\u0000${refined}` : text;
  };
  const asked = messages.flatMap((m, at) => (m.role === 'user' ? [at] : []));
  const retried = new Set(
    asked.filter((at, i) => {
      const now = messages[at];
      const next = messages[asked[i + 1] ?? -1];
      return now !== undefined && next !== undefined && question(next) === question(now);
    }),
  );
  const kept: ApiMessage[] = [];
  let dropping = false;
  messages.forEach((m, at) => {
    if (m.role === 'user') dropping = retried.has(at);
    if (!dropping) kept.push(m);
  });
  return kept;
};

export interface GenkiApiOptions {
  /** genki's API, with `headers`, or a proxy that adds the key, such as a dev server's `/genki`. */
  baseUrl: string;
  tenant: string;
  /**
   * The profile the assistant is drawn with, `profileOf(layout, own)` when the layout carries one,
   * so the fields, the collections' names and a stored answer's links are in its words too.
   */
  profile?: AssistantProfile | undefined;
  /** genki names variants in the language asked for. */
  language?: string | undefined;
  /** The host's credentials, such as the person's Bearer token, asked for before every request. */
  headers?: (() => Record<string, string> | Promise<Record<string, string>>) | undefined;
  /** Sends every request, the stream's too; the global `fetch` without it. */
  fetch?: typeof fetch | undefined;
  /** Called when any request finds the host's sign-in ended. */
  onSignedOut?: (() => void) | undefined;
}

export interface GenkiApi extends AssistantApi {
  sendFeedback(feedback: AssistantFeedback): Promise<void>;
  renameThread(thread: ThreadRow, title: string): Promise<void>;
  deleteThread(thread: ThreadRow): Promise<void>;
  projects: ProjectsApi;
  /** «Egne dokumenter» in projects, for a service whose interface gives `ownDocuments`. */
  projectDocuments(limits: { maxBytes: number }): ProjectDocumentsApi;
  /** «Dine dokumenter», for a service whose interface gives `ownDocuments`. */
  keptDocuments(limits: { maxBytes: number }): KeptDocumentsApi;
  documentFile(
    documentId: string,
    signal: AbortSignal,
    excerpt?: { file?: string },
  ): Promise<DocumentFile | undefined>;
}

type FileAnswer =
  | { kind: 'original'; mediaType: string }
  | { kind: 'source'; url: string; mediaType: string | null }
  | { kind: 'served'; mediaType: string; source: string };

const pdfType = (mediaType: string | null | undefined) =>
  (mediaType?.split(';')[0] ?? '').trim().toLowerCase() === 'application/pdf';

const httpError = async (response: Response) => {
  let detail = response.statusText;
  let code: string | undefined;
  try {
    const body = (await response.json()) as {
      title?: string;
      error?: string;
      detail?: string;
      code?: unknown;
    };
    detail = body.detail ?? body.title ?? body.error ?? detail;
    if (typeof body.code === 'string') code = body.code;
  } catch {
    // Not JSON; the status says enough.
  }
  return new HttpError(response.status, `${response.status} ${detail}`, code);
};

/** A file's bytes in base64, a slice at a time so a large file does not overflow the call stack. */
export const base64Of = (bytes: Uint8Array) => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

/** A file as `genai_documents` takes it. */
const sent = async (file: File) => ({
  name: file.name,
  mediaType: file.type,
  data: base64Of(new Uint8Array(await file.arrayBuffer())),
});

export const createGenkiApi = ({
  baseUrl,
  tenant,
  profile,
  language = 'nb',
  headers,
  fetch: given,
  onSignedOut,
}: GenkiApiOptions): GenkiApi => {
  const request: typeof fetch = async (input, init) => {
    const response = await (given ?? fetch)(input, init);
    if (onSignedOut && (await isSignedOut(response))) onSignedOut();
    return response;
  };
  // Every request, the stream's too: the host's headers, with the request's own over them.
  const send: typeof fetch = async (input, init) => {
    if (!headers) return request(input, init);
    const merged = new Headers(await headers());
    new Headers(init?.headers).forEach((value, name) => merged.set(name, value));
    return request(input, { ...init, headers: merged });
  };
  // The assistant shows «Husket · Angre» under an answer, so only its turns may teach memory.
  const askClient = createClient({
    baseUrl,
    fetch: (input, init) => {
      const merged = new Headers(init?.headers);
      merged.set('genai-memory', 'learn');
      if (!merged.has('accept-language')) merged.set('accept-language', language);
      return send(input, { ...init, headers: merged });
    },
  });
  const corpusProfile = (key: string | undefined) => (key ? profile?.corpora?.[key] : undefined);
  // A thread that names no collection is read in the profile's, when it describes only one.
  const threadProfile = (key: string | undefined) => {
    if (key) return corpusProfile(key);
    const described = Object.values(profile?.corpora ?? {});
    return described.length === 1 ? described[0] : undefined;
  };

  const getJson = async <T>(path: string): Promise<T> => {
    const response = await send(`${baseUrl}${path}`, {
      headers: { Accept: 'application/json', 'Accept-Language': language },
    });
    if (!response.ok) throw await httpError(response);
    return (await response.json()) as T;
  };

  // A filter goes in the address, so one too long for genki fails here, before any request.
  const getFiltered = <T>(route: string, query: URLSearchParams) => {
    const path = `${route}?${query}`;
    const length = `${baseUrl}${path}`.length;
    if (length > FACETS_URL_LIMIT)
      return Promise.reject(
        new HttpError(431, `${route} address of ${length} characters, over ${FACETS_URL_LIMIT}`),
      );
    return getJson<T>(path);
  };

  // A shared collection's facets are asked under its owner's tenant, as a question is.
  const getFacets = <T>(dataset: DatasetRef, fields: string, filter?: FilterSet | object) =>
    getFiltered<T>(
      '/api/facets',
      new URLSearchParams({
        tenant: dataset.tenant || tenant,
        'dataset-config-key': dataset.key,
        fields,
        ...(filter ? { filter: JSON.stringify(filter) } : {}),
      }),
    );

  const aboutCache = new Map<string, Promise<readonly string[] | undefined>>();

  const sendJson = async (method: string, path: string, body?: unknown) => {
    const response = await send(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await httpError(response);
  };
  const conversationPath = (thread: ThreadRow) =>
    `/api/conversations/${encodeURIComponent(thread.id)}`;
  const sendForJson = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await send(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await httpError(response);
    return (await response.json()) as T;
  };
  const projectPath = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
  const moveThread = (threadId: string, projectId: string | null) =>
    sendJson('PUT', `/api/conversations/${encodeURIComponent(threadId)}/project`, { projectId });
  const projects: ProjectsApi = {
    list: async () =>
      (await getJson<{ projects: ApiProject[] }>('/api/projects')).projects.map(projectOf),
    create: async (input) =>
      projectOf(
        (await sendForJson<{ project: ApiProject }>('POST', '/api/projects', input)).project,
      ),
    update: async (id, input) =>
      projectOf(
        (await sendForJson<{ project: ApiProject }>('PUT', projectPath(id), input)).project,
      ),
    remove: async (id) => {
      const body = await sendForJson<{ threads?: number }>('DELETE', projectPath(id));
      return { threads: body.threads ?? 0 };
    },
    moveThread,
  };
  const memoryPath = (service: string, id?: string) =>
    `/api/memory${id === undefined ? '' : `/${encodeURIComponent(id)}`}?service=${encodeURIComponent(service)}`;
  const memory: MemoryApi = {
    load: async (service) => {
      try {
        return await getJson<MemoryView>(memoryPath(service));
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) return undefined;
        throw error;
      }
    },
    saveAbout: (service, about) =>
      sendJson('PUT', `/api/memory/about?service=${encodeURIComponent(service)}`, about),
    setRemember: (service, remember) =>
      sendJson('PUT', `/api/memory/settings?service=${encodeURIComponent(service)}`, { remember }),
    edit: (service, id, text) => sendJson('PATCH', memoryPath(service, id), { text }),
    forget: (service, id) => sendJson('DELETE', memoryPath(service, id)),
    forgetAll: (service) => sendJson('DELETE', memoryPath(service)),
  };
  /** The rows of one place genki keeps documents in: a project's, or «Dine dokumenter». */
  const keptPlace = (path: string) => ({
    list: async () => (await getJson<{ data: KeptDocument[] }>(path)).data.map(ownDocumentOf),
    upload: async (file: File) => {
      const body = new FormData();
      body.append('file', file, file.name);
      const response = await send(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body,
      });
      if (!response.ok) throw new DocumentUploadError(uploadErrorOf(await httpError(response)));
      return ownDocumentOf((await response.json()) as KeptDocument);
    },
    remove: (id: string) => sendJson('DELETE', `${path}/${encodeURIComponent(id)}`),
  });
  const projectDocuments = ({ maxBytes }: { maxBytes: number }): ProjectDocumentsApi => ({
    maxBytes,
    list: (projectId) => keptPlace(`${projectPath(projectId)}/documents`).list(),
    upload: (projectId, file) => keptPlace(`${projectPath(projectId)}/documents`).upload(file),
    remove: (projectId, id) => keptPlace(`${projectPath(projectId)}/documents`).remove(id),
    saveAnswer: async (projectId, threadId, runId) =>
      ownDocumentOf(
        await sendForJson<KeptDocument>('POST', `${projectPath(projectId)}/documents/answers`, {
          conversation: threadId,
          task: runId,
        }),
      ),
  });
  const keptDocuments = ({ maxBytes }: { maxBytes: number }): KeptDocumentsApi => ({
    maxBytes,
    ...keptPlace('/api/kept-documents'),
  });

  const fileDataset = (documentId: string) => {
    const [qualifier, ...rest] = documentId.split('::');
    if (rest.length > 0) return { dataset: qualifier, doc: rest.join('::') };
    const keys = Object.keys(profile?.corpora ?? {});
    return keys.length === 1 ? { dataset: keys[0], doc: documentId } : undefined;
  };

  return {
    documentFile: async (documentId, signal, excerpt) => {
      const place = fileDataset(documentId);
      if (!place?.dataset || !place.doc) return undefined;
      const dataset = place.dataset.split('/').map(encodeURIComponent).join('/');
      const base = `${baseUrl}/api/datasets/${dataset}/documents/${encodeURIComponent(place.doc)}/file`;
      const address = excerpt?.file ? `${base}?file=${encodeURIComponent(excerpt.file)}` : base;
      const response = await send(address, { headers: { Accept: 'application/json' }, signal });
      if (response.status === 404) return undefined;
      if (!response.ok) throw await httpError(response);
      const answer = (await response.json()) as FileAnswer;
      if (answer.kind === 'served' && pdfType(answer.mediaType))
        return { url: address, mediaType: 'application/pdf', source: answer.source };
      if (answer.kind === 'original' && pdfType(answer.mediaType))
        return { url: base, mediaType: 'application/pdf' };
      // A source's own address is never framed (ADR 0066): many sites forbid it.
      return undefined;
    },
    sendFeedback: async ({ runId, rating, reasons, comment }) => {
      if (!runId) throw new HttpError(400, 'the answer has no run to rate');
      await sendJson('POST', '/api/feedback', {
        task: runId,
        rating,
        ...(reasons.length > 0 ? { reasons: [...reasons] } : {}),
        ...(comment ? { comment } : {}),
      });
    },
    answerDocument: async (threadId, runId, format) => {
      const response = await send(
        `${baseUrl}/api/conversations/${encodeURIComponent(threadId)}/answers/${encodeURIComponent(runId)}/document?format=${format}`,
        { headers: { 'Accept-Language': language } },
      );
      if (!response.ok) throw await httpError(response);
      const named = /filename\*=UTF-8''([^;]+)/.exec(
        response.headers.get('content-disposition') ?? '',
      )?.[1];
      let name = `svar.${format}`;
      try {
        if (named) name = decodeURIComponent(named);
      } catch {
        name = `svar.${format}`;
      }
      return { blob: await response.blob(), name };
    },
    renameThread: (thread, title) => sendJson('PUT', conversationPath(thread), { title }),
    deleteThread: (thread) => sendJson('DELETE', conversationPath(thread)),
    projects,
    memory,
    projectDocuments,
    keptDocuments,

    loadModels: async () => (await getJson<{ data: ModelRow[] }>('/v1/models')).data,

    // Every page, not the first 100: the list has no «Vis flere».
    loadThreads: async () => {
      const all: ApiConversation[] = [];
      for (let page = 0; page < 50; page += 1) {
        const body = await getJson<{ conversations: ApiConversation[]; total?: number }>(
          `/api/conversations?page_size=100&page_index=${page}`,
        );
        all.push(...body.conversations);
        if (
          body.conversations.length < 100 ||
          (body.total !== undefined && all.length >= body.total)
        )
          break;
      }
      return all.map((c) => {
        const dataset = corpusOf(c.tags);
        return {
          id: c.id,
          title: c.topic ?? '',
          updatedAt: c.created,
          ...(dataset ? { dataset } : {}),
          ...(c.serviceId ? { service: c.serviceId } : {}),
          ...(c.projectId ? { projectId: c.projectId } : {}),
        };
      });
    },

    loadThread: async (id) => {
      const body = await getJson<{ conversation: ApiConversation; messages: ApiMessage[] }>(
        `/api/conversations/${encodeURIComponent(id)}`,
      );
      const corpus = corpusOf(body.conversation.tags);
      const own = threadProfile(corpus);
      const turns: Turn[] = [];
      for (const message of withoutRetriedAttempts(body.messages)) {
        if (message.role === 'user') {
          const attachments = Array.isArray(message.attachments)
            ? message.attachments.filter((name): name is string => typeof name === 'string')
            : [];
          const steering = steeringOf(message.input);
          turns.push({
            id: message.id,
            question: message.text,
            askedAt: message.created,
            ...(attachments.length ? { attachments } : {}),
            ...(steering ? { steering } : {}),
            ...(message.runState === 'running' ? { running: true } : {}),
            ...(message.runState === 'failed' || message.runState === 'cancelled'
              ? {
                  answer: {
                    text: '',
                    status: message.runState === 'failed' ? 'failed' : 'aborted',
                    created: message.created,
                    ...(message.runState === 'failed' ? { failure: { kind: 'unknown' } } : {}),
                  },
                }
              : {}),
          });
        } else if (message.role === 'assistant') {
          const last = turns.at(-1);
          // An answer after an answer is a later run for the same question: the latest stands.
          if (last) last.answer = answerFromMessage(message, own);
          else
            turns.push({
              id: message.id,
              question: '',
              askedAt: message.created,
              answer: answerFromMessage(message, own),
            });
        }
      }
      return { title: body.conversation.topic ?? '', turns, ...(corpus ? { corpus } : {}) };
    },

    loadCorpora: async () => {
      const body = await getJson<{
        datasets: { id: string; tenant?: string; name: string; description: string | null }[];
      }>('/api/datasets');
      return body.datasets.map((d) => {
        const own = corpusProfile(d.id);
        const description = own?.description ?? d.description;
        return {
          key: d.id,
          label: own?.label ?? d.name,
          ...(d.tenant ? { tenant: d.tenant } : {}),
          ...(description ? { description } : {}),
        };
      });
    },

    // The collection's multiselect fields; the profile's choice and words where it has them. A
    // field the profile does not mark integer or not is as the dataset declares it.
    loadFields: async (dataset) => {
      const body = await getJson<{
        dataset?: { filters?: { field: string; kinds?: string[]; 'value-type'?: string }[] };
      }>(`/api/datasets/${encodeURIComponent(dataset)}`);
      const offered = (body.dataset?.filters ?? []).filter((f) => f.kinds?.includes('multiselect'));
      const chosen = corpusProfile(dataset)?.fields;
      if (chosen)
        return chosen.flatMap((f) => {
          const declared = offered.find((o) => o.field === f.id);
          if (!declared) return [];
          return f.integer === undefined && declared['value-type'] === 'integer'
            ? [{ ...f, integer: true }]
            : [f];
        });
      return offered.map((f) => ({
        id: f.field,
        label: f.field,
        ...(f['value-type'] === 'integer' ? { integer: true } : {}),
      }));
    },

    // One call per field, narrowed by the other fields only: each count is «given the others».
    loadFacets: (selection, dataset, fields, lists) =>
      Promise.all(
        fields.map(async (field) => {
          const others = Object.fromEntries(
            Object.entries(selection).filter(([id]) => id !== field.id),
          );
          const body = await getFacets<{
            fields: { field: string; options: { value: string; count: number }[] }[];
          }>(dataset, field.id, filterSet(others, fields, lists));
          const options = (body.fields.find((f) => f.field === field.id)?.options ?? []).map(
            (o) => ({
              value: String(o.value),
              count: o.count,
            }),
          );
          return {
            id: field.id,
            label: field.label,
            ...(field.heading ? { heading: field.heading } : {}),
            ...(field.kind ? { kind: field.kind } : {}),
            options,
          };
        }),
      ),

    loadAbout: (dataset, documentId) => {
      const about = corpusProfile(dataset.key)?.about;
      const number = Number(documentId);
      if (!about || !Number.isInteger(number)) return Promise.resolve(undefined);
      const key = `${dataset.tenant || tenant}/${dataset.key}:${documentId}`;
      const cached = aboutCache.get(key);
      if (cached) return cached;
      const filter = {
        fields: [
          {
            field: about.idField,
            type: 'multiselect',
            'value-type': 'integer',
            'selected-options': [number],
          },
        ],
      };
      const found = getFacets<{
        fields: { field: string; options: { value: string | number; count: number }[] }[];
      }>(dataset, about.fields.join(','), filter).then(
        (body) => {
          const values = (field: string) =>
            (body.fields.find((f) => f.field === field)?.options ?? [])
              .filter((o) => o.count > 0)
              .map((o) => String(o.value))
              .join(', ');
          const line = about.fields.map(values).filter(Boolean);
          return line.length > 0 ? line : undefined;
        },
        () => undefined,
      );
      aboutCache.set(key, found);
      return found;
    },

    // Under the collection's owner, as its facets are.
    loadDocuments: (dataset, filters, page) => {
      const query = page.query?.trim();
      return getFiltered<DocumentList>(
        '/api/documents',
        new URLSearchParams({
          tenant: dataset.tenant || tenant,
          'dataset-config-key': dataset.key,
          ...(filters ? { filter: JSON.stringify(filters) } : {}),
          ...(query ? { q: query } : {}),
          limit: String(page.limit),
          offset: String(page.offset),
        }),
      );
    },

    ask: async function* (params) {
      let conversationId = params.conversationId;
      if (!conversationId) {
        const response = await send(`${baseUrl}/api/conversations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            title: threadTitle(params.question),
            'agent-id': params.model.split('__')[0],
            tags: params.dataset ? [`corpus:${params.dataset.key}`] : [],
          }),
          signal: params.signal,
        });
        // Signed out, or a project without its thread, asks nothing; else it asks without one.
        if (response.status === 401 || (!response.ok && params.projectId))
          throw await httpError(response);
        if (response.ok) {
          const body = (await response.json()) as { conversation?: { id?: string } };
          conversationId = body.conversation?.id;
          // Moved in before it shows; a failed move deletes it and asks nothing (ADR 0081).
          if (conversationId && params.projectId) {
            const made = conversationId;
            await moveThread(made, params.projectId).catch(async (error: unknown) => {
              await sendJson('DELETE', `/api/conversations/${encodeURIComponent(made)}`).catch(
                () => undefined,
              );
              throw error;
            });
          }
          if (conversationId) yield { type: 'conversation', conversationId };
        }
      }
      yield* askClient.stream(
        {
          service: params.model,
          question: params.question,
          ...(conversationId ? { conversationId } : {}),
          ...(params.filters ? { filters: params.filters } : {}),
          ...(params.dataset ? { dataset: params.dataset } : {}),
          ...(params.files?.length ? { documents: await Promise.all(params.files.map(sent)) } : {}),
          ...(params.plan ? { plan: params.plan } : {}),
          ...(params.refine ? { refine: params.refine } : {}),
          ...(params.followUps ? { followUps: true } : {}),
          ...(params.mode ? { mode: params.mode } : {}),
          ...(params.keep?.length ? { keep: [...params.keep] } : {}),
          ...(params.leftOut?.length ? { leftOut: [...params.leftOut] } : {}),
        },
        { signal: params.signal, live: true, steps: params.steps },
      );
    },

    cancel: async (taskId) => {
      await askClient.cancel(taskId).catch((error: unknown) => {
        if (error instanceof ApiError && (error.status === 404 || error.status === 409)) return;
        throw error;
      });
    },
  };
};
