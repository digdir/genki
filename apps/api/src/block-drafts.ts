import { randomUUID } from 'node:crypto';
import {
  answerOps,
  emitSource,
  idProblems,
  parseSource,
  sourceWithIds,
  type BlockDoc,
  type BlockDraft,
  type DraftEntry,
  type Op,
  type OpError,
  type OpsRequest,
  type SourceProblem,
} from '@genai/block-ops';
import type { Principal } from '@genai/contracts';
import {
  blockSourceMaxBytes,
  blockSourcePath,
  validateDefinition,
  type ValidationError,
  newEditionProblems,
} from '@genai/definitions';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import {
  actorOf,
  AdminRefused,
  type ActionInput,
  type AdminWork,
  blockPublisherProblems,
  refusedBy,
  routeOnlyActions,
  sharingRefused,
  shareOperatorOnlyType,
} from './admin.js';
import { requireFlag } from './feature-flags.js';
import { changeReasonOf, problem } from './http.js';
import { t, translate, type ApiKey } from './i18n/index.js';
import type { PlatformModuleFactory } from './platform-modules.js';

export const blockDraftStartAction = 'platform.block.draft.start';
export const blockDraftDiscardAction = 'platform.block.draft.discard';
export const blockDraftEditAction = 'platform.block.draft.edit';
export const blockDraftGoneType = 'urn:genai:problem:block-draft-gone';
export const blockDraftConflictType = 'urn:genai:problem:block-draft-conflict';
export const blockDraftOutdatedType = 'urn:genai:problem:block-draft-outdated';
export const blockDraftStaleType = 'urn:genai:problem:block-draft-stale';
export const blockDraftTooLargeType = 'urn:genai:problem:block-draft-too-large';
export const maxOpsPerRequest = 200;

const draftPath = '/tenants/:tenant/blocks/:publisher/:id/draft';

const sourceKeys: Record<SourceProblem['code'], ApiKey> = {
  syntax: 'blockDrafts.sourceSyntax',
  tab: 'blockDrafts.sourceTab',
  anchor: 'blockDrafts.sourceAnchor',
  alias: 'blockDrafts.sourceAlias',
  tag: 'blockDrafts.sourceTag',
  'duplicate-key': 'blockDrafts.sourceDuplicateKey',
  'not-a-mapping': 'blockDrafts.sourceNotAMapping',
  'too-large': 'blockDrafts.sourceTooLarge',
};

const opKeys: Record<OpError['code'], ApiKey> = {
  'unknown-node': 'blockDrafts.opUnknownNode',
  'unknown-place': 'blockDrafts.opUnknownPlace',
  'protected-attr': 'blockDrafts.opProtectedAttr',
  'nodes-through-set': 'blockDrafts.opNodesThroughSet',
  'duplicate-id': 'blockDrafts.opDuplicateId',
  'missing-id': 'blockDrafts.opMissingId',
  'into-itself': 'blockDrafts.opIntoItself',
  'protected-field': 'blockDrafts.opProtectedField',
  'state-taken': 'blockDrafts.opStateTaken',
  root: 'blockDrafts.opRoot',
  'not-a-block': 'blockDrafts.opNotABlock',
};

const sourceErrors = (problems: SourceProblem[]): ValidationError[] =>
  problems.map((found) => ({
    path: `source:${found.line}:${found.column}`,
    message: translate(sourceKeys[found.code], { line: found.line }),
  }));

const opError = (error: OpError): ValidationError => ({
  path: error.node ? `ops.${error.node}` : 'ops',
  message: translate(opKeys[error.code], { node: error.node ?? '' }),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const json = (c: Context, status: 409 | 410 | 413, body: Record<string, unknown>) =>
  c.json({ status, ...body }, status, { 'content-type': 'application/problem+json' });

const bytes = (text: string) => new TextEncoder().encode(text).length;

const sizeLimit = `${blockSourceMaxBytes / 1024} KiB`;

class LostRace extends Error {}

const publicEntry = ({ inverse: _inverse, ...entry }: DraftEntry): DraftEntry => entry;

const withoutVersion = (definition: BlockDoc): BlockDoc => {
  const metadata = isRecord(definition.metadata) ? { ...definition.metadata } : undefined;
  if (metadata) delete metadata.version;
  return metadata ? { ...definition, metadata } : definition;
};

const sameElement = (definition: BlockDoc, tenant: string, id: string) => {
  const metadata = isRecord(definition.metadata) ? definition.metadata : {};
  return definition.kind === 'Block' && metadata.tenant === tenant && metadata.id === id;
};

const opsRequestOf = (body: unknown): OpsRequest | ValidationError[] => {
  if (!isRecord(body)) return [{ path: 'draft', message: t('blockDrafts.mustBeDraft') }];
  const errors: ValidationError[] = [
    ...(typeof body.draft === 'string' && body.draft.length <= 64
      ? []
      : [{ path: 'draft', message: t('blockDrafts.mustBeDraft') }]),
    ...(Number.isInteger(body.revision) && (body.revision as number) >= 0
      ? []
      : [{ path: 'revision', message: t('blockDrafts.mustBeRevision') }]),
    ...(Array.isArray(body.ops) &&
    body.ops.length <= maxOpsPerRequest &&
    body.ops.every((op) => isRecord(op) && typeof op.op === 'string')
      ? []
      : [{ path: 'ops', message: t('blockDrafts.mustBeOps', { max: maxOpsPerRequest }) }]),
    ...(body.source === undefined || typeof body.source === 'string'
      ? []
      : [{ path: 'source', message: t('blockDrafts.mustBeText') }]),
    ...(body.client === undefined || (typeof body.client === 'string' && body.client.length <= 64)
      ? []
      : [{ path: 'client', message: t('blockDrafts.mustBeText') }]),
  ];
  if (errors.length > 0) return errors;
  return {
    draft: body.draft as string,
    revision: body.revision as number,
    ops: body.ops as Op[],
    ...(body.source === undefined ? {} : { source: body.source as string }),
    ...(body.client === undefined ? {} : { client: body.client as string }),
  };
};

const view = (draft: BlockDraft, problems: ValidationError[]) => ({
  draft: draft.draft,
  block: draft.block,
  revision: draft.revision,
  baseVersion: draft.baseVersion,
  source: draft.source,
  definition: draft.definition,
  updatedBy: draft.updatedBy,
  updatedAt: draft.updatedAt,
  problems,
});

export const blockDraftsModule: PlatformModuleFactory = (deps) => {
  const store = deps.blockDrafts;
  const now = () => new Date().toISOString();

  const problemsOf = (definition: BlockDoc): ValidationError[] => {
    const validated = validateDefinition(definition, deps.plugins);
    return [
      ...idProblems(definition),
      ...(validated.ok ? newEditionProblems(validated.definition) : validated.errors),
    ];
  };

  return {
    id: 'block-drafts',
    handlers: routeOnlyActions([
      blockDraftStartAction,
      blockDraftEditAction,
      blockDraftDiscardAction,
    ]),
    mount: (app, mounted) => {
      const studio = requireFlag(mounted, 'blockStudio');

      const member = async (c: Context) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return { response: problem(c, 401, t('problems.unauthorized')) };
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
        if ('response' in entered) return { response: entered.response };
        return { principal: entered.principal, tenant };
      };

      const own = async (c: Context) => {
        const guard = await member(c);
        if (guard.response) return guard;
        const publisher = c.req.param('publisher') ?? '';
        if (publisher !== guard.tenant)
          return { response: problem(c, 404, t('blockDrafts.notFound')) };
        return { ...guard, id: c.req.param('id') ?? '' };
      };

      const authorOf = (guard: { principal: Principal }) =>
        actorOf(guard.principal.actor ?? guard.principal);

      const moveBase = async (
        tenant: string,
        block: string,
        draft: string,
        version: number,
        author: string,
      ) => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const current = await store.get(tenant, block);
          if (!current || current.draft !== draft) return;
          const at = now();
          const entry: DraftEntry = {
            revision: current.revision + 1,
            ops: [],
            sourceReplaced: false,
            by: author,
            at,
          };
          const next = { ...current, revision: entry.revision, baseVersion: version };
          if (await store.advance(next, entry, current.revision)) return;
        }
      };

      const gone = (c: Context) =>
        json(c, 410, {
          type: blockDraftGoneType,
          title: t('blockDrafts.gone'),
          detail: t('blockDrafts.goneDetail'),
          ok: false,
          reason: 'gone',
        });

      const audited = async <T>(
        c: Context,
        principal: Principal,
        action: string,
        data: ActionInput,
        work: AdminWork<T>,
      ) => {
        try {
          const done = await mounted.admin.within(principal, action, data, work);
          c.header('genai-task', done.task);
          return { value: done.value };
        } catch (error) {
          if (error instanceof AdminRefused) {
            c.header('genai-task', error.task);
            return { response: refusedBy(c, error) };
          }
          throw error;
        }
      };

      app.get('/tenants/:tenant/block-drafts', studio, async (c) => {
        const guard = await member(c);
        if (guard.response) return guard.response;
        const drafts = await store.list(guard.tenant);
        return c.json({
          data: drafts.map((draft) => ({
            draft: draft.draft,
            block: draft.block,
            revision: draft.revision,
            baseVersion: draft.baseVersion,
            updatedBy: draft.updatedBy,
            updatedAt: draft.updatedAt,
          })),
        });
      });

      app.get(draftPath, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const draft = await store.get(guard.tenant, guard.id);
        if (!draft) return problem(c, 404, t('blockDrafts.notFound'));
        return c.json(view(draft, problemsOf(draft.definition)));
      });

      app.post(draftPath, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const existing = await store.get(guard.tenant, guard.id);
        if (existing) return c.json(view(existing, problemsOf(existing.definition)), 200);
        const body = (await c.req.json().catch(() => ({}))) as { source?: unknown };
        if (body.source !== undefined && typeof body.source !== 'string')
          return problem(c, 422, t('blockDrafts.invalidRequest'), {
            errors: [{ path: 'source', message: t('blockDrafts.mustBeText') }],
          });
        const latest = await deps.definitions.get('Block', guard.tenant, guard.id);
        const text =
          typeof body.source === 'string'
            ? body.source
            : latest
              ? (latest.files[blockSourcePath] ??
                emitSource(withoutVersion(latest.definition as unknown as BlockDoc)))
              : undefined;
        if (text === undefined) return problem(c, 404, t('problems.blockNotFound'));
        const parsed = parseSource(text);
        if (!parsed.ok)
          return problem(c, 422, t('blockDrafts.invalidSource'), {
            errors: sourceErrors(parsed.problems),
          });
        if (!sameElement(parsed.definition, guard.tenant, guard.id))
          return problem(c, 422, t('blockDrafts.wrongElement'), {
            errors: [{ path: 'metadata', message: t('blockDrafts.wrongElement') }],
          });
        const state = sourceWithIds({ definition: parsed.definition, source: text });
        if (bytes(state.source) > blockSourceMaxBytes)
          return problem(c, 422, t('blockDrafts.sourceTooLarge'), {
            errors: [{ path: 'source', message: t('blockDrafts.sourceTooLarge') }],
          });
        const draft: BlockDraft = {
          tenant: guard.tenant,
          block: guard.id,
          draft: randomUUID(),
          revision: 0,
          baseVersion: latest?.version ?? 0,
          source: state.source,
          definition: state.definition,
          updatedBy: actorOf(guard.principal.actor ?? guard.principal),
          updatedAt: now(),
        };
        const started = await audited(
          c,
          guard.principal,
          blockDraftStartAction,
          {
            tenant: guard.tenant,
            id: guard.id,
            reason: changeReasonOf(c)?.trim() ?? '',
            version: draft.baseVersion,
          },
          async () => {
            const created = await store.create(draft);
            return { value: created, target: `block-draft:${guard.id}` };
          },
        );
        if (started.response) return started.response;
        const current = started.value ? draft : await store.get(guard.tenant, guard.id);
        if (!current) return problem(c, 404, t('blockDrafts.notFound'));
        return c.json(view(current, problemsOf(current.definition)), started.value ? 201 : 200);
      });

      app.post(`${draftPath}/ops`, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const request = opsRequestOf(await c.req.json().catch(() => undefined));
        if (Array.isArray(request))
          return problem(c, 400, t('blockDrafts.invalidRequest'), { errors: request });
        const by = actorOf(guard.principal.actor ?? guard.principal);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const current = await store.get(guard.tenant, guard.id);
          if (!current || current.draft !== request.draft) return gone(c);
          const missed =
            request.revision < current.revision
              ? await store.since(guard.tenant, guard.id, current.draft, request.revision)
              : [];
          const at = now();
          const answer = answerOps(
            { draft: current.draft, revision: current.revision, state: current },
            missed,
            request,
            { by, at },
          );
          if ('invalid' in answer)
            return problem(c, 422, t('blockDrafts.invalidOps'), {
              errors: [opError(answer.invalid)],
            });
          const { response, next, entry } = answer;
          if (!response.ok)
            return response.reason === 'gone'
              ? gone(c)
              : json(c, 409, {
                  type: blockDraftConflictType,
                  title: t('blockDrafts.conflict'),
                  ...response,
                });
          if (!next || !entry) return gone(c);
          if (!sameElement(next.state.definition, guard.tenant, guard.id))
            return problem(c, 422, t('blockDrafts.invalidOps'), {
              errors: [{ path: 'ops', message: t('blockDrafts.opProtectedField') }],
            });
          if (bytes(next.state.source) > blockSourceMaxBytes)
            return json(c, 413, {
              type: blockDraftTooLargeType,
              title: t('blockDrafts.tooLarge', { limit: sizeLimit }),
            });
          try {
            const saved = await audited(
              c,
              guard.principal,
              blockDraftEditAction,
              {
                tenant: guard.tenant,
                id: guard.id,
                reason: '',
              },
              async () => {
                const advanced = await store.advance(
                  {
                    ...current,
                    revision: next.revision,
                    source: next.state.source,
                    definition: next.state.definition,
                    updatedBy: by,
                    updatedAt: at,
                  },
                  entry,
                  current.revision,
                );
                if (!advanced) throw new LostRace();
                return {
                  value: next.revision,
                  target: `block-draft:${guard.id}`,
                  audit: { revision: next.revision, ops: entry.ops.length },
                };
              },
            );
            if (saved.response) return saved.response;
            return c.json({ ...response, problems: problemsOf(next.state.definition) });
          } catch (error) {
            if (!(error instanceof LostRace)) throw error;
          }
        }
        return json(c, 409, { type: blockDraftStaleType, title: t('blockDrafts.stale') });
      });

      app.get(`${draftPath}/ops`, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const current = await store.get(guard.tenant, guard.id);
        const draft = c.req.query('draft');
        if (!current || current.draft !== draft) return gone(c);
        const since = Number(c.req.query('since') ?? '0');
        if (!Number.isInteger(since) || since < 0)
          return problem(c, 400, t('blockDrafts.invalidRequest'), {
            errors: [{ path: 'since', message: t('blockDrafts.mustBeRevision') }],
          });
        const entries = await store.since(guard.tenant, guard.id, current.draft, since);
        return c.json({ revision: current.revision, data: entries.map(publicEntry) });
      });

      app.post(`${draftPath}/publish`, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const body = (await c.req.json().catch(() => ({}))) as {
          draft?: unknown;
          revision?: unknown;
        };
        const current = await store.get(guard.tenant, guard.id);
        if (!current || current.draft !== body.draft) return gone(c);
        if (body.revision !== current.revision)
          return json(c, 409, {
            type: blockDraftStaleType,
            title: t('blockDrafts.stale'),
            errors: [{ path: 'revision', message: t('blockDrafts.stale') }],
          });
        const outdated = (latestVersion: number) =>
          json(c, 409, {
            type: blockDraftOutdatedType,
            title: t('blockDrafts.outdated'),
            detail: t('blockDrafts.outdatedDetail', {
              base: current.baseVersion,
              latest: latestVersion,
            }),
            baseVersion: current.baseVersion,
            latestVersion,
          });
        const latest = await deps.definitions.get('Block', guard.tenant, guard.id);
        if ((latest?.version ?? 0) > current.baseVersion) return outdated(latest?.version ?? 0);
        const unpublishable = blockPublisherProblems(current.definition, guard.principal);
        if (unpublishable.length > 0) return sharingRefused(c, unpublishable);
        const kept = Object.fromEntries(
          Object.entries(latest?.files ?? {}).filter(([name]) => name !== blockSourcePath),
        );
        const result = await mounted.admin.publish(guard.principal, {
          definition: current.definition,
          files: { ...kept, [blockSourcePath]: current.source },
          reason: changeReasonOf(c) ?? '',
          expectedLatest: current.baseVersion,
        });
        c.header('genai-task', result.task);
        if (!result.ok && result.type === shareOperatorOnlyType)
          return sharingRefused(c, result.errors);
        if (!result.ok && result.conflict)
          return outdated(
            (await deps.definitions.get('Block', guard.tenant, guard.id))?.version ?? 0,
          );
        if (!result.ok)
          return problem(c, 422, t('problems.invalidDefinition'), { errors: result.errors });
        const version = result.value.version;
        const ended = await store.remove(guard.tenant, guard.id, current.draft, current.revision);
        if (!ended) await moveBase(guard.tenant, guard.id, current.draft, version, authorOf(guard));
        return c.json(
          {
            block: guard.id,
            version,
            publishedAt: result.value.publishedAt,
            files: Object.keys(result.value.files),
            draftKept: !ended,
          },
          201,
        );
      });

      app.delete(draftPath, studio, async (c) => {
        const guard = await own(c);
        if (guard.response) return guard.response;
        const current = await store.get(guard.tenant, guard.id);
        const draft = c.req.query('draft');
        if (!current || (draft !== undefined && current.draft !== draft))
          return problem(c, 404, t('blockDrafts.notFound'));
        const removed = await audited(
          c,
          guard.principal,
          blockDraftDiscardAction,
          {
            tenant: guard.tenant,
            id: guard.id,
            reason: changeReasonOf(c)?.trim() ?? '',
            revision: current.revision,
          },
          async () => ({
            value: await store.remove(guard.tenant, guard.id, current.draft),
            target: `block-draft:${guard.id}`,
          }),
        );
        if (removed.response) return removed.response;
        if (!removed.value) return problem(c, 404, t('blockDrafts.notFound'));
        return c.json({ block: guard.id, discarded: true });
      });
    },
  };
};
