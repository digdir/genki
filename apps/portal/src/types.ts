export type DefinitionKind = 'Service' | 'StepFlow' | 'Skill';

export interface DefinitionListItem {
  kind: DefinitionKind;
  id: string;
  latestVersion: number;
}

export interface VersionSummary {
  version: number;
  publishedBy: string;
  publishedByName?: string;
  publishedAt: string;
  reason: string;
}

export interface PublishedDefinition extends VersionSummary {
  kind: DefinitionKind;
  tenant: string;
  id: string;
  definition: Record<string, unknown>;
  files?: Record<string, string>;
}

export interface AddressOutcome {
  outcome: 'assigned' | 'skipped' | 'failed';
  hostname?: string;
  state?: HostnameState;
  reason?:
    | 'no_zone'
    | 'not_published'
    | 'no_interface'
    | 'had_address'
    | 'has_hostname'
    | 'operators_only';
}

export interface PublishResult extends PublishedDefinition {
  environments?: { name: string; version: number | null; followsPublishes: boolean }[];
  address?: AddressOutcome;
}

export interface DefinitionWithHistory {
  kind: DefinitionKind;
  tenant: string;
  id: string;
  latest: PublishedDefinition;
  versions: VersionSummary[];
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  error?: string;
  errors?: { path: string; message: string; id?: string }[];
  reason?: string;
}

export interface Organisation {
  orgNumber: string;
  name: string;
  actions?: string[];
}

export type PortalRight =
  | 'use-services'
  | 'manage-services'
  | 'manage-datasets'
  | 'register-building-blocks'
  | 'view-usage';

export interface Session {
  name: string;
  email?: string;
  organisations: Organisation[];
  token?: string;
}

export type TaskStatus = 'running' | 'interrupted' | 'completed' | 'failed' | 'cancelled';

export interface TimelineBlock {
  kind:
    'quote' | 'kv' | 'list' | 'tags' | 'answer' | 'fields' | 'doc' | 'error' | 'note' | 'reasoning';
  label?: string;
  text?: string;
  rows?: [string, string][];
  items?: string[] | [string, string][];
  title?: string;
  body?: string;
  sources?: string[];
  media?: { id: string; mediaType: string; bytes: number }[];
}

export type TimelineStepState =
  | 'ok'
  | 'running'
  | 'waiting'
  | 'pending'
  | 'failed'
  | 'cancelled'
  | 'rejected'
  | 'skipped'
  | 'partial'
  | 'retried';

export interface TimelineStep {
  id: string;
  type: string;
  title: string;
  summary: string;
  at: number;
  durationSeconds?: number;
  blocks: TimelineBlock[];
  state?: TimelineStepState;
  tokens?: number;
  description?: string;
  depth?: number;
  model?: string;
  finishReason?: string;
  refusalCategory?: string;
  iteration?: number;
  phase?: string;
  phaseTitle?: string;
  role?: 'planner' | 'checker';
  warning?: true;
  raw?: unknown;
}

export interface RunErasure {
  reason: 'conversation-deleted' | 'retention' | 'erased';
  at?: string;
}

export interface TaskTimeline {
  id: string;
  service: string;
  serviceName?: string;
  status: TaskStatus;
  trigger: string;
  caller: string;
  startedAt: string;
  durationSeconds: number;
  inputTokens?: number;
  outputTokens?: number;
  costOre?: number | null;
  costMicroNok?: number | null;
  erasure?: RunErasure;
  steps: TimelineStep[];
  stats?: { byModel?: { model: string }[] };
}

export type Residency = 'norway' | 'eu' | 'global';

export interface ModelPrice {
  inputPerThousand: number;
  outputPerThousand: number;
}

export interface ModelOption {
  id: string;
  name?: string;
  family?: string;
  residency: Residency;
  capabilities: string[];
  operations?: string[];
  price?: ModelPrice | null;
  parameters?: {
    temperature?: { mode: 'unsupported' } | { mode: 'fixed'; value: number | string };
  };
  available?: boolean;
  reason?: 'not_allowed' | 'requires_approval';
}

export interface DatasetSummary {
  id: string;
  name: string;
  description: string;
  'enabled?': boolean;
  status: string;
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

export type SettingLayer = 'platform' | 'tenant' | 'service' | 'call' | 'dataset';

export interface SettingInfo {
  key: string;
  description: string;
  category: string;
  axis: 'service' | 'dataset';
  sensitivity: 'normal' | 'secret';
  default: unknown;
  settableAt: string[];
  operatorOnly?: boolean;
  schema?: Record<string, unknown>;
}

export interface SettingDefaultVersion {
  key: string;
  version: number;
  value: unknown;
  changedAt?: string;
  changedBy?: string;
  reason?: string;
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
}

export interface ServiceImpact {
  tenant: string;
  service: string;
  version: number;
  status: 'changes' | 'pinned' | 'overridden' | 'unchanged';
  before: unknown;
  after: unknown;
}

export interface SettingPreview {
  dryRun: true;
  services: ServiceImpact[];
}

export type Split = 'train' | 'validation' | 'holdout';

export interface TestCaseSummary {
  id: string;
  split: Split;
  type?: string;
  input: string | { data?: unknown; parts?: unknown[] };
  tags: string[];
  needsReview: boolean;
  expected: { referenceAnswer?: string; criteria?: Record<string, string>; sources?: unknown[] };
}

export interface TestSet {
  metadata: { tenant: string; id: string; name: string; version: number };
  spec: { service?: string; corpus?: string; cases: TestCaseSummary[] };
}

export interface MetricSummary {
  mean: number;
  ci: [number, number];
  n: number;
}

export interface EvalRunSummary {
  id: string;
  testSet: { tenant: string; id: string; version: number };
  capability: string;
  startedAt: string;
  endedAt: string;
  provenance: { commit: string; servedModels: string[]; judges: string[] };
  metrics: Record<string, MetricSummary>;
}

export interface FeedbackItem {
  service?: string;
  question?: string;
  rating: 'up' | 'down';
  comment?: string;
  reasons?: string[];
  at: string;
}

export interface CapabilityFileLimits {
  accepts: string[];
  max_bytes: number;
  max_count: number;
}

export interface CapabilityModel {
  id: string;
  description?: string;
  _agent_id?: string;
  _mode?: string;
  _media?: CapabilityFileLimits;
  _files?: CapabilityFileLimits;
}

export interface UnmaskedInputUse {
  flow: string;
  step: string;
  stepName?: string;
  descriptor: string;
  operation: string;
  mediaType: string;
  consent?: { mediaType: string; reason: string };
}

export interface ValidationResult {
  valid: boolean;
  errors: { path: string; message: string }[];
  unmaskedInput?: UnmaskedInputUse[];
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  requests: number;
  runs?: number;
  failedRequests?: number;
  costMicroNok: number | null;
  priced?: boolean;
  unpricedModels?: string[];
  bySource?: { source: UsageSourceId; usage: UsageTotals }[];
}

export type UsageSourceId = 'genki' | 'gateway';

export interface TaskActor {
  kind: 'person' | 'api-key' | 'system' | 'guest';
  id?: string;
  name?: string;
}

export type RunChannel = 'api-key' | 'interface' | 'api' | 'playground' | 'batch';

export interface TaskRow {
  id: string;
  status: string;
  service: string;
  serviceName?: string;
  excerpt?: string;
  erasure?: RunErasure;
  actor?: TaskActor;
  capability: string;
  version?: number | null;
  environment?: string | null;
  createdAt: string;
  endedAt: string | null;
  usage?: UsageTotals;
  failure?: { code: string; reason: string; step?: string };
  channel?: RunChannel | null;
  frontend?: string;
  cancellable?: boolean;
  interrupt?: { id: string; reason: string; expiresAt?: string };
}

export interface ServiceLifecycleView {
  state: 'active' | 'paused' | 'archived';
  reason?: string;
  by?: string;
  byName?: string;
  at?: string;
}

export interface ServiceSummaryView {
  id: string;
  name: string;
  purpose: string;
  outputKind: string;
  channels: string[];
  model?: { id: string; residency: Residency | null } | null;
  dataLocation?: Residency | null;
  latestVersion: number | null;
  status: 'active' | 'paused';
  statusReason: string | null;
  lifecycle: 'active' | 'paused' | 'archived';
  updatedAt: string | null;
  updatedBy: string | null;
  updatedByName?: string;
  runsThisWeek: number;
}

export interface Overview {
  services: {
    id: string;
    name: string;
    latestVersion: number | null;
    status?: 'active' | 'paused';
    runsThisWeek?: number;
  }[];
  recentTasks: TaskRow[];
  usageThisMonth?: UsageTotals;
  qualityWarnings: { service: string; message: string }[];
  review: { pendingToolChanges: number; failedTasksLastDay: number };
}

export interface SharedService {
  tenant: string;
  id: string;
  name: string;
  purpose: string;
  version: number | null;
  riskClass: string | null;
  residency: string | null;
  dataLocation?: Residency | null;
  model?: string | null;
  exposure: string[];
  variants: { id: string; publicName: string; aliases: string[] }[];
}

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string | null;
  lastFour: string | null;
  scopes: string[];
  datasets: string[];
  agents: string[];
  callsPerMinute?: number | null;
  service?: string | null;
  policy?: string | null;
  createdAt: string | null;
  createdBy?: string | null;
  createdByName?: string;
  lastUsedAt?: string | null;
  modelsInLockdown?: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  testRunner?: boolean;
}

export type ClientChannel = 'mcp' | 'openai' | 'rest' | 'conversations' | 'feedback' | 'facets';
export type WebhookEvent = 'task.completed' | 'feedback.received';

export interface ClientSpec {
  service: string;
  environments?: string[];
  kind: 'server' | 'browser';
  url?: string;
  channels: ClientChannel[];
  allowedOrigins: string[];
  oidc?: {
    clientId: string;
    audience?: string;
    redirectUris: string[];
    postLogoutRedirectUris?: string[];
  };
  webhook?: { url: string; events: WebhookEvent[]; secret: string };
  hosted?: boolean;
  hostnames?: { hostname: string; environment?: string }[];
}

export interface WebhookDelivery {
  id: string;
  event: string;
  at: string;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface ClientView {
  definition: {
    apiVersion: string;
    kind: 'Client';
    metadata: { tenant: string; id: string; name?: string };
    spec: ClientSpec;
  };
  version: number;
  updatedAt: string;
  updatedBy: string;
  deliveries: WebhookDelivery[];
}

export interface ClientsView {
  clients: ClientView[];
  endpoints: Partial<Record<ClientChannel, string[]>>;
  oidc: { issuer?: string; audience?: string; altinnResource?: string };
}

export type HostnameState =
  'pending-dns' | 'binding' | 'active' | 'failed' | 'lapsed' | 'removing' | 'removed';

export interface DnsRecordView {
  type: 'TXT' | 'CNAME' | 'A';
  name: string;
  value: string;
}

export interface HostnameView {
  id: string | null;
  hostname: string;
  client: string;
  environment: string | null;
  redirectTo: string | null;
  apex: boolean;
  assigned: boolean;
  managed: boolean;
  state: HostnameState;
  failure: string | null;
  records: DnsRecordView[];
  checkedAt: string | null;
  createdAt: string | null;
}

export interface ServiceHostnamesView {
  client: string | null;
  hostnames: HostnameView[];
  assigns: boolean;
}

export interface ServiceKeyView extends ApiKeyView {
  service: string | null;
  client: string | null;
  lastUsedAt: string | null;
  rotatedFrom: string | null;
  allowedOverrides: string[];
  environments?: string[];
}

export interface AccessView {
  services: {
    id: string;
    name: string;
    publicName: string;
    requirement: { resource: string; action: string; scope?: string };
  }[];
  keys: ApiKeyView[];
  testRunnerKeys?: boolean;
}

export interface UsageReport {
  from: string;
  to: string;
  priced: boolean;
  totals: UsageTotals;
  daily: {
    date: string;
    usage: UsageTotals;
    byService?: Record<
      string,
      UsageTotals & { latency?: { p50Ms: number; p95Ms: number; runs: number } | null }
    >;
    byModel?: Record<string, UsageTotals>;
    testing?: UsageTotals;
    ingestion?: UsageTotals;
    internal?: UsageTotals;
  }[];
  byService: {
    service: string;
    title?: string;
    usage: UsageTotals;
    latency?: { p50Ms: number; p95Ms: number; runs: number } | null;
    people?: number | null;
  }[];
  byModel: { model: string; source?: UsageSourceId; usage: UsageTotals }[];
  bySubject?: {
    subject: { kind: string; id: string; org?: string } | null;
    usage: UsageTotals;
    cost: { currency: string; micros: number };
    rate: number | null;
    rateDay: string | null;
  }[];
  byProject?: { project: string; name: string; usage: UsageTotals }[];
  project?: string;
  byEnvironment?: { environment: string; usage: UsageTotals }[];
  environment?: string;
  quota?: UsageQuota;
  ingestion?: { usage: UsageTotals };
  internal?: { usage: UsageTotals };
}

export interface UsageQuota {
  usedTokens: number;
  monthlyTokens: number;
  usedPercent: number;
  alertPercent: number;
  alert: boolean;
}

export interface ToolConnectionView {
  id: string;
  name: string;
  lastSync?: { at: string; ok: boolean; code?: string; message?: string };
}

export interface ConnectionView {
  id: string;
  name: string;
  endpoint: string;
  version: string;
  allow: { host: string; port?: number }[];
  auth: { kind: string; secret: string } | null;
  tools: { name: string; description: string }[];
  pending: { name: string; description: string }[];
}

export interface IntegrationsView {
  connections: ConnectionView[];
  traces: { enabled: boolean; content: boolean };
}
