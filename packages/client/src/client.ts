import { apiErrorFrom, ApiError } from './errors.js';
import { sseFrames } from './sse.js';
import type {
  Answer,
  AnswerFigure,
  AnswerPlan,
  AnswerScope,
  AnswerMarker,
  TextQuote,
  AskHandlers,
  AskRequest,
  CancelledRun,
  Conversation,
  ConversationMessage,
  ConversationPage,
  Dataset,
  DocumentList,
  DocumentListRequest,
  ExcerptRegion,
  FacetField,
  FacetRequest,
  FeedbackRequest,
  FilterField,
  ListedDocument,
  SearchedDocument,
  Service,
  Source,
  SourceCredit,
  Step,
  StreamEvent,
  StreamOptions,
} from './types.js';

const withoutTrailingSlashes = (url: string) => {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end -= 1;
  return url.slice(0, end);
};

export interface ClientOptions {
  baseUrl: string;
  apiKey?: string;
  token?: string | (() => string | Promise<string>);
  userId?: string;
  version?: number;
  actingFor?: string;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
}

export interface CallOptions {
  signal?: AbortSignal;
  userId?: string;
}

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

export const selection = (
  field: string,
  values: (string | number)[],
  options: Pick<FilterField, 'type' | 'value-type'> = {},
): FilterField => ({
  field,
  ...(options.type ? { type: options.type } : {}),
  ...(options['value-type']
    ? { 'value-type': options['value-type'] }
    : values.length > 0 && values.every((v) => typeof v === 'number')
      ? { 'value-type': 'integer' as const }
      : {}),
  'selected-options': values,
});

export const citedIndexes = (text: string): number[] => [
  ...new Set([...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))),
];

export const sourceFor = (sources: Source[], index: number) =>
  sources.find((s) => s.index === index);

const citedBy = (raw: unknown): { markers?: string[] } =>
  Array.isArray(raw) ? { markers: raw.filter((m): m is string => typeof m === 'string') } : {};

const wholePage = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

/** An http or https address that opens an element of its page, `#<id>` (issue 1351). */
const elementLink = (url: string | undefined) =>
  url !== undefined && /^https?:\/\/[^#]*#./i.test(url) ? url : undefined;

/** An excerpt's boxes on its pages, the malformed ones left out. */
const regionsOf = (raw: unknown): { regions?: ExcerptRegion[] } => {
  const regions = (Array.isArray(raw) ? raw : []).filter((r): r is ExcerptRegion => {
    if (!isRecord(r) || !Array.isArray(r.box)) return false;
    const box = r.box.filter((n) => typeof n === 'number' && n >= 0 && n <= 1);
    return (
      wholePage(r.page) !== undefined &&
      box.length === 4 &&
      r.box.length === 4 &&
      Number.isInteger(r.start) &&
      Number.isInteger(r.end)
    );
  });
  return regions.length ? { regions } : {};
};

/** An excerpt's pages and its http(s) PDF at its page, else its web page at its element. */
const pageOf = (e: Record<string, unknown>) => {
  const page = wholePage(e.page);
  const url = str(e.url);
  if (page === undefined) {
    const link = elementLink(url);
    return link === undefined ? {} : { url: link };
  }
  const end = wholePage(e.page_end);
  return {
    page,
    ...(end !== undefined && end > page ? { pageEnd: end } : {}),
    ...(url !== undefined && /^https?:\/\//i.test(url) ? { url } : {}),
    ...regionsOf(e.regions),
  };
};

const sourceOf = (raw: unknown): Source[] => {
  if (!isRecord(raw)) return [];
  const excerpts = Array.isArray(raw.excerpts)
    ? raw.excerpts.filter(isRecord).map((e) => {
        const heading = str(e.heading);
        return {
          chunkId: str(e.chunk_id) ?? '',
          text: str(e.text) ?? '',
          ...(typeof e.position === 'number' ? { position: e.position } : {}),
          ...(heading === undefined ? {} : { heading }),
          ...pageOf(e),
          ...citedBy(e.markers),
        };
      })
    : [];
  const legacy = isRecord(raw.source) ? raw.source : {};
  const url = str(raw.url);
  const documentId = str(raw.document_id);
  const excerpt = str(raw.excerpt);
  const version = str(raw.version);
  const publishedAt = str(raw.published_at);
  const publisher = str(raw.publisher);
  const documentType = str(raw.document_type);
  const concernedYear = wholePage(raw.concerned_year);
  const credit = isRecord(raw.credit) ? creditOf(raw.credit) : undefined;
  return [
    {
      ...(typeof raw.index === 'number' ? { index: raw.index } : {}),
      title: str(raw.title) ?? str(legacy.name) ?? '',
      ...(url === undefined ? {} : { url }),
      ...(documentId === undefined ? {} : { documentId }),
      excerpts,
      ...citedBy(raw.markers),
      ...(excerpt === undefined ? {} : { excerpt }),
      ...(version === undefined ? {} : { version }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(publisher === undefined ? {} : { publisher }),
      ...(documentType === undefined ? {} : { documentType }),
      ...(concernedYear === undefined ? {} : { concernedYear }),
      ...(raw.kind === 'lookup' ? { kind: 'lookup' as const } : {}),
      ...(raw.kind === 'lookup' && credit ? { credit } : {}),
      ...(raw.own === 'conversation' || raw.own === 'kept' ? { own: raw.own } : {}),
    },
  ];
};

const creditOf = (raw: Json): SourceCredit | undefined => {
  const text = str(raw.text);
  if (!text?.trim()) return undefined;
  const licence = str(raw.licence);
  const url = str(raw.url);
  return {
    text,
    ...(licence === undefined ? {} : { licence }),
    ...(url === undefined ? {} : { url }),
  };
};

const sourcesOf = (raw: unknown): Source[] => (Array.isArray(raw) ? raw.flatMap(sourceOf) : []);

const quoteOf = (raw: unknown): TextQuote | undefined => {
  if (!isRecord(raw) || raw.type !== 'TextQuoteSelector') return undefined;
  const exact = str(raw.exact);
  const prefix = typeof raw.prefix === 'string' ? raw.prefix : undefined;
  const suffix = typeof raw.suffix === 'string' ? raw.suffix : undefined;
  return exact && prefix !== undefined && suffix !== undefined
    ? { type: 'TextQuoteSelector', exact, prefix, suffix }
    : undefined;
};

const markerOf = (raw: unknown): AnswerMarker[] => {
  if (!isRecord(raw)) return [];
  const marker = str(raw.marker);
  const chunkId = str(raw.chunk_id);
  const documentId = str(raw.document);
  const quote = quoteOf(raw.quote);
  return marker === undefined || chunkId === undefined || documentId === undefined
    ? []
    : [{ marker, chunkId, documentId, ...(quote ? { quote } : {}) }];
};

// A list with no marker that names its excerpt counts as none, so `[N]` falls back to `index`.
const markersOf = (raw: unknown): AnswerMarker[] | undefined => {
  const markers = Array.isArray(raw) ? raw.flatMap(markerOf) : [];
  return markers.length > 0 ? markers : undefined;
};

const citationsOf = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((c): c is string => typeof c === 'string') : [];

const serviceOf = (raw: Json): Service => {
  const title = str(raw.title);
  const description = str(raw.description);
  const agentId = str(raw._agent_id);
  const mode = str(raw._mode);
  const statusReason = str(raw.status_reason);
  return {
    id: str(raw.id) ?? '',
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(mode === undefined ? {} : { mode }),
    default: raw._default === true,
    chat: raw._chat === true,
    ...(raw.status === 'paused' ? { status: 'paused' as const } : {}),
    ...(statusReason === undefined ? {} : { statusReason }),
    ...(Array.isArray(raw.input_fields) ? { inputFields: raw.input_fields.filter(isRecord) } : {}),
  };
};

const stepOf = (raw: Json): Step => raw as Step;

const isText = (v: unknown) => isRecord(v) && typeof v.nb === 'string' && typeof v.en === 'string';

/** `figures`: those with a title, a table and a cite line; the rest is left out. */
const figuresOf = (raw: unknown): AnswerFigure[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const figures = raw.filter(
    (f): f is AnswerFigure =>
      isRecord(f) &&
      isText(f.title) &&
      isRecord(f.table) &&
      Array.isArray(f.table.columns) &&
      Array.isArray(f.table.rows) &&
      isRecord(f.source) &&
      isText(f.source.cite),
  );
  return figures.length ? figures : undefined;
};

const texts = (raw: unknown) =>
  Array.isArray(raw)
    ? raw.filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    : [];

const yearOf = (v: unknown) => (Number.isInteger(v) ? (v as number) : undefined);

const scopeOf = (raw: unknown, subQuestions: string[]): AnswerScope | undefined => {
  if (!isRecord(raw) || typeof raw.brief !== 'string' || !raw.brief.trim()) return undefined;
  const filters = isRecord(raw.filters) ? raw.filters : {};
  const types = texts(filters.types);
  const orgs = texts(filters.orgs);
  const range = isRecord(filters.years) ? filters.years : {};
  const from = yearOf(range.from);
  const to = yearOf(range.to);
  const estimate = isRecord(raw.estimate) ? raw.estimate : {};
  const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const ambiguity = isRecord(raw.ambiguity) ? raw.ambiguity : {};
  const options = texts(ambiguity.options);
  return {
    ...(typeof raw.question === 'string' && raw.question.trim() ? { question: raw.question } : {}),
    brief: raw.brief,
    ...(typeof raw.term === 'string' && raw.term.trim() ? { term: raw.term } : {}),
    include: texts(raw.include),
    exclude: texts(raw.exclude),
    subQuestions,
    filters: {
      ...(types.length ? { types } : {}),
      ...(from !== undefined || to !== undefined
        ? {
            years: {
              ...(from === undefined ? {} : { from }),
              ...(to === undefined ? {} : { to }),
            },
          }
        : {}),
      ...(orgs.length ? { orgs } : {}),
    },
    format: raw.format === 'report' || raw.format === 'answer' ? raw.format : 'answer-table',
    estimate: { kr: amount(estimate.kr), seconds: amount(estimate.seconds) },
    ...(typeof ambiguity.question === 'string' && options.length >= 2
      ? { ambiguity: { question: ambiguity.question, options } }
      : {}),
  };
};

/** `plan`: one with at least a question; unknown fields are left out. */
export const planOf = (raw: unknown): AnswerPlan | undefined => {
  if (!isRecord(raw)) return undefined;
  const questions = texts(raw.questions);
  if (questions.length === 0) return undefined;
  const scope = isRecord(raw.scope) ? raw.scope : {};
  const types = texts(scope.types);
  const bodies = texts(scope.bodies);
  const years = Array.isArray(scope.years)
    ? scope.years.filter((y): y is number => Number.isInteger(y))
    : [];
  const columns = texts(raw.columns);
  const estimate = raw.estimateSeconds;
  const research = scopeOf(raw.research, questions);
  return {
    questions,
    scope: {
      ...(types.length ? { types } : {}),
      ...(bodies.length ? { bodies } : {}),
      ...(years.length ? { years } : {}),
    },
    ...(columns.length ? { columns } : {}),
    format: raw.format === 'bullets' || raw.format === 'table' ? raw.format : 'answer',
    depth: raw.depth === 'fast' ? 'fast' : 'thorough',
    ...(typeof estimate === 'number' && estimate > 0 ? { estimateSeconds: estimate } : {}),
    ...(research ? { research } : {}),
  };
};

/** `searched_documents`: each file's name and state; anything else in it is left out. */
const searchedOf = (raw: unknown): SearchedDocument[] | undefined =>
  Array.isArray(raw)
    ? raw.flatMap((d): SearchedDocument[] =>
        isRecord(d) &&
        typeof d.name === 'string' &&
        (d.state === 'searched' || d.state === 'reading')
          ? [{ name: d.name, state: d.state }]
          : [],
      )
    : undefined;

const followUpsOf = (raw: unknown): string[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const questions = raw.filter((q): q is string => typeof q === 'string' && q.trim() !== '');
  return questions.length ? questions : undefined;
};

class Accumulator {
  id = '';
  text = '';
  conversationId: string | undefined;
  sources: Source[] = [];
  citations: string[] = [];
  markers: AnswerMarker[] | undefined;
  noAnswer = false;
  notice: string | undefined;
  table: unknown;
  csv: string | undefined;
  figures: AnswerFigure[] | undefined;
  plan: AnswerPlan | undefined;
  searchedDocuments: SearchedDocument[] | undefined;
  followUps: string[] | undefined;
  constructor(
    public taskId: string | undefined,
    readonly serviceVersion: number | undefined,
  ) {}

  answer(): Answer {
    return {
      id: this.id,
      text: this.text,
      ...(this.conversationId === undefined ? {} : { conversationId: this.conversationId }),
      ...(this.taskId === undefined ? {} : { taskId: this.taskId }),
      ...(this.serviceVersion === undefined ? {} : { serviceVersion: this.serviceVersion }),
      sources: this.sources,
      citations: this.citations,
      ...(this.markers === undefined ? {} : { markers: this.markers }),
      noAnswer: this.noAnswer,
      ...(this.notice === undefined ? {} : { notice: this.notice }),
      ...(this.table === undefined ? {} : { table: this.table }),
      ...(this.csv === undefined ? {} : { csv: this.csv }),
      ...(this.figures === undefined ? {} : { figures: this.figures }),
      ...(this.plan === undefined ? {} : { plan: this.plan }),
      ...(this.searchedDocuments === undefined
        ? {}
        : { searchedDocuments: this.searchedDocuments }),
      ...(this.followUps === undefined ? {} : { followUps: this.followUps }),
    };
  }
}

export const createClient = (options: ClientOptions) => {
  const base = withoutTrailingSlashes(options.baseUrl);
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const headersFor = async (call: CallOptions, json: boolean): Promise<Headers> => {
    const headers = new Headers(options.headers);
    if (options.apiKey) headers.set('x-api-key', options.apiKey);
    else if (options.token) {
      const token = typeof options.token === 'function' ? await options.token() : options.token;
      headers.set('authorization', `Bearer ${token}`);
    }
    const user = call.userId ?? options.userId;
    if (user) headers.set('x-user-id', user);
    if (options.version !== undefined) headers.set('genai-version', String(options.version));
    if (options.actingFor) headers.set('genai-acting-for', options.actingFor);
    if (json) headers.set('content-type', 'application/json');
    return headers;
  };

  const send = async (
    method: string,
    path: string,
    body: unknown,
    call: CallOptions = {},
    accept = 'application/json',
  ): Promise<Response> => {
    const headers = await headersFor(call, body !== undefined);
    headers.set('accept', accept);
    const response = await doFetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(call.signal ? { signal: call.signal } : {}),
    });
    if (!response.ok) throw await apiErrorFrom(response);
    return response;
  };

  const json = async (method: string, path: string, body?: unknown, call?: CallOptions) =>
    (await (await send(method, path, body, call)).json()) as Json;

  const query = (params: Record<string, string | number | undefined>) => {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) search.set(k, String(v));
    const text = search.toString();
    return text ? `?${text}` : '';
  };

  const bodyFor = (request: AskRequest, extra: Json = {}): Json => ({
    model: request.service,
    messages: request.messages ?? [{ role: 'user', content: request.question ?? '' }],
    ...(request.conversationId ? { conversation_id: request.conversationId } : {}),
    ...(request.newConversation ? { genai_conversation: true } : {}),
    ...(request.filters ? { filters: request.filters } : {}),
    ...(request.leftOut?.length ? { genai_left_out: request.leftOut } : {}),
    ...(request.dataset
      ? { tenant: request.dataset.tenant, dataset_config_key: request.dataset.key }
      : {}),
    ...(request.input ? { input: request.input } : {}),
    ...(request.overrides ? { overrides: request.overrides } : {}),
    ...(request.documents?.length
      ? {
          genai_documents: request.documents.map((d) => ({
            name: d.name,
            media_type: d.mediaType,
            data: d.data,
          })),
        }
      : {}),
    ...(request.plan ? { genai_plan: request.plan } : {}),
    ...(request.refine ? { genai_refine: request.refine } : {}),
    ...(request.followUps ? { genai_follow_ups: true } : {}),
    ...(request.research ? { genai_research: true } : {}),
    ...(request.mode ? { genai_mode: request.mode } : {}),
    ...(request.keep?.length ? { genai_keep: request.keep } : {}),
    ...extra,
  });

  const taskOf = (response: Response) => response.headers.get('genai-task') ?? undefined;
  const versionOf = (response: Response) => {
    const raw = response.headers.get('genai-service-version');
    return raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
  };

  async function* stream(
    request: AskRequest,
    streamOptions: StreamOptions = {},
  ): AsyncGenerator<StreamEvent, void> {
    const response = await send(
      'POST',
      '/v1/chat/completions',
      bodyFor(request, {
        stream: true,
        ...((streamOptions.live ?? true) ? { genai_stream: 'live' } : {}),
        ...(streamOptions.steps ? { genai_steps: true } : {}),
      }),
      streamOptions.signal ? { signal: streamOptions.signal } : {},
      'text/event-stream',
    );
    const acc = new Accumulator(taskOf(response), versionOf(response));
    if (acc.taskId !== undefined) yield { type: 'task', taskId: acc.taskId };
    let failure: ApiError | undefined;
    let lastId: string | undefined;
    const resumeDelays = streamOptions.resumeDelaysMs ?? [1_000, 2_000, 4_000];
    let attempt = 0;
    const pause = (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signal.reason as Error);
          },
          { once: true },
        );
      });
    const resumed = async (cut: unknown): Promise<Response> => {
      for (;;) {
        const delay = resumeDelays[attempt];
        attempt += 1;
        if (acc.taskId === undefined || delay === undefined) throw cut;
        await pause(delay, streamOptions.signal);
        const params = query({
          after: lastId,
          live: String(streamOptions.live ?? true),
          steps: String(streamOptions.steps ?? false),
        });
        try {
          return await send(
            'GET',
            `/v1/tasks/${encodeURIComponent(acc.taskId)}/stream${params}`,
            undefined,
            streamOptions.signal ? { signal: streamOptions.signal } : {},
            'text/event-stream',
          );
        } catch (error) {
          if (streamOptions.signal?.aborted) throw error;
          if (!(error instanceof TypeError)) throw cut;
        }
      }
    };
    const frames = async function* (): AsyncGenerator<string> {
      let current: Response = response;
      for (;;) {
        if (!current.body) throw new ApiError(502, 'The response has no body.');
        try {
          for await (const frame of sseFrames(current.body)) {
            if (frame.id !== undefined) lastId = frame.id;
            yield frame.data;
          }
          return;
        } catch (cut) {
          streamOptions.signal?.throwIfAborted();
          if (!(cut instanceof TypeError)) throw cut;
          current = await resumed(cut);
        }
      }
    };
    for await (const frame of frames()) {
      if (frame === '[DONE]') break;
      let chunk: Json;
      try {
        chunk = JSON.parse(frame) as Json;
      } catch {
        continue;
      }
      if (typeof chunk.id === 'string') acc.id = chunk.id;
      const conversationId = str(chunk.conversation_id);
      if (conversationId && acc.conversationId === undefined) {
        acc.conversationId = conversationId;
        yield { type: 'conversation', conversationId };
      }
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
      const delta = isRecord(choice) && isRecord(choice.delta) ? choice.delta : {};
      const finish = isRecord(choice) ? choice.finish_reason : undefined;
      if (chunk.retract === true) {
        acc.text = '';
        yield { type: 'retract' };
      }
      const text = str(delta.content);
      if (text) {
        acc.text += text;
        yield { type: 'text', text };
      }
      const reasoning = str(delta.reasoning_content);
      if (reasoning) yield { type: 'reasoning', text: reasoning };
      if (isRecord(chunk.genai_step)) yield { type: 'step', step: stepOf(chunk.genai_step) };
      // A stream that read its files first sends the run's task once it starts (#1316).
      const startedTask = str(chunk.genai_task);
      if (startedTask && acc.taskId === undefined) {
        acc.taskId = startedTask;
        yield { type: 'task', taskId: startedTask };
      }
      if (isRecord(chunk.genai_reading) && Array.isArray(chunk.genai_reading.documents)) {
        const documents = chunk.genai_reading.documents.filter(
          (name): name is string => typeof name === 'string',
        );
        if (documents.length) yield { type: 'reading', documents };
      }
      const searched = searchedOf(chunk.searched_documents);
      if (searched) {
        acc.searchedDocuments = searched;
        yield { type: 'searched', documents: searched };
      }
      if (Array.isArray(chunk.sources) || Array.isArray(chunk.citations)) {
        acc.sources = sourcesOf(chunk.sources);
        acc.citations = citationsOf(chunk.citations);
        acc.markers = markersOf(chunk.markers);
        yield {
          type: 'sources',
          sources: acc.sources,
          citations: acc.citations,
          ...(acc.markers === undefined ? {} : { markers: acc.markers }),
        };
      }
      if (chunk.no_answer === true) {
        acc.noAnswer = true;
        acc.notice = str(chunk.notice);
      }
      if (chunk.table !== undefined) acc.table = chunk.table;
      if (typeof chunk.csv === 'string') acc.csv = chunk.csv;
      const figures = figuresOf(chunk.figures);
      if (figures) acc.figures = figures;
      const plan = planOf(chunk.plan);
      if (plan) acc.plan = plan;
      const followUps = followUpsOf(chunk.follow_ups);
      if (followUps) {
        acc.followUps = followUps;
        yield { type: 'follow-ups', questions: followUps };
      }
      if (finish === 'error') {
        const error = isRecord(chunk.error) ? chunk.error : {};
        failure = new ApiError(
          500,
          str(error.message) ?? 'The answer failed.',
          str(error.failure_code) ?? str(error.code),
        );
      }
    }
    if (failure) throw failure;
    yield { type: 'done', answer: acc.answer() };
  }

  const ask = async (request: AskRequest, handlers?: AskHandlers): Promise<Answer> => {
    if (!handlers) {
      const response = await send('POST', '/v1/chat/completions', bodyFor(request));
      const body = (await response.json()) as Json;
      const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
      const message = isRecord(choice) && isRecord(choice.message) ? choice.message : {};
      const usage = isRecord(body.usage) ? body.usage : undefined;
      const conversationId = str(body.conversation_id);
      const taskId = taskOf(response);
      const serviceVersion = versionOf(response);
      const notice = str(body.notice);
      const csv = str(body.csv);
      const markers = markersOf(body.markers);
      const searchedDocuments = searchedOf(body.searched_documents);
      const figures = figuresOf(body.figures);
      const plan = planOf(body.plan);
      const followUps = followUpsOf(body.follow_ups);
      return {
        id: str(body.id) ?? '',
        text: str(message.content) ?? '',
        ...(conversationId === undefined ? {} : { conversationId }),
        ...(taskId === undefined ? {} : { taskId }),
        ...(serviceVersion === undefined ? {} : { serviceVersion }),
        sources: sourcesOf(body.sources),
        citations: citationsOf(body.citations),
        ...(markers === undefined ? {} : { markers }),
        noAnswer: body.no_answer === true,
        ...(notice === undefined ? {} : { notice }),
        ...(usage
          ? {
              usage: {
                promptTokens: Number(usage.prompt_tokens ?? 0),
                completionTokens: Number(usage.completion_tokens ?? 0),
                totalTokens: Number(usage.total_tokens ?? 0),
              },
            }
          : {}),
        ...(body.table === undefined ? {} : { table: body.table }),
        ...(csv === undefined ? {} : { csv }),
        ...(figures === undefined ? {} : { figures }),
        ...(plan === undefined ? {} : { plan }),
        ...(searchedDocuments === undefined ? {} : { searchedDocuments }),
        ...(followUps === undefined ? {} : { followUps }),
      };
    }
    let answer: Answer | undefined;
    for await (const event of stream(request, {
      live: true,
      steps: handlers.onStep !== undefined,
      ...(handlers.signal ? { signal: handlers.signal } : {}),
    })) {
      if (event.type === 'text') handlers.onText?.(event.text);
      else if (event.type === 'retract') handlers.onRetract?.();
      else if (event.type === 'step') handlers.onStep?.(event.step);
      else if (event.type === 'sources') handlers.onSources?.(event.sources, event.markers);
      else if (event.type === 'done') answer = event.answer;
    }
    if (!answer) throw new ApiError(502, 'The stream ended without an answer.');
    return answer;
  };

  const conversationOf = (raw: unknown): Conversation => raw as Conversation;

  const messageOf = (raw: unknown): ConversationMessage => {
    const { sources, markers, ...rest }: Json = isRecord(raw) ? raw : {};
    const read = sourcesOf(sources);
    const cited = markersOf(markers);
    return {
      ...(rest as unknown as ConversationMessage),
      ...(read.length > 0 ? { sources: read } : {}),
      ...(cited === undefined ? {} : { markers: cited }),
    };
  };

  return {
    listServices: async (call?: CallOptions): Promise<Service[]> => {
      const body = await json('GET', '/v1/models', undefined, call);
      return Array.isArray(body.data) ? body.data.filter(isRecord).map(serviceOf) : [];
    },
    ask,
    stream,
    cancel: async (taskId: string, call?: CallOptions): Promise<CancelledRun> => {
      const body = await json('POST', `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {}, call);
      return { taskId: String(body.id ?? taskId), status: String(body.status) };
    },
    conversations: {
      list: async (
        params: { pageSize?: number; pageIndex?: number; tags?: string[] } = {},
        call?: CallOptions,
      ): Promise<ConversationPage> =>
        (await json(
          'GET',
          `/api/conversations${query({
            page_size: params.pageSize,
            page_index: params.pageIndex,
            tags: params.tags?.join(','),
          })}`,
          undefined,
          call,
        )) as unknown as ConversationPage,
      create: async (
        params: { service?: string; title?: string; tags?: string[] } = {},
        call?: CallOptions,
      ): Promise<Conversation> =>
        conversationOf(
          (
            await json(
              'POST',
              '/api/conversations',
              {
                ...(params.service ? { 'agent-id': params.service } : {}),
                ...(params.title ? { title: params.title } : {}),
                ...(params.tags ? { tags: params.tags } : {}),
              },
              call,
            )
          ).conversation,
        ),
      get: async (
        id: string,
        params: { branches?: 'all'; diagnostics?: boolean } = {},
        call?: CallOptions,
      ): Promise<{ conversation: Conversation; messages: ConversationMessage[] }> => {
        const body = await json(
          'GET',
          `/api/conversations/${encodeURIComponent(id)}${query({
            branches: params.branches,
            include_diagnostics: params.diagnostics ? 'true' : undefined,
          })}`,
          undefined,
          call,
        );
        return {
          conversation: conversationOf(body.conversation),
          messages: Array.isArray(body.messages) ? body.messages.map(messageOf) : [],
        };
      },
      update: async (
        id: string,
        changes: { title?: string; tags?: string[] },
        call?: CallOptions,
      ): Promise<Conversation> =>
        conversationOf(
          (await json('PUT', `/api/conversations/${encodeURIComponent(id)}`, changes, call))
            .conversation,
        ),
      delete: async (id: string, call?: CallOptions): Promise<void> => {
        await json('DELETE', `/api/conversations/${encodeURIComponent(id)}`, undefined, call);
      },
    },
    datasets: {
      list: async (call?: CallOptions): Promise<Dataset[]> => {
        const body = await json('GET', '/api/datasets', undefined, call);
        return Array.isArray(body.datasets) ? (body.datasets as Dataset[]) : [];
      },
      get: async (id: string, call?: CallOptions): Promise<Dataset> =>
        (await json('GET', `/api/datasets/${id}`, undefined, call)).dataset as Dataset,
    },
    facets: async (request: FacetRequest, call?: CallOptions): Promise<FacetField[]> => {
      const body = await json(
        'GET',
        `/api/facets${query({
          tenant: request.tenant,
          'dataset-config-key': request.datasetConfigKey,
          fields: request.fields.join(','),
          filter: request.filter ? JSON.stringify(request.filter) : undefined,
        })}`,
        undefined,
        call,
      );
      return Array.isArray(body.fields) ? (body.fields as FacetField[]) : [];
    },
    documents: async (request: DocumentListRequest, call?: CallOptions): Promise<DocumentList> => {
      const body = await json(
        'GET',
        `/api/documents${query({
          tenant: request.tenant,
          'dataset-config-key': request.datasetConfigKey,
          filter: request.filter ? JSON.stringify(request.filter) : undefined,
          q: request.query || undefined,
          limit: request.limit,
          offset: request.offset,
        })}`,
        undefined,
        call,
      );
      return {
        documents: Array.isArray(body.documents) ? (body.documents as ListedDocument[]) : [],
        ...(typeof body.total === 'number' ? { total: body.total } : {}),
        limit: typeof body.limit === 'number' ? body.limit : 0,
        offset: typeof body.offset === 'number' ? body.offset : 0,
      };
    },
    feedback: async (request: FeedbackRequest, call?: CallOptions): Promise<void> => {
      await json(
        'POST',
        '/api/feedback',
        {
          task: request.taskId,
          rating: request.rating,
          ...(request.comment ? { comment: request.comment } : {}),
          ...(request.reasons ? { reasons: request.reasons } : {}),
        },
        call,
      );
    },
  };
};

export type Client = ReturnType<typeof createClient>;
