import { originOf } from '../draft-runner.js';
import {
  type Task,
  type Usage,
  type Event,
  unitPricesFor,
  isPerThousandPrice,
  type ModelPrices,
  pricedUsage,
} from '@genai/contracts';
import { tallyOf } from '../routes/portal-routes.js';
import { quotaSettingKey, defaultMonthlyTokens } from '../playground.js';
import {
  InMemoryAppGuests,
  GuestRunSlots,
  type GuestRunRef,
  guestOfTask,
  addGuestCost,
  guestQuota,
  guestRunEnded,
} from '../app-guests.js';
import { guestModes, loginModeOf } from '@genai/identity';
import {
  InMemoryResearchSpend,
  modeServiceOf,
  researchPersonOfTask,
  modeSpendKey,
  researchMonth,
} from '../research-turns.js';
import { serviceCostCapQuota } from '../service-cost-cap.js';
import { gateQuota } from '@genai/jobs';
import type { EventLog } from '@genai/kernel';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';

/** Token quotas, spend, guest limits and the usage log. */
export const setupUsage = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'prices' | 'settings' | 'taskStore'> &
    Pick<HostingParts, 'clients' | 'taskIndex' | 'tracker'>,
) => {
  const { clients, configEntries, prices, settings, taskIndex, taskStore, tracker } = deps;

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
  return {
    appGuests,
    costCapQuota,
    guestLimitOf,
    guestSlots,
    numberSetting,
    quota,
    researchSpend,
    serviceSpend,
    usageLog,
  };
};

export type UsageParts = ReturnType<typeof setupUsage>;
