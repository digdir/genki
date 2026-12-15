import { randomBytes } from 'node:crypto';
import { rightsFromEntraGroups } from '@genai/composition';
import type { Principal } from '@genai/contracts';
import {
  altinnDirectory,
  altinnTokens,
  httpAltinnPeople,
  isEntraGroupId,
  isPrivateSigningJwk,
  maskinportenTokens,
  maxServiceEntraGroups,
  peopleFromTestData,
  personKeys,
  personKeySecretsFromEnv,
  type AltinnDirectory,
  type IdentityTestDataInput,
  type OrgPerson,
  withoutTrailingSlashes,
  type PersonKey,
  type ServiceSelection,
} from '@genai/identity';
import type { Context } from 'hono';
import type { JWK } from 'jose';
import { enterTenant } from './access.js';
import { actorOf, type AdminHandler, type AdminOutcome } from './admin.js';
import { mockRightsWanted } from './altinn-pdp.js';
import { isDevMode } from './boot-guard.js';
import { appendVersion, serialized, type ConfigEntryStore } from './config-store.js';
import { changeReasonOf } from './http.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { rightRefused, rightsOf, type Right } from './rights.js';

export const serviceAccessKind = 'service-access';
export const serviceAccessAction = 'platform.service.access';

export interface Member {
  id: string;
  name: string;
}

export interface ServiceAccess {
  id: string;
  mode: 'all' | 'selected';
  members: Member[];
  /** Entra ID group object ids, in lower case, whose members may use the service (ADR 0060). */
  entraGroups: string[];
  by?: string;
  byName?: string;
  at?: string;
  reason?: string;
}

interface Spec {
  members: Member[];
  entraGroups?: string[];
  byName?: string;
}

export const serviceAccessOf = async (
  store: ConfigEntryStore,
  tenant: string,
  service: string,
): Promise<ServiceAccess> => {
  const latest = (await store.history(serviceAccessKind, tenant, service)).at(-1);
  if (!latest || latest.deleted) return { id: service, mode: 'all', members: [], entraGroups: [] };
  const spec = latest.spec as Spec;
  return {
    id: service,
    mode: 'selected',
    members: spec.members,
    entraGroups: spec.entraGroups ?? [],
    by: latest.by,
    ...(spec.byName ? { byName: spec.byName } : {}),
    at: latest.at,
    ...(latest.reason ? { reason: latest.reason } : {}),
  };
};

/** The people and Entra groups a service is limited to, or undefined when everyone with use-services may call it. */
export const serviceSelection =
  (store: ConfigEntryStore) =>
  async (tenant: string, service: string): Promise<ServiceSelection | undefined> => {
    const access = await serviceAccessOf(store, tenant, service);
    return access.mode === 'selected'
      ? { people: access.members.map((m) => m.id), entraGroups: access.entraGroups }
      : undefined;
  };

export type PeopleSource =
  | { kind: 'test-data' | 'altinn'; directory: AltinnDirectory; key: PersonKey }
  | { kind: 'not-configured' | 'entra-groups'; key: PersonKey };

const privateKeyOf = (raw: string): JWK => {
  const key = JSON.parse(raw) as JWK;
  if (!isPrivateSigningJwk(key as Record<string, unknown>))
    throw new Error('the Maskinporten key must be a private JWK in JSON');
  return key;
};

export const minKeySecretLength = 32;

export const altinnPeopleSettings = [
  'ALTINN_PEOPLE_URL',
  'ACCESS_PERSON_KEY_SECRET',
  'ALTINN_SUBSCRIPTION_KEY',
  'MASKINPORTEN_ISSUER',
] as const;

const systemUserDetails = (org: string) => [
  {
    type: 'urn:altinn:systemuser',
    systemuser_org: { authority: 'iso6523-actorid-upis', ID: `0192:${org}` },
  },
];

export const peopleSourceFrom = (
  env: Record<string, string | undefined>,
  testData: IdentityTestDataInput,
  resource: string,
  fetchFn: typeof fetch = fetch,
): PeopleSource => {
  const ring = personKeySecretsFromEnv(env);
  const keyOr = (fallback: string) =>
    ring.secrets.length > 0 ? personKeys(ring.secrets, ring.active) : personKeys(fallback);
  if (!env.ALTINN_PEOPLE_URL) {
    if (!env.ALTINN_PDP_URL && rightsFromEntraGroups(env) && !mockRightsWanted(env))
      return { kind: 'entra-groups', key: keyOr(randomBytes(32).toString('hex')) };
    if (!isDevMode(env))
      return { kind: 'not-configured', key: keyOr(randomBytes(32).toString('hex')) };
    const key = keyOr('local-dev-person-key');
    return {
      kind: 'test-data',
      key,
      directory: altinnDirectory(peopleFromTestData(testData, { resource, key })),
    };
  }
  const clientId =
    env.ALTINN_PEOPLE_MASKINPORTEN_CLIENT_ID ?? env.ALTINN_PDP_MASKINPORTEN_CLIENT_ID;
  const rawKey = env.ALTINN_PEOPLE_MASKINPORTEN_KEY ?? env.ALTINN_PDP_MASKINPORTEN_KEY;
  const missing = [
    ...altinnPeopleSettings.filter(
      (name) =>
        !env[name] &&
        !(name === 'ACCESS_PERSON_KEY_SECRET' && ring.secrets.some((s) => s.version > 1)),
    ),
    ...(clientId ? [] : ['ALTINN_PEOPLE_MASKINPORTEN_CLIENT_ID']),
    ...(rawKey ? [] : ['ALTINN_PEOPLE_MASKINPORTEN_KEY']),
  ];
  if (missing.length > 0)
    throw new Error(`ALTINN_PEOPLE_URL is set, but these are missing: ${missing.join(', ')}`);
  const baseURL = withoutTrailingSlashes(env.ALTINN_PEOPLE_URL as string);
  if (!baseURL.startsWith('https://')) throw new Error('ALTINN_PEOPLE_URL must use HTTPS');
  const short = ring.secrets.find((s) => s.secret.length < minKeySecretLength);
  if (short)
    throw new Error(
      `${short.version === 1 ? 'ACCESS_PERSON_KEY_SECRET' : `ACCESS_PERSON_KEY_SECRET_${short.version}`} must be at least ${minKeySecretLength} characters`,
    );
  const privateKey = privateKeyOf(rawKey as string);
  const perOrg = new Map<string, { token(): Promise<string> }>();
  const tokenFor = (org: string) => {
    let tokens = perOrg.get(org);
    if (!tokens) {
      tokens = altinnTokens({
        baseURL,
        fetch: fetchFn,
        maskinporten: maskinportenTokens({
          issuer: env.MASKINPORTEN_ISSUER as string,
          ...(env.MASKINPORTEN_TOKEN_URL ? { tokenEndpoint: env.MASKINPORTEN_TOKEN_URL } : {}),
          clientId: clientId as string,
          scope:
            env.ALTINN_PEOPLE_MASKINPORTEN_SCOPE ??
            'altinn:accessmanagement/enduser:connections:toothers.read',
          privateKey,
          authorizationDetails: systemUserDetails(org),
          fetch: fetchFn,
        }),
      });
      perOrg.set(org, tokens);
    }
    return tokens.token();
  };
  const key = personKeys(ring.secrets, ring.active);
  return {
    kind: 'altinn',
    key,
    directory: altinnDirectory(
      httpAltinnPeople({
        baseURL,
        resource,
        key,
        fetch: fetchFn,
        headers: async (org) => ({
          authorization: `Bearer ${await tokenFor(org)}`,
          'ocp-apim-subscription-key': env.ALTINN_SUBSCRIPTION_KEY as string,
        }),
      }),
    ),
  };
};

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 503,
  title: string,
  errors: { path: string; message: string }[] = [],
  code?: string,
) =>
  c.json({ type: 'about:blank', title, status, errors, ...(code ? { code } : {}) }, status, {
    'content-type': 'application/problem+json',
  });

const failed = (target: string, path: string, message: string): AdminOutcome => ({
  ok: false,
  errors: [{ path, message }],
  target,
});

/**
 * What is wrong with a group list, or undefined when it is left out or every entry is a group object
 * id. The rejected values are never repeated: a name or an email sent by mistake as a group would
 * otherwise reach the answer and the audit log.
 */
const entraGroupsError = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((g) => typeof g !== 'string'))
    return { path: 'entraGroups', message: 'entraGroups must be a list of group object ids' };
  if (!value.every((g: string) => isEntraGroupId(g.trim())))
    return { path: 'entraGroups', message: 'an Entra group is named by its object id, a GUID' };
  return undefined;
};

const forTenant = (principal: Principal, tenant: string) =>
  principal.tenant === tenant && (principal.kind !== 'operator' || principal.actor !== undefined);

export const staleListMaxHours = 24;

export const createAccessPeopleModule =
  (source: PeopleSource, now: () => number = Date.now): PlatformModuleFactory =>
  (deps) => {
    const entries = deps.configEntries;
    const writes = serialized();
    const directory = 'directory' in source ? source.directory : undefined;

    const peopleOf = async (tenant: string) => {
      if (!directory) return undefined;
      try {
        return await directory.read(tenant);
      } catch {
        return undefined;
      }
    };

    const handlers: Record<string, AdminHandler> = {
      [serviceAccessAction]: (input, principal) =>
        writes(async () => {
          const tenant = String(input.tenant ?? '');
          const id = String(input.id ?? '');
          const target = `service:${tenant}/${id}`;
          if (!forTenant(principal, tenant))
            return failed(target, 'principal', 'only the tenant limits who may use its services');
          if (!(await deps.definitions.get('Service', tenant, id)))
            return failed(target, 'id', `no service ${id}`);
          const mode = input.mode;
          if (mode !== 'all' && mode !== 'selected')
            return failed(target, 'mode', 'mode must be all or selected');
          const before = await serviceAccessOf(entries, tenant, id);
          const wanted = Array.isArray(input.members)
            ? [...new Set(input.members.filter((m): m is string => typeof m === 'string'))]
            : [];
          const groupsError = entraGroupsError(input.entraGroups);
          if (groupsError) return { ok: false, errors: [groupsError], target } as AdminOutcome;
          // Left out, the groups stay as they are, so a client that knows only people keeps them;
          // an explicit [] clears them.
          const groupsIn = (input.entraGroups ?? before.entraGroups) as string[];
          const groups = [...new Set(groupsIn.map((g) => g.trim().toLowerCase()))];
          let members: Member[] = [];
          let entraGroups: string[] = [];
          if (mode === 'selected') {
            if (groups.length > maxServiceEntraGroups)
              return failed(
                target,
                'entraGroups',
                `at most ${maxServiceEntraGroups} Entra groups on one service`,
              );
            if (wanted.length === 0 && groups.length === 0)
              return failed(target, 'members', 'choose at least one person or Entra group');
            entraGroups = groups;
            const known = new Map<string, OrgPerson | Member>(before.members.map((m) => [m.id, m]));
            const view = await peopleOf(tenant);
            const usable =
              view && (!view.stale || now() - Date.parse(view.at) <= staleListMaxHours * 3_600_000);
            for (const person of usable ? view.people : []) {
              known.set(person.id, person);
              for (const former of person.formerIds ?? []) known.set(former, person);
            }
            const unknown = wanted.filter((m) => !known.has(m));
            if (unknown.length > 0)
              return failed(target, 'members', 'only people in the organisation can be chosen');
            const chosen = wanted.map((m) => known.get(m) as OrgPerson | Member);
            members = [...new Map(chosen.map((p) => [p.id, { id: p.id, name: p.name }])).values()];
          }
          const actor = principal.actor ?? principal;
          await appendVersion<Spec>(entries, {
            kind: serviceAccessKind,
            scope: tenant,
            id,
            spec: {
              members,
              ...(entraGroups.length > 0 ? { entraGroups } : {}),
              ...(actor.name ? { byName: actor.name } : {}),
            },
            deleted: mode === 'all',
            by: actorOf(actor),
            reason: String(input.reason ?? ''),
          });
          const ids = (list: Member[]) => list.map((m) => m.id);
          return {
            ok: true,
            value: { id, mode },
            target,
            audit: {
              before: {
                mode: before.mode,
                members: ids(before.members),
                entraGroups: before.entraGroups,
              },
              after: { mode, members: ids(members), entraGroups },
            },
          } as AdminOutcome;
        }),
    };

    return {
      id: 'access-people',
      handlers,
      mount: (app, mounted) => {
        const entered = async (c: Context, right?: Right | 'any') => {
          const principal = await mounted.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, 'Unauthorized') };
          const tenant = c.req.param('tenant') ?? '';
          const result = enterTenant(
            c,
            mounted.access,
            principal,
            tenant,
            right === 'any' ? undefined : right,
          );
          if ('response' in result) return result;
          if (right === 'any' && rightsOf(result.principal, tenant).size === 0)
            return {
              response: problem(
                c,
                403,
                'Du trenger en rettighet i organisasjonen for å se hvem som har tilgang',
                [],
                'no_platform_right',
              ),
            };
          return { principal: result.principal, tenant };
        };

        app.get('/tenants/:tenant/access/people', async (c) => {
          const guard = await entered(c, 'any');
          if ('response' in guard) return guard.response;
          if (source.kind === 'entra-groups')
            return c.json({
              people: [],
              at: new Date(now()).toISOString(),
              stale: false,
              source: source.kind,
            });
          if (!directory)
            return problem(c, 503, 'Altinn is not connected', [], 'altinn_not_configured');
          const view = await peopleOf(guard.tenant);
          if (!view) return problem(c, 503, 'Altinn did not answer', [], 'altinn_unavailable');
          return c.json({
            ...view,
            people: view.people.map((p) => ({ id: p.id, name: p.name, rights: p.rights })),
            source: source.kind,
          });
        });

        app.get('/tenants/:tenant/access/services', async (c) => {
          const guard = await entered(c, 'any');
          if ('response' in guard) return guard.response;
          const limited = (await entries.latest({ kind: serviceAccessKind, scope: guard.tenant }))
            .filter((e) => !e.deleted)
            .map((e) => e.id)
            .sort();
          const view = await peopleOf(guard.tenant);
          const current = new Map<string, string>();
          for (const person of view?.people ?? [])
            for (const former of person.formerIds ?? []) current.set(former, person.id);
          const services = await Promise.all(
            limited.map((id) => serviceAccessOf(entries, guard.tenant, id)),
          );
          return c.json({
            services: services.map((service) => ({
              ...service,
              members: service.members.map((m) => ({ ...m, id: current.get(m.id) ?? m.id })),
            })),
          });
        });

        app.put('/tenants/:tenant/access/services/:service', async (c) => {
          const guard = await entered(c, 'manage-services');
          if ('response' in guard) return guard.response;
          const body = (await c.req.json().catch(() => ({}))) as {
            mode?: unknown;
            members?: unknown;
            entraGroups?: unknown;
          };
          // Checked before the change becomes a task, since the task's input is kept in the audit log.
          const groupsError = entraGroupsError(body.entraGroups);
          if (groupsError) return problem(c, 400, 'Invalid request', [groupsError]);
          const id = c.req.param('service') ?? '';
          const result = await mounted.admin.perform(guard.principal, serviceAccessAction, {
            tenant: guard.tenant,
            id,
            mode: body.mode,
            members: body.members,
            entraGroups: body.entraGroups,
            reason: changeReasonOf(c)?.trim() ?? '',
          });
          c.header('genai-task', result.task);
          if (!result.ok) {
            if (result.problem) return rightRefused(c, result.problem);
            const paths = new Set(result.errors.map((e) => e.path));
            if (paths.has('principal')) return problem(c, 403, 'Forbidden', result.errors);
            if (paths.has('id')) return problem(c, 404, 'Not found', result.errors);
            return problem(c, 400, 'Invalid request', result.errors);
          }
          return c.json(await serviceAccessOf(entries, guard.tenant, id));
        });
      },
    };
  };
