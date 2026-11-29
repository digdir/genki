import { blockDataLimits, blockStates, type BlockData, type BlockState } from '@genai/contracts';
import { findPii, piiCategories } from '@genai/guardrails';
import type { Context } from 'hono';
import { z } from 'zod';
import { enterTenant } from './access.js';
import { actorOf, AdminRefused, refusedBy, routeOnlyActions } from './admin.js';
import { isBlockArchived } from './block-archive.js';
import { appendVersion, serialized, VersionConflict, type ConfigEntry } from './config-store.js';
import { requireFlag } from './feature-flags.js';
import { changeReasonOf, isReasonLongEnough, problem, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import type { PlatformModuleFactory } from './platform-modules.js';

export const blockCaseKind = 'block-case';
export const blockCaseMax = 20;

export const blockCaseActions = {
  save: 'platform.block-case.save',
  remove: 'platform.block-case.remove',
} as const;

export const blockCaseProblems = {
  personalData: 'urn:genai:problem:block-case-personal-data',
  conflict: 'urn:genai:problem:block-case-conflict',
  limit: 'urn:genai:problem:block-case-limit',
} as const;

export interface BlockDraftLookup {
  get(tenant: string, block: string): Promise<unknown>;
}

export interface BlockCaseSpec {
  block: string;
  case: string;
  name: string;
  state: BlockState;
  data: BlockData;
}

export interface BlockCase extends Omit<BlockCaseSpec, 'block'> {
  version: number;
  updatedAt: string;
  updatedBy: string;
}

const caseId = /^[a-z0-9][a-z0-9-]{0,62}$/;
const short = z.string().max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/, 'an ISO date');
const web = z
  .string()
  .max(2000)
  .regex(/^https?:\/\/\S+$/i, 'an http or https address');

export const BlockDataSchema = z.strictObject({
  question: z.strictObject({ text: z.string().max(blockDataLimits.text).optional() }).optional(),
  answer: z
    .strictObject({
      text: z.string().max(blockDataLimits.text).optional(),
      status: z.enum(['waiting', 'streaming', 'done', 'failed']).optional(),
      noAnswer: z.boolean().optional(),
      createdAt: date.optional(),
    })
    .optional(),
  sources: z
    .array(
      z.strictObject({
        index: z.number().int().min(0).max(1000).optional(),
        title: short.optional(),
        url: web.optional(),
        documentType: short.optional(),
        publisher: short.optional(),
        publishedAt: date.optional(),
        excerpt: z.string().max(blockDataLimits.excerpt).optional(),
      }),
    )
    .max(blockDataLimits.sources)
    .optional(),
  filters: z
    .strictObject({
      corpus: short.optional(),
      fields: z
        .array(
          z.strictObject({
            id: short.optional(),
            label: short.optional(),
            values: z.array(short).max(blockDataLimits.filterValues).optional(),
          }),
        )
        .max(blockDataLimits.filterFields)
        .optional(),
    })
    .optional(),
  thread: z.strictObject({ title: short.optional() }).optional(),
  threads: z
    .array(
      z.strictObject({
        title: short.optional(),
        updatedAt: date.optional(),
        current: z.boolean().optional(),
      }),
    )
    .max(blockDataLimits.threads)
    .optional(),
  service: z.strictObject({ name: short.optional() }).optional(),
  locale: z.enum(['nb', 'nn', 'en']).optional(),
});

const CaseBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  state: z.enum(blockStates).default('filled'),
  data: BlockDataSchema,
  version: z.number().int().min(0).optional(),
});

const stringsOf = (value: unknown, path: string): [string, string][] => {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => stringsOf(v, `${path}[${i}]`));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).flatMap(([k, v]) => stringsOf(v, path ? `${path}.${k}` : k));
  return [];
};

export const personalDataIn = (spec: { name: string; data: BlockData }) =>
  stringsOf({ name: spec.name, data: spec.data }, '').flatMap(([path, text]) =>
    findPii(text, piiCategories).length > 0 ? [path] : [],
  );

const isSpec = (spec: unknown): spec is BlockCaseSpec =>
  typeof spec === 'object' && spec !== null && typeof (spec as BlockCaseSpec).case === 'string';

const caseView = (entry: ConfigEntry<BlockCaseSpec>): BlockCase => ({
  case: entry.spec.case,
  name: entry.spec.name,
  state: entry.spec.state,
  data: entry.spec.data,
  version: entry.version,
  updatedAt: entry.at,
  updatedBy: entry.by,
});

const entryId = (block: string, id: string) => `${block}/${id}`;

export const createBlockCasesModule =
  (options: { now?: () => Date } = {}): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    const writes = serialized();
    const store = deps.configEntries;

    const casesOf = async (tenant: string, block: string): Promise<BlockCase[]> =>
      (await store.latest({ kind: blockCaseKind, scope: tenant }))
        .filter((e) => !e.deleted && isSpec(e.spec) && e.spec.block === block)
        .map((e) => caseView(e as ConfigEntry<BlockCaseSpec>))
        .sort((a, b) => a.name.localeCompare(b.name, 'nb') || a.case.localeCompare(b.case));

    const drafts = (deps as { blockDrafts?: BlockDraftLookup }).blockDrafts;

    const ownBlock = async (tenant: string, block: string) => {
      const latest = await deps.definitions.get('Block', tenant, block);
      if (!latest) return (await drafts?.get(tenant, block)) !== undefined;
      const tier = (latest.definition as { spec?: { tier?: string } }).spec?.tier;
      if (tier === 'built-in') return false;
      return !(await isBlockArchived(store, tenant, block, latest.version));
    };

    return {
      id: 'block-cases',
      handlers: routeOnlyActions(Object.values(blockCaseActions)),
      mount: (app, mounted) => {
        const studio = requireFlag(mounted, 'blockStudio');
        const reasonOf = (c: Context) => changeReasonOf(c)?.trim() ?? '';

        const enter = async (c: Context, write: boolean) => {
          const principal = await mounted.authenticate(c.req.raw);
          if (!principal) return { response: problem(c, 401, t('problems.unauthorized')) };
          const tenant = c.req.param('tenant') ?? '';
          const block = c.req.param('id') ?? '';
          const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
          if ('response' in entered) return { response: entered.response };
          if (write && !isReasonLongEnough(reasonOf(c)))
            return {
              response: problem(c, 400, t('problems.invalidRequest'), {
                errors: [{ path: 'change-reason', message: reasonTooShort }],
              }),
            };
          if (c.req.param('publisher') !== tenant || !(await ownBlock(tenant, block)))
            return { response: problem(c, 404, t('problems.blockNotFound')) };
          return { principal: entered.principal, tenant, block };
        };

        const caseParam = (c: Context) => {
          const id = c.req.param('case') ?? '';
          return caseId.test(id) ? id : undefined;
        };

        app.get('/tenants/:tenant/blocks/:publisher/:id/cases', studio, async (c) => {
          const g = await enter(c, false);
          if ('response' in g) return g.response;
          return c.json({ data: await casesOf(g.tenant, g.block) });
        });

        app.put('/tenants/:tenant/blocks/:publisher/:id/cases/:case', studio, async (c) => {
          const g = await enter(c, true);
          if ('response' in g) return g.response;
          const id = caseParam(c);
          if (!id)
            return problem(c, 400, t('problems.invalidRequest'), {
              errors: [{ path: 'case', message: 'lowercase letters, digits and dashes' }],
            });
          const parsed = CaseBody.safeParse(await c.req.json().catch(() => undefined));
          if (!parsed.success)
            return problem(c, 400, t('problems.invalidRequest'), {
              errors: parsed.error.issues.map((i) => ({
                path: i.path.join('.') || 'body',
                message: i.message,
              })),
            });
          const body = parsed.data;
          const found = [
            ...(findPii(id, piiCategories).length > 0 ? ['case'] : []),
            ...personalDataIn({ name: body.name, data: body.data as BlockData }),
          ];
          if (found.length > 0)
            return problem(c, 422, t('problems.blockCasePersonalData'), {
              type: blockCaseProblems.personalData,
              errors: found.map((path) => ({
                path,
                message: t('problems.blockCasePersonalData'),
              })),
            });
          const reason = reasonOf(c);
          return writes(async () => {
            const existing = await casesOf(g.tenant, g.block);
            const before = existing.find((x) => x.case === id);
            if (!before && existing.length >= blockCaseMax)
              return problem(c, 422, t('problems.blockCaseLimit', { max: blockCaseMax }), {
                type: blockCaseProblems.limit,
              });
            const spec: BlockCaseSpec = {
              block: g.block,
              case: id,
              name: body.name,
              state: body.state,
              data: body.data as BlockData,
            };
            const by = actorOf(g.principal.actor ?? g.principal);
            try {
              const done = await mounted.admin.within(
                g.principal,
                blockCaseActions.save,
                { tenant: g.tenant, reason, block: g.block, case: id },
                async () => {
                  const saved = await appendVersion<BlockCaseSpec>(store, {
                    kind: blockCaseKind,
                    scope: g.tenant,
                    id: entryId(g.block, id),
                    spec,
                    deleted: false,
                    by,
                    reason,
                    at: now().toISOString(),
                    ...(body.version !== undefined ? { ifVersion: body.version } : {}),
                  });
                  return { value: saved, target: `block:${g.block}/case:${id}` };
                },
              );
              c.header('genai-task', done.task);
              return c.json(caseView(done.value), before ? 200 : 201);
            } catch (error) {
              if (error instanceof VersionConflict)
                return problem(c, 409, t('problems.blockCaseConflict'), {
                  type: blockCaseProblems.conflict,
                });
              if (error instanceof AdminRefused) {
                c.header('genai-task', error.task);
                return refusedBy(c, error);
              }
              throw error;
            }
          });
        });

        app.delete('/tenants/:tenant/blocks/:publisher/:id/cases/:case', studio, async (c) => {
          const g = await enter(c, true);
          if ('response' in g) return g.response;
          const id = caseParam(c);
          const reason = reasonOf(c);
          return writes(async () => {
            const before = id && (await casesOf(g.tenant, g.block)).find((x) => x.case === id);
            if (!id || !before) return problem(c, 404, t('problems.blockCaseNotFound'));
            try {
              const done = await mounted.admin.within(
                g.principal,
                blockCaseActions.remove,
                { tenant: g.tenant, reason, block: g.block, case: id },
                async () => {
                  await appendVersion<BlockCaseSpec>(store, {
                    kind: blockCaseKind,
                    scope: g.tenant,
                    id: entryId(g.block, id),
                    spec: {
                      block: g.block,
                      case: id,
                      name: before.name,
                      state: before.state,
                      data: {},
                    },
                    deleted: true,
                    by: actorOf(g.principal.actor ?? g.principal),
                    reason,
                    at: now().toISOString(),
                    ifVersion: before.version,
                  });
                  return {
                    value: { case: id, deleted: true },
                    target: `block:${g.block}/case:${id}`,
                  };
                },
              );
              c.header('genai-task', done.task);
              return c.json(done.value);
            } catch (error) {
              if (error instanceof VersionConflict)
                return problem(c, 409, t('problems.blockCaseConflict'), {
                  type: blockCaseProblems.conflict,
                });
              if (error instanceof AdminRefused) {
                c.header('genai-task', error.task);
                return refusedBy(c, error);
              }
              throw error;
            }
          });
        });
      },
    };
  };

export const blockCasesModule = createBlockCasesModule();
