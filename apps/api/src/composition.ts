import { InMemoryBlockDrafts, type BlockDraftStore } from '@genai/block-ops';
import { throughGatewayConnections, type UsageReads } from '@genai/port-usage';
import type { DescriptorRegistry } from '@genai/operations';
import {
  type Catalogs,
  type EnvironmentTier,
  type ModelDiscoverySettings,
  createRuntime,
  defaultPlatformTenant,
  blobMediaReader,
  defaultServiceLimits,
  InMemoryConfigEntryStore,
  strategyModelNeeds,
  allowOf,
  pinnedFetch,
  traceConnectionKind,
  tracingEgress,
  identityOf,
  type ConnectionFacts,
  createFlags,
  withModelAdmission,
  type DatasetDrops,
  type KnowledgeOrphans,
  type StateAccountsStore,
  type StortingetStore,
} from '@genai/composition';
import type { FlagKey } from '@genai/contracts/flags';
import {
  inputFieldsSchema,
  isPerThousandPrice,
  pricedUsage,
  unitPricesFor,
  type Event,
  type ModelPrices,
  type PriceSpec,
  type Principal,
  type Task,
  type Usage,
} from '@genai/contracts';
import { hiddenKeptTurns, keptTurnsIn } from './kept-turns.js';
import { createA2aApp } from '@genai/adapter-a2a';
import { createMcpApp } from '@genai/adapter-mcp';
import { createRestAdapter, filterMapErrors } from '@genai/adapter-rest';
import {
  assistantTurn,
  createOpenAiAdapter,
  datasetOf,
  uploadLimits,
  type CapabilityResolver,
  type ModelEntry,
  type ServiceDataset,
} from '@genai/adapter-openai';
import {
  conversationRoutes,
  conversationTurns,
  InMemoryConversationStore,
  InMemoryUserMemoryStore,
  InMemoryUserProjectStore,
  nanoId as conversationId,
  readMemory,
  userKey,
  userProjectRoutes,
  type AgentSelector,
  type ConversationCaller,
  type ConversationStore,
  type UserProjectDocuments,
  type MemoryEvent,
  type TurnMemory,
  type UserMemoryStore,
  type UserProjectStore,
} from '@genai/conversations';
import {
  flowDatasetProblems,
  flowInputProblems,
  flowTableProblems,
  flowUsesOf,
  missingDatasetProblems,
  platformSettings,
  SettingsRegistry,
  strategyKey,
  toCapabilities,
  modeCapabilityOf,
  type PromptFiles,
  serviceDataLocation,
  validateDefinition,
  variantId,
  variantStrategyOf,
  type CompiledCapability,
  type Definition,
  type DefinitionStore,
  type PluginSchemas,
  type ServiceDefinition,
  type ValidationError,
  type FlowFinder,
  type SkillFinder,
  flowSearchesFiles,
  flowSubflows,
  keepsOwnDocuments,
  projectDocumentsOn,
  strategySearchesFiles,
  takesConversationFiles,
} from '@genai/definitions';
import {
  answerGates,
  claimCoverageMetric,
  contractAssertions,
  evalRunStrategy,
  InMemoryCandidateStore,
  InMemoryEvalRunStore,
  InMemoryFeedbackStore,
  InMemoryLabelStore,
  InMemorySinkLabelStore,
  InMemoryTestSetStore,
  publishGate,
  retrievalRecall,
  trajectoryChecks,
  trajectoryId,
  researchChecks,
  researchChecksId,
  researchGates,
  type CandidateStore,
  type EvalRunStore,
  type Evaluator,
  type FeedbackStore,
  type Gate,
  type LabelStore,
  type SinkLabelStore,
  type TestSetStore,
  type WaitOptions,
} from '@genai/eval';
import {
  gateQuota,
  InMemoryTraceDeliveries,
  keptLoginOf,
  retentionFor,
  runDocumentFolder,
  klarsprakChecklist,
  nynorskReference,
  type TraceDeliveryStore,
  type TriggerRunStore,
  type UploadConvertJob,
  wholeFileBudget,
} from '@genai/jobs';
import { type BlobStore } from '@genai/port-blob';
import {
  createExperimentRouter,
  createTraceExporter,
  datasetName,
  langfuseDatasets,
  langfuseJudges,
  mappedContent,
  observedEventLog,
  traceIdFor,
  type LangfuseJudge,
} from '@genai/providers-langfuse';
import {
  deleteConversationDocuments,
  deleteConversationFiles,
  runtimeDocumentStore,
  runtimeDocumentTypes,
  runtimeFileTypes,
  runtimeMediaTypes,
} from './runtime-documents.js';
import {
  EgressGuard,
  TenantSecrets,
  type AllowedHost,
  type ConnectionRegistry,
  type EgressOptions,
} from '@genai/providers-mcp-client';
import type { RegisteredAgent } from '@genai/strategy-remote';
import { checkFlow } from '@genai/strategy-step-flow';
import { actorOf, platformActor, type Admin, type AuditEntry } from './admin.js';
import { contentGatedKernel } from './content-reason.js';
import {
  capabilityModes,
  configKeyAllows,
  confinedPolicy,
  grantsOf,
  InMemoryClients,
  isBoundToServices,
  isTestRunnerKey,
  keyGrantPolicy,
  keyReaches,
  keyReachesMode,
  type Authenticated,
  type ClientStore,
  type WebhookDeliveryStore,
  guestModes,
  loginModeOf,
  type LoginMode,
} from '@genai/identity';
import {
  addGuestCost,
  guestOfTask,
  guestQuota,
  endGuestsOnModeChange,
  eraseGuest,
  guestRunEnded,
  guestRunNotStarted,
  GuestRunSlots,
  InMemoryAppGuests,
  sweepGuests,
  type AppGuestStore,
  type GuestRunRef,
  guestOwnHostCall,
  guestOwnHostProblems,
  guestPublishProblems,
  guestUnfitness,
  type OwnHostDeps,
} from './app-guests.js';
import {
  InMemoryResearchSpend,
  researchMonth,
  researchPersonOfTask,
  modeServiceOf,
  modeSpendKey,
  modeTurn,
  type ResearchSpendStore,
} from './research-turns.js';
import { guestAdminHandlers, registerGuestRoutes } from './app-guest-routes.js';
import {
  admitConfined,
  clientCors,
  frontendAdminHandlers,
  notifyingClients,
  registerFrontendRoutes,
  type PlatformEndpoints,
} from './frontends.js';
import { createWebhooks, egressSender, type WebhookSender } from './webhooks.js';
import { createConfigurables, type ConfigurablesInput } from './configurables.js';
import { checkOverrides, serviceOverridesOf } from './settings-runtime.js';
import { requestLocale, t } from './i18n/index.js';
import {
  adminExtensions,
  mountExtensions,
  TenantDirectory,
  TenantSecretVault,
  trackTasks,
  type TaskIndex,
  type TenantDirectoryStore,
  type TenantSecretStore,
} from './extensions.js';
import type { DeclaredPhraseArchive, DocumentConverter } from '@genai/ingest';
import { datasetEnrichmentModule, enrichmentOutputTokens } from './dataset-enrichment.js';
import { lastImportAt, publicDatasetState } from './dataset-status.js';
import { datasetDeleteModule } from './dataset-delete.js';
import { datasetSearchModule } from './dataset-search.js';
import { datasetReaderCounts, datasetReaders } from './dataset-readers.js';
import { datasetUploadsModule } from './dataset-uploads.js';
import { keptDocumentsModule, type KeptDocumentsService } from './kept-documents.js';
import { documentOriginals } from './document-originals.js';
import { type ApiLog } from './failure-log.js';
import {
  indexIngestionBackend,
  type IngestSourceConfig,
  type KudosAccess,
} from './index-ingestion.js';
import type { ExecutionStore } from './ingestion.js';
import { logFailedIngestion } from './ingestion-failure-log.js';
import { describeEngines } from './knowledge-engines.js';
import {
  InMemoryEventLog,
  InMemoryTaskStore,
  InMemoryTaskContentErasure,
  InMemoryThreadErasure,
  type Capability as KernelCapability,
  type EventLog,
  type Kernel,
  type ProviderObjectStore,
  type MediaOutputConfig,
  type PolicyDecisionPoint,
  type SecretResolver,
  type StateStore,
  type Strategy,
  type TaskStore,
  type TaskContentErasure,
  type ThreadErasure,
  type FederatedTokens,
  type TokenProviders,
} from '@genai/kernel';
import { type EmbeddingAdapter } from '@genai/port-embedding';
import type { RerankAdapter } from '@genai/port-rerank';
import {
  kindsOf,
  KnowledgeRouter,
  type FieldFilter,
  type IndexWriterAdapter,
  type KnowledgeAdapter,
} from '@genai/port-knowledge';
import {
  residencies,
  residencyAllows,
  type Capability,
  type DiscoveredModelStore,
  type ModelClassificationStore,
  servesModelPort,
  type ProcessorRecordCheck,
  type Residency,
} from '@genai/port-model';
import { type KnowledgePools } from '@genai/providers-pgvector';
import { parquetReader } from '@genai/providers-parquet';
import { postgresRowReader } from '@genai/providers-postgres-source';
import {
  builderStrategyId,
  createBuilderAssistant,
  createOptimiser,
  createDemoWriter,
  createDemoDirector,
  createDemoCut,
  demoCutConfig,
  demoCutStrategyId,
  demoDirectorStrategyId,
  demoWriterStrategyId,
  optimiserStrategyId,
  platformServiceConfig,
} from '@genai/strategy-builder';
import type { Hono, Env, MiddlewareHandler, Schema } from 'hono';
import { memberNames } from './member-names.js';
import {
  consoleAdminExtensions,
  registerConsoleRoutes,
  type ConsoleDeps,
  type TraceStatus,
} from './routes/console-routes.js';
import {
  InMemoryTenantApiKeys,
  portalAdminHandlers,
  registerPortalRoutes,
  tallyOf,
  type KeyPolicyStore,
  type TenantApiKeys,
} from './routes/portal-routes.js';
import { tenantAccess } from './access.js';
import { actorNames } from './actor-names.js';
import { platformScope, serialized } from './config-store.js';
import { serviceLock } from './service-lock.js';
import { serviceCostCapModule, serviceCostCapQuota } from './service-cost-cap.js';
import {
  forTenant,
  operationsOverview,
  type OperationsDeps,
  type PipelineRuns,
} from './operations.js';
import { openIncidentsFor, platformStatusModule } from './platform-status.js';
import { createQuotaRequestsModule, quotaRequestsModule } from './quota-requests.js';
import { collectInbox, operatorInboxModule } from './operator-inbox.js';
import { cachedOrganizationLookup, organizationLookup } from './organizations.js';
import { locationOf } from './residency.js';
import { retiredModelMessage, serviceHealth, type ServiceModels } from './service-health.js';
import { serviceDrafts } from './service-drafts.js';
import { resolveInterfaceBlocks, resolveInterfaceLooks } from './interface-blocks.js';
import { assemblyAnswer, assemblyModule, type Assembly } from './assembly.js';
import { interfaceLooksOf, lookStylesheetsModule, lookStylesheetsOf } from './look-stylesheets.js';
import { codeBlockProblems } from './block-bundles.js';
import { blockFrameUrl } from './block-origin.js';
import { archivedRefProblems, blockArchiveModule } from './block-archive.js';
import { blockDraftsModule } from './block-drafts.js';
import { connectorCaller } from './design-connector/acting.js';
import { blockCatalogueModule } from './block-catalogue.js';
import { blockReviewsModule, createBlockReviewsModule } from './block-reviews.js';
import { createServiceRequestsModule } from './service-requests.js';
import { blockCasesModule } from './block-cases.js';
import { realAnswersModule } from './real-answers.js';
import { blockImportModule } from './block-import-routes.js';
import { memoryLiveBus, type LiveBus } from './live-drafts/bus.js';
import type { DraftLog, LiveLimits } from './live-drafts/hub.js';
import { createLiveDrafts, liveDraftsModule } from './live-drafts/module.js';
import { serviceSchemaOf } from './service-schema.js';
import { problem } from './http.js';

import {
  defaultKeyCallsPerMinute,
  defaultTenantCallsPerMinute,
  SlidingWindowLimiter,
  clientAddress,
  keyRateLimited,
  publicCardsPerMinute,
  tooManyRequests,
  type RateLimiter,
} from './rate-limit.js';
import { trackedWork } from './tracked-work.js';
import { tenantGate } from './tenant-gate.js';
import { platformOperator, testRunnerView } from './test-runner.js';
import { datasetContentReaders, holdsAnyRight, isOperator } from './rights.js';
import { compiledCapabilityCache } from './compiled-capabilities.js';
import {
  hidingInternalServices,
  deletedInternalServiceKind,
  hidingInternalTasks,
  hidingInternalTestSets,
  isHiddenService,
  seeingInternalServices,
} from './internal-services.js';
import { defaultMonthlyTokens, quotaSettingKey } from './playground.js';
import { evalCapabilityId, originOf } from './draft-runner.js';
import type { ChangeFeed } from './change-feed.js';
import { evalSlots, type EvalSlotLimits } from './eval-slots.js';
import { inFlight } from './shutdown.js';
import {
  createDraftRunner,
  usageSummaryOf,
  type FieldOptionsLookup,
  type ModelPrice,
} from './draft-runner.js';
import { withFieldOptions, type FacetCount } from './input-options.js';
import {
  decorateWith,
  feedbackToModules,
  type ModuleDeps,
  type PlatformModule,
  type PlatformModuleFactory,
} from './platform-modules.js';
import { assistantModule } from './assistant.js';
import { blockUsageModule } from './block-usage.js';
import {
  buildingBlocksModule,
  createBuildingBlocksModule,
  readBlockPolicy,
  withBlockSettings,
} from './building-blocks.js';
import { publicPrice, recommendedModels, unavailableReason } from './public-models.js';
import { engineSwitchesModule } from './engine-switches.js';
import {
  abandonedSince,
  answerSubject,
  definitionSubject,
  ranOn,
  ranOnModel,
  startedAfter,
} from './definition-subject.js';
import { evaluationOf } from './technique-evaluation.js';
import { answeringModel } from './service-eval.js';
import { runJudges } from './eval-judges.js';
import { sinkLabels } from './sink-labels.js';
import { knowledgeEndpointsModule } from './knowledge-endpoints.js';
import { stateRegisterModule } from './state-register.js';
import { demosModule } from './demo-routes.js';
import { demoDirectorModule } from './demo-director-routes.js';
import { checkDirectorDemo } from './demo-director.js';
import { demoCutModule } from './demo-cut-routes.js';
import { playgroundModule } from './playground.js';
import { proposalsModule } from './proposals.js';
import { connectorsModule, privateNetworkRegistry } from './connectors.js';
import { isCandidate, modelDisplayNames, modelsForTenant } from './model-access.js';
import { qualityModule } from './quality.js';
import { batchRunsModule } from './batch-run-routes.js';
import { projectsModule } from './project-routes.js';
import { answerIn } from './answer-document.js';
import { answerDocumentRoutes } from './answer-documents.js';
import { resultReviewsModule } from './result-reviews.js';
import { createTenantRunApprovalModule } from './tenant-run-approval.js';
import { tenantRunCancelModule } from './tenant-run-cancel.js';
import { userPreferencesModule } from './user-preferences.js';
import { featureFlagsModule, onForTenant } from './feature-flags.js';
import { projectTasks } from './project-usage.js';
import { governanceModule } from './governance.js';
import { serviceTemplateModule } from './service-template.js';
import {
  connectionOf,
  traceConnectionsModule,
  type TraceConnection,
  type TraceSinks,
  type TracingOptions,
} from './trace-connections.js';
import { testRunEnvironment, traceDatasets, withTraceDatasets } from './trace-datasets.js';
import { recipesModule } from './recipes.js';
import { stepBlocksModule } from './step-blocks.js';
import { stepOperationsModule } from './step-operations.js';
import { strategyCatalogueModule } from './strategy-catalogue.js';
import { toolCatalogueModule } from './tool-catalogue.js';
import { definitionCompletionModule } from './definition-completion.js';
import { skillsModule } from './skills.js';
import { createKeyPoliciesModule } from './key-policies.js';
import { maskinportenClientsModule } from './maskinporten-clients.js';
import { defaultReservedDomains, registerHostRoutes, type HostingRules } from './hosts.js';
import { demoServiceApps, type DemoServiceApps } from './demo-service-apps.js';
import { themeChecks, themesModule } from './themes.js';
import {
  defaultHostnameLimit,
  defaultReservedLabels,
  hostnameAdminHandlers,
  registerHostnameRoutes,
  releaseClientClaims,
  releaseEnvironmentClaims,
  serviceAddressAction,
  type ClaimDeps,
  type HostnameSetup,
  addressDecision,
  type AddressOutcome,
} from './hostname-claims.js';
import type { WorkloadTrust } from './binder-token.js';
import { InMemoryHostnameClaims, type HostnameClaimStore } from '@genai/kernel';
import {
  blockRefProblems,
  hostedByGenki,
  interfaceCatalogueProblems,
} from './interface-catalogue.js';
import { triggersModule } from './triggers.js';
import { createServiceDeleteModule } from './service-delete.js';
import { lifecycleOf, pausedMessage, serviceLifecycleModule } from './service-lifecycle.js';
import { stepFlowArchiveModule } from './step-flow-archive.js';
import { techniquesModule } from './techniques.js';
import { batchTasksOf } from './batch-runs.js';
import { archivedPublishRefusal } from './archived-services.js';
import {
  allowedEnvironments,
  chooseEnvironment,
  environmentEvents,
  environmentsOf,
  productionEnvironment,
  serviceEnvironmentsKind,
  serviceEnvironmentsModule,
  type EnvironmentChoice,
} from './service-environments.js';
import { environmentBlocksModule } from './environment-blocks.js';
import { onboardingModule } from './onboarding.js';
import { documentAccessRoutes } from './openapi/access.js';
import { modelChoice } from './model-choice.js';
import {
  createServiceMemoryModule,
  serviceMemoryInUse,
  serviceMemoryOf,
  userMemoryRoutes,
} from './memory-routes.js';
import { scheduleMemoryRetention } from './memory-retention.js';
import { memoryWriter } from './memory-writer.js';
import { PROVENANCE_MIME } from '@genai/guardrails';
import { modelMatrixModule, releaseGate } from './model-matrix.js';
import { operatorModelsModule } from './operator-models.js';
import { platformSecretsModule } from './platform-secrets.js';
import { platformSecretUses, secretUses } from './secret-uses.js';
import { operatorOperationsModule } from './operator-operations.js';
import {
  describedStepProblems,
  operationGovernanceModule,
  stepMediaTypes,
  unmaskedInputIn,
  type UnmaskedInputUse,
} from './operation-governance.js';
import { operationDescriptorsModule } from './operation-descriptors.js';
import { documentDatasetRoutes } from './openapi/datasets.js';
import { declaredSecrets, PluginRegistry } from '@genai/plugins';
import { anthropicPlugins } from '@genai/providers-anthropic/contract';
import { compatibleRerankPlugins } from '@genai/port-rerank/contract';
import { a2aPlugins } from '@genai/providers-a2a-client/contract';
import { mcpPlugins } from '@genai/providers-mcp-client/contract';
import { openApiPlugins } from '@genai/providers-openapi-tools/contract';
import { openAiPlugins } from '@genai/providers-openai/contract';
import { hooksModule, type HookSender } from './hooks.js';
import { createDiagnosticsModule, diagnosticsModule } from './diagnostics.js';
import { builtinPlugins, configContractRuns, pluginsModule } from './plugins.js';
import { pluginUsage } from './plugin-usage.js';
import {
  externalProtocols,
  externalTarget,
  judgeSender,
  pluginCatalogEntries,
  pluginEndpointHosts,
} from './external-plugins.js';
import { httpJudge } from './plugin-contracts.js';
import { taskExportModule } from './task-export.js';
import { frontendOpenApiModule } from './frontend-openapi.js';
import { servicesOpenApiModule } from './openapi/services.js';
import { workOpenApiModule } from './openapi/work.js';
import { withoutFeedback } from './timeline.js';
import { schemasModule } from './schemas.js';
import {
  mayInvokeServices,
  mayUseModels,
  readOnlyInLockdown,
  withCredentialOrigin,
  type Lockdown,
} from './lockdown.js';
import { platformRefusalPatterns } from './refusal-patterns.js';
import { platformVocabulary } from './vocabulary.js';

export const platformModules: PlatformModuleFactory[] = [
  buildingBlocksModule,
  blockUsageModule,
  blockReviewsModule,
  blockCatalogueModule,
  blockArchiveModule,
  blockDraftsModule,
  blockImportModule,
  assemblyModule,
  lookStylesheetsModule,
  blockCasesModule,
  realAnswersModule,
  liveDraftsModule,
  themesModule,
  skillsModule,
  playgroundModule,
  engineSwitchesModule,
  knowledgeEndpointsModule,
  stateRegisterModule,
  demosModule,
  demoDirectorModule,
  demoCutModule,
  assistantModule,
  proposalsModule,
  connectorsModule,
  governanceModule,
  serviceTemplateModule,
  stepBlocksModule,
  stepOperationsModule,
  recipesModule,
  traceConnectionsModule,
  strategyCatalogueModule,
  toolCatalogueModule,
  definitionCompletionModule,
  datasetUploadsModule,
  keptDocumentsModule,
  datasetDeleteModule,
  datasetSearchModule,
  datasetEnrichmentModule,
  qualityModule,
  batchRunsModule,
  projectsModule,
  resultReviewsModule,
  tenantRunCancelModule,
  createTenantRunApprovalModule,
  quotaRequestsModule,
  operatorInboxModule,
  platformStatusModule,
  userPreferencesModule,
  featureFlagsModule,
  onboardingModule,
  maskinportenClientsModule,
  triggersModule,
  serviceLifecycleModule,
  stepFlowArchiveModule,
  techniquesModule,
  serviceEnvironmentsModule,
  serviceCostCapModule,
  environmentBlocksModule,
  operatorModelsModule,
  platformSecretsModule,
  operatorOperationsModule,
  operationGovernanceModule,
  operationDescriptorsModule,
  modelMatrixModule,
  hooksModule,
  pluginsModule,
  diagnosticsModule,
  taskExportModule,
  schemasModule,
  frontendOpenApiModule,
  servicesOpenApiModule,
  workOpenApiModule,
];

export { defaultServiceLimits, type QuarantinedDefinition } from '@genai/composition';
export type { Catalogs };

/** The platform runs the writer, the person as actor: a hosted app's login may invoke only its own service. */
const memoryWriterPrincipal = (person: Principal, tenant: string): Principal => {
  const system: Principal = {
    kind: 'agency-system',
    issuer: 'platform',
    subject: 'memory-writer',
    tenant,
    scopes: ['legacy:query'],
    actor: person,
  };
  return mayInvokeServices(person) ? withModelAdmission(system) : system;
};

export const serviceRequirement = (resource: string) => ({
  resource,
  action: 'use-services',
  scope: 'legacy:query',
});

export interface Caller {
  principal: Principal;
  externalUsers?: boolean;
  key?: { id: string; callsPerMinute?: number };
}

export const callerFrom = (found: Authenticated, operator = false): Caller => ({
  principal: operator ? { ...found.principal, kind: 'operator' } : found.principal,
  ...(found.method === 'api-key' && found.principal.confinedTo ? { externalUsers: true } : {}),
  ...(found.grants
    ? {
        key: {
          id: found.grants.keyId,
          ...(found.grants.callsPerMinute ? { callsPerMinute: found.grants.callsPerMinute } : {}),
        },
      }
    : {}),
});

export const platformCaller =
  (
    authenticator: { authenticate(request: Request): Promise<Authenticated | undefined> },
    options: {
      isOperator: (principal: Principal) => boolean;
      admit?: (principal: Principal) => Promise<Principal>;
    },
  ) =>
  async (request: Request): Promise<Caller | undefined> => {
    const found = await authenticator.authenticate(request);
    if (!found) return undefined;
    const principal = options.admit ? await options.admit(found.principal) : found.principal;
    return callerFrom(
      { ...found, principal },
      found.method === 'token' && options.isOperator(found.principal),
    );
  };

export const tenantCallsPerMinuteSetting = 'usage.tenantCallsPerMinute';
export interface PlatformInput {
  catalogs: Catalogs;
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
  /** The stored copy of Stortinget's cases and written questions that stortinget@1 reads (ADR 0082); in memory when left out. */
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

interface ServiceRequirementShape {
  resource: string;
  action: string;
  scope?: string;
}

export const defaultGates = new Map<string, Gate>([
  [
    'klarsprak-overall',
    {
      id: 'klarsprak-overall',
      metric: 'klarsprak.overall',
      kind: 'threshold',
      threshold: 0.6,
      maxRegression: 0,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'nynorsk-chrf',
    {
      id: 'nynorsk-chrf',
      metric: 'nynorsk.chrf',
      kind: 'threshold',
      threshold: 0.5,
      maxRegression: 0,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'recall-at-10',
    {
      id: 'recall-at-10',
      metric: 'recall@10',
      kind: 'no-regression',
      maxRegression: 0.05,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'no-tag-regression',
    {
      id: 'no-tag-regression',
      metric: 'answer-pattern',
      kind: 'no-regression',
      maxRegression: 0.05,
      perTag: true,
      split: 'validation',
    } as Gate,
  ],
  ...(['claim-support', 'citation-precision'] as const).map((metric): [string, Gate] => [
    `${metric}-no-decrease`,
    {
      id: `${metric}-no-decrease`,
      metric: `judge.${metric}`,
      kind: 'no-decrease',
      maxRegression: 0,
      perTag: false,
      split: 'validation',
      mode: 'report',
    } as Gate,
  ]),
  ...researchGates,
  ...answerGates,
]);

export { definitionSubject } from './definition-subject.js';

const retrievalInput = {
  type: 'object',
  properties: {
    'user-query': { type: 'string', minLength: 1 },
    claim: { type: 'string' },
    'conversation-history': { type: 'array', items: { type: 'object' } },
    model: { type: 'string' },
    temperature: { type: 'number' },
  },
  required: ['user-query'],
};

export const strategyInputSchemas = new Map<string, Record<string, unknown>>([
  [strategyKey('agent-loop', 1), retrievalInput],
  [strategyKey('rag-single-shot', 1), retrievalInput],
]);

const entryOf = (compiled: CompiledCapability, name: string): ModelEntry => {
  const d = compiled.capability.descriptor;
  const strategy = compiled.capability.strategy;
  const fields = d.inputFields?.length ? { inputFields: d.inputFields } : {};
  const inputSchema = fields.inputFields
    ? d.input
    : (strategyInputSchemas.get(strategyKey(strategy.id, Number(strategy.version))) ?? d.input);
  const base = { id: name, capability: d.id, inputSchema, ...fields };
  const service = compiled.serviceName ?? compiled.service.id;
  const labels = compiled.variantTitle &&
    compiled.variant !== 'default' && {
      nb: `${service} (${compiled.variantTitle.nb})`,
      en: `${service} (${compiled.variantTitle.en})`,
    };
  return {
    ...base,
    title: labels ? labels[requestLocale()] : d.title,
    ...(labels ? { labels } : {}),
    description: d.description,
    agentId: compiled.service.id,
    mode: compiled.variant,
    serviceTitle: service,
    variantTitle: variantDisplayName(compiled),
    ...(name === compiled.publicName ? {} : { aliasOf: compiled.publicName }),
    ...(compiled.chat === false ? { chat: false } : {}),
    ...(strategy.id === 'live-session' ? { live: true } : {}),
  };
};

export interface ResolverHooks {
  pin?(compiled: CompiledCapability, version: number): Promise<CompiledCapability | undefined>;
  environment?(
    principal: Principal,
    compiled: CompiledCapability,
    requested: string | undefined,
    version: number | undefined,
  ): Promise<EnvironmentChoice>;
  fieldOptions?: FieldOptionsLookup;
  paused?(compiled: CompiledCapability): boolean | Promise<boolean>;
  pauseReason?(compiled: CompiledCapability): string | undefined | Promise<string | undefined>;
  pausedByTenant?(compiled: CompiledCapability): Promise<string | undefined>;
  archived?(compiled: CompiledCapability): Promise<boolean>;
  unfitForGuests?(compiled: CompiledCapability): Promise<boolean>;
  datasets?(compiled: CompiledCapability): string[];
  searches?(principal: Principal, compiled: CompiledCapability): ServiceDataset[];
  chat?(compiled: CompiledCapability): Promise<boolean>;
  batch?(compiled: CompiledCapability): Promise<boolean>;
  documents?(compiled: CompiledCapability): Promise<string[]>;
  media?(compiled: CompiledCapability): Promise<string[]>;
  files?(compiled: CompiledCapability): Promise<string[]>;
}

const humanized = (id: string) => {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
};

export const variantDisplayName = (c: CompiledCapability) => {
  if (c.variantTitle) return c.variantTitle[requestLocale()];
  if (c.variant === 'retrieve-only') return t('services.variantRetrieveOnly');
  if (c.variant !== 'default') return humanized(c.variant);
  const output = (c.capability.config as { output?: { kind?: string; withSources?: boolean } })
    ?.output;
  return output?.kind === 'answer' && output.withSources
    ? t('services.variantAnswer')
    : t('services.variantDefault');
};

const agentOf = (name: string) =>
  name.includes('__') ? name.slice(0, name.indexOf('__')) : undefined;

export const capabilityResolver = (
  store: DefinitionStore,
  kernel: Kernel,
  hooks: ResolverHooks = {},
): CapabilityResolver => {
  const visible = async (principal: Principal) => {
    const allowed = new Set((await kernel.describe(principal)).map((d) => d.id));
    const caps = (await store.capabilities()).filter((c) =>
      allowed.has(c.capability.descriptor.id),
    );
    const archived = await Promise.all(caps.map((c) => hooks.archived?.(c) ?? false));
    return caps.filter((_, i) => !archived[i]);
  };
  const withOptions = async (
    principal: Principal,
    compiled: CompiledCapability,
    entry: ModelEntry,
  ): Promise<ModelEntry> => {
    const documents = (await hooks.documents?.(compiled)) ?? [];
    if (documents.length) entry = { ...entry, documents };
    const media = (await hooks.media?.(compiled)) ?? [];
    if (media.length) entry = { ...entry, media };
    const files = (await hooks.files?.(compiled)) ?? [];
    if (files.length) entry = { ...entry, files };
    const searches = hooks.searches?.(principal, compiled) ?? [];
    if (searches.length) entry = { ...entry, searches };
    const fields = entry.inputFields;
    if (!fields?.some((f) => f.optionsFrom) || !hooks.fieldOptions) return entry;
    const lookup = hooks.fieldOptions;
    const resolved = await withFieldOptions(fields, (from) =>
      lookup(principal, compiled.service.tenant, from),
    );
    return { ...entry, inputFields: resolved, inputSchema: inputFieldsSchema(resolved) };
  };
  return {
    list: async (principal) => {
      const caps = await visible(principal);
      if (isBoundToServices(principal)) {
        const seen = new Set<string>();
        const ordered = caps.map((c) => {
          const key = `${c.service.tenant}/${c.service.id}`;
          const first = !seen.has(key);
          seen.add(key);
          return { c, first };
        });
        const entries = await Promise.all(
          ordered.map(async ({ c, first }) => {
            const reason = (await hooks.paused?.(c))
              ? ((await hooks.pauseReason?.(c)) ?? retiredModelMessage)
              : undefined;
            const status = reason ? { status: 'paused' as const, statusReason: reason } : {};
            const inChat = (await hooks.chat?.(c)) === true;
            const chat = first && inChat;
            const pickable = !reason && inChat && c.chat !== false;
            const own = {
              title: variantDisplayName(c),
              description: c.capability.descriptor.description,
              ...status,
            };
            const primary = await withOptions(principal, c, {
              ...entryOf(c, c.publicName),
              ...own,
              ...(chat ? { title: c.capability.descriptor.title, chat: true } : {}),
              ...(first ? { default: true } : {}),
              ...(pickable ? { pickable } : {}),
            });
            const aliases = await Promise.all(
              c.aliases.map((name) =>
                withOptions(principal, c, {
                  ...entryOf(c, name),
                  ...own,
                  default: false,
                }),
              ),
            );
            return { primary, aliases };
          }),
        );
        return [...entries.map((e) => e.primary), ...entries.flatMap((e) => e.aliases)];
      }
      const firstVariant = new Set(
        caps
          .filter(
            (c, i) =>
              caps.findIndex(
                (o) => o.service.tenant === c.service.tenant && o.service.id === c.service.id,
              ) === i,
          )
          .map((c) => c.capability.descriptor.id),
      );
      return (
        await Promise.all(
          caps.map(async (c) => {
            const reason = (await hooks.paused?.(c))
              ? ((await hooks.pauseReason?.(c)) ?? retiredModelMessage)
              : undefined;
            const status = reason ? { status: 'paused' as const, statusReason: reason } : {};
            const inChat = (await hooks.chat?.(c)) === true;
            const chat = firstVariant.has(c.capability.descriptor.id) && inChat;
            const batch = chat && (await hooks.batch?.(c)) === true;
            const pickable = !reason && inChat && c.chat !== false;
            return Promise.all(
              [c.publicName, ...c.aliases].map((name) =>
                withOptions(principal, c, {
                  ...entryOf(c, name),
                  ...status,
                  ...(firstVariant.has(c.capability.descriptor.id) && name === c.publicName
                    ? { default: true }
                    : {}),
                  ...(chat && name === c.publicName ? { chat: true } : {}),
                  ...(batch && name === c.publicName ? { batch: true } : {}),
                  ...(pickable && name === c.publicName ? { pickable } : {}),
                }),
              ),
            );
          }),
        )
      ).flat();
    },
    resolve: async (principal, name, options = {}) => {
      const found = await store.resolve(name);
      const compiled = found && !(await hooks.archived?.(found)) ? found : undefined;
      if (!compiled) {
        const agent = name.includes('__')
          ? name.slice(0, name.indexOf('__')).replace(/\./g, '/')
          : undefined;
        return agent
          ? { ok: false, code: 'agent_not_found', message: `Agent not found: ${agent}` }
          : { ok: false, code: 'model_not_found', message: `Model not found: ${name}` };
      }
      const reachable = await visible(principal);
      const allowed = reachable.some(
        (c) => c.capability.descriptor.id === compiled.capability.descriptor.id,
      );
      const agent = agentOf(name);
      if (!allowed && isBoundToServices(principal))
        return {
          ok: false,
          code: 'agent_not_authorized',
          message: t('services.boundOutside', {
            service: [...new Set(reachable.map((c) => c.service.id))].join(', '),
            name,
          }),
        };
      if (!allowed)
        return (agent &&
          reachable.some((c) => [c.publicName, ...c.aliases].some((n) => agentOf(n) === agent))) ||
          !keyReachesMode(principal, capabilityModes(compiled.capability.descriptor.id, [name]))
          ? { ok: false, code: 'mode_not_authorized', message: `API key cannot use mode: ${name}` }
          : { ok: false, code: 'agent_not_authorized', message: `not authorized for ${name}` };
      const environment = await hooks.environment?.(
        principal,
        compiled,
        options.environment,
        options.version,
      );
      if (environment && !environment.ok) return environment;
      const wanted = options.version ?? (environment?.ok ? environment.version : undefined);
      const chosen =
        wanted === undefined || wanted === compiled.service.version
          ? compiled
          : await hooks.pin?.(compiled, wanted);
      if (!chosen)
        return {
          ok: false,
          code: 'version_not_found',
          message: t('services.environmentNoVersion', { version: wanted ?? '' }),
        };
      if (principal.kind === 'guest' && (await hooks.unfitForGuests?.(chosen)))
        return { ok: false, code: 'agent_not_authorized', message: t('services.notForGuests') };
      if (await hooks.paused?.(chosen))
        return {
          ok: false,
          code: 'service_paused',
          message: (await hooks.pausedByTenant?.(chosen)) ?? retiredModelMessage,
        };
      return {
        ok: true,
        entry: await withOptions(principal, chosen, {
          ...entryOf(chosen, name),
          version: chosen.service.version,
          ...(environment?.ok && environment.name ? { environment: environment.name } : {}),
          ...(hooks.datasets ? { datasets: hooks.datasets(chosen) } : {}),
        }),
      };
    },
  };
};

export const resolvesTo = async (
  resolver: CapabilityResolver,
  principal: Principal,
  capability: string,
) => {
  const at = capability.lastIndexOf('@');
  const version = at > 0 ? Number(capability.slice(at + 1)) : NaN;
  const pinned = Number.isInteger(version) && version > 0;
  const name = pinned ? capability.slice(0, at) : capability;
  const resolved = await resolver.resolve(principal, name, pinned ? { version } : {});
  if (!resolved.ok) return false;
  const served = resolved.entry.capability;
  return served === name || served === `${name}@${resolved.entry.version}`;
};

export type OptionCache = Map<string, { at: number; options: Promise<FacetCount[]> }>;

export const facetOptions = (
  knowledge: KnowledgeRouter,
  cache: OptionCache,
  principal: Principal,
  tenant: string,
  from: { dataset: string; facet: string },
): Promise<FacetCount[]> => {
  const key = `${tenant}|${from.dataset}|${from.facet}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.options;
  const options = (async () => {
    const port = knowledge.open(
      { kind: 'dataset', id: from.dataset, tenant },
      {
        tenant,
        principal,
        task: `input-options-${crypto.randomUUID()}`,
        signal: AbortSignal.timeout(5_000),
        meter: async () => undefined,
      },
    );
    return ((await port.facets([from.facet]))[from.facet] ?? []).map((v) => ({
      value: String(v.value),
      count: v.count,
    }));
  })();
  const entry = { at: Date.now(), options };
  cache.set(key, entry);
  options.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return options;
};

const datasetFilters = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  id: string,
): Record<string, FieldFilter> | undefined => {
  try {
    return knowledge
      .open(
        { kind: 'dataset', id, tenant: principal.tenant ?? '' },
        {
          tenant: principal.tenant ?? '',
          principal,
          task: `ask-filters-${crypto.randomUUID()}`,
          signal: AbortSignal.timeout(5_000),
          meter: async () => undefined,
        },
      )
      .info().filters;
  } catch {
    return undefined;
  }
};

const declaredFilterFields = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  datasets: string[],
): Set<string> | undefined => {
  const ids = [...new Set(datasets.map((d) => knowledge.resolve(d) ?? d))];
  const fields = new Set<string>();
  for (const id of ids) {
    const filters = datasetFilters(knowledge, principal, id);
    if (!filters) return undefined;
    for (const field of Object.keys(filters)) fields.add(field);
  }
  return fields;
};

export const serviceDatasets = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  compiled: CompiledCapability,
): ServiceDataset[] => {
  const known = knowledge.datasets();
  const ids = new Set(
    compiled.capability.grants.flatMap((g) =>
      g.port === 'knowledge' ? [knowledge.resolve(g.ref.id) ?? g.ref.id] : [],
    ),
  );
  return [...ids].flatMap((id) => {
    const filters = known.has(id) ? datasetFilters(knowledge, principal, id) : undefined;
    if (!filters) return [];
    const slash = id.lastIndexOf('/');
    const key = id.slice(slash + 1);
    const valueTypes = known.get(id)?.valueTypes ?? {};
    return [
      {
        id: key,
        tenant: slash > 0 ? id.slice(0, slash) : compiled.service.tenant,
        datasetConfigKey: key,
        filters: Object.entries(filters).map(([field, kind]) => ({
          field,
          kinds: kindsOf(kind),
          valueType: valueTypes[field] ?? 'string',
        })),
      },
    ];
  });
};

export const askFilterIssues = (
  knowledge: KnowledgeRouter,
  principal: Principal,
  entry: ModelEntry,
  filters: unknown,
) => {
  const shape = filterMapErrors(filters);
  if (shape.length > 0) return shape.map((message) => ({ path: 'filters', message }));
  const declared = declaredFilterFields(knowledge, principal, entry.datasets ?? []);
  if (!declared) return [];
  if (declared.size === 0) return [{ path: 'filters', message: t('adapterErrors.noFilterFields') }];
  return (filters as { fields: { field: string }[] }).fields.flatMap((spec, i) =>
    declared.has(spec.field)
      ? []
      : [
          {
            path: `filters.fields[${i}].field`,
            message: t('adapterErrors.unknownFilterField', {
              field: spec.field,
              declared: [...declared].sort().join(', '),
            }),
          },
        ],
  );
};

export interface EarlierPass {
  sameAnswersAs: number;
  subject: string;
  runs: { testSet: string; run: string }[];
  gates: { gate: string; testSet: string; pass: boolean }[];
}

const earlierPassReason = (pass: EarlierPass) =>
  `no new quality run: same answers as version ${pass.sameAnswersAs}; runs ${pass.runs
    .map((r) => `${r.run} (${r.testSet})`)
    .join(', ')}; gates ${pass.gates
    .map((g) => `${g.gate} on ${g.testSet}: ${g.pass ? 'pass' : 'fail'}`)
    .join(', ')}`;

/** A Langfuse judge is advisory (ADR 0040): no gate may read its metric. */
const advisoryGate = (gate: string, metric: string | undefined) => {
  const judge = /^langfuse:([^/]+)\/(.+)$/.exec(metric ?? '');
  return judge
    ? `the gate ${gate} reads the Langfuse judge ${judge[2]} on the connection ${judge[1]}, which is advisory and never blocks a publish`
    : undefined;
};

export const createPlatform = async (input: PlatformInput) => {
  const platformTenant = input.platformTenant ?? defaultPlatformTenant;
  const configEntries = input.configurables?.store ?? new InMemoryConfigEntryStore();
  const vault = new TenantSecretVault(input.tenantSecrets);
  const tenantSecrets = new TenantSecrets(vault.resolver(input.secrets));
  const experiments = createExperimentRouter();
  const sinkEgress = tracingEgress(input.egress ?? {}, input.tracing?.devMode);
  const traceDeliveries = input.traceDeliveries ?? new InMemoryTraceDeliveries();
  const langfuseOf = async (tenant: string, connection: TraceConnection) =>
    langfuseJudges({
      host: connection.host,
      publicKey: connection.publicKey,
      secretKey: await tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
      fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
    });
  const sinkJudgeOf = (j: LangfuseJudge, connection: TraceConnection) => ({
    id: j.id,
    name: j.rule.name,
    source: `Langfuse (${connection.id})`,
    ...(j.evaluator.model
      ? { model: `${j.evaluator.model.provider}/${j.evaluator.model.model}` }
      : {}),
    version: String(j.evaluator.version),
    dataType: j.evaluator.dataType,
    fields: j.rule.mapping,
    // A judge on a connection without answer text would be paid for and judge nothing.
    ...(j.refused
      ? { refused: j.refused }
      : connection.content
        ? {}
        : {
            refused: {
              reason: 'no-content' as const,
              connection: connection.id,
              message: `${j.rule.name} has nothing to judge: the connection ${connection.id} gets no answer text`,
            },
          }),
    snapshot: j,
  });
  const traceSinks: TraceSinks = {
    traceIdOf: (task) => traceIdFor(task),
    judges: async (tenant, connection) =>
      (await (await langfuseOf(tenant, connection)).list(connection.id)).map((j) =>
        sinkJudgeOf(j, connection),
      ),
    forRun: async (tenant, connection, run) => {
      const found = await (
        await langfuseOf(tenant, connection)
      ).forRun(connection.id, {
        tenant,
        environment: testRunEnvironment,
        experimentName: `${run.testSet} v${run.version}`,
        ...(run.dataset ? { dataset: run.dataset } : {}),
      });
      return {
        judges: found.judges.map((j) => sinkJudgeOf(j, connection)),
        elsewhere: found.elsewhere.map((j) => sinkJudgeOf(j, connection)),
        refusing: found.refusing,
      };
    },
    sourceOf: (connection) => `Langfuse (${connection.id})`,
    sharedScores: async (tenant, connection) => (await langfuseOf(tenant, connection)).shared(),
    judgeOf: (connection, block) => block.startsWith(`langfuse:${connection}/`),
    isSinkJudge: (judge) => judge.startsWith('langfuse:'),
    annotations: async (tenant, connection) => (await langfuseOf(tenant, connection)).annotations(),
    // langfuse:<connection>/<rule> calibrates langfuse:<tenant>/<connection>/<rule> (ADR 0040).
    calibrationKey: (tenant, evaluator) => evaluator.replace(/^langfuse:/, `langfuse:${tenant}/`),
    experimentUrl: async (tenant, connection, run) =>
      (await langfuseOf(tenant, connection)).experimentUrl(run),
    fieldsOf: (judges) => mappedContent(judges.map((j) => j.snapshot as LangfuseJudge)),
    dataset: async (tenant, connection, service, testSet) =>
      langfuseDatasets({
        host: connection.host,
        publicKey: connection.publicKey,
        secretKey: await tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
        fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
      }).ensure(datasetName(service, testSet)),
    open: (run, tenant, connection, beforeSend, fields = [], dataset) =>
      experiments.open(
        run,
        createTraceExporter(
          {
            endpoint: new URL('/api/public/otel', connection.host).toString(),
            auth: {
              kind: 'langfuse',
              publicKey: connection.publicKey,
              secretKey: 'secret://sink/key',
            },
            // Only what the run's judges map, and only to a connection that receives content.
            content: connection.content && fields.length > 0,
            fields: fields.filter(
              (f) => f === 'input' || f === 'output' || f === 'expected_output',
            ),
            // Every agency's test runs land apart from its live traffic (ADR 0040).
            environment: testRunEnvironment,
          },
          {
            secrets: {
              resolve: () =>
                tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
            },
            tasks: async (id) => (await taskStore.get(id))?.task,
            fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
            serviceName: 'genai-eval',
            ...(beforeSend ? { beforeSend } : {}),
            experiments: true,
            ...(dataset ? { dataset } : {}),
          },
        ),
        tenant,
      ),
    close: (run) => experiments.close(run),
  };
  const settings = input.settings ?? new SettingsRegistry(platformSettings);
  const overridePolicy = {
    check: async (
      principal: Principal,
      overrides?: Record<string, unknown>,
      target?: { capability: string; entryPoint: string },
    ) => {
      const compiled = target
        ? (await definitions.capabilities()).find(
            (c) => c.capability.descriptor.id === target.capability,
          )
        : undefined;
      return checkOverrides(
        settings,
        principal,
        overrides,
        serviceOverridesOf(compiled?.capability.config, target?.entryPoint),
      );
    },
  };
  const taskStore = input.tasks ?? new InMemoryTaskStore();
  const hostnameClaims =
    input.hostnames?.claims ?? input.hosting?.claims ?? new InMemoryHostnameClaims();
  const hostnameSetup: HostnameSetup = {
    target: {},
    limit: defaultHostnameLimit,
    reservedLabels: defaultReservedLabels,
    ...input.hostnames,
    claims: hostnameClaims as HostnameClaimStore,
  };
  const hosting: HostingRules = {
    ...(input.hosting ?? { hostnames: new Map(), reservedDomains: defaultReservedDomains }),
    claims: hostnameSetup.claims,
  };
  const claimHooks: { admin?: Admin } = {};
  const claimClock = input.now ? { now: () => new Date(input.now?.() ?? 0) } : {};
  const clients: ClientStore = notifyingClients(input.clients ?? new InMemoryClients(), {
    saved: (client, before) =>
      before?.spec.hosted === true && client.spec.hosted !== true
        ? releaseClientClaims(
            { setup: hostnameSetup, ...claimClock },
            client.metadata.tenant,
            client.metadata.id,
          )
        : undefined,
    removed: (client) =>
      releaseClientClaims(
        { setup: hostnameSetup, ...claimClock },
        client.metadata.tenant,
        client.metadata.id,
      ),
  });
  const webhooks = createWebhooks({
    clients,
    secrets: vault.resolver(input.secrets),
    send: input.webhookSend ?? egressSender(input.webhookEgress ?? input.egress ?? {}),
    ...(input.webhookDeliveries ? { deliveries: input.webhookDeliveries } : {}),
  });
  const eventLog = input.log ?? new InMemoryEventLog();
  const threadErasure =
    input.threadErasure ??
    (eventLog instanceof InMemoryEventLog && taskStore instanceof InMemoryTaskStore
      ? new InMemoryThreadErasure(eventLog, taskStore)
      : undefined);
  const taskErasure =
    input.taskErasure ??
    (eventLog instanceof InMemoryEventLog && taskStore instanceof InMemoryTaskStore
      ? new InMemoryTaskContentErasure(eventLog, taskStore)
      : undefined);
  const tracker = trackTasks(webhooks.observe(eventLog, taskStore));
  const taskIndex = input.taskIndex ?? tracker;
  const baseEvalStores = input.evalStores ?? {
    testSets: new InMemoryTestSetStore(),
    runs: new InMemoryEvalRunStore(),
    feedback: new InMemoryFeedbackStore(),
    candidates: new InMemoryCandidateStore(),
  };
  const evalStores = {
    ...baseEvalStores,
    testSets: hidingInternalTestSets(
      withTraceDatasets(
        baseEvalStores.testSets,
        traceDatasets({
          configEntries,
          traceSinks,
          testSets: baseEvalStores.testSets,
          ...(input.logger ? { log: input.logger } : {}),
        }),
      ),
      (tenant, id) => isHiddenService(definitions, tenant, id),
    ),
    feedback: feedbackToModules(
      webhooks.feedback(baseEvalStores.feedback, taskStore),
      taskStore,
      () => modules,
    ),
  };
  // The runtime keeps this record as the per-1,000-token view of the catalogue's prices.
  const prices = { ...(input.prices ?? {}) } as Record<string, ModelPrice>;
  const evaluators =
    input.evaluators ??
    new Map<string, Evaluator>([
      ['contract', contractAssertions(platformRefusalPatterns)],
      ['retrieval', retrievalRecall()],
      [trajectoryId, trajectoryChecks()],
      [researchChecksId, researchChecks()],
      ['claim-coverage', claimCoverageMetric()],
      ['klarsprak-checklist', klarsprakChecklist()],
      ['nynorsk-reference', nynorskReference()],
    ]);
  const evalCapability: KernelCapability = {
    descriptor: {
      id: evalCapabilityId,
      version: '1',
      tenant: platformTenant,
      availableTo: '*',
      title: 'Evaluering',
      description: 'Kjører et testsett mot en tjeneste',
      input: {},
      interaction: ['unary'],
      accepts: ['application/json'],
      produces: ['application/json'],
      emits: [],
      oversight: { interrupts: false, riskClass: 'minimal', aiDisclosure: '' },
    },
    strategy: { id: 'platform.eval.run', version: '1' },
    config: {},
    grants: [],
  };
  const enrichmentWork = trackedWork({
    id: 'platform/dataset-enrichment',
    title: 'Berikelse av datasett',
    platformTenant,
    outputTokens: enrichmentOutputTokens,
  });
  const datasetSearchWork = trackedWork({
    id: 'platform/dataset-search',
    title: 'Søk i datasett',
    platformTenant,
    outputTokens: 1,
  });
  let modules: PlatformModule[] = [];
  const decorate = decorateWith(() => modules);
  const sharedTools = new Map<string, string>();
  const ownHostDeps = (): OwnHostDeps => ({
    clients,
    connection: async (tenant, id) => (await runtime.connections.get(tenant, id))?.connection,
    ownHosts: input.ownHosts ?? [],
    sharedFrom: (connection) => sharedTools.get(connection),
  });
  const agentPlugins = new Map<string, RegisteredAgent>();
  const pluginHosts = new Map<string, AllowedHost[]>();
  const pluginEgress = new EgressGuard(input.egress ?? {});

  const usageCache = new Map<string, { at: number; month: string; tokens: number }>();
  const monthlyTokensUsed = async (tenant: string, fresh = false, at = new Date()) => {
    const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();
    const cached = usageCache.get(tenant);
    if (!fresh && cached && cached.month === month && at.getTime() - cached.at < 15_000)
      return cached.tokens;
    let tokens = 0;
    if (taskIndex.tokensUsed) tokens = await taskIndex.tokensUsed(tenant, month);
    else
      for (const tracked of await taskIndex.all(tenant)) {
        const task = (await taskStore.get(tracked.task))?.task;
        if (!task || task.tenant !== tenant || task.createdAt < month) continue;
        if (originOf(task.service.capability.id) === 'assistant') continue;
        tokens += (task.usage.inputTokens ?? 0) + (task.usage.outputTokens ?? 0);
      }
    usageCache.set(tenant, { at: at.getTime(), month, tokens });
    return tokens;
  };
  const serviceSpend = async (tenant: string, service: string, since: string) => {
    const envelopes = taskIndex.envelopes
      ? await taskIndex.envelopes(tenant, { since, limit: 100_000 })
      : (
          await Promise.all(
            (await taskIndex.all(tenant)).map(
              async (tracked) => (await taskStore.get(tracked.task))?.task,
            ),
          )
        ).filter((task): task is Task => task !== undefined);
    const ids = envelopes
      .filter((task) => {
        const [owner, id] = task.service.capability.id.split('/');
        return task.createdAt >= since && owner === tenant && id === service;
      })
      .map((task) => task.id);
    if (ids.length === 0) return 0;
    const events = taskIndex.usageEvents
      ? await taskIndex.usageEvents(ids)
      : (
          await Promise.all(
            ids.map(async (task) => {
              const found: { task: string; data: unknown }[] = [];
              for await (const event of tracker.log.read(task, 0, () => false))
                if (event.type === 'kernel.usage') found.push({ task, data: event.data });
              return found;
            }),
          )
        ).flat();
    let microNok = 0;
    for (const event of events) {
      const data = (event.data ?? {}) as { usage?: Usage; model?: { id?: string } | string };
      const model = typeof data.model === 'string' ? data.model : data.model?.id;
      if (data.usage)
        microNok += tallyOf(data.usage, model ? prices[model] : undefined).pricedMicroNok;
    }
    return microNok;
  };
  const numberSetting = (tenant: string, key: string, fallback: number) => {
    const value = settings.effective(tenant)[key]?.value;
    return typeof value === 'number' && value > 0 ? value : fallback;
  };
  const quota = async (tenant: string, options: { fresh?: boolean } = {}) => {
    const monthlyTokens = numberSetting(tenant, quotaSettingKey, defaultMonthlyTokens);
    const usedTokens = await monthlyTokensUsed(tenant, options.fresh);
    return {
      usedTokens,
      monthlyTokens,
      usedPercent: Math.round((usedTokens / monthlyTokens) * 1000) / 10,
      exhausted: usedTokens >= monthlyTokens,
    };
  };

  const ended = new Set(['completed', 'failed', 'cancelled']);
  const appGuests = input.appGuests ?? new InMemoryAppGuests();
  const guestLimitOf = async (tenant: string, client: string) => {
    const found = await clients.get(tenant, client);
    return found && guestModes.includes(loginModeOf(found.definition))
      ? found.definition.spec.login?.guestLimit
      : undefined;
  };
  const guestSlots = new GuestRunSlots();
  const guestRuns = new Map<string, GuestRunRef | null>();
  const guestOfRun = async (task: string) => {
    if (guestRuns.has(task)) return guestRuns.get(task) ?? undefined;
    const found = (await taskStore.get(task))?.task;
    const guest = found ? guestOfTask(found) : undefined;
    if (guestRuns.size > 10_000) guestRuns.clear();
    guestRuns.set(task, guest ?? null);
    return guest;
  };
  const usageCostOf = (event: Pick<Event, 'data'>) => {
    const data = event.data as { usage?: Usage; model?: { id?: string } | string };
    const model = typeof data.model === 'string' ? data.model : data.model?.id;
    if (!data.usage || !model) return undefined;
    const spec = prices[model];
    const units =
      unitPricesFor(spec, 'chat') ??
      (spec && !isPerThousandPrice(spec) ? Object.values(spec as ModelPrices)[0] : undefined);
    return pricedUsage(data.usage, units).costMicroNok ?? 0;
  };
  const meterGuest = async (event: Pick<Event, 'task' | 'data'>) => {
    const cost = usageCostOf(event);
    if (cost === undefined) return;
    const guest = await guestOfRun(event.task);
    if (!guest) return;
    await addGuestCost(appGuests, guest, cost, new Date());
  };
  const researchSpend = input.researchSpend ?? new InMemoryResearchSpend();
  const meterMode = async (event: Pick<Event, 'task' | 'data'>) => {
    const cost = usageCostOf(event);
    if (!cost) return;
    let task = (await taskStore.get(event.task))?.task;
    for (let depth = 0; task?.parent && depth < 8; depth += 1)
      task = (await taskStore.get(task.parent))?.task;
    const metered = task ? modeServiceOf(task.service.capability.id) : undefined;
    const person = task ? researchPersonOfTask(task.principal) : undefined;
    if (!task || !metered || !person || metered.tenant !== task.owner) return;
    await researchSpend.add(
      metered.tenant,
      modeSpendKey(metered.service, metered.mode),
      person,
      researchMonth(input.now ? new Date(input.now()) : new Date()),
      cost,
    );
  };
  const costCapQuota = serviceCostCapQuota(
    guestQuota(
      gateQuota(async (tenant) => (await quota(tenant)).exhausted),
      {
        store: appGuests,
        limitOf: guestLimitOf,
        priced: (model) => prices[model] !== undefined,
        slots: guestSlots,
      },
    ),
    {
      entries: configEntries,
      spentMicroNok: serviceSpend,
      ...(input.audit ? { audit: input.audit } : {}),
      ...(input.logger ? { logger: input.logger } : {}),
      ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
    },
  );
  const usageLog: EventLog = {
    append: async (event, scope) => {
      const stored = await tracker.log.append(event, scope);
      if (event.type === 'kernel.usage') {
        await meterGuest(event).catch((error: unknown) =>
          input.logger?.('guest usage not counted', { error: String(error) }),
        );
        await meterMode(event).catch((error: unknown) =>
          input.logger?.('mode usage not counted', { error: String(error) }),
        );
      }
      if (
        event.type === 'kernel.task.status' &&
        ended.has(String((event.data as { status?: unknown }).status))
      ) {
        const guest = await guestOfRun(event.task).catch(() => undefined);
        const endedTask = guest ? (await taskStore.get(event.task))?.task : undefined;
        if (endedTask) guestRunEnded(guestSlots, endedTask, guest);
        guestRuns.delete(event.task);
      }
      if (
        event.type === 'kernel.task.status' &&
        ended.has(String((event.data as { status?: unknown }).status))
      ) {
        usageCache.delete(scope.tenant);
        costCapQuota.forget(scope.tenant);
      }
      return stored;
    },
    read: (task, fromSeq, isLive) => tracker.log.read(task, fromSeq, isLive),
    wake: (task) => tracker.log.wake(task),
  };

  const runtime = await createRuntime({
    agentVocabulary: platformVocabulary,
    organisationName: async (tenant) =>
      (await directory.list()).find((t) => t.orgNumber === tenant)?.name,
    lastImport: async (dataset) => {
      const item = runtime.catalog.get('dataset', dataset);
      return item ? lastImportAt(config.ingestion, item) : undefined;
    },
    modelQuota: costCapQuota,
    modelQuotaReturned: (run) => guestRunNotStarted(guestSlots, run),
    platformTenant,
    catalogs: input.catalogs,
    secrets: input.secrets,
    vault,
    configEntries,
    ...(input.datasetDrops ? { datasetDrops: input.datasetDrops } : {}),
    ...(input.stateAccounts ? { stateAccounts: input.stateAccounts } : {}),
    ...(input.stortinget ? { stortinget: input.stortinget } : {}),
    settings,
    definitions: input.definitions,
    policy: ({ namesOf, catalog }) =>
      releaseGate(keyGrantPolicy(confinedPolicy(input.policy), namesOf), catalog),
    ...(input.lockdown ? { admitsModelUse: mayInvokeServices } : {}),
    ...(input.environmentTier ? { environmentTier: input.environmentTier } : {}),
    ...(input.processorRecords ? { processorRecords: input.processorRecords } : {}),
    published: (capability) => originOf(capability) === 'service',
    ...(input.descriptors ? { descriptors: input.descriptors } : {}),
    log: usageLog,
    tasks: taskStore,
    prices,
    decorate: (capability, context) => decorate(capability, context),
    wrapStrategy: (strategy) => withBlockSettings(configEntries, strategy),
    extraStrategies: ({ knowledge, plugins, kernel }) => [
      evalRunStrategy({
        kernel,
        evaluators,
        forRun: async (principal, run) => {
          const own = runJudges(() => modelChoice(moduleDeps))(principal, run);
          const tenant = principal.tenant;
          if (!tenant || !run.sink || !run.sinkJudges?.length) return own;
          const connection = await connectionOf(configEntries, tenant, run.sink);
          if (!connection) return own;
          const judges = await langfuseOf(tenant, connection);
          // A run starts only when every judge that reaches it is in use, so those are the ones
          // that judge, and bill, each case it sends.
          judges.expectJudges((run.sinkJudges as LangfuseJudge[]).map((j) => j.rule.id));
          for (const snapshot of run.sinkJudges as LangfuseJudge[])
            own.set(
              snapshot.id,
              judges.evaluator(snapshot, { tenant, content: connection.content }),
            );
          return own;
        },
        ...(input.evalWait ? { wait: input.evalWait } : {}),
        modelFamily: (model) => modelChoice(moduleDeps).familyOf(model),
        meterAnswers: (events) => usageSummaryOf(events, prices),
        admit: async (tenant) => !(await quota(tenant, { fresh: true })).exhausted,
        slots: (tenant, run, onQueue) => {
          const session = caseSlots.session(run, tenant, onQueue);
          return { perRun: caseSlots.limits.perRun, acquire: session.acquire, end: session.end };
        },
      }) as Strategy,
      createBuilderAssistant({ plugins, knowledge }) as Strategy,
      createOptimiser() as Strategy,
      createDemoWriter() as Strategy,
      createDemoDirector({ checkDemo: checkDirectorDemo }) as Strategy,
      createDemoCut() as Strategy,
      enrichmentWork.strategy,
      datasetSearchWork.strategy,
    ],
    extraStrategyConfigs: [
      ...[builderStrategyId, optimiserStrategyId, demoWriterStrategyId, demoDirectorStrategyId].map(
        (id): [string, typeof platformServiceConfig | typeof demoCutConfig] => [
          strategyKey(id, 1),
          platformServiceConfig,
        ],
      ),
      [strategyKey(demoCutStrategyId, 1), demoCutConfig],
    ],
    platformCapabilities: [evalCapability, enrichmentWork.capability, datasetSearchWork.capability],
    ...(input.state ? { state: input.state } : {}),
    observe: (log: EventLog) =>
      observedEventLog(input.observe ? input.observe(log) : log, experiments),
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    ...(input.federatedTokens ? { federatedTokens: input.federatedTokens } : {}),
    ...(input.egress ? { egress: input.egress } : {}),
    ...(input.blobStore ? { blobStore: input.blobStore } : {}),
    ...(input.mediaOutput ? { mediaOutput: input.mediaOutput } : {}),
    ...(input.connections ? { connections: input.connections } : {}),
    ...(input.modelClassifications ? { modelClassifications: input.modelClassifications } : {}),
    ...(input.discoveredModels ? { discoveredModels: input.discoveredModels } : {}),
    ...(input.modelDiscovery ? { modelDiscovery: input.modelDiscovery } : {}),
    ...(input.providerObjects ? { providerObjects: input.providerObjects } : {}),
    foreignFetch: (hosts) =>
      pluginEgress.fetch(
        hosts.map((h) => {
          const [host = '', port] = h.split(':');
          return { host, port: port ? Number(port) : 443 };
        }),
      ),
    ...(input.knowledgeServer ? { knowledgeServer: input.knowledgeServer } : {}),
    ...(input.kept
      ? {
          keptDocuments: input.kept.store,
          sendKeptRead: input.kept.sendRead.bind(input.kept),
        }
      : {}),
    ...(input.knowledgeEngines ? { knowledgeEngines: input.knowledgeEngines } : {}),
    ...(input.embeddingAdapters ? { embeddingAdapters: input.embeddingAdapters } : {}),
    ...(input.rerankAdapters ? { rerankAdapters: input.rerankAdapters } : {}),
    ...(input.configurables?.catalogPolicy
      ? { catalogPolicy: input.configurables.catalogPolicy }
      : {}),
    ...(input.configurables?.ruleSeed ? { ruleSeed: input.configurables.ruleSeed } : {}),
    ...(input.configurables?.now ? { now: input.configurables.now } : {}),
    ...(input.hookSender ? { hookSender: input.hookSender } : {}),
    ...(input.serviceLimits ? { serviceLimits: input.serviceLimits } : {}),
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
    ...(input.logger ? { logger: input.logger } : {}),
    ...(input.logFailureMessages ? { logFailureMessages: input.logFailureMessages } : {}),
    derivedCatalog: (entries) => {
      pluginHosts.clear();
      for (const [id, allow] of pluginEndpointHosts(entries)) pluginHosts.set(id, allow);
      return pluginCatalogEntries(entries);
    },
    agents: (id) => agentPlugins.get(id),
    endpointFetch: (endpoint) => {
      const allow = pluginHosts.get(endpoint);
      return allow ? pluginEgress.fetch(allow) : undefined;
    },
    sharedTools: (connection) => sharedTools.get(connection),
    toolCallRefusal: (ctx, connection) => guestOwnHostCall(ownHostDeps())(ctx, connection),
  });
  const {
    models,
    knowledge,
    rerank,
    embedders,
    writers,
    mcp,
    connections,
    blocks,
    plugins,
    store,
    registry,
    kernel,
    log,
    hookRuntime,
    catalogSecrets,
    modelAdapters,
    knowledgeAdapters,
    writerAdapters,
    embeddingModels,
    defaultEmbedding,
    embeddingResidency,
    residencyOf,
    limited,
    refreshTools,
    sync,
    blobStore,
  } = runtime;
  // The one intake for files a person sends with a question or in the playground (ADR 0077).
  const uploads = runtimeDocumentStore(
    blobStore,
    input.uploadConvert ? { convert: input.uploadConvert } : {},
    input.kept
      ? {
          store: input.kept.store,
          sendDelete: input.kept.sendDelete,
          // The model's window sets the whole-file budget; the strategy, whether a file is searched (#1170).
          serviceOf: async (capability) => {
            const registered = registry.all().find((c) => c.descriptor.id === capability);
            const config = registered?.config as
              { model?: { primary?: string }; uploads?: unknown; knowledge?: unknown } | undefined;
            const model = config?.model?.primary;
            const window = model
              ? models.describe().find((m) => m.id === model)?.contextWindow
              : undefined;
            const strategy = registered?.strategy.id;
            // A step flow searches only through a step that does (#1170).
            const flowRef = (config as { strategy?: { flow?: unknown } } | undefined)?.strategy
              ?.flow;
            const owner = capability.split('/')[0] ?? '';
            // Its own steps, then its subflows' steps, a few levels deep.
            const searchesIn = async (ref: string, depth: number): Promise<boolean> => {
              const steps = (await runtime.stepFlowOf(ref, owner))?.spec.steps;
              if (flowSearchesFiles(steps)) return true;
              if (depth >= 3) return false;
              for (const sub of flowSubflows(steps))
                if (await searchesIn(sub, depth + 1)) return true;
              return false;
            };
            const flowSearches =
              strategy !== 'step-flow' ||
              (typeof flowRef === 'string' && (await searchesIn(flowRef, 0)));
            return {
              budget: wholeFileBudget(window),
              searches:
                strategySearchesFiles(strategy) &&
                flowSearches &&
                takesConversationFiles({ uploads: config?.uploads, knowledge: config?.knowledge }),
            };
          },
        }
      : undefined,
  );
  const jobRuns = input.configurables?.jobRuns;
  const configurables = createConfigurables({
    ...input.configurables,
    // Runs of datasets on the knowledge database run as jobs (issue 139); others stay in the API.
    ...(jobRuns
      ? {
          jobRuns: {
            ...jobRuns,
            runsAsJobs: (dataset: string) =>
              runtime.catalog.datasetOnKnowledgeServer(dataset) || jobRuns.runsAsJobs(dataset),
          },
        }
      : {}),
    ...(input.lockdown ? { admitsIngestion: mayUseModels } : {}),
    ...(input.onWarning ? { onWarning: input.onWarning } : {}),
    store: configEntries,
    rules: runtime.rules,
    ...(input.ingestionExecutions ? { executions: input.ingestionExecutions } : {}),
    builtinGates: new Map([...defaultGates, ...(input.gates ?? [])]),
    platformTenant,
    gateProblem: advisoryGate,
  });
  const databaseGuard = new EgressGuard(input.egress ?? {});
  const ingestSources: IngestSourceConfig = {
    uploads: blobStore,
    phrases: {
      ...(blobStore ? { blobs: blobStore } : {}),
      ...(input.phraseArchive ? { archive: input.phraseArchive } : {}),
    },
    ...(input.ingestFolderRoot ? { folderRoot: input.ingestFolderRoot } : {}),
    ...(input.documentConverter ? { converter: input.documentConverter } : {}),
    ...(input.kudos ? { kudos: input.kudos } : {}),
    parquet: {
      reader: parquetReader(),
      ...(input.ingestWorkingDirectory ? { workingDirectory: input.ingestWorkingDirectory } : {}),
      ...(input.ingestParquetMaxBytes ? { maxBytes: input.ingestParquetMaxBytes } : {}),
    },
    database: {
      reader: postgresRowReader({
        resolveHost: (host, allowed) => databaseGuard.address(host, allowed),
      }),
      secrets: vault.resolver(input.secrets),
      privateNetworks: async (tenant) =>
        (await privateNetworkRegistry(configurables.store).get(tenant)).entries,
      network: (host, allowed) => databaseGuard.network(host, allowed),
    },
  };

  const config = await configurables.attach({
    endpointSources: {
      network: (host) => databaseGuard.network(host),
      setSecret: async (tenant, name, value, hosts) => {
        await vault.set(tenant, name, value, hosts);
      },
      deleteSecret: (tenant, name) => vault.delete(tenant, name),
      secretNames: (tenant) => vault.names(tenant),
    },
    catalog: runtime.catalog,
    routers: { knowledge, writers },
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    ingestion: indexIngestionBackend({
      writers,
      residencyOf,
      embedders: {
        has: (model) => embeddingModels.has(model),
        open: (...args) => embedders.open(...args),
      },
      models,
      catalog: runtime.catalog,
      platformTenant,
      ...ingestSources,
    }),
    adapters: { knowledge: knowledgeAdapters },
    embeddingResidency,
    testSets: evalStores.testSets,
    testSetTaken: async (tenant, id) =>
      (await baseEvalStores.testSets.get(tenant, id)) !== undefined,
    usedBy: (dataset) =>
      datasetReaders(
        {
          definitions,
          configEntries: configurables.store,
          resolve: (id) => knowledge.resolve(id),
          names: actorNames(configEntries),
        },
        dataset,
      ),
    usedByCounts: (tenant) =>
      datasetReaderCounts(
        {
          definitions,
          configEntries: configurables.store,
          resolve: (id) => knowledge.resolve(id),
        },
        tenant,
      ),
  });
  if (input.logger) logFailedIngestion(config.ingestion, input.logger);
  const locationDeps = {
    catalog: config.catalog,
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    embeddingResidency,
  };
  plugins.datasetLocation = (dataset) => {
    const item = config.catalog.get('dataset', knowledge.resolve(dataset) ?? dataset);
    return item ? locationOf(locationDeps, item) : undefined;
  };
  plugins.traceSink = () => {
    const traces = input.traces?.();
    return traces
      ? { residency: traces.residency ?? 'global', content: traces.content }
      : undefined;
  };

  const flowIn = async (tenant: string, flowRef: string) => {
    const at = flowRef.lastIndexOf('@');
    const id = flowRef.slice(0, at);
    const version = Number(flowRef.slice(at + 1));
    const flow =
      (await store.get('StepFlow', tenant, id, version))?.definition ??
      (await runtime.sharedRecipe(tenant, id, version));
    return flow?.kind === 'StepFlow' ? flow : undefined;
  };
  const missingFlows = async (d: Definition): Promise<ValidationError[]> => {
    if (d.kind !== 'Service') return [];
    const problems: ValidationError[] = [];
    for (const { flow, path } of flowUsesOf(d.spec))
      if (!(await flowIn(d.metadata.tenant, flow)))
        problems.push({ path, message: `no published step flow ${flow}` });
    return problems;
  };
  const unmaskedInput = async (d: Definition): Promise<UnmaskedInputUse[]> => {
    if (d.kind !== 'Service') return [];
    const flowOf = (flowRef: string) => flowIn(d.metadata.tenant, flowRef);
    const uses: UnmaskedInputUse[] = [];
    for (const flowRef of new Set(flowUsesOf(d.spec).map((u) => u.flow))) {
      const flow = await flowOf(flowRef);
      if (flow)
        uses.push(
          ...(await unmaskedInputIn(d, flow, flowRef, {
            descriptors: runtime.descriptors,
            flow: flowOf,
          })),
        );
    }
    return uses;
  };

  const sideEffectModules: ReadonlySet<string> = new Set(['hooks']);
  const publishAttempts = 3;
  const environmentsMovedDuringPublish =
    'the environments of the service changed while it was checked for publishing; publish again';
  const publishedService = (definition: unknown) => {
    const d = definition as { kind?: unknown; metadata?: { tenant?: unknown; id?: unknown } };
    return d?.kind === 'Service' &&
      typeof d.metadata?.tenant === 'string' &&
      typeof d.metadata.id === 'string'
      ? { tenant: d.metadata.tenant, id: d.metadata.id }
      : undefined;
  };
  const publishedAnswers = async (tenant: string, service: string) => {
    const published = (await store.versions('Service', tenant, service)).map((v) => {
      const validated = validateDefinition(v.definition, plugins);
      const spec = validated.ok ? validated.definition.spec : v.definition.spec;
      return {
        version: v.version,
        publishedAt: v.publishedAt,
        subject: definitionSubject(spec),
        answers: answerSubject(spec, v.files ?? {}),
      };
    });
    const leftBehind = environmentEvents(
      await configEntries.history(serviceEnvironmentsKind, tenant, service),
    ).flatMap((e) =>
      e.action !== 'removed' &&
      e.previousVersion !== null &&
      (e.action === 'rolled-back' || (e.version !== null && e.version < e.previousVersion))
        ? [{ version: e.previousVersion, at: e.at }]
        : [],
    );
    return { published, abandoned: abandonedSince(published, leftBehind) };
  };
  const checkBeforePublish = async (
    definition: unknown,
    publisher: string,
    skipped: ReadonlySet<string> = new Set(),
    files: Record<string, string> = {},
    onEarlierPass?: (pass: EarlierPass) => void,
  ) => {
    const validated = validateDefinition(definition, plugins);
    if (!validated.ok) return undefined;
    const d = validated.definition;
    for (const module of modules) {
      if (skipped.has(module.id)) continue;
      const problems = (await module.checkPublish?.(d, publisher)) ?? [];
      if (problems.length > 0) return problems;
    }
    if (d.kind === 'StepFlow') {
      const problems = checkFlow(d, blocks);
      return problems.length > 0 ? problems : undefined;
    }
    if (d.kind === 'Service') {
      const unfit = await guestPublishProblems(clients, d);
      if (unfit.length > 0) return unfit;
      const ownHost = await guestOwnHostProblems(ownHostDeps(), d);
      if (ownHost.length > 0) return ownHost;
      const blockProblems = [
        ...interfaceCatalogueProblems(
          d,
          await hostedByGenki(clients, d.metadata.tenant, d.metadata.id),
        ),
        ...(await blockRefProblems(store, d)),
        ...(await archivedRefProblems({ definitions: store, configEntries }, d, [
          (await store.get('Service', d.metadata.tenant, d.metadata.id))?.definition,
        ])),
      ];
      const unsearchable = [
        ...blockProblems,
        ...missingDatasetProblems(
          d,
          (s) => plugins.datasetNeeds?.has(strategyKey(s.id, s.version)) ?? false,
        ),
      ];
      if (unsearchable.length > 0) return unsearchable;
      const flowOf = (flowRef: string) => flowIn(d.metadata.tenant, flowRef);
      for (const flowRef of new Set(flowUsesOf(d.spec).map((u) => u.flow))) {
        const flow = await flowOf(flowRef);
        const problems = flow
          ? [
              ...flowInputProblems(d, flow, flowRef),
              ...flowTableProblems(d, flow, flowRef),
              ...(await flowDatasetProblems(
                d,
                flow,
                flowRef,
                (block) => blocks.get(block)?.needsDataset === true,
                flowOf,
              )),
              ...(await describedStepProblems(d, flow, flowRef, {
                descriptors: runtime.descriptors,
                governance: runtime.governance,
                models: () => models.describe(),
                flow: flowOf,
              })),
            ]
          : [];
        if (problems.length > 0) return problems;
      }
    }
    const configProblems = await config.publishProblems(d);
    if (configProblems.length > 0) return configProblems;
    const evaluation = await evaluationOf(d.spec, async (flow) => {
      const at = flow.lastIndexOf('@');
      const id = flow.slice(0, at);
      const version = Number(flow.slice(at + 1));
      if (!Number.isInteger(version)) return undefined;
      const found =
        (await store.get('StepFlow', d.metadata.tenant, id, version)) ??
        (await store.get('StepFlow', platformTenant, id, version));
      return (
        found?.definition as { spec?: { technique?: { testSets?: string[]; gates?: string[] } } }
      )?.spec?.technique;
    });
    const { registry: gates, gates: listed } = await configurables.gatesFor(
      d.metadata.tenant,
      evaluation.gates,
      evaluation.testSets,
    );
    if (listed.length === 0) return undefined;
    const unknown = listed.filter((g) => !gates.has(g));
    if (unknown.length > 0)
      return unknown.map((g) => ({ path: 'spec.evaluation.gates', message: `unknown gate ${g}` }));
    const advisory = listed.flatMap((g) => {
      const message = advisoryGate(g, gates.get(g)?.metric);
      return message ? [{ path: 'spec.evaluation.gates', message }] : [];
    });
    if (advisory.length > 0) return advisory;
    const current = await store.get('Service', d.metadata.tenant, d.metadata.id);
    if (!current) return undefined;
    const candidate = definitionSubject(d.spec);
    const { published, abandoned } = await publishedAnswers(d.metadata.tenant, d.metadata.id);
    const answers = answerSubject(d.spec, files);
    const leftAfter = startedAfter(abandoned.get(answers));
    const onAnswers = ranOn(answers, Object.keys(files).length > 0);
    const model = answeringModel({ definition: d as unknown as Record<string, unknown> });
    const onModel = model ? ranOnModel(model) : () => true;
    const gateOn = (subject: string) =>
      publishGate({
        tenant: d.metadata.tenant,
        service: d.metadata.id,
        candidate: subject,
        baseline: definitionSubject((current.definition as { spec: unknown }).spec),
        evaluation: { testSets: evaluation.testSets, gates: listed },
        runs: evalStores.runs,
        registry: gates,
        advisoryJudge: (judge) => judge.startsWith('langfuse:'),
        countsCandidateRun: (run) => leftAfter(run) && onAnswers(run) && onModel(run),
      });
    const decision = await gateOn(candidate);
    if (decision.allow) return undefined;
    const tried = new Set([candidate]);
    for (const match of [...published].sort((a, b) => b.version - a.version)) {
      if (match.answers !== answers || tried.has(match.subject)) continue;
      tried.add(match.subject);
      const earlier = await gateOn(match.subject);
      if (!earlier.allow) continue;
      onEarlierPass?.({
        sameAnswersAs: match.version,
        subject: match.subject,
        runs: earlier.runs,
        gates: earlier.results.map((g) => ({ gate: g.gate, testSet: g.testSet, pass: g.pass })),
      });
      return undefined;
    }
    return [
      {
        path: 'spec.evaluation',
        message: `refused by evaluation gates (${decision.refused.join(', ')}); run the test sets with subject ${candidate} first`,
      },
    ];
  };

  const serviceLifecycle = (tenant: string, service: string) =>
    lifecycleOf(configEntries, tenant, service);
  const compiled = compiledCapabilityCache(() => store.capabilities());
  const resync = async () => {
    compiled.invalidate();
    await sync();
  };
  const definitions: DefinitionStore = hidingInternalServices(
    {
      get: (...args) => store.get(...args),
      versions: (...args) => store.versions(...args),
      list: (...args) => store.list(...args),
      ...(store.listAcross ? { listAcross: store.listAcross.bind(store) } : {}),
      resolve: (...args) => store.resolve(...args),
      capabilities: () => compiled.get(),
      remove: async (...args) => {
        await store.remove(...args);
        await resync();
      },
      publish: async (...args) => {
        const archived = await archivedPublishRefusal(args[0], serviceLifecycle);
        if (archived) return archived;
        let earlierPass: EarlierPass | undefined;
        const service = publishedService(args[0]);
        const environmentsAt = async () =>
          service
            ? ((
                await configEntries.history(serviceEnvironmentsKind, service.tenant, service.id)
              ).at(-1)?.version ?? 0)
            : 0;
        const checkedAndStored = async () => {
          for (let attempt = 0; attempt < publishAttempts; attempt += 1) {
            earlierPass = undefined;
            const before = await environmentsAt();
            const problems = await checkBeforePublish(
              args[0],
              args[1],
              undefined,
              args[3] ?? {},
              (pass) => (earlierPass = pass),
            );
            if (problems) return { ok: false as const, errors: problems };
            const code = codeBlockProblems(args[0], args[3] ?? {}, input.blockOrigin);
            if (code.length > 0) return { ok: false as const, errors: code };
            if ((await environmentsAt()) === before) return store.publish(...args);
          }
          return {
            ok: false as const,
            stale: true as const,
            errors: [{ path: 'spec', message: environmentsMovedDuringPublish }],
          };
        };
        const result = service
          ? await serviceLock(configEntries)(service.tenant, service.id, checkedAndStored)
          : await checkedAndStored();
        if (result.ok) {
          await resync();
          await addressOnPublish(result.version.definition, args[1], args[4]?.publisher);
        }
        if (result.ok && earlierPass) {
          const { kind, metadata } = result.version.definition;
          const target = `${kind}:${metadata.id}@${result.version.version}`;
          try {
            await input.audit?.({
              task: `publish-${crypto.randomUUID()}`,
              tenant: metadata.tenant,
              action: 'platform.service.publish.earlier-run',
              actor: args[1],
              at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
              outcome: 'applied',
              target,
              reason: earlierPassReason(earlierPass),
            });
          } catch (error) {
            input.logger?.('earlier-run publish audit not written', {
              target,
              error: String(error),
            });
          }
        }
        return result;
      },
    },
    {
      draftDefinition: async (tenant, id) =>
        (await serviceDrafts(configurables.store, store).draftOf(tenant, id))?.spec.definition,
      deletedInternal: async (tenant, id) =>
        (await configurables.store.history(deletedInternalServiceKind, tenant, id)).map(
          (e) => e.at,
        ),
    },
  );

  const claimDeps = (): ClaimDeps => ({
    setup: hostnameSetup,
    rules: hosting,
    clients,
    definitions,
    configEntries,
    locked: input.lockdown !== undefined,
    ...(input.reservedClientIds ? { reservedClientIds: input.reservedClientIds } : {}),
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  async function addressOnPublish(
    definition: { kind: string; metadata: unknown },
    by: string,
    publisher: Principal | undefined,
  ) {
    if (definition.kind !== 'Service' || !hostnameSetup.zone) return;
    const { tenant, id } = definition.metadata as { tenant: string; id: string };
    await serviceAddress(tenant, id, by, publisher, 'Adresse ved publisering');
  }

  const addressWrites = serialized();
  function serviceAddress(
    tenant: string,
    service: string,
    by: string,
    publisher: Principal | undefined,
    reason: string,
  ): Promise<AddressOutcome> {
    return addressWrites(() => assignServiceAddress(tenant, service, by, publisher, reason));
  }

  async function assignServiceAddress(
    tenant: string,
    service: string,
    by: string,
    publisher: Principal | undefined,
    reason: string,
  ): Promise<AddressOutcome> {
    const operator =
      by.startsWith('operator:') || (publisher !== undefined && isOperator(publisher));
    try {
      const admin = claimHooks.admin;
      const decided = await addressDecision(claimDeps(), tenant, service, { operator });
      if (decided.outcome !== 'assign') return decided;
      if (!admin) return { outcome: 'failed' };
      const result = await admin.perform(platformActor('hostnames', tenant), serviceAddressAction, {
        tenant,
        service,
        by,
        byOperator: operator,
        reason,
      });
      if (result.ok) {
        const now = await addressDecision(claimDeps(), tenant, service, { operator });
        if (now.outcome !== 'assign') return now;
      }
      input.logger?.('service address not assigned', { tenant, service });
      return { outcome: 'failed' };
    } catch (error) {
      input.logger?.('service address failed', {
        tenant,
        service,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { outcome: 'failed' };
    }
  }

  const pin = async (compiled: CompiledCapability, version: number) => {
    const found = await store.get('Service', compiled.service.tenant, compiled.service.id, version);
    if (!found || found.version !== version || found.definition.kind !== 'Service')
      return undefined;
    const variant = toCapabilities(found.definition, found.version, found.files).find(
      (c) => c.variant === compiled.variant,
    );
    if (!variant) return undefined;
    const id = `${variant.capability.descriptor.id}@${version}`;
    const shared = compiled.capability.descriptor.availableTo;
    const descriptor = { ...variant.capability.descriptor, id };
    if (shared === undefined) delete descriptor.availableTo;
    else descriptor.availableTo = shared;
    const pinned: CompiledCapability = {
      ...variant,
      capability: { ...variant.capability, descriptor },
    };
    const registered = registry.all().find((c) => c.descriptor.id === id);
    if (
      !registered ||
      JSON.stringify(registered.descriptor.availableTo) !== JSON.stringify(shared)
    ) {
      const decorated = limited(
        await decorate(pinned.capability, {
          compiled: pinned,
          definition: found.definition,
          origin: 'service',
        }),
      );
      registry.replace((c) => c.descriptor.id === id, [decorated]);
    }
    return pinned;
  };
  const registerMode = async (
    found: { definition: ServiceDefinition; version: number; files?: PromptFiles },
    base: string,
    mode: string,
  ) => {
    const compiled = (await definitions.capabilities()).find(
      (c) => c.capability.descriptor.id === base,
    );
    const own = modeCapabilityOf(found.definition, found.version, base, mode, found.files);
    if (!own || !compiled) return undefined;
    const shared = compiled.capability.descriptor.availableTo;
    const descriptor = { ...own.descriptor };
    if (shared === undefined) delete descriptor.availableTo;
    else descriptor.availableTo = shared;
    const capability = { ...own, descriptor };
    const id = descriptor.id;
    if (!registry.all().some((c) => c.descriptor.id === id)) {
      const decorated = limited(
        await decorate(capability, {
          compiled: { ...compiled, capability, variant: mode, chat: false },
          definition: found.definition,
          origin: 'service',
        }),
      );
      registry.replace((c) => c.descriptor.id === id, [decorated]);
    }
    return id;
  };
  const modeLookup = modeTurn({
    definition: async (tenant, service, version) => {
      const found = await definitions.get('Service', tenant, service, version);
      return found?.definition.kind === 'Service' && found.definition.metadata.tenant === tenant
        ? { definition: found.definition, version: found.version, files: found.files }
        : undefined;
    },
    register: registerMode,
    spend: researchSpend,
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  const healthOf = (compiled: CompiledCapability) =>
    serviceHealth(
      (compiled.capability.config as { model?: ServiceModels } | undefined)?.model,
      models.describe(),
    );
  const lifecycleFor = (compiled: CompiledCapability) =>
    lifecycleOf(configEntries, compiled.service.tenant, compiled.service.id);
  const optionCache: OptionCache = new Map();
  const datasetsOf = (compiled: CompiledCapability) => {
    const known = knowledge.datasets();
    return compiled.capability.grants.flatMap((g) => {
      if (g.port !== 'knowledge') return [];
      const id = knowledge.resolve(g.ref.id) ?? g.ref.id;
      return [id, ...(known.get(id)?.aliases ?? [])];
    });
  };
  const boundServiceReads = async (principal: Principal, names: string[]) => {
    const bound = principal.confinedTo;
    if (!bound) return true;
    const used = new Set(
      (await definitions.capabilities())
        .filter((c) => c.service.tenant === bound.tenant && c.service.id === bound.service)
        .flatMap(datasetsOf),
    );
    return names.some((name) => used.has(name));
  };
  const resolver = capabilityResolver(definitions, kernel, {
    pin,
    environment: async (principal, compiled, requested, version) =>
      principal.kind === 'guest' && version !== undefined
        ? {
            ok: false,
            code: 'environment_not_authorized',
            message: t('services.environmentPinNotAllowed', { version }),
          }
        : chooseEnvironment(
            configEntries,
            compiled.service,
            requested,
            await allowedEnvironments(principal, clients),
            version === undefined ? undefined : { version, latest: compiled.service.version },
          ),
    unfitForGuests: async (compiled) => {
      const { tenant, id, version } = compiled.service;
      const found = await seeingInternalServices(() =>
        definitions.get('Service', tenant, id, version),
      );
      return !found || guestUnfitness(found.definition).length > 0;
    },
    fieldOptions: (principal, tenant, from) =>
      facetOptions(knowledge, optionCache, principal, tenant, from),
    paused: async (compiled) =>
      healthOf(compiled).status === 'paused' || (await lifecycleFor(compiled)).state === 'paused',
    pauseReason: async (compiled) => {
      const lifecycle = await lifecycleFor(compiled);
      return lifecycle.state === 'paused' ? pausedMessage(lifecycle) : healthOf(compiled).reason;
    },
    pausedByTenant: async (compiled) => {
      const lifecycle = await lifecycleFor(compiled);
      return lifecycle.state === 'paused' ? pausedMessage(lifecycle) : undefined;
    },
    archived: async (compiled) => (await lifecycleFor(compiled)).state === 'archived',
    chat: async (compiled) => {
      const found = await definitions.get('Service', compiled.service.tenant, compiled.service.id);
      return (
        (found?.definition as { spec?: { exposure?: { chat?: boolean } } } | undefined)?.spec
          ?.exposure?.chat === true
      );
    },
    documents: async (compiled) =>
      runtimeDocumentTypes(
        (await definitions.get('Service', compiled.service.tenant, compiled.service.id))?.definition
          .spec,
        { converted: Boolean(input.uploadConvert) },
      ),
    media: async (compiled) =>
      runtimeMediaTypes(
        (await definitions.get('Service', compiled.service.tenant, compiled.service.id))?.definition
          .spec,
      ),
    files: async (compiled) => {
      const spec = (await definitions.get('Service', compiled.service.tenant, compiled.service.id))
        ?.definition.spec;
      if (!spec) return [];
      const typed = spec as ServiceDefinition['spec'];
      const variant = typed.variants?.find((v) => variantId(v) === compiled.variant);
      const uses = flowUsesOf(typed);
      const own = uses.filter((u) => u.variant === compiled.variant);
      const runsService = !variant || variantStrategyOf(typed, variant) === typed.strategy;
      const refs = (own.length ? own : runsService ? uses.filter((u) => !u.variant) : []).map(
        (u) => u.flow,
      );
      if (refs.length === 0) return [];
      const stepTypes = await stepMediaTypes(refs, {
        descriptors: runtime.descriptors,
        flow: (ref) => flowIn(compiled.service.tenant, ref),
      });
      return runtimeFileTypes(spec, stepTypes);
    },
    batch: async (compiled) => {
      const found = await definitions.get('Service', compiled.service.tenant, compiled.service.id);
      return (
        (found?.definition as { spec?: { batch?: { enabled?: boolean } } } | undefined)?.spec?.batch
          ?.enabled === true
      );
    },
    searches: (principal, compiled) => serviceDatasets(knowledge, principal, compiled),
    datasets: datasetsOf,
  });
  const ingestionUsage = async (tenant: string) => {
    const scopes = tenant === platformTenant ? [tenant, platformScope] : [tenant];
    const runs: { at: string; dataset: string; model: string; usage: Usage }[] = [];
    for (const item of config.catalog.list({ kind: 'dataset' })) {
      if (!scopes.includes(item.scope)) continue;
      for (const pipeline of await config.ingestion.list(item.scope, item.id))
        for (const execution of await config.ingestion.executions(item.id, pipeline.id))
          for (const [key, usage] of Object.entries(execution.report?.usage ?? {}))
            runs.push({
              at: execution.startedAt,
              dataset: item.id,
              model: key.slice(key.indexOf(':') + 1),
              usage,
            });
    }
    return runs;
  };
  const modelsOf = async (task: string) => {
    const used = new Set<string>();
    for await (const event of log.read(task, 0, () => false)) {
      if (event.type !== 'kernel.usage') continue;
      const data = event.data as { port?: string; model?: { kind?: string; id?: string } };
      if (data.model?.id && (data.model.kind === 'model' || data.port === 'model'))
        used.add(data.model.id);
    }
    return [...used];
  };
  const testRunnersAllowed = input.testRunnerKeys === true;
  const testRunnerOperator = input.isOperator
    ? platformOperator(input.isOperator, platformTenant)
    : undefined;
  const claimedOrigin = async (tenant: string, client: string, origin: string) => {
    const hostname = /^https:\/\/([^/:]+)$/.exec(origin)?.[1];
    const claim = hostname ? await hostnameClaims.holder(hostname) : undefined;
    return (
      claim?.state === 'active' &&
      claim.tenant === tenant &&
      claim.client === client &&
      !claim.redirectTo
    );
  };
  const callers = new WeakMap<Request, Promise<Caller | undefined>>();
  const callerOf = (request: Request) => {
    const known = callers.get(request);
    if (known) return known;
    const found = (async () => {
      const authenticated: Caller | undefined =
        connectorCaller(request) ?? (await input.authenticate(request));
      if (!authenticated) return undefined;
      const origin = input.lockdown
        ? withCredentialOrigin(input.lockdown, request, authenticated.principal)
        : authenticated.principal;
      const caller = {
        ...authenticated,
        principal: testRunnerView(origin, request, testRunnersAllowed),
      };
      return (await admitConfined(clients, request, caller.principal, claimedOrigin))
        ? caller
        : undefined;
    })();
    callers.set(request, found);
    return found;
  };
  const principalAuth = {
    authenticate: async (request: Request) => (await callerOf(request))?.principal,
  };
  const conversations = input.conversations ?? new InMemoryConversationStore();
  const userProjects = input.userProjects ?? new InMemoryUserProjectStore();
  const userMemory = input.userMemory ?? new InMemoryUserMemoryStore();
  const memoryEnvironments = (tenant: string, service: string) =>
    environmentsOf(configEntries, tenant, service);
  const memorySettingOf = serviceMemoryOf(definitions, memoryEnvironments);
  const memoryPlace = async (caller: ConversationCaller, request: Request, service: string) => {
    const tenant = caller.principal.tenant ?? '';
    const asked = Number(request.headers.get('genai-version'));
    const latest = (await seeingInternalServices(() => definitions.get('Service', tenant, service)))
      ?.version;
    const choice = await chooseEnvironment(
      configEntries,
      { tenant, id: service },
      request.headers.get('genai-environment') ?? undefined,
      await allowedEnvironments(caller.principal, clients),
      Number.isInteger(asked) && asked > 0 && latest !== undefined
        ? { version: asked, latest }
        : undefined,
    );
    // A pinned version no environment runs has no setting of its own: memory is off for it.
    return choice.ok && choice.name ? { ok: true, name: choice.name } : { ok: false };
  };
  // Ids and counts, never the text: a memory is what a person said about themselves.
  const recordMemory = async (event: MemoryEvent) => {
    await input.audit?.({
      task: conversationId(),
      tenant: event.tenant,
      action: `assistant.memory.${event.action}`,
      actor: actorOf(event.principal),
      at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
      outcome: 'applied',
      target: event.memory
        ? `user-memory:${event.service}/${event.memory}`
        : `user-memory:${event.service}`,
      reason: event.count === undefined ? '' : `count:${event.count}`,
    });
  };
  const conversationDeleted = async (owner: { tenant: string }, id: string) => {
    await threadErasure?.erase(owner.tenant, id);
    // Its searched files' chunks go by the one delete order of ADR 0077 (#1170 Q1).
    if (input.kept) await deleteConversationFiles(input.kept, owner.tenant, id, 'user');
    if (blobStore) {
      // Known service folders too, shared and pinned: one may hold only unlisted leftovers (#1323).
      const known = new Set(
        [
          ...(await compiled.get().catch(() => [])).map((c) => c.capability.descriptor.id),
          ...registry.all().map((c) => c.descriptor.id),
        ].map(runDocumentFolder),
      );
      await deleteConversationDocuments(blobStore, owner.tenant, id, known);
    }
  };
  const guestErasure = {
    conversations,
    conversationDeleted,
    projects: userProjects,
    warn: (message: string, fields?: Record<string, string>) =>
      input.logger?.(message, fields ?? {}),
  };
  const guestsLeft = (tenant: string, client: string, before: LoginMode, after?: LoginMode) =>
    endGuestsOnModeChange({ ...guestErasure, store: appGuests }, tenant, client, before, after);
  /** Whether the caller owns the project, owned as its threads are: another user's is not found. */
  const ownProject = async (principal: Principal, project: string) =>
    principal.tenant !== undefined &&
    (await userProjects.get({ tenant: principal.tenant, user: userKey(principal) }, project)) !==
      undefined;
  const answerOf = async (principal: Principal, conversation: string, task: string) =>
    principal.tenant === undefined
      ? undefined
      : answerIn(
          conversations,
          { tenant: principal.tenant, user: userKey(principal) },
          conversation,
          task,
        );
  /** A project's own documents are kept documents with the project (#1188): counted and deleted here. */
  const projectDocuments: UserProjectDocuments | undefined = input.kept
    ? (() => {
        const kept = input.kept;
        const userOf = async (principal: Principal) => {
          const login = keptLoginOf(principal);
          const user = login && (await kept.store.userOf(login, false));
          return login && user ? { tenant: login.tenant, user } : undefined;
        };
        return {
          counts: async (principal) => {
            const found = await userOf(principal);
            return found ? kept.store.countProjects(found.tenant, found.user) : {};
          },
          remove: async (principal, project) => {
            const found = await userOf(principal);
            if (!found) return;
            const ids = await kept.store.markProjectDeleting(found.tenant, found.user, project);
            // A job lost here is sent again by the nightly retention, which finds the `deleting` row.
            for (const document of ids)
              await kept.sendDelete({ tenant: found.tenant, document }).catch(() => undefined);
          },
        };
      })()
    : undefined;

  const drafts = createDraftRunner({
    kernel,
    registry,
    plugins,
    blobs: blobStore,
    prices,
    residencyOf: (model) => models.models().get(model)?.residency,
    events: (task, isLive) => log.read(task, 0, isLive ?? (() => false)),
    wake: (task) => log.wake(task),
    decorate,
    fieldOptions: (principal, tenant, from) =>
      facetOptions(knowledge, optionCache, principal, tenant, from),
  });

  const directory = new TenantDirectory(input.tenantDirectory, async () => [
    ...new Set((await definitions.capabilities()).map((c) => c.service.tenant)),
  ]);
  const toolConnections = {
    reload: async () => {
      const tenants = new Set([
        platformTenant,
        ...(await directory.list()).map((t) => t.orgNumber),
      ]);
      for (const tenant of tenants) {
        await mcp.load(tenant);
        await refreshTools(tenant);
      }
    },
  };
  const registered = async (tenant: string) =>
    tenant === platformTenant || (await directory.list()).some((e) => e.orgNumber === tenant);

  // Case slots shared by every test-set run on this instance.
  const caseSlots = evalSlots(input.evalSlots);
  const answersInFlight = inFlight();

  const limiter = input.rateLimits?.limiter ?? new SlidingWindowLimiter();
  const guestCallsPerMinute = 30;
  const headlessRagLimited = (c: { req: { method: string; path: string } }) =>
    c.req.method === 'POST' &&
    (c.req.path === '/api/mcp' ||
      c.req.path.startsWith('/api/tools/call/') ||
      c.req.path === '/v1/chat/completions');
  const serviceLimitsGate: MiddlewareHandler = async (c, next) => {
    if (
      c.req.path === '/v1/models' ||
      /^\/v1\/models\/[^/]+\/(?:schema|interface)$/.test(c.req.path) ||
      c.req.path.startsWith('/v1/hosts/')
    )
      return next();
    const caller = await callerOf(c.req.raw);
    const tenant = caller?.principal.tenant;
    if (!caller || !tenant) return next();
    if (caller.principal.kind === 'guest') {
      const guest = caller.principal;
      const decision = await limiter.take(
        `guest:${tenant}:${guest.confinedTo?.client ?? ''}:${guest.subject}`,
        guestCallsPerMinute,
      );
      if (!decision.ok)
        return tooManyRequests(
          c,
          decision.retryAfterSeconds,
          'urn:genai:problem:rate-limited',
          'Too many requests',
          `A guest of this app may make ${guestCallsPerMinute} calls per minute.`,
        );
    }
    const headlessRag = headlessRagLimited(c);
    if (caller.key && (headlessRag || c.req.path.startsWith('/a2a'))) {
      const perMinute = caller.key.callsPerMinute ?? defaultKeyCallsPerMinute;
      const decision = await limiter.take(`key:${caller.key.id}`, perMinute);
      if (!decision.ok)
        return headlessRag
          ? keyRateLimited(c, decision.retryAfterSeconds, perMinute)
          : tooManyRequests(
              c,
              decision.retryAfterSeconds,
              'urn:genai:problem:rate-limited',
              'Too many requests',
              `The API key allows ${perMinute} calls per minute.`,
            );
    }
    const perMinute = numberSetting(
      tenant,
      tenantCallsPerMinuteSetting,
      defaultTenantCallsPerMinute,
    );
    const decision = await limiter.take(`tenant:${tenant}`, perMinute);
    if (!decision.ok)
      return headlessRag
        ? keyRateLimited(c, decision.retryAfterSeconds, perMinute)
        : tooManyRequests(
            c,
            decision.retryAfterSeconds,
            'urn:genai:problem:rate-limited',
            'Too many requests',
            `The organisation allows ${perMinute} calls per minute.`,
          );
    return next();
  };
  const gate = tenantGate({
    caller: async (request) => (await callerOf(request))?.principal,
    registered,
  });
  const labels = input.labels ?? new InMemoryLabelStore();
  const sinkLabelService = sinkLabels({
    store: input.sinkLabels ?? new InMemorySinkLabelStore(),
    runs: evalStores.runs,
    connection: (tenant, id) => connectionOf(configEntries, tenant, id),
    connections: async (tenant) =>
      (await configEntries.latest({ kind: traceConnectionKind, scope: tenant }))
        .filter((e) => !e.deleted)
        .map((e) => e.spec as TraceConnection),
    sinks: traceSinks,
  });
  const apiKeys = input.apiKeys ?? new InMemoryTenantApiKeys();
  const pipelineRuns = async (tenant?: string) => {
    const runs: PipelineRuns[] = [];
    for (const item of config.catalog.list({ kind: 'dataset' })) {
      const owner = item.scope === platformScope ? platformTenant : item.scope;
      if (tenant !== undefined && owner !== tenant) continue;
      for (const pipeline of await config.ingestion.list(item.scope, item.id))
        runs.push({
          tenant: owner,
          dataset: item.id,
          pipeline: pipeline.spec.name,
          scheduled: pipeline.spec.enabled && pipeline.spec.schedule !== 'none',
          executions: await config.ingestion.executions(item.id, pipeline.id),
        });
    }
    return runs;
  };
  const organization = cachedOrganizationLookup(
    organizationLookup({
      tenants: () => directory.list(),
      ...(input.organizationRegistry
        ? {
            registryUrl: input.organizationRegistry.url,
            ...(input.organizationRegistry.fetch
              ? { fetch: input.organizationRegistry.fetch }
              : {}),
          }
        : {}),
    }),
  );
  const operationsDeps: OperationsDeps = {
    now: () => new Date(),
    models: () => models.describe(),
    ingestion: () => config.ingestion.backend,
    pipelines: () => pipelineRuns(),
    tasks: () => taskIndex.all(),
    tenantNames: async () => new Map((await directory.list()).map((t) => [t.orgNumber, t.name])),
    ...(input.databasePing ? { database: input.databasePing } : {}),
  };
  const tenantOperations = (tenant: string) =>
    operationsOverview(
      forTenant(
        {
          ...operationsDeps,
          pipelines: () => pipelineRuns(tenant),
          tasks: () => taskIndex.all(tenant),
        },
        tenant,
      ),
    );
  const consoleOperator: Principal = { kind: 'operator', issuer: 'platform', subject: 'console' };
  const consoleDeps: ConsoleDeps = {
    names: actorNames(configEntries),
    memberNames: memberNames(configEntries),
    store: definitions,
    lifecycle: (tenant, service) => lifecycleOf(configEntries, tenant, service),
    pluginUsage: async () =>
      pluginUsage({
        store: definitions,
        tenants: async () => (await directory.list()).map((t) => t.orgNumber),
        modelApis: (model) => models.describe().find((m) => m.id === model)?.apis,
        datasetEndpoint: (dataset) =>
          config.catalog.get('dataset', knowledge.resolve(dataset) ?? dataset)?.spec.endpoint as
            string | undefined,
        endpoint: (kind, id) => config.catalog.get(kind, id),
      }),
    plugins,
    blocks: { describe: () => blocks.refs().map((ref) => ({ ref })) },
    tenants: async () => (await directory.list()).map((t) => t.orgNumber),
    runs: evalStores.runs,
    labels,
    sinkLabels: sinkLabelService,
    traces: () => input.traces?.(),
    tasks: () => taskIndex.running(),
    quality: async () =>
      Object.assign({}, ...(await Promise.all(modules.map((m) => m.qualityOverview?.() ?? {})))),
    taskDetails: async (task) => {
      const stored = await taskStore.get(task);
      return stored
        ? {
            service:
              stored.task.service.capability.id.split('/')[1] ?? stored.task.service.capability.id,
            capability: stored.task.service.capability.id,
          }
        : undefined;
    },
    cancel: (task) => kernel.cancel(consoleOperator, task),
    operations: async () => ({
      ...(await operationsOverview(operationsDeps)),
      incidents: await openIncidentsFor(configurables.store),
    }),
    organization,
  };
  const pluginRegistry = new PluginRegistry({ runs: configContractRuns(configurables.store) });
  const externalTargets = {
    models: modelAdapters,
    rerank: input.rerankAdapters ?? [],
    knowledge: knowledgeAdapters,
    secrets: catalogSecrets,
    tenant: platformTenant,
    gate: runtime.gate,
    ...(input.egress ? { egress: input.egress } : {}),
  };
  for (const plugin of [
    ...openAiPlugins,
    ...anthropicPlugins,
    ...compatibleRerankPlugins(runtime.descriptors),
    ...mcpPlugins,
    ...a2aPlugins,
    ...openApiPlugins,
    ...builtinPlugins(blocks, describeEngines(knowledgeAdapters, writerAdapters)),
  ])
    if (!pluginRegistry.get(plugin.manifest.id)) pluginRegistry.register(plugin);
  const flags = createFlags({
    store: configurables.store,
    envOn: input.envFlags ?? [],
    ...(input.now ? { now: () => new Date(input.now?.() ?? 0) } : {}),
  });
  const liveDraftLog = input.liveDrafts?.log;
  const liveDrafts =
    input.liveDrafts && liveDraftLog
      ? createLiveDrafts({
          bus: input.liveDrafts.bus ?? memoryLiveBus(),
          log: liveDraftLog,
          configEntries: configurables.store,
          ...(input.now ? { now: input.now } : {}),
          ...(input.liveDrafts.limits ? { limits: input.liveDrafts.limits } : {}),
          ...(input.liveDrafts.streamMs ? { streamMs: input.liveDrafts.streamMs } : {}),
          ...(input.liveDrafts.heartbeatMs ? { heartbeatMs: input.liveDrafts.heartbeatMs } : {}),
          ...(input.liveDrafts.onError ? { onError: input.liveDrafts.onError } : {}),
        })
      : undefined;
  const moduleDeps: ModuleDeps = {
    platformTenant,
    clients,
    ...(input.blockOrigin ? { blockOrigin: input.blockOrigin } : {}),
    ...(input.assembly ? { assembly: input.assembly } : {}),
    ...(input.logger ? { logger: input.logger } : {}),
    catalog: config.catalog,
    definitions,
    plugins,
    settings,
    configEntries: configurables.store,
    ...(input.datasetDrops ? { datasetDrops: input.datasetDrops } : {}),
    blockDrafts: input.blockDrafts ?? new InMemoryBlockDrafts(),
    flags,
    models,
    knowledge,
    writers,
    engines: () => describeEngines(knowledgeAdapters, writerAdapters),
    ingestion: config.ingestion,
    ...(input.lockdown
      ? {
          modelAdmission: mayUseModels,
          readOnly: (p: Principal) => readOnlyInLockdown(p) || isTestRunnerKey(p),
        }
      : { readOnly: isTestRunnerKey }),
    evalStores,
    evalCapability: evalCapability.descriptor.id,
    ...(input.appVersion ? { appVersion: input.appVersion } : {}),
    ...(input.demoRecorderKeyDigest ? { demoRecorderKeyDigest: input.demoRecorderKeyDigest } : {}),
    ...(input.demoRecorder ? { demoRecorder: input.demoRecorder } : {}),
    ...(input.demoRecorderTrust ? { demoRecorderTrust: input.demoRecorderTrust } : {}),
    ...(input.demoRecorderJob ? { demoRecorderJob: input.demoRecorderJob } : {}),
    demoServiceApps: demoServiceApps(
      {
        clients,
        definitions,
        configEntries,
        rules: hosting,
        issuer: input.endpoints?.issuer,
        platformLogin: input.platformLogin,
      },
      input.demoRecorderSignIn,
    ),
    tenantSecrets,
    traceSinks,
    sinkLabels: sinkLabelService,
    traceDeliveries,
    egressOptions: input.egress ?? {},
    ...(input.tracing ? { tracing: input.tracing } : {}),
    connections,
    blobs: blobStore,
    uploads,
    ...(input.kept ? { kept: input.kept } : {}),
    ownProject,
    answerOf,
    prices,
    quota,
    serviceSpend,
    ...(input.now ? { costCapClock: () => new Date(input.now?.() ?? 0) } : {}),
    tenantOperations,
    drafts,
    evalSlots: caseSlots,
    serviceAddress: (tenant, service, principal, reason) =>
      serviceAddress(tenant, service, actorOf(principal.actor ?? principal), principal, reason),
    pinService: async (tenant, service, version) => {
      const compiled = (await definitions.capabilities()).find(
        (c) => c.service.tenant === tenant && c.service.id === service,
      );
      if (!compiled) return undefined;
      if (compiled.service.version === version) return compiled.capability.descriptor.id;
      return (await pin(compiled, version))?.capability.descriptor.id;
    },
    kernel,
    operations: {
      tier: runtime.environmentTier,
      descriptors: runtime.descriptors,
      governance: runtime.governance,
      processorRecords: runtime.processorRecords,
      try: runtime.tryOperation,
    },
    enrichmentTask: enrichmentWork.run(() => kernel),
    datasetSearchTask: datasetSearchWork.run(() => kernel),
    publishCheck: async (definition, publisher, files) => {
      const validated = validateDefinition(definition, plugins);
      if (!validated.ok) return validated.errors;
      const archived = await archivedPublishRefusal(definition, serviceLifecycle);
      if (archived) return archived.errors;
      return (
        (await checkBeforePublish(definition, publisher, sideEffectModules, files ?? {})) ?? []
      );
    },
    tasks: taskIndex,
    inbox: (viewer) => collectInbox(modules, viewer),
    task: hidingInternalTasks(definitions, async (id) => (await taskStore.get(id))?.task),
    events: (task) => withoutFeedback(log.read(task, 0, () => false)),
    webhooks,
    sync: resync,
    onChange: (topic, listener) => input.changes?.on(topic, listener) ?? (() => undefined),
    ...(liveDrafts ? { liveDrafts } : {}),
    knowledgeAdapters,
    secrets: catalogSecrets,
    ...(input.tokenProviders ? { tokenProviders: input.tokenProviders } : {}),
    embedders: {
      has: (model) => embeddingModels.has(model),
      open: (...args) => embedders.open(...args),
      models: () =>
        embedders
          .describe()
          .map((e) => ({ model: e.id, dimensions: e.dimensions, residency: e.residency })),
    },
    ...(input.ingestFolderRoot ? { ingestFolderRoot: input.ingestFolderRoot } : {}),
    ingestSources,
    vault,
    ...(defaultEmbedding ? { defaultEmbedding } : {}),
    hookRuntime,
    ...(input.triggerRuns ? { triggerRuns: input.triggerRuns } : {}),
    pluginRegistry,
    externalPlugins: {
      protocols: externalProtocols(externalTargets),
      target: externalTarget(externalTargets),
      runtime: {
        sharedTools,
        agents: agentPlugins,
        evaluators,
        judge: (plugin) =>
          plugin.endpoint
            ? httpJudge(
                plugin.manifest,
                judgeSender(
                  new EgressGuard(input.egress ?? {}),
                  plugin.manifest,
                  plugin.endpoint,
                  declaredSecrets(plugin.manifest, catalogSecrets),
                ),
              )
            : undefined,
      },
      tools: { source: mcp, changed: refreshTools },
    },
  };
  const memoryModels = modelChoice(moduleDeps);
  const turnMemory: TurnMemory = {
    read: async (owner, project, environment) => {
      const setting = await memorySettingOf(owner.tenant, owner.service, environment);
      return setting ? readMemory(userMemory, owner, setting, project) : undefined;
    },
    environment: memoryPlace,
    learn: async (turn) => {
      const run = await kernel.task(turn.principal, turn.task).catch(() => undefined);
      const refused = (run?.result ?? []).some(
        (part) =>
          part.mime === PROVENANCE_MIME &&
          (part.body as { json?: { refused?: unknown } }).json?.refused === true,
      );
      if (run && !refused)
        await writeMemory(turn).catch(() => input.onWarning?.('memory learning failed: writer'));
    },
  };
  const writeMemory = memoryWriter({
    store: userMemory,
    settingOf: memorySettingOf,
    modelFor: async (tenant, setting) => {
      const usable = (await memoryModels.usable(tenant)).filter(
        (m) => !setting.residency || m.residency === setting.residency,
      );
      return setting.model ? usable.find((m) => m.id === setting.model)?.id : usable[0]?.id;
    },
    complete: async (principal, tenant, service, model, system, user) => {
      let task: string | undefined;
      try {
        const outcome = await moduleDeps.drafts.run({
          principal: memoryWriterPrincipal(principal, tenant),
          tenant,
          definition: memoryModels.ephemeralService(tenant, service, 'Minne', system, model, {
            kind: 'answer',
          }),
          parts: [{ kind: 'text', text: user }],
          origin: 'memory',
        });
        task = outcome.task;
        if (!outcome.ok) throw new Error(outcome.errors.map((e) => e.message).join('; '));
        return outcome.answer;
      } finally {
        const erased = task;
        if (erased)
          await taskErasure
            ?.erase(tenant, erased)
            .catch(() => input.onWarning?.(`memory writer run ${erased} was not erased`));
      }
    },
    onEvent: recordMemory,
  });
  if (input.userMemory)
    scheduleMemoryRetention({
      store: input.userMemory,
      settingOf: serviceMemoryInUse(definitions, memoryEnvironments),
      onError: (error) =>
        input.onWarning?.(
          `memory retention failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        ),
    });
  const configuredBlocks = createBuildingBlocksModule({
    guard: new EgressGuard(input.egress ?? {}),
    secrets: catalogSecrets,
    secretNames: (tenant) => vault.names(tenant),
  });
  const configuredDiagnostics = createDiagnosticsModule({ rerank });
  const clock = input.now;
  const configuredReviews = clock
    ? createBlockReviewsModule({ now: () => new Date(clock()) })
    : blockReviewsModule;
  const configuredQuotaRequests = clock
    ? createQuotaRequestsModule({ now: () => new Date(clock()) })
    : quotaRequestsModule;
  modules = (input.modules ?? platformModules).map((create) =>
    (create === buildingBlocksModule
      ? configuredBlocks
      : create === diagnosticsModule
        ? configuredDiagnostics
        : create === blockReviewsModule
          ? configuredReviews
          : create === quotaRequestsModule
            ? configuredQuotaRequests
            : create)(moduleDeps),
  );
  const keyPolicies =
    input.keyPolicies ??
    (apiKeys instanceof InMemoryTenantApiKeys ? apiKeys : new InMemoryTenantApiKeys());
  modules.push(
    createKeyPoliciesModule({
      policies: keyPolicies,
      keys: apiKeys,
    })(moduleDeps),
    createServiceRequestsModule({
      locked: input.lockdown !== undefined,
      claims: hostnameSetup.claims,
      clients,
      ...(clock ? { now: () => new Date(clock()) } : {}),
    })(moduleDeps),
    createServiceMemoryModule({ store: userMemory })(moduleDeps),
    createServiceDeleteModule({
      clients,
      apiKeys,
      claims: hostnameSetup.claims,
      removeClient: async (principal, tenant, id, reason) =>
        Boolean(
          (
            await claimHooks.admin?.perform(principal, 'platform.clients.remove', {
              tenant,
              id,
              reason,
            })
          )?.ok,
        ),
      onDeleted: async (tenant, id) => {
        await userMemory.clearService(tenant, id);
      },
      ...(input.now ? { now: input.now } : {}),
    })(moduleDeps),
  );
  if (input.verifyPluginsOnBoot)
    void pluginRegistry.verifyUnverified('boot').catch(() => undefined);
  if (modules.some((m) => m.decorateCapability)) await resync();

  const extensions = {
    ...adminExtensions({
      tools: {
        connections,
        source: mcp,
        secrets: new TenantSecrets(vault.resolver(input.secrets)),
        onToolsChanged: refreshTools,
        ...(input.logger ? { log: input.logger } : {}),
      },
      directory,
    }),
    ...portalAdminHandlers({
      apiKeys,
      policies: keyPolicies,
      testRunnerKeys: testRunnersAllowed,
      ...(testRunnerOperator ? { isOperator: testRunnerOperator } : {}),
    }),
    ...hostnameAdminHandlers(claimDeps()),
    ...guestAdminHandlers({
      clients,
      definitions,
      hosting,
      environments: (tenant, service) => environmentsOf(configEntries, tenant, service),
      guests: appGuests,
      erasure: guestErasure,
      loginChanged: guestsLeft,
    }),
    ...frontendAdminHandlers({
      clients,
      definitions,
      hosting,
      environments: (tenant, service) => environmentsOf(configEntries, tenant, service),
      loginChanged: guestsLeft,
      locked: input.lockdown !== undefined,
      ...(input.reservedClientIds ? { reservedClientIds: input.reservedClientIds } : {}),
    }),
    ...consoleAdminExtensions(consoleDeps),
    ...config.extensions,
    ...Object.fromEntries(modules.flatMap((m) => Object.entries(m.handlers ?? {}))),
  };
  const removeEnvironment = extensions['platform.service.environments.remove'];
  if (removeEnvironment)
    extensions['platform.service.environments.remove'] = async (input, principal) => {
      const outcome = await removeEnvironment(input, principal);
      if (outcome.ok)
        await releaseEnvironmentClaims(
          { setup: hostnameSetup, ...claimClock },
          String(input.tenant),
          String(input.id),
          String(input.environment),
        );
      return outcome;
    };

  const hostThemes = themeChecks(configEntries);
  const mount = <E extends Env, S extends Schema, B extends string>(
    app: Hono<E, S, B>,
    admin?: Admin,
  ) => {
    registerHostRoutes(app, {
      clients,
      definitions,
      configEntries,
      rules: hosting,
      issuer: input.endpoints?.issuer,
      altinnResource: input.endpoints?.altinnResource,
      platformLogin: input.platformLogin,
      theme: hostThemes.hostTheme,
    });
    app.use('*', clientCors(clients));
    for (const path of [
      '/v1/*',
      '/api/tools/*',
      '/api/mcp',
      '/a2a',
      '/a2a/*',
      '/api/datasets',
      '/api/datasets/*',
      '/api/facets',
      '/api/conversations',
      '/api/conversations/*',
      '/api/projects',
      '/api/projects/*',
      '/api/memory',
      '/api/memory/*',
      '/tenants/:tenant/datasets/:id/enrichment/hypothetical-questions/proposals',
    ])
      app.use(path, serviceLimitsGate);
    if (admin)
      mountExtensions(app, {
        platformTenant,
        admin,
        authenticate: async (request) => (await callerOf(request))?.principal,
        vault,
        connections,
        directory,
        tasks: () => taskIndex.running(),
        allTasks: () => taskIndex.all(),
        catalogSkips: input.catalogSkips ?? [],
        hiddenService: (tenant, id) => isHiddenService(definitions, tenant, id),
        // The feedback list shows a question only to whom may read its run (ADR 0077).
        ...(input.kept
          ? {
              hiddenKept: async (viewer: Principal, runs: Task[]) => {
                const capabilities = await definitions.capabilities();
                return hiddenKeptTurns(keptTurnsIn(input.kept), viewer, runs, {
                  managesServices: true,
                  configOf: (id) =>
                    capabilities.find((x) => x.capability.descriptor.id === id)?.capability.config,
                });
              },
            }
          : {}),
        names: actorNames(configEntries),
        secretUses: secretUses({
          configEntries,
          catalog: config.catalog,
          connections,
          definitions,
        }),
        platformSecretUses: platformSecretUses({
          configEntries,
          catalog: config.catalog,
          definitions,
          platformTenant,
          platformScope,
        }),
        eval: {
          kernel,
          evalCapability: evalCapability.descriptor.id,
          ...evalStores,
          runnable: (principal, capability) => resolvesTo(resolver, principal, capability),
          runOf: async (id) => (await taskStore.get(id))?.task,
          runEvents: (id) => log.read(id, 0, () => false),
        },
      });
    if (admin) {
      claimHooks.admin = admin;
      const authenticate = async (request: Request) => (await callerOf(request))?.principal;
      registerPortalRoutes(app, {
        admin,
        authenticate,
        definitions,
        tasks: (tenant) => taskIndex.all(tenant),
        retentionOf: (capability) => retentionFor(settings, capability.service.tenant, capability),
        task: hidingInternalTasks(definitions, async (id) => (await taskStore.get(id))?.task),
        ...(taskIndex.envelopes ? { taskEnvelopes: taskIndex.envelopes } : {}),
        events: (id) => withoutFeedback(log.read(id, 0, () => false)),
        ...(taskIndex.usageEvents ? { usageEvents: taskIndex.usageEvents } : {}),
        ...(taskIndex.eventsOfType ? { eventsOfType: taskIndex.eventsOfType } : {}),
        ...(taskStore.erasures
          ? {
              erasures: (tenant: string, ids: string[]) =>
                taskStore.erasures?.(tenant, ids) ?? Promise.resolve([]),
            }
          : {}),
        ...(input.kept ? { keptTurns: input.kept.store.keptTurns.bind(input.kept.store) } : {}),
        apiKeys,
        connections,
        requirementFor:
          input.serviceRequirement ??
          (() => ({
            resource: 'urn:altinn:resource:digdir-genai-platform',
            action: 'use-services',
          })),
        prices,
        modelResidency: (id) => models.describe().find((m) => m.id === id)?.residency,
        serviceDataLocation: (spec) => serviceDataLocation(spec, plugins),
        ingestionUsage,
        ...(input.gatewayUsage ? { gatewayUsage: input.gatewayUsage } : {}),
        countingRule: () => {
          const { endpoints } = runtime.catalog.effective().models;
          return throughGatewayConnections(
            models.describe(),
            (endpoint) =>
              (endpoints[endpoint] as { gateway?: unknown } | undefined)?.gateway === true,
          );
        },
        projectTasks: (tenant) => projectTasks(configurables.store, tenant),
        quota,
        serviceHealth: async (tenant, service) => {
          const found = await definitions.get('Service', tenant, service);
          const spec = (found?.definition as { spec?: { model?: ServiceModels } } | undefined)
            ?.spec;
          return spec ? serviceHealth(spec.model, models.describe()) : undefined;
        },
        traces: { enabled: Boolean(input.traces?.()), content: Boolean(input.traces?.()?.content) },
        drafts,
        convertsUploads: Boolean(input.uploadConvert),
        names: actorNames(configEntries),
        guestName: async (tenant, client, personKey) =>
          (await appGuests.guest(tenant, client, personKey))?.name,
        batchTasks: (tenant) => batchTasksOf(configurables.store, tenant),
        ...(input.lockdown ? { lockdown: input.lockdown } : {}),
        lifecycle: (tenant, service) => lifecycleOf(configEntries, tenant, service),
        testRunnerKeys: testRunnersAllowed,
        ...(testRunnerOperator ? { isOperator: testRunnerOperator } : {}),
        directory: () => directory.list(),
        inbox: (viewer) => collectInbox(modules, viewer),
      });
      registerConsoleRoutes(app, { ...consoleDeps, admin, authenticate });
      config.mount(app, admin, authenticate);
      registerFrontendRoutes(app, {
        admin,
        authenticate,
        clients,
        definitions,
        apiKeys,
        webhooks,
        names: actorNames(configEntries),
        ...(input.lockdown ? { lockdown: input.lockdown } : {}),
        ...(input.endpoints ? { endpoints: input.endpoints } : {}),
        ...(input.logger ? { logger: input.logger } : {}),
      });
      registerGuestRoutes(app, {
        admin,
        authenticate,
        clients,
        definitions,
        hosting,
        guests: appGuests,
        erasure: guestErasure,
        claims: hostnameSetup.claims,
      });
      registerHostnameRoutes(app, {
        ...claimDeps(),
        admin,
        authenticate,
        ...(input.binder ? { binder: input.binder } : {}),
      });
      const mountDeps = { ...moduleDeps, admin, authenticate, access: tenantAccess };
      for (const m of modules) m.mount(app, mountDeps);
      documentAccessRoutes(app);
      documentDatasetRoutes(app, ['config', 'operator-catalog', ...modules.map((m) => m.id)]);
    }
    app.get('/operator/definitions/quarantine', async (c) => {
      const principal = (await callerOf(c.req.raw))?.principal;
      if (!principal) return problem(c, 401, 'Du er ikke logget inn');
      if (principal.kind !== 'operator') return problem(c, 403, 'Ikke tillatt');
      return c.json({ data: runtime.quarantined() });
    });
    // Data on the knowledge server for a dataset the catalog has never known, which the nightly
    // knowledge.check lists and nothing deletes (issue 250). It names datasets of every organisation.
    app.get('/operator/knowledge/orphans', async (c) => {
      const principal = (await callerOf(c.req.raw))?.principal;
      if (!principal) return problem(c, 401, 'Du er ikke logget inn');
      if (principal.kind !== 'operator') return problem(c, 403, 'Ikke tillatt');
      return c.json({ data: (await input.knowledgeOrphans?.list()) ?? [] });
    });
    const caller = async (request: Request) => principalAuth.authenticate(request);
    documentDatasetRoutes(app, ['models']);
    app.get('/models', async (c) => {
      const principal = await caller(c.req.raw);
      if (!principal) return problem(c, 401, 'Invalid or missing API key');
      const residency = c.req.query('residency') as Residency | undefined;
      const strategy = c.req.query('strategy');
      const all = c.req.query('all') === 'true';
      const wanted = [
        ...((c.req.queries('capability') ?? []) as Capability[]),
        ...(strategy ? (strategyModelNeeds.get(strategy) ?? []) : []),
      ];
      if (residency && !residencies.includes(residency))
        return problem(c, 400, 'Invalid request', {
          errors: [{ path: 'residency', message: `unknown residency ${residency}` }],
        });
      const visible = principal.tenant
        ? modelsForTenant(
            { catalog: config.catalog, models },
            principal.tenant,
            principal.kind === 'operator',
          )
        : models.describe().filter((m) => m.enabled && servesModelPort(m));
      const displayNames = modelDisplayNames(visible);
      const { endpoints } = runtime.catalog.effective().models;
      const policy = principal.tenant
        ? await readBlockPolicy(configEntries, principal.tenant)
        : undefined;
      const recommended = recommendedModels(settings, principal.tenant ?? platformTenant);
      const data = visible
        .filter((m) => !residency || residencyAllows(residency, m.residency))
        .filter((m) => wanted.every((w) => m.capabilities.includes(w)))
        .map((m) => ({ model: m, reason: unavailableReason(policy, m) }))
        .filter(({ reason }) => all || reason === undefined)
        .map(
          ({
            model: {
              id,
              family,
              deployment,
              endpoint,
              maker,
              operator,
              residency: r,
              capabilities,
              operations,
              parameters,
              contextWindow,
              releaseDate,
            },
            reason,
          }) => ({
            id,
            name: displayNames.get(id) ?? id,
            ...(family ? { family } : {}),
            ...identityOf(
              { family, deployment, maker, operator },
              endpoints[endpoint] as ConnectionFacts | undefined,
            ),
            residency: r,
            capabilities,
            operations,
            parameters,
            price: publicPrice(prices, id),
            ...(contextWindow === undefined ? {} : { contextWindow }),
            ...(releaseDate === undefined ? {} : { releaseDate }),
            recommended: recommended.has(id),
            ...(isCandidate(config.catalog, id) ? { candidate: true } : {}),
            available: reason === undefined,
            ...(reason ? { reason } : {}),
          }),
        );
      return c.json({ data });
    });
    const edgeKernel = contentGatedKernel(
      kernel,
      admin,
      consoleOperator,
      input.kept
        ? (tenant, tasks) =>
            input.kept?.store.keptTurns(tenant, tasks) ?? Promise.resolve(new Set())
        : undefined,
    );
    app.route(
      '/',
      createMcpApp({
        kernel: edgeKernel,
        resolver,
        auth: principalAuth,
        overridePolicy,
        modelsOf,
        mode: modeLookup,
        conversations: conversationTurns(
          conversations,
          callerOf,
          conversationId,
          userProjects,
          turnMemory,
        ),
      }),
    );
    app.route(
      '/',
      createOpenAiAdapter({
        kernel: edgeKernel,
        resolver,
        auth: principalAuth,
        overridePolicy,
        modelsOf,
        conversations: conversationTurns(
          conversations,
          callerOf,
          conversationId,
          userProjects,
          turnMemory,
        ),
        answering: answersInFlight.hold,
        ...(blobStore ? { documents: uploads } : {}),
        media: {
          get: (tenant, path, sha256) => blobMediaReader(blobStore)({ tenant, path, sha256 }),
        },
        filterIssues: async (principal, entry, filters) =>
          askFilterIssues(knowledge, principal, entry, filters),
        mode: modeLookup,
        serviceInterface: async (entry) => {
          const [tenant, service] = entry.capability.split('/');
          const found =
            tenant && service
              ? await definitions.get('Service', tenant, service, entry.version)
              : undefined;
          const shown = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec
            .interface;
          if (!tenant || !shown?.layout) return undefined;
          const blocks = await resolveInterfaceBlocks(
            definitions,
            tenant,
            shown.layout,
            blockFrameUrl(
              (await onForTenant(flags, tenant, 'blockStudio')) ? input.blockOrigin : undefined,
            ),
            async (publisher) =>
              (await directory.list()).find((t) => t.orgNumber === publisher)?.name,
          );
          const looks = await interfaceLooksOf(
            lookStylesheetsOf(configEntries),
            await resolveInterfaceLooks(definitions, tenant, shown.layout),
          );
          const theme = await hostThemes.hostTheme(
            tenant,
            shown.theme,
            entry.environment ?? productionEnvironment,
          );
          const spec = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec;
          const keptSearched = strategySearchesFiles(spec?.strategy.id);
          return {
            ...shown,
            theme,
            blocks,
            looks,
            ...(input.assembly ? { assembly: assemblyAnswer(input.assembly) } : {}),
            // «Dine dokumenter» only where the service keeps them (`uploads.kept`), and «Egne
            // dokumenter» in a project only where it searches them (#1188, #1374, ADR 0053); neither
            // where the technique searches nothing, as the portal shows them off there (#1374 Q2).
            ...(input.kept && keptSearched && keepsOwnDocuments(spec)
              ? { ownDocuments: { maxBytes: uploadLimits.maxBytes } }
              : {}),
            ...(input.kept && keptSearched && projectDocumentsOn(spec)
              ? { projectDocuments: { maxBytes: uploadLimits.maxBytes } }
              : {}),
          };
        },
        serviceSchema: async (entry) => {
          const [tenant, service] = entry.capability.split('/');
          const found =
            tenant && service ? await definitions.get('Service', tenant, service) : undefined;
          const spec = (found?.definition as Pick<ServiceDefinition, 'spec'> | undefined)?.spec;
          return serviceSchemaOf({
            id: entry.id,
            title: entry.title,
            labels: entry.labels,
            datasets: entry.searches?.map(datasetOf),
            description: entry.description,
            inputFields: entry.inputFields,
            output: spec?.output,
          });
        },
      }),
    );
    const a2aExposure = async (capability: string) => {
      const [tenant, service] = capability.split('/');
      const found =
        tenant && service ? await definitions.get('Service', tenant, service) : undefined;
      return (
        found?.definition as
          { spec?: { exposure?: { a2a?: boolean; a2aPublicCard?: boolean } } } | undefined
      )?.spec?.exposure;
    };
    const publicAgent = async (compiled: CompiledCapability, name: string) => {
      const exposure = await a2aExposure(compiled.capability.descriptor.id);
      if (exposure?.a2a !== true || exposure.a2aPublicCard !== true) return undefined;
      if (healthOf(compiled).status === 'paused') return undefined;
      const lifecycle = await lifecycleFor(compiled);
      if (lifecycle.state !== 'active') return undefined;
      const agency = (await directory.list()).find((t) => t.orgNumber === compiled.service.tenant);
      return {
        entry: { ...entryOf(compiled, name), version: compiled.service.version },
        provider: { organization: agency?.name ?? compiled.service.tenant },
      };
    };
    app.route(
      '/',
      createA2aApp({
        kernel: edgeKernel,
        resolver,
        auth: principalAuth,
        modelsOf,
        mode: modeLookup,
        taskIds: async (principal) => (await taskIndex.all(principal.tenant)).map((t) => t.task),
        exposed: async (entry) => (await a2aExposure(entry.capability))?.a2a === true,
        publicDiscovery: {
          list: async () => {
            const seen = new Set<string>();
            const out = [];
            for (const compiled of await definitions.capabilities()) {
              const id = compiled.capability.descriptor.id;
              if (seen.has(id)) continue;
              seen.add(id);
              const agent = await publicAgent(compiled, compiled.publicName);
              if (agent) out.push(agent);
            }
            return out;
          },
          resolve: async (name) => {
            const compiled = await definitions.resolve(name);
            return compiled ? publicAgent(compiled, name) : undefined;
          },
          limit: (c) => limiter.take(`a2a-public:${clientAddress(c)}`, publicCardsPerMinute),
        },
        baseUrl: (request) => {
          const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
          const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
          return proto && host ? `${proto}://${host}` : new URL(request.url).origin;
        },
        provider: { organization: 'Digitaliseringsdirektoratet', url: 'https://www.digdir.no' },
      }),
    );
    app.route(
      '/',
      createRestAdapter({
        knowledge,
        auth: principalAuth,
        mayRead: async (principal, dataset) => {
          const names = [dataset, dataset.slice(dataset.lastIndexOf('/') + 1)];
          return (
            keyReaches(principal, 'query', { datasets: names }) &&
            configKeyAllows(principal, 'dataset', names) &&
            (await boundServiceReads(principal, names))
          );
        },
        mayOpenDocuments: (principal, dataset) =>
          principal.kind !== 'guest' &&
          (principal.confinedTo !== undefined ||
            (principal.kind !== 'employee' && principal.kind !== 'operator') ||
            holdsAnyRight(
              principal,
              principal.tenant ?? config.catalog.get('dataset', dataset)?.scope ?? '',
              datasetContentReaders,
            )),
        remoteFile: { origins: input.documentFileOrigins ?? [] },
        originalFile: documentOriginals(
          blobStore,
          (dataset) => config.catalog.get('dataset', dataset)?.scope,
        ),
        status: async (dataset) => {
          const item = config.catalog.get('dataset', dataset);
          if (!item) return 'configured';
          const endpoint = String(item.spec.endpoint ?? '');
          const engine = (
            config.catalog.get(
              'knowledge-endpoint',
              config.catalog.qualify(item.scope, endpoint),
            ) ?? config.catalog.get('knowledge-endpoint', endpoint)
          )?.spec.engine;
          const builtin = describeEngines(knowledgeAdapters, writerAdapters).some(
            (e) => e.engine === engine && e.builtin,
          );
          return publicDatasetState(
            config.ingestion,
            item.scope,
            item.id,
            typeof engine === 'string' && !builtin,
          );
        },
      }),
    );
    const selectAgent: AgentSelector = async (caller, requested) => {
      const entries = await resolver.list(caller.principal);
      if (requested) {
        const chosen = entries.find((e) => e.id === requested || e.agentId === requested);
        if (chosen?.status === 'paused')
          return { ok: false, status: 403, error: `Agent is disabled: ${requested}` };
        if (chosen) return { ok: true, agentId: requested };
        const owners = (await definitions.capabilities()).filter((c) =>
          [c.publicName, ...c.aliases].some((name) => {
            const entry = entryOf(c, name);
            return entry.id === requested || entry.agentId === requested;
          }),
        );
        const own = owners.find((c) =>
          entries.some((e) => e.capability === c.capability.descriptor.id && e.status !== 'paused'),
        );
        if (own) return { ok: true, agentId: requested };
        return owners.length > 0
          ? {
              ok: false,
              status: 403,
              error: 'API key is not allowed to access the selected agent',
            }
          : { ok: false, status: 404, error: `Agent not found: ${requested}` };
      }
      const candidates = new Map<string, ModelEntry>();
      for (const entry of entries) {
        if (entry.status === 'paused') continue;
        const service = entry.capability.split('/').slice(0, 2).join('/');
        const seen = candidates.get(service);
        if (!seen || (entry.default && !seen.default)) candidates.set(service, entry);
      }
      const [only, ...more] = [...candidates.values()];
      if (only && more.length === 0) return { ok: true, agentId: only.agentId ?? only.id };
      if (only)
        return {
          ok: false,
          status: 400,
          error: 'Multiple agents are available; specify agent-id',
          available: entries.map((e) => e.id),
        };
      return {
        ok: false,
        status: 503,
        error: grantsOf(caller.principal)
          ? "None of this API key's granted agents are available"
          : 'No agents are available',
      };
    };
    app.route(
      '/',
      userMemoryRoutes({
        store: userMemory,
        auth: { authenticate: (request) => callerOf(request) },
        settingOf: memorySettingOf,
        environmentFor: memoryPlace,
        mayUse: async (caller, service) =>
          !isBoundToServices(caller.principal) || (await selectAgent(caller, service)).ok,
        onEvent: recordMemory,
      }),
    );
    app.route(
      '/',
      userProjectRoutes({
        projects: userProjects,
        conversations,
        auth: { authenticate: (request) => callerOf(request) },
        ...(projectDocuments ? { documents: projectDocuments } : {}),
        // Ids and who, never the name or the goal: both are free text that can name a person.
        onEvent: async (event) => {
          await input.audit?.({
            task: conversationId(),
            tenant: event.tenant,
            action: `assistant.project.${event.action}`,
            actor: actorOf(event.principal),
            at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
            outcome: 'applied',
            target: `user-project:${event.project}`,
            reason: event.thread ? `thread:${event.thread}` : '',
          });
        },
      }),
    );
    app.route(
      '/',
      answerDocumentRoutes({
        conversations,
        auth: { authenticate: (request) => callerOf(request) },
      }),
    );
    app.route(
      '/',
      conversationRoutes({
        store: conversations,
        auth: { authenticate: (request) => callerOf(request) },
        runOf: async ({ principal }, task) => {
          const run = await kernel.task(principal, task);
          return {
            status: run.status,
            createdAt: Date.parse(run.createdAt),
            deadlineMs:
              registry.all().find((c) => c.descriptor.id === run.service.capability.id)
                ?.deadlineMs ??
              input.serviceLimits?.deadlineMs ??
              defaultServiceLimits.deadlineMs,
            ...(run.endedAt ? { endedAt: Date.parse(run.endedAt) } : {}),
            ...(run.thread ? { thread: run.thread } : {}),
            ...(run.status === 'completed' && run.entryPoint === 'openai' && run.result
              ? { answer: assistantTurn(run.result, run.id) }
              : {}),
          };
        },
        ...(input.now ? { now: input.now } : {}),
        onDeleted: conversationDeleted,
        selectAgent,
      }),
    );
  };

  return {
    sweepGuests: () =>
      sweepGuests({ ...guestErasure, store: appGuests }, new Date(), async () =>
        (await clients.list())
          .filter((c) => c.definition.spec.hosted === true)
          .map((c) => ({
            tenant: c.definition.metadata.tenant,
            client: c.definition.metadata.id,
            mode: loginModeOf(c.definition),
          })),
      ),
    eraseGuest: (guest: { tenant: string; client: string; id: string }) =>
      eraseGuest({ ...guestErasure, store: appGuests }, guest.tenant, guest.client, guest.id),
    kernel,
    settings,
    registry,
    tenantGate: gate,
    caller: principalAuth.authenticate,
    registered,
    quota,
    plugins,
    extensions,
    directory,
    organization,
    modelDiscovery: runtime.modelDiscovery,
    learnModelCapabilities: runtime.learnModelCapabilities,
    labels,
    apiKeys,
    clients,
    webhooks,
    evalStores,
    evaluators,
    connections,
    mcp,
    vault,
    definitions,
    quarantined: () => runtime.quarantined(),
    toolConnections,
    serviceDrafts: serviceDrafts(configurables.store, definitions),
    lifecycle: (tenant: string, service: string) => lifecycleOf(configEntries, tenant, service),
    resolver,
    models,
    knowledge,
    rerank,
    embedders,
    writers,
    catalog: config.catalog,
    descriptors: runtime.descriptors,
    unmaskedInput,
    missingFlows,
    serviceAddress: (tenant: string, service: string, principal: Principal) =>
      serviceAddress(
        tenant,
        service,
        actorOf(principal.actor ?? principal),
        principal,
        'Adresse ved publisering',
      ),
    themeProblems: async (d: Definition) =>
      (await modules.find((m) => m.id === 'themes')?.checkPublish?.(d, d.metadata.tenant)) ?? [],
    liveSessions: runtime.liveSessions,
    liveDrafts: moduleDeps.liveDrafts,
    ingestion: config.ingestion,
    gates: configurables.gates,
    guardrailRules: configurables.rules,
    configEntries: configurables.store,
    prices,
    drafts,
    modules,
    inbox: (viewer: Principal) => collectInbox(modules, viewer),
    evalSlots: caseSlots,
    answers: answersInFlight,
    blockOrigin: input.blockOrigin,
    flags,
    sync: resync,
    mount,
  };
};
