import { platformOperator, testRunnerView } from '../test-runner.js';
import { connectorCaller } from '../design-connector/acting.js';
import { withCredentialOrigin, mayInvokeServices } from '../lockdown.js';
import { admitConfined } from '../frontends.js';
import { TenantDirectory } from '../extensions.js';
import { evalSlots } from '../eval-slots.js';
import { inFlight } from '../shutdown.js';
import {
  SlidingWindowLimiter,
  tooManyRequests,
  defaultKeyCallsPerMinute,
  keyRateLimited,
  defaultTenantCallsPerMinute,
} from '../rate-limit.js';
import type { MiddlewareHandler } from 'hono';
import { tenantGate } from '../tenant-gate.js';
import { InMemoryTenantApiKeys } from '../routes/portal-routes.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { UsageParts } from './usage.js';
import type { RuntimeParts } from './runtime.js';
import type { PublishingParts } from './publishing.js';
import type { Principal } from '@genai/contracts';
import { withModelAdmission } from '@genai/composition';
import type { Authenticated } from '@genai/identity';

/** Who is calling, the tenant directory and the limits on callers. */
export const setupCallers = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'platformTenant'> &
    Pick<HostingParts, 'clients' | 'hostnameClaims'> &
    Pick<UsageParts, 'numberSetting'> &
    Pick<RuntimeParts, 'log' | 'mcp' | 'refreshTools'> &
    Pick<PublishingParts, 'definitions'>,
) => {
  const {
    clients,
    definitions,
    hostnameClaims,
    log,
    mcp,
    numberSetting,
    platformTenant,
    refreshTools,
  } = deps;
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
  const apiKeys = input.apiKeys ?? new InMemoryTenantApiKeys();
  return {
    answersInFlight,
    apiKeys,
    callerOf,
    caseSlots,
    directory,
    gate,
    limiter,
    modelsOf,
    principalAuth,
    registered,
    serviceLimitsGate,
    testRunnerOperator,
    testRunnersAllowed,
    toolConnections,
  };
};

export type CallersParts = ReturnType<typeof setupCallers>;

/** The platform runs the writer, the person as actor: a hosted app's login may invoke only its own service. */
export const memoryWriterPrincipal = (person: Principal, tenant: string): Principal => {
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
