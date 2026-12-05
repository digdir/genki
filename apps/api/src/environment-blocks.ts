import type { Principal } from '@genai/contracts';
import {
  parseBlockRef,
  type Definition,
  type PublishedVersion,
  type ValidationError,
} from '@genai/definitions';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { actorOf, AdminRefused } from './admin.js';
import { serviceArchived, serviceArchivedType } from './archived-services.js';
import { isBlockArchived } from './block-archive.js';
import { appendVersion } from './config-store.js';
import { redact } from './definitions.js';
import { confirmedBy } from './governance.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import { blockSpecOf, mayUseEdition } from './interface-blocks.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';
import { rightRefused } from './rights.js';
import { serviceDrafts } from './service-drafts.js';
import { serviceLock } from './service-lock.js';
import {
  environmentsOf,
  environmentViews,
  environmentWrites,
  isEnvironmentName,
  pointerOf,
  productionEnvironment,
  serviceEnvironmentsKind,
  type BlockChange,
  type EnvironmentChange,
  type EnvironmentPointers,
} from './service-environments.js';

type Tree = Record<string, unknown>;
type Mode = 'promote' | 'rollback';

const isRecord = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const environmentBlockProblems = {
  liveOnly: 'urn:genai:problem:environment-block-live-only',
  moved: 'urn:genai:problem:environment-moved',
  notPlaced: 'urn:genai:problem:environment-block-not-placed',
  noEarlier: 'urn:genai:problem:environment-block-no-earlier',
  unchanged: 'urn:genai:problem:environment-block-unchanged',
  unknown: 'urn:genai:problem:environment-block-unknown',
  publishedMeanwhile: 'urn:genai:problem:environment-published-meanwhile',
} as const;

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422,
  title: string,
  errors: ValidationError[] = [],
  type = 'about:blank',
) =>
  c.json({ type, title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const placementsOf = (definition: unknown): Tree[] => {
  const spec = isRecord(definition) && isRecord(definition.spec) ? definition.spec : undefined;
  const shown = spec && isRecord(spec.interface) ? spec.interface : undefined;
  const layout = shown && isRecord(shown.layout) ? shown.layout : undefined;
  const zones = layout && isRecord(layout.zones) ? layout.zones : undefined;
  return Object.values(zones ?? {}).flatMap((placed) =>
    Array.isArray(placed) ? placed.filter(isRecord) : [],
  );
};

const editionPlaced = (definition: unknown, publisher: string, id: string) => {
  for (const placed of placementsOf(definition)) {
    const target = typeof placed.ref === 'string' ? parseBlockRef(placed.ref) : undefined;
    if (target?.publisher === publisher && target.id === id) return target.version;
  }
  return undefined;
};

const withEdition = (
  current: PublishedVersion,
  latest: PublishedVersion,
  block: { publisher: string; id: string; version: number; drawnAs: string },
) => {
  const definition = structuredClone(current.definition) as unknown as Tree;
  for (const placed of placementsOf(definition)) {
    const target = typeof placed.ref === 'string' ? parseBlockRef(placed.ref) : undefined;
    if (target?.publisher !== block.publisher || target.id !== block.id) continue;
    placed.ref = `${block.publisher}/${block.id}@${String(block.version)}`;
    placed.block = block.drawnAs;
  }
  return withLatestServiceFields(definition, latest);
};

const latestFields = ['availableTo', 'visibility'];

const withLatestServiceFields = (definition: Tree, latest: PublishedVersion) => {
  const metadata = isRecord(definition.metadata) ? { ...definition.metadata } : {};
  delete metadata.version;
  const current = isRecord(definition.spec) ? definition.spec : {};
  const latestSpec = (latest.definition as unknown as { spec?: Tree }).spec ?? {};
  const spec: Tree = Object.fromEntries(
    Object.entries(current).filter(([key]) => !latestFields.includes(key)),
  );
  for (const field of latestFields)
    if (latestSpec[field] !== undefined) spec[field] = structuredClone(latestSpec[field]);
  return { ...definition, metadata, spec };
};

const positive = (value: unknown) =>
  value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0);

const recordedBlockChanges = (history: { spec: unknown }[]) =>
  history
    .map((entry) => (entry.spec as { change?: Partial<EnvironmentChange> } | undefined)?.change)
    .filter((change): change is EnvironmentChange & { block: BlockChange } =>
      Boolean(change?.block && typeof change.environment === 'string'),
    );

export const environmentBlocksModule: PlatformModuleFactory = (deps) => {
  const entries = deps.configEntries;
  const store = deps.definitions;
  const writes = environmentWrites(entries);
  const lock = serviceLock(entries);
  const drafts = serviceDrafts(entries, store);

  const usableEdition = async (
    principal: Principal,
    tenant: string,
    publisher: string,
    id: string,
    version: number,
  ) => {
    const edition = await store.get('Block', publisher, id, version);
    if (!edition || edition.version !== version || !mayUseEdition(tenant, publisher, edition))
      return undefined;
    const newest = await store.get('Block', publisher, id);
    if (newest && (await isBlockArchived(entries, publisher, id, newest.version))) return undefined;
    const spec = blockSpecOf(edition);
    if (spec.tier === 'code' && !(await deps.flags.on({ principal, tenant }, 'blockStudio')))
      return undefined;
    return spec;
  };

  return {
    id: 'service-environment-blocks',
    mount: (app, mounted: MountDeps) => {
      const move = async (c: Context, mode: Mode) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return problem(c, 401, 'Unauthorized');
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
        if ('response' in entered) return entered.response;
        const acting = entered.principal;
        const id = c.req.param('id') ?? '';
        const environment = c.req.param('environment') ?? '';
        const publisher = c.req.param('publisher') ?? '';
        const blockId = c.req.param('blockId') ?? '';
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', [
            { path: 'change-reason', message: reasonTooShort },
          ]);
        if (!isEnvironmentName(environment))
          return problem(c, 400, 'Invalid request', [
            { path: 'environment', message: t('services.environmentName') },
          ]);
        if (mode === 'rollback' && environment !== productionEnvironment)
          return problem(
            c,
            400,
            'Invalid request',
            [{ path: 'environment', message: t('services.environmentBlockRollbackLive') }],
            environmentBlockProblems.liveOnly,
          );
        const body = (await c.req.json().catch(() => ({}))) as Tree;
        if (!positive(body.version) || (mode === 'promote' && body.version === undefined))
          return problem(c, 400, 'Invalid request', [
            { path: 'version', message: t('services.environmentBlockEdition') },
          ]);
        if (!positive(body.environmentVersion))
          return problem(c, 400, 'Invalid request', [
            {
              path: 'environmentVersion',
              message: t('services.environmentBlockEnvironmentVersion'),
            },
          ]);
        const asked = body.version as number | undefined;
        const expected = body.environmentVersion as number | undefined;
        const name = `${publisher}/${blockId}`;
        return writes(async () => {
          const latest = await store.get('Service', tenant, id);
          if (!latest) return problem(c, 404, 'Not found');
          const before = await environmentsOf(entries, tenant, id);
          const pointer = pointerOf(before, environment);
          if (!pointer)
            return problem(c, 404, 'Not found', [
              {
                path: 'environment',
                message: t('services.environmentMissing', { service: id, environment }),
              },
            ]);
          const runs = pointer.version ?? latest.version;
          if (expected !== undefined && expected !== runs)
            return problem(
              c,
              409,
              'Conflict',
              [
                {
                  path: 'state',
                  message: t('services.environmentMoved', { environment, version: runs, expected }),
                },
              ],
              environmentBlockProblems.moved,
            );
          const current =
            runs === latest.version ? latest : await store.get('Service', tenant, id, runs);
          const placed = current && editionPlaced(current.definition, publisher, blockId);
          if (!current || placed === undefined)
            return problem(
              c,
              409,
              'Conflict',
              [
                {
                  path: 'block',
                  message: t('services.environmentBlockNotPlaced', { environment, block: name }),
                },
              ],
              environmentBlockProblems.notPlaced,
            );
          const earlier = recordedBlockChanges(
            await entries.history(serviceEnvironmentsKind, tenant, id),
          )
            .filter(
              (change) =>
                change.environment === environment &&
                change.block.publisher === publisher &&
                change.block.id === blockId,
            )
            .at(-1);
          const wanted =
            asked ??
            (earlier?.block.version === placed ? earlier.block.previousVersion : undefined);
          if (wanted === undefined)
            return problem(
              c,
              409,
              'Conflict',
              [
                {
                  path: 'block',
                  message: t('services.environmentBlockNoEarlier', { environment, block: name }),
                },
              ],
              environmentBlockProblems.noEarlier,
            );
          if (wanted === placed)
            return problem(
              c,
              409,
              'Conflict',
              [
                {
                  path: 'state',
                  message: t('services.environmentBlockSame', {
                    environment,
                    edition: wanted,
                    block: name,
                  }),
                },
              ],
              environmentBlockProblems.unchanged,
            );
          const spec = await usableEdition(acting, tenant, publisher, blockId, wanted);
          if (!spec)
            return problem(
              c,
              404,
              'Not found',
              [{ path: 'block', message: t('services.environmentBlockUnknown', { block: name }) }],
              environmentBlockProblems.unknown,
            );
          const follows = pointer.version === undefined;
          const block: BlockChange = {
            publisher,
            id: blockId,
            version: wanted,
            previousVersion: placed,
          };
          const refused = (result: {
            errors: ValidationError[];
            conflict?: true;
            type?: string;
            problem?: Parameters<typeof rightRefused>[1];
            task: string;
          }) => {
            c.header('genai-task', result.task);
            if (result.problem) return rightRefused(c, result.problem);
            if (result.type === serviceArchivedType) return serviceArchived(c, result.errors);
            if (result.conflict)
              return problem(
                c,
                409,
                'Conflict',
                [{ path: 'state', message: t('services.environmentPublishedMeanwhile') }],
                environmentBlockProblems.publishedMeanwhile,
              );
            return problem(c, 422, 'Invalid definition', redact(result.errors, tenant));
          };
          const moved = await mounted.admin.publish(acting, {
            definition: confirmedBy(
              withEdition(current, latest, {
                ...block,
                drawnAs: spec.tier === 'built-in' ? (spec.builtIn ?? 'ref') : 'ref',
              }) as unknown as Definition,
              acting,
            ),
            files: current.files,
            reason,
            expectedLatest: latest.version,
          });
          if (!moved.ok) return refused(moved);
          const published = [moved.value.version];
          const warnings: ValidationError[] = [];
          let followed: PublishedVersion | undefined = follows ? moved.value : undefined;
          const pinFollowers = (pointers: EnvironmentPointers) =>
            Object.fromEntries(
              Object.entries(pointers).map(([other, p]) => [
                other,
                other !== environment && p.version === undefined && Object.keys(pointers).length > 1
                  ? { ...p, version: latest.version }
                  : p,
              ]),
            );
          let after: EnvironmentPointers = pinFollowers(before);
          if (!follows) {
            const kept = await mounted.admin.publish(acting, {
              definition: confirmedBy(
                withLatestServiceFields(
                  structuredClone(latest.definition) as unknown as Tree,
                  latest,
                ) as unknown as Definition,
                acting,
              ),
              files: latest.files,
              reason: t('services.environmentBlockKeepsLatest', {
                version: latest.version,
                block: name,
                environment,
                reason,
              }),
              expectedLatest: moved.value.version,
            });
            if (kept.ok) {
              published.push(kept.value.version);
              followed = kept.value;
              after = before;
            } else if (kept.conflict) after = before;
            else
              warnings.push({
                path: 'latestVersion',
                message: t('services.environmentBlockLatestMoved', {
                  version: moved.value.version,
                }),
              });
            after = {
              ...after,
              [environment]: { ...pointer, version: moved.value.version, previousVersion: runs },
            };
          }
          const newest =
            (await store.get('Service', tenant, id))?.version ?? (published.at(-1) as number);
          const onlyProd =
            Object.keys(after).length === 1 &&
            pointerOf(after, productionEnvironment)?.version === undefined;
          const action =
            mode === 'promote'
              ? 'platform.service.environments.promote'
              : 'platform.service.environments.rollback';
          try {
            const done = await mounted.admin.within(
              acting,
              action,
              { tenant, reason, id, environment, block: name },
              async () => {
                await lock(tenant, id, () =>
                  appendVersion(entries, {
                    kind: serviceEnvironmentsKind,
                    scope: tenant,
                    id,
                    spec: {
                      environments: after,
                      change: {
                        action: mode === 'promote' ? 'promoted' : 'rolled-back',
                        environment,
                        block,
                      },
                    },
                    deleted: onlyProd,
                    by: actorOf(acting.actor ?? acting),
                    reason,
                  }),
                );
                return {
                  value: null,
                  target: `service:${tenant}/${id}`,
                  audit: {
                    before: { environments: before },
                    after: { environments: after },
                    block,
                    published,
                  },
                };
              },
            );
            c.header('genai-task', done.task);
          } catch (error) {
            if (error instanceof AdminRefused)
              return refused({
                errors: error.errors,
                task: error.task,
                ...(error.problem ? { problem: error.problem } : {}),
              });
            throw error;
          }
          if (followed)
            await drafts
              .followPublish(
                actorOf(acting.actor ?? acting),
                tenant,
                id,
                followed,
                t('services.environmentBlockDraftFollowed', { version: followed.version, reason }),
              )
              .catch(() => undefined);
          const views = environmentViews(after, newest);
          const view = views.find((v) => v.name === environment);
          return c.json({
            environment,
            version: view?.version ?? moved.value.version,
            previousVersion: runs,
            block,
            published,
            environments: views,
            latestVersion: newest,
            ...(warnings.length ? { warnings } : {}),
          });
        });
      };

      const path =
        '/tenants/:tenant/services/:id/environments/:environment/blocks/:publisher/:blockId';
      app.put(path, (c) => move(c, 'promote'));
      app.post(`${path}/rollback`, (c) => move(c, 'rollback'));
    },
  };
};
