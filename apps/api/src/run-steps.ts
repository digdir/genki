import { modelContextKind, usageUnits, type Event, type Part, type Usage } from '@genai/contracts';
import { mediaAttachments } from '@genai/kernel';
import { intlLocale } from '@genai/i18n';
import { builtinBlocks } from '@genai/strategy-step-flow';
import { translator as composerWords } from '@genai/ui-blocks/composer-i18n';
import { failureOf, failureReason, type RunFailure } from './failures.js';
import { requestLocale, t, type ApiKey } from './i18n/index.js';

export interface TimelineBlock {
  kind: 'quote' | 'kv' | 'list' | 'tags' | 'answer' | 'note' | 'error' | 'reasoning';
  label?: string;
  text?: string;
  rows?: [string, string][];
  items?: string[] | [string, string][];
  sources?: string[];
  calls?: true;
  usage?: true;
  media?: { id: string; mediaType: string; bytes: number }[];
}

export type StepState = 'running' | 'failed' | 'skipped' | 'partial' | 'waiting';

export interface TimelineStep {
  id: string;
  type: string;
  title: string;
  summary: string;
  at: number;
  durationSeconds?: number;
  blocks: TimelineBlock[];
  state?: StepState;
  depth?: number;
  tokens?: number;
  model?: string;
  /** Why the model call stopped, as the provider said: stop, length, tool_calls, content_filter or other. */
  finishReason?: string;
  /** The provider's category for a refusal, such as reasoning_extraction. */
  refusalCategory?: string;
  iteration?: number;
  warning?: true;
  reads?: StepRead[];
  /** The agent-loop stage, or the top-level step id of a step flow, the step belongs to. */
  phase?: string;
  phaseTitle?: string;
  role?: ModelCallRole;
  /** Kroner its model calls cost; null when any of them had no price. */
  costNok?: number | null;
  raw?: unknown;
}

export interface EvidenceEntry {
  step: string;
  read: string[];
  cited: string[];
  claims?: { checked: number; supported: number; total?: number };
}

export type AgentPhase = 'plan' | 'search' | 'assess' | 'answer';

export type ModelCallRole = 'planner' | 'checker';

let blockRoles: Map<string, ModelCallRole> | undefined;

export const modelRoleOfBlock = (ref: string): ModelCallRole | undefined => {
  blockRoles ??= (() => {
    const registry = builtinBlocks();
    const roles = new Map<string, ModelCallRole>();
    for (const r of registry.refs()) {
      const uses = (registry.get(r)?.models ?? []).map((m) => m.use);
      if (uses.length === 0) continue;
      if (uses.every((u) => u === 'planner')) roles.set(r, 'planner');
      else if (uses.every((u) => u === 'verifier' || u === 'judge')) roles.set(r, 'checker');
    }
    return roles;
  })();
  return blockRoles.get(ref);
};

const phaseTitles: Record<AgentPhase, ApiKey> = {
  plan: 'steps.phasePlan',
  search: 'steps.phaseSearch',
  assess: 'steps.phaseAssess',
  answer: 'steps.phaseAnswer',
};

const phaseOrder: AgentPhase[] = ['plan', 'search', 'assess', 'answer'];

const toolPhase = (name: string): AgentPhase =>
  name === 'plan_queries' ? 'plan' : name === 'generate_response' ? 'answer' : 'search';

const topStep = (path: string) => path.split(/[#/:]/)[0] ?? path;

const blockTitles: Record<string, ApiKey> = {
  agent: 'steps.blockAgent',
  retrieve: 'steps.blockRetrieve',
  documents: 'steps.blockDocuments',
  scope: 'steps.blockScope',
  screen: 'steps.blockScreen',
  synthesize: 'steps.blockSynthesize',
  answer: 'steps.blockAnswer',
  'source-check': 'steps.blockSourceCheck',
  model: 'steps.blockModel',
};

const blockTitle = (block: string | undefined) => {
  const key = block === undefined ? undefined : own(blockTitles, block.replace(/@.*$/, ''));
  return key ? plain(key) : undefined;
};

const settingSources: Record<string, ApiKey> = {
  platform: 'steps.settingFromPlatform',
  tenant: 'steps.settingFromTenant',
  service: 'steps.settingFromService',
  call: 'steps.settingFromCall',
};

const settingValue = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
};

export interface ReadChunk {
  id: string;
  document?: string;
  position?: number;
  page?: number;
  title?: string;
}

interface StepCost {
  microNok: number;
  unpriced: boolean;
}

export interface StepRead {
  chunks: ReadChunk[];
  auto?: true;
  request?: { chunkIds?: string[]; document?: string; chunkRange?: { from?: number; to?: number } };
}

export interface ModelTokens {
  model: string;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  costMicroNok?: number;
}

export interface RunStats {
  iterations: number;
  toolCalls: number;
  chunksRead: number;
  documents: number;
  warnings: string[];
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  costMicroNok: number;
  unpricedTokens: number;
  units?: Record<string, number>;
  unpricedUnits?: Record<string, number>;
  byModel: ModelTokens[];
  citedSources?: number;
}

const countedUnits = new Set(['input-token', 'output-token', 'cached-input-token', 'request']);

const otherUnits = (usage: Usage) =>
  Object.entries(usageUnits(usage)).filter(([unit]) => !countedUnits.has(unit));

export interface HitView {
  id: string;
  document?: string;
  position?: number;
  page?: number;
  score?: number;
  title?: string;
}

export type RunChange =
  | { kind: 'step'; step: TimelineStep }
  | { kind: 'remove'; id: string }
  | { kind: 'delta'; text: string; channel: 'answer' | 'reasoning' }
  | { kind: 'retract'; reason: 'discarded' }
  | { kind: 'status'; status: string };

export const retrievalMime = 'application/vnd.genai.retrieval+json';
export const sourcesMime = 'application/vnd.genai.sources+json';

type Data = Record<string, unknown>;

const mediaBlock = (media: { id: string; mediaType: string; bytes: number }[]): TimelineBlock[] =>
  media.length
    ? [
        {
          kind: 'list',
          label: t('steps.media'),
          items: media.map((m): [string, string] => [
            m.mediaType,
            t('steps.mediaBytes', { bytes: m.bytes, id: m.id }),
          ]),
          media: media.map(({ id, mediaType, bytes }) => ({ id, mediaType, bytes })),
        },
      ]
    : [];

const mediaOfNotice = (value: unknown) =>
  Array.isArray(value)
    ? value.flatMap((m) => {
        const v = (m ?? {}) as Record<string, unknown>;
        return typeof v.id === 'string' &&
          typeof v.mediaType === 'string' &&
          typeof v.bytes === 'number'
          ? [{ id: v.id, mediaType: v.mediaType, bytes: v.bytes }]
          : [];
      })
    : [];

const record = (v: unknown): Data =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {};

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v) : [];

const numberFormat = () => new Intl.NumberFormat(intlLocale(requestLocale()));
/** Milliseconds as seconds with one decimal, in the reader's locale: 1400 is «1,4». */
const secondsText = (ms: number) =>
  new Intl.NumberFormat(intlLocale(requestLocale()), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
export const nbCount = (n: number) => numberFormat().format(n);
/** Milliseconds as whole seconds, or tenths under ten: 78000 is «78», 400 is «0,4». */
const readingSeconds = (ms: number) =>
  new Intl.NumberFormat(intlLocale(requestLocale()), {
    maximumFractionDigits: ms < 10_000 ? 1 : 0,
  }).format(ms / 1000);
const decimal = (n: number) =>
  new Intl.NumberFormat(intlLocale(requestLocale()), { maximumFractionDigits: 2 }).format(n);

const plain = t as unknown as (key: ApiKey) => string;

const localName = (value: unknown) => {
  if (typeof value === 'string') return value || undefined;
  const names = record(value);
  return str(names[requestLocale()]) ?? str(names.nb) ?? str(names.en);
};

const readers = {
  docling: 'steps.readingByDocling',
  'text-layer': 'steps.readingByTextLayer',
  mammoth: 'steps.readingByMammoth',
  html: 'steps.readingByHtml',
} as const;

/** How the worker read one file, as its `took.json` said; an old worker said nothing. */
const howRead = (file: Data) => {
  const by = str(file.by);
  const reader = by && by in readers ? readers[by as keyof typeof readers] : undefined;
  if (!reader) return plain('steps.readingByWorker');
  const readMs = num(file.readMs);
  const queuedMs = num(file.queuedMs);
  const busy = num(file.busyWaits) ?? 0;
  return [
    plain(reader),
    ...(readMs === undefined ? [] : [`${readingSeconds(readMs)} s`]),
    ...(queuedMs === undefined
      ? []
      : [t('steps.readingQueued', { seconds: readingSeconds(queuedMs) })]),
    ...(busy > 0 ? [t('steps.readingBusy', { count: busy })] : []),
  ].join(' · ');
};

const round = (seconds: number) => Math.max(0, Math.round(seconds * 100) / 100);

const stopKeys: Record<
  string,
  | 'steps.stop_stop'
  | 'steps.stop_tool_calls'
  | 'steps.stop_length'
  | 'steps.stop_content_filter'
  | 'steps.stop_other'
> = {
  stop: 'steps.stop_stop',
  tool_calls: 'steps.stop_tool_calls',
  length: 'steps.stop_length',
  content_filter: 'steps.stop_content_filter',
  other: 'steps.stop_other',
};

/** A finish reason in plain words, with the provider's category after a refusal. */
const stopText = (reason: string, category: string | undefined) => {
  const key = stopKeys[reason];
  const text = key ? t(key) : reason;
  return category ? t('steps.stopWithCategory', { reason: text, category }) : text;
};

const counted = (
  key:
    | 'steps.hits'
    | 'steps.searches'
    | 'steps.chunks'
    | 'steps.documents'
    | 'steps.sources'
    | 'steps.uncitedBlocks'
    | 'steps.gapsFilled'
    | 'steps.adjustedDeadMarkers',
  n: number,
) => t(key, { count: n });

const quoted = (texts: string[], max = 3) =>
  texts
    .slice(0, max)
    .map((x) => `«${x}»`)
    .join(', ') + (texts.length > max ? ', …' : '');

const skipReasons: Record<string, ApiKey> = {
  unsupported_type: 'runs.skipUnsupportedType',
  outside_access: 'runs.skipOutsideAccess',
  conversion_failed: 'runs.skipConversionFailed',
};

const reasonText = (document: string, reason: string) => {
  if (reason === 'no_text')
    return /\.pdf$/i.test(document) ? t('runs.skipScannedPdf') : t('runs.skipNoText');
  const key = skipReasons[reason];
  return key ? plain(key) : reason;
};

const warningTexts: [RegExp, (m: RegExpMatchArray) => string][] = [
  [
    /^skipped org auto-filter on (.+): dataset lacks a multiselect field$/,
    (m) => t('runs.warnOrgField', { field: m[1] ?? '' }),
  ],
  [/^skipped org auto-filter: (engine lacks facets|no facets)$/, () => t('runs.warnOrgFacets')],
  [
    /^skipped (.+) search: dataset lacks profile (.+)$/,
    (m) => t('runs.warnProfileMissing', { search: m[1] ?? '', profile: m[2] ?? '' }),
  ],
  [
    /^no configured profile on dataset, searching (.+)$/,
    (m) => t('runs.warnNoProfile', { profile: m[1] ?? '' }),
  ],
  [/^skipped doc-title fan-out: engine lacks range$/, () => t('runs.warnDocTitles')],
  [
    /^skipped auto-filter on (.+): engine lacks (.+)$/,
    (m) => t('runs.warnAutoFilter', { field: m[1] ?? '' }),
  ],
];

export const warningText = (warning: string) => {
  for (const [pattern, text] of warningTexts) {
    const m = warning.match(pattern);
    if (m) return text(m);
  }
  return undefined;
};

const searchStrategies: Record<string, () => string> = {
  content: () => t('steps.searchByContent'),
  metadata: () => t('steps.searchByMetadata'),
  phrase: () => t('steps.searchByPhrase'),
  'doc-title': () => t('steps.searchByDocTitle'),
};

const searchFailures: Record<string, (search: string) => string> = {
  timeout: (search) => t('steps.searchTimedOut', { search }),
  'query-too-long': (search) => t('steps.searchQueryTooLong', { search }),
  'text-unavailable': (search) => t('steps.searchTextUnavailable', { search }),
  'vector-unavailable': (search) => t('steps.searchVectorUnavailable', { search }),
};

const own = <T>(map: Record<string, T>, key: string) =>
  Object.hasOwn(map, key) ? map[key] : undefined;

/** "innholdssøket tok for lang tid, metadatasøket feilet" from the agent loop's failed strategies. */
const failedSearchText = (failed: unknown) => {
  const lines = (Array.isArray(failed) ? failed : []).flatMap((item) => {
    const { strategy, reason } = record(item);
    if (typeof strategy !== 'string') return [];
    const search =
      own(searchStrategies, strategy)?.() ?? t('steps.searchByOther', { name: strategy });
    return [searchFailureText(search, reason)];
  });
  return lines.length ? lines.join(', ') : undefined;
};

const searchFailureText = (search: string, reason: unknown) =>
  own(searchFailures, String(reason))?.(search) ?? t('steps.searchErred', { search });

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

const stepStatus: Record<string, ApiKey> = {
  started: 'steps.running',
  done: 'runs.stepDone',
  skipped: 'runs.stepSkipped',
  defaulted: 'runs.stepDefaulted',
};

const depthOf = (path: unknown) =>
  typeof path === 'string' ? (path.match(/#\d+/g)?.length ?? 0) : 0;

const loopOf = (path: unknown) => (typeof path === 'string' ? path.replace(/#\d+$/, '') : '');

const toolTitles: Record<string, [string, ApiKey]> = {
  search: ['search', 'steps.toolSearch'],
  read_chunks: ['read', 'steps.toolRead'],
  plan_queries: ['plan', 'steps.toolPlan'],
  rerank_results: ['tool', 'steps.toolRerank'],
  generate_response: ['model', 'steps.toolGenerate'],
  inspect_filters: ['tool', 'steps.toolInspect'],
  source_facts: ['tool', 'steps.toolSourceFacts'],
  service_facts: ['tool', 'steps.toolServiceFacts'],
  use_skill: ['tool', 'steps.toolSkill'],
};

const toolKind = (name: string): [string, string] => {
  const known = toolTitles[name];
  return known ? [known[0], plain(known[1])] : ['tool', t('steps.toolOther', { name })];
};

const lookup = (keys: Record<string, ApiKey>, value: string) => {
  const key = keys[value];
  return key ? plain(key) : value;
};

const readSignals: Record<string, ApiKey> = {
  'support-found': 'steps.readSupport',
  'gap-remaining': 'steps.readGap',
  conflicting: 'steps.readConflicting',
  unclear: 'steps.readUnclear',
};

const gateStatus: Record<string, ApiKey> = {
  sufficient: 'steps.gateSufficient',
  insufficient: 'steps.gateInsufficient',
  partial: 'steps.gatePartial',
};

const gateSources: Record<string, ApiKey> = {
  'shadow-read-signals': 'steps.gateByReadCheck',
  'llm-sufficiency-gate': 'steps.gateByModel',
  'response-validation': 'steps.gateByAnswerCheck',
  'grounding-gate': 'steps.gateByGrounding',
};

const nextMoves: Record<string, ApiKey> = {
  're-search': 'steps.nextReSearch',
  'read-more': 'steps.nextReadMore',
  finalize: 'steps.nextFinalize',
  'ask-clarification': 'steps.nextClarify',
  grounding: 'steps.nextGrounding',
};

const verifierOutcomes: Record<string, ApiKey> = {
  answer: 'steps.verifierAnswer',
  partial: 'steps.verifierPartial',
  'not-covered': 'steps.verifierNotCovered',
};

const citationActions: Record<string, ApiKey> = {
  keep: 'steps.citationsKeep',
  'carry-through': 'steps.citationsCarry',
  decline: 'steps.citationsDecline',
};

const hitsOf = (value: unknown): HitView[] =>
  (Array.isArray(value) ? value : []).flatMap((h) => {
    const r = record(h);
    const id = str(r.id) ?? str(r.chunkId);
    if (!id) return [];
    const document = str(r.document);
    const position = num(r.position);
    const page = num(r.page);
    const score = num(r.score);
    const title = str(r.title);
    return [
      {
        id,
        ...(document ? { document } : {}),
        ...(position === undefined ? {} : { position }),
        ...(page === undefined ? {} : { page }),
        ...(score === undefined ? {} : { score }),
        ...(title ? { title } : {}),
      },
    ];
  });

const filterTags = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).flatMap((f) => {
    const r = record(f);
    const field = str(r.field);
    const values = [
      ...strings(r.selectedOptions),
      ...strings(r.selected_options),
      ...strings(r.values),
    ];
    return field ? [`${field}: ${values.join(', ')}`] : [];
  });

const detectionUses: Record<
  string,
  'steps.detectedHint' | 'steps.detectedBoost' | 'steps.detectedFilter'
> = {
  hint: 'steps.detectedHint',
  boost: 'steps.detectedBoost',
  filter: 'steps.detectedFilter',
};

const detectionTags = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).flatMap((d) => {
    const r = record(d);
    const field = str(r.field);
    const key = detectionUses[str(r.use) ?? ''];
    const values = strings(r.values).join(', ');
    return field && key && values ? [t(key, { field, values })] : [];
  });

const hitLabel = (h: HitView) => h.title ?? h.document ?? h.id;

const hitMeta = (h: HitView) =>
  [
    h.score === undefined ? '' : t('steps.relevance', { score: decimal(h.score) }),
    h.position === undefined ? '' : t('steps.part', { part: h.position + 1 }),
  ]
    .filter(Boolean)
    .join(' · ');

const listed = (values: number[]) => [...new Set(values)].sort((a, b) => a - b).join(', ');

const readMeta = (chunks: HitView[]) => {
  const parts = chunks.flatMap((c) => (c.position === undefined ? [] : [c.position + 1]));
  const pages = chunks.flatMap((c) => (c.page === undefined ? [] : [c.page]));
  return [
    counted('steps.chunks', chunks.length),
    parts.length ? t('steps.parts', { parts: listed(parts), count: new Set(parts).size }) : '',
    pages.length ? t('steps.pages', { pages: listed(pages), count: new Set(pages).size }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
};

const readRequest = (value: unknown): StepRead['request'] => {
  const r = record(value);
  const chunkIds = strings(r.chunkIds);
  const document = str(r.document);
  const range = record(r.chunkRange);
  const from = num(range.from);
  const to = num(range.to);
  const chunkRange = {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
  if (!chunkIds.length && !document) return undefined;
  return {
    ...(chunkIds.length ? { chunkIds } : {}),
    ...(document ? { document } : {}),
    ...(Object.keys(chunkRange).length ? { chunkRange } : {}),
  };
};

const textOf = (parts: Part[]) =>
  parts
    .flatMap((p) => (p.body.kind === 'text' && p.mime !== sourcesMime ? [p.body.text] : []))
    .join('');

const jsonOf = (parts: Part[], mime: string) => {
  const part = parts.find((p) => p.mime === mime && p.body.kind === 'json');
  return part?.body.kind === 'json' ? part.body.json : undefined;
};

const sourceTitles = (parts: Part[]) =>
  (Array.isArray(record(jsonOf(parts, sourcesMime)).sources)
    ? (record(jsonOf(parts, sourcesMime)).sources as unknown[])
    : []
  ).flatMap((s) => {
    const r = record(s);
    const title = str(r.title) ?? strings(r.headers)[0] ?? str(r.document) ?? str(r.chunkId);
    return title ? [title.replace(/^#+\s*/, '')] : [];
  });

const sourceDocuments = (parts: Part[]) => {
  const list = record(jsonOf(parts, sourcesMime)).sources;
  return new Set(
    (Array.isArray(list) ? list : []).map((s) => {
      const r = record(s);
      return str(r.document) ?? str(r.url) ?? str(r.title) ?? str(r.chunkId);
    }),
  ).size;
};

export const citedChunks = (parts: Part[]) => [
  ...new Set(
    parts.flatMap((p) =>
      (Array.isArray(p.meta?.citations) ? (p.meta.citations as unknown[]) : []).flatMap((c) => {
        const chunkId = str(record(c).chunkId);
        return chunkId ? [chunkId] : [];
      }),
    ),
  ),
];

const fieldRows = (value: unknown): [string, string][] =>
  Object.entries(record(value)).map(([k, v]) => [
    k,
    typeof v === 'string' ? v : Array.isArray(v) ? v.map(String).join(', ') : JSON.stringify(v),
  ]);

export interface RunMapperOptions {
  details?: boolean;
  usage?: boolean;
  startedAt?: string;
  erased?: boolean;
  mode?: string | undefined;
}

export class RunMapper {
  readonly steps: TimelineStep[] = [];
  readonly hits = new Map<string, HitView>();
  private readonly details: boolean;
  private readonly usageShown: boolean;
  private readonly erased: boolean;
  private readonly mode: string | undefined;
  private start: number | undefined;
  private prev: number | undefined;
  private out: RunChange[] = [];
  private turn: TimelineStep | undefined;
  private readonly turns = new Map<number, TimelineStep>();
  private openTools: TimelineStep[] = [];
  private pendingUsage: TimelineStep[] = [];
  private readonly flow = new Map<string, TimelineStep>();
  private readonly flowBlocks = new Map<string, string>();
  private readonly flowNames = new Map<string, string>();
  private readonly topBlocks = new Map<string, string>();
  private readonly skippedItems = new Map<string, number>();
  private readonly skippedDocs = new Set<string>();
  private readonly documents = new Set<string>();
  private readonly warnings: string[] = [];
  /** Open steps that turn partial or failed when they close, so they keep their duration and their reads. */
  private readonly stateOnClose = new Map<TimelineStep, StepState>();
  private readonly byModel = new Map<string, ModelTokens>();
  private errorStep: TimelineStep | undefined;
  private unreadableStep: TimelineStep | undefined;
  private unreadableCount = 0;
  private readonly errors: Event[] = [];
  private trigger: TimelineStep | undefined;
  private channel: 'answer' | 'reasoning' = 'answer';
  private iterations = 0;
  private toolCalls = 0;
  private chunksRead = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private cachedInputTokens = 0;
  private costMicroNok = 0;
  private unpricedTokens = 0;
  private units: Record<string, number> = {};
  private unpricedUnits: Record<string, number> = {};
  private loopPhase: AgentPhase | undefined;
  private flowPhase: string | undefined;
  private readonly turnsWithTools = new Set<TimelineStep>();
  private readonly stepCosts = new Map<TimelineStep, StepCost>();
  private carriedCost: StepCost | undefined;
  private citedSources: number | undefined;
  readonly evidence: EvidenceEntry[] = [];

  constructor(options: RunMapperOptions = {}) {
    this.details = options.details ?? false;
    this.usageShown = options.usage ?? true;
    this.erased = options.erased ?? false;
    this.mode = options.mode;
    if (options.startedAt) this.start = Date.parse(options.startedAt);
  }

  stats(): RunStats {
    return {
      iterations: this.iterations,
      toolCalls: this.toolCalls,
      chunksRead: this.chunksRead,
      documents: this.documents.size,
      warnings: [...this.warnings],
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      ...(this.cachedInputTokens ? { cachedInputTokens: this.cachedInputTokens } : {}),
      costMicroNok: this.costMicroNok,
      unpricedTokens: this.unpricedTokens,
      ...(Object.keys(this.units).length ? { units: this.units } : {}),
      ...(Object.keys(this.unpricedUnits).length ? { unpricedUnits: this.unpricedUnits } : {}),
      byModel: [...this.byModel.values()],
      ...(this.citedSources === undefined ? {} : { citedSources: this.citedSources }),
    };
  }

  private assignPhase(step: TimelineStep, phase?: AgentPhase) {
    if (this.flowPhase !== undefined) {
      step.phase = this.flowPhase;
      step.phaseTitle =
        this.flowNames.get(this.flowPhase) ??
        blockTitle(this.topBlocks.get(this.flowPhase)) ??
        this.flowPhase;
      return;
    }
    const current = phase ?? this.loopPhase;
    if (!current) return;
    step.phase = current;
    step.phaseTitle = plain(phaseTitles[current]);
  }

  private enter(phase: AgentPhase) {
    this.loopPhase = phase;
  }

  /** A model round that called no tool was the loop answering. */
  private answeredWithoutTools(turn: TimelineStep | undefined) {
    if (!turn || this.turnsWithTools.has(turn) || this.flowPhase !== undefined) return;
    if (turn.phase === 'answer') return;
    if (turn.phase !== undefined && !phaseOrder.includes(turn.phase as AgentPhase)) return;
    this.assignPhase(turn, 'answer');
    this.emit(turn);
  }

  private charge(step: TimelineStep, cost: StepCost) {
    if (!this.usageShown) return;
    const known = this.stepCosts.get(step) ?? { microNok: 0, unpriced: false };
    const total = {
      microNok: known.microNok + cost.microNok,
      unpriced: known.unpriced || cost.unpriced,
    };
    this.stepCosts.set(step, total);
    step.costNok = total.unpriced ? null : total.microNok / 1_000_000;
  }

  push(e: Event): RunChange[] {
    this.out = [];
    const ts = Date.parse(e.ts);
    this.start ??= ts;
    const prev = this.prev ?? this.start;
    const data = record(e.data);
    switch (e.type) {
      case 'kernel.task.status':
        this.status(e, ts, data);
        break;
      case 'kernel.task.input':
        this.input(e, data);
        this.reading(e, ts, data);
        break;
      case 'kernel.notice':
        this.notice(e, ts, prev, data);
        break;
      case 'x.search.error':
        this.searchError(data);
        break;
      case 'x.settings.applied':
        this.settingsApplied(e, ts, data);
        break;
      case 'kernel.part.delta':
        if (typeof data.text === 'string' && data.text)
          this.out.push({ kind: 'delta', text: data.text, channel: this.channel });
        break;
      case 'kernel.usage':
        this.usage(e, ts, prev, data);
        break;
      case 'kernel.interrupt':
        if (this.erased && data.erased === true) break;
        this.add({
          id: `e${e.seq}`,
          type: 'approval',
          title: t('runs.waiting'),
          summary: String(data.reason ?? ''),
          at: this.offset(ts),
          state: 'waiting',
          blocks: textOf(Array.isArray(data.prompt) ? (data.prompt as Part[]) : [])
            ? [{ kind: 'quote', text: textOf(data.prompt as Part[]) }]
            : [],
        });
        break;
      case 'kernel.result':
        this.result(e, ts, prev);
        break;
      case 'kernel.error':
        this.error(e, ts);
        break;
      default:
        break;
    }
    if (e.type !== 'kernel.part.delta') this.prev = ts;
    return this.out;
  }

  private offset(ms: number) {
    return round((ms - (this.start ?? ms)) / 1000);
  }

  private emit(step: TimelineStep) {
    this.out.push({ kind: 'step', step });
  }

  private add(step: TimelineStep, absorb = false) {
    if (step.phase === undefined) this.assignPhase(step);
    const added = this.place(step, absorb);
    if (this.carriedCost) {
      this.charge(added, this.carriedCost);
      this.carriedCost = undefined;
    }
    return added;
  }

  private place(step: TimelineStep, absorb: boolean) {
    if (absorb && this.pendingUsage.length) {
      const [first, ...rest] = this.pendingUsage;
      const host = first as TimelineStep;
      const tokens = this.pendingUsage.reduce((sum, s) => sum + (s.tokens ?? 0), 0);
      for (const r of rest) {
        this.steps.splice(this.steps.indexOf(r), 1);
        this.out.push({ kind: 'remove', id: r.id });
        const cost = this.stepCosts.get(r);
        if (cost) this.charge(host, cost);
      }
      const end = step.at + (step.durationSeconds ?? 0);
      const modelBlocks = this.pendingUsage.flatMap((s) => s.blocks.filter((b) => b.usage));
      Object.assign(host, step, {
        id: host.id,
        blocks: [...step.blocks, ...modelBlocks],
        at: host.at,
        durationSeconds: round(end - host.at),
        ...(tokens ? { tokens } : {}),
        ...(host.model ? { model: host.model } : {}),
      });
      if (!step.state) delete host.state;
      this.pendingUsage = [];
      this.emit(host);
      return host;
    }
    this.pendingUsage = [];
    this.steps.push(step);
    this.emit(step);
    return step;
  }

  private completed(e: Event, ts: number, prev: number, step: Omit<TimelineStep, 'id' | 'at'>) {
    return {
      id: `e${e.seq}`,
      at: this.offset(prev),
      durationSeconds: round((ts - prev) / 1000),
      ...step,
    } as TimelineStep;
  }

  private warn(text: string) {
    this.warnings.push(text);
  }

  private close(step: TimelineStep, ts: number) {
    if (step.state !== 'running') return;
    this.settle(step);
    if (step.summary === t('steps.running') || step.summary === t('steps.thinking'))
      step.summary = plain('runs.stepDone');
    step.durationSeconds ??= round(this.offset(ts) - step.at);
    this.emit(step);
  }

  private settle(step: TimelineStep) {
    const state = this.stateOnClose.get(step);
    this.stateOnClose.delete(step);
    if (state) step.state = state;
    else delete step.state;
  }

  private closeAll(ts: number) {
    for (const s of this.steps) this.close(s, ts);
    this.turn = undefined;
    this.openTools = [];
  }

  private stopAll(ts: number, state: 'failed' | 'skipped') {
    const stopped = state === 'failed' ? t('steps.stoppedByFailure') : t('steps.stopped');
    const pending = new Set([t('steps.running'), t('steps.thinking')]);
    for (const s of this.steps) {
      if (s.state !== 'running') continue;
      this.stateOnClose.delete(s);
      s.state = state;
      s.summary = !s.summary || pending.has(s.summary) ? stopped : `${s.summary} · ${stopped}`;
      s.durationSeconds ??= round(this.offset(ts) - s.at);
      this.emit(s);
    }
    this.flow.clear();
    this.turn = undefined;
    this.openTools = [];
  }

  private status(e: Event, ts: number, data: Data) {
    const status = String(data.status ?? '');
    if (status === 'queued') {
      this.trigger = this.add({
        id: `e${e.seq}`,
        type: 'trigger',
        title: t('runs.started'),
        summary: t('runs.received'),
        at: this.offset(ts),
        blocks: this.trigger?.blocks ?? [],
      });
      return;
    }
    if (status === 'completed') this.closeAll(ts);
    if (status === 'failed') this.stopAll(ts, 'failed');
    if (status === 'cancelled') {
      this.stopAll(ts, 'skipped');
      this.add({
        id: `e${e.seq}`,
        type: 'note',
        title: t('steps.stopped'),
        summary: plain('runs.failCancelled'),
        at: this.offset(ts),
        state: 'skipped',
        blocks: [],
      });
    }
    this.out.push({ kind: 'status', status });
  }

  private input(e: Event, data: Data) {
    const input = record(data.input);
    const payload = record(input.data);
    const parts = Array.isArray(input.parts) ? (input.parts as Part[]) : [];
    const question = str(payload.query) ?? textOf(parts);
    const history = Array.isArray(payload.history) ? payload.history.length : 0;
    const blocks: TimelineBlock[] = [
      ...(question ? [{ kind: 'quote' as const, text: question.slice(0, 2000) }] : []),
      ...(history
        ? [
            {
              kind: 'kv' as const,
              rows: [[t('steps.earlierMessages'), nbCount(history)]] as [string, string][],
            },
          ]
        : []),
    ];
    if (!blocks.length) return;
    if (this.trigger) {
      this.trigger.blocks = blocks;
      if (question) this.trigger.summary = t('steps.questionReceived');
      this.emit(this.trigger);
      return;
    }
    this.trigger = this.add({
      id: `e${e.seq}`,
      type: 'trigger',
      title: t('runs.started'),
      summary: t('steps.questionReceived'),
      at: 0,
      blocks,
    });
  }

  /**
   * The files the question waited on before its run started (#1316): one step at 0 s, as long as
   * the wait, and the run's steps after it, so the timeline counts from the question. The run's
   * own start and length, which Logg's list shows, stay as they are. Only the block names the
   * files, and an erased run has none; a run whose input event erasure replaced has no reading
   * step at all.
   */
  private reading(e: Event, ts: number, data: Data) {
    const reading = record(data.reading);
    const waitedMs = num(reading.waitedMs);
    const files = Array.isArray(reading.files) ? reading.files.map(record) : [];
    if (waitedMs === undefined || waitedMs < 0 || !files.length) return;
    this.start = (this.start ?? ts) - waitedMs;
    // A live view keeps a known step where it is, so «Startet» is taken out and sent again after
    // the reading, which then comes first there too.
    if (this.trigger) {
      this.trigger.at = round(this.trigger.at + waitedMs / 1000);
      this.out.push({ kind: 'remove', id: this.trigger.id });
    }
    const step: TimelineStep = {
      id: `e${e.seq}-reading`,
      type: 'reading',
      // The names are the person's words, so they are only in the block, which every view that
      // hides a run's content clears; no step title carries them.
      title: t('steps.readingFiles', { count: files.length }),
      summary: t('steps.readingWaited', {
        seconds: readingSeconds(waitedMs),
        count: files.length,
      }),
      at: 0,
      durationSeconds: round(waitedMs / 1000),
      blocks: this.erased
        ? []
        : [
            {
              kind: 'kv',
              rows: files.map((f): [string, string] => [str(f.name) ?? '', howRead(f)]),
            },
          ],
    };
    this.steps.splice(this.trigger ? this.steps.indexOf(this.trigger) : 0, 0, step);
    this.emit(step);
    if (this.trigger) this.emit(this.trigger);
  }

  private unreadable(e: Event, ts: number) {
    const last = this.steps.at(-1);
    if (last && last === this.unreadableStep) {
      this.unreadableCount += 1;
      last.summary = t('steps.unreadableSteps', { count: this.unreadableCount });
      last.durationSeconds = round(this.offset(ts) - last.at);
      return void this.emit(last);
    }
    this.unreadableCount = 1;
    this.unreadableStep = this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.contentUnavailable'),
      summary: t('steps.unreadableSteps', { count: 1 }),
      at: this.offset(ts),
      blocks: [],
    });
  }

  private rawOf(value: unknown) {
    return this.details ? { raw: value } : {};
  }

  private notice(e: Event, ts: number, prev: number, data: Data) {
    if (data.erased === true) return this.erased ? undefined : this.unreadable(e, ts);
    const event = str(data.event);
    const stage = str(data.stage);
    const kind = str(data.kind);
    // What the model got is for the audit log and the trace, not a step of the timeline.
    if (kind === modelContextKind) return;
    this.attributionSteps(e, ts, [data]);
    if (event === 'agent/iteration-started') return this.iterationStarted(e, ts, data);
    if (event === 'agent/thinking') return this.thinking(data);
    if (event === 'agent/turn-completed') return this.turnCompleted(ts, data);
    if (event === 'agent/finalized') return;
    if (event === 'tool/looked-up') return this.lookedUp(data);
    if (stage === 'tool') return this.toolStarted(e, ts, data);
    if (kind === 'retrieval') return this.retrieval(e, ts, prev, data);
    if (kind === 'read') return this.read(e, ts, prev, data);
    if (kind === 'plan') return this.plan(e, ts, prev, data);
    if (kind === 'rerank') return this.rerank(e, ts, prev, data);
    if (stage === 'rerank-failed') return this.rerankFailed(e, ts, data);
    if (kind === 'external-step') return this.externalStep(e, ts, data);
    if (stage === 'evidence') return this.evidenceStep(e, ts, prev, data);
    if (kind === 'guarantee') return this.guarantee(e, ts, data);
    if (kind === 'technique') return this.techniqueStep(e, ts, data);
    if (kind === 'step') return this.flowStep(e, ts, data);
    if (kind === 'row') return this.rowChecked(e, ts, data);
    if (kind === 'coverage') return this.coverage(e, ts, data);
    if (kind === 'screened') return this.screened(e, ts, data);
    if (stage === 'read-signal') return this.readSignal(e, ts, prev, data);
    if (stage === 'gate') return this.gate(e, ts, prev, data);
    if (stage === 'citations') return this.citations(e, ts, prev, data);
    if (stage === 'verifier') return this.verifier(e, ts, prev, data);
    if (stage === 'answer-discarded') return this.discarded(e, ts, data);
    if (stage === 'sentence-citations') return this.sentenceCitations(e, ts, prev, data);
    if (stage === 'answer-written') return this.answerWritten(e, ts, prev);
    if (stage === 'answer-truncated') return this.truncated(e, ts, data);
    if (stage === 'exhausted' || stage === 'recovered-empty') return this.exhausted(e, ts, data);
    if (stage === 'model-refused') return this.refused(e, ts, data);
    if (stage === 'time-budget') return this.timeBudget(e, ts, data);
    if (stage === 'follow-ups') return this.followUps(e, ts, data);
    if (stage === 'context-cleared') return this.contextCleared(e, ts, data);
    if (stage === 'plan-coverage') return this.planCoverage(e, ts, data);
    if (kind === 'decision') return this.decision(e, ts, data);
    if (kind === 'documents') return this.documentsFound(e, ts, prev, data);
    if (kind === 'route')
      return void this.add({
        id: `e${e.seq}`,
        type: 'note',
        title: t('steps.routed'),
        summary: str(data.queue)
          ? t('steps.toQueue', { queue: String(data.queue) })
          : t('steps.routed'),
        at: this.offset(ts),
        blocks: [],
        ...this.rawOf(data),
      });
    const message = str(data.message) ?? str(data.text);
    if (message)
      return void this.add({
        id: `e${e.seq}`,
        type: 'note',
        title: t('runs.message'),
        summary: message,
        at: this.offset(ts),
        blocks: [],
      });
    if (Array.isArray(data.warnings) || Array.isArray(data.skipped)) return;
    this.add({
      id: `e${e.seq}`,
      type: event ?? stage ?? kind ?? 'notice',
      title: t('steps.unknownEvent'),
      summary: event ?? stage ?? kind ?? t('steps.unnamedEvent'),
      at: this.offset(ts),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private documentsFound(e: Event, ts: number, prev: number, data: Data) {
    this.enter('search');
    const unmatched = strings(data.unmatched);
    const note = unmatched.length
      ? t('steps.filterUnmatched', { values: unmatched.join(', ') })
      : undefined;
    if (note) this.warn(note);
    this.add(
      this.completed(e, ts, prev, {
        type: 'read',
        title: t('steps.documentsFound'),
        summary: counted('steps.documents', num(data.count) ?? 0),
        ...(note ? { warning: true as const } : {}),
        blocks: note ? [{ kind: 'note', text: note }] : [],
        ...this.rawOf(data),
      }),
    );
  }

  private settingsApplied(e: Event, ts: number, data: Data) {
    const rows = Object.entries(record(data.effective)).map(([key, v]): [string, string] => {
      const { value, source } = record(v);
      const from = own(settingSources, String(source));
      return [
        key,
        from
          ? t('steps.settingFrom', { value: settingValue(value), source: plain(from) })
          : settingValue(value),
      ];
    });
    if (!this.details || !rows.length) return;
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.settingsTitle'),
      summary: t('steps.settingsSet', { count: rows.length }),
      at: this.offset(ts),
      blocks: [{ kind: 'kv', rows }],
      ...this.rawOf(data),
    });
  }

  private contextCleared(e: Event, ts: number, data: Data) {
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.contextClearedTitle'),
      summary: t('steps.contextCleared', {
        count: num(data.results) ?? 0,
        before: nbCount(num(data['tokens-before']) ?? 0),
        after: nbCount(num(data['tokens-after']) ?? 0),
      }),
      at: this.offset(ts),
      ...(num(data.iteration) === undefined ? {} : { iteration: num(data.iteration) as number }),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private planCoverage(e: Event, ts: number, data: Data) {
    this.enter('answer');
    const questions = num(data.questions) ?? 0;
    const uncovered = strings(data.uncovered);
    const missing = uncovered.length > 0;
    if (missing) this.warn(t('steps.warnCoverage', { count: uncovered.length }));
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.planCoverageTitle'),
      summary: missing
        ? t('steps.planCoverageMissing', { uncovered: uncovered.length, questions })
        : t('steps.planCoverageAll', { count: questions }),
      at: this.offset(ts),
      ...(missing ? { warning: true as const } : {}),
      blocks: missing
        ? [{ kind: 'list', label: t('steps.coverageMissing'), items: uncovered }]
        : [],
      ...this.rawOf(data),
    });
  }

  private rowChecked(e: Event, ts: number, data: Data) {
    const item = num(data.item);
    const items = num(data.items);
    const place =
      item === undefined
        ? undefined
        : items === undefined
          ? t('steps.rowItem', { item: item + 1 })
          : t('steps.rowItemOf', { item: item + 1, items });
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.rowChecked'),
      summary: [str(data.document), place].filter(Boolean).join(' · '),
      at: this.offset(ts),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private coverage(e: Event, ts: number, data: Data) {
    const coverage = (Array.isArray(data.coverage) ? data.coverage : []).map(record);
    const rows = coverage.flatMap((c): [string, string][] => {
      const question = str(c.question);
      if (!question) return [];
      const documents = counted('steps.documents', num(c.documents) ?? 0);
      const status =
        c.status === 'covered'
          ? t('steps.coverageCovered', { documents })
          : c.status === 'thin'
            ? t('steps.coverageThin', { documents })
            : t('steps.coverageMissing');
      return [[question, status]];
    });
    const count = (status: string) => coverage.filter((c) => c.status === status).length;
    if (count('missing') > 0) this.warn(t('steps.warnCoverage', { count: count('missing') }));
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t((num(data.round) ?? 1) > 1 ? 'steps.coverageAgainTitle' : 'steps.coverageTitle'),
      summary: t('steps.coverageSummary', {
        covered: count('covered'),
        thin: count('thin'),
        missing: count('missing'),
      }),
      at: this.offset(ts),
      ...(count('missing') > 0 ? { warning: true as const } : {}),
      blocks: rows.length ? [{ kind: 'kv', rows }] : [],
      ...this.rawOf(data),
    });
  }

  private screened(e: Event, ts: number, data: Data) {
    const dropped = (Array.isArray(data.dropped) ? data.dropped : [])
      .map(record)
      .flatMap((d): [string, string][] => {
        const title = str(d.title) ?? str(d.id);
        return title ? [[title, str(d.reason) ?? '']] : [];
      });
    const count = num(data.count) ?? 0;
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.screenedTitle'),
      summary: t('steps.screenedSummary', { kept: num(data.kept) ?? count, count }),
      at: this.offset(ts),
      blocks: dropped.length
        ? [{ kind: 'list', label: t('steps.screenedDropped'), items: dropped }]
        : [],
      ...this.rawOf(data),
    });
  }

  private iterationStarted(e: Event, ts: number, data: Data) {
    this.answeredWithoutTools(this.turn);
    this.closeAll(ts);
    const iteration = num(data.iteration) ?? this.iterations;
    this.iterations = Math.max(this.iterations, iteration + 1);
    this.channel = 'reasoning';
    this.loopPhase ??= 'plan';
    this.turn = this.add({
      id: `e${e.seq}`,
      type: 'model',
      title: t('steps.modelRound', { round: iteration + 1 }),
      summary: t('steps.thinking'),
      at: this.offset(ts),
      state: 'running',
      iteration,
      blocks: [],
      ...this.rawOf(data),
    });
    this.turns.set(iteration, this.turn);
  }

  private thinking(data: Data) {
    const iteration = num(data.iteration);
    const step = (iteration === undefined ? undefined : this.turns.get(iteration)) ?? this.turn;
    const reasoning = str(data.reasoning);
    if (!step || !reasoning) return;
    step.blocks = [
      ...step.blocks.filter((b) => b.kind !== 'reasoning'),
      { kind: 'reasoning', label: t('steps.reasoning'), text: reasoning },
    ];
    this.emit(step);
  }

  private toolStarted(e: Event, ts: number, data: Data) {
    if (this.turn) this.close(this.turn, ts);
    const name = str(data.tool) ?? 'tool';
    const [type, title] = toolKind(name);
    this.toolCalls += 1;
    this.channel = 'answer';
    const iteration = num(data.iteration);
    const phase = toolPhase(name);
    const turn = (iteration === undefined ? undefined : this.turns.get(iteration)) ?? this.turn;
    if (turn) {
      const known = this.turnsWithTools.has(turn)
        ? phaseOrder.indexOf(turn.phase as AgentPhase)
        : -1;
      this.turnsWithTools.add(turn);
      if (phaseOrder.indexOf(phase) > known) {
        this.assignPhase(turn, phase);
        this.emit(turn);
      }
    }
    this.enter(phase);
    const step = this.add({
      id: `e${e.seq}`,
      type,
      title,
      summary: t('steps.running'),
      at: this.offset(ts),
      state: 'running',
      ...(iteration === undefined ? {} : { iteration }),
      blocks: [],
    });
    this.openTools.push(step);
  }

  /**
   * A tool with its own data names its step by what it looked up, «Slo opp i …» (#758). The loop
   * runs a turn's calls one after another, so the notice names the call of its turn started last.
   */
  private lookedUp(data: Data) {
    const label = str(data.label);
    if (!label) return;
    const title = toolKind(str(data.tool) ?? 'tool')[1];
    const iteration = num(data.iteration);
    const step = [...this.openTools]
      .reverse()
      .find((s) => s.title === title && (iteration === undefined || s.iteration === iteration));
    if (!step) return;
    step.title = label;
    this.emit(step);
  }

  private openOf(...types: string[]) {
    return [...this.openTools]
      .reverse()
      .find((s) => s.state === 'running' && types.includes(s.type));
  }

  private searchBlocks(step: TimelineStep, hits: HitView[], queries: string[], filters: string[]) {
    const blocks: TimelineBlock[] = [
      ...(queries.length === 1
        ? [{ kind: 'quote' as const, label: t('steps.searchLabel'), text: queries[0] as string }]
        : queries.length
          ? [{ kind: 'list' as const, label: t('steps.searchLabel'), items: queries }]
          : []),
      ...(filters.length
        ? [{ kind: 'tags' as const, label: t('steps.filterLabel'), items: filters }]
        : []),
      ...(hits.length
        ? [
            {
              kind: 'list' as const,
              label: t('steps.topHits'),
              items: hits.slice(0, 5).map((h): [string, string] => [hitLabel(h), hitMeta(h)]),
            },
          ]
        : []),
    ];
    step.blocks = blocks;
    const found = counted('steps.hits', hits.length);
    step.summary =
      queries.length === 1
        ? t('steps.searchOne', { query: queries[0] as string, hits: found })
        : queries.length
          ? t('steps.searchMany', {
              searches: counted('steps.searches', queries.length),
              queries: quoted(queries),
              hits: found,
            })
          : found;
  }

  private remember(hits: HitView[]) {
    for (const h of hits) {
      const known = this.hits.get(h.id);
      this.hits.set(h.id, { ...known, ...h });
    }
  }

  private retrieval(e: Event, ts: number, prev: number, data: Data) {
    this.enter('search');
    const hits = hitsOf(data.hits);
    this.remember(hits);
    const queries = strings(data.queries);
    const filters = filterTags(data.filters);
    const open = this.openOf('search');
    const step =
      open ??
      this.completed(e, ts, prev, {
        type: 'search',
        title: t('steps.toolSearch'),
        summary: '',
        blocks: [],
      });
    this.searchBlocks(step, hits, queries, filters);
    const detected = detectionTags(data.detections);
    if (detected.length)
      step.blocks.push({ kind: 'tags', label: t('steps.detectedLabel'), items: detected });
    if (data.fellBack === true) {
      step.state = 'partial';
      step.warning = true;
      step.blocks.push({ kind: 'note', text: t('steps.filterFellBack') });
      this.warn(t('steps.warnFellBack'));
    }
    const unmatched = strings(data.unmatched);
    const unmatchedText = t('steps.filterUnmatched', { values: unmatched.join(', ') });
    if (
      unmatched.length &&
      !step.blocks.some((b) => b.kind === 'note' && b.text === unmatchedText)
    ) {
      step.warning = true;
      step.blocks.push({ kind: 'note', text: unmatchedText });
      this.warn(unmatchedText);
    }
    const rerankMs = num(record(data.reranked).ms);
    if (rerankMs !== undefined)
      step.summary = `${step.summary} · ${t('steps.searchReranked', { seconds: secondsText(rerankMs) })}`;
    if (data.rerankFailed === true) {
      if (open) this.stateOnClose.set(open, 'partial');
      else step.state = 'partial';
      step.warning = true;
      step.blocks.push({ kind: 'note', text: t('steps.warnRerank') });
      this.warn(t('steps.warnRerank'));
    }
    const everyFailed = data.failedCompletely !== undefined;
    const failed = everyFailed
      ? searchFailureText(t('steps.searchByAll'), data.failedCompletely)
      : failedSearchText(data.failed);
    if (failed) {
      const state = everyFailed ? 'failed' : 'partial';
      if (open) this.stateOnClose.set(open, state);
      else step.state = state;
      step.warning = true;
      step.summary = step.summary ? `${failed} · ${step.summary}` : failed;
      step.blocks.push({
        kind: 'note',
        text: everyFailed ? sentence(failed) : `${sentence(failed)} ${t('steps.searchOthersOnly')}`,
      });
      this.warn(sentence(failed));
    }
    if (this.details) step.raw = { ...record(step.raw), retrieval: data };
    if (open) this.emit(open);
    else this.add(step);
  }

  /** The engine's message of a search that failed completely, for people with details rights. */
  private searchError(data: Data) {
    const step = this.openOf('search') ?? this.steps.findLast((s) => s.type === 'search');
    if (!this.details || !step || typeof data.error !== 'string') return;
    step.raw = { ...record(step.raw), searchError: data.error };
    this.emit(step);
  }

  private read(e: Event, ts: number, prev: number, data: Data) {
    this.enter('search');
    const chunks = hitsOf(data.chunks);
    this.remember(chunks);
    this.chunksRead += chunks.length;
    const perDocument = new Map<string, HitView[]>();
    for (const c of chunks) {
      const doc = c.title ?? c.document ?? c.id;
      if (c.document) this.documents.add(c.document);
      perDocument.set(doc, [...(perDocument.get(doc) ?? []), c]);
    }
    const open = this.openOf('read', 'search');
    const auto = data.auto === true;
    const step =
      open ??
      this.completed(e, ts, prev, {
        type: 'read',
        title: t('steps.toolRead'),
        summary: '',
        blocks: [],
      });
    const block: TimelineBlock = {
      kind: 'list',
      label: auto ? t('steps.readAuto') : t('steps.readDocuments'),
      items: [...perDocument].map(([doc, read]): [string, string] => [doc, readMeta(read)]),
    };
    step.blocks = [...step.blocks, block];
    const request = readRequest(data.request);
    step.reads = [
      ...(step.reads ?? []),
      {
        chunks: chunks.map(({ score: _score, ...chunk }) => chunk),
        ...(auto ? { auto: true as const } : {}),
        ...(this.details && request ? { request } : {}),
      },
    ];
    const summary = t('steps.readSummary', {
      chunks: counted('steps.chunks', chunks.length),
      documents: counted('steps.documents', perDocument.size),
    });
    step.summary =
      open && open.type === 'search'
        ? t('steps.searchAndRead', { search: open.summary, read: summary })
        : summary;
    if (open) this.emit(open);
    else this.add(step);
  }

  private plan(e: Event, ts: number, prev: number, data: Data) {
    this.enter('plan');
    const queries = strings(data.queries);
    const intent = str(data.userIntent);
    const ms = num(data.ms);
    const open = this.openOf('plan');
    const step = this.completed(e, ts, prev, {
      type: 'plan',
      title: t('steps.planTitle'),
      summary: queries.length
        ? t('steps.planGenerated', {
            searches: counted('steps.searches', queries.length),
            queries: quoted(queries),
          })
        : t('steps.planAsIs'),
      blocks: [
        ...(intent
          ? [{ kind: 'quote' as const, label: t('steps.interpretedAs'), text: intent }]
          : []),
        ...(queries.length
          ? [{ kind: 'list' as const, label: t('steps.searchLabel'), items: queries }]
          : []),
      ],
      ...this.rawOf(data),
    });
    if (open) {
      open.summary = step.summary;
      open.blocks = [...step.blocks, ...open.blocks.filter((b) => b.usage)];
      if (this.details) open.raw = { ...record(open.raw), plan: data };
      this.emit(open);
      return;
    }
    if (ms !== undefined) {
      step.at = round(this.offset(ts) - ms / 1000);
      step.durationSeconds = round(ms / 1000);
    }
    this.add(step, true);
  }

  private decision(e: Event, ts: number, data: Data) {
    const answer = str(data.answer);
    const outcome = str(data.outcome);
    const probability = num(data.probability);
    const refusal = data.refusal === true;
    const byPerson = data.decidedBy === 'person';
    const answers: Record<string, ApiKey> = {
      within: 'steps.decisionWithin',
      outside: 'steps.decisionOutside',
      uncertain: 'steps.decisionUncertain',
      refused: 'steps.decisionRefused',
    };
    const outcomes: Record<string, ApiKey> = {
      continue: 'steps.decisionContinue',
      refuse: 'steps.decisionRefuse',
      person: 'steps.decisionPerson',
    };
    const rows: [string, string][] = [
      [t('steps.decisionOperation'), str(data.operation) ?? 'decide'],
      [t('steps.decisionQuestion'), str(data.question) ?? ''],
      [
        t('steps.decisionAnswer'),
        answer && answers[answer] ? plain(answers[answer]) : (answer ?? ''),
      ],
      ...(probability === undefined
        ? []
        : ([[t('steps.decisionProbability'), decimal(probability)]] as [string, string][])),
      [t('steps.decisionRefusal'), refusal ? t('steps.decisionYes') : t('steps.decisionNo')],
      ...(outcome && outcomes[outcome]
        ? ([[t('steps.decisionOutcome'), plain(outcomes[outcome])]] as [string, string][])
        : []),
    ];
    this.add({
      id: `e${e.seq}`,
      type: 'decision',
      title: byPerson ? t('steps.decisionByPerson') : t('steps.decisionTitle'),
      summary: answer && answers[answer] ? plain(answers[answer]) : t('steps.decisionTitle'),
      at: this.offset(ts),
      blocks: [{ kind: 'kv', rows }],
      ...(str(data.model) && !byPerson ? { model: str(data.model) as string } : {}),
      ...this.rawOf(data),
    });
  }

  private rerank(e: Event, ts: number, prev: number, data: Data) {
    this.enter('search');
    const ms = num(data.ms);
    const fallback = data.fallback === true;
    const hits = hitsOf(data.hits);
    this.remember(hits);
    const step = this.completed(e, ts, prev, {
      type: 'search',
      title: t('steps.rerankTitle'),
      summary: fallback
        ? t('steps.rerankFallback')
        : t('steps.rerankRanked', { hits: counted('steps.hits', num(data.count) ?? hits.length) }),
      blocks: hits.length
        ? [
            {
              kind: 'list',
              label: t('steps.topHits'),
              items: hits.slice(0, 5).map((h): [string, string] => [hitLabel(h), hitMeta(h)]),
            },
          ]
        : [],
      ...(fallback ? { state: 'partial' as const, warning: true as const } : {}),
      ...this.rawOf(data),
    });
    if (ms !== undefined) {
      step.at = round(this.offset(ts) - ms / 1000);
      step.durationSeconds = round(ms / 1000);
    }
    if (fallback) this.warn(t('steps.warnRerank'));
    this.add(step, true);
  }

  private rerankFailed(e: Event, ts: number, data: Data) {
    this.enter('search');
    this.warn(t('steps.warnRerank'));
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.rerankFailedTitle'),
      summary: t('steps.rerankFailedSummary'),
      at: this.offset(ts),
      state: 'partial',
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private externalStep(e: Event, ts: number, data: Data) {
    const ok = data.ok !== false;
    const fromTool = data.origin === 'tool';
    if (fromTool) this.toolCalls += 1;
    const title =
      str(data.title) ??
      (fromTool
        ? toolKind(str(data.tool) ?? 'tool')[1]
        : t('steps.remoteAgent', { host: str(data.host) ?? '' }));
    const ms = num(data.ms);
    const seconds = ms === undefined ? undefined : round(ms / 1000);
    const sent = strings(data.arguments);
    this.add({
      id: `e${e.seq}`,
      type: ok ? 'tool' : 'error',
      title,
      summary:
        str(data.summary) ??
        (data.skipped === true
          ? t('steps.externalSkipped')
          : ok
            ? plain('runs.stepDone')
            : t('steps.externalFailed')),
      at: Math.max(0, round(this.offset(Date.parse(e.ts)) - (seconds ?? 0))),
      ...(seconds === undefined ? {} : { durationSeconds: seconds }),
      ...(ok ? {} : { state: 'failed' as const }),
      blocks: sent.length
        ? [{ kind: 'tags' as const, label: t('steps.argumentsLabel'), items: sent }]
        : [],
      ...this.rawOf(data),
    });
  }

  private techniqueStep(e: Event, ts: number, data: Data) {
    const ref = str(data.technique) ?? '';
    const preset = str(data.preset);
    this.add({
      id: `e${e.seq}`,
      type: 'technique',
      title: t('runs.techniqueTitle', { name: localName(data.name) ?? ref, ref }),
      summary: [
        this.mode
          ? t('runs.techniqueFromChat', {
              research:
                this.mode === 'research'
                  ? composerWords(requestLocale())('composer.research')
                  : this.mode,
            })
          : '',
        preset && data.default !== true ? t('runs.techniquePreset', { preset }) : '',
      ]
        .filter(Boolean)
        .join('. '),
      at: this.offset(ts),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private flowStep(e: Event, ts: number, data: Data) {
    const stage = str(data.stage);
    if (stage) {
      if (stage !== 'agent')
        this.add({
          id: `e${e.seq}`,
          type: str(data.step) ? 'step' : 'note',
          title: t('runs.stepTitle', { step: String(data.step ?? ''), block: '' }),
          summary: stage,
          at: this.offset(ts),
          blocks: [],
          ...this.rawOf(data),
        });
      return;
    }
    const key = typeof data.path === 'string' ? data.path : String(data.step ?? '');
    const top = topStep(key);
    const named = localName(data.name);
    if (named) this.flowNames.set(key, named);
    if (key === top && typeof data.block === 'string') this.topBlocks.set(top, data.block);
    this.flowPhase = top;
    if (data.status === 'started' && typeof data.block === 'string')
      this.flowBlocks.set(key, data.block);
    else if (data.status !== 'started') this.flowBlocks.delete(key);
    this.flowProgress(e, ts, data, key);
    if (key === top && data.status !== 'started') this.flowPhase = undefined;
  }

  private flowProgress(e: Event, ts: number, data: Data, key: string) {
    const named = localName(data.name);
    const name = named ?? String(data.step ?? '');
    const block = typeof data.block === 'string' ? ` (${data.block})` : '';
    const depth = depthOf(data.path);
    const nested = depth > 0 ? { depth } : {};
    const quoted =
      this.details && typeof data.error === 'string'
        ? [{ kind: 'quote' as const, text: data.error }]
        : [];
    const at = this.offset(ts);
    const ms = num(data.ms);
    const timing = ms === undefined ? {} : { durationSeconds: round(ms / 1000) };
    if (data.status === 'failed' && typeof data.item === 'number') {
      const loop = loopOf(data.path);
      this.skippedItems.set(loop, (this.skippedItems.get(loop) ?? 0) + 1);
      this.add({
        id: `e${e.seq}`,
        type: 'step',
        title: t('runs.itemTitle', { item: data.item + 1, step: name }),
        summary: t('runs.itemFailed'),
        at,
        state: 'skipped',
        ...nested,
        blocks: quoted,
      });
      return;
    }
    if (data.status === 'failed') {
      const open = this.flow.get(key);
      if (open) {
        this.steps.splice(this.steps.indexOf(open), 1);
        this.out.push({ kind: 'remove', id: open.id });
        this.flow.delete(key);
        const cost = this.stepCosts.get(open);
        if (cost) this.carriedCost = cost;
      }
      this.add({
        id: `e${e.seq}`,
        type: 'error',
        title: t('runs.stepFailed', { step: name }),
        summary: t('runs.flowContinued'),
        at,
        state: 'failed',
        ...nested,
        blocks: quoted,
      });
      return;
    }
    const skipped = this.skippedItems.get(key) ?? 0;
    const statusKey = stepStatus[String(data.status)];
    if (!statusKey) return;
    const status = plain(statusKey);
    const open = this.flow.get(key);
    const step: TimelineStep = {
      id: open?.id ?? `e${e.seq}`,
      type: 'step',
      title: named ? `${named}${block}` : t('runs.stepTitle', { step: name, block }),
      summary:
        data.status === 'done' && skipped > 0
          ? t('runs.doneWithSkipped', { count: skipped })
          : data.status === 'skipped' && data.reason === 'preset'
            ? t('runs.stepOffInPreset')
            : status,
      at: open?.at ?? at,
      ...(data.status === 'started' ? { state: 'running' as const } : {}),
      ...(data.status === 'skipped' ? { state: 'skipped' as const } : {}),
      ...(data.status === 'done' && skipped > 0 ? { state: 'partial' as const } : {}),
      ...nested,
      ...(open && ms === undefined && data.status !== 'started'
        ? { durationSeconds: round(at - open.at) }
        : timing),
      blocks: mediaBlock(mediaOfNotice(data.media)),
    };
    this.assignPhase(step);
    if (open) {
      this.steps[this.steps.indexOf(open)] = step;
      const cost = this.stepCosts.get(open);
      if (cost) this.charge(step, cost);
      this.emit(step);
      if (data.status === 'started') this.flow.set(key, step);
      else this.flow.delete(key);
      return;
    }
    const added = this.add(step);
    if (data.status === 'started') this.flow.set(key, added);
  }

  private evidenceStep(e: Event, ts: number, prev: number, data: Data) {
    const claims = record(data.claims);
    const checked = num(claims.checked);
    const supported = num(claims.supported);
    const total = num(claims.total);
    const entry: EvidenceEntry = {
      step: String(data.step ?? ''),
      read: strings(data.read),
      cited: strings(data.cited),
      ...(checked === undefined || supported === undefined
        ? {}
        : { claims: { checked, supported, ...(total === undefined ? {} : { total }) } }),
    };
    this.evidence.push(entry);
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title: t('runs.evidenceTitle', { step: entry.step }),
        summary: entry.claims?.total
          ? t('runs.evidenceClaimsPartly', {
              read: entry.read.length,
              cited: entry.cited.length,
              supported: entry.claims.supported,
              checked: entry.claims.checked,
              total: entry.claims.total,
            })
          : entry.claims
            ? t('runs.evidenceClaims', {
                read: entry.read.length,
                cited: entry.cited.length,
                supported: entry.claims.supported,
                checked: entry.claims.checked,
              })
            : t('runs.evidenceSummary', { read: entry.read.length, cited: entry.cited.length }),
        blocks: [],
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private followUps(e: Event, ts: number, data: Data) {
    const questions = num(data.questions) ?? 0;
    const failed = (Array.isArray(data.failed) ? data.failed : []).map((f): [string, string] => [
      str(record(f).model) ?? '',
      str(record(f).error) ?? '',
    ]);
    if (failed.length) this.warn(t('steps.warnFollowUps'));
    const models = new Set([str(data.model), ...failed.map(([model]) => model)]);
    const calls = this.pendingUsage.filter((s) => s.model !== undefined && models.has(s.model));
    const others = this.pendingUsage.filter((s) => !calls.includes(s));
    this.pendingUsage = calls;
    const ms = num(data['duration-ms']);
    this.add(
      {
        id: `e${e.seq}`,
        type: 'note',
        title: t('steps.followUpsTitle'),
        summary:
          questions > 0
            ? t('steps.followUps', { count: questions })
            : failed.length
              ? t('steps.followUpsFailed')
              : t('steps.followUpsNone'),
        at: ms === undefined ? this.offset(ts) : Math.max(0, round(this.offset(ts) - ms / 1000)),
        ...(ms === undefined ? {} : { durationSeconds: round(ms / 1000) }),
        blocks: failed.length && this.details ? [{ kind: 'error', items: failed }] : [],
        ...(failed.length ? { state: 'partial' as const, warning: true as const } : {}),
        ...this.rawOf(data),
      },
      true,
    );
    this.pendingUsage = others;
  }

  private guarantee(e: Event, ts: number, data: Data) {
    const refused = data.status === 'refused';
    const summary = !refused
      ? t('runs.guaranteeEnforced')
      : data.reason === 'small-talk'
        ? t('runs.guaranteeRefusedSmallTalk')
        : t('runs.guaranteeRefused');
    if (refused) this.warn(summary);
    this.add({
      id: `e${e.seq}`,
      type: 'guard',
      title: t('runs.guaranteeTitle', { guarantee: String(data.guarantee ?? '') }),
      summary,
      at: this.offset(ts),
      ...(refused ? { state: 'partial' as const, warning: true as const } : {}),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private readSignal(e: Event, ts: number, prev: number, data: Data) {
    this.enter('assess');
    const status = String(data.status ?? '');
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title: t('steps.readSignalTitle'),
        summary:
          data.degraded === true
            ? t('steps.readUnsure', { status: lookup(readSignals, status) })
            : lookup(readSignals, status),
        blocks: [],
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private gate(e: Event, ts: number, prev: number, data: Data) {
    this.enter('assess');
    const status = String(data.status ?? '');
    const strategy = str(data.strategy);
    const move = strategy ? lookup(nextMoves, strategy) : undefined;
    const source = str(data.source);
    const overrode = str(data.overriddenReadStatus);
    const rows: [string, string][] = [
      ...(source ? [[t('steps.gateSource'), lookup(gateSources, source)] as [string, string]] : []),
      ...(overrode
        ? [[t('steps.gateOverrode'), lookup(readSignals, overrode)] as [string, string]]
        : []),
    ];
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title:
          data.source === 'response-validation'
            ? t('steps.checkedAnswer')
            : t('steps.checkedSources'),
        summary: [lookup(gateStatus, status), move ? t('steps.next', { move }) : '']
          .filter(Boolean)
          .join(' · '),
        blocks: rows.length ? [{ kind: 'kv', rows }] : [],
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private citations(e: Event, ts: number, prev: number, data: Data) {
    this.enter('answer');
    const action = String(data.action ?? '');
    const summary =
      action === 'backfill'
        ? data.adopted === true
          ? t('steps.citationsAdded')
          : t('steps.citationsNone')
        : lookup(citationActions, action);
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title: t('steps.citationsTitle'),
        summary,
        blocks: [],
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private verifier(e: Event, ts: number, prev: number, data: Data) {
    this.enter('assess');
    const outcome = lookup(verifierOutcomes, String(data.outcome ?? ''));
    const gaps = (Array.isArray(data.gaps) ? data.gaps : []).filter(
      (g): g is string => typeof g === 'string',
    );
    const claims = num(data.claims) ?? 0;
    const removed = num(data.removed) ?? 0;
    const checked = num(data.checked) ?? claims;
    const errors = (Array.isArray(data.errors) ? data.errors : []).filter(
      (m): m is string => typeof m === 'string',
    );
    const removedClaims = (Array.isArray(data.removedClaims) ? data.removedClaims : []).flatMap(
      (c) => {
        const text = str(c) ?? str(record(c).text) ?? str(record(c).claim);
        return text ? [text] : [];
      },
    );
    const summary =
      data.degraded === true
        ? t('steps.verifierUnchecked')
        : checked < claims
          ? t('steps.verifierPartlyChecked', { checked, claims })
          : data.called === false
            ? t('steps.verifierNoCall', { outcome })
            : outcome;
    if (data.outcome !== 'answer') this.warn(summary);
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title: t('steps.verifierTitle'),
        summary,
        blocks: [
          ...(claims
            ? [
                {
                  kind: 'kv' as const,
                  rows: [
                    [t('steps.verifierClaims'), String(claims)],
                    ...(checked < claims
                      ? [[t('steps.verifierChecked'), String(checked)] as [string, string]]
                      : []),
                    [t('steps.verifierRemoved'), String(removed)],
                  ] as [string, string][],
                },
              ]
            : []),
          ...(this.details && removedClaims.length
            ? [
                {
                  kind: 'list' as const,
                  label: t('steps.verifierRemovedClaims'),
                  items: removedClaims,
                },
              ]
            : []),
          ...(gaps.length
            ? [{ kind: 'list' as const, label: t('steps.verifierGaps'), items: gaps }]
            : []),
          ...(this.details && errors.length
            ? [{ kind: 'list' as const, label: t('steps.verifierErrors'), items: errors }]
            : []),
        ],
        ...(data.outcome === 'answer' ? {} : { warning: true }),
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private sentenceCitations(e: Event, ts: number, prev: number, data: Data) {
    this.enter('answer');
    const cited = num(data.cited) ?? 0;
    const claims = num(data.claims);
    const uncitedBlocks = num(data.uncited) ?? 0;
    const located = num(data.located) ?? 0;
    const filled = num(data.filled) ?? 0;
    const summary = [
      cited && (located > 0 || (num(data.missed) ?? 0) > 0)
        ? t('steps.sentenceLocated', { located, cited })
        : '',
      filled ? counted('steps.gapsFilled', filled) : '',
      claims
        ? t('steps.uncitedClaims', { uncited: num(data.uncitedClaims) ?? 0, claims })
        : uncitedBlocks
          ? counted('steps.uncitedBlocks', uncitedBlocks)
          : '',
    ]
      .filter(Boolean)
      .join(' · ');
    this.add(
      this.completed(e, ts, prev, {
        type: 'guard',
        title: t('steps.sentenceCitationsTitle'),
        summary,
        blocks: [],
        ...this.rawOf(data),
      }),
      true,
    );
  }

  private answerWritten(e: Event, ts: number, prev: number) {
    this.answeredWithoutTools(this.turn);
    this.enter('answer');
    const call = this.pendingUsage.pop();
    if (call) {
      call.title = t('steps.answerWritten');
      this.assignPhase(call, 'answer');
      return void this.emit(call);
    }
    this.add(
      this.completed(e, ts, prev, {
        type: 'model',
        title: t('steps.answerWritten'),
        summary: t('steps.answerWritten'),
        blocks: [],
      }),
    );
  }

  private truncated(e: Event, ts: number, data: Data) {
    this.enter('answer');
    const tokens = num(data.maxTokens);
    const text = t('steps.truncated', { tokens: tokens === undefined ? '?' : nbCount(tokens) });
    this.warn(text);
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.truncatedTitle'),
      summary: text,
      at: this.offset(ts),
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private adjusted(e: Event, ts: number, data: Data, text: string) {
    this.enter('answer');
    this.out.push({ kind: 'retract', reason: 'discarded' });
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.adjustedTitle'),
      summary: text,
      at: this.offset(ts),
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private trimmed(e: Event, ts: number, data: Data) {
    const text = t('steps.trimmedUnsupported');
    this.warn(text);
    this.out.push({ kind: 'retract', reason: 'discarded' });
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.trimmedTitle'),
      summary: text,
      at: this.offset(ts),
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private discarded(e: Event, ts: number, data: Data) {
    this.enter('answer');
    // Renumbered markers and markers added to uncited blocks (#1051) keep the answer's words.
    if (data.reason === 'renumbered' || data.reason === 'uncited-blocks') {
      this.out.push({ kind: 'retract', reason: 'discarded' });
      return;
    }
    if (data.reason === 'chunk-ids') return this.adjusted(e, ts, data, t('steps.adjustedChunkIds'));
    if (data.reason === 'unknown-markers')
      return this.adjusted(e, ts, data, t('steps.adjustedUnknownMarkers'));
    if (data.reason === 'dead-markers')
      return this.adjusted(e, ts, data, counted('steps.adjustedDeadMarkers', num(data.count) ?? 0));
    if (data.reason === 'no-answer') return this.adjusted(e, ts, data, t('steps.adjustedNoAnswer'));
    if (data.reason === 'unsupported-claims') return this.trimmed(e, ts, data);
    const text =
      data.reason === 'uncited'
        ? t('steps.discardedUncited')
        : data.reason === 'beyond-decline'
          ? t('steps.discardedBeyondDecline')
          : data.reason === 'not-covered'
            ? t('steps.discardedNotCovered')
            : data.reason === undefined
              ? t('steps.discardedGate')
              : t('steps.discardedOther');
    this.warn(text);
    this.out.push({ kind: 'retract', reason: 'discarded' });
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.discardedTitle'),
      summary: text,
      at: this.offset(ts),
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private refused(e: Event, ts: number, data: Data) {
    this.enter('answer');
    const category = str(data.category);
    const text = category ? t('steps.refusedWithCategory', { category }) : t('steps.refused');
    this.warn(text);
    this.channel = 'answer';
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.refusedTitle'),
      summary: text,
      at: this.offset(ts),
      state: 'partial',
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private timeBudget(e: Event, ts: number, data: Data) {
    if (data.stopped === 'model-call' && this.turn?.state === 'running') {
      this.turn.summary = t('steps.timeBudgetStopped');
      this.close(this.turn, ts);
    }
    this.enter('answer');
    const seconds = num(data.seconds) ?? '?';
    const skipped = [
      ...new Set(
        (Array.isArray(data.skipped) ? data.skipped : []).map((step) =>
          step === 'verifier' ? t('steps.timeBudgetVerifier') : t('steps.timeBudgetCitations'),
        ),
      ),
    ];
    const text =
      data.reason === 'finalize'
        ? t('steps.timeBudgetFinalize', { seconds, skipped: skipped.join(', ') })
        : t('steps.timeBudgetLoop', { seconds });
    this.warn(text);
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: t('steps.timeBudgetTitle'),
      summary: text,
      at: this.offset(ts),
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private exhausted(e: Event, ts: number, data: Data) {
    this.enter('answer');
    const exhausted = data.stage === 'exhausted';
    const text = exhausted
      ? t('steps.exhausted', { count: num(data.iterations) ?? this.iterations })
      : t('steps.empty');
    this.warn(text);
    this.channel = 'answer';
    this.add({
      id: `e${e.seq}`,
      type: 'note',
      title: exhausted ? t('steps.exhaustedTitle') : t('steps.emptyTitle'),
      summary: text,
      at: this.offset(ts),
      state: 'partial',
      warning: true,
      blocks: [],
      ...this.rawOf(data),
    });
  }

  private turnCompleted(ts: number, data: Data) {
    const iteration = num(data.iteration);
    const calls = Array.isArray(data['tool-calls']) ? (data['tool-calls'] as unknown[]) : [];
    const open = this.openTools.filter((s) => iteration === undefined || s.iteration === iteration);
    const items: [string, string][] = [];
    calls.forEach((c, i) => {
      const call = record(c);
      const name = str(call.tool) ?? '';
      const args = record(call.args);
      const step = open[i];
      const queries = strings(args.queries);
      items.push([toolKind(name)[1], queries.length ? quoted(queries) : '']);
      if (!step) return;
      const ms = num(call['duration-ms']);
      if (ms !== undefined) step.durationSeconds = round(ms / 1000);
      if (step.state === 'running') this.settle(step);
      if (call['ok?'] === false) step.state = 'failed';
      const pending = step.summary === t('steps.running');
      if (
        step.type === 'search' &&
        !step.blocks.some((b) => b.label === t('steps.searchLabel')) &&
        queries.length
      ) {
        const hits = step.blocks.find((b) => b.label === t('steps.topHits'));
        const found = pending ? '' : step.summary;
        this.searchBlocks(step, [], queries, filterTags(record(args.filter_by).fields));
        if (hits) step.blocks.push(hits);
        if (found) step.summary = found;
      } else if (pending)
        step.summary =
          name === 'read_chunks' && Array.isArray(args.chunk_ids)
            ? t('steps.askedFor', { chunks: counted('steps.chunks', args.chunk_ids.length) })
            : call['ok?'] === false
              ? t('steps.failed')
              : t('runs.stepDone');
      const told = str(call['result-summary']);
      if (step.type === 'read' && !step.reads?.length && told && call['ok?'] !== false) {
        step.state = 'partial';
        step.warning = true;
        step.summary = t('steps.readNothing');
        if (this.details) step.blocks = [...step.blocks, { kind: 'quote', text: told }];
        this.warn(t('steps.warnReadNothing'));
      }
      if (this.details) step.raw = { ...record(step.raw), call };
      this.emit(step);
    });
    const turn = iteration === undefined ? this.turn : this.turns.get(iteration);
    if (turn && items.length) {
      turn.blocks = [
        ...turn.blocks.filter((b) => !b.calls),
        {
          kind: 'list',
          label: t('steps.toolCalls', { count: items.length }),
          items,
          calls: true,
        },
      ];
      this.emit(turn);
    }
    for (const s of this.openTools) this.close(s, ts);
    this.openTools = [];
    this.turn = undefined;
  }

  private usage(e: Event, ts: number, prev: number, data: Data) {
    const usage = record(data.usage);
    const input = num(usage.inputTokens) ?? 0;
    const output = num(usage.outputTokens) ?? 0;
    const cached = num(usage.cachedInputTokens) ?? 0;
    const model = str(record(data.model).id) ?? str(record(data.ref).id) ?? t('steps.unknownModel');
    const finishReason = str(data.finishReason);
    const refusalCategory = str(data.refusalCategory);
    this.inputTokens += input;
    this.outputTokens += output;
    this.cachedInputTokens += cached;
    const cost = num(usage.costMicroNok);
    if (cost === undefined) this.unpricedTokens += input + output;
    else this.costMicroNok += cost;
    for (const [unit, count] of otherUnits(usage as Usage)) {
      this.units[unit] = (this.units[unit] ?? 0) + count;
      if (cost === undefined) this.unpricedUnits[unit] = (this.unpricedUnits[unit] ?? 0) + count;
    }
    const seen = this.byModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, calls: 0 };
    const modelCost = cost === undefined ? seen.costMicroNok : (seen.costMicroNok ?? 0) + cost;
    this.byModel.set(model, {
      model,
      inputTokens: seen.inputTokens + input,
      outputTokens: seen.outputTokens + output,
      calls: seen.calls + 1,
      ...(modelCost === undefined ? {} : { costMicroNok: modelCost }),
    });
    const charged: StepCost = {
      microNok: cost ?? 0,
      unpriced: cost === undefined && (input + output > 0 || otherUnits(usage as Usage).length > 0),
    };
    if (data.port !== undefined && data.port !== 'model') return this.chargeOpen(charged);
    const tokens = this.usageShown ? input + output : undefined;
    const tokenText = this.usageShown
      ? t('steps.modelTokens', { model, input: nbCount(input), output: nbCount(output) })
      : model;
    const host =
      (this.turn?.state === 'running' ? this.turn : undefined) ??
      this.openOf('model', 'plan', 'tool', 'search', 'read');
    const kv = (step: TimelineStep): TimelineBlock => ({
      kind: 'kv',
      rows: [
        [t('steps.model'), step.model ?? model],
        ...(this.usageShown
          ? [
              [
                t('steps.tokens'),
                t('steps.tokenCounts', { input: nbCount(input), output: nbCount(output) }),
              ] as [string, string],
              ...(cached ? [[t('steps.cached'), nbCount(cached)] as [string, string]] : []),
            ]
          : []),
        ...(finishReason
          ? [[t('steps.stopReason'), stopText(finishReason, refusalCategory)] as [string, string]]
          : []),
      ],
      usage: true,
    });
    if (host) {
      this.charge(host, charged);
      if (tokens !== undefined) host.tokens = (host.tokens ?? 0) + tokens;
      host.model = model;
      // The step shows how its latest call ended.
      if (finishReason) host.finishReason = finishReason;
      else delete host.finishReason;
      if (refusalCategory) host.refusalCategory = refusalCategory;
      else delete host.refusalCategory;
      host.blocks = [...host.blocks.filter((b) => !b.usage), kv(host)];
      if (host === this.turn) {
        host.summary = tokenText;
        this.close(host, ts);
        this.emit(host);
      } else this.emit(host);
      return;
    }
    const step = this.completed(e, ts, prev, {
      type: 'model',
      title: t('steps.modelCall'),
      summary: tokenText,
      ...(tokens === undefined ? {} : { tokens }),
      model,
      ...(finishReason ? { finishReason } : {}),
      ...(refusalCategory ? { refusalCategory } : {}),
      ...this.callRole(),
      blocks: [],
      ...(this.usageShown ? this.rawOf(data) : {}),
    });
    step.blocks = [kv(step)];
    // Between rounds of an agent loop, a call while it searches is a judge reading the sources.
    this.assignPhase(
      step,
      this.iterations > 0 && this.loopPhase === 'search' ? 'assess' : undefined,
    );
    this.charge(step, charged);
    this.steps.push(step);
    this.emit(step);
    this.pendingUsage.push(step);
  }

  private callRole(): { role?: ModelCallRole } {
    const block = [...this.flowBlocks.values()].at(-1);
    const role = block === undefined ? undefined : modelRoleOfBlock(block);
    return role ? { role } : {};
  }

  /** Embedding and rerank calls cost the step that is open, or the last one. */
  private chargeOpen(cost: StepCost) {
    const step =
      (this.turn?.state === 'running' ? this.turn : undefined) ??
      this.openOf('model', 'plan', 'tool', 'search', 'read') ??
      this.steps.at(-1);
    if (!step) {
      this.carriedCost = {
        microNok: (this.carriedCost?.microNok ?? 0) + cost.microNok,
        unpriced: (this.carriedCost?.unpriced ?? false) || cost.unpriced,
      };
      return;
    }
    this.charge(step, cost);
    if (this.usageShown) this.emit(step);
  }

  private attributionSteps(e: Event, ts: number, sources: Data[]) {
    const items: [string, string][] = [];
    for (const a of sources)
      for (const item of Array.isArray(a.skipped) ? (a.skipped as unknown[]) : []) {
        const { document, reason } = record(item);
        if (
          typeof document === 'string' &&
          typeof reason === 'string' &&
          !this.skippedDocs.has(document)
        ) {
          this.skippedDocs.add(document);
          items.push([document, reasonText(document, reason)]);
        }
      }
    if (items.length) {
      this.enter('search');
      const summary = t('runs.documentsSkipped', { count: items.length });
      this.warn(
        t('steps.warnSkippedDocs', { documents: counted('steps.documents', items.length) }),
      );
      this.add({
        id: `e${e.seq}s`,
        type: 'searchnote',
        title: t('runs.searchNote'),
        summary,
        at: this.offset(ts),
        warning: true,
        blocks: [{ kind: 'list', label: t('runs.engineSkipped'), items }],
      });
    }
    sources
      .flatMap((a) => strings(a.warnings))
      .forEach((warning, i) => {
        const text = warningText(warning);
        this.enter('search');
        this.warn(text ?? t('runs.searchAdjusted'));
        this.add({
          id: `e${e.seq}w${i}`,
          type: 'note',
          title: t('runs.searchNote'),
          summary: text ?? t('runs.searchAdjusted'),
          at: this.offset(ts),
          warning: true,
          blocks: text ? [] : [{ kind: 'quote', text: warning }],
        });
      });
  }

  private result(e: Event, ts: number, prev: number) {
    if (record(e.data).erased === true) return this.erasedResult(e, ts);
    const parts = Array.isArray(e.data) ? (e.data as Part[]) : [];
    const retrieval = record(jsonOf(parts, retrievalMime));
    const attribution = record(retrieval.attribution);
    this.attributionSteps(e, ts, [attribution]);
    const queries = strings(retrieval.queries);
    if (queries.length && !this.steps.some((s) => s.type === 'plan' || s.type === 'search'))
      this.add(
        this.completed(e, ts, prev, {
          type: 'search',
          title: t('steps.toolSearch'),
          summary: `${counted('steps.searches', queries.length)}: ${quoted(queries)}`,
          blocks: [{ kind: 'list', label: t('steps.searchLabel'), items: queries }],
        }),
      );
    for (const s of this.steps) this.close(s, ts);
    this.answeredWithoutTools(this.turn);
    for (const call of this.pendingUsage) {
      this.assignPhase(call, 'answer');
      this.emit(call);
    }
    this.enter('answer');
    this.citedSources = citedChunks(parts).length;
    const sources = sourceTitles(parts);
    const clarification = record(record(jsonOf(parts, sourcesMime)).clarification);
    const question = str(clarification.question);
    const fields = jsonOf(parts, 'application/json');
    const text = textOf(parts);
    const blocks: TimelineBlock[] = question
      ? [
          { kind: 'quote', label: t('steps.clarifyQuestion'), text: question },
          ...(strings(clarification.options).length
            ? [
                {
                  kind: 'tags' as const,
                  label: t('steps.clarifyOptions'),
                  items: strings(clarification.options),
                },
              ]
            : []),
        ]
      : fields !== undefined && !text.trim()
        ? [{ kind: 'kv', label: t('steps.fields'), rows: fieldRows(fields) }]
        : [{ kind: 'answer', text, ...(sources.length ? { sources } : {}) }];
    blocks.push(...mediaBlock(mediaAttachments(parts)));
    this.add({
      id: `e${e.seq}`,
      type: 'result',
      title: question ? t('steps.clarifyTitle') : t('runs.answer'),
      summary: question
        ? t('steps.clarifySummary')
        : parts.some((p) => p.meta?.noAnswer === true)
          ? t('steps.answerDeclined')
          : sources.length
            ? this.answerSources(parts, sources.length)
            : t('runs.delivered'),
      at: this.offset(ts),
      blocks,
    });
  }

  private answerSources(parts: Part[], excerpts: number) {
    const documents = counted('steps.documents', sourceDocuments(parts));
    return sourceDocuments(parts) === excerpts
      ? t('steps.answerWithSources', { sources: documents })
      : t('steps.answerWithDocuments', {
          documents,
          excerpts: t('steps.excerpts', { count: excerpts }),
        });
  }

  private erasedResult(e: Event, ts: number) {
    if (!this.erased) return this.unreadable(e, ts);
    for (const s of this.steps) this.close(s, ts);
    this.add({
      id: `e${e.seq}`,
      type: 'result',
      title: t('runs.answer'),
      summary: t('steps.answerErased'),
      at: this.offset(ts),
      blocks: [],
    });
  }

  private error(e: Event, ts: number) {
    this.errors.push(e);
    const failure = failureOf(this.errors);
    if (!failure) return;
    const step: TimelineStep = {
      id: this.errorStep?.id ?? `e${e.seq}f`,
      type: 'error',
      title: failure.step ? t('runs.stepFailed', { step: failure.step }) : t('runs.runFailed'),
      summary: failureReason(failure),
      at: this.errorStep?.at ?? this.offset(ts),
      state: 'failed',
      blocks: this.details ? failureBlocks(failure) : [],
    };
    if (this.errorStep) {
      Object.assign(this.errorStep, step);
      this.emit(this.errorStep);
      return;
    }
    this.stopAll(ts, 'failed');
    this.errorStep = this.add(step);
  }
}

const failureBlocks = (failure: RunFailure): TimelineBlock[] => {
  const blocks: TimelineBlock[] = failure.message ? [{ kind: 'quote', text: failure.message }] : [];
  const { provider } = failure;
  if (!provider) return blocks;
  const label = t('runs.providerAnswered', { status: provider.status });
  return [
    ...blocks,
    provider.body ? { kind: 'quote', label, text: provider.body } : { kind: 'note', text: label },
  ];
};

export const mapRun = (events: Event[], options: RunMapperOptions = {}) => {
  const mapper = new RunMapper(options);
  for (const e of events) mapper.push(e);
  return mapper;
};

const explainedBySearch = (code: string, reason: unknown) =>
  code === 'strategy_error' || (code === 'deadline_exceeded' && reason === 'timeout');

export const failureDetail = (events: Event[], code: string) => {
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type !== 'kernel.notice') continue;
    const data = record(event.data);
    if (data.kind !== 'retrieval' || data.failedCompletely === undefined) continue;
    if (!explainedBySearch(code, data.failedCompletely)) continue;
    return sentence(searchFailureText(t('steps.searchByAll'), data.failedCompletely));
  }
  return undefined;
};
