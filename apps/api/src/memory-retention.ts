import type { UserMemoryStore } from '@genai/conversations';
import { schedule, type Clock, type ScheduledJob } from '@genai/jobs';
import type { MemorySetting } from './memory-routes.js';

const dayMs = 24 * 60 * 60 * 1000;

export interface MemoryRetentionDeps {
  store: UserMemoryStore;
  settingOf(tenant: string, service: string): Promise<MemorySetting | undefined>;
  now?: () => number;
}

export interface MemorySweep {
  expired: number;
  cleared: number;
}

/** Learnt memories unused past the service's retention go; every row of a service with memory off goes. */
export const sweepMemory = async (deps: MemoryRetentionDeps): Promise<MemorySweep> => {
  const now = deps.now?.() ?? Date.now();
  const sweep: MemorySweep = { expired: 0, cleared: 0 };
  for (const { tenant, service } of await deps.store.services()) {
    let setting: MemorySetting | undefined;
    try {
      setting = await deps.settingOf(tenant, service);
    } catch {
      continue;
    }
    if (!setting) sweep.cleared += await deps.store.clearService(tenant, service);
    else
      sweep.expired += await deps.store.expire(
        tenant,
        service,
        now - setting.retentionDays * dayMs,
      );
  }
  return sweep;
};

export const scheduleMemoryRetention = (
  deps: MemoryRetentionDeps & {
    cron?: string;
    clock?: Clock;
    onRun?: (sweep: MemorySweep) => void;
    onError?: (error: unknown) => void;
  },
): ScheduledJob =>
  schedule(
    deps.cron ?? '41 3 * * *',
    async () => {
      deps.onRun?.(await sweepMemory(deps));
    },
    {
      timeZone: 'Europe/Oslo',
      ...(deps.clock ? { clock: deps.clock } : {}),
      ...(deps.onError ? { onError: deps.onError } : {}),
    },
  );
