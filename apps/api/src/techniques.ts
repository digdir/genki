import type { Principal } from '@genai/contracts';
import {
  bindingAnswer,
  bindingModelRoles,
  bindingOverridesOf,
  checkTechniqueBinding,
  compileTechnique,
  maxBindingInstructionChars,
  residencies,
  serviceModelsOf,
  takesBindingKeys,
  flowUsesOf,
  isInternalService,
  isTechnique,
  slotFills,
  slotInterfaces,
  slotsOf,
  techniqueGuarantees,
  techniquePurposes,
  type PublishedVersion,
  type ServiceDefinition,
  type StepFlowDefinition,
  type TechniqueDefinition,
  type ValidationError,
  type Variant,
  variantModelOf,
  chatModesOf,
} from '@genai/definitions';
import type { Context } from 'hono';
import { z } from 'zod';
import { enterTenant } from './access.js';
import { definitionBodyLimit } from './block-bundles.js';
import {
  actorOf,
  AdminRefused,
  definitionStaleType,
  refusedBy,
  routeOnlyActions,
} from './admin.js';
import { appendVersion, serialized } from './config-store.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import { hidesInternalServices } from './internal-services.js';
import { documentTechniqueRoutes, techniqueTypes } from './openapi/techniques.js';
import type { ModuleDeps, PlatformModuleFactory } from './platform-modules.js';
import { tenantModelRefusal } from './model-access.js';
import { lifecycleOf } from './service-lifecycle.js';
import { flowUsers, isFlowArchived, stepFlowArchiveKind } from './step-flow-archive.js';

export const techniqueActions = [
  'platform.technique.copy',
  'platform.technique.publish',
  'platform.technique.update',
  'platform.technique.rollback',
  'platform.technique.archive',
] as const;
type TechniqueAction = (typeof techniqueActions)[number];

type Owner = 'digdir' | 'own';

interface Found {
  owner: string;
  history: PublishedVersion[];
  latest: PublishedVersion & { definition: TechniqueDefinition };
}

interface Use {
  owner: string;
  id: string;
  version: number;
  service: string;
  name: string;
}

const reservedIds = new Set(['slots']);
const idPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;

const ownerParam = z.enum(['digdir', 'own']).optional();
const copyBody = z.strictObject({
  id: z.string().regex(idPattern),
  name: z.string().trim().min(1).max(120),
  from: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}(@\d+)?$/)
    .optional(),
  owner: ownerParam,
  purpose: z.enum(techniquePurposes).optional(),
});
const saveBody = z.strictObject({
  definition: z.looseObject({
    metadata: z.looseObject({ name: z.string().trim().min(1).max(120).optional() }).optional(),
  }),
});
const takeParts = ['steps', 'presets', 'slots', 'settings'] as const;
const updateBody = z.strictObject({ take: z.array(z.enum(takeParts)).min(1) });
const rollbackBody = z.strictObject({ to: z.number().int().positive() });
const compileBody = z.strictObject({
  version: z.number().int().positive().optional(),
  owner: ownerParam,
  preset: z.string().max(63).optional(),
  fills: slotFills.optional(),
  serviceInstructions: z.string().trim().min(1).max(maxBindingInstructionChars).optional(),
  answer: bindingAnswer.optional(),
  models: z.partialRecord(z.enum(bindingModelRoles), z.string().min(1)).optional(),
});

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422,
  title: string,
  errors: ValidationError[] = [],
  extra: Record<string, unknown> = {},
  type = 'about:blank',
) =>
  c.json({ type, title, status, errors, ...extra }, status, {
    'content-type': 'application/problem+json',
  });

const idOf = (c: Context) => c.req.param('id') ?? '';

const splitRef = (ref: string) => {
  const at = ref.lastIndexOf('@');
  if (at < 0) return { id: ref, version: undefined };
  const version = Number(ref.slice(at + 1).split('.')[0]);
  return { id: ref.slice(0, at), version: Number.isInteger(version) ? version : undefined };
};

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

class PublishRefused extends Error {
  constructor(
    readonly errors: ValidationError[],
    readonly stale: boolean,
  ) {
    super(errors[0]?.message ?? 'refused');
  }
}

/** Each step-flow binding of a service: the flow, its merged config, where it sits and the variants that run it. */
const bindingsOf = (spec: ServiceDefinition['spec']) => {
  const out: {
    flow: string;
    config: Record<string, unknown>;
    path: string;
    variants: Variant[];
  }[] = [];
  const variants = spec.variants ?? [];
  const service = objectOf(spec.strategy.config);
  const inheriting = variants.filter(
    (v) => typeof v === 'string' || (!v.strategy && Object.keys(v.overrides ?? {}).length === 0),
  );
  if (spec.strategy.id === 'step-flow' && typeof service.flow === 'string')
    out.push({
      flow: service.flow,
      config: service,
      path: 'spec.strategy.config',
      variants: variants.length === 0 ? ['default'] : inheriting,
    });
  variants.forEach((v, i) => {
    if (typeof v === 'string') return;
    const strategy = v.strategy ?? spec.strategy;
    if (strategy.id !== 'step-flow') return;
    if (!v.strategy && Object.keys(v.overrides ?? {}).length === 0) return;
    const merged = { ...objectOf(strategy.config), ...objectOf(v.overrides) };
    if (typeof merged.flow === 'string')
      out.push({
        flow: merged.flow,
        config: merged,
        path: v.strategy ? `spec.variants[${i}].strategy.config` : `spec.variants[${i}].overrides`,
        variants: [v],
      });
  });
  for (const mode of chatModesOf(spec.interface?.layout))
    out.push({
      flow: mode.technique,
      config: { flow: mode.technique, ...(mode.preset ? { preset: mode.preset } : {}) },
      path: mode.path,
      variants: [],
    });
  return out;
};

const grantedModels = (spec: ServiceDefinition['spec'], variant: Variant) =>
  new Set(
    [
      variantModelOf(variant) ?? spec.model.primary,
      spec.model.fallback,
      ...Object.values(spec.model.roles ?? {}),
    ].filter((m): m is string => typeof m === 'string' && m.length > 0),
  );

type Binding = ReturnType<typeof bindingsOf>[number];
type Compiled = Extract<ReturnType<typeof compileTechnique>, { ok: true }>['value'];

const presetModelsOf = (compiled: Compiled, own: Record<string, unknown>) =>
  new Set(
    Object.entries(compiled.preset.models ?? {}).flatMap(([role, model]) =>
      role in own ? [] : [model],
    ),
  );

const refusedPresetModels = (
  spec: ServiceDefinition['spec'],
  binding: Binding,
  fromPreset: Set<string>,
) =>
  [...fromPreset].filter((model) =>
    (binding.variants.length ? binding.variants : ['default']).some(
      (v) => !grantedModels(spec, v).has(model),
    ),
  );

const presetRefusals = (binding: Binding, compiled: Compiled, refused: string[]) =>
  refused.map((model) => ({
    path: `${binding.path}.preset`,
    message: t('techniques.presetModelNotGranted', { model, preset: compiled.preset.id }),
  }));

export const ungrantedPresetModels = async (
  deps: Pick<ModuleDeps, 'definitions' | 'platformTenant'>,
  definition: unknown,
): Promise<ValidationError[]> => {
  const d = definition as ServiceDefinition;
  if (d?.kind !== 'Service' || !d.spec?.model) return [];
  const problems: ValidationError[] = [];
  for (const binding of bindingsOf(d.spec)) {
    const { id, version } = splitRef(binding.flow);
    if (version === undefined) continue;
    const stored =
      (await deps.definitions.get('StepFlow', d.metadata.tenant, id, version)) ??
      (await deps.definitions.get('StepFlow', deps.platformTenant, id, version));
    const flow = stored?.definition as StepFlowDefinition | undefined;
    if (!flow || flow.kind !== 'StepFlow' || !isTechnique(flow)) continue;
    const compiled = compileTechnique(
      flow,
      binding.config.preset as string | undefined,
      binding.config.fills as Record<string, string> | undefined,
      bindingOverridesOf(binding.config),
    );
    if (!compiled.ok) continue;
    const own = bindingOverridesOf(binding.config).models ?? {};
    const refused = refusedPresetModels(d.spec, binding, presetModelsOf(compiled.value, own));
    problems.push(...presetRefusals(binding, compiled.value, refused));
  }
  return problems;
};

export const techniquesModule: PlatformModuleFactory = (deps: ModuleDeps) => {
  const writes = serialized();
  const platform = deps.platformTenant;

  const asTechnique = (stored: PublishedVersion | undefined) =>
    stored?.definition.kind === 'StepFlow' && isTechnique(stored.definition as StepFlowDefinition)
      ? (stored as Found['latest'])
      : undefined;

  const findIn = async (owner: string, id: string): Promise<Found | undefined> => {
    const history = await deps.definitions.versions('StepFlow', owner, id);
    const latest = asTechnique(history.at(-1));
    if (!latest) return undefined;
    if (await isFlowArchived(deps.configEntries, owner, id, latest.version)) return undefined;
    return { owner, history, latest };
  };

  const reachableIn = async (tenant: string, owner: string, id: string) => {
    const found = await findIn(owner, id);
    if (found && owner !== tenant && found.latest.definition.spec.technique.ownOrganisationOnly)
      return undefined;
    return found;
  };

  const ownersFor = (tenant: string, owner?: Owner) =>
    owner === 'digdir' ? [platform] : owner === 'own' ? [tenant] : [...new Set([tenant, platform])];

  const find = async (tenant: string, id: string, owner?: Owner) => {
    for (const from of ownersFor(tenant, owner)) {
      const found = await reachableIn(tenant, from, id);
      if (found) return found;
    }
    return undefined;
  };

  const flowOwner = async (tenant: string, id: string) =>
    (await deps.definitions.get('StepFlow', tenant, id)) ? tenant : platform;

  const usesIn = async (tenant: string): Promise<Use[]> => {
    const hides = hidesInternalServices();
    const uses: Use[] = [];
    for (const entry of await deps.definitions.list(tenant)) {
      if (entry.kind !== 'Service') continue;
      const stored = await deps.definitions.get('Service', tenant, entry.id);
      if (!stored) continue;
      const definition = stored.definition as ServiceDefinition;
      if (hides && isInternalService(definition)) continue;
      if ((await lifecycleOf(deps.configEntries, tenant, entry.id)).state === 'archived') continue;
      for (const use of flowUsesOf(definition.spec)) {
        const { id, version } = splitRef(use.flow);
        if (version === undefined) continue;
        uses.push({
          owner: await flowOwner(tenant, id),
          id,
          version,
          service: entry.id,
          name: definition.metadata.name ?? entry.id,
        });
      }
    }
    return uses;
  };

  const originOf = async (definition: TechniqueDefinition) => {
    const ref = definition.spec.technique.origin;
    if (!ref) return undefined;
    const { id, version } = splitRef(ref);
    if (version === undefined) return undefined;
    const source = await reachableIn(definition.metadata.tenant, platform, id);
    const newer = source && source.latest.version > version ? source.latest.version : undefined;
    return {
      ref,
      id,
      version,
      ...(newer !== undefined ? { update: { version: newer } } : {}),
    };
  };

  const summaryOf = async (tenant: string, found: Found, stored: Found['latest'], uses: Use[]) => {
    const definition = stored.definition;
    const technique = definition.spec.technique;
    const own = found.owner === tenant;
    const origin = await originOf(definition);
    const spec = definition.spec as { description?: string; purpose: string };
    return {
      id: definition.metadata.id,
      owner: found.owner,
      publisher: own ? ('own' as const) : ('digdir' as const),
      name: definition.metadata.name ?? definition.metadata.id,
      description: spec.description ?? spec.purpose,
      purpose: technique.purpose,
      ...(technique.trigger ? { trigger: technique.trigger } : {}),
      ...(technique.output ? { output: technique.output } : {}),
      version: stored.version,
      updatedAt: stored.publishedAt,
      reason: stored.reason,
      ...(own ? { updatedBy: stored.publishedBy } : {}),
      ...(origin ? { origin } : {}),
      slots: technique.slots,
      presets: technique.presets,
      ...(technique.limits ? { limits: technique.limits } : {}),
      testSets: technique.testSets,
      usedBy: uses
        .filter((u) => u.owner === found.owner && u.id === definition.metadata.id)
        .map((u) => ({ service: u.service, name: u.name, version: u.version })),
    };
  };

  const detailOf = async (tenant: string, found: Found, stored = found.latest) => {
    const definition = stored.definition;
    const open = new Set(definition.spec.technique.slots);
    return {
      ...(await summaryOf(tenant, found, stored, await usesIn(tenant))),
      latestVersion: found.latest.version,
      definition,
      slotDetails: [...slotsOf(definition.spec.steps)].map(([id, slot]) => ({
        id,
        iface: slot.iface,
        ...(slot.default ? { default: slot.default } : {}),
        open: open.has(id),
      })),
      guarantees: [...techniqueGuarantees],
    };
  };

  const readBody = async <T extends z.ZodType>(c: Context, schema: T) => {
    const raw = await c.req.json().catch(() => undefined);
    const parsed = schema.safeParse(raw);
    return parsed.success
      ? { value: parsed.data as z.output<T> }
      : {
          response: problem(
            c,
            raw === undefined ? 400 : 422,
            t('problems.invalidRequest'),
            raw === undefined
              ? [{ path: 'body', message: t('techniques.badBody') }]
              : parsed.error.issues.map((i) => ({
                  path: i.path.map(String).join('.') || 'body',
                  message: i.message,
                })),
          ),
        };
  };

  const ifMatchOf = (c: Context) => {
    const raw = c.req.header('if-match')?.replace(/"/g, '').trim();
    if (raw === undefined || raw === '') return { given: false as const };
    return /^\d+$/.test(raw)
      ? { given: true as const, version: Number(raw) }
      : { given: true as const, version: undefined };
  };

  const mount: ReturnType<PlatformModuleFactory>['mount'] = (app, mounted) => {
    documentTechniqueRoutes(app);

    const member = async (c: Context, right?: 'manage-services') => {
      const principal = await mounted.authenticate(c.req.raw);
      if (!principal) return { response: problem(c, 401, t('problems.unauthorized')) };
      const tenant = c.req.param('tenant') ?? '';
      const entered = enterTenant(c, mounted.access, principal, tenant, right);
      if ('response' in entered) return { response: entered.response };
      return { principal: entered.principal, tenant };
    };

    const writer = async (c: Context) => {
      const guard = await member(c, 'manage-services');
      if ('response' in guard) return { response: guard.response };
      const reason = changeReasonOf(c)?.trim() ?? '';
      if (!isReasonLongEnough(reason))
        return {
          response: problem(c, 400, t('problems.invalidRequest'), [
            { path: 'change-reason', message: reasonTooShort },
          ]),
        };
      return { ...guard, reason };
    };

    const notFound = (c: Context, id: string) =>
      problem(c, 404, t('problems.notFound'), [
        { path: 'id', message: t('techniques.notFound', { id }) },
      ]);

    const own = async (c: Context, tenant: string, id: string) => {
      const found = await findIn(tenant, id);
      if (found) return { found };
      if (tenant !== platform && (await reachableIn(tenant, platform, id)))
        return {
          response: problem(
            c,
            403,
            t('techniques.digdirReadOnlyTitle'),
            [{ path: 'id', message: t('techniques.digdirReadOnly', { id }) }],
            {},
            techniqueTypes.digdirReadOnly,
          ),
        };
      return { response: notFound(c, id) };
    };

    const staleProblem = (c: Context, expected: number, latest: number) =>
      problem(
        c,
        409,
        t('techniques.staleTitle'),
        [{ path: 'if-match', message: t('techniques.stale', { latest, expected }) }],
        { version: latest },
        techniqueTypes.stale,
      );

    const refused = (c: Context, error: unknown) => {
      if (error instanceof PublishRefused)
        return error.stale
          ? problem(
              c,
              409,
              t('techniques.staleTitle'),
              error.errors.map((e) => ({ ...e, path: 'if-match' })),
              {},
              definitionStaleType,
            )
          : problem(c, 422, t('techniques.invalidTitle'), error.errors);
      if (error instanceof AdminRefused) {
        c.header('genai-task', error.task);
        return refusedBy(c, error);
      }
      throw error;
    };

    const publishAs = async (
      c: Context,
      principal: Principal,
      action: TechniqueAction,
      tenant: string,
      id: string,
      reason: string,
      definition: unknown,
      expectedLatest: number,
      audit: Record<string, unknown> = {},
    ) => {
      const done = await mounted.admin.within(
        principal,
        action,
        { tenant, reason, id, ...audit },
        async () => {
          const result = await deps.definitions.publish(
            definition,
            actorOf(principal.actor ?? principal),
            reason,
            {},
            { expectedLatest, publisher: principal },
          );
          if (!result.ok) throw new PublishRefused(result.errors, result.stale === true);
          return {
            value: result.version,
            target: `technique:${id}@${result.version.version}`,
            audit: { version: result.version.version, ...audit },
          };
        },
      );
      c.header('genai-task', done.task);
      const found = await findIn(tenant, id);
      if (!found) throw new Error(`technique ${id} vanished after publishing`);
      return found;
    };

    const versionGuard = (c: Context, found: Found) => {
      const match = ifMatchOf(c);
      if (!match.given) return { expected: found.latest.version };
      if (match.version === undefined)
        return {
          response: problem(c, 400, t('problems.invalidRequest'), [
            { path: 'if-match', message: t('techniques.ifMatchMissing') },
          ]),
        };
      if (match.version !== found.latest.version)
        return { response: staleProblem(c, match.version, found.latest.version) };
      return { expected: found.latest.version };
    };

    const base = '/tenants/:tenant/techniques';
    app.use(base, definitionBodyLimit);
    app.use(`${base}/*`, definitionBodyLimit);

    app.get(base, async (c) => {
      const guard = await member(c);
      if ('response' in guard) return guard.response;
      const { tenant } = guard;
      const uses = await usesIn(tenant);
      const data = [];
      for (const owner of ownersFor(tenant)) {
        for (const entry of await deps.definitions.list(owner)) {
          if (entry.kind !== 'StepFlow') continue;
          const found = await reachableIn(tenant, owner, entry.id);
          if (!found) continue;
          data.push(await summaryOf(tenant, found, found.latest, uses));
        }
      }
      return c.json({ data });
    });

    app.get(`${base}/slots`, async (c) => {
      const guard = await member(c);
      if ('response' in guard) return guard.response;
      return c.json({
        data: Object.values(slotInterfaces).map((iface) => ({
          id: iface.id,
          title: iface.title,
          options: iface.options.map((o) => ({ ref: o.ref, title: o.title, honoured: o.honoured })),
        })),
        guarantees: [...techniqueGuarantees],
      });
    });

    app.get(`${base}/:id`, async (c) => {
      const guard = await member(c);
      if ('response' in guard) return guard.response;
      const id = idOf(c);
      const owner = ownerParam.safeParse(c.req.query('owner'));
      const found = await find(guard.tenant, id, owner.success ? owner.data : undefined);
      if (!found) return notFound(c, id);
      const asked = c.req.query('version');
      if (asked === undefined) return c.json(await detailOf(guard.tenant, found));
      const stored = /^\d+$/.test(asked)
        ? asTechnique(found.history.find((v) => v.version === Number(asked)))
        : undefined;
      if (!stored)
        return problem(c, 404, t('problems.notFound'), [
          { path: 'version', message: t('techniques.versionNotFound', { version: asked }) },
        ]);
      return c.json(await detailOf(guard.tenant, found, stored));
    });

    app.get(`${base}/:id/versions`, async (c) => {
      const guard = await member(c);
      if ('response' in guard) return guard.response;
      const id = idOf(c);
      const owner = ownerParam.safeParse(c.req.query('owner'));
      const found = await find(guard.tenant, id, owner.success ? owner.data : undefined);
      if (!found) return notFound(c, id);
      const own = found.owner === guard.tenant;
      return c.json({
        data: found.history.map((v) => {
          const origin = (v.definition as StepFlowDefinition).spec.technique?.origin;
          return {
            version: v.version,
            at: v.publishedAt,
            reason: v.reason,
            ...(own ? { by: v.publishedBy } : {}),
            ...(origin ? { origin } : {}),
          };
        }),
      });
    });

    app.post(base, async (c) => {
      const guard = await writer(c);
      if ('response' in guard) return guard.response;
      const { tenant, principal, reason } = guard;
      const parsed = await readBody(c, copyBody);
      if ('response' in parsed) return parsed.response;
      const input = parsed.value;
      if (reservedIds.has(input.id))
        return problem(c, 422, t('problems.invalidRequest'), [
          { path: 'id', message: t('techniques.reservedId', { id: input.id }) },
        ]);
      let definition: StepFlowDefinition;
      let copiedFrom: string | undefined;
      if (input.from !== undefined) {
        const { id: fromId, version } = splitRef(input.from);
        const source = await find(tenant, fromId, input.owner);
        const stored =
          source &&
          (version === undefined
            ? source.latest
            : asTechnique(source.history.find((v) => v.version === version)));
        if (!source || !stored)
          return problem(c, 404, t('problems.notFound'), [
            { path: 'from', message: t('techniques.nothingToCopy', { from: input.from }) },
          ]);
        const original = stored.definition;
        const origin =
          source.owner === platform
            ? `${fromId}@${stored.version}`
            : original.spec.technique.origin;
        const technique = { ...original.spec.technique };
        delete technique.origin;
        copiedFrom = `${source.owner}/${fromId}@${stored.version}`;
        definition = {
          ...original,
          metadata: { tenant, id: input.id, name: input.name },
          spec: { ...original.spec, technique: { ...(origin ? { origin } : {}), ...technique } },
        };
      } else
        definition = {
          apiVersion: 'genai/v1',
          kind: 'StepFlow',
          metadata: { tenant, id: input.id, name: input.name },
          spec: {
            purpose: input.name,
            input: {},
            technique: {
              purpose: input.purpose ?? 'answer',
              slots: [],
              presets: [
                { id: 'standard', title: { nb: 'Standard', en: 'Standard' }, default: true },
              ],
              testSets: [],
            },
            steps: [{ id: 'answer', block: 'answer@1', input: { text: '{{input.query}}' } }],
          },
        };
      return writes(async () => {
        if ((await deps.definitions.versions('StepFlow', tenant, input.id)).length > 0)
          return problem(
            c,
            409,
            t('techniques.idTakenTitle'),
            [{ path: 'id', message: t('techniques.idTaken', { id: input.id }) }],
            {},
            techniqueTypes.idTaken,
          );
        try {
          const found = await publishAs(
            c,
            principal,
            'platform.technique.copy',
            tenant,
            input.id,
            reason,
            definition,
            0,
            copiedFrom ? { from: copiedFrom } : { blank: true },
          );
          return c.json(await detailOf(tenant, found), 201);
        } catch (error) {
          return refused(c, error);
        }
      });
    });

    app.put(`${base}/:id`, async (c) => {
      const guard = await writer(c);
      if ('response' in guard) return guard.response;
      const { tenant, principal, reason } = guard;
      const id = idOf(c);
      const match = ifMatchOf(c);
      if (!match.given || match.version === undefined)
        return problem(c, 400, t('problems.invalidRequest'), [
          { path: 'if-match', message: t('techniques.ifMatchMissing') },
        ]);
      const parsed = await readBody(c, saveBody);
      if ('response' in parsed) return parsed.response;
      return writes(async () => {
        const target = await own(c, tenant, id);
        if ('response' in target) return target.response;
        const { found } = target;
        if (match.version !== found.latest.version)
          return staleProblem(c, match.version ?? 0, found.latest.version);
        const given = parsed.value.definition;
        const spec = objectOf(given.spec);
        const technique = objectOf(spec.technique);
        if (given.kind !== 'StepFlow' || spec.technique === undefined)
          return problem(c, 422, t('techniques.invalidTitle'), [
            { path: 'spec.technique', message: t('techniques.notTechnique') },
          ]);
        const origin = found.latest.definition.spec.technique.origin;
        const rest = { ...technique };
        delete rest.origin;
        const metadata = objectOf(given.metadata);
        const definition = {
          ...given,
          metadata: {
            tenant,
            id,
            ...(typeof metadata.name === 'string'
              ? { name: metadata.name }
              : found.latest.definition.metadata.name
                ? { name: found.latest.definition.metadata.name }
                : {}),
          },
          spec: { ...spec, technique: { ...(origin ? { origin } : {}), ...rest } },
        };
        try {
          const saved = await publishAs(
            c,
            principal,
            'platform.technique.publish',
            tenant,
            id,
            reason,
            definition,
            found.latest.version,
          );
          return c.json(await detailOf(tenant, saved));
        } catch (error) {
          return refused(c, error);
        }
      });
    });

    app.post(`${base}/:id/update-from-origin`, async (c) => {
      const guard = await writer(c);
      if ('response' in guard) return guard.response;
      const { tenant, principal, reason } = guard;
      const id = idOf(c);
      const parsed = await readBody(c, updateBody);
      if ('response' in parsed) return parsed.response;
      return writes(async () => {
        const target = await own(c, tenant, id);
        if ('response' in target) return target.response;
        const { found } = target;
        const checked = versionGuard(c, found);
        if ('response' in checked) return checked.response;
        const current = found.latest.definition;
        const origin = await originOf(current);
        const source = origin?.update ? await reachableIn(tenant, platform, origin.id) : undefined;
        if (!origin || !source)
          return problem(
            c,
            409,
            t('techniques.noOriginTitle'),
            [
              {
                path: 'origin',
                message: origin
                  ? t('techniques.originCurrent', { origin: origin.id })
                  : t('techniques.noOrigin'),
              },
            ],
            {},
            techniqueTypes.noOriginUpdate,
          );
        const take = new Set(parsed.value.take);
        const next = source.latest.definition;
        const spec = { ...current.spec };
        const technique = { ...current.spec.technique };
        if (take.has('steps')) spec.steps = next.spec.steps;
        if (take.has('settings')) {
          if (next.spec.settings) spec.settings = next.spec.settings;
          else delete spec.settings;
        }
        if (take.has('presets')) technique.presets = next.spec.technique.presets;
        if (take.has('slots')) technique.slots = next.spec.technique.slots;
        technique.origin = `${origin.id}@${source.latest.version}`;
        try {
          const saved = await publishAs(
            c,
            principal,
            'platform.technique.update',
            tenant,
            id,
            reason,
            { ...current, spec: { ...spec, technique } },
            checked.expected,
            { origin: technique.origin, take: [...take] },
          );
          return c.json(await detailOf(tenant, saved));
        } catch (error) {
          return refused(c, error);
        }
      });
    });

    app.post(`${base}/:id/rollback`, async (c) => {
      const guard = await writer(c);
      if ('response' in guard) return guard.response;
      const { tenant, principal, reason } = guard;
      const id = idOf(c);
      const parsed = await readBody(c, rollbackBody);
      if ('response' in parsed) return parsed.response;
      const to = parsed.value.to;
      return writes(async () => {
        const target = await own(c, tenant, id);
        if ('response' in target) return target.response;
        const { found } = target;
        const checked = versionGuard(c, found);
        if ('response' in checked) return checked.response;
        const old = asTechnique(found.history.find((v) => v.version === to));
        if (!old)
          return problem(c, 404, t('problems.notFound'), [
            { path: 'to', message: t('techniques.versionNotFound', { version: to }) },
          ]);
        if (to === found.latest.version)
          return problem(c, 422, t('problems.invalidRequest'), [
            { path: 'to', message: t('techniques.alreadyCurrent', { version: to }) },
          ]);
        const definition = old.definition as StepFlowDefinition;
        const metadata = { ...definition.metadata };
        delete metadata.version;
        try {
          const saved = await publishAs(
            c,
            principal,
            'platform.technique.rollback',
            tenant,
            id,
            reason,
            { ...definition, metadata: { ...metadata, tenant, id } },
            checked.expected,
            { to },
          );
          return c.json(await detailOf(tenant, saved));
        } catch (error) {
          return refused(c, error);
        }
      });
    });

    app.delete(`${base}/:id`, async (c) => {
      const guard = await writer(c);
      if ('response' in guard) return guard.response;
      const { tenant, principal, reason } = guard;
      const id = idOf(c);
      const hides = hidesInternalServices();
      return writes(async () => {
        const target = await own(c, tenant, id);
        if ('response' in target) return target.response;
        const { found } = target;
        const users = await flowUsers(deps, tenant, id);
        if (users.length > 0) {
          const visible = users.filter((u) => !(hides && u.internal));
          const shown = visible.filter((u) => u.tenant === tenant);
          const hidden = users.length - visible.length;
          const elsewhere = visible.length - shown.length;
          return problem(
            c,
            409,
            t('techniques.inUseTitle'),
            [
              ...shown.map((u) => ({
                path: 'usedBy',
                message: t('techniques.usedBy', { service: u.service }),
              })),
              ...(elsewhere > 0
                ? [{ path: 'usedBy', message: t('techniques.usedByOthers', { count: elsewhere }) }]
                : []),
              ...(hidden > 0
                ? [{ path: 'usedBy', message: t('techniques.usedByInternal', { count: hidden }) }]
                : []),
            ],
            {
              usedBy: shown.map((u) => ({ service: u.service })),
              ...(elsewhere > 0 ? { otherOrganisations: elsewhere } : {}),
              ...(hidden > 0 ? { internalServices: hidden } : {}),
            },
            techniqueTypes.inUse,
          );
        }
        const version = found.latest.version;
        try {
          const done = await mounted.admin.within(
            principal,
            'platform.technique.archive',
            { tenant, reason, id, version },
            async () => {
              await appendVersion(deps.configEntries, {
                kind: stepFlowArchiveKind,
                scope: tenant,
                id,
                spec: { version },
                deleted: false,
                by: actorOf(principal.actor ?? principal),
                reason,
              });
              return {
                value: { id, archived: true as const, version },
                target: `technique:${id}`,
                audit: { version },
              };
            },
          );
          c.header('genai-task', done.task);
          return c.json(done.value);
        } catch (error) {
          return refused(c, error);
        }
      });
    });

    app.post(`${base}/:id/compile`, async (c) => {
      const guard = await member(c);
      if ('response' in guard) return guard.response;
      const id = idOf(c);
      const parsed = await readBody(c, compileBody);
      if ('response' in parsed) return parsed.response;
      const { version, owner, preset, fills } = parsed.value;
      const overrides = bindingOverridesOf(parsed.value);
      const found = await find(guard.tenant, id, owner);
      if (!found) return notFound(c, id);
      const stored =
        version === undefined
          ? found.latest
          : asTechnique(found.history.find((v) => v.version === version));
      if (!stored)
        return problem(c, 404, t('problems.notFound'), [
          { path: 'version', message: t('techniques.versionNotFound', { version: version ?? 0 }) },
        ]);
      const compiled = compileTechnique(stored.definition, preset, fills, overrides);
      if (!compiled.ok) return problem(c, 422, t('techniques.invalidTitle'), compiled.errors);
      const value = compiled.value;
      return c.json({
        config: value.config,
        preset: value.preset,
        fills: value.fills,
        steps: value.steps,
        skipped: value.skipped,
        agents: value.agents,
        ...(value.models ? { models: value.models } : {}),
        ...(value.budget ? { budget: value.budget } : {}),
        ...(value.residency ? { residency: value.residency } : {}),
        guarantees: [...value.guarantees],
      });
    });
  };

  const presetModelProblems = (flow: StepFlowDefinition): ValidationError[] =>
    (flow.spec.technique?.presets ?? []).flatMap((preset, i) =>
      Object.entries(preset.models ?? {}).flatMap(([role, model]) => {
        const refusal = model
          ? tenantModelRefusal(deps.catalog, model, flow.metadata.tenant)
          : undefined;
        return refusal
          ? [{ path: `spec.technique.presets[${i}].models.${role}`, message: refusal }]
          : [];
      }),
    );

  const stepFlowProblems = async (flow: StepFlowDefinition): Promise<ValidationError[]> => {
    const models = presetModelProblems(flow);
    const origin = flow.spec.technique?.origin;
    if (!origin) return models;
    const tenant = flow.metadata.tenant;
    const { id } = splitRef(origin);
    if (tenant === platform) return models;
    const source = await findIn(platform, id);
    if (!source?.latest.definition.spec.technique.ownOrganisationOnly) return models;
    return [
      ...models,
      {
        path: 'spec.technique.origin',
        message: t('techniques.nothingToCopy', { from: origin }),
      },
    ];
  };

  const checkPublish = async (definition: unknown): Promise<ValidationError[]> => {
    const flowDefinition = definition as StepFlowDefinition;
    if (flowDefinition?.kind === 'StepFlow') return stepFlowProblems(flowDefinition);
    const d = definition as ServiceDefinition;
    if (d?.kind !== 'Service') return [];
    const problems: ValidationError[] = [];
    for (const binding of bindingsOf(d.spec)) {
      const { id, version } = splitRef(binding.flow);
      if (version === undefined) continue;
      const tenant = d.metadata.tenant;
      const stored =
        (await deps.definitions.get('StepFlow', tenant, id, version)) ??
        (await deps.definitions.get('StepFlow', platform, id, version));
      const flow = stored?.definition as StepFlowDefinition | undefined;
      if (!flow || flow.kind !== 'StepFlow') continue;
      if (!isTechnique(flow)) {
        if (takesBindingKeys(binding.config))
          problems.push({
            path: binding.path,
            message: t('techniques.notTechniqueBinding', { flow: binding.flow }),
          });
        continue;
      }
      if (flow.metadata.tenant !== tenant && flow.spec.technique.ownOrganisationOnly) continue;
      const bindingProblems = checkTechniqueBinding(flow, binding.config).map((p) => ({
        path: `${binding.path}.${p.path}`,
        message: p.message,
      }));
      problems.push(...bindingProblems);
      if (bindingProblems.length > 0) continue;
      const compiled = compileTechnique(
        flow,
        binding.config.preset as string | undefined,
        binding.config.fills as Record<string, string> | undefined,
        bindingOverridesOf(binding.config),
      );
      if (!compiled.ok) continue;
      const own = bindingOverridesOf(binding.config).models ?? {};
      const serviceModels = serviceModelsOf(d.spec);
      const allowed = residencies.indexOf(d.spec.model.residency);
      for (const [role, model] of Object.entries(own)) {
        const residency = deps.models.describe().find((m) => m.id === model)?.residency ?? 'global';
        if (!serviceModels.has(model))
          problems.push({
            path: `${binding.path}.models.${role}`,
            message: t('techniques.bindingModelNotGranted', { model, role }),
          });
        else if (residencies.indexOf(residency) > allowed)
          problems.push({
            path: `${binding.path}.models.${role}`,
            message: t('techniques.bindingModelOutsideResidency', {
              model,
              residency,
              allowed: d.spec.model.residency,
            }),
          });
      }
      const fromPreset = presetModelsOf(compiled.value, own);
      const refused = refusedPresetModels(d.spec, binding, fromPreset);
      problems.push(...presetRefusals(binding, compiled.value, refused));
      for (const model of fromPreset) {
        if (refused.includes(model)) continue;
        const residency = deps.models.describe().find((m) => m.id === model)?.residency ?? 'global';
        if (residencies.indexOf(residency) > allowed)
          problems.push({
            path: `${binding.path}.preset`,
            message: t('techniques.presetModelOutsideResidency', {
              model,
              preset: compiled.value.preset.id,
              residency,
              allowed: d.spec.model.residency,
            }),
          });
      }
    }
    return problems;
  };

  return {
    id: 'techniques',
    handlers: routeOnlyActions(techniqueActions),
    mount,
    checkPublish,
  };
};
