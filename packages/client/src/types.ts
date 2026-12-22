export type FilterType = 'multiselect' | 'contains' | 'not-in-set';

export interface FilterField {
  field: string;
  type?: FilterType;
  'value-type'?: 'string' | 'integer';
  'selected-options': (string | number)[];
}

export interface FilterSet {
  fields: FilterField[];
}

export interface FieldError {
  path: string;
  message: string;
}

export interface InputFieldInfo {
  [key: string]: unknown;
}

export interface Service {
  id: string;
  title?: string;
  description?: string;
  agentId?: string;
  mode?: string;
  default: boolean;
  chat: boolean;
  status?: 'paused';
  statusReason?: string;
  inputFields?: InputFieldInfo[];
}

/** Where a part of an excerpt is on a page of its PDF. */
export interface ExcerptRegion {
  page: number;
  /** `[x0, y0, x1, y1]` as fractions of the page from its top left. */
  box: [number, number, number, number];
  /** The part's span of the excerpt's text, in code points, end exclusive. */
  start: number;
  end: number;
}

export interface Excerpt {
  chunkId: string;
  text: string;
  position?: number;
  /** Its own section path, levels joined by ` › `, when the index gives one. */
  heading?: string;
  /** The page of its file it starts on, the page it ends on when later, and its PDF at `page`. */
  page?: number;
  pageEnd?: number;
  url?: string;
  /** Its boxes on its PDF's pages, when the index knows them. */
  regions?: ExcerptRegion[];
  markers?: string[];
}

export interface Source {
  index?: number;
  title: string;
  url?: string;
  documentId?: string;
  excerpts: Excerpt[];
  markers?: string[];
  excerpt?: string;
  version?: string;
  publishedAt?: string;
  publisher?: string;
  documentType?: string;
  concernedYear?: number;
  kind?: 'lookup';
  credit?: SourceCredit;
  own?: 'conversation' | 'kept';
}

export interface SourceCredit {
  text: string;
  licence?: string;
  url?: string;
}

/** The words a marker rests on, found word for word in its excerpt's text (W3C TextQuoteSelector). */
export interface TextQuote {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

export interface AnswerMarker {
  marker: string;
  chunkId: string;
  documentId: string;
  /** Present when the model cited sentences of the excerpt; highlight `exact` in the excerpt. */
  quote?: TextQuote;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface Answer {
  id: string;
  text: string;
  conversationId?: string;
  taskId?: string;
  serviceVersion?: number;
  sources: Source[];
  citations: string[];
  markers?: AnswerMarker[];
  noAnswer: boolean;
  notice?: string;
  usage?: Usage;
  table?: unknown;
  csv?: string;
  figures?: AnswerFigure[];
  /** A plan to edit and start instead of an answer (`plan`). */
  plan?: AnswerPlan;
  /** The files sent in the conversation that were searched for this answer, or are still being read (#1170). */
  searchedDocuments?: SearchedDocument[];
  followUps?: string[];
}

export interface FigureText {
  nb: string;
  en: string;
}

/** A figure under an answer, made from a tool's own data (ADR 0085). */
export interface AnswerFigure {
  title: FigureText;
  table: {
    columns: { key: string; label: FigureText; numeric?: boolean }[];
    rows: Record<string, string | number | null>[];
  };
  tree?: { root: string; items: string[] };
  chart?: { bars: { label: string; value: number }[]; note?: FigureText };
  source: { cite: FigureText; credit?: FigureText; url?: string };
}

/** A research plan, as `plan` gives it and `genai_plan` takes it back. */
export interface AnswerPlan {
  questions: string[];
  scope: { types?: string[]; bodies?: string[]; years?: number[] };
  columns?: string[];
  format: 'answer' | 'bullets' | 'table';
  depth: 'fast' | 'thorough';
  estimateSeconds?: number;
  research?: AnswerScope;
}

export interface AnswerScope {
  question?: string;
  brief: string;
  term?: string;
  include: string[];
  exclude: string[];
  subQuestions: string[];
  filters: { types?: string[]; years?: { from?: number; to?: number }; orgs?: string[] };
  format: 'answer-table' | 'report' | 'answer';
  estimate: { kr: number; seconds: number };
  ambiguity?: { question: string; options: string[] };
}

/** A rewrite of an earlier answer from the excerpts it read (`genai_refine`). */
export interface RefineRequest {
  /** The task id of the answer to rewrite. */
  of: string;
  ask: 'shorter' | 'longer' | 'bullets' | 'table' | 'scope';
  scope?: string;
}

/** A file sent in the conversation, too long to read whole: searched, or still being read. */
export interface SearchedDocument {
  name: string;
  state: 'searched' | 'reading';
}

/** A file sent with a question, as `genai_documents` takes it: its bytes in base64. */
export interface QuestionDocument {
  name: string;
  mediaType: string;
  data: string;
}

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AskRequest {
  service: string;
  question?: string;
  messages?: Message[];
  conversationId?: string;
  newConversation?: boolean;
  filters?: FilterSet;
  /** Documents of the filter's selection the person took out (`genai_left_out`), from `dataset` when given. */
  leftOut?: string[];
  dataset?: { tenant: string; key: string };
  input?: Record<string, unknown>;
  overrides?: Record<string, unknown>;
  /** Files sent with the question (`genai_documents`). */
  documents?: QuestionDocument[];
  /** The edited plan this turn starts (`genai_plan`). */
  plan?: AnswerPlan;
  /** The earlier answer this turn rewrites (`genai_refine`); needs `conversationId`. */
  refine?: RefineRequest;
  followUps?: boolean;
  research?: boolean;
  mode?: string;
  keep?: string[];
}

export type Step = {
  event?: string;
  stage?: string;
  label?: string;
  tool?: string;
  iteration?: number;
  item?: number;
  items?: number;
  count?: number;
  dropped?: DroppedDocument[];
} & Record<string, unknown>;

export interface DroppedDocument {
  id: string;
  title: string;
  url?: string;
  reason: string;
}

export type StreamEvent =
  | { type: 'task'; taskId: string }
  | { type: 'conversation'; conversationId: string }
  | { type: 'text'; text: string }
  | { type: 'retract' }
  | { type: 'step'; step: Step }
  | { type: 'reasoning'; text: string }
  | { type: 'sources'; sources: Source[]; citations: string[]; markers?: AnswerMarker[] }
  /** The files sent with the question that are being read before it is answered. */
  | { type: 'reading'; documents: string[] }
  | { type: 'searched'; documents: SearchedDocument[] }
  | { type: 'follow-ups'; questions: string[] }
  | { type: 'done'; answer: Answer };

export interface StreamOptions {
  live?: boolean;
  steps?: boolean;
  signal?: AbortSignal;
  resumeDelaysMs?: readonly number[];
}

export interface AskHandlers {
  onText?(text: string): void;
  onRetract?(): void;
  onStep?(step: Step): void;
  /** `markers` when the service cites excerpts: each `[N]` and the excerpt it means. */
  onSources?(sources: Source[], markers?: AnswerMarker[]): void;
  signal?: AbortSignal;
}

export interface Conversation {
  id: string;
  topic: string | null;
  agentId: string;
  userId: string;
  tags: string[];
  created: number;
}

export interface ConversationChunk {
  chunkId: string;
  docTitle: string;
  docNum: string | null;
  contentMarkdown: string;
}

export interface ConversationMessage {
  id: string;
  text: string;
  role: string | null;
  created: number;
  tags: string[];
  filterValue: unknown;
  chunks: ConversationChunk[];
  sources?: Source[];
  markers?: AnswerMarker[];
  task?: string;
  runState?: 'running' | 'failed' | 'cancelled';
  stopped?: true;
  failure?: { code: string };
}

export interface ConversationPage {
  conversations: Conversation[];
  total: number;
  pageSize: number;
  pageIndex: number;
}

export interface FacetOption {
  value: string;
  count: number;
  selected: boolean;
}

export interface FacetField {
  field: string;
  options: FacetOption[];
}

export interface DatasetFilter {
  field: string;
  kinds: string[];
}

export interface Dataset {
  id: string;
  name: string;
  description: string | null;
  status: string;
  filters?: DatasetFilter[];
}

export interface FacetRequest {
  tenant: string;
  datasetConfigKey: string;
  fields: string[];
  filter?: FilterSet;
}

export interface DocumentListRequest {
  tenant: string;
  datasetConfigKey: string;
  filter?: FilterSet;
  /** Keeps the documents whose title, or a value of a declared filter field other than `doc_num`, holds it. */
  query?: string;
  /** 1 to 100. */
  limit?: number;
  /** A multiple of `limit`, at most 100000. */
  offset?: number;
}

export interface ListedDocument {
  id: string;
  title?: string;
  url?: string;
  /** The dataset's declared filter fields, such as the organisation and the year. */
  fields: Record<string, unknown>;
}

export interface DocumentList {
  documents: ListedDocument[];
  /** How many documents the filter and query keep, when the index counts them. */
  total?: number;
  limit: number;
  offset: number;
}

export interface FeedbackRequest {
  taskId: string;
  rating: 'up' | 'down';
  comment?: string;
  reasons?: string[];
}

export interface CancelledRun {
  taskId: string;
  status: string;
}
