import { withFlagDetails } from './flag-audit.js';
import { organisationNames } from './organisation-names.js';
import { isHiddenAuditTarget } from './internal-services.js';
import { refusedAsArchived, serviceArchived, serviceArchivedType } from './archived-services.js';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { auditFilterQuery, auditMatches } from './audit-filter.js';
import { inboxTypes, waitingByTenant, type InboxItem } from './operator-inbox.js';
import type { Context } from 'hono';
import { toJSONSchema } from 'zod';
import type { Principal, Task } from '@genai/contracts';
import { testRunnerScope } from '@genai/identity';
import {
  apiIdPattern,
  capabilities,
  operationKindPattern,
  parameterRuleProblems,
  parameterRules,
} from '@genai/port-model';
import {
  exportTenant,
  importTenant,
  type DefinitionStore,
  type ServiceSettings,
  type SettingsRegistry,
} from '@genai/definitions';
import { refusedRight, type Access } from './access.js';
import { isOperator, requireRight, rights, rightsOf, seesUsage } from './rights.js';
import {
  actorOf,
  auditVias,
  operatorOnlyRefused,
  operatorOnlySettingType,
  settingsConflictMessage,
  settingWriterOf,
  shareOperatorOnlyType,
  sharingRefused,
  type Admin,
  type AdminResult,
  type AuditEntry as AuditRecord,
  type ModelAdmin,
} from './admin.js';
import {
  actorNameOf,
  type Authenticator,
  changeReason,
  changeReasonOf,
  isReasonLongEnough,
  problem,
  problemContent,
  problems,
  reasonTooShort,
  RunErasure,
} from './http.js';
import { originOf, serviceOrigin, type DraftOrigin } from './draft-runner.js';
import { osloDay } from './content-reason.js';
import { t } from './i18n/index.js';
import { readOnlyInLockdown } from './lockdown.js';
import { onlyTypes, toTimeline, type TaskReader } from './timeline.js';
import { hiddenKeptTurns, withoutTurnContent, type KeptTurnsOf } from './kept-turns.js';
import { withContentReason } from './openapi/content-reason.js';
import { isPersonActor, type ActorNames } from './actor-names.js';
import type { AuditTargetNames } from './audit-target-names.js';
import { shownReason } from './system-reasons.js';
import type { ServiceDrafts } from './service-drafts.js';

const draftOriginNames: Record<DraftOrigin, () => string> = {
  builder: () => t('runs.originBuilder'),
  playground: () => t('runs.originPlayground'),
  'skill-test': () => t('runs.originSkillTest'),
  assistant: () => t('runs.originAssistant'),
  trial: () => t('runs.originTrial'),
  memory: () => t('runs.originMemory'),
};

export interface PlatformApiOptions {
  store: DefinitionStore;
  settings: SettingsRegistry;
  auth: Authenticator;
  admin: Admin;
  access: Access;
  tasks: TaskReader;
  /** The runs that read a kept document, whose content others may not read (ADR 0077). */
  keptTurns?: KeptTurnsOf;
  models?: ModelAdmin;
  tenantDirectory?: () => Promise<
    { orgNumber: string; name: string; status?: 'active' | 'onboarding' | 'paused' }[]
  >;
  organisationName?: (orgNumber: string) => string | undefined;
  registeredName?: (orgNumber: string) => Promise<string | undefined>;
  tenantQuota?: (
    tenant: string,
  ) => Promise<{ usedPercent: number; usedTokens?: number; monthlyTokens?: number }>;
  inbox?: (viewer: Principal) => Promise<InboxItem[]>;
  lifecycle?: (tenant: string, service: string) => Promise<{ state: string }>;
  names?: ActorNames;
  targetNames?: AuditTargetNames;
  drafts?: Pick<ServiceDrafts, 'followPublish'>;
  now?: () => Date;
  lockdown?: boolean;
  rightsFromEntraGroups?: boolean;
  accessContact?: string;
}

const tenantParam = z
  .string()
  .openapi({ param: { name: 'tenant', in: 'path' }, example: '991825827' });
const keyParam = z.string().openapi({ param: { name: 'key', in: 'path' }, example: 'search.topK' });
const dryRunQuery = z.object({
  dryRun: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ param: { name: 'dryRun', in: 'query' } }),
});

const optionalSchema = (schema: unknown) => {
  try {
    return {
      schema: toJSONSchema(schema as Parameters<typeof toJSONSchema>[0]) as Record<string, unknown>,
    };
  } catch {
    return {};
  }
};

const operatorOnlyForbidden = {
  content: problemContent,
  description: `Not allowed for this tenant, or ${operatorOnlySettingType}: a limit only an operator changes for a tenant`,
};

const conflict = {
  content: problemContent,
  description: 'Changed elsewhere since it was read; reload and try again',
};

const json = (schema: z.ZodType, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const SettingInfo = z
  .object({
    key: z.string(),
    description: z.string(),
    category: z.string(),
    axis: z.enum(['service', 'dataset']),
    sensitivity: z.enum(['normal', 'secret']),
    default: z.unknown(),
    settableAt: z.array(z.string()),
    operatorOnly: z.boolean().optional().openapi({
      description: 'At the tenant layer only an operator sets it',
    }),
    schema: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('SettingInfo');

const TenantSettingsShape = z.object({
  values: z.record(z.string(), z.unknown()),
  pins: z.record(z.string(), z.number()),
});

const SettingOverrides = z
  .object({
    tenants: z.record(z.string(), TenantSettingsShape),
    services: z.array(
      z.object({
        tenant: z.string(),
        service: z.string(),
        version: z.number(),
        settings: z.record(z.string(), z.unknown()),
      }),
    ),
  })
  .openapi('SettingOverrides');

const DefaultVersion = z
  .object({
    key: z.string(),
    version: z.number().int(),
    value: z.unknown(),
    changedAt: z.string().optional(),
    changedBy: z.string().optional(),
    reason: z.string().optional(),
  })
  .openapi('DefaultVersion');

const TenantSettings = TenantSettingsShape.openapi('TenantSettings');

const Effective = z
  .record(
    z.string(),
    z.object({
      key: z.string(),
      value: z.unknown(),
      source: z.string(),
      pinnedVersion: z.number().optional(),
      defaultVersion: z.number(),
      overridden: z.array(z.object({ layer: z.string(), value: z.unknown() })),
      rejected: z.array(z.object({ layer: z.string(), reason: z.string() })),
      locked: z.string().optional(),
    }),
  )
  .openapi('EffectiveSettings');

const Impact = z
  .object({
    tenant: z.string(),
    service: z.string(),
    version: z.number(),
    status: z.enum(['changes', 'pinned', 'overridden', 'unchanged']),
    before: z.unknown(),
    after: z.unknown(),
  })
  .openapi('ServiceImpact');

const Preview = z
  .object({ dryRun: z.literal(true), services: z.array(Impact) })
  .catchall(z.unknown())
  .openapi('Preview');

const Applied = z.object({ task: z.string(), value: z.unknown() }).openapi('AppliedChange');

const GivenContentReason = z
  .object({
    tenant: z.string(),
    reason: z.string(),
    day: z.string().describe('The Oslo date the reason applies to'),
    expiresAt: z.string(),
  })
  .openapi('ContentReason');

const AuditEntry = z
  .object({
    task: z.string(),
    tenant: z.string(),
    action: z.string(),
    actor: z.string(),
    actorName: z.string().optional(),
    onBehalfOf: z.string().optional(),
    via: z
      .enum(auditVias)
      .optional()
      .describe('Set when the person acted through a connector, such as Claude in Utforming'),
    at: z.string(),
    outcome: z.enum(['applied', 'rejected']),
    target: z.string(),
    targetName: z
      .string()
      .optional()
      .describe('The human name of the target, such as the title of a demo, when it has one'),
    reason: z.string(),
    systemReason: z
      .literal(true)
      .optional()
      .describe(
        "The reason matches one the platform or the portal writes itself, shown in the caller's language",
      ),
    flag: z
      .object({
        key: z.string(),
        on: z.boolean().nullable().optional().describe('Null when the personal choice was removed'),
        person: z
          .object({ self: z.boolean(), name: z.string().optional() })
          .optional()
          .describe('Set when the change concerned one person'),
      })
      .optional()
      .describe('What a feature flag change did, for platform.flag.* entries'),
  })
  .openapi('AuditEntry');

const ImportPlan = z
  .object({
    dryRun: z.boolean(),
    task: z.string().optional(),
    plan: z.array(z.object({ target: z.string(), action: z.string(), conflict: z.boolean() })),
  })
  .openapi('ImportPlan');

const valueBody = {
  required: true,
  content: { 'application/json': { schema: z.object({ value: z.unknown() }) } },
};

const Block = z.object({
  kind: z.enum(['quote', 'kv', 'list', 'tags', 'answer', 'note', 'error', 'reasoning']),
  label: z.string().optional(),
  text: z.string().optional(),
  rows: z.array(z.tuple([z.string(), z.string()])).optional(),
  items: z.union([z.array(z.string()), z.array(z.tuple([z.string(), z.string()]))]).optional(),
  sources: z.array(z.string()).optional(),
  calls: z.literal(true).optional(),
  usage: z.literal(true).optional(),
  media: z
    .array(z.object({ id: z.string(), mediaType: z.string(), bytes: z.number().int() }))
    .optional(),
});

const RunStats = z
  .object({
    iterations: z.number().int(),
    toolCalls: z.number().int(),
    chunksRead: z.number().int(),
    documents: z.number().int(),
    warnings: z.array(z.string()),
    inputTokens: z.number().int().optional(),
    outputTokens: z.number().int().optional(),
    cachedInputTokens: z.number().int().optional(),
    costMicroNok: z.number().int().optional(),
    unpricedTokens: z.number().int().optional(),
    units: z.record(z.string(), z.number()).optional(),
    unpricedUnits: z.record(z.string(), z.number()).optional(),
    byModel: z
      .array(
        z.object({
          model: z.string(),
          inputTokens: z.number().int(),
          outputTokens: z.number().int(),
          calls: z.number().int(),
          costMicroNok: z.number().int().optional(),
        }),
      )
      .optional(),
    citedSources: z
      .number()
      .int()
      .optional()
      .describe('How many distinct chunks the answer cites; absent until the run has a result'),
  })
  .openapi('RunStats');

const Timeline = z
  .object({
    id: z.string(),
    service: z.string(),
    serviceName: z.string().optional(),
    status: z.enum(['running', 'interrupted', 'completed', 'failed', 'cancelled']),
    trigger: z.string(),
    caller: z.string(),
    startedAt: z.string(),
    durationSeconds: z.number(),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    costOre: z.number().optional(),
    units: z
      .record(z.string(), z.number())
      .optional()
      .describe('Units besides tokens, built in or open, by name'),
    unpricedUnits: z.record(z.string(), z.number()).optional(),
    costMicroNok: z.number().int().nullable().optional(),
    priced: z.boolean().optional(),
    erasure: RunErasure.optional(),
    contentHidden: z
      .literal('kept-document')
      .optional()
      .describe(
        "The run read the person's own kept document: its question, answer, model text and read chunks are left out for everyone but the person, an operator always, and colleagues unless the service shows kept turns",
      ),
    steps: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        title: z.string(),
        summary: z.string(),
        at: z.number(),
        durationSeconds: z.number().optional(),
        blocks: z.array(Block),
        state: z.enum(['running', 'failed', 'skipped', 'partial', 'waiting']).optional(),
        depth: z.number().int().optional(),
        tokens: z.number().int().optional(),
        model: z.string().optional(),
        iteration: z.number().int().optional(),
        warning: z.literal(true).optional(),
        reads: z
          .array(
            z.object({
              chunks: z.array(
                z.object({
                  id: z.string(),
                  document: z.string().optional(),
                  position: z.number().int().optional(),
                  page: z.number().int().optional(),
                  title: z.string().optional(),
                }),
              ),
              auto: z.literal(true).optional(),
              request: z
                .object({
                  chunkIds: z.array(z.string()).optional(),
                  document: z.string().optional(),
                  chunkRange: z
                    .object({ from: z.number().int().optional(), to: z.number().int().optional() })
                    .optional(),
                })
                .optional()
                .describe('What the read asked for; only for those who manage services'),
            }),
          )
          .optional()
          .describe('The chunks a read step read, in order'),
        phase: z
          .string()
          .optional()
          .describe(
            'The phase the step belongs to: plan, search, assess or answer for agent-loop, the top-level step id for a step flow',
          ),
        phaseTitle: z.string().optional().describe("The phase's name in the caller's language"),
        costNok: z
          .number()
          .nullable()
          .optional()
          .describe(
            "What the step's model, embedding and rerank calls cost in kroner; null when one had no price; absent without view-usage",
          ),
        raw: z.unknown().optional(),
      }),
    ),
    evidence: z
      .array(
        z.object({
          step: z.string(),
          read: z.array(z.string()).describe('Chunk ids the step read'),
          cited: z.array(z.string()).describe('Chunk ids the step cited'),
          claims: z.object({ checked: z.number().int(), supported: z.number().int() }).optional(),
        }),
      )
      .optional()
      .describe(
        'What each step of a technique run read, cited and checked; left out for a hidden kept turn',
      ),
    omittedSteps: z.number().int().optional().describe('How many steps the types filter left out'),
    stats: RunStats,
  })
  .openapi('TaskTimeline');

const OperatorTenant = z
  .object({
    orgNumber: z.string(),
    name: z.string(),
    status: z.enum(['active', 'onboarding', 'paused']),
    services: z.number().int(),
    quotaUsedPercent: z.number(),
    usedTokens: z
      .number()
      .int()
      .optional()
      .describe('Tokens used this calendar month, as quota enforcement counts them'),
    monthlyTokens: z
      .number()
      .int()
      .optional()
      .describe('The monthly token quota, from usage.monthlyTokens'),
    waiting: z
      .object({
        count: z.number().int(),
        blocks: z.boolean().describe('Whether any of it stops the tenant from going on'),
        types: z.array(z.enum(inboxTypes)),
      })
      .optional()
      .describe('What waits on an operator for this tenant, as GET /operator/inbox lists it'),
  })
  .openapi('OperatorTenant');

const MyOrganisation = z
  .object({
    orgNumber: z.string(),
    name: z.string(),
    rights: z.array(z.enum(rights as [string, ...string[]])),
  })
  .openapi('MyOrganisation');

const routes = {
  me: createRoute({
    method: 'get',
    path: '/me',
    summary:
      'The organisations the signed-in person may act for, with names and rights, for logins whose token lists none',
    responses: {
      200: json(
        z.object({
          organisations: z.array(MyOrganisation),
          email: z.string().optional().openapi({
            description: "The signed-in person's email, only when the login token carried one",
          }),
          operator: z.literal(true).optional().openapi({
            description: 'Present for a platform operator, who may approve what needs one',
          }),
          lockdownReadOnly: z.literal(true).optional().openapi({
            description:
              'Present only in a locked environment when the login may only read: not a trusted Entra login and not in MEMBER_ENTRA_GROUPS',
          }),
          rightsFrom: z.literal('entra-groups').optional().openapi({
            description:
              'Present when Entra ID groups give the rights instead of Altinn, so apps name the right place to change them',
          }),
          accessContact: z.string().optional().openapi({
            description:
              'Who adds people to the Entra ID groups, from ACCESS_CONTACT; present only with rightsFrom',
          }),
        }),
        'Organisations',
      ),
      401: problems[401],
    },
  }),
  timeline: withContentReason(
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/tasks/{task}/timeline',
      summary:
        'A task as a timeline: status, numbers and steps, with the error details only for those who manage services',
      request: {
        params: z.object({
          tenant: tenantParam,
          task: z.string().openapi({ param: { name: 'task', in: 'path' } }),
        }),
        query: z.object({
          types: z
            .string()
            .optional()
            .describe(
              'Comma-separated step types to keep, for example read,model; other steps are left out',
            ),
        }),
      },
      responses: {
        200: json(Timeline, 'Timeline'),
        401: problems[401],
        403: problems[403],
        404: problems[404],
      },
    }),
  ),
  settingOverrides: createRoute({
    method: 'get',
    path: '/operator/settings/overrides',
    summary:
      'Every tenant value, pin and service value set on top of the platform defaults (operators)',
    responses: {
      200: json(SettingOverrides, 'Overrides'),
      401: problems[401],
      403: problems[403],
    },
  }),
  operatorTenants: createRoute({
    method: 'get',
    path: '/operator/tenants',
    summary: 'Every tenant on the platform (operators)',
    responses: {
      200: json(z.object({ data: z.array(OperatorTenant) }), 'Tenants'),
      401: problems[401],
      403: problems[403],
    },
  }),
  settings: createRoute({
    method: 'get',
    path: '/settings',
    summary: 'List the settings the platform defines',
    responses: {
      200: json(z.object({ data: z.array(SettingInfo) }), 'Setting definitions'),
      401: problems[401],
    },
  }),
  defaults: createRoute({
    method: 'get',
    path: '/settings/defaults',
    summary: 'Current platform default for every setting, with its version',
    responses: {
      200: json(z.object({ data: z.array(DefaultVersion) }), 'Defaults'),
      401: problems[401],
    },
  }),
  changelog: createRoute({
    method: 'get',
    path: '/settings/defaults/{key}/changelog',
    summary: 'Every change to a platform default',
    request: { params: z.object({ key: keyParam }) },
    responses: {
      200: json(z.object({ data: z.array(DefaultVersion) }), 'Changes'),
      401: problems[401],
      404: problems[404],
    },
  }),
  setDefault: createRoute({
    method: 'put',
    path: '/settings/defaults/{key}',
    summary:
      'Change a platform default (operators); dryRun shows which services change and which are pinned',
    request: {
      params: z.object({ key: keyParam }),
      query: dryRunQuery,
      headers: changeReason,
      body: valueBody,
    },
    responses: {
      200: json(z.union([Applied, Preview]), 'Applied or previewed'),
      400: problems[400],
      401: problems[401],
      403: problems[403],
      422: problems[422],
    },
  }),
  tenantSettings: createRoute({
    method: 'get',
    path: '/tenants/{tenant}/settings',
    summary: "A tenant's own values and pins",
    request: { params: z.object({ tenant: tenantParam }) },
    responses: {
      200: json(TenantSettings, 'Tenant settings'),
      401: problems[401],
      403: problems[403],
      404: problems[404],
    },
  }),
  effective: createRoute({
    method: 'get',
    path: '/tenants/{tenant}/settings/effective',
    summary: 'Effective settings with provenance: winning layer, what it overrode, pinned version',
    request: {
      params: z.object({ tenant: tenantParam }),
      query: z.object({
        service: z
          .string()
          .optional()
          .openapi({ param: { name: 'service', in: 'query' } }),
      }),
    },
    responses: {
      200: json(Effective, 'Effective settings'),
      401: problems[401],
      403: problems[403],
      404: problems[404],
    },
  }),
  tenantOverrides: createRoute({
    method: 'get',
    path: '/tenants/{tenant}/settings/overrides',
    summary: "The tenant's services that set their own value for one setting (any member)",
    request: {
      params: z.object({ tenant: tenantParam }),
      query: z.object({
        key: z
          .string()
          .min(1)
          .openapi({ param: { name: 'key', in: 'query' }, example: 'answers.showSources' }),
      }),
    },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              service: z.string(),
              name: z.string(),
              value: z.unknown().describe("The service's own value, which wins over the tenant's"),
            }),
          ),
        }),
        'Services with their own value',
      ),
      400: problems[400],
      401: problems[401],
      404: problems[404],
    },
  }),
  setTenant: createRoute({
    method: 'put',
    path: '/tenants/{tenant}/settings/{key}',
    summary: 'Set a tenant value; dryRun shows before, after and affected services',
    request: {
      params: z.object({ tenant: tenantParam, key: keyParam }),
      query: dryRunQuery,
      headers: changeReason,
      body: valueBody,
    },
    responses: {
      200: json(z.union([Applied, Preview]), 'Applied or previewed'),
      400: problems[400],
      401: problems[401],
      403: operatorOnlyForbidden,
      409: conflict,
      422: problems[422],
      404: problems[404],
    },
  }),
  unsetTenant: createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/settings/{key}',
    summary: 'Remove a tenant value so the platform default applies',
    request: { params: z.object({ tenant: tenantParam, key: keyParam }), headers: changeReason },
    responses: {
      200: json(Applied, 'Removed'),
      401: problems[401],
      403: operatorOnlyForbidden,
      409: conflict,
      422: problems[422],
      404: problems[404],
    },
  }),
  pin: createRoute({
    method: 'put',
    path: '/tenants/{tenant}/pins/{key}',
    summary: 'Pin a platform default to a version, or unpin with null',
    request: {
      params: z.object({ tenant: tenantParam, key: keyParam }),
      headers: changeReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({ version: z.number().int().positive().nullable() }),
          },
        },
      },
    },
    responses: {
      200: json(Applied, 'Pinned'),
      400: problems[400],
      401: problems[401],
      403: operatorOnlyForbidden,
      409: conflict,
      422: problems[422],
      404: problems[404],
    },
  }),
  exportTenant: withContentReason(
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/export',
      summary: "Export a tenant's definitions, prompt files and settings; secrets stay references",
      request: { params: z.object({ tenant: tenantParam }) },
      responses: {
        200: json(z.record(z.string(), z.unknown()), 'Bundle'),
        401: problems[401],
        403: problems[403],
        404: problems[404],
      },
    }),
  ),
  importTenant: createRoute({
    method: 'post',
    path: '/tenants/{tenant}/import',
    summary: 'Import a bundle into a tenant, with dry run and a conflict choice',
    request: {
      params: z.object({ tenant: tenantParam }),
      query: dryRunQuery.extend({
        onConflict: z
          .enum(['skip', 'overwrite'])
          .default('skip')
          .openapi({ param: { name: 'onConflict', in: 'query' } }),
      }),
      headers: changeReason,
      body: {
        required: true,
        content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } },
      },
    },
    responses: {
      200: json(ImportPlan, 'Plan'),
      400: problems[400],
      401: problems[401],
      403: {
        content: problemContent,
        description: `Not allowed for this tenant; ${shareOperatorOnlyType}: the bundle changes a service's spec.availableTo, which only operators change, or shares a code Block with everyone; or ${operatorOnlySettingType}: the bundle sets or pins a limit only an operator changes for a tenant`,
      },
      409: {
        content: problemContent,
        description: `Changed elsewhere since it was read; or ${serviceArchivedType}: the bundle would publish a new version of an archived service, and nothing is imported (errors name the service)`,
      },
      422: problems[422],
      404: problems[404],
    },
  }),
  contentReason: createRoute({
    method: 'post',
    path: '/operator/tenants/{tenant}/content-reason',
    summary:
      "Give the reason an operator reads a tenant's content today (operators); it holds for that operator and tenant until the Oslo day ends, and the tenant's audit shows it with every content read",
    request: {
      params: z.object({ tenant: z.string().regex(/^\d{9}$/) }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              reason: z.string().refine(isReasonLongEnough, reasonTooShort),
            }),
          },
        },
      },
    },
    responses: {
      201: json(GivenContentReason, 'Given'),
      400: problems[400],
      401: problems[401],
      403: problems[403],
      422: problems[422],
    },
  }),
  audit: createRoute({
    method: 'get',
    path: '/tenants/{tenant}/audit',
    summary: 'Administrative changes in a tenant, each backed by a platform task',
    description:
      'Oldest first. With limit or offset the page is newest first: offset skips that many of the newest entries. from, to, actor, action and by narrow the entries before paging, and total counts what they keep.',
    request: {
      params: z.object({ tenant: tenantParam }),
      query: z.object({
        ...auditFilterQuery,
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .openapi({ param: { name: 'limit', in: 'query' }, description: '1 to 500' }),
        offset: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .openapi({ param: { name: 'offset', in: 'query' } }),
      }),
    },
    responses: {
      200: json(
        z.object({
          data: z.array(AuditEntry),
          total: z
            .number()
            .int()
            .openapi({ description: 'Entries the caller may see that match the filters' }),
        }),
        'Audit log',
      ),
      400: problems[400],
      401: problems[401],
      403: problems[403],
      404: problems[404],
    },
  }),
  auditTask: withContentReason(
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/audit/{task}',
      summary: 'One administrative task with its audit events',
      request: {
        params: z.object({
          tenant: tenantParam,
          task: z.string().openapi({ param: { name: 'task', in: 'path' } }),
        }),
      },
      responses: {
        200: json(
          z.object({
            task: z.record(z.string(), z.unknown()),
            events: z.array(z.record(z.string(), z.unknown())),
          }),
          'Task',
        ),
        401: problems[401],
        403: problems[403],
        404: problems[404],
      },
    }),
  ),
};

const OperatorModel = z
  .looseObject({
    id: z.string(),
    kind: z
      .string()
      .optional()
      .describe(
        'What the model is for: chat, embed, rerank, decide, or a kind genki has no port for, such as evaluation; unknown when nothing says',
      ),
    kindFrom: z
      .enum(['listing', 'operator', 'name'])
      .optional()
      .describe("For a discovered model: the provider's listing, the operator's rule, or its name"),
    listedEndpoints: z
      .array(z.string())
      .optional()
      .describe("The paths the provider's listing says the model answers on"),
    endpoint: z.string().optional(),
    deployment: z.string().optional(),
    family: z.string().optional(),
    residency: z.string(),
    capabilities: z.array(z.string()),
    apis: z
      .record(z.string(), z.string())
      .optional()
      .describe('The API the model binds for each operation kind it offers'),
    operations: z.array(z.string()).optional().describe('The kinds it offers, the keys of apis'),
    enabled: z.boolean(),
    origin: z.string().optional(),
    classified: z.boolean().optional(),
    parameters: parameterRules.optional(),
    rejectedParameters: z.record(z.string(), z.string()).optional(),
    learned: z
      .record(
        z.string(),
        z.object({ has: z.boolean(), at: z.string(), by: z.enum(['listing', 'call']) }),
      )
      .optional()
      .describe('Capabilities genki checked itself, and when; absent once an operator sets them'),
    transport: z
      .object({ api: z.string(), source: z.enum(['configured', 'learned', 'default']) })
      .optional(),
  })
  .openapi('OperatorModel');

const ModelClassificationBody = z
  .strictObject({
    residency: z.enum(['norway', 'eu', 'global']).optional(),
    capabilities: z.array(z.enum(capabilities)).optional(),
    apis: z
      .record(z.string().regex(operationKindPattern), z.string().regex(apiIdPattern))
      .optional()
      .describe(
        'One API per operation kind, such as { chat: openai/responses@1 }; the API must be of that kind and in a family the connection offers',
      ),
    enabled: z.boolean().optional(),
    parameters: parameterRules.optional(),
  })
  .openapi('ModelClassification');

const RefreshResult = z
  .object({
    discovered: z.number(),
    failed: z.array(z.object({ endpoint: z.string(), error: z.string() })),
    learned: z
      .object({
        checked: z.array(z.object({ model: z.string(), capability: z.string(), has: z.boolean() })),
        calls: z.number(),
        deferred: z.number().describe('Checks left for the next refresh, over the cap'),
        usage: z.record(z.string(), z.unknown()),
      })
      .optional()
      .describe('What a few small calls found out about discovered models'),
  })
  .openapi('ModelRefreshResult');

const modelRoutes = {
  list: createRoute({
    method: 'get',
    path: '/operator/models',
    summary: 'Every model on the platform, discovered or from the catalog (operators)',
    responses: {
      200: json(z.object({ data: z.array(OperatorModel) }), 'Models'),
      401: problems[401],
      403: problems[403],
    },
  }),
  refresh: createRoute({
    method: 'post',
    path: '/operator/models/refresh',
    summary:
      'Discover models from every endpoint again, and check what new ones can do (operators, audited)',
    request: { headers: changeReason },
    responses: {
      200: json(RefreshResult, 'What was found'),
      400: problems[400],
      401: problems[401],
      403: problems[403],
    },
  }),
};

const modelFailureStatus = (errors: { path: string }[]) =>
  errors.some((e) => e.path === 'principal')
    ? 403
    : errors.some((e) => e.path === 'id')
      ? 404
      : 422;

const registerModelRoutes = (app: OpenAPIHono, options: PlatformApiOptions, models: ModelAdmin) => {
  const { auth, admin } = options;

  app.openapi(modelRoutes.list, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    if (principal.kind !== 'operator') return problem(c, 403, 'Only operators manage models');
    return c.json({ data: models.describe() }, 200);
  });

  app.openapi(modelRoutes.refresh, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const result = await admin.refreshModels(principal, changeReasonOf(c) ?? '');
    c.header('genai-task', result.task);
    if (!result.ok)
      return problem(c, 403, 'Only operators manage models', { errors: result.errors });
    return c.json(result.value, 200);
  });

  app.openAPIRegistry.registerPath({
    method: 'patch',
    path: '/operator/models/{id}',
    summary:
      'Classify a model: residency, capabilities, on or off (operators, audited). The id may contain slashes.',
    request: {
      params: z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) }),
      headers: changeReason,
      body: { content: { 'application/json': { schema: ModelClassificationBody } } },
    },
    responses: {
      200: json(OperatorModel, 'The model after the change'),
      400: problems[400],
      401: problems[401],
      403: problems[403],
      404: problems[404],
    },
  });

  app.patch('/operator/models/:id{.+}', async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const reason = changeReason.safeParse({ 'change-reason': changeReasonOf(c) ?? '' });
    if (!reason.success)
      return problem(c, 400, 'Invalid request', {
        errors: [{ path: 'change-reason', message: reasonTooShort }],
      });
    const body = ModelClassificationBody.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success)
      return problem(c, 400, 'Invalid request', {
        errors: body.error.issues.map((i) => ({
          path: i.path.map(String).join('.'),
          message: i.message,
        })),
      });
    const invalid = parameterRuleProblems(body.data.parameters ?? {});
    if (invalid.length > 0)
      return problem(c, 400, 'Invalid request', {
        errors: invalid.map((message) => ({ path: 'parameters', message })),
      });
    const id = c.req.param('id');
    const result = await admin.classifyModel(
      principal,
      id,
      body.data as Parameters<ModelAdmin['classify']>[1],
      reason.data['change-reason'],
    );
    c.header('genai-task', result.task);
    if (!result.ok) {
      const status = modelFailureStatus(result.errors);
      return problem(
        c,
        status,
        status === 403 ? 'Only operators manage models' : `No model ${id}`,
        {
          errors: result.errors,
        },
      );
    }
    return c.json(result.value, 200);
  });
};

const startedBy = (task: Task, principal: Principal) =>
  task.principal.id === JSON.stringify([principal.issuer, principal.subject]);

export const visibleToTenant = (entry: AuditRecord, tenant: string) =>
  !entry.actor.startsWith('operator:') ||
  entry.onBehalfOf === tenant ||
  new RegExp(`(^|[:/])${tenant}([/:@]|$)`).test(entry.target);

export const registerPlatformRoutes = (app: OpenAPIHono, options: PlatformApiOptions) => {
  const { store, settings, auth, admin, access } = options;
  if (options.models) registerModelRoutes(app, options, options.models);

  const services = async (): Promise<ServiceSettings[]> => {
    const seen = new Map<string, ServiceSettings>();
    for (const c of await store.capabilities()) {
      const key = `${c.service.tenant}/${c.service.id}`;
      if (seen.has(key)) continue;
      const config = c.capability.config as { settings?: Record<string, unknown> };
      seen.set(key, { ...c.service, service: c.service.id, settings: config.settings ?? {} });
    }
    return [...seen.values()];
  };

  const now = options.now ?? (() => new Date());

  const serviceNameOf = async (capability: string) => {
    const origin = originOf(capability);
    if (origin !== serviceOrigin) return draftOriginNames[origin]();
    return (await store.capabilities()).find((c) => c.capability.descriptor.id === capability)
      ?.capability.descriptor.title;
  };

  app.openapi(routes.timeline, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant, task } = c.req.valid('param');
    const { types } = c.req.valid('query');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const found = await options.tasks.task(task);
    if (!found || found.tenant !== tenant) return problem(c, 404, 'Not found');
    const lacking =
      !startedBy(found, principal) && refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const erasure = await options.tasks.erasure?.(tenant, task);
    const capabilities = await store.capabilities();
    const hidden = await hiddenKeptTurns(options.keptTurns, principal, [found], {
      managesServices: requireRight(acting, tenant, 'manage-services').ok,
      configOf: (id) =>
        capabilities.find((c) => c.capability.descriptor.id === id)?.capability.config,
    });
    const full = toTimeline(
      found,
      await options.tasks.events(task),
      now(),
      await serviceNameOf(found.service.capability.id),
      {
        details: requireRight(acting, tenant, 'manage-services').ok,
        usage: startedBy(found, principal) || seesUsage(acting, tenant),
        ...(erasure ? { erasure } : {}),
      },
    );
    const timeline = hidden.has(found.id) ? withoutTurnContent(full) : full;
    return c.json(types ? onlyTypes(timeline, types) : timeline, 200);
  });

  app.openapi(routes.settingOverrides, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    if (principal.kind !== 'operator') return problem(c, 403, 'Only operators see every tenant');
    const all = await services();
    const directory = (await options.tenantDirectory?.()) ?? [];
    const orgs = [...new Set([...directory.map((d) => d.orgNumber), ...all.map((s) => s.tenant)])];
    return c.json(
      {
        tenants: Object.fromEntries(orgs.sort().map((org) => [org, settings.tenant(org)])),
        services: all.filter((s) => Object.keys(s.settings).length > 0),
      },
      200,
    );
  });

  app.openapi(routes.me, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const orgs = [
      ...new Set([
        ...(principal.authorizedFor ?? []).map((a) => a.org),
        ...(principal.tenant ? [principal.tenant] : []),
      ]),
    ];
    const names = await organisationNames(orgs, principal.orgNames, options);
    return c.json(
      {
        organisations: orgs.map((orgNumber, i) => ({
          orgNumber,
          name: names[i] ?? orgNumber,
          rights: [...rightsOf(principal, orgNumber)],
        })),
        ...(principal.email ? { email: principal.email } : {}),
        ...(isOperator(principal) ? { operator: true as const } : {}),
        ...(options.lockdown && readOnlyInLockdown(principal) ? { lockdownReadOnly: true } : {}),
        ...(options.rightsFromEntraGroups ? { rightsFrom: 'entra-groups' as const } : {}),
        ...(options.rightsFromEntraGroups && options.accessContact
          ? { accessContact: options.accessContact }
          : {}),
      },
      200,
    );
  });

  app.openapi(routes.operatorTenants, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    if (principal.kind !== 'operator') return problem(c, 403, 'Only operators list tenants');
    const counts = new Map<string, number>();
    for (const s of await services()) {
      const archived = (await options.lifecycle?.(s.tenant, s.service))?.state === 'archived';
      counts.set(s.tenant, (counts.get(s.tenant) ?? 0) + (archived ? 0 : 1));
    }
    const directory = (await options.tenantDirectory?.()) ?? [];
    const orgs = [...new Set([...directory.map((d) => d.orgNumber), ...counts.keys()])].sort();
    const showsTokens = !principal.scopes?.includes(testRunnerScope);
    const [quotas, inbox] = await Promise.all([
      Promise.all(orgs.map((org) => options.tenantQuota?.(org))),
      (showsTokens ? options.inbox?.(principal) : undefined) ?? Promise.resolve([]),
    ]);
    const waiting = waitingByTenant(inbox, orgs);
    const looked = await organisationNames(orgs, undefined, {
      ...options,
      tenantDirectory: async () => directory,
    });
    return c.json(
      {
        data: orgs.map((orgNumber, i) => {
          const entry = directory.find((d) => d.orgNumber === orgNumber);
          const count = counts.get(orgNumber) ?? 0;
          const quota = quotas[i];
          return {
            orgNumber,
            name: looked[i] ?? orgNumber,
            status: entry?.status ?? (count > 0 ? ('active' as const) : ('onboarding' as const)),
            services: count,
            quotaUsedPercent: quota?.usedPercent ?? 0,
            ...(showsTokens && quota?.usedTokens !== undefined
              ? { usedTokens: quota.usedTokens }
              : {}),
            ...(showsTokens && quota?.monthlyTokens !== undefined
              ? { monthlyTokens: quota.monthlyTokens }
              : {}),
            ...(waiting.has(orgNumber) ? { waiting: waiting.get(orgNumber) } : {}),
          };
        }),
      },
      200,
    );
  });

  const conflicted = (c: Context) =>
    c.json(
      {
        type: 'about:blank',
        title: 'Changed elsewhere',
        status: 409,
        detail: settingsConflictMessage,
      },
      409,
      { 'content-type': 'application/problem+json' },
    );

  const applied = <T>(result: AdminResult<T> & { ok: true }) => ({
    task: result.task,
    value: result.value as unknown,
  });

  app.openapi(routes.settings, async (c) => {
    if (!(await auth.authenticate(c.req.raw))) return problem(c, 401, 'Not authenticated');
    return c.json(
      {
        data: settings.definitions().map((d) => ({
          key: d.key,
          description: d.description,
          category: d.category,
          axis: d.axis,
          sensitivity: d.sensitivity,
          default: d.default,
          settableAt: d.settableAt,
          ...(d.operatorOnly ? { operatorOnly: true } : {}),
          ...optionalSchema(d.schema),
        })),
      },
      200,
    );
  });

  app.openapi(routes.defaults, async (c) => {
    if (!(await auth.authenticate(c.req.raw))) return problem(c, 401, 'Not authenticated');
    return c.json(
      { data: settings.definitions().flatMap((d) => settings.defaultOf(d.key) ?? []) },
      200,
    );
  });

  app.openapi(routes.changelog, async (c) => {
    if (!(await auth.authenticate(c.req.raw))) return problem(c, 401, 'Not authenticated');
    const { key } = c.req.valid('param');
    if (!settings.defaultOf(key)) return problem(c, 404, 'Not found');
    return c.json({ data: settings.changelog(key) }, 200);
  });

  app.openapi(routes.setDefault, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    if (principal.kind !== 'operator')
      return problem(c, 403, 'Only operators change platform defaults');
    const { key } = c.req.valid('param');
    const { value } = c.req.valid('json');
    if (c.req.valid('query').dryRun === 'true') {
      const preview = settings.previewDefault(key, value, await services());
      if (!preview.ok) return problem(c, 422, 'Invalid setting', { errors: preview.errors });
      return c.json({ dryRun: true as const, services: preview.value }, 200);
    }
    const result = await admin.setDefault(principal, key, value, changeReasonOf(c) ?? '');
    c.header('genai-task', result.task);
    if (!result.ok) return problem(c, 422, 'Invalid setting', { errors: result.errors });
    return c.json(applied(result), 200);
  });

  app.openapi(routes.tenantSettings, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    if (!access(principal, tenant, c.req.raw)) return problem(c, 404, 'Not found');
    return c.json(settings.tenant(tenant), 200);
  });

  app.openapi(routes.effective, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    if (!access(principal, tenant, c.req.raw)) return problem(c, 404, 'Not found');
    const { service } = c.req.valid('query');
    if (service === undefined) return c.json(settings.effective(tenant), 200);
    const latest = await store.get('Service', tenant, service);
    if (!latest || latest.definition.kind !== 'Service') return problem(c, 404, 'Not found');
    return c.json(
      settings.effective(tenant, {
        tenant,
        service,
        version: latest.version,
        settings: latest.definition.spec.settings,
      }),
      200,
    );
  });

  app.openapi(routes.tenantOverrides, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    if (!access(principal, tenant, c.req.raw)) return problem(c, 404, 'Not found');
    const { key } = c.req.valid('query');
    if (!settings.definitions().some((d) => d.key === key)) return problem(c, 404, 'Not found');
    const seen = new Set<string>();
    const data: { service: string; name: string; value: unknown }[] = [];
    for (const found of await store.capabilities()) {
      if (found.service.tenant !== tenant || seen.has(found.service.id)) continue;
      seen.add(found.service.id);
      const own = (found.capability.config as { settings?: Record<string, unknown> }).settings;
      if (own?.[key] === undefined) continue;
      data.push({
        service: found.service.id,
        name: found.capability.descriptor.title ?? found.service.id,
        value: own[key],
      });
    }
    return c.json({ data: data.sort((a, b) => a.name.localeCompare(b.name, 'nb')) }, 200);
  });

  app.openapi(routes.setTenant, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant, key } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const { value } = c.req.valid('json');
    if (c.req.valid('query').dryRun === 'true') {
      const preview = settings.previewTenant(
        tenant,
        key,
        value,
        await services(),
        settingWriterOf(acting),
      );
      if (!preview.ok && preview.operatorOnly) return operatorOnlyRefused(c, preview.errors);
      if (!preview.ok) return problem(c, 422, 'Invalid setting', { errors: preview.errors });
      return c.json({ dryRun: true as const, ...preview.value }, 200);
    }
    const result = await admin.setTenantSetting(
      acting,
      tenant,
      key,
      value,
      changeReasonOf(c) ?? '',
    );
    c.header('genai-task', result.task);
    if (!result.ok && result.conflict) return conflicted(c);
    if (!result.ok && result.type === operatorOnlySettingType)
      return operatorOnlyRefused(c, result.errors);
    if (!result.ok) return problem(c, 422, 'Invalid setting', { errors: result.errors });
    return c.json(applied(result), 200);
  });

  app.openapi(routes.unsetTenant, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant, key } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const result = await admin.setTenantSetting(acting, tenant, key, null, changeReasonOf(c) ?? '');
    c.header('genai-task', result.task);
    if (!result.ok && result.conflict) return conflicted(c);
    if (!result.ok && result.type === operatorOnlySettingType)
      return operatorOnlyRefused(c, result.errors);
    if (!result.ok) return problem(c, 422, 'Invalid setting', { errors: result.errors });
    return c.json(applied(result), 200);
  });

  app.openapi(routes.pin, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant, key } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const result = await admin.pin(
      acting,
      tenant,
      key,
      c.req.valid('json').version,
      changeReasonOf(c) ?? '',
    );
    c.header('genai-task', result.task);
    if (!result.ok && result.conflict) return conflicted(c);
    if (!result.ok && result.type === operatorOnlySettingType)
      return operatorOnlyRefused(c, result.errors);
    if (!result.ok) return problem(c, 422, 'Invalid pin', { errors: result.errors });
    return c.json(applied(result), 200);
  });

  app.openapi(routes.exportTenant, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    return c.json((await exportTenant(tenant, store, settings)) as Record<string, unknown>, 200);
  });

  app.openapi(routes.importTenant, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const { dryRun, onConflict } = c.req.valid('query');
    const bundle = c.req.valid('json');
    const reason = changeReasonOf(c) ?? '';
    if (dryRun === 'true') {
      const plan = await importTenant(bundle, store, settings, {
        tenant,
        dryRun: true,
        onConflict,
        actor: '',
        reason,
        writer: settingWriterOf(acting),
        check: admin.importCheck(acting),
      });
      if (!plan.ok && plan.operatorOnly) return operatorOnlyRefused(c, plan.errors);
      if (!plan.ok && refusedAsArchived(plan.errors)) return serviceArchived(c, plan.errors);
      if (!plan.ok) return problem(c, 422, 'Invalid bundle', { errors: plan.errors });
      return c.json({ dryRun: true, plan: plan.plan }, 200);
    }
    const result = await admin.importTenant(acting, tenant, bundle, onConflict, reason);
    c.header('genai-task', result.task);
    if (!result.ok && result.conflict) return conflicted(c);
    if (!result.ok && result.type === shareOperatorOnlyType)
      return sharingRefused(c, result.errors);
    if (!result.ok && result.type === serviceArchivedType) return serviceArchived(c, result.errors);
    if (!result.ok && result.type === operatorOnlySettingType)
      return operatorOnlyRefused(c, result.errors);
    if (!result.ok) return problem(c, 422, 'Invalid bundle', { errors: result.errors });
    for (const item of result.value) {
      const service = item.target.startsWith('Service:') ? item.target.slice(8) : undefined;
      if (!service || (item.action !== 'create' && item.action !== 'update')) continue;
      const latest = await store.get('Service', tenant, service);
      if (latest)
        await options.drafts
          ?.followPublish(
            actorOf(acting.actor ?? acting),
            tenant,
            service,
            latest,
            `Fulgte publisert versjon ${latest.version}: ${reason}`,
          )
          .catch(() => undefined);
    }
    return c.json({ dryRun: false, task: result.task, plan: result.value }, 200);
  });

  app.openapi(routes.contentReason, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    if (principal.kind !== 'operator')
      return problem(c, 403, t('problems.onlyOperatorsContentReason'));
    const { tenant } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const result = await admin.giveContentReason(principal, tenant, reason.trim(), actorNameOf(c));
    c.header('genai-task', result.task);
    if (!result.ok) return problem(c, 422, 'Invalid request', { errors: result.errors });
    return c.json(
      {
        tenant,
        reason: result.value.reason,
        day: osloDay(new Date(result.value.openedAt)),
        expiresAt: result.value.expiresAt,
      },
      201,
    );
  });

  app.openapi(routes.audit, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant } = c.req.valid('param');
    const { limit, offset, ...filter } = c.req.valid('query');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const all = await admin.audit(tenant);
    const visible =
      principal.kind === 'operator' ? all : all.filter((e) => visibleToTenant(e, tenant));
    const hidden = await Promise.all(
      visible.map((e) => isHiddenAuditTarget(store, tenant, e.target)),
    );
    const shown = visible.filter((_, i) => !hidden[i]).filter(auditMatches(filter));
    const paged = limit !== undefined || offset !== undefined;
    const entries = paged
      ? shown.reverse().slice(offset ?? 0, (offset ?? 0) + (limit ?? shown.length))
      : shown;
    const named = (actor: string) =>
      actor.startsWith('employee:') || (principal.kind === 'operator' && isPersonActor(actor));
    const names = await options.names?.namesOf(
      entries.filter((e) => named(e.actor)).map((e) => e.actor),
    );
    const detailed = await withFlagDetails(entries, { events: admin.events, names: options.names });
    const targetNames = await options.targetNames?.(
      tenant,
      entries.map((e) => e.target),
    );
    return c.json(
      {
        data: detailed.map((e) => {
          const actorName = named(e.actor) ? names?.get(e.actor) : undefined;
          const targetName = targetNames?.get(e.target);
          const shown = {
            ...e,
            ...shownReason(e.reason),
            ...(targetName ? { targetName } : {}),
          };
          return actorName ? { ...shown, actorName } : shown;
        }),
        total: shown.length,
      },
      200,
    );
  });

  app.openapi(routes.auditTask, async (c) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, 'Not authenticated');
    const { tenant, task } = c.req.valid('param');
    const acting = access(principal, tenant, c.req.raw);
    if (!acting) return problem(c, 404, 'Not found');
    const lacking = refusedRight(c, acting, tenant, 'manage-services');
    if (lacking) return lacking;
    const entry = (await admin.audit(tenant)).find((a) => a.task === task);
    if (!entry || (await isHiddenAuditTarget(store, tenant, entry.target)))
      return problem(c, 404, 'Not found');
    const found = await admin.task(task);
    if (!found) return problem(c, 404, 'Not found');
    return c.json(
      {
        task: found as unknown as Record<string, unknown>,
        events: (await admin.events(task)) as unknown as Record<string, unknown>[],
      },
      200,
    );
  });
};
