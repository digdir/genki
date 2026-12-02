import type { Principal } from '@genai/contracts';
import type { ValidationError } from '@genai/definitions';
import type { ClientStore } from '@genai/identity';
import type { HostnameClaimStore } from '@genai/kernel';
import type { Context, Env, Hono, Schema } from 'hono';
import { z } from 'zod';
import { enterTenant } from './access.js';
import { actorOf, AdminRefused, refusedBy, routeOnlyActions } from './admin.js';
import { appendVersion, serialized, VersionConflict, type ConfigEntry } from './config-store.js';
import { serviceAddressAction } from './hostname-claims.js';
import {
  actorNameOf,
  changeReasonOf,
  isReasonLongEnough,
  reasonTooShort,
  problem as sharedProblem,
} from './http.js';
import { isHiddenService } from './internal-services.js';
import type { InboxItem } from './operator-inbox.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';
import { isOperator } from './rights.js';
import { lifecycleOf } from './service-lifecycle.js';

export const serviceRequestKind = 'service-request';

export const serviceRequestActions = {
  address: 'platform.service.address.request',
  share: 'platform.service.share.request',
  decide: 'platform.service.request.decide',
} as const;

export const serviceRequestProblems = {
  pending: 'urn:genai:problem:service-request-pending',
  decided: 'urn:genai:problem:service-request-decided',
  notNeeded: 'urn:genai:problem:address-request-not-needed',
  hasAddress: 'urn:genai:problem:service-has-address',
  alreadyShared: 'urn:genai:problem:service-already-shared',
} as const;

export type ServiceRequestType = 'address' | 'share';
export type Sharing = '*' | string[];

export interface ServiceRequest {
  id: string;
  type: ServiceRequestType;
  service: string;
  state: 'pending' | 'approved' | 'rejected';
  reason: string;
  requestedBy: string;
  requestedByName?: string;
  requestedAt: string;
  availableTo?: Sharing;
  decision?: {
    by: string;
    byName?: string;
    at: string;
    reason: string;
    hostname?: string;
    version?: number;
  };
}

const orgNumber = z.string().regex(/^\d{9}$/);

export const ShareRequestBody = z.strictObject({
  availableTo: z.union([z.literal('*'), z.array(orgNumber).min(1).max(50)]),
});

const StateFilter = z.enum(['pending', 'approved', 'rejected']).optional();
const TypeFilter = z.enum(['address', 'share']).optional();

const liveClaim = (state: string) =>
  state === 'binding' || state === 'active' || state === 'pending-dns';

const hasEffect = (request: ServiceRequest) =>
  request.type === 'address'
    ? request.decision?.hostname !== undefined
    : request.decision?.version !== undefined;

const covers = (current: Sharing | undefined, asked: Sharing) =>
  current === '*' ||
  (asked !== '*' && Array.isArray(current) && asked.every((o) => current.includes(o)));

const merged = (current: Sharing | undefined, asked: Sharing): Sharing =>
  asked === '*' || current === '*'
    ? '*'
    : [...new Set([...(Array.isArray(current) ? current : []), ...asked])].sort();

const sameSharing = (a: Sharing | undefined, b: Sharing | undefined) =>
  JSON.stringify(a === '*' || a === undefined ? a : [...a].sort()) ===
  JSON.stringify(b === '*' || b === undefined ? b : [...b].sort());

type Status = 400 | 401 | 403 | 404 | 409 | 422;

const problem = (
  c: Context,
  status: Status,
  title: string,
  errors: ValidationError[] = [],
  type?: string,
) => sharedProblem(c, status, title, { errors, ...(type ? { type } : {}) });

const invalid = (c: Context, issues: z.core.$ZodIssue[]) =>
  problem(
    c,
    400,
    'Invalid request',
    issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );

export interface ServiceRequestsOptions {
  locked: boolean;
  claims: HostnameClaimStore;
  clients: ClientStore;
  now?: () => Date;
  newId?: () => string;
}

export const createServiceRequestsModule =
  (options: ServiceRequestsOptions): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    const newId = options.newId ?? (() => crypto.randomUUID());
    const store = deps.configEntries;

    const list = async (scope?: string) =>
      (await store.latest({ kind: serviceRequestKind, ...(scope ? { scope } : {}) }))
        .filter((e) => !e.deleted && (scope === undefined || e.scope === scope))
        .map((e) => ({ tenant: e.scope, request: e.spec as ServiceRequest }))
        .sort((a, b) => b.request.requestedAt.localeCompare(a.request.requestedAt));

    const requestsOf = async (tenant: string, service: string, type: ServiceRequestType) =>
      (await list(tenant))
        .map((r) => r.request)
        .filter((r) => r.service === service && r.type === type);

    const sharingOf = async (tenant: string, service: string) =>
      (
        (await deps.definitions.get('Service', tenant, service))?.definition as
          { spec?: { availableTo?: Sharing } } | undefined
      )?.spec?.availableTo;

    const serviceGone = async (tenant: string, service: string) =>
      !(await deps.definitions.get('Service', tenant, service)) ||
      (await isHiddenService(deps.definitions, tenant, service)) ||
      (await lifecycleOf(store, tenant, service)).state === 'archived';

    const hostedClients = async (tenant: string, service: string) =>
      (await options.clients.list(tenant)).filter(
        (c) => c.definition.spec.service === service && c.definition.spec.hosted === true,
      );

    const hasAddress = async (tenant: string, service: string) =>
      (await options.claims.list(tenant)).some(
        (c) => c.service === service && c.assigned && liveClaim(c.state),
      ) ||
      (await hostedClients(tenant, service)).some(
        (c) => (c.definition.spec.hostnames ?? []).length > 0,
      );

    const needsOperator = async (principal: Principal, tenant: string, service: string) =>
      options.locked &&
      !isOperator(principal) &&
      (await hostedClients(tenant, service)).length === 0;

    const inbox = async (): Promise<InboxItem[]> =>
      (await list())
        .filter((r) => r.request.state === 'pending')
        .map(({ tenant, request }) => ({
          type: 'service' as const,
          id: request.id,
          tenant,
          what: request.service,
          from: request.requestedByName ?? request.requestedBy,
          waitingSince: request.requestedAt,
          blocks: false,
          action: {
            method: 'POST' as const,
            path: `/operator/service-requests/${tenant}/${request.id}/approve`,
          },
          detail: {
            kind: request.type === 'address' ? 'service-address' : 'service-share',
            service: request.service,
            reason: request.reason,
            requestedBy: request.requestedBy,
            decline: `/operator/service-requests/${tenant}/${request.id}/decline`,
            ...(request.availableTo ? { availableTo: request.availableTo } : {}),
          },
        }));

    return {
      id: 'service-requests',
      handlers: routeOnlyActions(Object.values(serviceRequestActions)),
      inbox,
      mount: <E extends Env, S extends Schema, B extends string>(
        app: Hono<E, S, B>,
        mounted: MountDeps,
      ) => {
        const writes = serialized();

        const save = (
          tenant: string,
          request: ServiceRequest,
          by: string,
          reason: string,
          ifVersion?: number,
        ) =>
          appendVersion<ServiceRequest>(store, {
            kind: serviceRequestKind,
            scope: tenant,
            id: request.id,
            spec: request,
            deleted: false,
            by,
            reason,
            ...(ifVersion === undefined ? {} : { ifVersion }),
          });

        const reasonOf = (c: Context) => {
          const reason = changeReasonOf(c)?.trim() ?? '';
          return isReasonLongEnough(reason) ? reason : undefined;
        };
        const missingReason = (c: Context) =>
          problem(c, 400, 'Invalid request', [{ path: 'change-reason', message: reasonTooShort }]);

        const recordEffect = async (
          tenant: string,
          request: ServiceRequest,
          by: string,
          reason: string,
        ) => {
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await save(tenant, request, by, reason);
              return;
            } catch (error) {
              if (attempt === 2)
                console.error('service request approved, outcome not saved', {
                  tenant,
                  id: request.id,
                  error: error instanceof Error ? error.message : String(error),
                });
            }
          }
        };

        const audited = async <T>(
          c: Context,
          principal: Principal,
          action: string,
          data: { tenant: string; reason: string; [key: string]: unknown },
          work: () => Promise<{ value: T; target: string }>,
        ): Promise<{ value: T } | { response: Response }> => {
          try {
            const done = await mounted.admin.within(principal, action, data, work);
            c.header('genai-task', done.task);
            return { value: done.value };
          } catch (error) {
            if (error instanceof AdminRefused) return { response: refusedBy(c, error) };
            throw error;
          }
        };

        const owner = async (c: Context, right?: 'manage-services') => {
          const principal = await mounted.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, 'Not authenticated') };
          if (principal.confinedTo) return { response: problem(c, 404, 'Not found') };
          const tenant = c.req.param('tenant') ?? '';
          const entered = enterTenant(c, mounted.access, principal, tenant, right);
          if ('response' in entered) return { response: entered.response };
          const service = c.req.param('service') ?? '';
          if (await serviceGone(tenant, service)) return { response: problem(c, 404, 'Not found') };
          return { principal: entered.principal, tenant, service };
        };

        const ask = async (
          c: Context,
          who: { principal: Principal; tenant: string; service: string },
          reason: string,
          type: ServiceRequestType,
          availableTo?: Sharing,
        ): Promise<{ response: Response } | { value: ServiceRequest; existing: boolean }> => {
          const { principal, tenant, service } = who;
          const waiting = (await requestsOf(tenant, service, type)).find(
            (r) => r.state === 'pending',
          );
          if (waiting) {
            if (type === 'address' || sameSharing(waiting.availableTo, availableTo))
              return { value: waiting, existing: true };
            return {
              response: problem(
                c,
                409,
                'Conflict',
                [{ path: 'state', message: 'a request is already waiting for a decision' }],
                serviceRequestProblems.pending,
              ),
            };
          }
          const actor = principal.actor ?? principal;
          const name = actorNameOf(c) ?? actor.name;
          const request: ServiceRequest = {
            id: newId(),
            type,
            service,
            state: 'pending',
            reason,
            requestedBy: actorOf(actor),
            ...(name ? { requestedByName: name } : {}),
            requestedAt: now().toISOString(),
            ...(availableTo ? { availableTo } : {}),
          };
          const done = await audited(
            c,
            principal,
            serviceRequestActions[type],
            { tenant, reason, service, ...(availableTo ? { availableTo } : {}) },
            async () => {
              await save(tenant, request, request.requestedBy, reason);
              return { value: request, target: `service:${tenant}/${service}` };
            },
          );
          return 'response' in done ? done : { value: done.value, existing: false };
        };

        app.get('/tenants/:tenant/services/:service/address-requests', async (c) => {
          const who = await owner(c);
          if ('response' in who) return who.response;
          return c.json({
            operatorOnly: await needsOperator(who.principal, who.tenant, who.service),
            data: await requestsOf(who.tenant, who.service, 'address'),
          });
        });

        app.post('/tenants/:tenant/services/:service/address-requests', async (c) => {
          const who = await owner(c, 'manage-services');
          if ('response' in who) return who.response;
          const reason = reasonOf(c);
          if (!reason) return missingReason(c);
          const hasOne = () =>
            problem(
              c,
              409,
              'Conflict',
              [{ path: 'service', message: 'has_address: the service has an address already' }],
              serviceRequestProblems.hasAddress,
            );
          if (!(await needsOperator(who.principal, who.tenant, who.service)))
            return problem(
              c,
              409,
              'Conflict',
              [{ path: 'service', message: 'give the address directly instead' }],
              serviceRequestProblems.notNeeded,
            );
          const result = await writes(async () => {
            if (await hasAddress(who.tenant, who.service)) return { response: hasOne() };
            return ask(c, who, reason, 'address');
          });
          if ('response' in result) return result.response;
          return c.json(result.value, result.existing ? 200 : 201);
        });

        app.get('/tenants/:tenant/services/:service/share-requests', async (c) => {
          const who = await owner(c);
          if ('response' in who) return who.response;
          return c.json({
            availableTo: (await sharingOf(who.tenant, who.service)) ?? null,
            data: await requestsOf(who.tenant, who.service, 'share'),
          });
        });

        app.post('/tenants/:tenant/services/:service/share-requests', async (c) => {
          const who = await owner(c, 'manage-services');
          if ('response' in who) return who.response;
          const reason = reasonOf(c);
          if (!reason) return missingReason(c);
          const parsed = ShareRequestBody.safeParse(await c.req.json().catch(() => undefined));
          if (!parsed.success) return invalid(c, parsed.error.issues);
          const asked = parsed.data.availableTo;
          if (asked !== '*' && asked.includes(who.tenant))
            return problem(c, 400, 'Invalid request', [
              { path: 'availableTo', message: 'the organisation has its own services already' },
            ]);
          const result = await writes(async () => {
            if (covers(await sharingOf(who.tenant, who.service), asked))
              return {
                response: problem(
                  c,
                  409,
                  'Conflict',
                  [{ path: 'availableTo', message: 'the service is shared so already' }],
                  serviceRequestProblems.alreadyShared,
                ),
              };
            return ask(c, who, reason, 'share', asked === '*' ? '*' : [...new Set(asked)].sort());
          });
          if ('response' in result) return result.response;
          return c.json(result.value, result.existing ? 200 : 201);
        });

        const operator = async (c: Context) => {
          const principal = await mounted.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, 'Not authenticated') };
          if (principal.kind !== 'operator') return { response: problem(c, 403, 'Forbidden') };
          return { principal };
        };

        app.get('/operator/service-requests', async (c) => {
          const guard = await operator(c);
          if ('response' in guard) return guard.response;
          const state = StateFilter.safeParse(c.req.query('state'));
          if (!state.success) return invalid(c, state.error.issues);
          const type = TypeFilter.safeParse(c.req.query('type'));
          if (!type.success) return invalid(c, type.error.issues);
          const names = await mounted.admin.tenantNames();
          return c.json({
            data: (await list())
              .filter(
                (r) =>
                  (!state.data || r.request.state === state.data) &&
                  (!type.data || r.request.type === type.data),
              )
              .map(({ tenant, request }) => ({
                ...request,
                tenant,
                tenantName: names.get(tenant) ?? tenant,
              })),
          });
        });

        const carryOut = async (
          principal: Principal,
          tenant: string,
          request: ServiceRequest,
          reason: string,
        ) => {
          if (request.type === 'address') {
            const given = await mounted.admin.perform<{ hostname: string }>(
              { ...principal, tenant, actor: principal },
              serviceAddressAction,
              { tenant, service: request.service, reason },
            );
            if (!given.ok) throw new AdminRefused(given.errors, given.task);
            return { hostname: given.value.hostname };
          }
          const asked = request.availableTo ?? '*';
          const shared = await mounted.admin.perform<{ version: number }>(
            { ...principal, tenant: deps.platformTenant },
            'platform.service.share',
            {
              tenant: deps.platformTenant,
              serviceTenant: tenant,
              service: request.service,
              availableTo: merged(await sharingOf(tenant, request.service), asked),
              reason,
            },
          );
          if (!shared.ok) throw new AdminRefused(shared.errors, shared.task);
          return { version: shared.value.version };
        };

        const decide =
          (outcome: 'approved' | 'rejected') =>
          async (c: Context): Promise<Response> => {
            const guard = await operator(c);
            if ('response' in guard) return guard.response;
            const principal = guard.principal;
            const reason = reasonOf(c);
            if (!reason) return missingReason(c);
            const tenant = c.req.param('tenant') ?? '';
            const id = c.req.param('id') ?? '';
            const alreadyDecided = (state: string) => ({
              response: problem(
                c,
                409,
                'Conflict',
                [{ path: 'state', message: `the request is already ${state}` }],
                serviceRequestProblems.decided,
              ),
            });
            const result = await writes(async () => {
              const found = (await store.history(serviceRequestKind, tenant, id)).at(-1) as
                ConfigEntry<ServiceRequest> | undefined;
              if (!found || found.deleted) return { response: problem(c, 404, 'Not found') };
              const unfinished =
                outcome === 'approved' && found.spec.state === 'approved' && !hasEffect(found.spec);
              if (found.spec.state !== 'pending' && !unfinished)
                return alreadyDecided(found.spec.state);
              const asked: ServiceRequest = { ...found.spec, state: 'pending' };
              delete asked.decision;
              const request = asked;
              if (outcome === 'approved' && (await serviceGone(tenant, request.service)))
                return {
                  response: problem(c, 422, 'The change is invalid', [
                    { path: 'service', message: 'the service is gone' },
                  ]),
                };
              const name = actorNameOf(c) ?? principal.name;
              const by = actorOf(principal);
              const decision = {
                by,
                ...(name ? { byName: name } : {}),
                at: now().toISOString(),
                reason,
              };
              let claimed: ConfigEntry<ServiceRequest>;
              try {
                claimed = await save(
                  tenant,
                  { ...asked, state: outcome, decision },
                  by,
                  reason,
                  found.version,
                );
              } catch (error) {
                if (error instanceof VersionConflict) return alreadyDecided('decided');
                throw error;
              }
              let effected = false;
              const reopen = () =>
                unfinished || effected
                  ? Promise.resolve()
                  : save(tenant, asked, by, reason, claimed.version).then(() => undefined);
              let decided: { value: ServiceRequest } | { response: Response };
              try {
                decided = await audited(
                  c,
                  { ...principal, tenant, actor: principal },
                  serviceRequestActions.decide,
                  { tenant, reason, id, service: request.service, type: request.type, outcome },
                  async () => {
                    const done =
                      outcome === 'approved'
                        ? await carryOut(principal, tenant, request, reason)
                        : {};
                    effected = true;
                    const value: ServiceRequest = {
                      ...asked,
                      state: outcome,
                      decision: { ...decision, ...done },
                    };
                    return { value, target: `service:${tenant}/${request.service}` };
                  },
                );
              } catch (error) {
                await reopen().catch(() => undefined);
                throw error;
              }
              if ('response' in decided) {
                await reopen();
                return decided;
              }
              if (hasEffect(decided.value)) await recordEffect(tenant, decided.value, by, reason);
              return decided;
            });
            if ('response' in result) return result.response;
            return c.json(result.value, 200);
          };

        app.post('/operator/service-requests/:tenant/:id/approve', decide('approved'));
        app.post('/operator/service-requests/:tenant/:id/decline', decide('rejected'));
      },
    };
  };
