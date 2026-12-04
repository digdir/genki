import type { RiskClass } from '@genai/contracts';
import type { InMemoryEventLog, InMemoryTaskStore } from './memory.js';

export const retentionClasses = ['transient', 'standard', 'case'] as const;

export type RetentionClass = (typeof retentionClasses)[number];

export const retentionClassDays: Readonly<Record<RetentionClass, number>> = {
  transient: 7,
  standard: 90,
  case: 365,
};

export const minimumRetentionDays: Readonly<Record<RiskClass, number>> = {
  minimal: 0,
  limited: 30,
  high: 183,
};

export interface RetentionPolicy {
  retentionClass: RetentionClass;
  riskClass: RiskClass;
  payloadDays: number;
  envelopeDays: number;
}

export const retentionPolicy = (input: {
  retentionClass: RetentionClass;
  riskClass: RiskClass;
  auditDays: number;
}): RetentionPolicy => {
  const payloadDays = Math.max(
    retentionClassDays[input.retentionClass],
    minimumRetentionDays[input.riskClass],
  );
  return {
    retentionClass: input.retentionClass,
    riskClass: input.riskClass,
    payloadDays,
    envelopeDays: Math.max(input.auditDays, payloadDays),
  };
};

export interface RetentionGroup {
  tenant: string;
  capability: string;
}

export interface RetentionCutoff extends RetentionGroup {
  payloadBefore: Date;
  envelopeBefore: Date;
}

export interface PurgeCount {
  payloads: number;
  envelopes: number;
  /** The tasks whose content or envelope this purge removed. */
  tasks: string[];
  /**
   * Traces in a trace sink that the purge itself marked for deletion, in the same transaction, so
   * a purge never commits without them. Left out by a store that does not mark them.
   */
  traceDeletes?: number;
}

export interface RetentionStore {
  groups(): Promise<RetentionGroup[]>;
  purge(cutoff: RetentionCutoff): Promise<PurgeCount>;
}

export const outsideRunLogPrefix = (tenant: string) => `outside-run:${tenant}:`;

export const outsideRunTask = (tenant: string, at: Date) =>
  `${outsideRunLogPrefix(tenant)}${at.toISOString().slice(0, 10)}`;

export interface OutsideRunCutoff {
  tenant: string;
  before: Date;
}

export interface OutsideRunRetentionStore {
  /** Deletes each outside-run log whose day is before the cutoff's day; returns the days removed. */
  purge(cutoff: OutsideRunCutoff): Promise<number>;
}

export interface ThreadCutoff {
  tenant: string;
  agent: string;
  before: Date;
  /** Called with the ids of the conversations purged, so what belongs to them goes too (#1170). */
  onRemoved?(ids: string[]): Promise<void>;
}

export interface ThreadRetentionStore {
  agents(tenant: string): Promise<string[]>;
  purge(cutoff: ThreadCutoff): Promise<number>;
}

export interface ThreadErasure {
  erase(tenant: string, thread: string): Promise<number>;
}

export interface TaskContentErasure {
  erase(tenant: string, task: string): Promise<void>;
}

export class InMemoryTaskContentErasure implements TaskContentErasure {
  constructor(
    private readonly log: InMemoryEventLog,
    private readonly tasks: InMemoryTaskStore,
  ) {}

  async erase(tenant: string, task: string): Promise<void> {
    if (this.tasks.all().some((t) => t.task.id === task && t.task.tenant === tenant)) {
      this.log.dropPayloads(task);
      this.tasks.dropContent(task, 'erased');
    }
  }
}

export class InMemoryThreadErasure implements ThreadErasure {
  constructor(
    private readonly log: InMemoryEventLog,
    private readonly tasks: InMemoryTaskStore,
  ) {}

  async erase(tenant: string, thread: string): Promise<number> {
    let count = 0;
    for (const { task } of this.tasks.all()) {
      if (task.tenant !== tenant || task.thread !== thread) continue;
      this.log.dropPayloads(task.id);
      this.tasks.dropContent(task.id, 'conversation-deleted');
      count += 1;
    }
    return count;
  }
}

export class InMemoryRetentionStore implements RetentionStore {
  readonly #purged = new Set<string>();

  constructor(
    private readonly log: InMemoryEventLog,
    private readonly tasks: InMemoryTaskStore,
  ) {}

  async groups(): Promise<RetentionGroup[]> {
    const seen = new Map<string, RetentionGroup>();
    for (const { task } of this.tasks.all()) {
      if (!task.endedAt) continue;
      const group = { tenant: task.tenant, capability: task.service.capability.id };
      seen.set(JSON.stringify(group), group);
    }
    return [...seen.values()];
  }

  async purge(cutoff: RetentionCutoff): Promise<PurgeCount> {
    const count: PurgeCount = { payloads: 0, envelopes: 0, tasks: [] };
    for (const { task } of this.tasks.all()) {
      if (
        !task.endedAt ||
        task.tenant !== cutoff.tenant ||
        task.service.capability.id !== cutoff.capability
      )
        continue;
      const ended = new Date(task.endedAt).getTime();
      if (ended < cutoff.envelopeBefore.getTime()) {
        this.log.drop(task.id);
        this.tasks.delete(task.id);
        this.#purged.delete(task.id);
        count.envelopes += 1;
        count.tasks.push(task.id);
      } else if (ended < cutoff.payloadBefore.getTime() && !this.#purged.has(task.id)) {
        this.log.dropPayloads(task.id);
        this.tasks.dropContent(task.id, 'retention');
        this.#purged.add(task.id);
        count.payloads += 1;
        count.tasks.push(task.id);
      }
    }
    return count;
  }
}

export class InMemoryOutsideRunRetention implements OutsideRunRetentionStore {
  constructor(private readonly log: InMemoryEventLog) {}

  async purge(cutoff: OutsideRunCutoff): Promise<number> {
    const prefix = outsideRunLogPrefix(cutoff.tenant);
    const before = outsideRunTask(cutoff.tenant, cutoff.before);
    const expired = this.log.tasks().filter((t) => t.startsWith(prefix) && t < before);
    for (const task of expired) this.log.drop(task);
    return expired.length;
  }
}
