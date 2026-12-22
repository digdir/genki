import pg, { type Pool } from 'pg';
import { createPool, withClientErrorListener, type PostgresPoolOptions } from './pool.js';
import { PostgresConversationStore } from './conversations.js';
import { PostgresUserProjectStore } from './user-projects.js';
import { PostgresUserMemoryStore } from './user-memory.js';
import type { KeyWrapper } from './crypto.js';
import { PostgresEventLog } from './event-log.js';
import { PostgresIdentities } from './identities.js';
import { ContentKeys } from './keys.js';
import { migrate, runtimeRole, workerRole } from './schema.js';
import { PostgresStateStore, PostgresTaskStore } from './stores.js';
import { PostgresTenants } from './tenancy.js';
import { PostgresApiKeys } from './api-keys.js';
import { PostgresModelClassifications } from './models.js';
import { PostgresAdminRecords } from './admin-records.js';
import { PostgresClients } from './clients.js';
import { PostgresTraceDeliveries } from './trace-deliveries.js';
import { PostgresWebhookDeliveries } from './webhook-deliveries.js';
import { PostgresProviderObjects } from './provider-objects.js';
import { PostgresTriggerRuns } from './trigger-runs.js';
import { PostgresConfigEntries } from './config-entries.js';
import { PostgresStateAccounts } from './state-accounts.js';
import { PostgresStortinget } from './stortinget.js';
import { PostgresConnections } from './connections.js';
import {
  PostgresCandidateStore,
  PostgresEvalRunStore,
  PostgresFeedbackStore,
  PostgresLabelStore,
  PostgresSinkLabelStore,
  PostgresTestSetStore,
} from './eval.js';
import { PostgresBffSessions } from './bff-sessions.js';
import { PostgresHostnameClaims } from './hostname-claims.js';
import { PostgresAppGuests } from './app-guests.js';
import { PostgresResearchSpend } from './research-spend.js';
import { PostgresBlockDrafts } from './block-drafts.js';
import { PostgresKeptDocuments } from './kept-documents.js';
import { PostgresListingPages } from './listing-pages.js';
import { PostgresTenantSecrets } from './secrets.js';
import { PostgresSettingsStore } from './settings.js';
import { PostgresBroadcast } from './broadcast.js';
import { PostgresChangeFeed } from './change-feed.js';
import { PostgresDatasetDrops } from './dataset-drops.js';
import { PostgresKnowledgeOrphans } from './knowledge-orphans.js';
import { PostgresIngestionExecutions } from './executions.js';
import { PostgresUsageBuckets } from './usage.js';
import { PostgresRateLimiter } from './rate-limits.js';
import {
  PostgresOutsideRunRetention,
  PostgresRetentionStore,
  PostgresTaskContentErasure,
  PostgresThreadErasure,
  PostgresThreadRetention,
} from './retention.js';

export { PostgresBlockDrafts } from './block-drafts.js';
export { PostgresKeptDocuments, keptDocumentScope } from './kept-documents.js';
export {
  PostgresListingPages,
  keptPageHours,
  listingPagesKeptMs,
  type ListingRun,
} from './listing-pages.js';
export {
  createPool,
  defaultConnectionTimeoutMs,
  entraPostgresScope,
  isPoolExhausted,
  type PasswordProvider,
  type PostgresPoolOptions,
} from './pool.js';
export {
  cachedEntraPassword,
  knowledgeIdentityTokenSource,
  knowledgeLocalLogins,
  knowledgeReadSourceFromEnv,
  knowledgeSourceFromEnv,
  managedIdentityTokenSource,
  postgresSourceFromEnv,
  type KnowledgeLogin,
  usesEntraPostgres,
  type AccessToken,
  type TokenSource,
} from './entra.js';
export {
  PostgresAdminRecords,
  type PostgresAuditEntry,
  type PostgresContentReason,
} from './admin-records.js';
export { PostgresClients } from './clients.js';
export { PostgresTraceDeliveries } from './trace-deliveries.js';
export { PostgresWebhookDeliveries } from './webhook-deliveries.js';
export { PostgresProviderObjects } from './provider-objects.js';
export { PostgresTriggerRuns } from './trigger-runs.js';
export { PostgresUsageBuckets } from './usage.js';
export { PostgresLeases, type LeaderLease } from './leader-lease.js';
export { PostgresRateLimiter, type PostgresRateDecision } from './rate-limits.js';
export {
  PostgresOutsideRunRetention,
  PostgresRetentionStore,
  PostgresTaskContentErasure,
  PostgresThreadErasure,
  PostgresThreadRetention,
} from './retention.js';
export { PostgresConfigEntries, type PostgresConfigEntry } from './config-entries.js';
export { PostgresStateAccounts, stateAccountsSumTimeoutMs } from './state-accounts.js';
export { PostgresStortinget, stortingetFindTimeoutMs } from './stortinget.js';
export { PostgresConnections } from './connections.js';
export { PostgresDatasetDrops, type DatasetDropRow } from './dataset-drops.js';
export { PostgresKnowledgeOrphans, type KnowledgeOrphanRow } from './knowledge-orphans.js';
export {
  PostgresCandidateStore,
  PostgresEvalRunStore,
  PostgresFeedbackStore,
  PostgresLabelStore,
  PostgresSinkLabelStore,
  PostgresTestSetStore,
} from './eval.js';
export { PostgresTenantSecrets } from './secrets.js';
export { PostgresBffSessions, type BffSessionRow } from './bff-sessions.js';
export { PostgresHostnameClaims } from './hostname-claims.js';
export { PostgresSettingsStore } from './settings.js';
export {
  PostgresApiKeys,
  type NewApiKey,
  type NewKeyPolicy,
  type PostgresApiKey,
  type PostgresKeyPolicy,
  type RestoredApiKey,
  type StoredKeyPolicy,
} from './api-keys.js';
export { PostgresConversationStore, threadScope } from './conversations.js';
export { PostgresUserProjectStore, userProjectScope } from './user-projects.js';
export { PostgresUserMemoryStore, userMemoryScope } from './user-memory.js';
export { LocalKeyWrapper, type KeyWrapper, type MasterKey } from './crypto.js';
export {
  rewrapContentKeys,
  type RewrapFailure,
  type RewrapProgress,
  type RewrapResult,
} from './rewrap.js';
export { PostgresDefinitionStore } from './definitions.js';
export { erased, PostgresEventLog } from './event-log.js';
export { PostgresIdentities } from './identities.js';
export {
  PostgresDiscoveredModels,
  PostgresModelClassifications,
  type StoredListing,
} from './models.js';
export { ContentKeys } from './keys.js';
export { grantRuntimeRole, migrate, platformId, runtimeRole, workerRole } from './schema.js';
export {
  PostgresStateStore,
  PostgresTaskStore,
  type TaskQuery,
  type StoppedTask,
  type TaskLeaseOptions,
  type TaskSummary,
} from './stores.js';
export {
  PostgresTenants,
  withPlatformAccess,
  withTenant,
  type TenantRecord,
  type TenantStatus,
} from './tenancy.js';
export { broadcastMaxBytes, PostgresBroadcast } from './broadcast.js';
export { PostgresResearchSpend } from './research-spend.js';
export {
  PostgresAppGuests,
  type AppGuestRow,
  type AppInviteRow,
  type AppRedeemed,
} from './app-guests.js';
export {
  PostgresChangeFeed,
  type ChangeTopic,
  type PostgresChangeFeedOptions,
} from './change-feed.js';
export {
  executionScope,
  PostgresIngestionExecutions,
  type IngestionExecution,
  type IngestionExecutionReport,
  type IngestionExecutionStatus,
} from './executions.js';
export {
  ingestSender,
  ingestStillEndingMessage,
  noPushQueueMessage,
  PostgresJobRunRecords,
  PostgresJobRuns,
  pushSender,
  laterRunMessage,
  queuedRunExistsMessage,
  sentBackMessage,
  type IngestSender,
  type JobRunRequest,
  type JobRunResult,
  type PushRunResult,
  type PushSender,
  type QueuedRunRules,
  type RunOutcome,
} from './job-runs.js';

const runtimePoolFor = (owner: Pool, role: string) =>
  withClientErrorListener(
    new pg.Pool({
      ...owner.options,
      password: owner.options.password,
      allowExitOnIdle: true,
      options: [owner.options.options, `-c role=${role}`].filter(Boolean).join(' '),
    }),
  );

export const createPostgresStores = async (
  source: Pool | PostgresPoolOptions,
  wrapper: KeyWrapper,
  options: {
    pollMs?: number;
    changePollMs?: number;
    onError?: (error: unknown) => void;
    runtime?: Pool | PostgresPoolOptions;
    /** The role the store pool switches to when no runtime login is given; the worker uses genai_worker. */
    role?: typeof runtimeRole | typeof workerRole;
  } = {},
) => {
  const owner = 'query' in source ? withClientErrorListener(source) : createPool(source);
  const onError =
    options.onError ??
    ((error: unknown) => process.emitWarning(`postgres connection error: ${String(error)}`));
  if (owner.listenerCount('error') === 0) owner.on('error', onError);
  await migrate(owner);
  const pool =
    options.runtime === undefined
      ? runtimePoolFor(owner, options.role ?? runtimeRole)
      : 'query' in options.runtime
        ? withClientErrorListener(options.runtime)
        : createPool({ max: owner.options.max, ...options.runtime });
  if (pool.listenerCount('error') === 0) pool.on('error', onError);
  const keys = new ContentKeys(pool, wrapper);
  const log = new PostgresEventLog(pool, keys, options.pollMs, onError);
  await log.start();
  const changes = new PostgresChangeFeed(pool, {
    onError,
    ...(options.changePollMs === undefined ? {} : { pollMs: options.changePollMs }),
  });
  await changes.start();
  const broadcast = new PostgresBroadcast(pool, { onError });
  return {
    log,
    changes,
    broadcast,
    tasks: new PostgresTaskStore(pool, keys),
    state: new PostgresStateStore(pool, keys),
    conversations: new PostgresConversationStore(pool, keys),
    userProjects: new PostgresUserProjectStore(pool, keys),
    userMemory: new PostgresUserMemoryStore(pool, keys),
    identities: new PostgresIdentities(pool, keys),
    tenants: new PostgresTenants(pool),
    apiKeys: new PostgresApiKeys(pool),
    modelClassifications: new PostgresModelClassifications(pool),
    settings: new PostgresSettingsStore(pool, keys),
    adminRecords: await PostgresAdminRecords.open(pool),
    tenantSecrets: new PostgresTenantSecrets(pool, keys),
    bffSessions: new PostgresBffSessions(pool, keys),
    hostnameClaims: new PostgresHostnameClaims(pool),
    appGuests: new PostgresAppGuests(pool),
    researchSpend: new PostgresResearchSpend(pool),
    blockDrafts: new PostgresBlockDrafts(pool),
    keptDocuments: new PostgresKeptDocuments(pool, keys),
    listingPages: new PostgresListingPages(pool),
    connections: new PostgresConnections(pool),
    eval: {
      testSets: new PostgresTestSetStore(pool),
      runs: new PostgresEvalRunStore(pool),
      feedback: new PostgresFeedbackStore(pool, keys),
      candidates: new PostgresCandidateStore(pool, keys),
    },
    labels: new PostgresLabelStore(pool),
    sinkLabels: new PostgresSinkLabelStore(pool),
    clients: new PostgresClients(pool),
    webhookDeliveries: new PostgresWebhookDeliveries(pool),
    traceDeliveries: new PostgresTraceDeliveries(pool),
    triggerRuns: new PostgresTriggerRuns(pool),
    providerObjects: new PostgresProviderObjects(pool),
    configEntries: new PostgresConfigEntries(pool),
    stateAccounts: new PostgresStateAccounts(pool),
    stortinget: new PostgresStortinget(pool),
    ingestionExecutions: new PostgresIngestionExecutions(pool),
    datasetDrops: new PostgresDatasetDrops(pool),
    knowledgeOrphans: new PostgresKnowledgeOrphans(pool),
    rateLimits: new PostgresRateLimiter(pool),
    usageBuckets: new PostgresUsageBuckets(pool),
    retention: new PostgresRetentionStore(pool),
    outsideRunRetention: new PostgresOutsideRunRetention(pool),
    threadRetention: new PostgresThreadRetention(pool, keys),
    threadErasure: new PostgresThreadErasure(pool, keys),
    taskErasure: new PostgresTaskContentErasure(keys),
    erase: (tenant: string, scope: string) => keys.erase(tenant, scope),
    pool: owner,
    runtimePool: pool,
    close: async () => {
      await broadcast.close();
      await changes.close();
      await log.close();
    },
  };
};
