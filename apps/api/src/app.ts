import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { DiscoveryState } from '@genai/composition/discovery-retry';
import { listingErrorKinds, type ListingStatus } from '@genai/port-model';
import type { Principal } from '@genai/contracts';
import type { DefinitionStore, PluginSchemas, SettingsRegistry } from '@genai/definitions';
import { isApiKeyPrincipal, isTestRunnerKey } from '@genai/identity';
import { isPoolExhausted } from '@genai/providers-postgres';
import { tenantAccess, type Access } from './access.js';
import { refuseWritesToArchived } from './archived-services.js';
import { publicSkipped, skippedEntries, type SkippedSource } from './catalog-health.js';
import { requireChangeReason } from './change-reason.js';
import { requireContentReason } from './content-reason.js';
import {
  rememberActorNames,
  showOperatorNamesToOperators,
  type ActorNames,
} from './actor-names.js';
import type { AuditTargetNames } from './audit-target-names.js';
import { createAdmin, type Admin, type AdminOptions, type ModelAdmin } from './admin.js';
import { acceptDecodedIds } from './decoded-ids.js';
import { registerDefinitionRoutes, type DefinitionsApiOptions } from './definitions.js';
import {
  apiNotFoundBody,
  gzipResponses,
  isHeadlessRagApiPath,
  securityHeaders,
} from './hardening.js';
import { localeMiddleware, t } from './i18n/index.js';
import { refuseLockedRoutes, refuseUntrustedEntra } from './lockdown.js';
import { isRecorderSession } from './bff/recorder.js';
import { keepsOwnErrorShape, problemResponses } from './problem-responses.js';
import { problem, type Authenticator } from './http.js';
import { withChangeReasons, withTags, withUndocumentedRoutes } from './openapi-routes.js';
import { registerPlatformRoutes, type PlatformApiOptions } from './platform.js';
import { registerReference } from './reference/index.js';
import { refuseOutsideTestRunnerScope } from './test-runner.js';
import { requestTiming, type RequestTimingOptions } from './request-timing.js';
import type { ServiceDrafts } from './service-drafts.js';
import { kernelTaskReader, type TaskReader } from './timeline.js';
import type { KeptTurnsOf } from './kept-turns.js';
import {
  hidingInternalServices,
  hidingInternalTasks,
  internalServiceViewer,
  refuseHiddenServices,
} from './internal-services.js';

const Health = z
  .object({
    status: z.enum(['ok', 'degraded']).openapi({
      description:
        'Degraded while model discovery has not succeeded or a stored catalog entry is skipped; the API still answers',
    }),
    version: z.string(),
    environment: z.string().optional().openapi({
      description: 'The environment this API runs in, from GENAI_ENV; absent when it is not set',
    }),
    lockdown: z.boolean(),
    builtAt: z.string().optional().openapi({
      description:
        'When the running build was made, as the time of its commit; absent in local builds',
    }),
    modelDiscovery: z
      .object({
        state: z.enum(['ok', 'retrying', 'failed']).openapi({
          description: 'failed once the background retries have run out',
        }),
        attempts: z.number().int(),
        lastError: z.string().optional(),
        since: z.string().optional().openapi({ description: 'When discovery first failed' }),
        connections: z
          .array(
            z.object({
              connection: z.string(),
              source: z.string().openapi({ description: 'The discovery source that lists it' }),
              discovered: z.number().int().openapi({
                description: 'Models served from the last good listing, after the rules',
              }),
              listed: z.number().int().openapi({
                description:
                  'Deployments the stored listing holds, including those kept through the grace period',
              }),
              listedAt: z.string().optional().openapi({
                description: 'When a listing last succeeded, on any replica',
              }),
              lastError: z
                .object({
                  kind: z.enum(listingErrorKinds),
                  at: z.string(),
                })
                .optional()
                .openapi({
                  description:
                    'The last failed listing; it is past when listedAt is later. It never holds a URL or a key',
                }),
            }),
          )
          .optional(),
      })
      .optional()
      .openapi({ description: 'Whether the models listed by the providers have been found' }),
    catalog: z
      .object({
        skipped: z.array(
          z.object({
            kind: z.string(),
            id: z.string().optional().openapi({
              description: "Left out for an organisation's own entry",
            }),
            unused: z.literal(true).optional().openapi({
              description:
                'A model or reranker no published service and no dataset uses; it does not hold back a deploy',
            }),
          }),
        ),
      })
      .optional()
      .openapi({
        description:
          'Stored catalog entries the last catalog rebuild left out, so the platform runs the seed in their place, or has none when there is no seed',
      }),
  })
  .openapi('Health');

export const buildTimeOf = (epochSeconds: string | undefined) => {
  if (!epochSeconds || !/^\d{1,12}$/.test(epochSeconds)) return undefined;
  return new Date(Number(epochSeconds) * 1000).toISOString();
};

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  responses: {
    200: { content: { 'application/json': { schema: Health } }, description: 'Service is up' },
  },
});

type Caller = (request: Request) => Promise<Principal | undefined>;

type Authentication = { auth: Authenticator; caller?: never } | { caller: Caller; auth?: never };

export type PlatformOptions = Authentication & {
  store: DefinitionStore;
  plugins: PluginSchemas;
  settings: SettingsRegistry;
  admin?: Admin;
  access?: Access;
  tasks?: TaskReader;
  /** The runs that read a kept document, whose content others may not read (ADR 0077). */
  keptTurns?: KeptTurnsOf;
  tenantDirectory?: PlatformApiOptions['tenantDirectory'];
  organisationName?: PlatformApiOptions['organisationName'];
  registeredName?: PlatformApiOptions['registeredName'];
  tenantQuota?: PlatformApiOptions['tenantQuota'];
  inbox?: PlatformApiOptions['inbox'];
  tenantGate?: MiddlewareHandler;
  registered?: (tenant: string) => Promise<boolean>;
  lifecycle?: PlatformApiOptions['lifecycle'];
  blockOrigin?: string | undefined;
  flags?: AdminOptions['flags'];
  models?: ModelAdmin;
  drafts?: Pick<ServiceDrafts, 'outdated' | 'followPublish'>;
  environments?: DefinitionsApiOptions['environments'];
  serviceAddress?: DefinitionsApiOptions['serviceAddress'];
  unmaskedInput?: DefinitionsApiOptions['unmaskedInput'];
  themeProblems?: DefinitionsApiOptions['themeProblems'];
  missingFlows?: DefinitionsApiOptions['missingFlows'];
  names?: ActorNames;
  targetNames?: AuditTargetNames;
  now?: () => Date;
  lockdown?: boolean;
  rightsFromEntraGroups?: boolean;
  accessContact?: string;
  loginRefusal?: (request: Request) => Promise<string | undefined>;
  platformClientIds?: readonly string[];
};

const withoutApiKeys = (caller: Caller): Authenticator => ({
  authenticate: async (request) => {
    const principal = await caller(request);
    return principal && (!isApiKeyPrincipal(principal) || isTestRunnerKey(principal))
      ? principal
      : undefined;
  },
});

export interface AppOptions {
  builtAt?: string;
  environment?: string;
  modelDiscovery?: () => DiscoveryState;
  discoveryConnections?: () => ListingStatus[];
  catalogSkipped?: () => readonly SkippedSource[];
  platform?: PlatformOptions;
  requestTiming?: RequestTimingOptions;
}

export const databaseBusyType = 'urn:genai:problem:database-busy';

export const createApp = (version: string, options: AppOptions = {}) => {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (result.success) return;
      return problem(c, 400, 'Invalid request', {
        errors: result.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      });
    },
  });
  app.onError((error, c) => {
    if (isPoolExhausted(error))
      return c.json(
        { type: databaseBusyType, title: t('problems.databaseBusy'), status: 503 },
        503,
        { 'content-type': 'application/problem+json', 'retry-after': '5' },
      );
    if (error instanceof HTTPException) return error.getResponse();
    console.error(error);
    return c.text('Internal Server Error', 500);
  });
  if (options.requestTiming) app.use('*', requestTiming(options.requestTiming));
  acceptDecodedIds(app);

  app.use('*', securityHeaders);
  app.use('*', gzipResponses());
  app.use('*', localeMiddleware);
  app.use('*', problemResponses);
  const lockdown = options.platform?.lockdown ?? false;
  const builtAt = options.builtAt ? { builtAt: options.builtAt } : {};
  app.openapi(healthRoute, (c) => {
    const discovery = options.modelDiscovery?.();
    const skipped = options.catalogSkipped
      ? publicSkipped(skippedEntries(options.catalogSkipped()))
      : undefined;
    const status =
      (discovery && discovery.state !== 'ok') || (skipped?.length ?? 0) > 0
        ? ('degraded' as const)
        : ('ok' as const);
    return c.json(
      {
        status,
        version,
        ...(options.environment ? { environment: options.environment } : {}),
        lockdown,
        ...builtAt,
        ...(discovery
          ? {
              modelDiscovery: {
                ...discovery,
                ...(options.discoveryConnections
                  ? { connections: options.discoveryConnections() }
                  : {}),
              },
            }
          : {}),
        ...(skipped ? { catalog: { skipped } } : {}),
      },
      200,
    );
  });
  app.get('/up', (c) => c.text('ok'));
  app.notFound((c) => {
    if (!isHeadlessRagApiPath(c.req.path)) return problem(c, 404, 'Not found');
    if (keepsOwnErrorShape(c.req.path)) return c.json(apiNotFoundBody, 404);
    return c.json(
      { type: 'about:blank', title: t('problems.status404'), status: 404, ...apiNotFoundBody },
      404,
      { 'content-type': 'application/problem+json' },
    );
  });
  if (options.platform?.tenantGate) {
    app.use('/tenants/:tenant', options.platform.tenantGate);
    app.use('/tenants/:tenant/*', options.platform.tenantGate);
  }

  const given = options.platform;
  const authentication = !given
    ? undefined
    : given.caller
      ? { caller: given.caller, auth: withoutApiKeys(given.caller) }
      : { caller: (r: Request) => given.auth.authenticate(r), auth: given.auth };

  if (authentication) app.use('*', showOperatorNamesToOperators(authentication.auth));
  if (options.platform?.names && authentication)
    app.use('*', rememberActorNames(authentication.auth, options.platform.names));

  if (options.platform && authentication) {
    const { plugins, settings } = options.platform;
    const store = hidingInternalServices(options.platform.store);
    const { caller, auth } = authentication;
    app.use('*', internalServiceViewer(caller));
    if (options.platform.loginRefusal)
      app.use(
        '*',
        refuseUntrustedEntra(
          options.platform.loginRefusal,
          new Set(options.platform.platformClientIds ?? []),
        ),
      );
    app.use('*', refuseLockedRoutes(caller, lockdown ? undefined : isRecorderSession));
    app.use('*', refuseOutsideTestRunnerScope(caller));
    app.use('*', requireChangeReason(caller));
    app.use('/tenants/:tenant/*', refuseHiddenServices(store));
    const admin =
      options.platform.admin ??
      createAdmin({
        store,
        plugins,
        settings,
        ...(options.platform.models ? { models: options.platform.models } : {}),
        ...(options.platform.now ? { now: options.platform.now } : {}),
        ...(options.platform.names ? { names: options.platform.names } : {}),
        ...(options.platform.lifecycle ? { lifecycle: options.platform.lifecycle } : {}),
        ...(options.platform.blockOrigin ? { blockOrigin: options.platform.blockOrigin } : {}),
        ...(options.platform.flags ? { flags: options.platform.flags } : {}),
      });
    const access = options.platform.access ?? tenantAccess;
    app.use('*', requireContentReason(caller, admin));
    if (options.platform.lifecycle)
      app.use(
        '/tenants/:tenant/*',
        refuseWritesToArchived(caller, access, options.platform.lifecycle),
      );
    const reader =
      options.platform.tasks ??
      kernelTaskReader(admin.kernel, {
        kind: 'operator',
        issuer: 'platform',
        subject: 'task-reader',
      });
    const tasks = { ...reader, task: hidingInternalTasks(store, (id) => reader.task(id)) };
    registerDefinitionRoutes(app, {
      store,
      plugins,
      auth,
      admin,
      access,
      ...(options.platform.drafts ? { drafts: options.platform.drafts } : {}),
      ...(options.platform.environments ? { environments: options.platform.environments } : {}),
      ...(options.platform.serviceAddress
        ? { serviceAddress: options.platform.serviceAddress }
        : {}),
      ...(options.platform.unmaskedInput ? { unmaskedInput: options.platform.unmaskedInput } : {}),
      ...(options.platform.themeProblems ? { themeProblems: options.platform.themeProblems } : {}),
      ...(options.platform.missingFlows ? { missingFlows: options.platform.missingFlows } : {}),
      ...(options.platform.names ? { names: options.platform.names } : {}),
      ...(options.platform.registered ? { registered: options.platform.registered } : {}),
    });
    registerPlatformRoutes(app, {
      store,
      settings,
      auth,
      admin,
      access,
      tasks,
      ...(options.platform.keptTurns ? { keptTurns: options.platform.keptTurns } : {}),
      ...(options.platform.models ? { models: options.platform.models } : {}),
      ...(options.platform.tenantDirectory
        ? { tenantDirectory: options.platform.tenantDirectory }
        : {}),
      ...(options.platform.tenantQuota ? { tenantQuota: options.platform.tenantQuota } : {}),
      ...(options.platform.inbox ? { inbox: options.platform.inbox } : {}),
      ...(options.platform.organisationName
        ? { organisationName: options.platform.organisationName }
        : {}),
      ...(options.platform.registeredName
        ? { registeredName: options.platform.registeredName }
        : {}),
      ...(options.platform.lifecycle ? { lifecycle: options.platform.lifecycle } : {}),
      ...(options.platform.names ? { names: options.platform.names } : {}),
      ...(options.platform.targetNames ? { targetNames: options.platform.targetNames } : {}),
      ...(options.platform.drafts ? { drafts: options.platform.drafts } : {}),
      ...(options.platform.now ? { now: options.platform.now } : {}),
      lockdown,
      ...(options.platform.rightsFromEntraGroups ? { rightsFromEntraGroups: true } : {}),
      ...(options.platform.accessContact ? { accessContact: options.platform.accessContact } : {}),
    });
  }

  app.openAPIRegistry.registerPath({
    method: 'get',
    path: '/openapi.json',
    summary: 'This OpenAPI 3.1 document. Open to everyone.',
    responses: {
      200: {
        description: 'The OpenAPI document for every route of the platform',
        content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
      },
    },
  });

  registerReference(app);

  app.get('/openapi.json', (c) =>
    c.json(
      withTags(
        withChangeReasons(
          withUndocumentedRoutes(
            app.getOpenAPI31Document({
              openapi: '3.1.0',
              info: { title: 'GenAI platform API', version },
            }),
            app.routes,
          ),
          app.routes,
        ),
      ),
    ),
  );

  return app;
};
