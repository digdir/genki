import type { ClientStore, GuestLimit } from '@genai/identity';
import type { AppGuestStore } from './app-guests.js';
import type { FoundAnswer } from './answer-document.js';
import type { KeptDocumentsService } from './kept-documents.js';
import type { BlockDraftStore } from '@genai/block-ops';
import type {
  EnvironmentTier,
  Flags,
  LiveDescriptorRegistry,
  OperationGovernanceStore,
  OperationTry,
  OperationTryOutcome,
} from '@genai/composition';
import type { Event, Principal, Task } from '@genai/contracts';
import type { AddressOutcome } from './hostname-claims.js';
import type {
  DefinitionStore,
  PluginSchemas,
  SettingsRegistry,
  ValidationError,
} from '@genai/definitions';
import type { CandidateStore, EvalRunStore, FeedbackStore, TestSetStore } from '@genai/eval';
import type { Capability as KernelCapability, Kernel, TaskStore } from '@genai/kernel';
import type { TriggerRunStore } from '@genai/jobs';
import type { BlobStore } from '@genai/port-blob';
import type { RuntimeDocumentStore } from '@genai/adapter-openai';
import type { IndexWriterRouter, KnowledgeRouter } from '@genai/port-knowledge';
import type { ModelRouter, ProcessorRecordCheck, Residency } from '@genai/port-model';
import type { ConnectionRegistry } from '@genai/providers-mcp-client';
import type { Env, Hono, Schema } from 'hono';
import type { Access } from './access.js';
import type { Admin, AdminHandler } from './admin.js';
import type { WorkloadTrust } from './binder-token.js';
import type { CatalogRegistry } from './catalog-registry.js';
import type { ChangeTopic } from './change-feed.js';
import type { ConfigEntryStore } from './config-store.js';
import type { DatasetDrops } from '@genai/composition';
import type { ApiLog } from './failure-log.js';
import type { OperationsOverview } from './operations.js';
import type { DraftDecoration, DraftRunner, ModelPrice } from './draft-runner.js';
import type { EvalSlots } from './eval-slots.js';
import type { TaskIndex } from './extensions.js';
import type { IngestSourceConfig } from './index-ingestion.js';
import type { IngestionService } from './ingestion.js';
import type { EngineDescription } from './knowledge-engines.js';
import type { SearchModuleExtras } from './knowledge-endpoints.js';
import type { createWebhooks } from './webhooks.js';
import type { HookRuntime } from './hooks.js';
import type { ContractSetup, PluginRegistry } from '@genai/plugins';
import type { ExternalPlugin, PluginRuntime } from './external-plugins.js';
import type {
  ConnectionToolSource,
  EgressOptions,
  TenantSecrets,
} from '@genai/providers-mcp-client';
import type { TraceDeliveryStore } from '@genai/jobs';
import type { TraceSinks, TracingOptions } from './trace-connections.js';
import type { SinkLabels } from './sink-labels.js';
import type { TrackedWork } from './tracked-work.js';
import type { InboxItem } from './operator-inbox.js';
import type { Assembly } from './assembly.js';
import type { LiveDrafts } from './live-drafts/module.js';
import type { DemoServiceApps } from './demo-service-apps.js';

export interface ModuleDeps extends Omit<SearchModuleExtras, 'now'> {
  platformTenant: string;
  blockOrigin?: string;
  assembly?: Assembly;
  catalog: CatalogRegistry;
  definitions: DefinitionStore;
  plugins: PluginSchemas;
  settings: SettingsRegistry;
  configEntries: ConfigEntryStore;
  clients?: Pick<ClientStore, 'list'>;
  /** Finished drops of deleted datasets on the knowledge database (issue 250). */
  datasetDrops?: Pick<DatasetDrops, 'list'>;
  blockDrafts: BlockDraftStore;
  flags: Flags;
  models: ModelRouter;
  knowledge: KnowledgeRouter;
  writers: IndexWriterRouter;
  engines(): EngineDescription[];
  ingestion: IngestionService;
  modelAdmission?: (principal: Principal) => boolean;
  readOnly?: (principal: Principal) => boolean;
  evalStores: {
    testSets: TestSetStore;
    runs: EvalRunStore;
    feedback: FeedbackStore;
    candidates: CandidateStore;
  };
  connections: ConnectionRegistry;
  blobs: BlobStore;
  /** The origins a listed PDF may be fetched from (ADR 0066). */
  documentFileOrigins?: readonly string[];
  /** The one intake for files a person sends: checks, and PDF and Word read by the worker (ADR 0077). */
  uploads: RuntimeDocumentStore;
  /** A person's kept documents («Dine dokumenter», ADR 0077); absent without a database and a worker. */
  kept?: KeptDocumentsService;
  /** Whether the caller owns this project of theirs (#1172): its documents are reached only then. */
  ownProject?: (principal: Principal, project: string) => Promise<boolean>;
  answerOf?: (
    principal: Principal,
    conversation: string,
    task: string,
  ) => Promise<FoundAnswer | undefined>;
  guestLimitOf?: (tenant: string, client: string) => Promise<GuestLimit | undefined>;
  appGuests?: Pick<AppGuestStore, 'guests'>;
  guestEnded?: (principal: Principal) => Promise<boolean>;
  prices: Record<string, ModelPrice>;
  quota?(
    tenant: string,
    options?: { fresh?: boolean },
  ): Promise<{ usedTokens: number; monthlyTokens: number; exhausted: boolean }>;
  tenantOperations?(tenant: string): Promise<OperationsOverview>;
  serviceSpend?(tenant: string, service: string, since: string): Promise<number>;
  costCapClock?(): Date;
  drafts: DraftRunner;
  /** The capability that runs an eval as a kernel task (`platform.eval.run`). */
  evalCapability?: string;
  /** The platform's own version, recorded as the commit of the eval runs it starts. */
  appVersion?: string;
  demoRecorderKeyDigest?: string;
  demoRecorder?: 'scheduled';
  demoRecorderTrust?: WorkloadTrust;
  demoRecorderJob?: (recording: string) => Promise<void>;
  demoServiceApps?: DemoServiceApps;
  /** Resolves a tenant's secret references, only for the hosts each secret is set for. */
  tenantSecrets?: TenantSecrets;
  /** The egress rules every outbound call to a tenant's own endpoint follows (ADR 0015). */
  egressOptions?: EgressOptions;
  tracing?: TracingOptions;
  traceSinks?: TraceSinks;
  /** Labels brought back from trace sinks, and each sink judge's agreement with them. */
  sinkLabels?: SinkLabels;
  traceDeliveries?: TraceDeliveryStore;
  evalSlots?: EvalSlots;
  pinService?(tenant: string, service: string, version: number): Promise<string | undefined>;
  serviceAddress?(
    tenant: string,
    service: string,
    principal: Principal,
    reason: string,
  ): Promise<AddressOutcome>;
  kernel: Kernel;
  operations?: {
    tier: EnvironmentTier;
    descriptors: LiveDescriptorRegistry;
    governance: OperationGovernanceStore;
    processorRecords?: ProcessorRecordCheck;
    try(operator: Principal, request: OperationTry): Promise<OperationTryOutcome>;
  };
  enrichmentTask?: TrackedWork;
  /** Runs a direct dataset search as a kernel task, so its embedding counts like a run's (#678). */
  datasetSearchTask?: TrackedWork;
  publishCheck?(
    definition: unknown,
    publisher: string,
    files?: Record<string, string>,
  ): Promise<ValidationError[]>;
  tasks: TaskIndex;
  inbox?(viewer: Principal): Promise<InboxItem[]>;
  task(id: string): Promise<Task | undefined>;
  events(task: string): AsyncIterable<Event>;
  webhooks: ReturnType<typeof createWebhooks>;
  sync(): Promise<void>;
  onChange(topic: ChangeTopic, listener: () => void | Promise<void>): () => void;
  liveDrafts?: LiveDrafts;
  ingestSources?: IngestSourceConfig;
  vault?: {
    set(tenant: string, name: string, value: string, hosts?: readonly string[]): Promise<string>;
    delete(tenant: string, name: string): Promise<void>;
    names(tenant: string): Promise<string[]>;
  };
  defaultEmbedding?: { model: string; dimensions: number; residency: Residency };
  hookRuntime?: HookRuntime;
  logger?: ApiLog;
  triggerRuns?: TriggerRunStore;
  pluginRegistry?: PluginRegistry;
  externalPlugins?: {
    protocols: Record<string, string[]>;
    target(plugin: ExternalPlugin): ContractSetup<unknown> | undefined;
    runtime?: PluginRuntime;
    tools?: { source: ConnectionToolSource; changed(tenant: string): Promise<void> };
  };
}

export interface MountDeps extends ModuleDeps {
  admin: Admin;
  authenticate(request: Request): Promise<Principal | undefined>;
  access: Access;
}

export type CapabilityContext = DraftDecoration;

export interface FeedbackGiven {
  tenant: string;
  service: string;
  task: string;
  rating: 'up' | 'down';
  reasons?: string[];
  comment?: string;
}

export interface PlatformModule {
  id: string;
  handlers?: Record<string, AdminHandler>;
  mount<E extends Env, S extends Schema, B extends string>(
    app: Hono<E, S, B>,
    deps: MountDeps,
  ): void;
  decorateCapability?(
    capability: KernelCapability,
    context: CapabilityContext,
  ): KernelCapability | Promise<KernelCapability>;
  checkPublish?(definition: unknown, publisher: string): Promise<ValidationError[]>;
  onFeedback?(feedback: FeedbackGiven): Promise<void>;
  qualityOverview?(): Promise<Record<string, unknown>>;
  inbox?(viewer: Principal): Promise<InboxItem[]>;
}

export type PlatformModuleFactory = (deps: ModuleDeps) => PlatformModule;

export const decorateWith =
  (modules: () => PlatformModule[]) =>
  async (capability: KernelCapability, context: CapabilityContext) => {
    let current = capability;
    for (const platformModule of modules())
      if (platformModule.decorateCapability)
        current = await platformModule.decorateCapability(current, context);
    return current;
  };

export const feedbackToModules = (
  store: FeedbackStore,
  tasks: TaskStore,
  modules: () => PlatformModule[],
): FeedbackStore => ({
  save: async (record) => {
    await store.save(record);
    const listeners = modules().filter((m) => m.onFeedback);
    if (listeners.length === 0) return;
    void tasks
      .get(record.task)
      .then(async (found) => {
        if (!found) return;
        const given: FeedbackGiven = {
          tenant: found.task.owner,
          service: found.task.service.capability.id,
          task: record.task,
          rating: record.rating,
          ...(record.reasons ? { reasons: record.reasons } : {}),
          ...(record.comment ? { comment: record.comment } : {}),
        };
        for (const m of listeners) await m.onFeedback?.(given).catch(() => undefined);
      })
      .catch(() => undefined);
  },
  list: (tenant, filter) => store.list(tenant, filter),
});
