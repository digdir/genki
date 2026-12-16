import { isHiddenService } from './internal-services.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Principal } from '@genai/contracts';
import type { DefinitionStore } from '@genai/definitions';
import {
  ALL_GRANT,
  actingForHeader,
  apiKeyDigest,
  boundService,
  channelOf,
  checkClient,
  oidcAudienceOf,
  originAllowed,
  type ClientDefinition,
  type ClientRegistry,
  type GuestAccess,
  type ClientStore,
  type StoredClient,
  environmentNamePattern,
  guestModes,
  loginModeOf,
  openModeRefused,
  usesPlatformLogin,
  type LoginMode,
} from '@genai/identity';
import {
  guestUnfitMessages,
  guestUnfitness,
  guestUnfitVersions,
  loginModeNotOfferedType,
  serviceNotForGuestsType,
} from './app-guests.js';
import type { Context, Env, Hono, MiddlewareHandler, Schema } from 'hono';
import { enterTenant, tenantAccess } from './access.js';
import {
  actorOf,
  AdminRefused,
  refusedBy,
  routeOnly,
  type Admin,
  type AdminHandler,
  type AdminOutcome,
} from './admin.js';
import {
  keyViews,
  overridable,
  type KeyViewContext,
  type TenantApiKeys,
} from './routes/portal-routes.js';
import { isOperator, rightRefused, type Right } from './rights.js';
import type { Webhooks } from './webhooks.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import { defaultReservedDomains, hostnameProblems, type HostingRules } from './hosts.js';
import { hostedServiceProblems } from './interface-catalogue.js';
import type { ApiLog } from './failure-log.js';

export interface ClientListener {
  saved?(client: ClientDefinition, before?: ClientDefinition): void | Promise<void>;
  removed?(client: ClientDefinition): void | Promise<void>;
}

export const notifyingClients = (inner: ClientStore, listener: ClientListener): ClientStore => ({
  list: (tenant) => inner.list(tenant),
  get: (tenant, id) => inner.get(tenant, id),
  save: async (client) => {
    const { tenant, id } = client.definition.metadata;
    const before = await inner.get(tenant, id);
    await inner.save(client);
    await listener.saved?.(client.definition, before?.definition);
  },
  remove: async (tenant, id) => {
    const before = await inner.get(tenant, id);
    const removed = await inner.remove(tenant, id);
    if (removed && before) await listener.removed?.(before.definition);
    return removed;
  },
});

export interface PlatformLoginRegistry {
  clientId: string;
  audience: string;
  /** The hosted Client the BFF is acting for now, if any. */
  current: () => { tenant: string; client: string } | undefined;
}

export const clientRegistry = (
  clients: ClientStore,
  platformLogin?: PlatformLoginRegistry,
  guestsOf?: (definition: ClientDefinition) => GuestAccess | undefined,
): ClientRegistry => ({
  byClientId: async (clientId) => {
    if (platformLogin && clientId === platformLogin.clientId) {
      const acting = platformLogin.current();
      const found = acting && (await clients.get(acting.tenant, acting.client));
      if (!found || !usesPlatformLogin(found.definition)) return undefined;
      const { definition } = found;
      const guests = guestsOf?.(definition);
      return {
        clientId,
        audience: platformLogin.audience,
        tenant: definition.metadata.tenant,
        service: definition.spec.service,
        client: definition.metadata.id,
        hosted: true,
        platformLogin: true,
        ...(guests ? { guests } : {}),
      };
    }
    const found = (await clients.list()).find((c) => c.definition.spec.oidc?.clientId === clientId);
    if (!found) return undefined;
    const { definition } = found;
    return {
      clientId,
      audience: oidcAudienceOf(definition) ?? clientId,
      tenant: definition.metadata.tenant,
      service: definition.spec.service,
      client: definition.metadata.id,
      hosted: definition.spec.hosted === true,
    };
  },
});

/** What a hosted assistant calls; a guest gets no MCP and no REST tools. */
const guestChannels = new Set(['openai', 'conversations', 'feedback', 'facets']);

export type ClaimedOrigin = (tenant: string, client: string, origin: string) => Promise<boolean>;

export const admitConfined = async (
  clients: ClientStore,
  request: Request,
  principal: Principal,
  claimedOrigin?: ClaimedOrigin,
): Promise<boolean> => {
  const confined = principal.confinedTo;
  if (!confined) return true;
  const path = new URL(request.url).pathname;
  if (path === '/me' && request.method === 'GET') return true;
  const channel = channelOf(path);
  if (!channel) return false;
  if (
    principal.kind === 'guest' &&
    (!guestChannels.has(channel) || !confined.client || principal.tenant !== confined.tenant)
  )
    return false;
  if (!confined.client) return true;
  const client = await clients.get(confined.tenant, confined.client);
  if (!client || client.definition.spec.service !== confined.service) return false;
  if (!client.definition.spec.channels.includes(channel)) return false;
  const origin = request.headers.get('origin');
  if (!origin || client.definition.spec.allowedOrigins.includes(origin)) return true;
  return (await claimedOrigin?.(confined.tenant, confined.client, origin)) === true;
};

const grantNames = (grant: string, service: string) =>
  grant === ALL_GRANT || grant === service || grant.startsWith(`${service}__`);

const corsHeaders = (origin: string) => ({
  'access-control-allow-origin': origin,
  'access-control-expose-headers':
    'genai-task, genai-conversation, genai-service-version, genai-environment, genai-model, mcp-session-id',
  vary: 'Origin',
});

export const clientCors =
  (clients: ClientStore): MiddlewareHandler =>
  async (c, next) => {
    const origin = c.req.header('origin');
    if (!origin || !channelOf(c.req.path) || !originAllowed(await clients.list(), origin))
      return next();
    if (c.req.method === 'OPTIONS')
      return c.body(null, 204, {
        ...corsHeaders(origin),
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': `authorization, content-type, accept, mcp-session-id, mcp-protocol-version, genai-version, genai-environment, genai-memory, ${actingForHeader}`,
        'access-control-max-age': '600',
      });
    await next();
    const res = new Response(c.res.body, c.res);
    for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
    c.res = res;
  };

const forTenant = (principal: Principal, tenant: string) =>
  !principal.confinedTo &&
  principal.tenant === tenant &&
  (principal.kind !== 'operator' || principal.actor !== undefined);

const refused = (target: string, message: string): AdminOutcome => ({
  ok: false,
  errors: [{ path: 'principal', message }],
  target,
});

export interface FrontendDeps {
  clients: ClientStore;
  definitions: DefinitionStore;
  reservedClientIds?: string[];
  hosting?: HostingRules;
  locked?: boolean;
  now?: () => Date;
  environments?: (tenant: string, service: string) => Promise<Record<string, { version?: number }>>;
  /** Cuts off the guests a Client's new mode, or its removal, no longer lets in, before the save; the step it returns runs after it. */
  loginChanged?: (
    tenant: string,
    client: string,
    before: LoginMode,
    after: LoginMode | undefined,
  ) => Promise<AfterSave | undefined>;
}

export type AfterSave = () => Promise<void>;

const serviceExists = async (definitions: DefinitionStore, tenant: string, service: string) =>
  Boolean(await definitions.get('Service', tenant, service));

export const saveClient = async (
  deps: FrontendDeps,
  input: unknown,
  by: string,
  beforeSave?: (client: StoredClient) => Promise<AfterSave | undefined>,
): Promise<
  { ok: true; client: StoredClient } | { ok: false; errors: { path: string; message: string }[] }
> => {
  const checked = checkClient(input, await deps.clients.list(), deps.reservedClientIds);
  if (!checked.ok) return checked;
  const { tenant, id } = checked.definition.metadata;
  if (!(await serviceExists(deps.definitions, tenant, checked.definition.spec.service)))
    return {
      ok: false,
      errors: [{ path: 'spec.service', message: `no service ${checked.definition.spec.service}` }],
    };
  if (guestModes.includes(loginModeOf(checked.definition))) {
    const service = checked.definition.spec.service;
    const found = await deps.definitions.get('Service', tenant, service);
    const unfit = [
      ...guestUnfitness(
        found?.definition,
        await isHiddenService(deps.definitions, tenant, service),
      ),
      ...(deps.environments
        ? await guestUnfitVersions(
            deps.definitions,
            tenant,
            service,
            await deps.environments(tenant, service),
          )
        : []),
    ];
    if (unfit.length > 0)
      return {
        ok: false,
        errors: unfit.map(({ message }) => ({ path: 'spec.login.mode', message })),
      };
  }
  if (checked.definition.spec.hosted) {
    const problems = [
      ...hostnameProblems(
        checked.definition,
        await deps.clients.list(tenant),
        deps.hosting ?? { hostnames: new Map(), reservedDomains: defaultReservedDomains },
      ),
      ...(await hostedServiceProblems(deps.definitions, tenant, checked.definition.spec.service)),
    ];
    if (problems.length > 0) return { ok: false, errors: problems };
  }
  const before = await deps.clients.get(tenant, id);
  const client: StoredClient = {
    definition: checked.definition,
    version: (before?.version ?? 0) + 1,
    updatedAt: (deps.now?.() ?? new Date()).toISOString(),
    updatedBy: by,
  };
  const afterSave = await beforeSave?.(client);
  await deps.clients.save(client);
  await afterSave?.();
  return { ok: true, client };
};

export const webhookTestAction = 'platform.clients.webhook-test';

export const hostedAction = 'platform.client.hosted';

const lockdownProblems = (
  definition: { spec?: { hosted?: unknown; oidc?: { clientId?: unknown } } },
  before: ClientDefinition | undefined,
) => {
  const wasHosted = before?.spec.hosted === true;
  return [
    ...((definition.spec?.hosted === true) !== wasHosted
      ? [
          {
            path: 'principal',
            message: 'in lockdown only a platform operator marks a client hosted',
          },
        ]
      : []),
    ...(wasHosted && definition.spec?.oidc?.clientId !== before?.spec.oidc?.clientId
      ? [
          {
            path: 'principal',
            message:
              'in lockdown only a platform operator changes the client id of a hosted client',
          },
        ]
      : []),
  ];
};

/** A save that leaves out `spec.login` keeps the Client's login mode, so editing other fields never drops it. */
const keepLogin = (
  definition: { spec?: Record<string, unknown> },
  before: ClientDefinition | undefined,
) =>
  before?.spec.login && definition.spec && !('login' in definition.spec)
    ? { ...definition, spec: { ...definition.spec, login: before.spec.login } }
    : definition;

export const frontendAdminHandlers = (deps: FrontendDeps): Record<string, AdminHandler> => ({
  [webhookTestAction]: routeOnly,
  'platform.clients.save': async (input, principal) => {
    const definition = (input.definition ?? {}) as {
      metadata?: { tenant?: unknown; id?: unknown };
      spec?: { hosted?: unknown; oidc?: { clientId?: unknown } };
    };
    const target = `client:${input.tenant}/${String(definition.metadata?.id ?? '')}`;
    if (!forTenant(principal, input.tenant))
      return refused(target, 'only the tenant or an operator changes its clients');
    if (definition.metadata?.tenant !== input.tenant)
      return {
        ok: false,
        errors: [{ path: 'metadata.tenant', message: 'the client belongs to another tenant' }],
        target,
      };
    const before = await deps.clients.get(input.tenant, String(definition.metadata?.id ?? ''));
    if (deps.locked && !isOperator(principal)) {
      const problems = lockdownProblems(definition, before?.definition);
      if (problems.length > 0) return { ok: false, errors: problems, target };
    }
    const kept = keepLogin(definition, before?.definition);
    const saved = await saveClient(deps, kept, actorOf(principal), async (next) =>
      before
        ? deps.loginChanged?.(
            input.tenant,
            next.definition.metadata.id,
            loginModeOf(before.definition),
            loginModeOf(next.definition),
          )
        : undefined,
    );
    if (!saved.ok) return { ok: false, errors: saved.errors, target };
    return {
      ok: true,
      value: saved.client,
      target,
      audit: { after: saved.client.definition.spec },
    };
  },
  [hostedAction]: async (input, principal) => {
    const id = String(input.id ?? '');
    const target = `client:${input.tenant}/${id}`;
    if (!isOperator(principal))
      return refused(target, 'only a platform operator marks a client hosted');
    const before = await deps.clients.get(input.tenant, id);
    if (!before) return { ok: false, errors: [{ path: 'id', message: 'no such client' }], target };
    const spec: Record<string, unknown> = { ...before.definition.spec };
    delete spec.hosted;
    delete spec.hostnames;
    const definition = {
      ...before.definition,
      spec:
        input.hosted === true
          ? {
              ...spec,
              hosted: true,
              hostnames: input.hostnames ?? before.definition.spec.hostnames,
            }
          : spec,
    };
    const saved = await saveClient(deps, definition, actorOf(principal));
    if (!saved.ok) return { ok: false, errors: saved.errors, target };
    const { spec: after } = saved.client.definition;
    return {
      ok: true,
      value: saved.client,
      target,
      audit: {
        before: {
          hosted: before.definition.spec.hosted ?? false,
          hostnames: before.definition.spec.hostnames ?? [],
        },
        after: { hosted: after.hosted ?? false, hostnames: after.hostnames ?? [] },
      },
    };
  },
  'platform.clients.remove': async (input, principal) => {
    const id = String(input.id ?? '');
    const target = `client:${input.tenant}/${id}`;
    if (!forTenant(principal, input.tenant))
      return refused(target, 'only the tenant or an operator removes its clients');
    const before = await deps.clients.get(input.tenant, id);
    if (!before) return { ok: false, errors: [{ path: 'id', message: 'no such client' }], target };
    const afterRemove = await deps.loginChanged?.(
      input.tenant,
      id,
      loginModeOf(before.definition),
      undefined,
    );
    const removed = await deps.clients.remove(input.tenant, id);
    await afterRemove?.();
    if (!removed) return { ok: false, errors: [{ path: 'id', message: 'no such client' }], target };
    return { ok: true, value: { id }, target, audit: { after: { removed: true } } };
  },
});

export interface PlatformEndpoints {
  issuer?: string;
  audience?: string;
  altinnResource?: string;
}

export interface FrontendRouteDeps extends FrontendDeps {
  admin: Admin;
  authenticate(request: Request): Promise<Principal | undefined>;
  apiKeys: TenantApiKeys;
  webhooks: Webhooks;
  endpoints?: PlatformEndpoints;
  names?: KeyViewContext['names'];
  lockdown?: KeyViewContext['lockdown'];
  newKey?: () => string;
  newId?: () => string;
  logger?: ApiLog;
}

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404,
  title: string,
  errors: unknown[] = [],
  type = 'about:blank',
) =>
  c.json({ type, title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const channelPaths = {
  mcp: ['POST /api/mcp'],
  openai: [
    'GET /v1/models',
    'GET /v1/sessions',
    'POST /v1/chat/completions',
    'POST /v1/tasks/{task}/cancel',
    'GET /v1/tasks/{task}/stream',
    'GET /v1/tasks/{task}/media/{id}',
  ],
  rest: ['GET /api/tools/openapi.json', 'POST /api/tools/call/{tool}'],
  conversations: [
    'GET /api/conversations',
    'POST /api/conversations',
    'GET /api/projects',
    'POST /api/projects',
    'GET /api/projects/{project}/documents',
    'POST /api/projects/{project}/documents',
    'GET /api/kept-documents',
    'POST /api/kept-documents',
  ],
  feedback: ['POST /api/feedback'],
  facets: [
    'GET /api/facets',
    'GET /api/documents',
    'GET /api/datasets',
    'GET /api/datasets/{id}/documents/{doc}/file',
  ],
};

export const registerFrontendRoutes = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  deps: FrontendRouteDeps,
) => {
  const now = deps.now ?? (() => new Date());
  const newKey = deps.newKey ?? (() => `gp_${randomBytes(24).toString('base64url')}`);
  const newId = deps.newId ?? (() => randomUUID());
  const reasonOf = (c: Context) => changeReasonOf(c)?.trim() ?? '';

  const access = tenantAccess;
  const guard = async (c: Context, right?: Right) => {
    const principal = await deps.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Unauthorized');
    const tenant = c.req.param('tenant') ?? '';
    if (principal.confinedTo) return problem(c, 404, 'Not found');
    const entered = enterTenant(c, access, principal, tenant, right);
    if ('response' in entered) return entered.response;
    return { principal: entered.principal, tenant };
  };

  const auditLoginChange = async (
    c: Context,
    principal: Principal,
    before: StoredClient | undefined,
    after: StoredClient,
  ) => {
    const was = before
      ? { mode: loginModeOf(before.definition), service: before.definition.spec.service }
      : { mode: 'organisation' as const, service: null };
    const now = { mode: loginModeOf(after.definition), service: after.definition.spec.service };
    if (was.mode === now.mode && was.service === now.service) return;
    const { tenant, id } = after.definition.metadata;
    await deps.admin
      .within(
        principal,
        'platform.client.login',
        { tenant, id, reason: reasonOf(c) },
        async () => ({
          value: null,
          target: `client:${tenant}/${id}`,
          audit: { before: was, after: now },
        }),
      )
      .catch((error: unknown) =>
        deps.logger?.('login audit not written', {
          target: `client:${tenant}/${id}`,
          error: String(error),
        }),
      );
  };

  const perform = async (
    c: Context,
    principal: Principal,
    action: string,
    data: Record<string, unknown> & { tenant: string },
  ) => {
    if (!isReasonLongEnough(reasonOf(c)))
      return {
        ok: false as const,
        response: problem(c, 400, 'Invalid request', [
          { path: 'change-reason', message: reasonTooShort },
        ]),
      };
    const result = await deps.admin.perform(principal, action, {
      ...data,
      reason: reasonOf(c),
    });
    c.header('genai-task', result.task);
    if (result.ok) return { ok: true as const, value: result.value };
    if (result.problem) return { ok: false as const, response: rightRefused(c, result.problem) };
    if (result.errors.some((e) => e.message === openModeRefused))
      return {
        ok: false as const,
        response: problem(c, 400, 'Not offered', result.errors, loginModeNotOfferedType),
      };
    if (result.errors.some((e) => guestUnfitMessages.includes(e.message)))
      return {
        ok: false as const,
        response: problem(c, 400, 'Not for guests', result.errors, serviceNotForGuestsType),
      };
    const forbidden = result.errors.some((e) => e.path === 'principal');
    if (!forbidden && result.errors.some((e) => e.path === 'id'))
      return { ok: false as const, response: problem(c, 404, 'Not found', result.errors) };
    return {
      ok: false as const,
      response: problem(
        c,
        forbidden ? 403 : 400,
        forbidden ? 'Forbidden' : 'Invalid request',
        result.errors,
      ),
    };
  };

  const view = async (client: StoredClient) => ({
    ...client,
    deliveries: await deps.webhooks.deliveries(
      client.definition.metadata.tenant,
      client.definition.metadata.id,
    ),
  });

  app.get('/tenants/:tenant/clients', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const service = c.req.query('service');
    const listed = await deps.clients.list(g.tenant);
    const hidden = await Promise.all(
      listed.map((x) =>
        typeof x.definition.spec.service === 'string'
          ? isHiddenService(deps.definitions, g.tenant, x.definition.spec.service)
          : false,
      ),
    );
    const clients = listed
      .filter((_, i) => !hidden[i])
      .filter((x) => !service || x.definition.spec.service === service)
      .sort((a, b) => a.definition.metadata.id.localeCompare(b.definition.metadata.id));
    return c.json({
      clients: await Promise.all(clients.map(view)),
      endpoints: channelPaths,
      oidc: deps.endpoints ?? {},
    });
  });

  app.put('/tenants/:tenant/clients/:id', async (c) => {
    const g = await guard(c, 'manage-services');
    if (g instanceof Response) return g;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const metadata = (body.metadata ?? {}) as Record<string, unknown>;
    const definition = {
      apiVersion: 'genai/v1',
      kind: 'Client',
      ...body,
      metadata: { ...metadata, tenant: g.tenant, id: c.req.param('id') },
    };
    const before = await deps.clients.get(g.tenant, c.req.param('id') ?? '');
    const outcome = await perform(c, g.principal, 'platform.clients.save', {
      tenant: g.tenant,
      definition,
    });
    if (!outcome.ok) return outcome.response;
    const saved = outcome.value as StoredClient;
    await auditLoginChange(c, g.principal, before, saved);
    return c.json(await view(saved));
  });

  app.put('/tenants/:tenant/clients/:id/hosted', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const outcome = await perform(c, g.principal, hostedAction, {
      tenant: g.tenant,
      id: c.req.param('id') ?? '',
      hosted: body.hosted === true,
      ...(body.hostnames === undefined ? {} : { hostnames: body.hostnames }),
    });
    if (!outcome.ok) return outcome.response;
    return c.json(await view(outcome.value as StoredClient));
  });

  app.delete('/tenants/:tenant/clients/:id', async (c) => {
    const g = await guard(c, 'manage-services');
    if (g instanceof Response) return g;
    const outcome = await perform(c, g.principal, 'platform.clients.remove', {
      tenant: g.tenant,
      id: c.req.param('id') ?? '',
    });
    if (!outcome.ok) return outcome.response;
    return c.json(outcome.value);
  });

  app.post('/tenants/:tenant/clients/:id/webhook/test', async (c) => {
    const g = await guard(c, 'manage-services');
    if (g instanceof Response) return g;
    const client = await deps.clients.get(g.tenant, c.req.param('id') ?? '');
    if (!client) return problem(c, 404, 'Not found');
    const reason = reasonOf(c);
    if (!isReasonLongEnough(reason))
      return problem(c, 400, 'Invalid request', [
        { path: 'change-reason', message: reasonTooShort },
      ]);
    try {
      const done = await deps.admin.within(
        g.principal,
        webhookTestAction,
        { tenant: g.tenant, reason, client: client.definition.metadata.id },
        async () => ({
          value: await deps.webhooks.deliver(client, 'ping', { message: 'test' }),
          target: `client:${g.tenant}/${client.definition.metadata.id}`,
        }),
      );
      c.header('genai-task', done.task);
      return c.json(done.value);
    } catch (error) {
      if (error instanceof AdminRefused) return refusedBy(c, error);
      throw error;
    }
  });

  app.get('/tenants/:tenant/services/:service/api-keys', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const service = c.req.param('service');
    const keys = await keyViews(
      (await deps.apiKeys.list(g.tenant)).filter((k) => boundService(k) === service),
      {
        principal: g.principal,
        tenant: g.tenant,
        ...(deps.names ? { names: deps.names } : {}),
        ...(deps.lockdown ? { lockdown: deps.lockdown } : {}),
      },
    );
    return c.json({ keys });
  });

  app.get('/tenants/:tenant/services/:service/shared-with', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const service = c.req.param('service') ?? '';
    const found = await deps.definitions.get('Service', g.tenant, service);
    if (!found || (await isHiddenService(deps.definitions, g.tenant, service)))
      return problem(c, 404, 'Not found');
    const at = now().toISOString();
    const [clients, keys] = await Promise.all([
      deps.clients.list(g.tenant),
      deps.apiKeys.list(g.tenant),
    ]);
    const frontends = clients
      .filter((x) => x.definition.spec.service === service)
      .map((x) => ({
        id: x.definition.metadata.id,
        ...(x.definition.metadata.name ? { name: x.definition.metadata.name } : {}),
        kind: x.definition.spec.kind,
        channels: x.definition.spec.channels,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const apiKeys = keys
      .filter((k) => !k.revokedAt && (!k.expiresAt || k.expiresAt > at))
      .flatMap((k) => {
        const bound = boundService(k);
        const reaches =
          bound === service ||
          (bound === undefined && k.agents.some((a) => grantNames(a, service)));
        return reaches
          ? [
              {
                id: k.id,
                name: k.name,
                ...(k.prefix ? { prefix: k.prefix } : {}),
                bound: bound === service,
                ...(k.clientId ? { client: k.clientId } : {}),
              },
            ]
          : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'nb') || a.id.localeCompare(b.id));
    const availableTo = (found.definition.spec as { availableTo?: unknown }).availableTo;
    const tenants =
      availableTo === '*'
        ? '*'
        : Array.isArray(availableTo)
          ? [...new Set(availableTo.map(String))].filter((t) => t !== g.tenant).sort()
          : [];
    return c.json({ service, frontends, apiKeys, tenants });
  });

  app.post('/tenants/:tenant/services/:service/api-keys', async (c) => {
    const g = await guard(c, 'manage-services');
    if (g instanceof Response) return g;
    const service = c.req.param('service') ?? '';
    if (!(await serviceExists(deps.definitions, g.tenant, service)))
      return problem(c, 404, 'Not found');
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: unknown;
      client?: unknown;
      expiresInDays?: unknown;
      allowedOverrides?: unknown;
      environments?: unknown;
    };
    const environments = body.environments ?? [];
    if (
      !Array.isArray(environments) ||
      environments.length > 8 ||
      !environments.every((e) => typeof e === 'string' && environmentNamePattern.test(e))
    )
      return problem(c, 400, 'Invalid request', [
        { path: 'environments', message: t('services.environmentName') },
      ]);
    const client = typeof body.client === 'string' && body.client ? body.client : undefined;
    if (client) {
      const found = await deps.clients.get(g.tenant, client);
      if (!found || found.definition.spec.service !== service)
        return problem(c, 400, 'Invalid request', [
          { path: 'client', message: `no client ${client} for ${service}` },
        ]);
    }
    const days =
      typeof body.expiresInDays === 'number' && body.expiresInDays > 0
        ? body.expiresInDays
        : undefined;
    const key = newKey();
    const created = now();
    const outcome = await perform(c, g.principal, 'platform.apikeys.create', {
      tenant: g.tenant,
      id: newId(),
      name: typeof body.name === 'string' ? body.name : '',
      service,
      ...(client ? { clientId: client } : {}),
      ...(environments.length ? { environments: [...new Set(environments as string[])] } : {}),
      datasets: [],
      agents: [],
      allowedOverrides: overridable(body.allowedOverrides),
      digest: apiKeyDigest(key),
      prefix: key.slice(0, 7),
      lastFour: key.slice(-4),
      createdAt: created.toISOString(),
      ...(days ? { expiresAt: new Date(created.getTime() + days * 86_400_000).toISOString() } : {}),
    });
    if (!outcome.ok) return outcome.response;
    return c.json({ key, apiKey: outcome.value }, 201);
  });

  app.post('/tenants/:tenant/api-keys/:id/rotate', async (c) => {
    const g = await guard(c, 'manage-services');
    if (g instanceof Response) return g;
    const body = (await c.req.json().catch(() => ({}))) as { allowedOverrides?: unknown };
    const key = newKey();
    const outcome = await perform(c, g.principal, 'platform.apikeys.rotate', {
      tenant: g.tenant,
      id: c.req.param('id') ?? '',
      ...(Array.isArray(body.allowedOverrides)
        ? { allowedOverrides: overridable(body.allowedOverrides) }
        : {}),
      newId: newId(),
      digest: apiKeyDigest(key),
      prefix: key.slice(0, 7),
      lastFour: key.slice(-4),
      createdAt: now().toISOString(),
    });
    if (!outcome.ok) return outcome.response;
    return c.json({ key, apiKey: outcome.value }, 201);
  });
};
