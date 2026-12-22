import { sourceLinkRules, type Principal } from '@genai/contracts';
import { tenantSecretNamePattern } from '@genai/composition';
import type { ActorNames } from './actor-names.js';
import { testCase, testSet, type TestSet, type TestSetStore } from '@genai/eval';
import { guardrailSchemas, ruleKinds } from '@genai/guardrails';
import {
  previewRowsDefault,
  previewRowsMax,
  sourcePreviewSpec,
  type DatabaseConnection,
} from '@genai/ingest';
import { fieldFills } from '@genai/jobs';
import {
  datasetLicence,
  datasetSourceOwner,
  filterValueTypes,
  KnowledgeError,
  type ConversionState,
  type DatasetDraft,
  type DatasetLicence,
  type DatasetSourceOwner,
  type FieldFilter,
  type IndexWriterRouter,
  type KnowledgeAdapter,
} from '@genai/port-knowledge';
import { residencies, type Residency } from '@genai/port-model';
import type { Context, Env, Hono, Schema } from 'hono';
import { z } from 'zod';
import { enterTenant, tenantAccess } from './access.js';
import {
  isEngineSwitchPublisher,
  type Admin,
  type AdminHandler,
  type AdminOutcome,
} from './admin.js';
import {
  catalogKinds,
  datasetSearchScopes,
  type CatalogItem,
  type CatalogKind,
  type CatalogRegistry,
  type DatasetSearchScope,
  unknownDatasetFields,
} from './catalog-registry.js';
import { platformScope } from './config-store.js';
import { keyReachesDataset } from './tenant-gate.js';
import {
  pipelineOffMessage,
  unboundedKudos,
  unboundedKudosMessage,
  type IngestionService,
  type IngestionTarget,
  type Pipeline,
} from './ingestion.js';
import type { EngineDescription } from './knowledge-engines.js';
import { rightRefused, seesUsage, type Right } from './rights.js';
import type { GateRegistry, GuardrailRuleRegistry, ScopedResult } from './scoped-registry.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { negotiate } from '@genai/i18n';
import { t, translateMessage, translateRunError } from './i18n/index.js';
import type { DatasetReader } from './dataset-readers.js';
import { sendDatasetDrop } from './dataset-delete.js';
import { licenceLabel } from './dataset-licences.js';
import { datasetStatus } from './dataset-status.js';
import { reportWithoutFolders, sourceOfRun } from './document-parts.js';
import {
  endpointNotAllowedType,
  endpointRefusal,
  endpointSource,
  endpointSourceConnection,
  endpointSourceId,
  endpointSourceSecret,
  type EndpointSourceDeps,
} from './endpoint-source.js';
import { candidateRelease, tenantModelRefusal } from './model-access.js';
import { effectiveResidency, locationOf } from './residency.js';
import { datasetEffective } from './catalog-health.js';

export interface ConfigDeps {
  catalog: CatalogRegistry;
  gates: GateRegistry;
  rules: GuardrailRuleRegistry;
  ingestion: IngestionService;
  testSets: TestSetStore;
  testSetTaken?: (tenant: string, id: string) => Promise<boolean>;
  engines: () => EngineDescription[];
  adapters: KnowledgeAdapter[];
  writers?: IndexWriterRouter;
  embeddingResidency?: (model: string) => Residency | undefined;
  documentCount?: (input: {
    dataset: string;
    tenant: string;
    principal: Principal;
  }) => Promise<number | undefined>;
  /** A dataset's conversion counts on the knowledge server; undefined where its engine keeps none (issue 921). */
  conversionState?: (input: {
    dataset: string;
    tenant: string;
    principal: Principal;
    /** A platform dataset, read as the first tenant it is shared with when it lists them. */
    platform?: boolean;
  }) => Promise<ConversionState | undefined>;
  connectorConnection?: (
    tenant: string,
    dataset: string,
    pipeline: string,
  ) => Promise<DatabaseConnection | undefined>;
  gateProblem?: (gate: string, metric: string) => string | undefined;
  usedBy?: (dataset: string) => Promise<DatasetReader[]>;
  usedByCounts?: (tenant: string) => Promise<Map<string, number>>;
  endpointSources?: EndpointSourceDeps;
  names?: Pick<ActorNames, 'namesOf'>;
}

export const ingestionTarget = (item: CatalogItem): IngestionTarget => ({
  dataset: item.id,
  endpoint: String(item.spec.endpoint),
  collections:
    (item.spec.options as { collections?: Record<string, string> } | undefined)?.collections ?? {},
});

type Problem = { path: string; message: string };

const actor = (p: Principal) => `${p.kind}:${p.issuer}:${p.subject}`;

const mayWrite = (principal: Principal, scope: string) =>
  principal.kind === 'operator' || (scope !== platformScope && principal.tenant === scope);

const refused = (target: string, message: string): AdminOutcome => ({
  ok: false,
  errors: [{ path: 'principal', message }],
  target,
});

const fromScoped = <T>(
  result: ScopedResult<T>,
  target: string,
  audit: Record<string, unknown>,
): AdminOutcome =>
  result.ok
    ? { ok: true, value: result.value, target: `${target}@${result.value.version}`, audit }
    : { ok: false, errors: result.errors, target };

const scopeOf = (input: Record<string, unknown>) => String(input.scope ?? platformScope);

const phraseModelErrors = (
  catalog: Pick<CatalogRegistry, 'get'>,
  spec: unknown,
  tenant: string,
) => {
  const phrases = (spec as { phrases?: Record<string, unknown> } | undefined)?.phrases;
  return (['model', 'fallbackModel'] as const).flatMap((field) => {
    const model = phrases?.[field];
    const message =
      typeof model === 'string' ? tenantModelRefusal(catalog, model, tenant) : undefined;
    return message ? [{ path: `spec.phrases.${field}`, message }] : [];
  });
};

const releaseKept = (
  kind: CatalogKind,
  scope: string,
  before: { spec: Record<string, unknown> } | undefined,
  input: Record<string, unknown>,
) => {
  const spec = input.spec;
  if (kind !== 'model' || scope !== platformScope || !spec || typeof spec !== 'object') return spec;
  const { release, ...rest } = spec as Record<string, unknown>;
  if (input.release === true) return rest;
  return before?.spec.release === candidateRelease || release === candidateRelease
    ? { ...rest, release: candidateRelease }
    : rest;
};
const ifVersionOf = (input: Record<string, unknown>) =>
  typeof input.ifVersion === 'number' ? { ifVersion: input.ifVersion } : {};

const nextSet = (
  current: TestSet | undefined,
  input: Record<string, unknown>,
  tenant: string,
): { ok: true; set: TestSet } | { ok: false; errors: Problem[] } => {
  const op = String(input.op);
  const body = (input.body ?? {}) as Record<string, unknown>;
  const id = String(input.id ?? '');
  if (op === 'create' && current)
    return { ok: false, errors: [{ path: 'id', message: `test set ${id} already exists` }] };
  if (op !== 'create' && !current)
    return { ok: false, errors: [{ path: 'id', message: `no test set ${id}` }] };
  const base = current?.spec.cases ?? [];
  let cases: unknown[] = base;
  if (op === 'create' || (op === 'update' && body.cases !== undefined))
    cases = (body.cases as unknown[]) ?? [];
  if (op === 'put-case') {
    const caseId = String(input.caseId);
    const parsed = testCase.safeParse({ ...(body as object), id: caseId });
    if (!parsed.success)
      return {
        ok: false,
        errors: parsed.error.issues.map((i) => ({
          path: ['case', ...i.path.map(String)].join('.'),
          message: i.message,
        })),
      };
    const at = base.findIndex((c) => c.id === caseId);
    cases = at < 0 ? [...base, parsed.data] : base.map((c, i) => (i === at ? parsed.data : c));
  }
  if (op === 'delete-case') {
    const caseId = String(input.caseId);
    if (!base.some((c) => c.id === caseId))
      return { ok: false, errors: [{ path: 'case', message: `no case ${caseId}` }] };
    cases = base.filter((c) => c.id !== caseId);
  }
  const spec = {
    ...(current?.spec ?? {}),
    ...(op === 'create' || op === 'update'
      ? Object.fromEntries(
          ['service', 'corpus', 'provenance', 'evaluators']
            .filter((k) => body[k] !== undefined)
            .map((k) => [k, body[k]]),
        )
      : {}),
    cases,
  };
  const parsed = testSet.safeParse({
    apiVersion: 'genai/v1',
    kind: 'TestSet',
    metadata: {
      tenant,
      id,
      name:
        (op === 'create' || op === 'update' ? (body.name as string | undefined) : undefined) ??
        current?.metadata.name,
      version: (current?.metadata.version ?? 0) + 1,
    },
    spec,
  });
  return parsed.success
    ? { ok: true, set: parsed.data }
    : {
        ok: false,
        errors: parsed.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      };
};

export const configAdminHandlers = (deps: ConfigDeps): Record<string, AdminHandler> => ({
  'platform.catalog.publish': async (input, principal) => {
    const scope = scopeOf(input);
    const kind = String(input.kind) as CatalogKind;
    const target = `catalog:${kind}/${deps.catalog.qualify(scope, String(input.id))}`;
    if (!mayWrite(principal, scope))
      return refused(
        target,
        scope === platformScope
          ? 'only operators change the platform catalog'
          : 'only the tenant or an operator changes its catalog',
      );
    const before = deps.catalog.get(kind, deps.catalog.qualify(scope, String(input.id)));
    const result = await deps.catalog.publish({
      kind,
      scope,
      id: String(input.id),
      spec: releaseKept(kind, scope, before, input),
      by: actor(principal),
      reason: input.reason,
      ...ifVersionOf(input),
      ...(input.engineSwitch === true && isEngineSwitchPublisher(principal)
        ? { movedBySwitch: true }
        : {}),
      ...(Array.isArray(input.fields) ? { fields: input.fields.map(String) } : {}),
    });
    if (!result.ok)
      return {
        ok: false,
        errors: result.errors,
        target,
        ...(result.conflict ? { conflict: true } : {}),
      };
    return {
      ok: true,
      value: result.item,
      target: `${target}@${result.item.version}`,
      audit: {
        scope,
        kind,
        before: before?.spec ?? null,
        after: result.item.spec,
        ...(input.release === true ? { matrixRun: input.matrixRun ?? false } : {}),
      },
    };
  },
  'platform.catalog.delete': async (input, principal) => {
    const scope = scopeOf(input);
    const kind = String(input.kind) as CatalogKind;
    const target = `catalog:${kind}/${deps.catalog.qualify(scope, String(input.id))}`;
    if (!mayWrite(principal, scope))
      return refused(target, 'not allowed to remove this catalog entry');
    const id = deps.catalog.qualify(scope, String(input.id));
    const onKnowledgeServer = kind === 'dataset' && deps.catalog.datasetOnKnowledgeServer(id);
    const remove = async () => {
      const result = await deps.catalog.remove({
        kind,
        scope,
        id: String(input.id),
        by: actor(principal),
        reason: input.reason,
        ...ifVersionOf(input),
      });
      if (!result.ok) return { ok: false as const, errors: result.errors, target };
      if (onKnowledgeServer) await sendDatasetDrop(deps, scope, result.item.id);
      return {
        ok: true as const,
        value: { deleted: result.item.id },
        target,
        audit: { scope, kind },
      };
    };
    if (!onKnowledgeServer) return remove();
    // Its drop removes the dataset's data from the knowledge database, so it waits, as a dataset
    // delete does, until no run of the dataset is open, and holds new runs off meanwhile.
    const release = await deps.ingestion.hold(id, actor(principal), String(input.reason ?? ''));
    if (!release)
      return {
        ok: false,
        conflict: true,
        errors: [{ path: 'id', message: t('problems.datasetDeleting') }],
        target,
      };
    try {
      const running = await deps.ingestion.openRuns(scope, id);
      if (running.length > 0)
        return {
          ok: false,
          conflict: true,
          errors: running.map((run) => ({
            path: 'executions',
            message: t('problems.datasetRunOpen', { run }),
          })),
          target,
        };
      return await remove();
    } finally {
      await release();
    }
  },
  'platform.gate.save': async (input, principal) => {
    const scope = scopeOf(input);
    const id = String(input.id);
    const target = `gate:${scope}/${id}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to change this gate');
    const metric = (input.spec as { metric?: unknown } | undefined)?.metric;
    const problem = typeof metric === 'string' ? deps.gateProblem?.(id, metric) : undefined;
    if (problem) return { ok: false, errors: [{ path: 'metric', message: problem }], target };
    const result = await deps.gates.save({
      scope,
      id,
      spec: { ...((input.spec ?? {}) as object), id },
      mandatory: input.mandatory === true,
      by: actor(principal),
      reason: input.reason,
      ...ifVersionOf(input),
    });
    return fromScoped(result, target, { scope, mandatory: input.mandatory === true });
  },
  'platform.gate.delete': async (input, principal) => {
    const scope = scopeOf(input);
    const target = `gate:${scope}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to remove this gate');
    return fromScoped(
      await deps.gates.remove({
        scope,
        id: String(input.id),
        by: actor(principal),
        reason: input.reason,
      }),
      target,
      { scope },
    );
  },
  'platform.guardrail-rule.save': async (input, principal) => {
    const scope = scopeOf(input);
    const id = String(input.id);
    const target = `guardrail-rule:${scope}/${id}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to change this rule');
    const result = await deps.rules.save({
      scope,
      id,
      spec: input.spec,
      mandatory: input.mandatory === true,
      by: actor(principal),
      reason: input.reason,
      ...ifVersionOf(input),
    });
    return fromScoped(result, target, { scope, mandatory: input.mandatory === true });
  },
  'platform.guardrail-rule.delete': async (input, principal) => {
    const scope = scopeOf(input);
    const target = `guardrail-rule:${scope}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to remove this rule');
    return fromScoped(
      await deps.rules.remove({
        scope,
        id: String(input.id),
        by: actor(principal),
        reason: input.reason,
      }),
      target,
      { scope },
    );
  },
  'platform.pipeline.save': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to change this pipeline');
    const modelErrors =
      scope === platformScope ? [] : phraseModelErrors(deps.catalog, input.spec, scope);
    if (modelErrors.length) return { ok: false, errors: modelErrors, target };
    const result = await deps.ingestion.save({
      scope,
      dataset,
      id: String(input.id),
      spec: input.spec,
      by: actor(principal),
      reason: input.reason,
      ...ifVersionOf(input),
    });
    return result.ok
      ? {
          ok: true,
          value: {
            ...result.value,
            nextRunAt: await deps.ingestion.nextRunAt(scope, result.value),
          },
          target: `${target}@${result.value.version}`,
          audit: { scope },
        }
      : { ok: false, errors: result.errors, target };
  },
  'platform.pipeline.delete': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to remove this pipeline');
    const result = await deps.ingestion.removeWithDocuments({
      scope,
      dataset,
      id: String(input.id),
      by: actor(principal),
      reason: input.reason,
      principal,
    });
    return result.ok
      ? {
          ok: true,
          value: {
            deleted: result.value.id,
            ...(result.run ? { execution: result.run.id } : {}),
          },
          target,
          audit: { scope, ...(result.run ? { execution: result.run.id } : {}) },
        }
      : {
          ok: false,
          errors: result.errors,
          target,
          ...(result.conflict ? { conflict: true as const } : {}),
        };
  },
  'platform.pipeline.execute': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to run this pipeline');
    const pipeline = await deps.ingestion.get(scope, dataset, String(input.id));
    if (!pipeline)
      return {
        ok: false,
        errors: [{ path: 'id', message: `no pipeline ${String(input.id)}` }],
        target,
      };
    const item = deps.catalog.get('dataset', dataset);
    if (!item)
      return { ok: false, errors: [{ path: 'dataset', message: `no dataset ${dataset}` }], target };
    const started = await deps.ingestion.execute({
      pipeline,
      target: ingestionTarget(item),
      by: actor(principal),
      principal,
      ...(input.tenant ? { tenant: String(input.tenant) } : {}),
    });
    return started.ok
      ? { ok: true, value: started.value, target, audit: { scope, execution: started.value.id } }
      : {
          ok: false,
          errors: started.errors,
          target,
          ...(started.conflict ? { conflict: true as const } : {}),
        };
  },
  'platform.pipeline.cancel': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to run this pipeline');
    const cancelled = await deps.ingestion.cancel({
      dataset,
      execution: String(input.execution),
      by: actor(principal),
    });
    return cancelled.ok
      ? {
          ok: true,
          value: cancelled.value,
          target,
          audit: { scope, execution: cancelled.value.id },
        }
      : { ok: false, errors: cancelled.errors, target, conflict: true as const };
  },
  'platform.knowledge.fields': async (input, principal) => {
    const dataset = String(input.dataset);
    const fill = String(input.fill ?? '');
    const target = `dataset:${dataset}`;
    if (principal.kind !== 'operator') return refused(target, 'only an operator refreshes fields');
    if (!(fieldFills as readonly string[]).includes(fill))
      return {
        ok: false,
        errors: [{ path: 'fill', message: `fill must be one of ${fieldFills.join(', ')}` }],
        target,
      };
    if ((await deps.ingestion.openRuns(scopeOf(input), dataset)).length > 0)
      return {
        ok: false,
        conflict: true,
        errors: [
          { path: 'dataset', message: 'a run of the dataset is open; refresh after it ends' },
        ],
        target,
      };
    await deps.ingestion.refreshFields({ tenant: platformScope, dataset, fill });
    return {
      ok: true,
      value: { dataset, fill, status: 'sent' },
      target,
      audit: { scope: scopeOf(input), fill },
    };
  },
  'platform.pipeline.approve': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to approve this run');
    const approved = await deps.ingestion.approve({
      scope,
      dataset,
      pipeline: String(input.id),
      execution: String(input.execution),
      by: actor(principal),
      principal,
    });
    return approved.ok
      ? { ok: true, value: approved.value, target, audit: { scope, execution: approved.value.id } }
      : {
          ok: false,
          errors: approved.errors,
          target,
          ...(approved.conflict ? { conflict: true as const } : {}),
        };
  },
  'platform.jobs.redrive': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to send this run back');
    const sent = await deps.ingestion.redrive({
      scope,
      dataset,
      pipeline: String(input.id),
      execution: String(input.execution),
      by: actor(principal),
      reason: String(input.reason ?? ''),
      principal,
    });
    return sent.ok
      ? { ok: true, value: sent.value, target, audit: { scope, execution: sent.value.id } }
      : {
          ok: false,
          errors: sent.errors,
          target,
          ...(sent.conflict ? { conflict: true as const } : {}),
        };
  },
  'platform.jobs.readmit': async (input, principal) => {
    const scope = scopeOf(input);
    const dataset = String(input.dataset);
    const target = `pipeline:${dataset}/${String(input.id)}`;
    if (!mayWrite(principal, scope)) return refused(target, 'not allowed to admit this run again');
    const admitted = await deps.ingestion.readmit({
      dataset,
      pipeline: String(input.id),
      execution: String(input.execution),
      by: actor(principal),
      principal,
    });
    return admitted.ok
      ? { ok: true, value: admitted.value, target, audit: { scope, execution: admitted.value.id } }
      : { ok: false, errors: admitted.errors, target, conflict: true as const };
  },
  'platform.testset.save': async (input, principal) => {
    const tenant = input.tenant;
    const id = String(input.id ?? '');
    const target = `test-set:${tenant}/${id}`;
    if (!mayWrite(principal, tenant))
      return refused(target, 'only the tenant or an operator changes its test sets');
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(id))
      return { ok: false, errors: [{ path: 'id', message: 'not a valid id' }], target };
    const current = await deps.testSets.get(tenant, id);
    if (input.op === 'create' && !current && (await deps.testSetTaken?.(tenant, id)))
      return {
        ok: false,
        errors: [{ path: 'id', message: `test set ${id} already exists` }],
        target,
      };
    const next = nextSet(current, input, tenant);
    if (!next.ok) return { ok: false, errors: next.errors, target };
    await deps.testSets.put(next.set);
    return {
      ok: true,
      value: next.set,
      target: `${target}@${next.set.metadata.version}`,
      audit: {
        op: input.op,
        cases: next.set.spec.cases.length,
        ...(input.caseId ? { case: input.caseId } : {}),
      },
    };
  },
});

const indexBody = z.strictObject({
  endpoint: z.string().min(1),
  collections: z.record(z.string(), z.string()).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

export const datasetFields = z.strictObject({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().min(1).nullable().optional().describe('null clears it'),
  aliases: z.array(z.string().min(1)).default([]),
  residency: z.enum(residencies),
  index: indexBody.optional(),
  collection: indexBody.optional(),
  endpoint: z.string().min(1).optional(),
  embedding: z
    .strictObject({
      model: z.string().min(1),
      dimensions: z.number().int().positive(),
      residency: z.enum(residencies).optional(),
    })
    .transform(({ model, dimensions }) => ({ model, dimensions }))
    .optional(),
  facets: z.array(z.string().min(1)).optional(),
  filters: z.record(z.string(), z.unknown()).default({}),
  valueTypes: z.record(z.string(), z.enum(filterValueTypes)).optional(),
  maxFacetValues: z.number().int().positive().max(1000).optional(),
  links: z.enum(sourceLinkRules).optional(),
  searchScope: z.enum(datasetSearchScopes).optional(),
  licence: datasetLicence.nullable().optional().describe('null clears it'),
  sourceOwner: datasetSourceOwner.nullable().optional().describe('null clears it'),
});

const datasetBody = datasetFields.transform(({ collection, index, endpoint, ...rest }, ctx) => {
  const chosen = index ?? collection ?? (endpoint ? { endpoint } : undefined);
  if (!chosen) {
    ctx.addIssue({ code: 'custom', path: ['index'], message: 'an index is required' });
    return z.NEVER;
  }
  return { ...rest, index: chosen };
});
type DatasetBody = z.infer<typeof datasetBody>;

const licenceView = (stored: unknown) => {
  if (!stored) return {};
  const licence = stored as DatasetLicence;
  const label = licence.status === 'licensed' ? licenceLabel(licence.url) : undefined;
  return { licence: { ...licence, ...(label ? { label } : {}) } };
};

export const datasetView = (item: CatalogItem) => {
  const spec = item.spec;
  const { collections, maxFacetValues, ...options } = (spec.options ?? {}) as Record<
    string,
    unknown
  >;
  const filters = (spec.filters ?? {}) as Record<string, unknown>;
  const index = {
    endpoint: spec.endpoint,
    ...(collections ? { collections } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
  };
  return {
    id: item.scope === platformScope ? item.id : item.id.slice(item.scope.length + 1),
    fullId: item.id,
    scope: item.scope,
    origin: item.origin,
    version: item.version,
    name: (spec.name as string | undefined) ?? item.id,
    ...(spec.description ? { description: spec.description } : {}),
    aliases: (spec.aliases as string[] | undefined) ?? [],
    residency: spec.residency,
    index,
    collection: index,
    ...(spec.embedding ? { embedding: spec.embedding } : {}),
    facets: (spec.facets as string[] | undefined) ?? Object.keys(filters),
    filters,
    ...(spec.valueTypes ? { valueTypes: spec.valueTypes } : {}),
    ...(maxFacetValues !== undefined ? { maxFacetValues } : {}),
    ...(spec.links ? { links: spec.links } : {}),
    ...licenceView(spec.licence),
    ...(spec.sourceOwner ? { sourceOwner: spec.sourceOwner as DatasetSourceOwner } : {}),
    ...(item.scope === platformScope
      ? {}
      : { searchScope: (spec.searchScope as DatasetSearchScope | undefined) ?? 'tenant' }),
  };
};

const specFieldsOf: Record<string, string[]> = {
  name: ['name'],
  description: ['description'],
  aliases: ['aliases'],
  residency: ['residency'],
  index: ['endpoint', 'options'],
  collection: ['endpoint', 'options'],
  endpoint: ['endpoint'],
  embedding: ['embedding'],
  facets: ['facets', 'filters'],
  filters: ['filters'],
  valueTypes: ['valueTypes'],
  maxFacetValues: ['options'],
  links: ['links'],
  searchScope: ['searchScope'],
  licence: ['licence'],
  sourceOwner: ['sourceOwner'],
};

const datasetSpec = (body: DatasetBody, adapter: KnowledgeAdapter | undefined) => {
  const filters = { ...body.filters };
  for (const facet of body.facets ?? []) if (!(facet in filters)) filters[facet] = 'multiselect';
  const options: Record<string, unknown> = {
    ...(body.index.options ?? {}),
    ...(body.index.collections ? { collections: body.index.collections } : {}),
    ...(body.maxFacetValues !== undefined ? { maxFacetValues: body.maxFacetValues } : {}),
  };
  const draft: DatasetDraft = {
    filters: filters as Record<string, FieldFilter>,
    options,
    ...(body.embedding ? { embedding: body.embedding } : {}),
  };
  Object.assign(options, adapter?.defaults?.(draft) ?? {});
  return {
    name: body.name,
    ...(body.description ? { description: body.description } : {}),
    aliases: body.aliases,
    endpoint: body.index.endpoint,
    residency: body.residency,
    filters,
    ...(body.valueTypes ? { valueTypes: body.valueTypes } : {}),
    ...(body.facets ? { facets: body.facets } : {}),
    ...(body.embedding ? { embedding: body.embedding } : {}),
    ...(body.links ? { links: body.links } : {}),
    ...(body.searchScope ? { searchScope: body.searchScope } : {}),
    ...(body.licence ? { licence: body.licence } : {}),
    ...(body.sourceOwner ? { sourceOwner: body.sourceOwner } : {}),
    options,
  };
};

const sourcePreviewRequest = z.strictObject({
  source: sourcePreviewSpec,
  rows: z.number().int().min(1).max(previewRowsMax).default(previewRowsDefault),
});

// Why a file could not be read, when the error is one that names only what the owner typed.
const readableFailures = new Set([
  'WebsiteFetchFailed',
  'ResponseTooLarge',
  'ParquetReadError',
  'JsonlLineError',
  'SourceRefused',
]);
const readRefusal = (error: unknown) => {
  if (!(error instanceof Error)) return undefined;
  // Its message names the address it was sent on to, such as a signed CDN URL: only the status is shown.
  if (error.name === 'HttpStatusError' && 'status' in error)
    return `The file answered HTTP ${String(error.status)}.`;
  if (readableFailures.has(error.name)) return error.message;
  if (/^(the uploaded Parquet file|Parquet|the Parquet|invalid Parquet)/.test(error.message))
    return error.message;
  return undefined;
};

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 502 | 503 | 504,
  title: string,
  errors: unknown[] = [],
) =>
  c.json({ type: 'about:blank', title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

export const registerConfigRoutes = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  deps: ConfigDeps & {
    admin: Admin;
    authenticate(request: Request): Promise<Principal | undefined>;
    platformTenant: string;
  },
) => {
  const param = (c: Context, name: string) => c.req.param(name) ?? '';
  const who = (c: Context) => deps.authenticate(c.req.raw);
  const reasonOf = (c: Context) => changeReasonOf(c)?.trim() ?? '';
  const ifVersion = (c: Context) => {
    const raw = c.req.header('if-match')?.replace(/"/g, '');
    return raw && /^\d+$/.test(raw) ? { ifVersion: Number(raw) } : {};
  };
  const body = async (c: Context) =>
    (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  const perform = async (
    c: Context,
    principal: Principal,
    action: string,
    scope: string,
    data: Record<string, unknown>,
  ) => {
    const reason = reasonOf(c);
    if (!isReasonLongEnough(reason))
      return problem(c, 400, 'Invalid request', [
        { path: 'change-reason', message: reasonTooShort },
      ]);
    const tenant = scope === platformScope ? deps.platformTenant : scope;
    const acting =
      principal.kind !== 'operator'
        ? principal
        : scope === platformScope
          ? { ...principal, tenant }
          : { ...principal, tenant, actor: principal };
    const result = await deps.admin.perform(acting, action, {
      ...data,
      scope,
      tenant,
      reason,
      ...ifVersion(c),
    });
    c.header('genai-task', result.task);
    if (result.ok) return c.json(result.value as object, 200);
    if (result.problem) return rightRefused(c, result.problem);
    if (result.errors.some((e) => e.path === 'principal'))
      return problem(c, 403, 'Forbidden', result.errors);
    if (result.conflict || result.errors.some((e) => e.path === 'if-match'))
      return problem(c, 409, 'Conflict', result.errors);
    return problem(c, 400, 'Invalid request', result.errors);
  };

  const operator = async (c: Context) => {
    const principal = await who(c);
    if (!principal) return { response: problem(c, 401, 'Unauthorized') };
    if (principal.kind !== 'operator') return { response: problem(c, 403, 'Forbidden') };
    return { principal };
  };
  const access = tenantAccess;
  const member = async (c: Context, right?: Right) => {
    const principal = await who(c);
    if (!principal) return { response: problem(c, 401, 'Unauthorized') };
    const tenant = param(c, 'tenant');
    const entered = enterTenant(c, access, principal, tenant, right);
    if ('response' in entered) return { response: entered.response };
    return { principal: entered.principal, tenant };
  };
  const catalogRight = (c: Context): Right =>
    ['dataset', 'knowledge-endpoint'].includes(param(c, 'kind'))
      ? 'manage-datasets'
      : 'manage-services';
  const kindOf = (c: Context) => {
    const kind = param(c, 'kind');
    return (catalogKinds as readonly string[]).includes(kind) ? (kind as CatalogKind) : undefined;
  };

  app.get('/operator/catalog/entries', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const kind = c.req.query('kind') as CatalogKind | undefined;
    const scope = c.req.query('scope');
    return c.json({
      data: deps.catalog.list({ ...(kind ? { kind } : {}), ...(scope ? { scope } : {}) }),
      kinds: catalogKinds,
      tenantKinds: deps.catalog.tenantKinds,
      skipped: deps.catalog.skipped(),
    });
  });
  app.get('/operator/catalog/:kind/:id', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    const item = kind && deps.catalog.get(kind, param(c, 'id'));
    return item ? c.json(item) : problem(c, 404, 'Not found');
  });
  app.get('/operator/catalog/:kind/:id/versions', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return c.json({ data: await deps.catalog.history(kind, param(c, 'id')) });
  });
  app.put('/operator/catalog/:kind/:id', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return perform(c, guard.principal, 'platform.catalog.publish', platformScope, {
      kind,
      id: param(c, 'id'),
      spec: await body(c),
    });
  });
  app.delete('/operator/catalog/:kind/:id', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return perform(c, guard.principal, 'platform.catalog.delete', platformScope, {
      kind,
      id: param(c, 'id'),
    });
  });

  app.get('/tenants/:tenant/catalog', async (c) => {
    const guard = await member(c);
    if (guard.response) return guard.response;
    const kind = c.req.query('kind');
    return c.json({
      data: deps.catalog.visibleTo(guard.tenant).filter((i) => !kind || i.kind === kind),
      tenantKinds: deps.catalog.tenantKinds,
    });
  });
  app.get('/tenants/:tenant/catalog/:kind/:id/versions', async (c) => {
    const guard = await member(c);
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return c.json({
      data: await deps.catalog.history(kind, deps.catalog.qualify(guard.tenant, param(c, 'id'))),
    });
  });
  app.put('/tenants/:tenant/catalog/:kind/:id', async (c) => {
    const guard = await member(c, catalogRight(c));
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return perform(c, guard.principal, 'platform.catalog.publish', guard.tenant, {
      kind,
      id: param(c, 'id'),
      spec: await body(c),
    });
  });
  app.delete('/tenants/:tenant/catalog/:kind/:id', async (c) => {
    const guard = await member(c, catalogRight(c));
    if (guard.response) return guard.response;
    const kind = kindOf(c);
    if (!kind) return problem(c, 404, 'Not found');
    return perform(c, guard.principal, 'platform.catalog.delete', guard.tenant, {
      kind,
      id: param(c, 'id'),
    });
  });

  const adapterOf = (scope: string, endpoint: string) => {
    const own = deps.catalog.get('knowledge-endpoint', deps.catalog.qualify(scope, endpoint));
    const found = own ?? deps.catalog.get('knowledge-endpoint', endpoint);
    return deps.adapters.find((a) => a.engine === found?.spec.engine);
  };
  const freeSlug = (scope: string, name: string) => {
    const base =
      name
        .toLowerCase()
        .replace(/æ/g, 'ae')
        .replace(/ø/g, 'o')
        .replace(/å/g, 'a')
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'datasett';
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      if (!deps.catalog.get('dataset', deps.catalog.qualify(scope, candidate))) return candidate;
    }
  };
  const connectEndpointSource = async (
    c: Context,
    principal: Principal,
    scope: string,
    datasetId: string,
    rawSource: unknown,
    options: { create: boolean; given: Record<string, unknown> },
  ): Promise<
    | { response: Response; endpoint?: never; undo?: never }
    | { response?: never; endpoint: string; undo: () => Promise<void> }
  > => {
    const sources = deps.endpointSources;
    const issues = (errors: Problem[]) => ({
      response: problem(c, 400, 'Invalid request', errors),
    });
    if (!options.create || scope === platformScope || !sources)
      return issues([
        {
          path: 'endpointSource',
          message: "an endpoint source is given when an organisation's dataset is created",
        },
      ]);
    if (['index', 'collection', 'endpoint'].some((k) => options.given[k] !== undefined))
      return issues([
        { path: 'endpointSource', message: 'give an endpoint source or an index, not both' },
      ]);
    const datasetProblems = datasetBody.safeParse({ ...options.given, endpoint: 'endpoint' });
    if (!datasetProblems.success)
      return issues(
        datasetProblems.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      );
    const parsed = endpointSource.safeParse(rawSource);
    if (!parsed.success)
      return issues(
        parsed.error.issues.map((i) => ({
          path: ['endpointSource', ...i.path.map(String)].join('.'),
          message: i.message,
        })),
      );
    const source = parsed.data;
    const refusal = await endpointRefusal(source.url, sources.network);
    if (refusal)
      return {
        response: c.json(
          {
            type: endpointNotAllowedType,
            title: t('problems.endpointNotAllowed'),
            status: 422,
            errors: [{ path: 'endpointSource.url', message: refusal }],
          },
          422,
          { 'content-type': 'application/problem+json' },
        ),
      };
    const reason = reasonOf(c);
    if (!isReasonLongEnough(reason))
      return issues([{ path: 'change-reason', message: reasonTooShort }]);
    const endpoint = endpointSourceId(datasetId);
    if (deps.catalog.get('knowledge-endpoint', deps.catalog.qualify(scope, endpoint)))
      return {
        response: problem(c, 409, 'Conflict', [
          { path: 'endpointSource', message: `the connection ${endpoint} exists` },
        ]),
      };
    const secretName = endpointSourceSecret(datasetId);
    if (source.auth.kind === 'api-key' && !tenantSecretNamePattern.test(secretName))
      return issues([{ path: 'id', message: t('blocks.secretNameInvalid') }]);
    if (source.auth.kind === 'api-key' && (await sources.secretNames(scope)).includes(secretName))
      return {
        response: problem(c, 409, 'Conflict', [
          { path: 'endpointSource', message: `the secret ${secretName} exists` },
        ]),
      };
    const removeKey = async () => {
      if (source.auth.kind !== 'api-key') return;
      await deps.admin.performThen(
        principal,
        'platform.secrets.delete',
        { tenant: scope, name: secretName, reason },
        () => sources.deleteSecret(scope, secretName),
      );
    };
    if (source.auth.kind === 'api-key') {
      const apiKey = source.auth.apiKey;
      const host = new URL(source.url).origin;
      const stored = await deps.admin.performThen(
        principal,
        'platform.secrets.set',
        { tenant: scope, name: secretName, allowedHosts: [host], reason },
        async () => {
          await sources.setSecret(scope, secretName, apiKey, [host]);
        },
      );
      c.header('genai-task', stored.task);
      if (!stored.ok)
        return stored.problem
          ? { response: rightRefused(c, stored.problem) }
          : { response: problem(c, 403, 'Forbidden', stored.errors) };
    }
    const connected = await perform(c, principal, 'platform.catalog.publish', scope, {
      kind: 'knowledge-endpoint',
      id: endpoint,
      spec: endpointSourceConnection(scope, datasetId, source),
    });
    if (connected.status !== 200) {
      await removeKey();
      return { response: connected };
    }
    return {
      endpoint,
      undo: async () => {
        await perform(c, principal, 'platform.catalog.delete', scope, {
          kind: 'knowledge-endpoint',
          id: endpoint,
        });
        await removeKey();
      },
    };
  };

  const saveDataset = async (
    c: Context,
    principal: Principal,
    scope: string,
    id: string | undefined,
    create: boolean,
  ) => {
    const { endpointSource: rawSource, ...raw } = await body(c);
    const existing = id ? deps.catalog.get('dataset', deps.catalog.qualify(scope, id)) : undefined;
    if (!create && (!existing || existing.scope !== scope)) return problem(c, 404, 'Not found');
    const datasetId =
      id ?? (raw.id === undefined ? freeSlug(scope, String(raw.name ?? '')) : String(raw.id));
    if (create && deps.catalog.get('dataset', deps.catalog.qualify(scope, datasetId)))
      return problem(c, 409, 'Conflict', [{ path: 'id', message: `dataset ${datasetId} exists` }]);
    let undoSource: (() => Promise<void>) | undefined;
    if (rawSource !== undefined) {
      const connected = await connectEndpointSource(c, principal, scope, datasetId, rawSource, {
        create,
        given: raw,
      });
      if (connected.response) return connected.response;
      raw.index = { endpoint: connected.endpoint };
      undoSource = connected.undo;
    }
    const merged = existing
      ? (() => {
          const view = datasetView(existing);
          return {
            name: view.name,
            ...(view.description ? { description: view.description } : {}),
            aliases: view.aliases.map((a) =>
              scope !== platformScope && a.startsWith(`${scope}/`) ? a.slice(scope.length + 1) : a,
            ),
            residency: view.residency,
            index: {
              ...view.index,
              endpoint:
                scope !== platformScope && String(view.index.endpoint).startsWith(`${scope}/`)
                  ? String(view.index.endpoint).slice(scope.length + 1)
                  : view.index.endpoint,
              ...((raw.index ?? raw.collection ?? {}) as object),
            },
            ...(view.embedding ? { embedding: view.embedding } : {}),
            facets: view.facets,
            filters: view.filters,
            ...(view.valueTypes ? { valueTypes: view.valueTypes } : {}),
            ...(view.links ? { links: view.links } : {}),
            ...(view.maxFacetValues !== undefined ? { maxFacetValues: view.maxFacetValues } : {}),
            ...('searchScope' in view ? { searchScope: view.searchScope } : {}),
            ...(existing.spec.licence ? { licence: existing.spec.licence } : {}),
            ...(existing.spec.sourceOwner ? { sourceOwner: existing.spec.sourceOwner } : {}),
            ...Object.fromEntries(
              Object.entries(raw).filter(
                ([k]) => !['collection', 'index', 'id', 'endpoint'].includes(k),
              ),
            ),
          };
        })()
      : raw;
    const parsed = datasetBody.safeParse(merged);
    if (!parsed.success) {
      await undoSource?.();
      return problem(
        c,
        400,
        'Invalid request',
        parsed.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      );
    }
    const keptTenants = scope === platformScope ? existing?.spec.tenants : undefined;
    const response = await perform(c, principal, 'platform.catalog.publish', scope, {
      kind: 'dataset',
      id: datasetId,
      spec: {
        // Fields a later version stored stay, so a save here never drops them during a deploy.
        ...(existing ? unknownDatasetFields(existing.spec) : {}),
        ...datasetSpec(parsed.data, adapterOf(scope, parsed.data.index.endpoint)),
        ...(keptTenants ? { tenants: keptTenants } : {}),
      },
      fields: [...new Set(Object.keys(raw).flatMap((k) => specFieldsOf[k] ?? []))],
    });
    if (response.status !== 200) {
      await undoSource?.();
      return response;
    }
    const item = deps.catalog.get('dataset', deps.catalog.qualify(scope, datasetId));
    return c.json(item ? datasetView(item) : {}, create ? 201 : 200);
  };

  app.get('/operator/knowledge/engines', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    return c.json({ data: deps.engines() });
  });
  app.get('/tenants/:tenant/knowledge/engines', async (c) => {
    const guard = await member(c);
    if (guard.response) return guard.response;
    const own = deps.catalog.tenantKinds.includes('knowledge-endpoint');
    const reachable = new Set(
      deps.catalog
        .visibleTo(guard.tenant)
        .filter((i) => i.kind === 'knowledge-endpoint')
        .map((i) => String(i.spec.engine)),
    );
    return c.json({ data: deps.engines().filter((e) => own || reachable.has(e.engine)) });
  });

  app.get('/operator/datasets', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const tenantNames = await ownerNames();
    // Platform datasets carry their status and the operator owns them; the rest add their engine.
    return c.json({
      data: await Promise.all(
        deps.catalog
          .list({ kind: 'dataset' })
          .map((i) =>
            i.scope === platformScope
              ? withStatus(i, deps.platformTenant, guard.principal, false, tenantNames, true)
              : { ...datasetView(i), ...endpointEngine(i.scope, String(i.spec.endpoint)) },
          ),
      ),
    });
  });
  app.post('/operator/datasets', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    return saveDataset(c, guard.principal, platformScope, undefined, true);
  });
  app.get('/operator/datasets/:id', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const item = deps.catalog.get('dataset', param(c, 'id'));
    return item ? c.json(datasetView(item)) : problem(c, 404, 'Not found');
  });
  app.put('/operator/datasets/:id', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    return saveDataset(c, guard.principal, platformScope, param(c, 'id'), false);
  });

  const endpointEngine = (scope: string, endpoint: string) => {
    const found =
      deps.catalog.get('knowledge-endpoint', deps.catalog.qualify(scope, endpoint)) ??
      deps.catalog.get('knowledge-endpoint', endpoint);
    const engine = typeof found?.spec.engine === 'string' ? found.spec.engine : undefined;
    const title = engine ? deps.engines().find((e) => e.engine === engine)?.title : undefined;
    return { ...(engine ? { engine } : {}), ...(title ? { engineTitle: title } : {}) };
  };
  const statusDeps = {
    ingestion: deps.ingestion,
    ...(deps.writers ? { writers: deps.writers } : {}),
    countable: (engine: string) => deps.engines().some((e) => e.engine === engine && e.builtin),
    engineOf: (item: CatalogItem) => endpointEngine(item.scope, String(item.spec.endpoint)).engine,
  };
  const ownerNames = () => deps.admin.tenantNames().catch(() => new Map<string, string>());
  const namesOf = async (actors: string[]) =>
    (await deps.names?.namesOf(actors)) ?? new Map<string, string>();
  const withStatus = async (
    item: CatalogItem,
    tenant: string,
    principal: Principal,
    detail: boolean,
    tenantNames: Map<string, string>,
    /** The caller owns the dataset though it is not the tenant's: an operator on a platform dataset. */
    owner = false,
  ) => {
    const { skipped, ...status } = await datasetStatus(
      {
        ...statusDeps,
        documentCount: (i) =>
          deps.documentCount?.({ dataset: i.id, tenant, principal }) ?? Promise.resolve(undefined),
      },
      item,
    );
    const location = locationOf(
      {
        catalog: deps.catalog,
        engines: deps.engines,
        embeddingResidency: deps.embeddingResidency ?? (() => undefined),
      },
      item,
    );
    const owned = item.scope === tenant || item.scope === platformScope;
    const own = owner || item.scope === tenant;
    const starter = own ? status.lastExecution?.startedBy : undefined;
    const starterName = starter ? (await namesOf([starter])).get(starter) : undefined;
    const lastExecution =
      status.lastExecution && !own
        ? (({ startedBy: _hidden, ...rest }) => rest)(status.lastExecution)
        : undefined;
    const ownerTenant = item.scope === platformScope ? deps.platformTenant : item.scope;
    return {
      ...datasetView(item),
      ...endpointEngine(item.scope, String(item.spec.endpoint)),
      owner: { tenant: ownerTenant, name: tenantNames.get(ownerTenant) ?? null },
      effectiveResidency: effectiveResidency(location),
      ...(location.embedding ? { embeddingResidency: location.embedding.residency ?? null } : {}),
      editable: own,
      ...status,
      ...(lastExecution ? { lastExecution } : {}),
      ...(owned
        ? {}
        : { source: 'none' as const, lastExecution: null, nextRunAt: null, updatedAt: null }),
      ...(starterName && status.lastExecution
        ? { lastExecution: { ...status.lastExecution, startedByName: starterName } }
        : {}),
      ...(detail && tenant === ownerTenant
        ? {
            effective: await datasetEffective(
              { catalog: deps.catalog, engineOf: endpointEngine },
              item,
            ),
          }
        : {}),
      ...(detail
        ? {
            skipped: owned ? skipped : [],
            usedBy: ((await deps.usedBy?.(item.id)) ?? []).filter((r) => r.tenant === tenant),
          }
        : {}),
    };
  };

  app.get('/tenants/:tenant/datasets', async (c) => {
    const guard = await member(c);
    if (guard.response) return guard.response;
    const counts = await deps.usedByCounts?.(guard.tenant);
    const tenantNames = await ownerNames();
    return c.json({
      data: await Promise.all(
        deps.catalog
          .visibleTo(guard.tenant)
          .filter((i) => i.kind === 'dataset')
          .map(async (i) => ({
            ...(await withStatus(i, guard.tenant, guard.principal, false, tenantNames)),
            ...(counts ? { usedByCount: counts.get(i.id) ?? 0 } : {}),
          })),
      ),
    });
  });
  app.post('/tenants/:tenant/datasets', async (c) => {
    const guard = await member(c, 'manage-datasets');
    if (guard.response) return guard.response;
    return saveDataset(c, guard.principal, guard.tenant, undefined, true);
  });
  app.get('/tenants/:tenant/datasets/:id', async (c) => {
    const guard = await member(c);
    if (guard.response) return guard.response;
    const id = param(c, 'id');
    const item = deps.catalog
      .visibleTo(guard.tenant)
      .find(
        (i) =>
          i.kind === 'dataset' && (i.id === id || i.id === deps.catalog.qualify(guard.tenant, id)),
      );
    return item
      ? c.json(await withStatus(item, guard.tenant, guard.principal, true, await ownerNames()))
      : problem(c, 404, 'Not found');
  });
  app.put('/tenants/:tenant/datasets/:id', async (c) => {
    const guard = await member(c, 'manage-datasets');
    if (guard.response) return guard.response;
    return saveDataset(c, guard.principal, guard.tenant, param(c, 'id'), false);
  });

  const withNextRun = async (scope: string, pipeline: Pipeline) => ({
    ...pipeline,
    nextRunAt: await deps.ingestion.nextRunAt(scope, pipeline),
  });

  const pipelineRoutes = (
    base: string,
    access: (
      c: Context,
      right?: Right,
    ) => Promise<{ response: Response } | { principal: Principal; scope: string }>,
  ) => {
    const itemFor = (c: Context, scope: string) => {
      const item = deps.catalog.get('dataset', deps.catalog.qualify(scope, param(c, 'dataset')));
      return item && item.scope === scope ? item : undefined;
    };
    const datasetFor = (c: Context, scope: string) => itemFor(c, scope)?.id;
    const keyRefused = (c: Context, principal: Principal, item: { id: string }) =>
      keyReachesDataset(principal, [item.id, param(c, 'dataset')])
        ? undefined
        : problem(c, 403, 'Forbidden');
    // Counts only, of a dataset this organisation owns, so no content reason (issue 921).
    app.get(`${base}/datasets/:dataset/conversions`, async (c) => {
      const guard = await access(c);
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item || !deps.conversionState) return problem(c, 404, 'Not found');
      const refused = keyRefused(c, guard.principal, item);
      if (refused) return refused;
      try {
        const state = await deps.conversionState({
          dataset: item.id,
          tenant: guard.scope === platformScope ? deps.platformTenant : guard.scope,
          principal: guard.principal,
          ...(guard.scope === platformScope ? { platform: true } : {}),
        });
        return state ? c.json(state) : problem(c, 404, 'Not found');
      } catch (error) {
        if (!(error instanceof KnowledgeError)) throw error;
        if (error.code === 'timeout' || error.code === 'cancelled')
          return problem(c, 504, 'Counting conversions took too long');
        if (error.code === 'unsupported')
          return problem(c, 503, 'The knowledge server cannot count conversions yet');
        if (error.code === 'unavailable')
          return problem(c, 502, 'The knowledge server did not answer');
        if (['bad_request', 'forbidden', 'residency'].includes(error.code))
          return problem(c, 404, 'Not found');
        throw error;
      }
    });
    app.get(`${base}/datasets/:dataset/pipelines`, async (c) => {
      const guard = await access(c);
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const pipelines = await deps.ingestion.list(guard.scope, item.id);
      // Reasons in the language the request names, as an error's would be.
      const locale = negotiate(c.req.header('accept-language'));
      const say = (text: string) => (locale ? translateMessage(text, locale) : text);
      const chunking = await deps.ingestion.chunking(guard.scope, item.id);
      const { maxDocumentFailures, phrases } = deps.ingestion.runSettings(ingestionTarget(item));
      const settings = {
        maxDocumentFailures,
        phrases: phrases.reason ? { ...phrases, reason: say(phrases.reason) } : phrases,
      };
      return c.json({
        data: await Promise.all(
          pipelines.map(async (p) => ({
            ...(await withNextRun(guard.scope, p)),
            // Whether a run would start, and why not, before anyone asks for one (issue 1436).
            availability: p.spec.enabled
              ? { available: true }
              : { available: false, reason: say(pipelineOffMessage) },
            settings,
          })),
        ),
        backend: deps.ingestion.availability(ingestionTarget(item)),
        chunking: {
          ...chunking,
          parts: chunking.parts.reason
            ? { ...chunking.parts, reason: say(chunking.parts.reason) }
            : chunking.parts,
          locked: Object.fromEntries(
            Object.entries(chunking.locked).map(([id, reason]) => [id, say(reason)]),
          ),
        },
      });
    });
    const save = async (c: Context, id: string | undefined) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const dataset = datasetFor(c, guard.scope);
      if (!dataset) return problem(c, 404, 'Not found');
      const raw = await body(c);
      const { id: bodyId, ...spec } = raw;
      if (unboundedKudos(spec))
        return problem(c, 422, unboundedKudosMessage, [
          { path: 'spec.source', message: unboundedKudosMessage },
        ]);
      const pipelineId = id ?? String(bodyId ?? '');
      if (!id && (await deps.ingestion.get(guard.scope, dataset, pipelineId)))
        return problem(c, 409, 'Conflict', [
          { path: 'id', message: `pipeline ${pipelineId} exists` },
        ]);
      if (id && !(await deps.ingestion.get(guard.scope, dataset, pipelineId)))
        return problem(c, 404, 'Not found');
      const connector = await deps.connectorConnection?.(guard.scope, dataset, pipelineId);
      const response = await perform(c, guard.principal, 'platform.pipeline.save', guard.scope, {
        dataset,
        id: pipelineId,
        spec,
        ...(connector ? { connector } : {}),
      });
      return !id && response.status === 200 ? c.json(await response.json(), 201) : response;
    };
    app.post(`${base}/datasets/:dataset/pipelines`, (c) => save(c, undefined));
    app.get(`${base}/datasets/:dataset/pipelines/:id`, async (c) => {
      const guard = await access(c);
      if ('response' in guard) return guard.response;
      const dataset = datasetFor(c, guard.scope);
      const found = dataset && (await deps.ingestion.get(guard.scope, dataset, param(c, 'id')));
      return found ? c.json(await withNextRun(guard.scope, found)) : problem(c, 404, 'Not found');
    });
    app.get(`${base}/datasets/:dataset/pipelines/:id/estimate`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const dataset = datasetFor(c, guard.scope);
      const found = dataset && (await deps.ingestion.get(guard.scope, dataset, param(c, 'id')));
      if (!found) return problem(c, 404, 'Not found');
      const estimate = await deps.ingestion.estimate(found).catch(() => undefined);
      return estimate
        ? c.json({
            pipeline: found.id,
            source: found.spec.source.kind,
            estimate: true,
            ...estimate,
          })
        : problem(c, 409, 'Antallet dokumenter kan ikke anslås for denne kilden', [
            { path: 'source', message: found.spec.source.kind },
          ]);
    });
    // The columns and first rows of a file source, read as a run would, before it is saved (issue 1441).
    app.post(`${base}/datasets/:dataset/source-preview`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refused = keyRefused(c, guard.principal, item);
      if (refused) return refused;
      const parsed = sourcePreviewRequest.safeParse(await body(c));
      if (!parsed.success)
        return problem(
          c,
          422,
          'Invalid source',
          parsed.error.issues.map((i) => ({
            path: i.path.map(String).join('.'),
            message: i.message,
          })),
        );
      const tenant = guard.scope === platformScope ? deps.platformTenant : guard.scope;
      try {
        const preview = await deps.ingestion.preview(
          parsed.data.source,
          { tenant, dataset: item.id },
          parsed.data.rows,
          c.req.raw.signal,
        );
        return preview
          ? c.json(preview)
          : problem(c, 409, 'This platform cannot read file sources');
      } catch (error) {
        const reason = readRefusal(error);
        if (reason === undefined) throw error;
        return problem(c, 422, 'The source could not be read', [
          { path: 'source', message: reason },
        ]);
      }
    });
    app.get(`${base}/datasets/:dataset/pipelines/:id/versions`, async (c) => {
      const guard = await access(c);
      if ('response' in guard) return guard.response;
      const dataset = datasetFor(c, guard.scope);
      if (!dataset) return problem(c, 404, 'Not found');
      return c.json({ data: await deps.ingestion.versions(guard.scope, dataset, param(c, 'id')) });
    });
    app.put(`${base}/datasets/:dataset/pipelines/:id`, (c) => save(c, param(c, 'id')));
    app.delete(`${base}/datasets/:dataset/pipelines/:id`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      if (!(await deps.ingestion.get(guard.scope, item.id, param(c, 'id'))))
        return problem(c, 404, 'Not found');
      return perform(c, guard.principal, 'platform.pipeline.delete', guard.scope, {
        dataset: item.id,
        id: param(c, 'id'),
      });
    });
    app.post(`${base}/datasets/:dataset/pipelines/:id/execute`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      const dataset = item.id;
      const pipeline = await deps.ingestion.get(guard.scope, dataset, param(c, 'id'));
      if (!pipeline) return problem(c, 404, 'Not found');
      const status = deps.ingestion.availability(ingestionTarget(item), pipeline);
      if (!status.available)
        return problem(c, 409, 'Ingestion is not available', [
          { path: 'backend', message: status.reason ?? 'not available' },
        ]);
      const response = await perform(c, guard.principal, 'platform.pipeline.execute', guard.scope, {
        dataset,
        id: param(c, 'id'),
      });
      return response.status === 200 ? c.json(await response.json(), 202) : response;
    });
    app.post(`${base}/datasets/:dataset/pipelines/:id/executions/:execution/cancel`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      return perform(c, guard.principal, 'platform.pipeline.cancel', guard.scope, {
        dataset: item.id,
        id: param(c, 'id'),
        execution: param(c, 'execution'),
      });
    });
    app.post(`${base}/datasets/:dataset/pipelines/:id/executions/:execution/redrive`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      const response = await perform(c, guard.principal, 'platform.jobs.redrive', guard.scope, {
        dataset: item.id,
        id: param(c, 'id'),
        execution: param(c, 'execution'),
      });
      return response.status === 200 ? c.json(await response.json(), 202) : response;
    });
    app.post(`${base}/datasets/:dataset/pipelines/:id/executions/:execution/readmit`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      return perform(c, guard.principal, 'platform.jobs.readmit', guard.scope, {
        dataset: item.id,
        id: param(c, 'id'),
        execution: param(c, 'execution'),
      });
    });
    app.post(`${base}/datasets/:dataset/pipelines/:id/executions/:execution/approve`, async (c) => {
      const guard = await access(c, 'manage-datasets');
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      return perform(c, guard.principal, 'platform.pipeline.approve', guard.scope, {
        dataset: item.id,
        id: param(c, 'id'),
        execution: param(c, 'execution'),
      });
    });
    app.get(`${base}/datasets/:dataset/pipelines/:id/executions`, async (c) => {
      const guard = await access(c);
      if ('response' in guard) return guard.response;
      const item = itemFor(c, guard.scope);
      if (!item) return problem(c, 404, 'Not found');
      const refusedKey = keyRefused(c, guard.principal, item);
      if (refusedKey) return refusedKey;
      const pipeline = await deps.ingestion.get(guard.scope, item.id, param(c, 'id'));
      const runs = (await deps.ingestion.executions(item.id, param(c, 'id'))).map((run) =>
        deps.ingestion.admission(run),
      );
      const names = await namesOf(runs.map((run) => run.startedBy));
      // A run's error in the language the request names, as the pipelines list's reasons are.
      const locale = negotiate(c.req.header('accept-language'));
      const sources = await Promise.all(
        runs.map((run) =>
          run.report ? sourceOfRun(deps.ingestion, item.scope, pipeline, run) : undefined,
        ),
      );
      const executions = runs.map((run, i) => ({
        ...run,
        ...(run.error && locale ? { error: translateRunError(run.error, locale) } : {}),
        ...(names.has(run.startedBy) ? { startedByName: names.get(run.startedBy) } : {}),
        ...(run.report ? { report: reportWithoutFolders(run.report, sources[i]) } : {}),
      }));
      return c.json({
        data: seesUsage(guard.principal, guard.scope)
          ? executions
          : executions.map(({ report, ...rest }) => {
              if (!report) return rest;
              const shown = { ...report };
              delete shown.usage;
              return { ...rest, report: shown };
            }),
        backend: deps.ingestion.availability(ingestionTarget(item)),
        nextRunAt: pipeline ? await deps.ingestion.nextRunAt(guard.scope, pipeline) : null,
      });
    });
  };
  pipelineRoutes('/operator', async (c) => {
    const guard = await operator(c);
    return guard.response
      ? { response: guard.response }
      : { principal: guard.principal, scope: platformScope };
  });
  // Only operators write fields on stored documents, for platform datasets (ADR 0042).
  app.post('/operator/datasets/:dataset/fields', async (c) => {
    const guard = await operator(c);
    if (guard.response) return guard.response;
    const item = deps.catalog.get(
      'dataset',
      deps.catalog.qualify(platformScope, param(c, 'dataset')),
    );
    if (!item || item.scope !== platformScope) return problem(c, 404, 'Not found');
    const response = await perform(c, guard.principal, 'platform.knowledge.fields', platformScope, {
      dataset: item.id,
      fill: (await body(c)).fill,
    });
    return response.status === 200 ? c.json(await response.json(), 202) : response;
  });
  pipelineRoutes('/tenants/:tenant', async (c, right) => {
    const guard = await member(c, right);
    return guard.response
      ? { response: guard.response }
      : { principal: guard.principal, scope: guard.tenant };
  });

  const scopedRoutes = (
    path: string,
    registry: GateRegistry | GuardrailRuleRegistry,
    actions: { save: string; remove: string },
    extra: () => Record<string, unknown> = () => ({}),
  ) => {
    app.get(`/operator/${path}`, async (c) => {
      const guard = await operator(c);
      if (guard.response) return guard.response;
      return c.json({ data: await registry.list(), ...extra() });
    });
    app.put(`/operator/${path}/:id`, async (c) => {
      const guard = await operator(c);
      if (guard.response) return guard.response;
      const { mandatory, ...spec } = await body(c);
      return perform(c, guard.principal, actions.save, platformScope, {
        id: param(c, 'id'),
        spec,
        mandatory: mandatory === true,
      });
    });
    app.delete(`/operator/${path}/:id`, async (c) => {
      const guard = await operator(c);
      if (guard.response) return guard.response;
      return perform(c, guard.principal, actions.remove, platformScope, { id: param(c, 'id') });
    });
    app.get(`/operator/${path}/:id/versions`, async (c) => {
      const guard = await operator(c);
      if (guard.response) return guard.response;
      return c.json({ data: await registry.history(platformScope, param(c, 'id')) });
    });
    app.get(`/tenants/:tenant/${path}`, async (c) => {
      const guard = await member(c);
      if (guard.response) return guard.response;
      return c.json({
        data: (await registry.list(guard.tenant)).map((d) => ({
          ...d,
          editable: d.scope === guard.tenant,
        })),
        ...extra(),
      });
    });
    app.put(`/tenants/:tenant/${path}/:id`, async (c) => {
      const guard = await member(c, 'manage-services');
      if (guard.response) return guard.response;
      const { mandatory, ...spec } = await body(c);
      return perform(c, guard.principal, actions.save, guard.tenant, {
        id: param(c, 'id'),
        spec,
        mandatory: mandatory === true,
      });
    });
    app.delete(`/tenants/:tenant/${path}/:id`, async (c) => {
      const guard = await member(c, 'manage-services');
      if (guard.response) return guard.response;
      return perform(c, guard.principal, actions.remove, guard.tenant, { id: param(c, 'id') });
    });
    app.get(`/tenants/:tenant/${path}/:id/versions`, async (c) => {
      const guard = await member(c);
      if (guard.response) return guard.response;
      return c.json({ data: await registry.history(guard.tenant, param(c, 'id')) });
    });
  };
  scopedRoutes(
    'gates',
    deps.gates,
    { save: 'platform.gate.save', remove: 'platform.gate.delete' },
    () => ({
      kinds: ['threshold', 'no-regression', 'no-decrease'],
    }),
  );
  scopedRoutes(
    'guardrail-rules',
    deps.rules,
    { save: 'platform.guardrail-rule.save', remove: 'platform.guardrail-rule.delete' },
    () => ({
      kinds: ruleKinds,
      builtins: [...guardrailSchemas.keys()].filter((k) => k !== 'custom-rules'),
    }),
  );

  app.post('/tenants/:tenant/test-sets', async (c) => {
    const guard = await member(c, 'manage-services');
    if (guard.response) return guard.response;
    const raw = await body(c);
    const response = await perform(c, guard.principal, 'platform.testset.save', guard.tenant, {
      op: 'create',
      id: String(raw.id ?? ''),
      body: raw,
    });
    if (response.status !== 200) return response;
    const created = (await response.json()) as { metadata?: { id?: string } };
    return c.json({ id: created.metadata?.id, ...created }, 201);
  });
  app.get('/tenants/:tenant/test-sets/:id', async (c) => {
    const guard = await member(c, 'manage-services');
    if (guard.response) return guard.response;
    const version = c.req.query('version');
    const found = await deps.testSets.get(
      guard.tenant,
      param(c, 'id'),
      version ? Number(version) : undefined,
    );
    return found ? c.json(found) : problem(c, 404, 'Not found');
  });
  app.put('/tenants/:tenant/test-sets/:id', async (c) => {
    const guard = await member(c, 'manage-services');
    if (guard.response) return guard.response;
    return perform(c, guard.principal, 'platform.testset.save', guard.tenant, {
      op: 'update',
      id: param(c, 'id'),
      body: await body(c),
    });
  });
  app.put('/tenants/:tenant/test-sets/:id/cases/:case', async (c) => {
    const guard = await member(c, 'manage-services');
    if (guard.response) return guard.response;
    return perform(c, guard.principal, 'platform.testset.save', guard.tenant, {
      op: 'put-case',
      id: param(c, 'id'),
      caseId: param(c, 'case'),
      body: await body(c),
    });
  });
  app.delete('/tenants/:tenant/test-sets/:id/cases/:case', async (c) => {
    const guard = await member(c, 'manage-services');
    if (guard.response) return guard.response;
    return perform(c, guard.principal, 'platform.testset.save', guard.tenant, {
      op: 'delete-case',
      id: param(c, 'id'),
      caseId: param(c, 'case'),
    });
  });
};
