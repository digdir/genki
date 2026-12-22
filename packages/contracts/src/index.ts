import type { InputField } from './input-fields.js';

export * from './block-bridge.js';
export * from './block-fields.js';
export * from './block-fixtures.js';
export * from './block-looks.js';
export * from './blocks.js';
export * from './demo-scenes.js';
export * from './demo-secrets.js';
export * from './demo-voices.js';
export * from './document-list.js';
export * from './excerpt-regions.js';
export * from './figures.js';
export * from './follow-ups.js';
export * from './input-fields.js';
export * from './kudos-earlier-ids.js';
export * from './left-out.js';
export * from './phases.js';
export * from './plan.js';
export * from './right-names.js';
export * from './run-errors.js';
export * from './schema-meta.js';
export * from './scope.js';
export * from './org-number.js';
export * from './source-links.js';

export type JSONSchema = Record<string, unknown>;

export interface Ref {
  kind: string;
  id: string;
  tenant?: string;
}

export type PartBody =
  | { kind: 'text'; text: string }
  | { kind: 'json'; json: unknown }
  | { kind: 'blob'; ref: Ref }
  | { kind: 'uri'; uri: string };

export interface Part {
  mime: string;
  body: PartBody;
  alt?: string;
  meta?: Record<string, unknown>;
}

export interface Input {
  data?: unknown;
  parts?: Part[];
}

export type PrincipalKind =
  'employee' | 'agency-system' | 'vendor-system' | 'workload' | 'operator' | 'citizen' | 'guest';

export type Assurance = 'low' | 'substantial' | 'substantial-limited' | 'high' | 'entraid';

export interface Principal {
  kind: PrincipalKind;
  issuer: string;
  subject: string;
  name?: string;
  email?: string;
  tenant?: string;
  client?: string;
  assurance?: Assurance;
  authorizedFor?: { org: string; resource?: string; actions?: string[] }[];
  orgNames?: Record<string, string>;
  scopes?: string[];
  supplier?: string;
  systemUser?: string;
  roles?: string[];
  /** Lower-case group ids of an Entra ID login admitted by group; only the verifier sets it (ADR 0060). */
  entraGroups?: string[];
  actor?: Principal;
  expiresAt?: string;
  confinedTo?: Confinement;
}

export interface Confinement {
  tenant: string;
  service?: string;
  client?: string;
  environments?: string[];
}

export type Interaction = 'unary' | 'stream' | 'async' | 'duplex';

export type RiskClass = 'minimal' | 'limited' | 'high';

export interface CapabilityDescriptor {
  id: string;
  version: string;
  tenant: string;
  availableTo?: string[] | '*';
  title: string;
  description: string;
  input: JSONSchema;
  inputFields?: InputField[];
  output?: JSONSchema;
  interaction: Interaction[];
  accepts: string[];
  produces: string[];
  emits: string[];
  oversight: { interrupts: boolean; riskClass: RiskClass; aiDisclosure: string };
  deprecated?: { since: string; removeAfter: string; replacement?: string };
}

export type EventAudience = 'client' | 'audit';

export type EventActor = 'kernel' | 'strategy' | Ref;

export interface Event<D = unknown> {
  type: string;
  v: number;
  task: string;
  seq: number;
  ts: string;
  data: D;
  actor: EventActor;
  span?: { id: string; parent?: string };
  fallback?: Part[];
  audience?: EventAudience;
}

export const strategyEventTypes = [
  'kernel.part',
  'kernel.part.delta',
  'kernel.artifact',
  'kernel.interrupt',
  'kernel.notice',
  'kernel.result',
] as const;

export const kernelOwnedEventTypes = [
  'kernel.task.status',
  'kernel.task.input',
  'kernel.task.spawned',
  'kernel.interrupt.resolved',
  'kernel.usage',
  'kernel.resource.used',
  'kernel.gate.call',
  'kernel.error',
  'kernel.score',
  'kernel.feedback',
] as const;

export const kernelEventTypes = [...strategyEventTypes, ...kernelOwnedEventTypes] as const;

/** The `kernel.notice` kind for what an answer call was given: for the audit log and trace only. */
export const modelContextKind = 'model-context';

export const modelContextTypes = [
  /** The goal of the project the thread is in. */
  'project-goal',
  /** An excerpt of a document in one of the service's datasets. */
  'dataset',
  /** An excerpt of a document the user put in the project. */
  'project-document',
  /** An excerpt of one of the user's own kept documents. */
  'own-document',
  /** An excerpt of a file sent in this conversation. */
  'conversation-document',
] as const;

export type ModelContextType = (typeof modelContextTypes)[number];

export interface ModelContextItem {
  type: ModelContextType;
  /** The dataset an excerpt came from, where the run knows it. */
  dataset?: string;
  document?: string;
  chunk?: string;
  page?: number;
  /** The length of the text as the model got it, before any redaction for the log. */
  chars: number;
  /** The project goal as the model got it, masked, only when the platform keeps it; an excerpt never. */
  text?: string;
}

export interface ModelContextNotice {
  kind: typeof modelContextKind;
  items: ModelContextItem[];
}

export const isModelContextNotice = (
  event: Pick<Event, 'type' | 'data'>,
): event is Pick<Event<ModelContextNotice>, 'type' | 'data'> =>
  event.type === 'kernel.notice' &&
  typeof event.data === 'object' &&
  event.data !== null &&
  (event.data as { kind?: unknown }).kind === modelContextKind &&
  Array.isArray((event.data as { items?: unknown }).items);

export const envelopeEventTypes = [
  'kernel.task.status',
  'kernel.task.spawned',
  'kernel.usage',
  'kernel.resource.used',
] as const;

export type KernelEventType = (typeof kernelEventTypes)[number];

export type TaskStatus =
  'queued' | 'running' | 'interrupted' | 'completed' | 'failed' | 'cancelled';

export interface Interrupt {
  id: string;
  reason: string;
  prompt: Part[];
  responseSchema?: JSONSchema;
  assignee?: Ref;
  expiresAt?: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  /** Input tokens written to the provider's prompt cache; part of `inputTokens`, like `cachedInputTokens`. */
  cacheWriteTokens?: number;
  audioSeconds?: number;
  images?: number;
  videoSeconds?: number;
  characters?: number;
  requests?: number;
  /** Units a descriptor names that are not built in, such as `page`, by name. */
  units?: Record<string, number>;
  costMicroNok?: number;
}

/** A unit a descriptor may name and an operator may price: lowercase letters, digits and hyphens. */
export const unitNamePattern = /^[a-z][a-z0-9-]{0,63}$/;

export const priceUnits = [
  'input-token',
  'output-token',
  'cached-input-token',
  'audio-second',
  'image',
  'video-second',
  'character',
  'request',
] as const;
export type PriceUnit = (typeof priceUnits)[number];

/** The usage field each price unit counts. */
export const unitFields = {
  'input-token': 'inputTokens',
  'output-token': 'outputTokens',
  'cached-input-token': 'cachedInputTokens',
  'audio-second': 'audioSeconds',
  image: 'images',
  'video-second': 'videoSeconds',
  character: 'characters',
  request: 'requests',
} as const satisfies Record<PriceUnit, keyof Usage>;

/** NOK per one unit, for the built-in units and any unit a descriptor names. */
export type UnitPrices = Partial<Record<PriceUnit, number>> & Record<string, number | undefined>;

/** A model's prices, per operation kind. */
export type ModelPrices = Record<string, UnitPrices>;

/** The price shape before ADR 0048: NOK per 1,000 input and output tokens, for every kind. */
export interface UsagePrice {
  inputPerThousand: number;
  outputPerThousand: number;
}

export type PriceSpec = ModelPrices | UsagePrice;

export const isPerThousandPrice = (spec: unknown): spec is UsagePrice =>
  typeof spec === 'object' && spec !== null && 'inputPerThousand' in spec;

const perUnit = (perThousand: number) => Number((perThousand / 1000).toPrecision(12));

export const unitPricesOfPerThousand = (price: UsagePrice): UnitPrices => ({
  'input-token': perUnit(price.inputPerThousand),
  'output-token': perUnit(price.outputPerThousand),
});

/** The unit prices of one kind; a price from before ADR 0048 holds for every kind. */
export const unitPricesFor = (spec: unknown, kind: string): UnitPrices | undefined => {
  if (spec === undefined || spec === null) return undefined;
  if (isPerThousandPrice(spec)) return unitPricesOfPerThousand(spec);
  return (spec as ModelPrices)[kind];
};

/** The per-1,000-token view of a price, from its chat prices or else the first kind with token prices. */
export const perThousandView = (spec: unknown): UsagePrice | undefined => {
  if (spec === undefined || spec === null) return undefined;
  if (isPerThousandPrice(spec)) return spec;
  const prices = spec as ModelPrices;
  const units =
    prices.chat ??
    Object.values(prices).find(
      (p) => p['input-token'] !== undefined || p['output-token'] !== undefined,
    );
  if (!units) return undefined;
  const thousand = (n: number | undefined) => Number(((n ?? 0) * 1000).toPrecision(12));
  return {
    inputPerThousand: thousand(units['input-token']),
    outputPerThousand: thousand(units['output-token']),
  };
};

/** The units a call reports, counted from its usage, built-in and open. */
export const usageUnits = (usage: Usage): Record<string, number> => ({
  ...Object.fromEntries(
    priceUnits.flatMap((unit) => {
      const count = usage[unitFields[unit]];
      return count ? [[unit, count] as const] : [];
    }),
  ),
  ...Object.fromEntries(Object.entries(usage.units ?? {}).filter(([, count]) => count)),
});

/** The cost of a call when every unit it reports has a price; otherwise the usage stays unpriced. */
export const pricedUsage = (usage: Usage, prices: UnitPrices | undefined): Usage => {
  if (usage.costMicroNok !== undefined || !prices) return usage;
  const units = usageUnits(usage);
  const cached = prices['cached-input-token'];
  let nok = 0;
  for (const [unit, count] of Object.entries(units)) {
    if (unit === 'cached-input-token') {
      if (cached !== undefined) nok += count * (cached - (prices['input-token'] ?? 0));
      continue;
    }
    const price = prices[unit];
    if (price === undefined) {
      if (unit === 'request') continue;
      return usage;
    }
    nok += count * price;
  }
  return { ...usage, costMicroNok: Math.round(nok * 1_000_000) };
};

export interface ModelProvenance {
  id: string;
  endpoint: string;
  deployment: string;
}

export interface IndexProvenance {
  dataset: string;
  engine?: string;
  generation?: string;
  collections?: string[];
  /** The generation's data version on the knowledge server that answered (ADR 0042). */
  dataVersion?: number;
}

export type ResourceProvenance = { model: ModelProvenance } | { index: IndexProvenance };

export interface ServiceProvenance {
  capability: { id: string; version: string };
  strategy: { id: string; version: string };
  configHash: string;
  environment?: string;
  frontend?: string;
  models?: ModelProvenance[];
  indexes?: IndexProvenance[];
}

/**
 * The files a question waited on before its run started (#1316), recorded beside the run's input,
 * never in it: the run's timeline shows them as its reading step, counted from the question.
 */
export interface QuestionReading {
  /** From the question until the run started. */
  waitedMs: number;
  files: {
    name: string;
    /** Who read the file, when the worker said: Docling, the PDF's text layer, mammoth for Word, or the HTML reader. */
    by?: 'docling' | 'text-layer' | 'mammoth' | 'html';
    /** From the upload until the worker had the file to read: a retried job counts its earlier tries. */
    queuedMs?: number;
    /** From then until the text was read, before the worker wrote its parts and reading. */
    readMs?: number;
    /** Busy answers and unanswered submits while Docling was asked for a replica, a try given up too. */
    busyWaits?: number;
  }[];
}

/** Which eval run, case and repeat a task answers, and where its trace goes. Audit only. */
export interface EvaluationContext {
  run: { id: string; name: string };
  case: {
    id: string;
    repeat: number;
    split: 'train' | 'validation' | 'holdout';
    /** What the case expects, its criteria, for a judge in the sink that maps them. */
    expected?: Record<string, string> | undefined;
  };
  sink?: string | undefined;
}

export interface Task {
  id: string;
  service: ServiceProvenance;
  principal: Ref;
  tenant: string;
  owner: string;
  parent?: string;
  thread?: string;
  entryPoint?: string;
  status: TaskStatus;
  pendingInterrupt?: Interrupt;
  result?: Part[];
  artifacts: string[];
  usage: Usage;
  createdAt: string;
  endedAt?: string;
}

export interface Artifact {
  id: string;
  task: string;
  name: string;
  mime: string;
  uri: string;
  provenance: { strategy: string; models: Ref[]; sources: Ref[] };
}

export const textPart = (text: string): Part => ({
  mime: 'text/plain',
  body: { kind: 'text', text },
});

export const formTextPart = (text: string): Part => ({
  ...textPart(text),
  meta: { inputFields: true },
});

export const isFormInput = (input: Input) =>
  (input.parts ?? []).some((p) => p.meta?.inputFields === true);
