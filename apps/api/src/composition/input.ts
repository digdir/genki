import type {
  Catalogs,
  ModelDiscoverySettings,
  DatasetDrops,
  StateAccountsStore,
  StortingetStore,
  KnowledgeOrphans,
  EnvironmentTier,
} from '@genai/composition';
import type {
  SecretResolver,
  TokenProviders,
  FederatedTokens,
  PolicyDecisionPoint,
  EventLog,
  TaskStore,
  StateStore,
  ThreadErasure,
  TaskContentErasure,
  ProviderObjectStore,
  MediaOutputConfig,
  HostnameClaimStore,
} from '@genai/kernel';
import {
  type PluginSchemas,
  type SkillFinder,
  type FlowFinder,
  type DefinitionStore,
  SettingsRegistry,
} from '@genai/definitions';
import type { ConversationStore, UserProjectStore, UserMemoryStore } from '@genai/conversations';
import type { AuditEntry } from '../admin.js';
import type {
  ModelClassificationStore,
  DiscoveredModelStore,
  ProcessorRecordCheck,
} from '@genai/port-model';
import type { FlagKey } from '@genai/contracts/flags';
import type { BlobStore } from '@genai/port-blob';
import type { UploadConvertJob, TraceDeliveryStore, TriggerRunStore } from '@genai/jobs';
import type { KeptDocumentsService } from '../kept-documents.js';
import type { BlockDraftStore } from '@genai/block-ops';
import type { EgressOptions, ConnectionRegistry } from '@genai/providers-mcp-client';
import type {
  Evaluator,
  Gate,
  WaitOptions,
  TestSetStore,
  EvalRunStore,
  FeedbackStore,
  CandidateStore,
  LabelStore,
  SinkLabelStore,
} from '@genai/eval';
import type { WorkloadTrust } from '../binder-token.js';
import type { DemoServiceApps } from '../demo-service-apps.js';
import type { TracingOptions } from '../trace-connections.js';
import type { TenantDirectoryStore, TaskIndex, TenantSecretStore } from '../extensions.js';
import type { ExecutionStore } from '../ingestion.js';
import type { TenantApiKeys, KeyPolicyStore } from '../routes/portal-routes.js';
import type { PriceSpec, Usage, Principal } from '@genai/contracts';
import type { TraceStatus } from '../routes/console-routes.js';
import type { ClientStore, WebhookDeliveryStore } from '@genai/identity';
import type { AppGuestStore } from '../app-guests.js';
import type { ResearchSpendStore } from '../research-turns.js';
import type { HostingRules } from '../hosts.js';
import type { Assembly } from '../assembly.js';
import type { HostnameSetup } from '../hostname-claims.js';
import type { UsageReads } from '@genai/port-usage';
import type { WebhookSender } from '../webhooks.js';
import type { PlatformEndpoints } from '../frontends.js';
import type { ConfigurablesInput } from '../configurables.js';
import type { KnowledgePools } from '@genai/providers-pgvector';
import type { KnowledgeAdapter, IndexWriterAdapter } from '@genai/port-knowledge';
import type { EmbeddingAdapter } from '@genai/port-embedding';
import type { RerankAdapter } from '@genai/port-rerank';
import type { ChangeFeed } from '../change-feed.js';
import type { DraftLog, LiveLimits } from '../live-drafts/hub.js';
import type { LiveBus } from '../live-drafts/bus.js';
import type { PlatformModuleFactory } from '../platform-modules.js';
import type { HookSender } from '../hooks.js';
import type { RateLimiter } from '../rate-limit.js';
import type { EvalSlotLimits } from '../eval-slots.js';
import type { ApiLog } from '../failure-log.js';
import type { DocumentConverter, DeclaredPhraseArchive } from '@genai/ingest';
import type { KudosAccess } from '../index-ingestion.js';
import type { Lockdown } from '../lockdown.js';
import type { DescriptorRegistry } from '@genai/operations';
import type { Caller } from './callers.js';
import type { ServiceRequirementShape } from './gates.js';

export interface PlatformInput {
  catalogs: Catalogs;
  /** Keep the user's own text in what a run logs the model got: `TRACES_CONTENT` in dev mode only. */
  contextText?: boolean;
  secrets: SecretResolver;
  tokenProviders?: TokenProviders;
  federatedTokens?: FederatedTokens;
  definitions: (
    plugins: PluginSchemas,
    sharedSkill?: SkillFinder,
    sharedFlow?: FlowFinder,
  ) => DefinitionStore;
  policy: PolicyDecisionPoint;
  authenticate(request: Request): Promise<Caller | undefined>;
  log?: EventLog;
  tasks?: TaskStore;
  state?: StateStore;
  conversations?: ConversationStore;
  /** A login's own projects in the hosted assistant (#1172). */
  userProjects?: UserProjectStore;
  /** A login's memory in a service and «Om deg» (ADR 0088). */
  userMemory?: UserMemoryStore;
  /** The audit log the portal's «Logg» reads, for events of a user's own projects. */
  audit?: (entry: AuditEntry) => Promise<void>;
  threadErasure?: ThreadErasure;
  taskErasure?: TaskContentErasure;
  modelClassifications?: ModelClassificationStore;
  discoveredModels?: DiscoveredModelStore;
  modelDiscovery?: ModelDiscoverySettings;
  providerObjects?: ProviderObjectStore;
  onWarning?: (message: string) => void;
  envFlags?: readonly FlagKey[];
  observe?: (log: EventLog) => EventLog;
  blobStore?: BlobStore;
  /** Sends `upload.convert`, so the worker reads a PDF or Word file sent with a question (ADR 0077). */
  uploadConvert?: (job: UploadConvertJob) => Promise<void>;
  /** A person's kept documents: their rows, and the worker's read and delete jobs (ADR 0077). */
  kept?: KeptDocumentsService;
  blockDrafts?: BlockDraftStore;
  mediaOutput?: MediaOutputConfig;
  egress?: EgressOptions;
  ownHosts?: readonly string[];
  catalogSkips?: string[];
  evaluators?: Map<string, Evaluator>;
  gates?: Map<string, Gate>;
  platformTenant?: string;
  /** The platform's version (APP_VERSION), recorded as the commit of eval runs it starts. */
  appVersion?: string;
  demoRecorderKeyDigest?: string;
  demoRecorder?: 'scheduled';
  demoRecorderTrust?: WorkloadTrust;
  demoRecorderJob?: (recording: string) => Promise<void>;
  /** Signs the recorder in to a service's hosted app; only on the test tier with a recorder (ADR 0059). */
  demoRecorderSignIn?: DemoServiceApps['signIn'];
  /** Tenants' Langfuse connections: Digdir's instance and whether it may receive content. */
  tracing?: TracingOptions;
  /** Every trace sent to a tenant's sink, until its delete is confirmed. */
  traceDeliveries?: TraceDeliveryStore;
  /** How an eval run waits for a sink's judges' scores; tests poll fast. */
  evalWait?: WaitOptions;
  tenantDirectory?: TenantDirectoryStore;
  taskIndex?: TaskIndex;
  ingestionExecutions?: ExecutionStore;
  apiKeys?: TenantApiKeys;
  keyPolicies?: KeyPolicyStore;
  prices?: Record<string, PriceSpec>;
  traces?: () => TraceStatus | undefined;
  databasePing?: () => Promise<unknown>;
  organizationRegistry?: { url: string; fetch?: typeof fetch };
  serviceRequirement?: (tenant: string, service: string) => ServiceRequirementShape;
  clients?: ClientStore;
  appGuests?: AppGuestStore;
  researchSpend?: ResearchSpendStore;
  reservedClientIds?: string[];
  hosting?: HostingRules;
  blockOrigin?: string | undefined;
  assembly?: Assembly | undefined;
  hostnames?: Omit<HostnameSetup, 'claims'> & { claims?: HostnameClaimStore };
  binder?: WorkloadTrust;
  documentFileOrigins?: readonly string[];
  platformLogin?: { clientId: string; audience: string };
  webhookDeliveries?: WebhookDeliveryStore;
  triggerRuns?: TriggerRunStore;
  gatewayUsage?: UsageReads;
  webhookSend?: WebhookSender;
  webhookEgress?: EgressOptions;
  endpoints?: PlatformEndpoints;
  settings?: SettingsRegistry;
  tenantSecrets?: TenantSecretStore;
  connections?: ConnectionRegistry;
  evalStores?: {
    testSets: TestSetStore;
    runs: EvalRunStore;
    feedback: FeedbackStore;
    candidates: CandidateStore;
  };
  labels?: LabelStore;
  /** Labels brought back from tenants' trace sinks, pending until an operator accepts them. */
  sinkLabels?: SinkLabelStore;
  configurables?: ConfigurablesInput;
  /** Finished drops of deleted datasets on the knowledge database, which free their ids (issue 250). */
  datasetDrops?: DatasetDrops;
  /** The stored copy of DFØ's state accounts that state-accounts@1 sums (ADR 0082); in memory when left out. */
  stateAccounts?: StateAccountsStore;
  /** Stored copy of Stortinget's cases and written questions stortinget@1 reads (ADR 0082); in memory when left out. */
  stortinget?: StortingetStore;
  /** Data on the knowledge server the catalog has never known, as the nightly check lists it (issue 250). */
  knowledgeOrphans?: Pick<KnowledgeOrphans, 'list'>;
  knowledgeServer?: KnowledgePools;
  /** Search engines beside the built-in ones, such as a test's in-memory engine. */
  knowledgeEngines?: { adapter: KnowledgeAdapter; writer: IndexWriterAdapter }[];
  embeddingAdapters?: EmbeddingAdapter[];
  /** Rerank engines for rerankers without an API; none is built in (ADR 0048). */
  rerankAdapters?: RerankAdapter[];
  ingestFolderRoot?: string;
  ingestWorkingDirectory?: string;
  ingestParquetMaxBytes?: number;
  changes?: ChangeFeed;
  liveDrafts?: {
    log?: DraftLog;
    bus?: LiveBus;
    onError?: (error: unknown) => void;
    limits?: Partial<LiveLimits>;
    streamMs?: number;
    heartbeatMs?: number;
  };
  modules?: PlatformModuleFactory[];
  hookSender?: HookSender;
  verifyPluginsOnBoot?: boolean;
  rateLimits?: { limiter?: RateLimiter };
  serviceLimits?: { deadlineMs?: number; budget?: Usage };
  /** The clock a thread's last run is held against its deadline with; tests fix it. */
  now?: () => number;
  evalSlots?: Partial<EvalSlotLimits>;
  logger?: ApiLog;
  logFailureMessages?: boolean;
  documentConverter?: DocumentConverter;
  kudos?: KudosAccess;
  phraseArchive?: DeclaredPhraseArchive;
  lockdown?: Lockdown;
  environmentTier?: EnvironmentTier;
  testRunnerKeys?: boolean;
  isOperator?: (principal: Principal) => boolean;
  processorRecords?: ProcessorRecordCheck;
  descriptors?: DescriptorRegistry;
}
