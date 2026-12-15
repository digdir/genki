import type { Principal } from '@genai/contracts';
import type { DefinitionStore } from '@genai/definitions';
import { environmentNamePattern, type ClientStore } from '@genai/identity';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { actorOf, type AdminHandler, type AdminOutcome } from './admin.js';
import { actorNames } from './actor-names.js';
import { guestUnfitVersions, letsGuestsIn } from './app-guests.js';
import { appendVersion, serialized, type ConfigEntryStore } from './config-store.js';
import { serviceLock } from './service-lock.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { rightRefused, type Right } from './rights.js';

export const serviceEnvironmentsKind = 'service-environments';
export const productionEnvironment = 'prod';
export const environmentHeader = 'genai-environment';
export const maxEnvironments = 5;
export const maxEnvironmentDescription = 200;

export interface EnvironmentPointer {
  version?: number;
  previousVersion?: number;
  description?: string;
}

export type EnvironmentPointers = Record<string, EnvironmentPointer>;

export interface EnvironmentView {
  name: string;
  version: number | null;
  followsPublishes: boolean;
  previousVersion: number | null;
  description?: string;
}

export const environmentActions = [
  'added',
  'removed',
  'promoted',
  'rolled-back',
  'described',
] as const;
export type EnvironmentAction = (typeof environmentActions)[number];

export interface BlockChange {
  publisher: string;
  id: string;
  version: number;
  previousVersion: number;
}

export interface EnvironmentChange {
  action: EnvironmentAction;
  environment: string;
  from?: string;
  block?: BlockChange;
}

export interface EnvironmentEvent {
  environment: string;
  action: EnvironmentAction | 'changed';
  version: number | null;
  previousVersion: number | null;
  from?: string;
  block?: BlockChange;
  at: string;
  by: string;
  reason: string;
}

export type EnvironmentChoice =
  | { ok: true; name?: string; version?: number }
  | {
      ok: false;
      code: 'invalid_environment' | 'environment_not_authorized' | 'environment_not_found';
      message: string;
    };

export const isEnvironmentName = (value: unknown): value is string =>
  typeof value === 'string' && environmentNamePattern.test(value);

const unconfigured = (): EnvironmentPointers => ({ [productionEnvironment]: {} });

export const pointerOf = (pointers: EnvironmentPointers, name: unknown) =>
  isEnvironmentName(name) && Object.hasOwn(pointers, name) ? pointers[name] : undefined;

export const environmentsOf = async (
  store: ConfigEntryStore,
  tenant: string,
  service: string,
): Promise<EnvironmentPointers> => {
  const latest = (await store.history(serviceEnvironmentsKind, tenant, service)).at(-1);
  const saved = (latest?.spec as { environments?: unknown } | undefined)?.environments;
  if (!latest || latest.deleted || typeof saved !== 'object' || saved === null)
    return unconfigured();
  return {
    ...unconfigured(),
    ...Object.fromEntries(
      Object.entries(structuredClone(saved) as EnvironmentPointers).filter(([name]) =>
        isEnvironmentName(name),
      ),
    ),
  };
};

export const productionVersion = async (store: ConfigEntryStore, tenant: string, service: string) =>
  pointerOf(await environmentsOf(store, tenant, service), productionEnvironment)?.version;

export const allowedEnvironments = async (
  principal: Principal,
  clients: ClientStore,
): Promise<string[] | undefined> => {
  const confined = principal.confinedTo;
  if (!confined) return undefined;
  if (principal.kind === 'guest') return [productionEnvironment];
  const own = confined.environments?.length ? confined.environments : undefined;
  const client = confined.client ? await clients.get(confined.tenant, confined.client) : undefined;
  const named = client?.definition.spec.environments?.length
    ? client.definition.spec.environments
    : undefined;
  if (own && named) return own.filter((e) => named.includes(e));
  return own ?? named;
};

export const chooseEnvironment = async (
  store: ConfigEntryStore,
  service: { tenant: string; id: string },
  requested: string | undefined,
  allowed?: string[],
  pin?: { version: number; latest: number },
): Promise<EnvironmentChoice> => {
  const asked = requested?.trim() || undefined;
  if (asked !== undefined && !isEnvironmentName(asked))
    return { ok: false, code: 'invalid_environment', message: t('services.environmentInvalid') };
  const name =
    asked ??
    (!allowed || allowed.includes(productionEnvironment)
      ? productionEnvironment
      : (allowed[0] ?? productionEnvironment));
  if (allowed && !allowed.includes(name))
    return {
      ok: false,
      code: 'environment_not_authorized',
      message: t('services.environmentNotAllowed', { environment: name }),
    };
  const pointers = await environmentsOf(store, service.tenant, service.id);
  const pointer = pointerOf(pointers, name);
  if (!pointer)
    return {
      ok: false,
      code: 'environment_not_found',
      message: t('services.environmentMissing', { service: service.id, environment: name }),
    };
  if (!pin)
    return {
      ok: true,
      name,
      ...(pointer.version === undefined ? {} : { version: pointer.version }),
    };
  const runs = (environment: string) =>
    (pointerOf(pointers, environment)?.version ?? pin.latest) === pin.version;
  const candidates = [name, productionEnvironment, ...Object.keys(pointers)].filter(
    (e) => pointerOf(pointers, e) && (!allowed || allowed.includes(e)),
  );
  const ran = candidates.find(runs);
  if (allowed && !ran)
    return {
      ok: false,
      code: 'environment_not_authorized',
      message: t('services.environmentPinNotAllowed', { version: pin.version }),
    };
  return { ok: true, ...(ran ? { name: ran } : {}) };
};

const savedPointers = (spec: unknown, deleted: boolean): EnvironmentPointers => {
  const saved = (spec as { environments?: unknown } | undefined)?.environments;
  if (deleted || typeof saved !== 'object' || saved === null) return unconfigured();
  return {
    ...unconfigured(),
    ...Object.fromEntries(
      Object.entries(saved as EnvironmentPointers).filter(([name]) => isEnvironmentName(name)),
    ),
  };
};

const isBlockChange = (value: unknown): value is BlockChange => {
  const block = value as Partial<BlockChange> | undefined;
  return (
    typeof block?.publisher === 'string' &&
    typeof block.id === 'string' &&
    Number.isInteger(block.version) &&
    Number.isInteger(block.previousVersion)
  );
};

const recordedChange = (spec: unknown): EnvironmentChange | undefined => {
  const change = (spec as { change?: Partial<EnvironmentChange> } | undefined)?.change;
  return change &&
    environmentActions.includes(change.action as EnvironmentAction) &&
    isEnvironmentName(change.environment)
    ? (change as EnvironmentChange)
    : undefined;
};

export const environmentEvents = (
  history: { spec: unknown; deleted: boolean; at: string; by: string; reason: string }[],
): EnvironmentEvent[] => {
  const events: EnvironmentEvent[] = [];
  let before = unconfigured();
  for (const entry of history) {
    const after = savedPointers(entry.spec, entry.deleted);
    const stamp = { at: entry.at, by: entry.by, reason: entry.reason };
    const change = recordedChange(entry.spec);
    const event = (
      environment: string,
      action: EnvironmentEvent['action'],
      from?: string,
      block?: BlockChange,
    ): EnvironmentEvent => {
      const pointer = pointerOf(after, environment);
      return {
        environment,
        action,
        version: action === 'removed' ? null : (pointer?.version ?? null),
        previousVersion:
          action === 'removed'
            ? (pointerOf(before, environment)?.version ?? null)
            : (pointer?.previousVersion ?? null),
        ...(from ? { from } : {}),
        ...(block ? { block } : {}),
        ...stamp,
      };
    };
    if (change) {
      const block = isBlockChange(change.block) ? change.block : undefined;
      events.push(event(change.environment, change.action, change.from, block));
      if (block)
        for (const name of Object.keys(after)) {
          const was = pointerOf(before, name);
          if (name !== change.environment && was && was.version !== after[name]?.version)
            events.push(event(name, 'changed'));
        }
    } else
      for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const was = pointerOf(before, name);
        const now = pointerOf(after, name);
        if (!was && now) events.push(event(name, 'added'));
        else if (was && !now) events.push(event(name, 'removed'));
        else if (
          was?.version !== undefined &&
          now?.version !== undefined &&
          was.version !== now.version
        )
          events.push(event(name, 'changed'));
      }
    before = after;
  }
  return events.reverse();
};

export const environmentViews = (
  pointers: EnvironmentPointers,
  latestVersion: number | undefined,
): EnvironmentView[] =>
  Object.entries(pointers)
    .sort(([a], [b]) =>
      a === productionEnvironment ? -1 : b === productionEnvironment ? 1 : a.localeCompare(b),
    )
    .map(([name, pointer]) => ({
      name,
      version: pointer.version ?? latestVersion ?? null,
      followsPublishes: pointer.version === undefined,
      previousVersion: pointer.previousVersion ?? null,
      ...(pointer.description ? { description: pointer.description } : {}),
    }));

const descriptionOf = (value: unknown): string | undefined | false => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length > maxEnvironmentDescription) return false;
  return trimmed || undefined;
};

const failed = (
  target: string,
  path: string,
  message: string,
  conflict?: boolean,
): AdminOutcome => ({
  ok: false,
  errors: [{ path, message }],
  target,
  ...(conflict ? { conflict: true as const } : {}),
});

const forTenant = (principal: Principal, tenant: string) =>
  principal.tenant === tenant && (principal.kind !== 'operator' || principal.actor !== undefined);

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409,
  title: string,
  errors: { path: string; message: string }[] = [],
) =>
  c.json({ type: 'about:blank', title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const latestVersionOf = async (definitions: DefinitionStore, tenant: string, service: string) =>
  (await definitions.get('Service', tenant, service))?.version;

const publishedVersion = async (
  definitions: DefinitionStore,
  tenant: string,
  service: string,
  version: number,
) => (await definitions.get('Service', tenant, service, version))?.version === version;

const writesByStore = new WeakMap<ConfigEntryStore, ReturnType<typeof serialized>>();

export const environmentWrites = (entries: ConfigEntryStore) => {
  const known = writesByStore.get(entries);
  if (known) return known;
  const made = serialized();
  writesByStore.set(entries, made);
  return made;
};

export const serviceEnvironmentsModule: PlatformModuleFactory = (deps) => {
  const entries = deps.configEntries;
  const writes = environmentWrites(entries);
  const lock = serviceLock(entries);

  const change = (
    kind: EnvironmentAction,
    action: (input: {
      tenant: string;
      id: string;
      target: string;
      latest: number;
      before: EnvironmentPointers;
      input: Record<string, unknown>;
    }) => Promise<EnvironmentPointers | AdminOutcome>,
  ): AdminHandler => {
    return async (input, principal) => {
      let movedProd = false;
      const outcome = await writes(() =>
        lock(input.tenant, String(input.id ?? ''), async () => {
          const { tenant, reason } = input;
          const id = String(input.id ?? '');
          const target = `service:${tenant}/${id}`;
          if (!forTenant(principal, tenant))
            return failed(target, 'principal', t('catalogErrors.onlyTenantChangesEnvironments'));
          const latest = await latestVersionOf(deps.definitions, tenant, id);
          if (latest === undefined)
            return failed(target, 'id', t('services.environmentNotPublished'));
          const before = await environmentsOf(entries, tenant, id);
          const after = await action({ tenant, id, target, latest, before, input });
          if ('ok' in after) return after as AdminOutcome;
          if (
            (kind === 'promoted' || kind === 'rolled-back') &&
            deps.clients &&
            (await letsGuestsIn(deps.clients, tenant, id))
          ) {
            const unfit = await guestUnfitVersions(deps.definitions, tenant, id, after);
            if (unfit.length > 0) return { ok: false, errors: unfit, target } as AdminOutcome;
          }
          const onlyProd =
            Object.keys(after).length === 1 &&
            pointerOf(after, productionEnvironment)?.version === undefined;
          await appendVersion(entries, {
            kind: serviceEnvironmentsKind,
            scope: tenant,
            id,
            spec: {
              environments: after,
              change: {
                action: kind,
                environment: String(input.environment ?? ''),
                ...(kind === 'promoted'
                  ? { from: input.from === undefined ? 'test' : String(input.from) }
                  : {}),
              },
            },
            deleted: onlyProd,
            by: actorOf(principal.actor ?? principal),
            reason,
          });
          movedProd =
            (pointerOf(after, productionEnvironment)?.version ?? latest) !==
            (pointerOf(before, productionEnvironment)?.version ?? latest);
          return {
            ok: true,
            value: { environments: environmentViews(after, latest), latestVersion: latest },
            target,
            audit: { before: { environments: before }, after: { environments: after } },
          } as AdminOutcome;
        }),
      );
      if (!outcome.ok || !movedProd || !deps.serviceAddress) return outcome;
      const address = await deps.serviceAddress(
        input.tenant,
        String(input.id ?? ''),
        principal,
        'Adresse da prod fikk ny versjon',
      );
      return { ...outcome, value: { ...(outcome.value as object), address } };
    };
  };

  const handlers: Record<string, AdminHandler> = {
    'platform.service.environments.add': change(
      'added',
      async ({ target, latest, before, input }) => {
        const name = input.environment;
        if (name === productionEnvironment)
          return failed(target, 'name', t('services.environmentProdFixed'));
        if (!isEnvironmentName(name)) return failed(target, 'name', t('services.environmentName'));
        if (pointerOf(before, name))
          return failed(
            target,
            'state',
            t('services.environmentExists', { environment: name }),
            true,
          );
        if (Object.keys(before).length >= maxEnvironments)
          return failed(target, 'name', t('services.environmentTooMany', { max: maxEnvironments }));
        const description = descriptionOf(input.description);
        if (description === false)
          return failed(
            target,
            'description',
            t('services.environmentDescription', { max: maxEnvironmentDescription }),
          );
        const prod = pointerOf(before, productionEnvironment) ?? {};
        return {
          ...before,
          [productionEnvironment]: prod.version === undefined ? { ...prod, version: latest } : prod,
          [name]: description ? { description } : {},
        };
      },
    ),
    'platform.service.environments.remove': change(
      'removed',
      async ({ target, latest, before, input }) => {
        const name = String(input.environment ?? '');
        if (name === productionEnvironment)
          return failed(target, 'name', t('services.environmentProdFixed'));
        if (!isEnvironmentName(name)) return failed(target, 'name', t('services.environmentName'));
        if (!pointerOf(before, name))
          return failed(
            target,
            'environment',
            t('services.environmentMissing', { service: String(input.id), environment: name }),
          );
        const after = Object.fromEntries(Object.entries(before).filter(([key]) => key !== name));
        const prodVersion = pointerOf(after, productionEnvironment)?.version;
        if (Object.keys(after).length > 1) return after;
        if (prodVersion !== undefined && prodVersion !== latest)
          return failed(
            target,
            'state',
            t('services.environmentProdBehind', { version: prodVersion }),
            true,
          );
        return { [productionEnvironment]: {} };
      },
    ),
    'platform.service.environments.promote': change(
      'promoted',
      async ({ target, latest, before, input }) => {
        const name = String(input.environment ?? '');
        const from = input.from === undefined ? 'test' : String(input.from);
        if (!isEnvironmentName(name)) return failed(target, 'name', t('services.environmentName'));
        if (!isEnvironmentName(from)) return failed(target, 'name', t('services.environmentName'));
        if (Object.keys(before).length === 1)
          return failed(target, 'state', t('services.environmentOnlyProd'), true);
        if (!pointerOf(before, name))
          return failed(
            target,
            'environment',
            t('services.environmentMissing', { service: String(input.id), environment: name }),
          );
        if (from === name) return failed(target, 'from', t('services.environmentSame'));
        const source = pointerOf(before, from);
        if (!source)
          return failed(
            target,
            'from',
            t('services.environmentMissing', { service: String(input.id), environment: from }),
          );
        const named = pointerOf(before, name);
        const current = named?.version ?? latest;
        const version = source.version ?? latest;
        const expected = input.version;
        if (expected !== undefined && !(typeof expected === 'number' && Number.isInteger(expected)))
          return failed(target, 'version', t('services.environmentNoVersion', { version: '?' }));
        if (expected !== undefined && expected !== version)
          return failed(
            target,
            'state',
            t('services.environmentMoved', { environment: from, version, expected }),
            true,
          );
        return { ...before, [name]: { ...named, version, previousVersion: current } };
      },
    ),
    'platform.service.environments.rollback': change(
      'rolled-back',
      async ({ tenant, id, target, latest, before, input }) => {
        const name = String(input.environment ?? '');
        if (!isEnvironmentName(name)) return failed(target, 'name', t('services.environmentName'));
        if (Object.keys(before).length === 1)
          return failed(target, 'state', t('services.environmentOnlyProd'), true);
        const pointer = pointerOf(before, name);
        if (!pointer)
          return failed(
            target,
            'environment',
            t('services.environmentMissing', { service: id, environment: name }),
          );
        const asked = input.version;
        if (asked !== undefined && !(typeof asked === 'number' && Number.isInteger(asked)))
          return failed(target, 'version', t('services.environmentNoVersion', { version: '?' }));
        const version = asked ?? pointer.previousVersion;
        if (version === undefined)
          return failed(
            target,
            'version',
            t('services.environmentNoEarlier', { environment: name }),
          );
        if (!(await publishedVersion(deps.definitions, tenant, id, version)))
          return failed(target, 'version', t('services.environmentNoVersion', { version }));
        return {
          ...before,
          [name]: { ...pointer, version, previousVersion: pointer.version ?? latest },
        };
      },
    ),
    'platform.service.environments.describe': change(
      'described',
      async ({ target, before, input }) => {
        const name = String(input.environment ?? '');
        if (!isEnvironmentName(name)) return failed(target, 'name', t('services.environmentName'));
        const pointer = pointerOf(before, name);
        if (!pointer)
          return failed(
            target,
            'environment',
            t('services.environmentMissing', { service: String(input.id), environment: name }),
          );
        const description = descriptionOf(input.description);
        if (description === false)
          return failed(
            target,
            'description',
            t('services.environmentDescription', { max: maxEnvironmentDescription }),
          );
        const rest: EnvironmentPointer = { ...pointer };
        delete rest.description;
        return { ...before, [name]: description ? { ...rest, description } : rest };
      },
    ),
  };

  return {
    id: 'service-environments',
    handlers,
    mount: (app, mounted) => {
      const entered = async (c: Context, right: Right) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return { response: problem(c, 401, 'Unauthorized') };
        const tenant = c.req.param('tenant') ?? '';
        const result = enterTenant(c, mounted.access, principal, tenant, right);
        return 'response' in result ? result : { principal: result.principal, tenant };
      };

      const perform = async (
        c: Context,
        action: string,
        data: Record<string, unknown>,
        created = false,
      ) => {
        const guard = await entered(c, 'manage-services');
        if ('response' in guard) return guard.response;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', [
            { path: 'change-reason', message: reasonTooShort },
          ]);
        const result = await mounted.admin.perform(guard.principal, action, {
          tenant: guard.tenant,
          id: c.req.param('id') ?? '',
          ...data,
          reason,
        });
        c.header('genai-task', result.task);
        if (!result.ok) {
          if (result.problem) return rightRefused(c, result.problem);
          const paths = new Set(result.errors.map((e) => e.path));
          if (paths.has('principal')) return problem(c, 403, 'Forbidden', result.errors);
          if (paths.has('id') || paths.has('environment') || paths.has('from'))
            return problem(c, 404, 'Not found', result.errors);
          if (paths.has('state')) return problem(c, 409, 'Conflict', result.errors);
          return problem(c, 400, 'Invalid request', result.errors);
        }
        return c.json(result.value as Record<string, unknown>, created ? 201 : 200);
      };

      const body = async (c: Context) =>
        (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

      app.get('/tenants/:tenant/services/:id/environments', async (c) => {
        const guard = await entered(c, 'use-services');
        if ('response' in guard) return guard.response;
        const id = c.req.param('id') ?? '';
        const latest = await latestVersionOf(deps.definitions, guard.tenant, id);
        if (latest === undefined) return problem(c, 404, 'Not found');
        return c.json({
          environments: environmentViews(await environmentsOf(entries, guard.tenant, id), latest),
          latestVersion: latest,
        });
      });

      app.get('/tenants/:tenant/services/:id/environment-history', async (c) => {
        const guard = await entered(c, 'use-services');
        if ('response' in guard) return guard.response;
        const id = c.req.param('id') ?? '';
        if ((await latestVersionOf(deps.definitions, guard.tenant, id)) === undefined)
          return problem(c, 404, 'Not found');
        const environment = c.req.query('environment');
        if (environment !== undefined && !isEnvironmentName(environment))
          return problem(c, 400, 'Invalid request', [
            { path: 'environment', message: t('services.environmentName') },
          ]);
        const limit = Number(c.req.query('limit') ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200)
          return problem(c, 400, 'Invalid request', [
            { path: 'limit', message: 'limit is 1 to 200' },
          ]);
        const events = environmentEvents(
          await entries.history(serviceEnvironmentsKind, guard.tenant, id),
        ).filter((e) => environment === undefined || e.environment === environment);
        const shown = events.slice(0, limit);
        const names = await actorNames(entries).namesOf([...new Set(shown.map((e) => e.by))]);
        return c.json({
          data: shown.map((e) => {
            const byName = names.get(e.by);
            return byName ? { ...e, byName } : e;
          }),
          total: events.length,
        });
      });

      app.post('/tenants/:tenant/services/:id/environments', async (c) =>
        perform(
          c,
          'platform.service.environments.add',
          await body(c).then(({ name, description }) => ({
            environment: name,
            ...(description === undefined ? {} : { description }),
          })),
          true,
        ),
      );

      app.patch('/tenants/:tenant/services/:id/environments/:environment', async (c) =>
        perform(c, 'platform.service.environments.describe', {
          environment: c.req.param('environment') ?? '',
          description: (await body(c)).description ?? null,
        }),
      );

      app.delete('/tenants/:tenant/services/:id/environments/:environment', async (c) =>
        perform(c, 'platform.service.environments.remove', {
          environment: c.req.param('environment') ?? '',
        }),
      );

      app.post('/tenants/:tenant/services/:id/environments/:environment/promote', async (c) => {
        const { from, version } = await body(c);
        return perform(c, 'platform.service.environments.promote', {
          environment: c.req.param('environment') ?? '',
          ...(from === undefined ? {} : { from }),
          ...(version === undefined ? {} : { version }),
        });
      });

      app.post('/tenants/:tenant/services/:id/environments/:environment/rollback', async (c) => {
        const version = (await body(c)).version;
        return perform(c, 'platform.service.environments.rollback', {
          environment: c.req.param('environment') ?? '',
          ...(version === undefined ? {} : { version }),
        });
      });
    },
  };
};
