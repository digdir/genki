import type { DefinitionKind } from './definition-kinds';
export interface OperatorSession {
  name: string;
  roles: string[];
  token?: string;
}

export type TenantStatus = 'active' | 'onboarding' | 'paused';

export interface Tenant {
  orgNumber: string;
  name: string;
  status: TenantStatus;
  services: number;
  quotaUsedPercent?: number;
  admin?: string;
  stage?: string;
  note?: string;
  servicesActive?: number;
  tokensMillions?: number;
  quotaMillions?: number;
  costNok?: number | null;
  waiting?: { count: number; blocks: boolean; types: string[] };
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  error?: string;
  errors?: { path?: string; message: string }[];
  services?: unknown[];
  datasets?: unknown[];
}

export type Residency = 'norway' | 'eu' | 'global';

export type Capability = 'stream' | 'tools' | 'json-schema' | 'reasoning' | 'vision';
export type BuiltInOperation = 'chat' | 'decide';
export type ModelOperation = string;

export type Maturity = 'test' | 'production';
export type DescriptorStatus = 'review' | 'described' | 'typed';

export interface OperationKind {
  kind: ModelOperation;
  builtIn: boolean;
  maturity: Maturity;
  typed?: 'production';
  by?: string;
  at?: string;
  descriptors: { id: string; status: string; family?: string }[];
}

export interface OperationKinds {
  environment: Maturity;
  data: OperationKind[];
}

export interface DescriptorContract {
  suite: string;
  checks: number;
  passed: boolean;
  failures: { check: string; problems: string[] }[];
}

export interface OperationDescriptor {
  id: string;
  operation: ModelOperation;
  status: DescriptorStatus;
  source: 'bundled' | 'uploaded';
  summary: string;
  family: string | null;
  fixtures: number;
  contract: DescriptorContract | null;
  problems?: string[];
  version?: number;
  by?: string;
  at?: string;
  reason?: string;
}

export type InputShape =
  | { kind: 'text' }
  | { kind: 'plain'; min?: number }
  | { kind: 'ref'; pattern?: string }
  | { kind: 'enum'; values: string[] }
  | { kind: 'number'; integer?: boolean; min?: number; max?: number }
  | { kind: 'boolean' }
  | { kind: 'null' }
  | { kind: 'json' }
  | { kind: 'media'; type: string }
  | { kind: 'opaque' }
  | { kind: 'optional'; shape: InputShape }
  | { kind: 'object'; fields: Record<string, InputShape> }
  | { kind: 'array'; item: InputShape; min?: number; max?: number }
  | { kind: 'variant'; key: string; options: Record<string, InputShape> }
  | { kind: 'either'; options: InputShape[] };

export interface DescriptorFixture {
  name: string;
  source?: string;
  input: unknown;
  [field: string]: unknown;
}

export interface DescriptorDetail extends OperationDescriptor {
  input?: InputShape;
  usedBy: { tenant: string; service: string; version: number }[];
  document?: Record<string, unknown>;
  fixtureCases?: DescriptorFixture[];
}

export interface DescriptorUpload {
  descriptor: string;
  fixtures?: DescriptorFixture[];
}

export interface WireExchange {
  deployment: string;
  settings?: Record<string, string>;
  input: unknown;
  request: { method: string; path: string; query?: Record<string, string>; body: unknown };
  response: { status: number; body: unknown };
  result: unknown;
  usage: Record<string, number>;
  dropped: number;
}

export interface OperationTryResult {
  task: string;
  descriptor: string;
  model: string;
  result: unknown;
  exchange?: WireExchange;
}

export interface ProcessorRecord {
  agreement: string;
  subProcessors: { name: string; location: string }[];
  retention: { days: number; note?: string };
}

export interface EndpointProcessorRecord {
  endpoint: string;
  record: ProcessorRecord | null;
  by?: string;
  at?: string;
}

export interface ModelUsage {
  tenant: string;
  service: string;
  role: string;
}

export interface OperatorModel {
  id: string;
  kind?: string;
  kindFrom?: 'listing' | 'operator' | 'name';
  listedEndpoints?: string[];
  endpoint: string;
  deployment: string;
  family?: string;
  residency: Residency;
  capabilities: Capability[];
  apis?: ApiBindings;
  operations?: ModelOperation[];
  enabled: boolean;
  origin: 'catalog' | 'discovered';
  classified: boolean;
  usage?: ModelUsage[];
  price?: ModelPrice | null;
  parameters?: ParameterRules;
  rejectedParameters?: Partial<Record<TunableParameter, string>>;
  learned?: Partial<Record<Capability, CapabilityCheck>>;
}

export interface CapabilityCheck {
  has: boolean;
  at: string;
  by: 'listing' | 'call';
}

export type TunableParameter = 'temperature' | 'reasoning' | 'maxTokens';
export type ParameterRule = { mode: 'unsupported' } | { mode: 'fixed'; value: number | string };
export type ParameterRules = Partial<Record<TunableParameter, ParameterRule>>;

export interface ModelPrice {
  inputPerThousand: number;
  outputPerThousand: number;
}

export interface ModelClassification {
  residency?: Residency;
  capabilities?: Capability[];
  apis?: ApiBindings;
  enabled?: boolean;
  parameters?: ParameterRules;
}

export interface RefreshResult {
  discovered: number;
  failed: { endpoint: string; error: string }[];
  learned?: {
    checked: { model: string; capability: Capability; has: boolean }[];
    calls: number;
    deferred: number;
  };
}

export interface AuditEntry {
  task: string;
  tenant: string;
  action: string;
  actor: string;
  onBehalfOf?: string;
  via?: 'design-connector';
  at: string;
  outcome: 'applied' | 'rejected';
  target: string;
  reason: string;
  systemReason?: true;
  actorName?: string;
  actorOrg?: string;
  tenantName?: string;
  actionLabel?: string;
  flag?: { key: string; on?: boolean | null; person?: { self: boolean; name?: string } };
}

export interface SettingInfo {
  key: string;
  description: string;
  category: string;
  axis: 'service' | 'dataset';
  sensitivity: 'normal' | 'secret';
  default: unknown;
  settableAt: string[];
  schema?: Record<string, unknown>;
}

export interface SettingOverrides {
  tenants: Record<string, { values: Record<string, unknown>; pins: Record<string, number> }>;
  services: {
    tenant: string;
    service: string;
    version: number;
    settings: Record<string, unknown>;
  }[];
}

export interface DefaultVersion {
  key: string;
  version: number;
  value: unknown;
  changedAt?: string;
  changedBy?: string;
  reason?: string;
}

export interface ServiceImpact {
  tenant: string;
  service: string;
  version: number;
  status: 'changes' | 'pinned' | 'overridden' | 'unchanged';
  before: unknown;
  after: unknown;
}

export interface Health {
  status: 'ok';
  version: string;
  lockdown?: boolean;
}

export interface ImportPlanItem {
  target: string;
  action: string;
  conflict: boolean;
}

export interface ImportResult {
  dryRun: boolean;
  task?: string;
  plan: ImportPlanItem[];
}

export interface ValidationProblem extends Problem {
  errors?: { path: string; message: string }[];
}

export interface SharedService {
  tenant: string;
  id: string;
  name: string;
  version: number;
  availableTo: string[] | '*' | null;
  publicNames: string[];
}

export interface BuildingBlock {
  ref: string;
  description?: string;
  configSchema?: unknown;
  usedBy: string[];
}

export type Availability = 'all' | 'selected' | 'none';

export interface ContractTest {
  name: string;
  passed: boolean;
  skipped?: boolean;
  reason?: string;
}

export interface PluginCheck {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  reason?: string;
  ms: number;
}

export interface ContractRun {
  passed: boolean;
  version: string;
  endedAt: string;
  results: PluginCheck[];
}

export interface PluginSummary {
  kind: string;
  id: string;
  version: string;
  contract: string;
  title: string;
  description: string;
  publisher: string;
  origin: 'builtin' | 'external';
  capabilities: string[];
  dataLocation: string | null;
  configSchema?: unknown;
  secrets: string[];
  hosts: string[];
  verifiable: boolean;
  contractTests: {
    passed: boolean;
    version: string;
    at: string;
    trigger: string;
    results: PluginCheck[];
  } | null;
  history: { version: string; passed: boolean; at: string }[];
}

export interface RegistryBlock {
  id: string;
  type: string;
  name: string;
  version: string;
  testPassed?: boolean;
  testedAt?: string;
  tests?: ContractTest[];
  availability?: Availability;
  agencies?: string[];
  serviceCount: number;
  services: { tenant: string; service: string; detail?: string }[];
  settingsSchema?: {
    field: string;
    type: string;
    default: string;
    allowed: string;
    description: string;
  }[];
  changelog?: { version: string; at: string; text: string }[];
  next?: {
    version: string;
    description: string;
    breakingChanges: string[];
    testPassed: boolean;
    testedAt: string;
  };
  badge?: string;
  provider?: string;
  configSchema?: unknown;
  verifiable?: boolean;
  manifest?: string;
  origin?: 'builtin' | 'external';
  dataLocation?: string | null;
}

export interface BlockType {
  id: string;
  name: string;
  description: string;
}

export interface BuildingBlocks {
  strategies: BuildingBlock[];
  blocks: BuildingBlock[];
  tools: BuildingBlock[];
  types?: BlockType[];
  registry?: RegistryBlock[];
  plugins?: PluginSummary[];
}

export interface MetricSummary {
  mean: number;
  ci: [number, number];
  n: number;
}

export interface QualityRow {
  tenant: string;
  service: string;
  testSet: string;
  run: string;
  subject?: string;
  endedAt: string;
  servedModels: string[];
  metrics: Record<string, MetricSummary>;
  regressions: string[];
}

export interface JudgeCalibration {
  judge: string;
  kappa: number;
  observed: number;
  n: number;
  blocking: boolean;
  advisory: boolean;
  name?: string;
  model?: string;
  measuredAt?: string;
  jobTypes?: string[];
  kappaByLanguage?: Record<string, (number | null)[]>;
}

export type MatrixColumnStatus = 'in_use' | 'new' | 'allowed' | 'review';

export interface QualityMatrix {
  columns: { name: string; status: MatrixColumnStatus }[];
  baseline: number[];
  rows: {
    testSet: string;
    kind: string;
    scores: (number | null)[];
    cases?: ({ passed: number; total: number } | null)[];
    advisoryJudge?: string;
  }[];
}

export interface MatrixRun {
  id: string;
  model: string;
  current: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  startedAt: string;
  endedAt: string | null;
  estimatedCostNok: number;
  costNok: number | null;
  testSets: number;
  done: number;
  error?: string;
}

export interface MatrixScore {
  score: number | null;
  passed: number;
  total: number;
}

export interface MatrixRunDetail extends MatrixRun {
  rows: {
    tenant: string;
    service: string;
    name: string;
    testSet: string;
    cases: number;
    current: MatrixScore | null;
    candidate: MatrixScore | null;
  }[];
}

export interface MatrixEstimate {
  model: string;
  current: string;
  testSets: { tenant: string; service: string; name: string; testSet: string; cases: number }[];
  cases: number;
  estimatedCostNok: number;
  unpriced: string[];
}

export interface QualityHistory {
  series: { name: string; tenant?: string; now: number; before: number }[];
}

export interface QualityOverview {
  services: QualityRow[];
  judges: JudgeCalibration[];
  matrix?: { models: QualityMatrix; blocks: QualityMatrix };
  matrixRuns?: MatrixRun[];
  candidates?: { id: string; residency: string | null; testSets?: number }[];
  modelsInUse?: { id: string; services: number }[];
  history?: QualityHistory;
}

export type Verdict = 'Ja' | 'Delvis' | 'Nei';

/** The pending labels of one trace connection and judge, brought back from Langfuse. */
export interface SinkLabelBatch {
  tenant: string;
  connection: string;
  judge: string;
  name: string;
  labels: {
    id: string;
    revision: string;
    run: string;
    case: string;
    repeat: number;
    humanLabel: string;
    judgeLabel?: string;
    labeller: string;
  }[];
  paired: number;
  alike: number;
  unpaired: number;
  labellers: number;
}

export interface SinkLabels {
  connections: { tenant: string; connection: string; labels: boolean }[];
  batches: SinkLabelBatch[];
}

export interface LabelItem {
  item: string;
  judge: string;
  judgeLabel: 'good' | 'bad';
  tenant: string;
  service: string;
  case: string;
  reason?: string;
  question?: string;
  answer?: string;
  sources?: string[];
  lang?: 'nb' | 'nn';
  meta?: string;
  judgeCriteria?: { correct: Verdict; grounded: Exclude<Verdict, 'Delvis'> };
}

export interface TracingStatus {
  enabled: boolean;
  source: 'environment';
  endpoint?: string;
  content?: boolean;
  sampleRate?: number;
  stats?: { exported: number; dropped: number; failed: number; sampledOut: number };
}

export interface RunningTask {
  task: string;
  tenant: string;
  status: string;
  at: string;
  service?: string;
  capability?: string;
}

export interface OnboardingStep {
  doneBy?: string;
  doneAt?: string;
  note?: string;
}

export interface OnboardingRequest {
  id?: string;
  orgNumber: string;
  name: string;
  requestedAt: string;
  requestedBy: string;
  steps: {
    request: OnboardingStep;
    terms: OnboardingStep;
    access: OnboardingStep;
    login: OnboardingStep;
  };
  checklist?: { done: number; total: number };
}

export interface OperationsOverview {
  incidents: { title: string; text: string }[];
  components: {
    name: string;
    status: 'normal' | 'degraded' | 'down';
    errorRate?: string;
    p95?: string;
    note?: string;
  }[];
  queueStats: { label: string; value: string }[];
  queue: {
    type: string;
    what: string;
    status: 'running' | 'waiting' | 'failed';
    progress?: string;
    age: string;
  }[];
  triggers: {
    tenant: string;
    what: string;
    error: string;
    lastSuccess?: string;
    failedAt?: string;
    waiting?: string;
  }[];
}

export interface Block {
  kind: 'quote' | 'kv' | 'list' | 'tags' | 'answer';
  label?: string;
  text?: string;
  rows?: [string, string][];
  items?: string[];
}

export interface TaskTimeline {
  id: string;
  service: string;
  status: 'running' | 'interrupted' | 'completed' | 'failed' | 'cancelled';
  trigger: string;
  caller: string;
  startedAt: string;
  durationSeconds: number;
  inputTokens: number;
  outputTokens: number;
  costOre: number;
  steps: {
    id: string;
    type: string;
    title: string;
    summary: string;
    at: number;
    durationSeconds?: number;
    blocks: Block[];
  }[];
  serviceName?: string;
  version?: number;
  callerPseudonym?: string;
}

export interface EffectiveSetting {
  key: string;
  value: unknown;
  source: string;
  pinnedVersion?: number;
  defaultVersion: number;
  overridden: { layer: string; value: unknown }[];
  rejected: { layer: string; reason: string }[];
  locked?: string;
  label?: string;
  note?: string;
}

export type EffectiveSettings = Record<string, EffectiveSetting>;

export type RiskLevel = 'minimal' | 'limited' | 'high';

export type SettingType =
  'int' | 'float' | 'enum' | 'bool' | 'list' | 'secret' | 'risk' | 'text' | 'json';

export type Sensitivity = 'low' | 'medium' | 'high' | 'secret';

export type SettingScope = 'tenant' | 'service' | 'dataset';

export interface GridSetting {
  key: string;
  category: string;
  label: string;
  description: string;
  type: SettingType;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  multiline?: boolean;
  options?: { value: string; label: string }[];
  sensitivity: Sensitivity;
  scope: SettingScope[];
  platform: unknown;
  version: number;
  tenants: Record<string, unknown>;
  services: Record<string, unknown>;
}

export interface SettingsGrid {
  platformVersion: number;
  platformDate: string;
  tenants: string[];
  services: { tenant: string; name: string; risk?: RiskLevel }[];
  settings: GridSetting[];
}

export interface TenantDefinition {
  kind: DefinitionKind;
  id: string;
  name: string;
  latestVersion: number;
  publishedAt: string | null;
  publishedBy: string | null;
  publishedByName?: string;
  state?: 'active' | 'paused' | 'archived';
  internal?: boolean;
}

export interface VersionSummary {
  version: number;
  publishedBy: string;
  publishedByName?: string;
  publishedAt: string;
  reason: string;
}

export interface DefinitionVersion extends VersionSummary {
  definition: Record<string, unknown>;
  files: Record<string, string>;
}

export interface TenantDefinitionHistory {
  kind: DefinitionKind;
  tenant: string;
  id: string;
  latest: DefinitionVersion;
  versions: VersionSummary[];
}

export interface ConfigEntry {
  id: string;
  kind?: string;
  scope?: string;
  version: number;
  spec: Record<string, unknown>;
  mandatory?: boolean;
  builtin?: boolean;
  editable?: boolean;
  origin?: string;
  by?: string;
  at?: string;
  reason?: string;
}

export interface ConfigVersion {
  version: number;
  spec: unknown;
  deleted?: boolean;
  by: string;
  at: string;
  reason: string;
}

/** A run of a dataset pipeline, as `GET …/pipelines/{id}/executions` lists it (newest first). */
export interface PipelineRun {
  id: string;
  dataset: string;
  pipeline: string;
  status: 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
  startedBy: string;
  startedByName?: string | undefined;
  startedAt: string;
  endedAt?: string | undefined;
  error?: string;
  /** Runs as knowledge jobs in the worker; only such a run is sent back or admitted again. */
  runsAsJobs?: boolean;
  /** In lockdown, on a queued or running run not being cancelled: when its admission runs out. */
  admissionRunsOutAt?: string;
  /** Someone asked to cancel the run; it ends when its jobs have ended. */
  cancelRequestedAt?: string;
  /** The engine switch whose fill this run is; the switch controls it. */
  engineSwitch?: string;
  /** A replacement run: the run whose end started it. */
  replaces?: string;
  /** A push run: the files of one upload or delete. */
  push?: true;
  report?: {
    stored: number;
    skipped: number;
    failed: string[];
    failedDocuments?: number;
    /** What the listing found, set once it has ended. */
    new?: number;
    changed?: number;
    deleted?: number;
    unchanged?: number;
    chunks?: number;
  };
}

export interface IngestionBackend {
  name: string;
  available: boolean;
  reason?: string;
}

/** What the pipelines list says of a dataset's chunking (issue 1276). */
export interface PipelineChunking {
  default: { kind: string } & Record<string, unknown>;
  /** kinds: the strategy kinds that chunk from conversion parts. */
  parts: { available: boolean; reason?: string; kinds?: string[] };
  locked: Record<string, string>;
}

export interface JsonSchema {
  type?: string;
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: (string | number)[];
  enumTitles?: string[];
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  const?: unknown;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  'x-secret'?: boolean;
}

export type DataLocation = 'norway' | 'eu' | 'global';

export interface KnowledgeEngine {
  engine: string;
  title: string;
  tech?: string;
  builtin: boolean;
  runsAt?: string;
  dataLocation?: DataLocation;
  writeKeyRequired?: boolean;
  probe?: boolean;
  requiresBaseURL?: boolean;
  endpoint?: JsonSchema;
  endpointOptions?: JsonSchema;
  capabilities: string[];
}

export type EndpointStatus = 'ok' | 'unused' | 'skipped';

export type EngineCapability =
  | 'text_search'
  | 'vector_search'
  | 'hybrid'
  | 'filters'
  | 'facets'
  | 'full_document'
  | 'ordered_passages';

export interface KnowledgeEndpoint {
  id: string;
  name: string;
  scope: string;
  engine: string;
  title: string;
  tech?: string;
  builtin: boolean;
  runsAt: string;
  dataLocation?: DataLocation;
  embeddingModel?: string;
  writeKeyRequired: boolean;
  capabilities: { supported: EngineCapability[]; missing: EngineCapability[] };
  datasetCount: number;
  /** The datasets on the endpoint, with their owner and pipeline count. */
  datasets?: EndpointDataset[];
  status: EndpointStatus;
  shared: boolean;
  version: number;
}

export interface EndpointDataset {
  id: string;
  /** `platform` or the organisation number that owns the dataset. */
  scope: string;
  name: string;
  pipelines: number;
}

export type EngineSwitchState =
  | 'running'
  | 'failed'
  | 'comparing'
  | 'ready'
  | 'activating'
  | 'active'
  | 'rolled_back'
  | 'cancelled';

/** An engine switch of a platform dataset, as the API shows it (ADR 0025). */
export interface EngineSwitch {
  id: string;
  sid: string;
  from: string;
  to: string;
  state: EngineSwitchState;
  progress: { percent: number; documents: number; total?: number; already?: number };
  error?: { message: string; percent: number };
  generation?: string;
  failedDocuments?: number;
  /** A copy into the knowledge database: copied, skipped by reason and failed documents (#366). */
  copy?: { copied: number; skipped: Record<string, number>; failed: number };
  /** A copy of named documents: how many; it can be compared but never activated. */
  subset?: number;
  method?: 'copy' | 'reingest';
  minimumReasonLength: number;
  canRollback: boolean;
  comparison?: {
    cases: number;
    hitAt5: [number, number];
    meanRank: [number | null, number | null];
    verdict: 'same' | 'better' | 'worse';
  };
  comparisonNote?: string;
  /** In lockdown, while the switch has open runs: the earliest time one of their admissions runs out. */
  admissionRunsOutAt?: string;
}

export interface MethodEstimate {
  available: boolean;
  reason?: string;
  costNok: { min: number; max: number };
  durationMinutes: { min: number; max: number };
}

/** What a copy or a re-ingest into an endpoint would cost, or why it cannot run (ADR 0025). */
export interface SwitchEstimate {
  basis: { documents: number; counted: boolean; chunks?: number; tokens?: number };
  copy?: MethodEstimate;
  reingest: MethodEstimate;
  /** The embedding models the platform serves, for a dataset that has none of its own. */
  embeddings?: { model: string; dimensions: number }[];
}

/** A document in a dataset; from a search hit only what the hit says of it. */
export interface DatasetDocument {
  id: string;
  title?: string;
  url?: string;
  fields?: Record<string, unknown>;
  status?: 'indexed' | 'failed' | 'pending';
  /** The uploaded file it was read from. */
  original?: { name: string; size: number };
  chunkCount?: number;
}

export interface DatasetDocumentsPage {
  total: number;
  totalExact: boolean;
  /** How many the search found, when one was asked for. */
  found?: number;
  /** How many the whole dataset has of each; only the indexed are listed. */
  statusCounts?: { indexed: number | null; failed: number; pending: number };
  listing: { query: boolean };
  documents: DatasetDocument[];
}

/** One hit of a direct dataset search, in rank order. */
export interface DatasetSearchHit {
  id: string;
  document?: string;
  title?: string;
  url?: string;
  position?: number;
  page?: number;
  pageEnd?: number;
  score: number;
  text: string;
  fields: Record<string, unknown>;
}

/** What a direct dataset search answers: the hits and what was searched. */
export interface DatasetSearchAnswer {
  dataset: string;
  profile: string;
  filters: Record<string, unknown>;
  limit: number;
  found?: number;
  warning?: string;
  tookMs: number;
  hits: DatasetSearchHit[];
}

export interface DatasetSearchRequest {
  query: string;
  filters?: Record<string, unknown>;
  profile?: string;
  limit?: number;
}

/** A dataset's conversion counts on the knowledge server, per file (#921). */
export interface ConversionState {
  conversions: {
    converter: string;
    version: string;
    settings: Record<string, unknown>;
    settingsHash: string;
    derivation: { name: string; version: number };
    files: number;
    refused: number;
  }[];
  textLayerOnly: number;
  short: number;
  unmeasured: number;
  failed: number | null;
}

/** The engine a platform dataset searches now, and the switch it is in, if any. */
export interface DatasetEngine {
  dataset: string;
  endpoint: string;
  embedding: { model: string; dimensions: number } | null;
  canSwitch: boolean;
  activeSwitch?: EngineSwitch;
  previous?: { endpoint: string; title: string; keptUntil: string; switch: string };
}

export interface KnowledgeEndpointItem {
  id: string;
  kind: 'knowledge-endpoint';
  scope: string;
  version: number;
  spec: Record<string, unknown>;
}

export interface PlatformSecret {
  name: string;
  ref: string;
  set: boolean;
  changedAt?: string;
  usedBy: { kind: string; id: string }[];
}

export interface StoredSecret {
  ref: string;
  name: string;
  updatedAt?: string;
}

export interface EndpointTestResult {
  ok: boolean;
  engine?: string;
  code?: string;
  message: string;
  ms: number;
}

export interface Decision {
  by?: string;
  byName?: string;
  at?: string;
  reason?: string;
}

export interface BlockApprovalRequest {
  id: string;
  tenant: string;
  tenantName?: string;
  block: {
    kind: string;
    id: string;
    version: string;
    name?: string;
    publisher?: string;
    dataLocation?: Residency | null;
    rule?: { rule: string; ownedBy: string; text: string };
    access?: { type: string; value: string; note: string }[];
    scores?: { testSet: string; service: string; score: number }[];
    services?: string[];
  };
  reason?: string;
  requestedBy?: string;
  requestedAt: string;
  status?: string;
  state?: string;
  grants?: string;
  decision?: Decision;
}

export interface SkillShareRequest {
  id: string;
  tenant: string;
  tenantName?: string;
  skill: string;
  skillName?: string;
  version: string | number;
  state: string;
  by?: string;
  byName?: string;
  at: string;
  reason?: string;
  decision?: Decision & { approved?: boolean };
  detail?: {
    description: string;
    instructions: string;
    tools: string[];
    test: { score: number | null; passed?: number; total?: number; threshold: number };
    previous?: { version: number; instructions: string };
  };
}

export interface PlatformProposal {
  id: string;
  tenant: string;
  tenantName?: string;
  title: string;
  summary?: string;
  status: string;
  createdAt: string;
  createdBy?: string;
  requestedByName?: string;
  caseId?: string;
  ask?: string;
  detail?: string;
  forService?: { id: string; name: string };
  platformChange?: { status: 'sent' | 'under_review' | 'planned' | 'rejected'; caseId?: string };
  decision?: Decision;
}

export interface AccessRequest {
  id: string;
  org: string;
  orgName?: string;
  contactName?: string;
  contactEmail?: string;
  purpose?: string;
  requestedBy?: string;
  requesterName?: string;
  requestedAt: string;
  status: string;
  terms?: { at: string; version?: string };
  decision?: { by: string; byName?: string; at: string; reason: string };
}

export interface TenantKey {
  id: string;
  name: string;
  prefix?: string | null;
  lastFour?: string | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
}

export interface QuarantinedDefinition {
  tenant: string;
  kind: string;
  id: string;
  version?: number | string;
  errors: (string | { path?: string; message: string })[];
  at: string;
}

/** Data on the knowledge server for a dataset the catalog has never known (issue 250). */
export interface KnowledgeOrphan {
  dataset: string;
  generations: string[];
  documents: number;
  chunks: number;
  lastChange?: string;
  checkedAt: string;
}

export type ApiBindings = Record<ModelOperation, string>;

export interface ModelApi {
  id: string;
  kind: ModelOperation;
  family: string;
  source: 'built-in' | 'bundled' | 'uploaded';
  status: string;
  summary?: string;
  models: string[];
}

export interface DiscoveryRule {
  source?: string;
  from?: string;
  idPrefix?: string;
  include?: string[];
  exclude?: string[];
  capabilities?: Capability[];
  apis?: ApiBindings;
}

export interface ModelEndpointInput {
  baseURL: string;
  auth:
    | { kind: 'api-key' | 'bearer'; secret: string; header?: string }
    | { kind: 'federated-app'; clientId: string; tenant: string; scope: string };
  families: Record<string, string>;
  gateway?: boolean;
  discovery?: DiscoveryRule[];
  settings?: Record<string, string>;
  keys?: Record<string, string>;
}

export interface ModelSettings {
  endpoint: string;
  deployment: string;
  family?: string;
  residency: Residency;
  capabilities: Capability[];
  apis?: ApiBindings;
  enabled: boolean;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AnswerSource {
  index?: number;
  title: string;
  url?: string;
}

export interface ServiceAnswer {
  text: string;
  sources: AnswerSource[];
}

export interface OperatorFlag {
  key: string;
  description: string;
  owner: string;
  removeBy: string;
  selfService: boolean;
  rows: {
    tenant: string;
    tenantName?: string;
    person?: { issuer: string; subject: string };
    personName?: string;
    on: boolean;
    by: string;
    byName?: string;
    at: string;
    reason: string;
    expiresAt?: string;
    expired?: boolean;
  }[];
}

export interface FlagChange {
  tenant: string;
  person?: { issuer: string; subject: string };
  on: boolean | null;
  expiresAt?: string;
}

export type QuotaRequestState = 'pending' | 'approved' | 'rejected';

export interface QuotaRequestRow {
  id: string;
  tenant: string;
  tenantName: string;
  monthlyTokens: number;
  reason: string;
  requestedBy: string;
  requestedByName?: string;
  requestedAt: string;
  state: QuotaRequestState;
  decision?: { by: string; byName?: string; at: string; reason: string };
  quota?: { usedTokens: number; monthlyTokens: number };
}
