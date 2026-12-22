import { codeBlockProblems } from './block-bundles.js';
import { publishRefusals } from './internal-services.js';
import {
  archivedPublishRefusal,
  refusedAsArchived,
  serviceArchivedType,
  type LifecycleOf,
} from './archived-services.js';
import type { Event, Part, Principal, Usage } from '@genai/contracts';
import { defaultPlatformTenant, type Flags } from '@genai/composition';
import {
  checkPromptFiles,
  importTenant,
  validateDefinition,
  type DefinitionStore,
  type ImportPlanItem,
  type PluginSchemas,
  type PromptFiles,
  SettingsConflictError,
  type PublishedVersion,
  type SettingsRegistry,
  type SettingWriter,
  type ValidationError,
  newEditionProblems,
} from '@genai/definitions';
import {
  createKernel,
  KernelError,
  type Capability,
  type EventLog,
  type Kernel,
  type Strategy,
  type TaskStore,
} from '@genai/kernel';
import { ModelError } from '@genai/port-model';
import type { Context } from 'hono';
import { osloDay, osloDayEnd, osloDayStart } from './content-reason.js';
import { connectorCaller } from './design-connector/acting.js';
import { t } from './i18n/index.js';
import { blockRefProblems } from './interface-catalogue.js';
import { isOperator, refusedAction, type RightProblem } from './rights.js';
import { confirmedAs, riskConfirmationProblems } from './risk-confirmation.js';
import { serviceHealth, type ServiceModels } from './service-health.js';

export const platformActions = [
  'platform.service.publish',
  'platform.setting.set',
  'platform.setting.pin',
  'platform.default.set',
  'platform.tenant.import',
  'platform.content.reason',
  'platform.models.refresh',
  'platform.models.classify',
] as const;

export type PlatformAction = (typeof platformActions)[number];

export interface ContentReason {
  id: string;
  operator: string;
  operatorName?: string;
  tenant: string;
  reason: string;
  openedAt: string;
  expiresAt: string;
  endedAt?: string;
}

export const auditVias = ['design-connector'] as const;

export interface AuditEntry {
  task: string;
  tenant: string;
  action: string;
  actor: string;
  onBehalfOf?: string;
  via?: (typeof auditVias)[number];
  at: string;
  outcome: 'applied' | 'rejected';
  target: string;
  reason: string;
}

export interface AdminRecordStore {
  contentReasons(): ContentReason[];
  saveContentReason(reason: ContentReason): Promise<void>;
  audit(tenant?: string): Promise<AuditEntry[]>;
  appendAudit(entry: AuditEntry): Promise<void>;
  /** Appends unless the actor has the same action on the same target since `since`, also through another replica. */
  appendAuditOnce(entry: AuditEntry, since: string): Promise<void>;
}

export class InMemoryAdminRecords implements AdminRecordStore {
  readonly #reasons = new Map<string, ContentReason>();
  readonly #audit: AuditEntry[] = [];

  contentReasons() {
    return [...this.#reasons.values()].map((s) => structuredClone(s));
  }

  async saveContentReason(reason: ContentReason) {
    this.#reasons.set(reason.id, structuredClone(reason));
  }

  async audit(tenant?: string) {
    return this.#audit
      .filter((a) => tenant === undefined || a.tenant === tenant)
      .map((a) => structuredClone(a));
  }

  async appendAudit(entry: AuditEntry) {
    this.#audit.push(structuredClone(entry));
  }

  async appendAuditOnce(entry: AuditEntry, since: string) {
    const known = this.#audit.some(
      (a) =>
        a.tenant === entry.tenant &&
        a.actor === entry.actor &&
        a.action === entry.action &&
        a.target === entry.target &&
        a.at >= since,
    );
    if (!known) await this.appendAudit(entry);
  }
}

export interface ModelSummary {
  id: string;
  residency: string;
  capabilities: string[];
  apis?: Record<string, string>;
  operations?: string[];
  enabled: boolean;
  price?: { inputPerThousand: number; outputPerThousand: number } | null;
  parameters?: Record<string, unknown>;
  rejectedParameters?: Record<string, string>;
  transport?: { api: string; source: 'configured' | 'learned' | 'default' };
  learned?: Record<string, { has: boolean; at: string; by: 'listing' | 'call' }>;
  services?: Record<string, unknown>[];
}

export interface CapabilityLearning {
  checked: { model: string; capability: string; has: boolean }[];
  calls: number;
  deferred: number;
  usage: Usage;
}

export interface ModelAdmin {
  describe(): ModelSummary[];
  refresh(): Promise<{ discovered: number; failed: { endpoint: string; error: string }[] }>;
  learnCapabilities?(actor: Principal): Promise<CapabilityLearning>;
  classify(
    id: string,
    classification: {
      residency?: string;
      capabilities?: string[];
      apis?: Record<string, string>;
      enabled?: boolean;
      parameters?: Record<string, unknown>;
    },
  ): Promise<ModelSummary>;
}

export type AdminResult<T> =
  | { ok: true; value: T; task: string }
  | {
      ok: false;
      errors: ValidationError[];
      task: string;
      conflict?: true;
      problem?: RightProblem;
      type?: string;
    };

export const settingsConflictMessage =
  'Innstillingene ble endret et annet sted. Last inn på nytt og prøv igjen.';

export interface AdminOptions {
  store: DefinitionStore;
  plugins: PluginSchemas;
  settings: SettingsRegistry;
  platformTenant?: string;
  log?: EventLog;
  tasks?: TaskStore;
  now?: () => Date;
  newId?: () => string;
  models?: ModelAdmin;
  extensions?: Record<string, AdminHandler>;
  records?: AdminRecordStore;
  tenants?: () => Promise<{ orgNumber: string; name: string }[]>;
  names?: { remember(principal: Principal, name: string): Promise<void> };
  lifecycle?: LifecycleOf;
  blockOrigin?: string | undefined;
  flags?: Pick<Flags, 'on'>;
}

export type AdminOutcome = Outcome;

export type AdminHandler = (input: ActionInput, principal: Principal) => Promise<Outcome>;

type Outcome = (
  | { ok: true; value: unknown; target: string }
  | {
      ok: false;
      errors: ValidationError[];
      target: string;
      conflict?: true;
      problem?: RightProblem;
      type?: string;
    }
) & { audit?: Record<string, unknown> };

export interface ActionInput {
  reason: string;
  tenant: string;
  [key: string]: unknown;
}

export const actorOf = (principal: Principal) =>
  principal.kind === 'workload' && principal.issuer === 'platform'
    ? `platform:${principal.subject}`
    : `${principal.kind}:${principal.issuer}:${principal.subject}`;

export const auditActorOf = (person: Principal, tenant: string) =>
  actorOf(
    person.kind === 'operator' && person.authorizedFor?.some((a) => a.org === tenant)
      ? { ...person, kind: 'employee' }
      : person,
  );

const samePerson = (a: Principal, b: Principal) => a.issuer === b.issuer && a.subject === b.subject;

export const platformActor = (subject: string, tenant: string): Principal => ({
  kind: 'workload',
  issuer: 'platform',
  subject,
  tenant,
});

export const shareOperatorOnlyType = 'urn:genai:problem:share-operator-only';
export const definitionStaleType = 'urn:genai:problem:definition-stale';
/** A new service was published under an id another service, archived ones too, already has. */
export const serviceIdTakenType = 'urn:genai:problem:service-id-taken';
export const operatorOnlySettingType = 'urn:genai:problem:operator-only-setting';

export const settingWriterOf = (principal: Principal): SettingWriter =>
  isOperator(principal) ? 'operator' : 'tenant';

const maySetSharing = (principal: Principal) =>
  isOperator(principal) ||
  (principal.kind === 'workload' &&
    principal.issuer === 'platform' &&
    principal.subject === 'seed');

const sharingOf = (definition: unknown) => {
  const value = (definition as { spec?: { availableTo?: unknown } } | undefined)?.spec?.availableTo;
  if (value === '*') return '*';
  return Array.isArray(value) ? [...new Set(value.map(String))].sort().join(',') : '';
};

export const blockPublisherProblems = (
  definition: unknown,
  principal: Principal,
  platformTenant: string = defaultPlatformTenant,
): ValidationError[] => {
  const d = definition as {
    kind?: unknown;
    metadata?: { tenant?: unknown };
    spec?: { tier?: unknown; sharing?: unknown };
  };
  if (d.kind !== 'Block' || maySetSharing(principal)) return [];
  if (d.spec?.tier === 'built-in' && d.metadata?.tenant === platformTenant)
    return [{ path: 'spec.tier', message: t('problems.builtInBlockOperatorOnly') }];
  if (d.spec?.tier === 'built-in' && d.spec.sharing === 'everyone')
    return [{ path: 'spec.sharing', message: t('problems.lookShareOperatorOnly') }];
  if (d.spec?.tier === 'code' && d.spec.sharing === 'everyone')
    return [{ path: 'spec.sharing', message: t('problems.codeBlockShareOperatorOnly') }];
  return [];
};

const engineSwitchSubject = 'engine-switch';

/**
 * Who publishes an engine switch's activation once its refresh has run (ADR 0025): the platform,
 * with the reason of the person who activated it. A platform dataset is an operator's to change.
 */
export const engineSwitchPublisher = (scope: string, tenant: string): Principal =>
  scope === 'platform'
    ? { kind: 'operator', issuer: 'platform', subject: engineSwitchSubject }
    : platformActor(engineSwitchSubject, tenant);

/** Only the engine switch itself, never a caller of the API, carries this principal. */
export const isEngineSwitchPublisher = (principal: Principal) =>
  principal.issuer === 'platform' &&
  principal.subject === engineSwitchSubject &&
  (principal.kind === 'workload' || principal.kind === 'operator');

export type AdminWork<T> = () => Promise<{
  value: T;
  target: string;
  audit?: Record<string, unknown>;
}>;

export const routeOnly: AdminHandler = async () => ({
  ok: false,
  errors: [{ path: 'action', message: 'this action runs only from its own route' }],
  target: 'action',
});

export const routeOnlyActions = (actions: readonly string[]): Record<string, AdminHandler> =>
  Object.fromEntries(actions.map((action) => [action, routeOnly]));

export class AdminRefused extends Error {
  constructor(
    readonly errors: ValidationError[],
    readonly task: string,
    readonly problem?: RightProblem,
  ) {
    super(errors[0]?.message ?? 'refused');
  }

  get status() {
    return this.problem || this.errors.some((e) => e.path === 'principal') ? 403 : 400;
  }
}

export const refusedBy = (c: Context, error: AdminRefused) =>
  c.json(
    {
      type: 'about:blank',
      title: error.problem?.title ?? error.message,
      status: error.status,
      errors: error.errors,
    },
    error.status,
    { 'content-type': 'application/problem+json' },
  );

export const sharingRefused = (c: Context, errors: ValidationError[]) =>
  c.json(
    {
      type: shareOperatorOnlyType,
      title: t('problems.shareOperatorOnlyTitle'),
      status: 403,
      errors,
    },
    403,
    { 'content-type': 'application/problem+json' },
  );

export const operatorOnlyRefused = (c: Context, errors: ValidationError[]) =>
  c.json(
    {
      type: operatorOnlySettingType,
      title: t('problems.operatorOnlySettingTitle'),
      status: 403,
      errors,
    },
    403,
    { 'content-type': 'application/problem+json' },
  );

const asJson = (value: unknown): Part => ({
  mime: 'application/json',
  body: { kind: 'json', json: value },
});

const definitionTarget = (definition: unknown) => {
  const { kind, metadata } = (definition ?? {}) as { kind?: unknown; metadata?: { id?: unknown } };
  return typeof kind === 'string' && typeof metadata?.id === 'string'
    ? `${kind}:${metadata.id}`
    : 'definition';
};

export const createAdmin = (options: AdminOptions) => {
  const { store, plugins, settings } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const platformTenant = options.platformTenant ?? defaultPlatformTenant;
  const records = options.records ?? new InMemoryAdminRecords();
  const pending = new Map<
    string,
    {
      work?: AdminWork<unknown>;
      then?: (value: unknown) => Promise<void>;
      value?: unknown;
      failed?: { error: unknown };
    }
  >();

  const codeProblems = async (definition: unknown, files: PromptFiles, principal: Principal) => {
    const d = definition as
      { kind?: unknown; metadata?: { tenant?: unknown }; spec?: { tier?: unknown } } | undefined;
    if (d?.kind !== 'Block' || d.spec?.tier !== 'code') return [];
    const tenant = d.metadata?.tenant;
    const studio =
      typeof tenant === 'string' &&
      (await options.flags?.on({ principal, tenant }, 'blockStudio')) === true;
    return studio
      ? codeBlockProblems(definition, files, options.blockOrigin)
      : [{ path: 'spec.tier', message: t('problems.blockStudioOff') }];
  };

  const check = async (
    definition: unknown,
    files: PromptFiles,
    principal: Principal,
  ): Promise<ValidationError[]> => {
    const validated = validateDefinition(definition, plugins);
    return validated.ok
      ? [
          ...checkPromptFiles(validated.definition, files),
          ...(await codeProblems(validated.definition, files, principal)),
        ]
      : validated.errors;
  };

  const checkImport = async (definition: unknown, files: PromptFiles, principal: Principal) => {
    const validated = validateDefinition(definition, plugins);
    return validated.ok
      ? [
          ...checkPromptFiles(validated.definition, files),
          ...(await codeProblems(validated.definition, files, principal)),
          ...riskConfirmationProblems(validated.definition),
          ...(validated.definition.kind === 'Service'
            ? await blockRefProblems(store, validated.definition)
            : []),
        ]
      : validated.errors;
  };

  const sharingProblems = async (
    definition: unknown,
    principal: Principal,
  ): Promise<ValidationError[]> => {
    const d = definition as { kind?: unknown; metadata?: { tenant?: unknown; id?: unknown } };
    if (d?.kind === 'Block') return blockPublisherProblems(definition, principal, platformTenant);
    if (d?.kind !== 'Service' || maySetSharing(principal)) return [];
    const current = await store.get('Service', String(d.metadata?.tenant), String(d.metadata?.id));
    return sharingOf(definition) === sharingOf(current?.definition)
      ? []
      : [{ path: 'spec.availableTo', message: t('problems.shareOperatorOnly') }];
  };

  const latestBlockOf = async (definition: unknown) => {
    const d = definition as { kind?: unknown; metadata?: { tenant?: unknown; id?: unknown } };
    if (d?.kind !== 'Block') return undefined;
    return (await store.get('Block', String(d.metadata?.tenant), String(d.metadata?.id)))
      ?.definition;
  };

  const archivedProblems = async (definition: unknown) =>
    options.lifecycle
      ? ((await archivedPublishRefusal(definition, options.lifecycle))?.errors ?? [])
      : [];

  const importCheck =
    (principal: Principal) =>
    async (definition: unknown, files: PromptFiles): Promise<ValidationError[]> => [
      ...(await checkImport(definition, files, principal)),
      ...(await sharingProblems(definition, principal)),
      ...(await publishRefusals(store, definition)),
      ...(await archivedProblems(definition)),
    ];

  const confirmedOnImport = (principal: Principal) => (definition: unknown) => {
    const validated = validateDefinition(definition, plugins);
    return validated.ok
      ? confirmedAs(validated.definition, actorOf(principal.actor ?? principal), now())
      : definition;
  };

  const platformWide = {
    scope: 'platform',
    contentReason: 'not required: models are platform-wide, not tenant data',
  };
  const notOperator = (principal: Principal, target: string): Outcome | undefined =>
    principal.kind === 'operator'
      ? undefined
      : {
          ok: false,
          errors: [{ path: 'principal', message: 'only operators change models' }],
          target,
          audit: platformWide,
        };
  const modelsOrFail = () => {
    if (!options.models) throw new Error('model administration is not configured');
    return options.models;
  };

  const settingRefused = (
    result: { errors: ValidationError[]; operatorOnly?: true },
    target: string,
  ): Outcome => ({
    ok: false,
    errors: result.errors,
    target,
    ...(result.operatorOnly ? { type: operatorOnlySettingType } : {}),
  });

  const flushTenant = async (target: string): Promise<Outcome | undefined> => {
    try {
      await settings.flush();
      return undefined;
    } catch (error) {
      if (!(error instanceof SettingsConflictError)) throw error;
      return {
        ok: false,
        errors: [{ path: '', message: settingsConflictMessage }],
        target,
        conflict: true,
      };
    }
  };

  const handlers: Record<
    PlatformAction,
    (input: ActionInput, principal: Principal) => Promise<Outcome>
  > = {
    'platform.service.publish': async (input, principal) => {
      if (typeof input.reason !== 'string' || input.reason.trim() === '')
        return {
          ok: false,
          errors: [{ path: 'reason', message: t('services.publishNeedsReason') }],
          target: definitionTarget(input.definition),
        };
      const files = (input.files ?? {}) as PromptFiles;
      const sharing = await sharingProblems(input.definition, principal);
      const refusedTarget = definitionTarget(input.definition);
      if (sharing.length > 0)
        return { ok: false, errors: sharing, target: refusedTarget, type: shareOperatorOnlyType };
      const code = [
        ...(await codeProblems(input.definition, files, principal)),
        ...newEditionProblems(input.definition, await latestBlockOf(input.definition)),
      ];
      if (code.length > 0) return { ok: false, errors: code, target: refusedTarget };
      const newService = input.newService === true;
      const expectedLatest = newService
        ? 0
        : typeof input.expectedLatest === 'number'
          ? input.expectedLatest
          : undefined;
      const result = await store.publish(
        input.definition,
        actorOf(principal),
        input.reason,
        files,
        {
          publisher: principal,
          ...(expectedLatest === undefined ? {} : { expectedLatest }),
          ...(input.author === 'claude' ? { author: 'claude' as const } : {}),
        },
      );
      if (!result.ok && newService && result.stale)
        return { ok: false, errors: [], target: refusedTarget, type: serviceIdTakenType };
      if (!result.ok && result.stale)
        return {
          ok: false,
          errors: result.errors,
          target: refusedTarget,
          type: definitionStaleType,
          conflict: true,
        };
      if (!result.ok)
        return {
          ok: false,
          errors: result.errors,
          target: refusedTarget,
          ...(refusedAsArchived(result.errors) ? { type: serviceArchivedType } : {}),
        };
      const { kind, metadata } = result.version.definition;
      return {
        ok: true,
        value: result.version,
        target: `${kind}:${metadata.id}@${result.version.version}`,
      };
    },
    'platform.setting.set': async (input, principal) => {
      const key = String(input.key);
      const result = settings.setTenant(input.tenant, key, input.value, settingWriterOf(principal));
      const conflict = await flushTenant(`setting:${key}`);
      if (conflict) return conflict;
      return result.ok
        ? { ok: true, value: settings.tenant(input.tenant), target: `setting:${key}` }
        : settingRefused(result, `setting:${key}`);
    },
    'platform.setting.pin': async (input, principal) => {
      const key = String(input.key);
      const result = settings.pin(
        input.tenant,
        key,
        (input.version ?? null) as number | null,
        settingWriterOf(principal),
      );
      const conflict = await flushTenant(`pin:${key}`);
      if (conflict) return conflict;
      return result.ok
        ? { ok: true, value: settings.tenant(input.tenant), target: `pin:${key}` }
        : settingRefused(result, `pin:${key}`);
    },
    'platform.default.set': async (input, principal) => {
      const key = String(input.key);
      const result = settings.setDefault(key, input.value, actorOf(principal), input.reason);
      await settings.flush();
      return result.ok
        ? { ok: true, value: result.value, target: `default:${key}@${result.value.version}` }
        : { ...result, target: `default:${key}` };
    },
    'platform.tenant.import': async (input, principal) => {
      let sharingRefused = false;
      const result = await importTenant(input.bundle, store, settings, {
        tenant: input.tenant,
        dryRun: false,
        onConflict: input.onConflict === 'overwrite' ? 'overwrite' : 'skip',
        actor: actorOf(principal),
        reason: input.reason,
        writer: settingWriterOf(principal),
        check: async (definition, files) => {
          const sharing = await sharingProblems(definition, principal);
          if (sharing.length > 0) sharingRefused = true;
          return [
            ...(await checkImport(definition, files, principal)),
            ...sharing,
            ...(await archivedProblems(definition)),
          ];
        },
        prepare: confirmedOnImport(principal),
      });
      const conflict = await flushTenant(`tenant:${input.tenant}`);
      if (conflict) return conflict;
      return result.ok
        ? { ok: true, value: result.plan, target: `tenant:${input.tenant}` }
        : {
            ok: false,
            errors: result.errors,
            target: `tenant:${input.tenant}`,
            ...(result.operatorOnly
              ? { type: operatorOnlySettingType }
              : sharingRefused
                ? { type: shareOperatorOnlyType }
                : refusedAsArchived(result.errors)
                  ? { type: serviceArchivedType }
                  : {}),
          };
    },
    'platform.content.reason': async (input, principal) => {
      const given = now();
      const reason: ContentReason = {
        id: newId(),
        operator: actorOf(principal.actor ?? principal),
        ...(typeof input.operatorName === 'string' && input.operatorName
          ? { operatorName: input.operatorName }
          : {}),
        tenant: input.tenant,
        reason: input.reason,
        openedAt: given.toISOString(),
        expiresAt: osloDayEnd(given).toISOString(),
      };
      await records.saveContentReason(reason);
      return { ok: true, value: reason, target: `content-reason:${input.tenant}` };
    },
    'platform.models.refresh': async (_input, principal) => {
      const refused = notOperator(principal, 'models');
      if (refused) return refused;
      const models = modelsOrFail();
      const before = models.describe().map((m) => m.id);
      const found = await models.refresh();
      const learned = await models.learnCapabilities?.(principal);
      const result = { ...found, ...(learned ? { learned } : {}) };
      const after = models.describe().map((m) => m.id);
      return {
        ok: true,
        value: result,
        target: 'models',
        audit: {
          ...platformWide,
          before: { models: before },
          after: { models: after },
          result,
        },
      };
    },
    'platform.models.classify': async (input, principal) => {
      const id = String(input.id);
      const target = `model:${id}`;
      const refused = notOperator(principal, target);
      if (refused) return refused;
      const models = modelsOrFail();
      const before = models.describe().find((m) => m.id === id);
      if (!before)
        return {
          ok: false,
          errors: [{ path: 'id', message: `no model ${id}` }],
          target,
          audit: platformWide,
        };
      const after = await models
        .classify(id, input.classification as Parameters<ModelAdmin['classify']>[1])
        .catch((error: unknown) => {
          if (error instanceof ModelError && error.code === 'bad_request') return error;
          throw error;
        });
      if (after instanceof ModelError)
        return {
          ok: false,
          errors: [{ path: 'apis', message: after.message }],
          target,
          audit: platformWide,
        };
      const states = models.describe();
      const services = new Map<string, Record<string, unknown>>();
      for (const c of await store.capabilities()) {
        const model = (c.capability.config as { model?: ServiceModels } | undefined)?.model;
        const uses = [
          model?.primary,
          model?.fallback,
          ...Object.values(model?.roles ?? {}),
          ...Object.values(model?.operations ?? {}),
        ];
        if (!uses.includes(id)) continue;
        const health = serviceHealth(model, states);
        services.set(`${c.service.tenant}/${c.service.id}`, {
          tenant: c.service.tenant,
          id: c.service.id,
          primary: model?.primary === id,
          status: health.status,
          reason: health.reason ?? null,
          warnings: health.warnings,
        });
      }
      return {
        ok: true,
        value: { ...after, services: [...services.values()] },
        target,
        audit: {
          ...platformWide,
          before: {
            residency: before.residency,
            capabilities: before.capabilities,
            enabled: before.enabled,
            parameters: before.parameters ?? {},
          },
          after: {
            residency: after.residency,
            capabilities: after.capabilities,
            enabled: after.enabled,
            parameters: after.parameters ?? {},
          },
        },
      };
    },
  };

  const extensions = options.extensions ?? {};
  const allHandlers: Record<string, AdminHandler> = { ...extensions, ...handlers };
  const allActions = [...platformActions, ...Object.keys(extensions)];

  const guarded = (
    action: string,
    data: ActionInput,
    principal: Principal,
  ): Outcome | undefined => {
    const refusal = refusedAction(principal, action, data.tenant || (principal.tenant ?? ''), data);
    if (!refusal) return undefined;
    if (refusal.kind === 'test-runner')
      return {
        ok: false,
        errors: [{ path: 'principal', message: t('problems.testRunnerOnlySmoke') }],
        target: action,
      };
    if (refusal.kind === 'operator')
      return {
        ok: false,
        errors: [{ path: 'principal', message: 'only operators do this' }],
        target: action,
      };
    return {
      ok: false,
      errors: [
        { path: 'principal', message: refusal.problem.title },
        { path: 'right', message: refusal.right },
      ],
      target: action,
      problem: refusal.problem,
    };
  };

  const inTask =
    (call: NonNullable<ReturnType<typeof pending.get>>, action: string): AdminHandler =>
    async () => {
      try {
        if (!call.work) throw new Error(`no work for ${action}`);
        const done = await call.work();
        call.value = done.value;
        return {
          ok: true,
          value: null,
          target: done.target,
          ...(done.audit ? { audit: done.audit } : {}),
        };
      } catch (error) {
        call.failed = { error };
        return {
          ok: false,
          errors: [{ path: '', message: error instanceof Error ? error.message : String(error) }],
          target: action,
        };
      }
    };

  const strategy: Strategy<{ action: string }> = {
    id: 'platform-admin',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (ctx, input, config) {
      const data = input.data as ActionInput;
      const call = typeof data.call === 'string' ? pending.get(data.call) : undefined;
      const handler = call?.work ? inTask(call, config.action) : allHandlers[config.action];
      if (!handler) throw new Error(`no admin action ${config.action}`);
      let outcome =
        guarded(config.action, data, ctx.principal) ?? (await handler(data, ctx.principal));
      if (call?.then && outcome.ok)
        try {
          await call.then(outcome.value);
        } catch (error) {
          call.failed = { error };
          outcome = {
            ok: false,
            errors: [{ path: '', message: error instanceof Error ? error.message : String(error) }],
            target: outcome.target,
          };
        }
      yield {
        type: outcome.ok ? 'x.platform.change' : 'x.platform.rejected',
        audience: 'audit',
        data: {
          action: config.action,
          tenant: ctx.tenant,
          target: outcome.target,
          reason: data.reason,
          ...(outcome.ok ? {} : { errors: outcome.errors }),
          ...outcome.audit,
        },
      };
      yield {
        type: 'kernel.result',
        data: [
          asJson(
            outcome.ok
              ? { ok: true, value: outcome.value, target: outcome.target }
              : {
                  ok: false,
                  target: outcome.target,
                  errors: outcome.errors,
                  ...(outcome.conflict ? { conflict: true } : {}),
                  ...(outcome.problem ? { problem: outcome.problem } : {}),
                  ...(outcome.type ? { type: outcome.type } : {}),
                },
          ),
        ],
      };
    },
  };

  const capabilities: Capability[] = allActions.map((action) => ({
    descriptor: {
      id: action,
      version: '1',
      tenant: platformTenant,
      availableTo: '*',
      title: action,
      description: `Platform administration: ${action}`,
      input: {},
      interaction: ['unary'],
      accepts: ['application/json'],
      produces: ['application/json'],
      emits: ['x.platform.change', 'x.platform.rejected'],
      oversight: { interrupts: false, riskClass: 'minimal', aiDisclosure: '' },
    },
    strategy: { id: 'platform-admin', version: '1' },
    config: { action },
    grants: [],
  }));

  const kernel: Kernel = createKernel({
    strategies: [strategy as Strategy],
    capabilities,
    ports: {},
    policy: {
      decide: async (principal, action, resource) => {
        if (action !== 'invoke') return { allow: true };
        if (resource.id === 'platform.default.set' && principal.kind !== 'operator')
          return { allow: false, reason: 'only operators change platform defaults' };
        return { allow: true };
      },
    },
    ...(options.log ? { log: options.log } : {}),
    ...(options.tasks ? { tasks: options.tasks } : {}),
    now,
    newId,
  });

  const run = async <T>(
    principal: Principal,
    action: string,
    data: ActionInput,
  ): Promise<AdminResult<T>> => {
    const started = await kernel.invoke(principal, action, { data });
    const parts = await started.result;
    const body = parts[0]?.body;
    const result = (body?.kind === 'json' ? body.json : { ok: false, errors: [] }) as
      | { ok: true; value: T; target?: string }
      | {
          ok: false;
          errors: ValidationError[];
          conflict?: true;
          problem?: RightProblem;
          type?: string;
          target?: string;
        };
    const actor = principal.actor ?? principal;
    const tenant = principal.tenant ?? platformTenant;
    const connector = connectorCaller()?.principal;
    await records.appendAudit({
      task: started.task,
      tenant,
      action,
      actor: auditActorOf(actor, tenant),
      ...(principal.actor ? { onBehalfOf: principal.tenant } : {}),
      ...(connector && samePerson(connector, actor) ? { via: 'design-connector' as const } : {}),
      at: now().toISOString(),
      outcome: result.ok ? 'applied' : 'rejected',
      target: result.target || action,
      reason: data.reason,
    });
    if (actor.name) await options.names?.remember(actor, actor.name).catch(() => undefined);
    return { ...result, task: started.task };
  };

  const within = async <T>(
    principal: Principal,
    action: string,
    data: ActionInput,
    work: AdminWork<T>,
  ): Promise<{ value: T; task: string }> => {
    const call = crypto.randomUUID();
    const entry: NonNullable<ReturnType<typeof pending.get>> = { work };
    pending.set(call, entry);
    try {
      const result = await run<T>(principal, action, { ...data, call });
      if (entry.failed) throw entry.failed.error;
      if (!result.ok) throw new AdminRefused(result.errors, result.task, result.problem);
      return { value: entry.value as T, task: result.task };
    } finally {
      pending.delete(call);
    }
  };

  const performThen = async <T>(
    principal: Principal,
    action: string,
    data: ActionInput,
    then: (value: T) => Promise<void>,
  ): Promise<AdminResult<T>> => {
    const call = crypto.randomUUID();
    const entry: NonNullable<ReturnType<typeof pending.get>> = {
      then: then as (value: unknown) => Promise<void>,
    };
    pending.set(call, entry);
    try {
      const result = await run<T>(principal, action, { ...data, call });
      if (entry.failed) throw entry.failed.error;
      return result;
    } finally {
      pending.delete(call);
    }
  };

  const contentReason = (operator: Principal, tenant: string) => {
    const at = now().getTime();
    return records
      .contentReasons()
      .filter(
        (r) =>
          r.tenant === tenant &&
          r.operator === actorOf(operator) &&
          !r.endedAt &&
          new Date(r.openedAt).getTime() <= at &&
          new Date(r.expiresAt).getTime() > at,
      )
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt))[0];
  };

  const auditReader: Principal = { kind: 'operator', issuer: 'platform', subject: 'audit-reader' };

  return {
    platformTenant,
    kernel,
    perform: <T>(principal: Principal, action: string, data: ActionInput) =>
      run<T>(principal, action, data),
    performThen,
    within,
    publish: (
      principal: Principal,
      input: {
        definition: unknown;
        files: PromptFiles;
        reason: string;
        /** Publish only as version 1: refused with serviceIdTakenType when the id has any version. */
        newService?: boolean;
        expectedLatest?: number;
        author?: 'claude';
      },
    ) =>
      run<PublishedVersion>(principal, 'platform.service.publish', {
        ...input,
        tenant: principal.tenant ?? '',
      }),
    setTenantSetting: (
      principal: Principal,
      tenant: string,
      key: string,
      value: unknown,
      reason: string,
    ) => run(principal, 'platform.setting.set', { tenant, key, value: value ?? null, reason }),
    pin: (
      principal: Principal,
      tenant: string,
      key: string,
      version: number | null,
      reason: string,
    ) => run(principal, 'platform.setting.pin', { tenant, key, version, reason }),
    setDefault: (principal: Principal, key: string, value: unknown, reason: string) =>
      run(
        principal.tenant ? principal : { ...principal, tenant: platformTenant },
        'platform.default.set',
        {
          tenant: platformTenant,
          key,
          value,
          reason,
        },
      ),
    importTenant: (
      principal: Principal,
      tenant: string,
      bundle: unknown,
      onConflict: string,
      reason: string,
    ) =>
      run<ImportPlanItem[]>(principal, 'platform.tenant.import', {
        tenant,
        bundle,
        onConflict,
        reason,
      }),
    refreshModels: (principal: Principal, reason: string) =>
      run<Awaited<ReturnType<ModelAdmin['refresh']>> & { learned?: CapabilityLearning }>(
        { ...principal, tenant: platformTenant },
        'platform.models.refresh',
        { tenant: platformTenant, reason },
      ),
    classifyModel: (
      principal: Principal,
      id: string,
      classification: Parameters<ModelAdmin['classify']>[1],
      reason: string,
    ) =>
      run<ModelSummary>({ ...principal, tenant: platformTenant }, 'platform.models.classify', {
        tenant: platformTenant,
        id,
        classification,
        reason,
      }),
    giveContentReason: (
      operator: Principal,
      tenant: string,
      reason: string,
      operatorName?: string,
    ) =>
      run<ContentReason>({ ...operator, tenant, actor: operator }, 'platform.content.reason', {
        tenant,
        reason,
        ...(operatorName ? { operatorName } : {}),
      }),
    contentReason,
    recordContentRead: (operator: Principal, tenant: string, reason: string, target: string) =>
      records.appendAudit({
        task: newId(),
        tenant,
        action: 'platform.content.read',
        actor: actorOf(operator),
        onBehalfOf: tenant,
        at: now().toISOString(),
        outcome: 'applied',
        target: `content:${target}`,
        reason,
      }),
    /** One line a day for an operator's reads of one document, however many of its pages they turn (issue 1777). */
    recordDocumentRead: (
      operator: Principal,
      tenant: string,
      reason: string,
      document: { dataset: string; id: string },
    ) =>
      records.appendAuditOnce(
        {
          task: newId(),
          tenant,
          action: 'platform.content.read',
          actor: actorOf(operator),
          onBehalfOf: tenant,
          at: now().toISOString(),
          outcome: 'applied',
          target: `content:document:${document.dataset}:${document.id}`,
          reason,
        },
        osloDayStart(osloDay(now())).toISOString(),
      ),
    /** A person's change to their own data, such as a kept document added: audited, with no right to check. */
    recordOwnChange: (
      principal: Principal,
      action: string,
      tenant: string,
      target: string,
      reason: string,
    ) =>
      records.appendAudit({
        task: newId(),
        tenant,
        action,
        actor: auditActorOf(principal, tenant),
        at: now().toISOString(),
        outcome: 'applied',
        target,
        reason,
      }),
    tenantNames: async () =>
      new Map((await (options.tenants?.() ?? [])).map((t) => [t.orgNumber, t.name])),
    check,
    importCheck,
    audit: async (tenant?: string) =>
      (await records.audit(tenant)).filter(
        (e) => !(e.action === 'platform.hook.feedback' && e.target.startsWith('task:')),
      ),
    events: async (task: string): Promise<Event[]> => {
      const events: Event[] = [];
      try {
        for await (const e of await kernel.events(auditReader, task, { audience: 'audit' }))
          if (e.type !== 'kernel.feedback') events.push(e);
      } catch (error) {
        if (error instanceof KernelError && error.code === 'not_found') return [];
        throw error;
      }
      return events;
    },
    task: async (task: string) => {
      try {
        return await kernel.task(auditReader, task);
      } catch (error) {
        if (error instanceof KernelError && error.code === 'not_found') return undefined;
        throw error;
      }
    },
  };
};

export type Admin = ReturnType<typeof createAdmin>;
