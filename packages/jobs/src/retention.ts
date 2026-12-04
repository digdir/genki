import type { CompiledCapability, SettingsRegistry } from '@genai/definitions';
import {
  type OutsideRunRetentionStore,
  type RetentionGroup,
  type RetentionPolicy,
  type RetentionStore,
  type ThreadRetentionStore,
} from '@genai/kernel';
import type { BlobStore } from '@genai/port-blob';
import { retentionFor, tenantAuditDays } from './retention-policy.js';
import {
  keptIdleDaysDefault,
  purgeKeptDocuments,
  type KeptRetentionDeps,
} from './kept-documents.js';
import { purgeRunDocuments, runDocumentFolder } from './run-documents.js';
import type { TraceDeliveryStore } from './trace-deliveries.js';
import { schedule, type Clock, type ScheduledJob } from './scheduler.js';

const dayMs = 86_400_000;

export interface RetentionDeps {
  store: RetentionStore;
  settings: SettingsRegistry;
  capabilities(): Promise<CompiledCapability[]>;
  threads?: ThreadRetentionStore;
  outsideRun?: OutsideRunRetentionStore;
  documents?: Pick<BlobStore, 'list' | 'delete'>;
  tenants?: () => Promise<string[]>;
  /** Traces sent to a sink are deleted there too once their task's content is purged. */
  deliveries?: Pick<TraceDeliveryStore, 'markPending'>;
  /** Kept documents unused past the organisation's `uploads.keptIdleDays`, and deletes stopped halfway (ADR 0077). */
  kept?: Pick<KeptRetentionDeps, 'store' | 'sendDelete' | 'blobs'>;
  now?: () => Date;
}

export interface RetentionRun {
  at: string;
  groups: (RetentionGroup & RetentionPolicy & { payloads: number; envelopes: number })[];
  traceDeletes: number;
  payloads: number;
  envelopes: number;
  conversations: number;
  documents: number;
  outsideRunDays: number;
  keptExpired: number;
  keptResent: number;
}

const serviceNamed = (capabilities: CompiledCapability[], tenant: string, agent: string) =>
  capabilities.find(
    (c) =>
      c.capability.descriptor.id === agent ||
      (c.service.tenant === tenant &&
        (c.service.id === agent || c.publicName === agent || c.aliases.includes(agent))),
  );

export const purgeExpired = async (deps: RetentionDeps): Promise<RetentionRun> => {
  const now = (deps.now ?? (() => new Date()))();
  const capabilities = await deps.capabilities();
  const byId = new Map(capabilities.map((c) => [c.capability.descriptor.id, c]));
  const groups: RetentionRun['groups'] = [];
  let traceDeletes = 0;
  for (const group of await deps.store.groups()) {
    const policy = retentionFor(deps.settings, group.tenant, byId.get(group.capability));
    const {
      tasks,
      traceDeletes: marked,
      ...purged
    } = await deps.store.purge({
      ...group,
      payloadBefore: new Date(now.getTime() - policy.payloadDays * dayMs),
      envelopeBefore: new Date(now.getTime() - policy.envelopeDays * dayMs),
    });
    if (marked !== undefined) traceDeletes += marked;
    else if (deps.deliveries && tasks.length > 0)
      traceDeletes += await deps.deliveries.markPending(group.tenant, { tasks }, now.toISOString());
    groups.push({ ...group, ...policy, ...purged });
  }
  let conversations = 0;
  const tenants = new Set([
    ...groups.map((g) => g.tenant),
    ...capabilities.map((c) => c.service.tenant),
    ...((await deps.tenants?.()) ?? []),
  ]);
  if (deps.threads) {
    for (const tenant of tenants)
      for (const agent of await deps.threads.agents(tenant)) {
        const policy = retentionFor(
          deps.settings,
          tenant,
          serviceNamed(capabilities, tenant, agent),
        );
        const kept = deps.kept;
        conversations += await deps.threads.purge({
          tenant,
          agent,
          before: new Date(now.getTime() - policy.payloadDays * dayMs),
          // A purged conversation's searched files go by the one delete order (ADR 0077, #1170 Q1).
          ...(kept
            ? {
                onRemoved: async (ids: string[]) => {
                  for (const conversation of ids)
                    for (const document of await kept.store.markConversationDeleting(
                      tenant,
                      conversation,
                      'retention',
                    ))
                      await kept.sendDelete({ tenant, document }).catch(() => undefined);
                },
              }
            : {}),
        });
      }
  }
  let outsideRunDays = 0;
  if (deps.outsideRun)
    for (const tenant of tenants)
      outsideRunDays += await deps.outsideRun.purge({
        tenant,
        before: new Date(now.getTime() - tenantAuditDays(deps.settings, tenant) * dayMs),
      });
  const documents = deps.documents
    ? await purgeRunDocuments({
        blobs: deps.documents,
        settings: deps.settings,
        capabilities,
        tenants,
        now,
      })
    : 0;
  const kept = deps.kept
    ? await purgeKeptDocuments({
        ...deps.kept,
        tenants: async () => [...tenants],
        idleDays: (tenant) =>
          (deps.settings.effective(tenant)['uploads.keptIdleDays']?.value as number | undefined) ??
          keptIdleDaysDefault,
        // A searched conversation file lasts its service's retention period from upload, as the
        // upload itself does in `purgeRunDocuments`, also while its conversation is in use (ADR 0077).
        uploadCutoff: (tenant, folder) => {
          const service = folder.split('/').slice(0, 2).join('/');
          const policy = retentionFor(
            deps.settings,
            tenant,
            capabilities.find((c) => runDocumentFolder(c.capability.descriptor.id) === service),
          );
          return new Date(now.getTime() - policy.payloadDays * dayMs).toISOString();
        },
        now: () => now,
      })
    : { expired: 0, resent: 0 };
  return {
    at: now.toISOString(),
    keptExpired: kept.expired,
    keptResent: kept.resent,
    groups,
    payloads: groups.reduce((n, g) => n + g.payloads, 0),
    envelopes: groups.reduce((n, g) => n + g.envelopes, 0),
    conversations,
    documents,
    outsideRunDays,
    traceDeletes,
  };
};

export const scheduleRetention = (
  deps: RetentionDeps & {
    cron?: string;
    clock?: Clock;
    active?: () => Promise<boolean>;
    onRun?: (run: RetentionRun) => void;
    onError?: (error: unknown) => void;
    /** Runs after every purge, also one that failed, such as the deletes owed to trace sinks. */
    afterPurge?: () => Promise<void>;
  },
): ScheduledJob =>
  schedule(
    deps.cron ?? '17 3 * * *',
    async () => {
      if (deps.active && !(await deps.active())) return;
      try {
        deps.onRun?.(await purgeExpired(deps));
      } finally {
        await deps.afterPurge?.();
      }
    },
    {
      timeZone: 'Europe/Oslo',
      ...(deps.clock ? { clock: deps.clock } : {}),
      ...(deps.onError ? { onError: deps.onError } : {}),
    },
  );
