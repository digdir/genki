import { randomUUID } from 'node:crypto';
import type { Principal } from '@genai/contracts';
import { costCapReachedPrefix, type QuotaCheck } from '@genai/kernel';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { actorOf, auditActorOf, type AdminHandler, type AuditEntry } from './admin.js';
import { appendVersion, type ConfigEntryStore } from './config-store.js';
import type { ApiLog } from './failure-log.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { rightRefused, seesUsage, type Right } from './rights.js';

export const serviceCostCapKind = 'service-cost-cap';
export const costCapAction = 'platform.service.cost-cap';
export const costCapRefusedAction = 'platform.service.cost-cap.refused';
export const maxCostCapKr = 1_000_000;

export const monthStartOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();

export const costCapReached = `${costCapReachedPrefix} for this month`;

export const costCapOf = async (entries: ConfigEntryStore, tenant: string, service: string) => {
  const last = (await entries.history(serviceCostCapKind, tenant, service)).at(-1);
  const kr = last && !last.deleted ? (last.spec as { krPerMonth?: unknown }).krPerMonth : undefined;
  return typeof kr === 'number' && kr > 0 ? kr : undefined;
};

export type ServiceSpend = (tenant: string, service: string, since: string) => Promise<number>;

export interface CostCapQuotaDeps {
  entries: ConfigEntryStore;
  spentMicroNok: ServiceSpend;
  audit?: (entry: AuditEntry) => Promise<void>;
  logger?: ApiLog;
  now?: () => Date;
  maxAgeMs?: number;
}

const serviceOfCapability = (capability: string | undefined) => {
  const [tenant, service] = (capability ?? '').split('/');
  return tenant && service ? { tenant, service } : undefined;
};

const auditActor = (principal: Principal | undefined, tenant: string) =>
  !principal
    ? 'platform'
    : principal.tenant === tenant
      ? auditActorOf(principal.actor ?? principal, tenant)
      : `organisation:${principal.tenant}`;

export const serviceCostCapQuota = (
  inner: QuotaCheck | undefined,
  deps: CostCapQuotaDeps,
): QuotaCheck & { forget(tenant: string): void } => {
  const now = deps.now ?? (() => new Date());
  const maxAgeMs = deps.maxAgeMs ?? 15_000;
  const spent = new Map<string, { at: number; since: string; microNok: number }>();
  const spentOf = async (tenant: string, service: string, at: Date) => {
    const key = `${tenant}/${service}`;
    const since = monthStartOf(at);
    const cached = spent.get(key);
    if (cached && cached.since === since && at.getTime() - cached.at < maxAgeMs)
      return cached.microNok;
    const microNok = await deps.spentMicroNok(tenant, service, since);
    spent.set(key, { at: at.getTime(), since, microNok });
    return microNok;
  };
  const capRefusal = async (call: Parameters<QuotaCheck>[0]) => {
    if (!call.run) return undefined;
    const owner = serviceOfCapability(call.capability);
    if (!owner) return undefined;
    const cap = await costCapOf(deps.entries, owner.tenant, owner.service);
    if (cap === undefined) return undefined;
    const at = now();
    const used = await spentOf(owner.tenant, owner.service, at);
    if (used < cap * 1_000_000) return undefined;
    const entry: AuditEntry = {
      task: call.task ?? randomUUID(),
      tenant: owner.tenant,
      action: costCapRefusedAction,
      actor: auditActor(call.principal, owner.tenant),
      at: at.toISOString(),
      outcome: 'rejected',
      target: `service:${owner.tenant}/${owner.service}`,
      reason: `spent ${(used / 1_000_000).toFixed(2)} kr of the cap of ${cap} kr since ${monthStartOf(at).slice(0, 10)}`,
    };
    try {
      await deps.audit?.(entry);
    } catch (error) {
      deps.logger?.('cost cap refusal audit not written', {
        target: entry.target,
        error: String(error),
      });
    }
    return costCapReached;
  };
  const check: QuotaCheck = async (call) => (await capRefusal(call)) ?? (await inner?.(call));
  return Object.assign(check, {
    forget: (tenant: string) => {
      for (const key of spent.keys()) if (key.startsWith(`${tenant}/`)) spent.delete(key);
    },
  });
};

const capInput = (value: unknown): number | null | false => {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const kr = Math.round(value * 100) / 100;
  return kr > 0 && kr <= maxCostCapKr ? kr : false;
};

const problemTypes = {
  400: 'urn:genai:problem:invalid-request',
  401: 'urn:genai:problem:unauthorized',
  403: 'urn:genai:problem:forbidden',
  404: 'urn:genai:problem:not-found',
} as const;

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404,
  title: string,
  errors: { path: string; message: string }[] = [],
) =>
  c.json({ type: problemTypes[status], title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

export const serviceCostCapModule: PlatformModuleFactory = (deps) => {
  const spentMicroNok: ServiceSpend = deps.serviceSpend ?? (async () => 0);
  const now = deps.costCapClock ?? (() => new Date());
  const entries = deps.configEntries;
  const view = async (tenant: string, service: string, spend = true) => {
    const since = monthStartOf(now());
    return {
      krPerMonth: (await costCapOf(entries, tenant, service)) ?? null,
      ...(spend
        ? { spentKr: Math.round((await spentMicroNok(tenant, service, since)) / 10_000) / 100 }
        : {}),
      since,
    };
  };
  const exists = async (tenant: string, service: string) =>
    (await deps.definitions.get('Service', tenant, service)) !== undefined;

  const handlers: Record<string, AdminHandler> = {
    [costCapAction]: async (input, principal) => {
      const tenant = input.tenant;
      const id = String(input.id ?? '');
      const target = `service:${tenant}/${id}`;
      if (
        principal.tenant !== tenant ||
        (principal.kind === 'operator' && principal.actor === undefined)
      )
        return {
          ok: false,
          errors: [{ path: 'principal', message: 'only the owning organisation sets a cap' }],
          target,
        };
      if (!(await exists(tenant, id)))
        return { ok: false, errors: [{ path: 'id', message: 'no such service' }], target };
      const krPerMonth = capInput(input.krPerMonth);
      if (krPerMonth === false)
        return {
          ok: false,
          errors: [
            {
              path: 'krPerMonth',
              message: `krPerMonth is a number of kroner above 0 and at most ${maxCostCapKr}, or null for no cap`,
            },
          ],
          target,
        };
      const before = (await costCapOf(entries, tenant, id)) ?? null;
      await appendVersion(entries, {
        kind: serviceCostCapKind,
        scope: tenant,
        id,
        spec: { krPerMonth },
        deleted: false,
        by: actorOf(principal.actor ?? principal),
        reason: String(input.reason ?? ''),
      });
      return {
        ok: true,
        value: await view(tenant, id, seesUsage(principal, tenant)),
        target,
        audit: { before: { krPerMonth: before }, after: { krPerMonth } },
      };
    },
  };

  return {
    id: 'service-cost-cap',
    handlers,
    mount: (app, mounted) => {
      const entered = async (c: Context, right: Right) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return { response: problem(c, 401, 'Unauthorized') };
        const tenant = c.req.param('tenant') ?? '';
        const result = enterTenant(c, mounted.access, principal, tenant, right);
        return 'response' in result ? result : { principal: result.principal, tenant };
      };

      app.get('/tenants/:tenant/services/:id/cost-cap', async (c) => {
        const guard = await entered(c, 'use-services');
        if ('response' in guard) return guard.response;
        const id = c.req.param('id') ?? '';
        if (!(await exists(guard.tenant, id))) return problem(c, 404, 'Not found');
        return c.json(await view(guard.tenant, id, seesUsage(guard.principal, guard.tenant)));
      });

      app.put('/tenants/:tenant/services/:id/cost-cap', async (c) => {
        const guard = await entered(c, 'manage-services');
        if ('response' in guard) return guard.response;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', [
            { path: 'change-reason', message: reasonTooShort },
          ]);
        const body = (await c.req.json().catch(() => ({}))) as { krPerMonth?: unknown };
        const result = await mounted.admin.perform(guard.principal, costCapAction, {
          tenant: guard.tenant,
          id: c.req.param('id') ?? '',
          krPerMonth: body.krPerMonth,
          reason,
        });
        c.header('genai-task', result.task);
        if (!result.ok) {
          if (result.problem) return rightRefused(c, result.problem);
          const paths = new Set(result.errors.map((e) => e.path));
          if (paths.has('principal')) return problem(c, 403, 'Forbidden', result.errors);
          if (paths.has('id')) return problem(c, 404, 'Not found', result.errors);
          return problem(c, 400, 'Invalid request', result.errors);
        }
        return c.json(result.value as Record<string, unknown>);
      });
    },
  };
};
