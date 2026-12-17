import { syncFailureCodes } from '../sync-errors.js';
import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import {
  maxTenantSecretBytes,
  maxTenantSecrets,
  tenantSecretNamePattern,
} from '@genai/composition';
import { writtenStandards } from '@genai/guardrails';
import { locales } from '@genai/i18n';
import { clientChannels, clientDefinition } from '@genai/identity';
import { rowMapping } from '@genai/ingest';
import { dataLocations, pluginKinds, pluginManifest } from '@genai/plugins';
import { connectionInput } from '@genai/providers-mcp-client';
import { blockKinds, blockStatuses, registrationTypes } from '../building-blocks.js';
import { changeReason, Problem, problemContent } from '../http.js';
import { rights } from '../rights.js';
import { accessPeopleRoutes } from './access-people.js';
import { flagRoutes } from './flags.js';
import { withContentReasons } from './content-reason.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });
const body = <T extends z.ZodType>(schema: T, required = true) => ({
  required,
  content: { 'application/json': { schema } },
});

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });
const queryParam = (name: string, description: string) =>
  z
    .string()
    .optional()
    .openapi({ param: { name, in: 'query' }, description });

const tenant = pathParam('tenant', '991825827');
const reason = z.object({
  'change-reason': z
    .string()
    .min(10)
    .openapi({
      param: { name: 'change-reason', in: 'header' },
      description: 'Why the change is made, at least 10 characters. Stored in the audit log.',
      example: 'Saksbehandlingssystemet skal kalle veilederen',
    }),
});
const optionalReason = z.object({
  'change-reason': z
    .string()
    .optional()
    .openapi({
      param: { name: 'change-reason', in: 'header' },
      description: 'Why the change is made. A default text is stored when it is left out.',
    }),
});

const unauthorized = problem('Not signed in');
const notMember = problem('Not a member of this tenant, or no such resource');
const forbidden = problem('Missing right, or not allowed for this tenant');
const invalid = problem('Invalid body, or the change-reason header is missing or too short');
const operatorOnly = problem('Only operators');

const Right = z.enum(rights).openapi('PlatformRight');

const LoginMode = z
  .enum(['organisation', 'invited', 'anyone-with-id', 'open'])
  .openapi('AppLoginMode');
const GuestLimit = z
  .object({
    questionsPerDay: z.number().int().min(1).max(1000).default(50),
    krPerDay: z.number().positive().max(10_000).optional(),
    keptDocuments: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe('Kept and project documents each guest may store; 50 when left out'),
    keptMegabytes: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .optional()
      .describe('Megabytes of kept and project documents each guest may store; 200 when left out'),
  })
  .openapi('GuestLimit');
const GuestView = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    addedAt: z.string(),
    endsAt: z.string().nullable(),
    assurance: z.string().optional(),
  })
  .openapi('AppGuest');
const InviteView = z
  .object({
    id: z.string(),
    name: z.string().nullable().describe('Who the invite is for; dropped when it is used'),
    reason: z.string(),
    createdBy: z.string(),
    createdAt: z.string(),
    expiresAt: z.string(),
    guestEndsAt: z.string().nullable(),
    usedAt: z.string().nullable(),
  })
  .openapi('AppInvite');
const GuestsView = z
  .object({
    mode: LoginMode,
    guestLimit: GuestLimit.nullable(),
    guests: z.array(GuestView),
    invites: z.array(InviteView),
  })
  .openapi('AppGuests');

const ApiKey = z
  .object({
    id: z.string(),
    name: z.string(),
    service: z.string().nullable().describe('Set when the key is bound to one service.'),
    client: z.string().nullable(),
    environments: z
      .array(z.string())
      .describe(
        'Service environments the key may use; empty means any, with prod when no GenAI-Environment is sent.',
      ),
    lastUsedAt: z.string().nullable(),
    policy: z.string().nullable().describe('Id of the key policy attached to the key.'),
    rotatedFrom: z.string().nullable(),
    prefix: z.string().nullable().describe('First seven characters of the key.'),
    lastFour: z.string().nullable(),
    scopes: z.array(z.enum(['query', 'ingest', 'admin'])),
    datasets: z.array(z.string()),
    agents: z.array(z.string()),
    callsPerMinute: z.number().int(),
    allowedOverrides: z.array(z.string()),
    createdAt: z.string().nullable(),
    createdBy: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Who created or last rotated the key, as in the audit log. Listed only for callers with manage-services; null for keys from before it was recorded.',
      ),
    createdByName: z
      .string()
      .optional()
      .describe('The name of that person, when the platform knows it.'),
    modelsInLockdown: z
      .boolean()
      .optional()
      .describe(
        'Present only in a locked environment: whether the key may use models there (ADR 0033).',
      ),
    expiresAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    testRunner: z
      .boolean()
      .describe(
        'The key has the test-runner grant (ADR 0033); it only takes effect where GENAI_TEST_RUNNER_KEYS=true.',
      ),
  })
  .openapi('TenantApiKey');

const NewApiKey = z
  .object({
    key: z.string().describe('The key itself. It is shown only in this answer.'),
    apiKey: ApiKey,
  })
  .openapi('NewTenantApiKey');

const overrides = z
  .array(z.string())
  .optional()
  .describe(
    'Setting keys a caller may override per call, for example `search.topK` or `search.*`.',
  );

const ServiceRequirement = z.object({
  resource: z.string(),
  action: z.string(),
  scope: z.string().optional(),
});

const KeyPolicyInput = z
  .object({
    name: z.string().min(1).max(100),
    scopes: z
      .array(z.enum(['query', 'ingest', 'admin']))
      .max(200)
      .optional(),
    datasets: z.array(z.string()).max(200).optional(),
    agents: z.array(z.string()).max(200).optional(),
    modes: z.array(z.string()).max(200).optional(),
    allowedConfigKeys: z
      .array(z.string())
      .max(200)
      .optional()
      .describe('Keys of the form `platform:<key>`, `runtime:<key>` or `dataset:<key>`.'),
  })
  .openapi('KeyPolicyInput');

const KeyPolicy = z
  .object({
    id: z.string(),
    name: z.string(),
    scopes: z.array(z.enum(['query', 'ingest', 'admin'])),
    datasets: z.array(z.string()),
    agents: z.array(z.string()),
    modes: z.array(z.string()),
    allowedConfigKeys: z.array(z.string()),
    keyIds: z.array(z.string()),
    createdAt: z.string(),
  })
  .openapi('KeyPolicy');

const WebhookDelivery = z
  .object({
    id: z.string(),
    tenant: z.string(),
    client: z.string(),
    event: z.enum(['task.completed', 'feedback.received', 'ping']),
    at: z.string(),
    ok: z.boolean(),
    status: z.number().int().optional(),
    error: z.string().optional(),
  })
  .openapi('WebhookDelivery');

export const HostnameClaimView = z
  .object({
    id: z.string().nullable(),
    hostname: z.string(),
    client: z.string(),
    environment: z.string().nullable(),
    redirectTo: z.string().nullable(),
    apex: z.boolean(),
    assigned: z.boolean().describe('A name genki assigned under apps. in its own zone'),
    managed: z.boolean().describe('Opened by the platform in GENAI_HOSTED_HOSTNAMES, not claimed'),
    state: z.enum(['pending-dns', 'binding', 'active', 'failed', 'lapsed', 'removing', 'removed']),
    failure: z.string().nullable(),
    records: z.array(
      z.object({ type: z.enum(['TXT', 'CNAME', 'A']), name: z.string(), value: z.string() }),
    ),
    checkedAt: z.string().nullable(),
    createdAt: z.string().nullable(),
  })
  .openapi('HostnameClaim');

export const ServiceAddressOutcome = z
  .object({
    outcome: z
      .enum(['assigned', 'skipped', 'failed'])
      .describe(
        'assigned: the service holds a name genki assigned; skipped: genki gives none, see reason; failed: it should have one and could not get it',
      ),
    hostname: z.string().optional(),
    state: HostnameClaimView.shape.state.optional(),
    reason: z
      .enum([
        'no_zone',
        'not_published',
        'no_interface',
        'had_address',
        'has_hostname',
        'operators_only',
      ])
      .optional(),
  })
  .openapi('ServiceAddressOutcome');

const Client = z
  .object({
    definition: clientDefinition,
    version: z.number().int(),
    updatedAt: z.string(),
    updatedBy: z.string(),
    deliveries: z.array(WebhookDelivery).describe('The latest webhook deliveries, newest first.'),
  })
  .openapi('FrontendClient');

const ClientInput = z
  .object({
    apiVersion: z.literal('genai/v1').optional(),
    kind: z.literal('Client').optional(),
    metadata: z.object({ name: z.string().min(1).optional() }).optional(),
    spec: clientDefinition.shape.spec,
  })
  .openapi('FrontendClientInput');

const MaskinportenClient = z
  .object({
    clientId: z.string(),
    name: z.string(),
    services: z.array(z.string()).describe('Service ids, or `["*"]` for every service.'),
    tenant: z.string(),
    createdBy: z.string(),
    createdAt: z.string(),
  })
  .openapi('MaskinportenClient');

const Preferences = z
  .object({
    writtenStandard: z.enum(writtenStandards).nullable(),
    language: z.enum(locales).nullable(),
    version: z.number().int().optional(),
    at: z.string().optional(),
  })
  .openapi('UserPreferences');

const ToolConnectionInput = connectionInput.omit({ tenant: true }).openapi('ToolConnectionInput', {
  description: 'The tenant comes from the path. `auth.secret` is a `secret://` reference.',
});

const PinnedToolSummary = z.object({ name: z.string(), description: z.string() });

const Integration = z
  .object({
    id: z.string(),
    name: z.string(),
    endpoint: z.string(),
    version: z.string(),
    allow: z.array(z.object({ host: z.string(), port: z.number().int().optional() })),
    auth: z
      .object({ kind: z.string(), secret: z.string().describe('The secret name, not its value.') })
      .nullable(),
    tools: z.array(PinnedToolSummary),
    pending: z.array(PinnedToolSummary),
  })
  .openapi('Integration');

const AllowedHosts = z
  .array(z.string().openapi({ example: 'https://api.example.no' }))
  .min(1)
  .max(20)
  .describe(
    'The origins (scheme, host and port) the secret may be sent to. A host without a scheme means https.',
  );
const SecretValue = z
  .object({
    value: z
      .string()
      .min(1)
      .describe(
        `The secret, at most ${maxTenantSecretBytes} bytes in UTF-8. It is stored and never shown again.`,
      ),
    allowedHosts: AllowedHosts.optional().describe(
      'The origins the secret may be sent to. Required for a new secret; left out, an existing secret keeps its hosts. Other hosts than the stored ones need manage-services.',
    ),
  })
  .openapi('SecretValue');
const SecretHosts = z.object({ allowedHosts: AllowedHosts }).openapi('SecretHosts');
const SecretRef = z.object({
  ref: z.string().openapi({ example: 'secret://tenant/991825827/lovdata' }),
});

const Network = z.enum(['public', 'private', 'blocked', 'unknown']);

const Connector = z
  .object({
    id: z.string(),
    name: z.string(),
    service: z.string(),
    proposal: z.string(),
    approvedBy: z.string(),
    approvedAt: z.string(),
    status: z.enum(['not_connected', 'not_synced', 'syncing', 'connected', 'failed']),
    dataset: z.string().optional(),
    connection: z
      .object({
        engine: z.literal('postgres'),
        host: z.string(),
        port: z.number().int(),
        database: z.string(),
        user: z.string(),
        tls: z.boolean(),
        credentials: z.literal('stored'),
        network: Network.optional(),
        networkAllowed: z.boolean().optional(),
      })
      .optional(),
    source: rowMapping.optional(),
    lastSync: z
      .object({
        status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
        startedAt: z.string(),
        endedAt: z.string().optional(),
        rows: z.number().int().optional(),
        skipped: z.number().int().optional(),
        error: z.string().optional(),
      })
      .nullable(),
  })
  .openapi('Connector');

const PrivateNetworks = z
  .object({
    tenant: z.string(),
    entries: z.array(z.string()).describe('Host names or CIDR ranges.'),
    changedBy: z.string().optional(),
    changedAt: z.string().optional(),
    reason: z.string().optional(),
  })
  .openapi('PrivateNetworks');

const BlockKind = z.enum(blockKinds);
const DataLocation = z.enum(dataLocations);
const BlockPermission = z.object({
  type: z.enum(['network', 'secret', 'data', 'model']),
  value: z.string(),
  note: z.string(),
});
const BlockUser = z.object({ id: z.string(), name: z.string(), version: z.number().optional() });
const SettingSchema = z.object({
  type: z.enum(['boolean', 'integer', 'number', 'string']),
  title: z.string(),
  description: z.string().optional(),
  default: z.unknown(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  enum: z.array(z.string()).optional(),
  'x-unit': z.string().optional(),
});
const ChangedBy = z.object({ by: z.string(), at: z.string(), reason: z.string() });

const BuildingBlock = z
  .object({
    id: z.string(),
    kind: BlockKind,
    name: z.string(),
    description: z.string(),
    publisher: z.object({ type: z.enum(['digdir', 'own', 'shared']), name: z.string() }),
    version: z.string(),
    versionAt: z
      .string()
      .optional()
      .describe('When the version in version was published; step flows and skills only'),
    latestVersion: z.string().optional(),
    update: z
      .object({
        version: z.string(),
        availableFrom: z.string(),
        notes: z.string(),
        perService: z.array(
          z.object({
            service: z.string(),
            scoreBefore: z.number().nullable(),
            scoreAfter: z.number().nullable(),
          }),
        ),
      })
      .optional(),
    dataLocation: DataLocation.nullable(),
    residency: DataLocation.optional().describe(
      'Where a registered tool connection processes data, as the registrant declared it; also its dataLocation. Not verified',
    ),
    status: z.enum(blockStatuses),
    required: z
      .literal(true)
      .optional()
      .describe(
        'A guardrail rule the platform made mandatory: it applies to every run of every service, adopted or not',
      ),
    policyBlock: z.object({ rule: z.string(), ownedBy: z.string(), text: z.string() }).optional(),
    approver: z.string().optional(),
    capabilities: z.array(z.string()),
    permissions: z.array(BlockPermission),
    usedBy: z.array(BlockUser),
    scores: z.array(
      z.object({
        testSet: z.string(),
        service: z.string(),
        score: z.number(),
        run: z.string(),
        at: z.string(),
      }),
    ),
    settingsSchema: z.object({
      type: z.literal('object'),
      properties: z.record(z.string(), SettingSchema),
      additionalProperties: z.literal(false),
    }),
    tenantOverrides: z.record(z.string(), z.unknown()),
    settingsVersion: z.number().int(),
    right: z.enum(['manage-services', 'manage-datasets']),
    changedBy: ChangedBy.optional(),
    pendingRequest: z
      .object({ id: z.string(), at: z.string(), by: z.string(), reason: z.string() })
      .optional(),
    judge: z
      .object({
        connection: z.string(),
        model: z.string().optional().describe('provider/model; absent on a default model'),
        version: z.string(),
        dataType: z.string(),
        fields: z.array(
          z.object({ variable: z.string(), source: z.string(), jsonPath: z.string().optional() }),
        ),
        refused: z
          .object({
            reason: z.string(),
            field: z.string().optional(),
            connection: z.string().optional(),
            message: z.string(),
          })
          .optional()
          .describe('Why the judge cannot be taken in use'),
      })
      .optional()
      .describe("A judge from the project of one of the tenant's Langfuse connections"),
  })
  .openapi('BuildingBlock');

const BuildingBlockList = z
  .object({
    data: z.array(BuildingBlock),
    counts: z.object({
      inUse: z.number().int(),
      catalog: z.number().int(),
      byKind: z.record(z.string(), z.number().int()),
      required: z
        .record(z.string(), z.number().int())
        .describe('Required blocks per kind, such as the mandatory guardrail rules'),
    }),
  })
  .openapi('BuildingBlockList');

const SettingChange = z.object({ key: z.string(), before: z.unknown(), after: z.unknown() });

const BlockVersion = z
  .object({
    source: z.enum(['publisher', 'tenant']),
    version: z.string(),
    at: z.string().optional(),
    by: z.string().optional(),
    reason: z.string().optional(),
    event: z
      .enum(['adopted', 'approval_requested', 'approved', 'rejected', 'withdrawn', 'settings'])
      .optional(),
    changes: z.array(SettingChange).optional(),
  })
  .openapi('BlockVersion');

const BlockChange = z
  .object({
    block: BuildingBlock,
    version: z.number().int(),
    changes: z.array(SettingChange),
    affectedServices: z.array(BlockUser),
  })
  .openapi('BlockChange');

const ApprovalRequest = z
  .object({
    id: z.string(),
    tenant: z.string(),
    kind: BlockKind,
    block: z.string(),
    blockName: z.string(),
    approver: z.string(),
    state: z.enum(['pending', 'approved', 'rejected', 'withdrawn']),
    reason: z.string(),
    requestedBy: z.string(),
    requestedByName: z.string().optional(),
    requestedAt: z.string(),
    grants: z.literal('writes').optional(),
    decision: z
      .object({ by: z.string(), byName: z.string().optional(), at: z.string(), reason: z.string() })
      .optional(),
  })
  .openapi('BlockApprovalRequest');

const RegistrationInput = z
  .object({
    type: z.enum(registrationTypes),
    name: z.string(),
    id: z.string().optional(),
    endpoint: z.string().optional(),
    auth: z
      .object({
        kind: z.enum(['none', 'bearer', 'api-key', 'maskinporten', 'oauth-client-credentials']),
        secret: z.string().optional().describe('A secret name or `secret://tenant/...` reference.'),
        header: z.string().optional(),
        tokenUrl: z.string().optional(),
        clientId: z.string().optional(),
        scope: z.string().optional(),
      })
      .optional(),
    document: z.string().optional(),
    documentUrl: z.string().optional(),
    operations: z.array(z.string()).optional(),
    writes: z.boolean().optional(),
    citable: z
      .boolean()
      .optional()
      .describe(
        "Lets an agent answer cite what this connection's tools return as a source; off by default",
      ),
    residency: DataLocation.optional().describe(
      'Where the tool processes data, as the registrant declares it. Stored on the connection and shown as residency and dataLocation, and the residency rules match this declaration. genki does not verify it',
    ),
    reason: z.string().optional().describe('Used when the change-reason header is absent.'),
  })
  .openapi('BlockRegistration');

const ContractTestResult = z.object({
  name: z.string(),
  passed: z.boolean(),
  reason: z.string().optional(),
});

const ContractTestReport = z
  .object({
    type: z.enum(registrationTypes),
    passed: z.boolean(),
    results: z.array(ContractTestResult),
    tools: z.array(
      z.object({
        name: z.string(),
        description: z.string().optional(),
        operation: z.string().optional(),
        method: z.string().optional(),
        path: z.string().optional(),
        readOnly: z.boolean().optional(),
        status: z.enum(['enabled', 'not_selected', 'write_disabled']).optional(),
      }),
    ),
    agent: z
      .object({
        name: z.string(),
        description: z.string(),
        version: z.string().optional(),
        provider: z.string().optional(),
        skills: z.array(z.object({ name: z.string(), description: z.string().optional() })),
      })
      .optional(),
  })
  .openapi('BlockContractTestReport');

const ManifestPreview = z
  .object({ manifest: z.string(), permissions: z.array(BlockPermission) })
  .openapi('BlockManifestPreview');

const RegistrationResult = z
  .object({
    id: z.string(),
    kind: z.literal('tool'),
    version: z.string(),
    contractTests: z.array(ContractTestResult),
    synced: z.boolean(),
    syncError: z.string().optional().describe('A fixed sentence for syncErrorCode'),
    syncErrorCode: z.enum(syncFailureCodes).optional(),
    changedBy: ChangedBy,
    writesApproval: z
      .object({
        request: z.string(),
        state: z.enum(['pending', 'approved', 'rejected', 'withdrawn']),
      })
      .optional(),
  })
  .openapi('BlockRegistrationResult');

const BlockProblem = Problem.extend({
  code: z.string().optional(),
  contractTests: z.array(ContractTestResult).optional(),
}).openapi('BlockProblem');
const blockProblem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: BlockProblem } },
});

const OperatorApprovalRequest = z
  .object({
    id: z.string(),
    tenant: z.string(),
    tenantName: z.string(),
    block: z.object({
      kind: BlockKind,
      id: z.string(),
      version: z.string().nullable(),
      name: z.string(),
      publisher: z.string().optional(),
      dataLocation: DataLocation.nullable().optional(),
      rule: z.object({ rule: z.string(), ownedBy: z.string(), text: z.string() }).optional(),
      access: z.array(BlockPermission).optional(),
      scores: BuildingBlock.shape.scores.optional(),
      services: z.array(z.string()).optional(),
    }),
    reason: z.string(),
    requestedBy: z.string(),
    requestedAt: z.string(),
    status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']),
    grants: z.literal('writes').optional(),
    decision: ApprovalRequest.shape.decision,
  })
  .openapi('OperatorBlockApprovalRequest');

const CatalogEntry = z.object({
  ref: z.string(),
  description: z.string().optional(),
  configSchema: z.record(z.string(), z.unknown()).optional(),
  usedBy: z.array(z.string()).describe('Tenants whose services use it.'),
});

const CheckResult = z.object({
  name: z.string(),
  status: z.enum(['passed', 'failed', 'skipped']),
  reason: z.string().optional(),
  ms: z.number(),
});
const ContractTrigger = z.enum(['boot', 'operator', 'registration']);
const ContractRun = z
  .object({
    contract: z.string(),
    passed: z.boolean(),
    startedAt: z.string(),
    endedAt: z.string(),
    results: z.array(CheckResult),
    plugin: z.string(),
    version: z.string(),
    trigger: ContractTrigger,
    by: z.string().optional(),
  })
  .openapi('PluginContractRun');

const PluginManifest = pluginManifest.extend({}).openapi('PluginManifest');

const PluginSummary = pluginManifest
  .safeExtend({
    verifiable: z.boolean(),
    contractTests: z
      .object({
        passed: z.boolean(),
        version: z.string(),
        at: z.string(),
        trigger: ContractTrigger,
        results: z.array(CheckResult),
      })
      .nullable(),
    history: z.array(z.object({ version: z.string(), passed: z.boolean(), at: z.string() })),
  })
  .openapi('PluginSummary');

const ExternalPluginInput = z
  .object({
    manifest: z
      .record(z.string(), z.unknown())
      .describe('A plug-in manifest; origin is set to external.'),
    endpoint: z
      .object({
        baseURL: z.string(),
        protocol: z.string(),
        deployment: z.string().optional(),
        auth: z
          .object({
            kind: z.enum(['bearer', 'api-key']),
            secret: z.string().describe('A `secret://` reference.'),
          })
          .optional(),
        allow: z
          .array(z.object({ host: z.string(), port: z.number().int().optional() }))
          .optional(),
        options: z.record(z.string(), z.unknown()).optional(),
        document: z.string().optional(),
        example: z.object({ tool: z.string(), input: z.unknown() }).optional(),
        query: z.string().optional(),
      })
      .optional(),
  })
  .openapi('ExternalPluginInput');

const RegisteredPlugin = pluginManifest
  .safeExtend({
    revision: z.number().int(),
    contractTests: z.object({ passed: z.boolean(), results: z.array(CheckResult) }).nullable(),
  })
  .openapi('RegisteredPlugin');

const PromotedPlugin = pluginManifest
  .safeExtend({
    revision: z.number().int(),
    shared: z.object({ tenant: z.string(), connection: z.string() }),
  })
  .openapi('PromotedPlugin');

const TenantPlugin = z
  .object({
    kind: z.enum(pluginKinds),
    id: z.string(),
    version: z.string(),
    contract: z.string(),
    title: z.string(),
    description: z.string(),
    publisher: z.string(),
    capabilities: z.array(z.string()),
    dataLocation: DataLocation.nullable(),
    contractTests: z.object({ passed: z.boolean(), at: z.string() }).nullable(),
  })
  .openapi('TenantPlugin');

const OnboardingDecision = z.object({
  by: z.string(),
  byName: z.string().optional(),
  at: z.string(),
  reason: z.string(),
});
const OnboardingTerms = z.object({
  accepted: z.literal(true),
  version: z.string(),
  at: z.string(),
});
const OnboardingStatus = z.enum(['pending', 'approved', 'rejected']);

const OwnOnboardingRequest = z
  .object({
    id: z.string(),
    org: z.string(),
    orgName: z.string(),
    contactName: z.string(),
    contactEmail: z.string(),
    purpose: z.string(),
    terms: OnboardingTerms,
    requestedBy: z.string(),
    requesterName: z.string().optional(),
    requestedAt: z.string(),
    status: OnboardingStatus,
    decision: OnboardingDecision.optional(),
  })
  .openapi('OwnOnboardingRequest');

const OperatorOnboardingRequest = OwnOnboardingRequest.openapi('OperatorOnboardingRequest');

const DefinitionVersionSummary = z.object({
  version: z.number().int(),
  publishedBy: z.string(),
  publishedAt: z.string(),
  reason: z.string(),
  publishedByName: z.string().optional(),
});
const DefinitionVersion = DefinitionVersionSummary.extend({
  definition: z.record(z.string(), z.unknown()),
  files: z.record(z.string(), z.string()),
}).openapi('OperatorDefinitionVersion');

const blockKindParam = z
  .enum(blockKinds)
  .openapi({ param: { name: 'kind', in: 'path' }, example: 'tool' });
const blockIdParam = z.string().openapi({
  param: { name: 'id', in: 'path' },
  example: 'lovdata',
  description: 'URL-encode ids with a slash, such as model ids (`fake%2Fgpt`).',
});

const definitionKind = z
  .enum(['services', 'step-flows', 'skills', 'blocks'])
  .openapi({ param: { name: 'kind', in: 'path' }, example: 'services' });

const TraceConnection = z
  .object({
    id: z.string(),
    host: z
      .string()
      .describe("The Langfuse's base URL; HTTPS, never a private or link-local address"),
    publicKey: z.string(),
    secretKey: z.string().describe('A secret://tenant/<tenant>/<name> reference, set for the host'),
    services: z
      .array(z.string())
      .describe("The tenant's services whose eval runs it receives; one connection per service"),
    residency: z
      .enum(['norway', 'eu', 'global'])
      .describe(
        "Where the host stores data and its judges' models run. Set by an operator on Digdir's Langfuse",
      ),
    content: z.boolean().describe('Whether it receives the text its judges map'),
    erasureDeclared: z
      .boolean()
      .describe(
        "The tenant's declaration that its own Langfuse deletes what genki deletes and keeps raw files at most 7 days",
      ),
    labels: z
      .boolean()
      .describe(
        "Whether people's annotations in the project come back as pending calibration labels for its judges",
      ),
    instance: z.boolean().describe("Whether the host is Digdir's Langfuse"),
    removing: z
      .boolean()
      .optional()
      .describe(
        'Removal asked for: covers no service, and is gone once every trace sent through it is deleted',
      ),
    residencySetBy: z.enum(['operator', 'tenant']),
  })
  .openapi('TraceConnection');

const connectionId = pathParam('id', 'etaten');

const tracingRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/tracing/connections',
    summary: "The tenant's Langfuse connections, with secret references only. Any member",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            TraceConnection.extend({
              datasets: z
                .array(
                  z.object({
                    service: z.string(),
                    testSet: z.string(),
                    name: z.string(),
                    id: z.string().describe("Langfuse's id for the dataset"),
                  }),
                )
                .describe(
                  'One Langfuse dataset per test set of the services it covers, which genki made or reused in its project. genki cannot delete them (ADR 0040)',
                ),
            }),
          ),
          instance: z
            .object({
              host: z.string().describe("Digdir's Langfuse, as LANGFUSE_BASE_URL names it"),
              content: z
                .boolean()
                .describe(
                  'Whether a connection to it may receive text (LANGFUSE_INSTANCE_RECEIVES_CONTENT)',
                ),
            })
            .optional()
            .describe("Digdir's Langfuse, when LANGFUSE_BASE_URL is set"),
        }),
        'Connections',
      ),
      401: problem('Not signed in'),
      404: problem('Not a member of the tenant'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/tracing/connections/{id}',
    summary: 'Create or change a Langfuse connection. Needs manage-services',
    request: {
      params: z.object({ tenant, id: connectionId }),
      headers: reason,
      body: body(
        TraceConnection.omit({
          id: true,
          instance: true,
          residencySetBy: true,
          removing: true,
        }).partial({
          services: true,
          residency: true,
          content: true,
          erasureDeclared: true,
          labels: true,
        }),
      ),
    },
    responses: {
      200: json(TraceConnection.omit({ instance: true, residencySetBy: true }), 'Saved'),
      400: problem(
        'A host that is not HTTPS or is private, a secret of another tenant or not set for the host, a service the tenant does not have or one already covered, or content where erasure is not shown',
      ),
      403: problem('Missing manage-services'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/tracing/connections/{id}',
    summary:
      'Remove a Langfuse connection: every trace sent through it is deleted first, and it is gone once each delete is confirmed. Needs manage-services',
    request: { params: z.object({ tenant, id: connectionId }), headers: reason },
    responses: {
      200: json(
        z.union([z.object({ removed: z.string() }), z.object({ removing: z.string() })]),
        'Removed, or being removed while its traces are deleted',
      ),
      400: problem('No such connection'),
      403: problem('Missing manage-services'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/tracing/connections/{id}/check',
    summary:
      "Check a connection's keys against its Langfuse project, through the egress path. Any member",
    request: { params: z.object({ tenant, id: connectionId }) },
    responses: {
      200: json(
        z.object({ ok: z.literal(true), project: z.object({ id: z.string(), name: z.string() }) }),
        'The project the keys open',
      ),
      404: problem('No such connection'),
      422: problem('Langfuse refused the keys or could not be reached'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/tracing/connections/{tenant}/{id}/residency',
    summary: "Set the residency of a tenant's connection to Digdir's Langfuse. Operators only",
    request: {
      params: z.object({ tenant, id: connectionId }),
      headers: reason,
      body: body(z.object({ residency: z.enum(['norway', 'eu', 'global']) })),
    },
    responses: {
      200: json(TraceConnection.omit({ instance: true, residencySetBy: true }), 'Saved'),
      400: problem("Not a connection to Digdir's Langfuse"),
      403: problem('Not an operator'),
    },
  }),
];

export const accessRoutes: RouteConfig[] = withContentReasons([
  ...tracingRoutes,
  ...accessPeopleRoutes,
  ...flagRoutes,
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/access',
    summary: "The tenant's services with the Altinn requirement to call them, and its API keys",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          services: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              publicName: z.string(),
              requirement: ServiceRequirement,
            }),
          ),
          keys: z.array(ApiKey).describe('Newest first.'),
          testRunnerKeys: z
            .boolean()
            .describe('The caller may create keys with the test-runner grant here.'),
        }),
        'Services and keys',
      ),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/api-keys',
    summary:
      'Create a tenant API key; the key is returned once (manage-services, tenant members only, audited)',
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(
        z.object({
          name: z.string().min(1),
          datasets: z.array(z.string()).optional(),
          agents: z.array(z.string()).optional(),
          allowedOverrides: overrides,
          expiresInDays: z.number().positive().optional(),
          callsPerMinute: z.number().int().min(1).max(6000).optional(),
          testRunner: z
            .boolean()
            .optional()
            .describe(
              'Give the key the test-runner grant (ADR 0033). Only where GENAI_TEST_RUNNER_KEYS=true, and only by an operator acting in the platform organisation (in lockdown, a trusted Entra ID login).',
            ),
        }),
      ),
    },
    responses: {
      201: json(NewApiKey, 'Created. No datasets and no agents means the key reaches everything.'),
      400: invalid,
      401: unauthorized,
      403: problem(
        'Missing right, an operator (keys are made by the tenant itself), or urn:genai:problem:test-runner-refused when the test-runner grant is not allowed',
      ),
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/api-keys/{id}/revoke',
    summary: 'Revoke an API key (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', '3f9a1c2b-7d4e-4b8a-9c11-2a6f0e5d8b77') }),
      headers: reason,
    },
    responses: {
      200: json(ApiKey, 'The revoked key'),
      400: problem('Missing or short change-reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such key, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/api-keys/{id}/rotate',
    summary:
      'Replace an API key with a new one carrying the same grants, except the test-runner grant, and revoke the old one (manage-services, audited). Answers 403 when the key or its policy grants a right the caller lacks',
    request: {
      params: z.object({ tenant, id: pathParam('id', '3f9a1c2b-7d4e-4b8a-9c11-2a6f0e5d8b77') }),
      headers: reason,
      body: body(z.object({ allowedOverrides: overrides }), false),
    },
    responses: {
      201: json(NewApiKey, 'The new key, shown once'),
      400: problem('Missing or short change-reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No active key with that id, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/api-keys/{id}/policy',
    summary: 'Attach a key policy to an API key (manage-services, tenant members only, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', '3f9a1c2b-7d4e-4b8a-9c11-2a6f0e5d8b77') }),
      headers: reason,
      body: body(z.object({ policyId: z.string() })),
    },
    responses: {
      200: json(z.object({ keyId: z.string(), policy: z.string().nullable() }), 'Attached'),
      400: problem('Missing reason, unknown policy, or a key bound to one service'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such key, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/api-keys/{id}/policy',
    summary: 'Detach the key policy from an API key (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', '3f9a1c2b-7d4e-4b8a-9c11-2a6f0e5d8b77') }),
      headers: reason,
    },
    responses: {
      200: json(z.object({ keyId: z.string(), policy: z.null() }), 'Detached'),
      400: problem('Missing reason, or a key bound to one service'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such key, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/api-key-policies',
    summary: "The tenant's key policies with the keys that use each (manage-services)",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(KeyPolicy) }), 'Policies'),
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/api-key-policies',
    summary: 'Create a key policy (manage-services, tenant members only, audited)',
    request: { params: z.object({ tenant }), headers: reason, body: body(KeyPolicyInput) },
    responses: {
      201: json(KeyPolicy, 'Created'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/api-key-policies/{id}',
    summary: 'Change a key policy; keys using it get the new grants (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', '7b1e4c8a-2f3d-4e5a-9b6c-0d1e2f3a4b5c') }),
      headers: reason,
      body: body(KeyPolicyInput),
    },
    responses: {
      200: json(KeyPolicy, 'Saved'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such policy, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/api-key-policies/{id}',
    summary: 'Remove a key policy that no key uses (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', '7b1e4c8a-2f3d-4e5a-9b6c-0d1e2f3a4b5c') }),
      headers: reason,
    },
    responses: {
      204: { description: 'Removed' },
      400: problem('Missing reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such policy, or not a member of this tenant'),
      409: problem('Keys still use the policy'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/clients',
    summary: "The tenant's frontend clients with recent webhook deliveries and the channel paths",
    request: {
      params: z.object({ tenant }),
      query: z.object({ service: queryParam('service', 'Only clients of this service.') }),
    },
    responses: {
      200: json(
        z.object({
          clients: z.array(Client),
          endpoints: z.record(z.enum(clientChannels), z.array(z.string())),
          oidc: z.object({
            issuer: z.string().optional(),
            audience: z.string().optional(),
            altinnResource: z.string().optional(),
          }),
        }),
        'Clients',
      ),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/clients/{id}',
    summary: 'Create or change a frontend client (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'saksbehandler-web') }),
      headers: reason,
      body: body(ClientInput),
    },
    responses: {
      200: json(Client, 'Saved'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/clients/{id}',
    summary: 'Remove a frontend client (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'saksbehandler-web') }),
      headers: reason,
    },
    responses: {
      200: json(z.object({ id: z.string() }), 'Removed'),
      400: problem('Missing or short change-reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/clients/{id}/hosted',
    summary: "Mark a client hosted by genki's assistant host, or not (platform operators, audited)",
    request: {
      params: z.object({ tenant, id: pathParam('id', 'kunnskapsassistenten-web') }),
      headers: reason,
      body: body(
        z.object({
          hosted: z.boolean(),
          hostnames: z
            .array(z.object({ hostname: z.string(), environment: z.string().optional() }))
            .optional(),
        }),
      ),
    },
    responses: {
      200: json(Client, 'Saved'),
      400: invalid,
      401: unauthorized,
      403: problem('Not a platform operator'),
      404: problem('No such client'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/clients/{id}/guests',
    summary: 'Who can log in to a hosted app, its guests and its unused invites (manage-services)',
    request: { params: z.object({ tenant, id: pathParam('id', 'klarsprak-host') }) },
    responses: {
      200: json(GuestsView, 'Login mode, guests and invites'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such hosted client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/clients/{id}/login',
    summary: 'Choose who can log in to a hosted app (manage-services, audited)',
    description:
      'organisation (default) lets in people with rights in the owning organisation. invited also lets in guests through one-time invite links. anyone-with-id lets in anyone with BankID or MinID as a guest. open is refused with 400 `urn:genai:problem:login-mode-not-offered`. Guest modes need `guestLimit` and a hosted client on the platform login, and answer 400 `urn:genai:problem:service-not-for-guests` for a service with high risk, one that decides about people or an internal one. See ADR 0086.',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'klarsprak-host') }),
      headers: reason,
      body: body(z.object({ mode: LoginMode, guestLimit: GuestLimit.optional() })),
    },
    responses: {
      200: json(z.object({ mode: LoginMode, guestLimit: GuestLimit.nullable() }), 'Saved'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such hosted client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/clients/{id}/invites',
    summary: 'Make a one-time invite link for a guest of a hosted app (manage-services, audited)',
    description:
      'The link is answered once and works for one login; genki keeps only a hash of its code. 409 `urn:genai:problem:app-has-no-guests` while the app is in mode organisation.',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'klarsprak-host') }),
      headers: reason,
      body: body(
        z.object({
          name: z
            .string()
            .max(100)
            .optional()
            .describe('Who the invite is for, shown to the owner'),
          expiresInDays: z.number().int().min(1).max(30).optional(),
          guestEndsAt: z
            .string()
            .optional()
            .describe('YYYY-MM-DD: the guest is removed after this day'),
          hostname: z.string().optional().describe('One of the app’s hostnames for the link'),
        }),
        false,
      ),
    },
    responses: {
      201: json(z.object({ invite: InviteView, url: z.string() }), 'Invite made'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such hosted client, or not a member of this tenant'),
      409: problem('The app lets no guests in'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/clients/{id}/invites/{invite}',
    summary: 'Revoke an unused invite (manage-services, audited)',
    request: {
      params: z.object({
        tenant,
        id: pathParam('id', 'klarsprak-host'),
        invite: pathParam('invite', 'b0c4f3a2'),
      }),
      headers: reason,
    },
    responses: {
      200: json(z.object({ id: z.string() }), 'Revoked'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such invite'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/clients/{id}/guests/{guest}',
    summary: "Set or clear a guest's end date (manage-services, audited)",
    request: {
      params: z.object({
        tenant,
        id: pathParam('id', 'klarsprak-host'),
        guest: pathParam('guest', 'a1b2c3'),
      }),
      headers: reason,
      body: body(z.object({ endsAt: z.string().nullable().describe('YYYY-MM-DD, or null') })),
    },
    responses: {
      200: json(GuestView, 'Saved'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such guest'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/clients/{id}/guests/{guest}',
    summary: 'Remove a guest and delete what genki keeps about them (manage-services, audited)',
    request: {
      params: z.object({
        tenant,
        id: pathParam('id', 'klarsprak-host'),
        guest: pathParam('guest', 'a1b2c3'),
      }),
      headers: reason,
    },
    responses: {
      200: json(z.object({ id: z.string() }), 'Removed'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such guest'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/clients/{client}/hostnames',
    summary:
      "A hosted client's hostnames with their state, the DNS records they need and when they were last checked",
    request: { params: z.object({ tenant, client: pathParam('client', 'klarsprak-host') }) },
    responses: {
      200: json(z.object({ hostnames: z.array(HostnameClaimView) }), 'Hostnames'),
      401: unauthorized,
      404: problem('No such hosted client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/clients/{client}/hostnames',
    summary:
      'Claim a hostname for a hosted client, for an environment or as a redirect to another of its hostnames (manage-services, audited)',
    description:
      'Answers a token of its own and the three DNS records to create. The first claim whose records verify takes the name; every other claim on it ends `failed` with `not_verified`. Names under genki’s zones, `azurecontainerapps.io`, `GENAI_RESERVED_DOMAINS`, names the platform opens itself, IP addresses, wildcards and names over 253 characters get 400 `hostname_not_allowed`. At most 4 hostnames per client, 20 per organisation and 5 waiting for DNS (`hostname_limit`). The reason comes in `change-reason` or `reason`.',
    request: {
      params: z.object({ tenant, client: pathParam('client', 'klarsprak-host') }),
      body: body(
        z.object({
          hostname: z.string(),
          environment: z.string().optional(),
          redirectTo: z.string().optional(),
          apex: z.boolean().optional(),
          reason: z.string().optional(),
        }),
      ),
    },
    responses: {
      201: json(HostnameClaimView, 'Claimed, waiting for DNS'),
      400: invalid,
      401: unauthorized,
      403: forbidden,
      404: problem('No such hosted client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/clients/{client}/hostnames/{hostname}',
    summary:
      'Remove a claimed hostname: it stops being served at once and is unbound (manage-services, audited)',
    request: {
      params: z.object({
        tenant,
        client: pathParam('client', 'klarsprak-host'),
        hostname: pathParam('hostname', 'ka.example.no'),
      }),
      headers: reason,
    },
    responses: {
      200: json(HostnameClaimView, 'Removing, or removed when it was never bound'),
      400: problem('Missing or short change-reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such hostname, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/internal/hostnames/{id}/result',
    summary:
      "The hostname binder reports one step's result (the binder's Entra workload identity only; 404 for anyone else)",
    request: {
      params: z.object({ id: pathParam('id', '6f1c1c3e-0d7a-4a5e-9b8e-1c2d3e4f5a6b') }),
      body: body(
        z.object({
          step: z.enum(['add', 'certificate', 'enable', 'unbind', 'done']),
          ok: z.boolean(),
          message: z.string().optional(),
          certificateId: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: json(z.object({ state: z.string(), step: z.string() }), 'The claim after the result'),
      400: invalid,
      404: problem('Not the binder, or no claim in binding or removing'),
      409: problem('step_mismatch: the claim is at another step'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/internal/hostnames/work',
    summary:
      "The claims the hostname binder applies to Azure (the binder's Entra workload identity only; 404 for anyone else)",
    responses: {
      200: json(
        z.object({
          items: z.array(
            z.object({
              id: z.string(),
              hostname: z.string(),
              apex: z.boolean(),
              action: z.enum(['bind', 'remove']),
              step: z.enum(['add', 'certificate', 'enable', 'unbind', 'done']),
              zone: z.string().optional(),
              recordName: z.string().optional(),
            }),
          ),
        }),
        'Work',
      ),
      404: problem('Not the binder'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/hosts/{hostname}',
    summary:
      "What genki's assistant host draws on a hostname before anyone logs in (public, cached 60 seconds)",
    request: { params: z.object({ hostname: pathParam('hostname', 'kunnskap.digdir.cloud') }) },
    responses: {
      200: json(
        z.union([
          z
            .object({ hostname: z.string(), redirectTo: z.string() })
            .describe(
              'A redirect hostname: the host sends visitors to the same path on redirectTo',
            ),
          z.object({
            hostname: z.string(),
            tenant: z.string(),
            service: z.string(),
            environment: z.string(),
            name: z.unknown(),
            login: z.object({
              issuer: z.string().nullable(),
              clientId: z.string(),
              audience: z.string(),
              altinnResource: z.string().nullable(),
            }),
            languages: z
              .array(z.enum(['nb', 'en']))
              .describe(
                "The service's languages the host's own words come in, in the service's order; bokmål when none do",
              ),
            theme: z
              .object({
                css: z
                  .string()
                  .nullable()
                  .describe(
                    "The effective theme's stylesheet under the API, /v1/themes/{hash}.css, loaded after Designsystemet's default",
                  ),
                colorScheme: z.enum(['light', 'dark', 'auto']),
                shell: z
                  .object({
                    primaryWidth: z.number().int().optional(),
                    secondaryWidth: z.number().int().optional(),
                    mainMinWidth: z.number().int().optional(),
                    mainMaxWidth: z.number().int().optional(),
                  })
                  .describe(
                    "The assistant shell's sizes in CSS pixels a layer sets: the side panels' widths and the main column's floor and reading width, which move where the shell folds its panels",
                  ),
                decorations: z
                  .object({
                    christmas: z.boolean(),
                    until: z.iso.date().optional(),
                  })
                  .optional()
                  .describe(
                    "Only when the service's own layer turns on seasonal decorations: christmas is shown from 1 December to 6 January, and never after until",
                  ),
              })
              .nullable()
              .describe(
                "The organisation's and the service's theme over Digdir's default (ADR 0063), or null when neither has one",
              ),
            icon: z
              .string()
              .nullable()
              .describe(
                "The service's icon for the browser tab, a base64 PNG or SVG data: address",
              ),
            menu: z.array(z.record(z.string(), z.unknown())),
            pages: z.array(z.object({ id: z.string(), title: z.unknown() })),
          }),
        ]),
        'The hosted service',
      ),
      404: problem('urn:genai:problem:host-not-found: the hostname is not active'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/hosts/{hostname}/pages/{id}',
    summary: "One page of a hosted service's menu, in Markdown (public, cached 60 seconds)",
    request: {
      params: z.object({
        hostname: pathParam('hostname', 'kunnskap.digdir.cloud'),
        id: pathParam('id', 'om'),
      }),
    },
    responses: {
      200: json(z.object({ id: z.string(), title: z.unknown(), body: z.unknown() }), 'The page'),
      404: problem(
        'urn:genai:problem:host-not-found: the hostname is not active or has no such page',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/clients/{id}/webhook/test',
    summary:
      "Send a signed ping to the client's webhook and show the delivery (manage-services, audited)",
    request: {
      params: z.object({ tenant, id: pathParam('id', 'saksbehandler-web') }),
      headers: reason,
    },
    responses: {
      200: json(WebhookDelivery, 'The delivery, also when it failed'),
      400: problem('Missing or short change-reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/hostnames',
    summary:
      "The addresses of a service's hosted clients: genki's assigned name, own domains and names the platform opened, with their state and records",
    request: { params: z.object({ tenant, service: pathParam('service', 'klarsprak') }) },
    responses: {
      200: json(
        z.object({
          client: z.string().nullable().describe('The hosted client own domains are claimed for'),
          hostnames: z.array(HostnameClaimView),
          assigns: z.boolean().describe('Whether the platform assigns names under apps.'),
          target: z.object({
            fqdn: z.string().optional(),
            verificationId: z.string().optional(),
            staticIp: z.string().optional(),
          }),
        }),
        'Addresses',
      ),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{service}/address',
    summary:
      "Give a published service with an assistant interface genki's name for it, <label>.apps.<zone>, and a hosted client if it has none (manage-services, audited; in lockdown a new hosted client needs an operator)",
    request: {
      params: z.object({ tenant, service: pathParam('service', 'klarsprak') }),
      headers: reason,
      body: body(z.object({}), false),
    },
    responses: {
      201: json(HostnameClaimView, 'Binding'),
      400: problem(
        'no_zone, not_published, no_interface, has_address, hostname_limit, no free name, or a missing change-reason',
      ),
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/api-keys',
    summary: 'The API keys bound to one service, newest first',
    request: { params: z.object({ tenant, service: pathParam('service', 'klarsprak') }) },
    responses: {
      200: json(z.object({ keys: z.array(ApiKey) }), 'Keys'),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/shared-with',
    summary:
      'Who can call one service: its frontends, the API keys that reach it and the other organisations it is shared with (any member; not audited)',
    request: { params: z.object({ tenant, service: pathParam('service', 'klarsprak') }) },
    responses: {
      200: json(
        z.object({
          service: z.string(),
          frontends: z
            .array(
              z.object({
                id: z.string(),
                name: z.string().optional(),
                kind: z.enum(['server', 'browser']),
                channels: z.array(z.string()),
              }),
            )
            .describe('Registered clients of the service'),
          apiKeys: z
            .array(
              z.object({
                id: z.string(),
                name: z.string(),
                prefix: z.string().optional(),
                bound: z.boolean().describe('Bound to this service alone'),
                client: z.string().optional(),
              }),
            )
            .describe(
              'Keys that are not revoked or expired and are bound to the service, or whose grants name it or every service',
            ),
          tenants: z
            .union([z.literal('*'), z.array(z.string())])
            .describe(
              'The other organisations the service is shared with (spec.availableTo); * is all',
            ),
        }),
        'Who can call the service',
      ),
      401: unauthorized,
      404: problem('No such service, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{service}/api-keys',
    summary:
      'Create an API key bound to one service; the key is returned once (manage-services, audited)',
    request: {
      params: z.object({ tenant, service: pathParam('service', 'klarsprak') }),
      headers: reason,
      body: body(
        z.object({
          name: z.string().min(1),
          client: z.string().optional().describe('A client of the same service.'),
          environments: z
            .array(z.string())
            .max(8)
            .optional()
            .describe(
              'Service environments the key may use. A call picks one with GenAI-Environment and gets prod, or the first listed without prod, when it sends none.',
            ),
          expiresInDays: z.number().positive().optional(),
          allowedOverrides: overrides,
        }),
      ),
    },
    responses: {
      201: json(NewApiKey, 'Created'),
      400: problem(
        'Missing reason, no name, an invalid environment name, or a client of another service',
      ),
      401: unauthorized,
      403: forbidden,
      404: problem('No such service, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/maskinporten-clients',
    summary: 'Maskinporten clients the tenant has registered, by name (manage-services)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(MaskinportenClient) }), 'Clients'),
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/maskinporten-clients',
    summary:
      'Register a Maskinporten client and the services it may call (manage-services, tenant members only, audited)',
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(
        z.object({
          clientId: z.string().openapi({ example: 'a1b2c3d4-0000-4000-8000-000000000001' }),
          name: z.string().min(1),
          services: z.array(z.string()).min(1).describe('Service ids, or `["*"]` alone.'),
        }),
      ),
    },
    responses: {
      201: json(MaskinportenClient, 'Registered'),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right, or an operator (the tenant registers its own clients)'),
      404: notMember,
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/maskinporten-clients/{clientId}',
    summary: 'Remove a Maskinporten client registration (manage-services, audited)',
    request: {
      params: z.object({
        tenant,
        clientId: pathParam('clientId', 'a1b2c3d4-0000-4000-8000-000000000001'),
      }),
      headers: reason,
    },
    responses: {
      204: { description: 'Removed' },
      400: problem('Missing reason'),
      401: unauthorized,
      403: forbidden,
      404: problem('No such client, or not a member of this tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/me',
    summary: 'The rights the caller has in this tenant',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ rights: z.array(Right) }), 'Rights'),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/me/preferences',
    summary: "The caller's own preferences in this tenant",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(Preferences, 'Preferences; null means not chosen'),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/me/preferences',
    summary:
      "Change the caller's own preferences; fields left out are kept, null clears (versioned with the reason)",
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(
        z.object({
          writtenStandard: z.enum(writtenStandards).nullable().optional(),
          language: z.enum(locales).nullable().optional(),
        }),
      ),
    },
    responses: {
      200: json(Preferences, 'Saved'),
      400: problem('Missing reason, or an unknown written standard or language'),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/integrations',
    summary: "The tenant's tool connections with active and pending tools, and the trace settings",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          connections: z.array(Integration),
          traces: z.object({ enabled: z.boolean(), content: z.boolean() }),
        }),
        'Integrations',
      ),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/tool-connections',
    summary:
      "The tenant's tool connections, the names of their active tools and each tool's approval",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              protocol: z.enum(['mcp', 'a2a', 'openapi']),
              endpoint: z.string(),
              version: z.string(),
              tools: z.array(z.string()),
              connectedAt: z
                .string()
                .optional()
                .describe('When the connection was registered; absent for older connections'),
              connectedByName: z
                .string()
                .optional()
                .describe('The name of the person who registered it, when genki knows it'),
              toolDetails: z
                .array(
                  z.object({
                    name: z.string(),
                    description: z.string().optional(),
                    state: z.enum(['approved', 'pending']),
                    since: z
                      .string()
                      .optional()
                      .describe('When it was approved, or when the sync found it waiting'),
                    approvedBy: z.string().optional(),
                    approvedByName: z.string().optional(),
                    changes: z
                      .boolean()
                      .describe('True for an OpenAPI operation that is not GET or HEAD'),
                  }),
                )
                .describe(
                  'Every tool the connection offers. A tool whose changed version waits for approval is listed once, as pending; services keep calling the approved version until then',
                ),
              lastSync: z
                .object({
                  at: z.string(),
                  ok: z.boolean(),
                  code: z.enum(syncFailureCodes).optional(),
                  message: z.string().optional(),
                  attempts: z
                    .number()
                    .int()
                    .optional()
                    .describe('Failed syncs in a row, on a failed one'),
                  failingSince: z
                    .string()
                    .optional()
                    .describe('When the first of those failed syncs ran'),
                })
                .optional()
                .describe(
                  'The last sync, kept until the next sync. A failed one has a fixed `code` and a sentence for it, never the tool server text',
                ),
            }),
          ),
        }),
        'Connections',
      ),
      401: unauthorized,
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/tool-connections',
    summary: 'Register an MCP, A2A or OpenAPI tool connection (manage-services, audited)',
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(ToolConnectionInput),
    },
    responses: {
      200: json(
        z.object({ id: z.string(), endpoint: z.string(), version: z.string() }),
        'Registered; sync it to list its tools',
      ),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right, or not a member of this tenant'),
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/tool-connections/{id}/sync',
    summary:
      'List the tools of a connection again; new or changed tools wait for approval (manage-services, audited)',
    request: { params: z.object({ tenant, id: pathParam('id', 'lovdata') }), headers: reason },
    responses: {
      200: json(
        z.object({ active: z.number().int(), pending: z.array(z.string()) }),
        'Active tool count and the tools waiting for approval',
      ),
      400: problem('Missing reason, or the sync failed'),
      401: unauthorized,
      403: problem('Missing right, or not a member of this tenant'),
      404: notMember,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/tool-connections/{id}/approve',
    summary: 'Approve a pending tool so services can call it (manage-services, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'lovdata') }),
      headers: reason,
      body: body(z.object({ tool: z.string() })),
    },
    responses: {
      200: json(z.object({ approved: z.string() }), 'Approved'),
      400: problem('Missing reason'),
      401: unauthorized,
      403: problem('Missing right, or not a member of this tenant'),
      404: problem(
        'Not a member of this tenant, or urn:genai:problem:tool-not-found: the connection has no such pending tool',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/tool-connections/{id}/revoke',
    summary:
      'Withdraw the approval of a tool so services can no longer call it until it is approved again (manage-services, audited)',
    description:
      'New runs can no longer call the tool. A run already going keeps the tools it started with until it ends. A sync keeps the tool pending, also after the server stops listing it for a while, and an operator write grant never approves it; only approve brings it back.',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'lovdata') }),
      headers: reason,
      body: body(z.object({ tool: z.string() })),
    },
    responses: {
      200: json(z.object({ revoked: z.string() }), 'Revoked; the tool is pending again'),
      400: problem('Missing reason'),
      401: unauthorized,
      403: problem('Missing right, or not a member of this tenant'),
      404: problem(
        'Not a member of this tenant, or urn:genai:problem:tool-not-found: the connection has no such approved tool',
      ),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/secrets/{name}',
    summary:
      'Store a tenant secret and the hosts it is for; the value is never returned (manage-services or register-building-blocks, audited without the value)',
    description: `A new name has lowercase letters, digits and hyphens, starts with a letter or digit and is at most 63 characters; an existing secret keeps its name. The value is at most ${maxTenantSecretBytes} bytes. An organisation has at most ${maxTenantSecrets} secrets.`,
    request: {
      params: z.object({
        tenant,
        name: z
          .string()
          .regex(tenantSecretNamePattern)
          .openapi({ param: { name: 'name', in: 'path' }, example: 'lovdata' }),
      }),
      headers: reason,
      body: body(SecretValue),
    },
    responses: {
      200: json(SecretRef, 'The reference to use in connections'),
      400: problem(
        `Missing value, hosts or reason, an invalid name or host, or a value over ${maxTenantSecretBytes} bytes`,
      ),
      401: unauthorized,
      403: problem('Missing right, or other hosts without manage-services'),
      404: notMember,
      409: problem(`The organisation already has ${maxTenantSecrets} secrets`),
      413: problem('The request is too large'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/secrets/{name}',
    summary:
      'Delete a tenant secret that nothing uses (manage-services or register-building-blocks, audited)',
    description:
      'A secret that does not exist answers 204 as well. A secret still named by a hook, tool connection, catalog entry, connector, configuration entry or service definition answers 409 with each use in `usedBy`.',
    request: {
      params: z.object({ tenant, name: pathParam('name', 'lovdata') }),
      headers: reason,
    },
    responses: {
      204: { description: 'Removed, or there was no such secret' },
      400: problem('Missing reason'),
      401: unauthorized,
      403: problem('Missing right'),
      404: notMember,
      409: problem('The secret is still in use; `usedBy` lists each use'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/secrets/{name}/hosts',
    summary: 'Change the hosts a tenant secret may be sent to (manage-services, audited)',
    request: {
      params: z.object({ tenant, name: pathParam('name', 'lovdata') }),
      headers: reason,
      body: body(SecretHosts),
    },
    responses: {
      200: json(SecretRef.extend({ allowedHosts: z.array(z.string()) }), 'The stored hosts'),
      400: problem('Missing or invalid hosts, or missing reason'),
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such secret, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/secrets/{name}',
    summary:
      'Store a platform secret; the value is never returned (operators, audited without the value)',
    request: {
      params: z.object({ name: pathParam('name', 'enhetsregisteret') }),
      headers: reason,
      body: body(SecretValue),
    },
    responses: {
      200: json(
        z.object({ ref: z.string().openapi({ example: 'secret://platform/enhetsregisteret' }) }),
        'The reference',
      ),
      400: problem(
        `Missing value or one over ${maxTenantSecretBytes} bytes, missing reason, or an invalid name`,
      ),
      401: unauthorized,
      403: operatorOnly,
      413: problem('The request is too large'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/secrets/{name}',
    summary: 'Delete a platform secret that nothing uses (operators, audited without the value)',
    description:
      'A secret still named by a catalog entry, a configuration entry such as an operator hook, or the latest version of a definition in any organisation, internal services included, answers 409 with `urn:genai:problem:platform-secret-in-use` and each use in `usedBy`.',
    request: {
      params: z.object({ name: pathParam('name', 'enhetsregisteret') }),
      headers: reason,
    },
    responses: {
      204: { description: 'Removed' },
      400: problem('Missing reason'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such platform secret is stored'),
      409: problem('The secret is still in use; `usedBy` lists each use'),
      503: problem('The platform cannot check what uses the secret, so nothing is deleted'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/secrets',
    summary:
      'Platform secret names, whether each is stored, when it last changed and which catalog entries use it; never a value (operators)',
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              name: z.string().openapi({ example: 'enhetsregisteret' }),
              ref: z.string().openapi({ example: 'secret://platform/enhetsregisteret' }),
              set: z.boolean(),
              changedAt: z.string().optional(),
              usedBy: z.array(
                z.object({
                  kind: z.string().openapi({ example: 'model-endpoint' }),
                  id: z.string().openapi({ example: 'foundry' }),
                }),
              ),
            }),
          ),
        }),
        'Platform secrets',
      ),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/connectors',
    summary:
      "The tenant's database connectors with status and last sync, newest first (use-services)",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(Connector) }), 'Connectors'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/connectors/network',
    summary: 'Whether the platform may reach a database host for this tenant (use-services)',
    request: {
      params: z.object({ tenant }),
      query: z.object({
        host: z
          .string()
          .openapi({ param: { name: 'host', in: 'query' }, example: 'db.example.no' }),
      }),
    },
    responses: {
      200: json(
        z.object({
          host: z.string(),
          network: Network,
          allowed: z.boolean(),
          message: z.string().optional().describe('Why the host is refused.'),
        }),
        'Reachability',
      ),
      400: problem('No host'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/connectors/{id}',
    summary: 'One database connector (use-services)',
    request: { params: z.object({ tenant, id: pathParam('id', 'saksarkiv') }) },
    responses: {
      200: json(Connector, 'Connector'),
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such connector, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/connectors/{id}/sync',
    summary: 'Start a sync of a connected database (manage-datasets, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'saksarkiv') }),
      headers: changeReason,
    },
    responses: {
      202: json(Connector, 'Started'),
      401: unauthorized,
      403: problem('Missing right'),
      404: problem(
        'No such connector, or it is not connected, or the tenant is not reachable for the caller',
      ),
      409: problem('The sync did not start'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/connectors/{id}/credentials',
    summary:
      'Replace the database password of a connector; it is never returned (manage-datasets, audited)',
    request: {
      params: z.object({ tenant, id: pathParam('id', 'saksarkiv') }),
      headers: changeReason,
      body: body(z.strictObject({ password: z.string().min(1).max(1000) })),
    },
    responses: {
      200: json(Connector, 'Saved'),
      400: problem('No password'),
      401: unauthorized,
      403: problem('Missing right'),
      404: problem(
        'No such connector, or it is not connected, or the tenant is not reachable for the caller',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/private-networks',
    summary: 'The private networks Digdir has opened for the tenant (use-services)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(PrivateNetworks, 'Private networks'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/tenants/{tenant}/private-networks',
    summary: 'The private networks opened for a tenant (operators)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(PrivateNetworks, 'Private networks'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/tenants/{tenant}/hostnames',
    summary:
      "Every address of a tenant's hosted clients in one list, with the service each serves and its state (operators)",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            HostnameClaimView.extend({
              service: z.string().nullable().describe('The service the hosted client serves'),
            }),
          ),
        }),
        'Addresses',
      ),
      401: unauthorized,
      403: operatorOnly,
      404: problem('Not an organisation number'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/tenants/{tenant}/private-networks',
    summary:
      'Replace the private networks a tenant may reach, at most 50 entries (operators, audited)',
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(z.object({ entries: z.array(z.string()).max(50) })),
    },
    responses: {
      200: json(PrivateNetworks, 'Saved'),
      400: invalid,
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks',
    summary: 'Building blocks the tenant uses or may adopt, with counts',
    request: {
      params: z.object({ tenant }),
      query: z.object({
        kind: queryParam('kind', `One of ${blockKinds.join(', ')}.`),
        status: queryParam('status', `One of ${blockStatuses.join(', ')}.`),
        publisher: queryParam('publisher', 'digdir, own or shared.'),
      }),
    },
    responses: {
      200: json(BuildingBlockList, 'Building blocks'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Tenant not registered'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/building-blocks',
    summary:
      'Register an MCP, A2A or OpenAPI building block; contract tests run first (register-building-blocks, audited)',
    request: {
      params: z.object({ tenant }),
      headers: changeReason,
      body: body(RegistrationInput),
    },
    responses: {
      201: json(RegistrationResult, 'Registered and synced'),
      400: invalid,
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
      422: blockProblem('The contract tests failed; `contractTests` has every result'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks/secrets',
    summary:
      'Names and references of the tenant secrets a building block can use (register-building-blocks)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({ name: z.string(), ref: z.string(), allowedHosts: z.array(z.string()) }),
          ),
        }),
        'Secret names and the hosts each is for; never values',
      ),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks/manifest-preview',
    summary: 'Preview the manifest and permissions of a registration (register-building-blocks)',
    request: {
      params: z.object({ tenant }),
      query: z.object({
        type: queryParam('type', `One of ${registrationTypes.join(', ')}. Default mcp.`),
        name: queryParam('name', 'Name of the building block.'),
        id: queryParam('id', 'Id; derived from the name when left out.'),
        endpoint: queryParam('endpoint', 'Address of the service.'),
        auth: queryParam('auth', 'Auth kind.'),
        secret: queryParam('secret', 'Secret name for the auth.'),
      }),
    },
    responses: {
      200: json(ManifestPreview, 'Preview'),
      400: problem('Unknown type'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/building-blocks/manifest-preview',
    summary: 'Preview the manifest and permissions of a registration (register-building-blocks)',
    request: { params: z.object({ tenant }), body: body(RegistrationInput) },
    responses: {
      200: json(ManifestPreview, 'Preview'),
      400: problem('Unknown type'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/building-blocks/contract-tests',
    summary:
      'Run the contract tests of a registration without saving it (register-building-blocks)',
    request: { params: z.object({ tenant }), body: body(RegistrationInput) },
    responses: {
      200: json(ContractTestReport, 'The report, passed or not'),
      400: problem('Unknown type'),
      401: unauthorized,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/building-blocks/approval-requests/{request}',
    summary:
      'Withdraw a pending approval request (manage-services, and manage-datasets for data blocks; audited)',
    request: {
      params: z.object({
        tenant,
        request: pathParam('request', '5d2c9e10-8f4b-4a7e-b3d1-6c0a2e9f1b48'),
      }),
      headers: changeReason,
    },
    responses: {
      200: json(ApprovalRequest, 'Withdrawn'),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such pending request, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks/{kind}/{id}',
    summary: 'One building block as the tenant sees it',
    request: {
      params: z.object({ tenant, kind: blockKindParam, id: blockIdParam }),
    },
    responses: {
      200: json(
        BuildingBlock.extend({
          adoptedAt: z
            .string()
            .optional()
            .describe('When the tenant took the block into use; only while it is in use'),
          adoptedByName: z
            .string()
            .optional()
            .describe('The name of the person who took it into use, when genki knows it'),
          connection: z
            .string()
            .optional()
            .describe('A model only: the id of the model connection it is reached through'),
          maker: z
            .string()
            .optional()
            .describe('A model only: who made it, such as OpenAI, when the model list says'),
          operations: z
            .array(
              z.object({
                operation: z.string().describe('The call type, such as chat, embed or transcribe'),
                api: z.string().describe('The API the model is called through for it'),
                builtIn: z
                  .literal(true)
                  .optional()
                  .describe(
                    "A built-in kind (chat, decide, embed, rerank): genki's own typed calls of it are always production",
                  ),
                maturity: z
                  .enum(['test', 'production'])
                  .optional()
                  .describe(
                    'The maturity of the kind in this environment, which governs calls through a call-operation step; absent when the platform has no operation governance',
                  ),
              }),
            )
            .optional()
            .describe('A model only: each call type the model list binds an API for'),
          processor: z
            .union([
              z.object({
                recorded: z.literal(true),
                subProcessors: z.array(z.object({ name: z.string(), location: z.string() })),
                retentionDays: z.number().int(),
              }),
              z.object({ recorded: z.literal(false) }),
            ])
            .optional()
            .describe(
              "A model only: whether an operator recorded a processor record for the model's connection, with its sub-processors and retention; absent when the platform has no operation governance",
            ),
        }),
        'Building block',
      ),
      401: unauthorized,
      403: problem('Tenant not registered'),
      404: problem('No such building block, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks/{kind}/{id}/versions',
    summary: "Publisher versions and the tenant's own changes to a building block",
    request: {
      params: z.object({ tenant, kind: blockKindParam, id: blockIdParam }),
    },
    responses: {
      200: json(z.object({ data: z.array(BlockVersion) }), 'Versions'),
      401: unauthorized,
      403: problem('Tenant not registered'),
      404: problem('No such building block, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/building-blocks/step_flow/{id}/definition',
    summary:
      "The latest published version of a step flow the tenant sees in its catalogue, its own or the platform's, for its diagram and YAML (any member)",
    request: {
      params: z.object({ tenant, id: pathParam('id', 'basic-rag') }),
    },
    responses: {
      200: json(
        z.object({
          id: z.string(),
          owner: z.string().describe('The organisation that publishes the flow'),
          version: z.number().int(),
          publishedAt: z.string(),
          yaml: z.string().describe('The definition as YAML'),
          definition: z
            .record(z.string(), z.unknown())
            .describe('The StepFlow definition, as the own-flow definition routes return it'),
        }),
        'The step flow',
      ),
      401: unauthorized,
      404: problem(
        "No such step flow in the tenant's catalogue (another organisation's flow, a step block or an unknown id), or the tenant is not reachable for the caller",
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/building-blocks/{kind}/{id}/adopt',
    summary:
      'Take a building block into use (manage-services, or manage-datasets for data blocks; audited)',
    request: {
      params: z.object({ tenant, kind: blockKindParam, id: blockIdParam }),
      headers: changeReason,
      body: body(z.object({}), false),
    },
    responses: {
      200: json(BlockChange, 'In use'),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such building block, or the tenant is not reachable for the caller'),
      409: problem('Not allowed, or approval is needed first'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/building-blocks/{kind}/{id}/approval-requests',
    summary:
      'Ask for approval to use a building block (manage-services, or manage-datasets for data blocks; audited)',
    request: {
      params: z.object({ tenant, kind: blockKindParam, id: blockIdParam }),
      headers: changeReason,
      body: body(z.object({}), false),
    },
    responses: {
      200: json(ApprovalRequest, 'Requested'),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such building block, or the tenant is not reachable for the caller'),
      409: problem('The building block does not need approval'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/building-blocks/{kind}/{id}/settings',
    summary:
      "Change the tenant's settings for a building block; null removes one; If-Match guards against lost updates (audited)",
    request: {
      params: z.object({ tenant, kind: blockKindParam, id: blockIdParam }),
      headers: optionalReason.extend({
        'if-match': z
          .string()
          .optional()
          .openapi({
            param: { name: 'if-match', in: 'header' },
            description: 'The settingsVersion that was read.',
          }),
      }),
      body: body(
        z.object({
          settings: z.record(z.string(), z.unknown()),
          ifVersion: z.number().int().optional().describe('Same as If-Match.'),
          reason: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: json(BlockChange, 'Saved, with the services affected'),
      400: invalid,
      401: unauthorized,
      403: problem('Missing right'),
      404: problem('No such building block, or the tenant is not reachable for the caller'),
      409: problem('Changed by someone else, or the building block is not in use'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/plugins',
    summary: 'Plug-ins on the platform and their latest contract test (use-services)',
    request: {
      params: z.object({ tenant }),
      query: z.object({ kind: queryParam('kind', `One of ${pluginKinds.join(', ')}.`) }),
    },
    responses: {
      200: json(z.object({ data: z.array(TenantPlugin) }), 'Plug-ins'),
      401: unauthorized,
      403: forbidden,
      404: notMember,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/building-blocks',
    summary:
      'Strategies, step blocks and tools on the platform, with the tenants that use each (operators)',
    responses: {
      200: json(
        z.object({
          strategies: z.array(CatalogEntry),
          blocks: z.array(CatalogEntry),
          tools: z.array(CatalogEntry),
        }),
        'Catalogue',
      ),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/building-blocks/approval-requests',
    summary: 'Approval requests from every tenant, newest first (operators)',
    request: {
      query: z.object({
        status: queryParam('status', 'pending, approved, rejected or withdrawn.'),
        state: queryParam('state', 'Same as status.'),
      }),
    },
    responses: {
      200: json(z.object({ data: z.array(OperatorApprovalRequest) }), 'Requests'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/building-blocks/approval-requests/{request}/decision',
    summary:
      'Approve or reject an approval request; approving writes turns on write tools (operators, audited)',
    request: {
      params: z.object({ request: pathParam('request', '5d2c9e10-8f4b-4a7e-b3d1-6c0a2e9f1b48') }),
      headers: changeReason,
      body: body(
        z.object({
          approve: z.boolean().optional(),
          decision: z
            .enum(['approved', 'rejected'])
            .optional()
            .describe('Used when approve is absent.'),
        }),
      ),
    },
    responses: {
      200: json(ApprovalRequest, 'Decided'),
      400: invalid,
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such pending request'),
      409: problem('The tenant approves this request, not Digdir'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/building-blocks/{id}/contract-tests',
    summary: 'Run the contract tests of a plug-in again (operators, audited)',
    request: { params: z.object({ id: pathParam('id', 'blob.memory') }), headers: reason },
    responses: {
      200: json(ContractRun, 'The run'),
      400: problem('Missing reason'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such plug-in'),
      409: problem('The plug-in has no contract tests to run'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/plugins',
    summary: 'Every plug-in with its latest contract test and history (operators)',
    request: {
      query: z.object({ kind: queryParam('kind', `One of ${pluginKinds.join(', ')}.`) }),
    },
    responses: {
      200: json(z.object({ data: z.array(PluginSummary) }), 'Plug-ins'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/plugins',
    summary: 'Register an external plug-in; its contract tests must pass (operators, audited)',
    request: { headers: reason, body: body(ExternalPluginInput) },
    responses: {
      201: json(RegisteredPlugin, 'Registered'),
      400: invalid,
      401: unauthorized,
      403: operatorOnly,
      404: problem('No plug-in registry on this platform'),
      409: problem('The id belongs to a built-in plug-in'),
      422: problem('The kind is not registered here, or the contract tests failed'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/plugins/{id}',
    summary: 'One plug-in with every contract test run (operators)',
    request: { params: z.object({ id: pathParam('id', 'blob.memory') }) },
    responses: {
      200: json(PluginSummary.safeExtend({ runs: z.array(ContractRun) }), 'Plug-in'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such plug-in'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/plugins/{id}',
    summary: 'Remove an external plug-in (operators, audited)',
    request: { params: z.object({ id: pathParam('id', 'model.example') }), headers: reason },
    responses: {
      200: json(z.object({ removed: z.string() }), 'Removed'),
      400: problem('Missing reason'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such external plug-in'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/plugins/{id}/contract-tests',
    summary: 'Run the contract tests of a plug-in again (operators, audited)',
    request: { params: z.object({ id: pathParam('id', 'blob.memory') }), headers: reason },
    responses: {
      200: json(ContractRun, 'The run'),
      400: problem('Missing reason'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such plug-in'),
      409: problem('The plug-in has no contract tests to run'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/plugins/manifest-check',
    summary: 'Check a plug-in manifest and return it with defaults filled in (operators)',
    request: { body: body(z.record(z.string(), z.unknown())) },
    responses: {
      200: json(PluginManifest, 'Valid manifest'),
      400: problem('Invalid manifest; `errors` names each field'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/plugins/promotions',
    summary: "Share a tenant's tool connection with every tenant as a plug-in (operators, audited)",
    request: {
      headers: reason,
      body: body(z.object({ tenant: z.string(), connection: z.string() })),
    },
    responses: {
      201: json(PromotedPlugin, 'Shared'),
      400: problem('Missing tenant, connection or reason, or no approved tools'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such tool connection'),
      409: problem('Another shared plug-in offers tools with that name'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/onboarding/requests',
    summary:
      'Ask for access to the platform for an organisation (its leader or AI administrator, audited)',
    request: {
      body: body(
        z.object({
          org: z.string().openapi({ example: '991825827' }),
          orgName: z.string().min(1),
          contactName: z.string().min(1),
          contactEmail: z.string().email(),
          purpose: z.string().min(1),
          acceptedTerms: z.literal(true),
        }),
      ),
    },
    responses: {
      201: json(z.object({ id: z.string(), status: z.literal('pending') }), 'Sent'),
      400: problem('Invalid fields; `errors` names each'),
      401: unauthorized,
      403: problem('The caller may not ask for access for this organisation'),
      409: problem('Already registered, or a request is pending'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/onboarding/requests/mine',
    summary: 'Access requests the caller has sent, newest first',
    responses: {
      200: json(z.object({ data: z.array(OwnOnboardingRequest) }), 'Requests'),
      401: unauthorized,
    },
  }),
  createRoute({
    method: 'get',
    path: '/onboarding/organisations/{org}',
    summary: 'Whether an organisation the caller acts for is registered or may ask for access',
    request: { params: z.object({ org: pathParam('org', '991825827') }) },
    responses: {
      200: json(
        z.object({
          org: z.string(),
          registered: z.boolean(),
          mayRequest: z.boolean(),
          pendingRequest: z.object({ requestedAt: z.string(), mine: z.boolean() }).nullable(),
        }),
        'Status',
      ),
      401: unauthorized,
      403: problem('The caller does not act for this organisation'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/onboarding/requests',
    summary: 'Access requests from every organisation, newest first (operators)',
    request: {
      query: z.object({ status: queryParam('status', 'pending, approved or rejected.') }),
    },
    responses: {
      200: json(z.object({ data: z.array(OperatorOnboardingRequest) }), 'Requests'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/onboarding/requests/{id}/decision',
    summary:
      'Approve or reject an access request; approving creates the tenant (operators, audited)',
    request: {
      params: z.object({ id: pathParam('id', '0e7c3a91-4b2d-4f6e-8a15-9d3c2b1a0f77') }),
      headers: reason,
      body: body(z.object({ approve: z.boolean() })),
    },
    responses: {
      200: json(OperatorOnboardingRequest, 'Decided'),
      400: invalid,
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such request'),
      409: problem('Already decided'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/tenants',
    summary: 'Add a tenant to the directory with status onboarding (operators, audited)',
    request: {
      headers: reason,
      body: body(
        z.object({
          orgNumber: z.string().openapi({ example: '991825827' }),
          name: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: json(
        z.object({ orgNumber: z.string(), name: z.string(), status: z.literal('onboarding') }),
        'Added',
      ),
      400: problem('Missing reason, or not a valid organisation number'),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/tenants/{tenant}/definitions',
    summary: 'Every definition of a tenant with its latest version and state (operators)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              kind: z.string(),
              id: z.string(),
              state: z.string(),
              name: z.string(),
              latestVersion: z.number().int(),
              publishedAt: z.string().nullable(),
              publishedBy: z.string().nullable(),
              publishedByName: z.string().optional(),
            }),
          ),
        }),
        'Definitions by name',
      ),
      401: unauthorized,
      403: operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/tenants/{tenant}/definitions/{kind}/{id}',
    summary:
      'The latest version of a tenant definition with its files and every version (operators)',
    request: {
      params: z.object({ tenant, kind: definitionKind, id: pathParam('id', 'klarsprak') }),
    },
    responses: {
      200: json(
        z.object({
          kind: z.enum(['Service', 'StepFlow', 'Skill', 'Block']),
          tenant: z.string(),
          id: z.string(),
          latest: DefinitionVersion,
          versions: z.array(DefinitionVersionSummary),
        }),
        'Definition',
      ),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such definition'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/tenants/{tenant}/definitions/{kind}/{id}/versions/{version}',
    summary: 'One version of a tenant definition with its files (operators)',
    request: {
      params: z.object({
        tenant,
        kind: definitionKind,
        id: pathParam('id', 'klarsprak'),
        version: pathParam('version', '3'),
      }),
    },
    responses: {
      200: json(DefinitionVersion.omit({ publishedByName: true }), 'Version'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('No such version'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/organizations/{orgNumber}',
    summary: 'Look up an organisation among the tenants, then in Enhetsregisteret (operators)',
    request: { params: z.object({ orgNumber: pathParam('orgNumber', '991825827') }) },
    responses: {
      200: json(
        z.object({
          orgNumber: z.string(),
          name: z.string(),
          source: z.enum(['platform', 'enhetsregisteret']),
        }),
        'Organisation',
      ),
      400: problem('Not a valid organisation number'),
      401: unauthorized,
      403: operatorOnly,
      404: problem('Not found'),
    },
  }),
]);

const OAuthError = z
  .object({ error: z.string(), error_description: z.string().optional() })
  .openapi('MockOAuthError');
const html = (description: string) => ({
  description,
  content: { 'text/html': { schema: z.string() } },
});
const form = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/x-www-form-urlencoded': { schema } },
});
const devOnly = 'Development only: mounted when no real ID-porten issuer is configured. ';

export const mockRoutes: RouteConfig[] = [
  createRoute({
    method: 'post',
    path: '/mock/dev-login',
    summary: `${devOnly}Sign in as a test person without the browser flow`,
    request: {
      body: body(
        z.object({
          as: z.enum(['operator', 'employee']).optional(),
          pid: z.string().optional().describe('A test person; default from the identity file.'),
        }),
        false,
      ),
    },
    responses: {
      200: json(
        z.object({
          token: z.string(),
          name: z.string(),
          organisations: z.array(
            z.object({ orgNumber: z.string(), name: z.string(), actions: z.array(z.string()) }),
          ),
          roles: z.array(z.string()),
        }),
        'A test token',
      ),
      404: problem('No such test person'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/.well-known/openid-configuration',
    summary: `${devOnly}OpenID discovery for the mock Ansattporten`,
    responses: { 200: json(z.record(z.string(), z.unknown()), 'Discovery document') },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/jwks.json',
    summary: `${devOnly}Signing keys of the mock Ansattporten`,
    responses: {
      200: json(z.object({ keys: z.array(z.record(z.string(), z.unknown())) }), 'Key set'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/jwks',
    summary: `${devOnly}Signing keys of the mock Ansattporten`,
    responses: {
      200: json(z.object({ keys: z.array(z.record(z.string(), z.unknown())) }), 'Key set'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/authorize',
    summary: `${devOnly}Start a code flow with PKCE; shows the test person picker`,
    request: {
      query: z.object({
        client_id: z.string(),
        redirect_uri: z.string(),
        response_type: z.literal('code'),
        code_challenge: z.string(),
        code_challenge_method: z.literal('S256'),
        scope: z.string().optional(),
        state: z.string().optional(),
        nonce: z.string().optional(),
        resource: z.string().optional(),
        acr_values: z.string().optional(),
        authorization_details: z.string().optional(),
        ui_locales: z.string().optional(),
      }),
    },
    responses: { 200: html('The login page'), 400: json(OAuthError, 'Invalid request') },
  }),
  createRoute({
    method: 'post',
    path: '/mock/ansattporten/authorize',
    summary: `${devOnly}Submit the chosen test person and organisation`,
    request: {
      body: form(
        z.object({
          login: z.string(),
          pid: z.string(),
          step: z.string().optional(),
          org: z.union([z.string(), z.array(z.string())]).optional(),
        }),
      ),
    },
    responses: {
      200: html('The organisation picker'),
      302: { description: 'Back to the redirect URI with a code, or with an error' },
      400: {
        description: 'Unknown login or person (JSON), or an invalid choice (HTML)',
        content: {
          'application/json': { schema: OAuthError },
          'text/html': { schema: z.string() },
        },
      },
    },
  }),
  createRoute({
    method: 'post',
    path: '/mock/ansattporten/token',
    summary: `${devOnly}Exchange a code or refresh token for tokens`,
    request: {
      body: form(
        z.object({
          grant_type: z.enum(['authorization_code', 'refresh_token']),
          code: z.string().optional(),
          code_verifier: z.string().optional(),
          redirect_uri: z.string().optional(),
          refresh_token: z.string().optional(),
          client_id: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: json(
        z.object({
          access_token: z.string(),
          id_token: z.string(),
          refresh_token: z.string(),
          token_type: z.literal('Bearer'),
          expires_in: z.number().int(),
          scope: z.string(),
        }),
        'Tokens',
      ),
      400: json(OAuthError, 'Invalid grant'),
      401: json(OAuthError, 'Invalid client'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/userinfo',
    summary: `${devOnly}The signed-in test person`,
    responses: {
      200: json(
        z.object({
          sub: z.string(),
          pid: z.string(),
          locale: z.string(),
          name: z.string().optional(),
          given_name: z.string().optional(),
          family_name: z.string().optional(),
        }),
        'User info',
      ),
      401: json(OAuthError, 'Invalid token'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/mock/ansattporten/logout',
    summary: `${devOnly}Sign out and go back to the client`,
    request: {
      query: z.object({
        client_id: z.string().optional(),
        id_token_hint: z.string().optional(),
        post_logout_redirect_uri: z.string().optional(),
        state: z.string().optional(),
        ui_locales: z.string().optional(),
      }),
    },
    responses: {
      200: html('Signed out'),
      302: { description: 'Back to the registered post-logout URI' },
    },
  }),
  createRoute({
    method: 'post',
    path: '/mock/altinn/authorization/api/v1/authorize',
    summary: `${devOnly}Mock Altinn PDP: decide an XACML JSON request from test data`,
    request: { body: body(z.record(z.string(), z.unknown())) },
    responses: {
      200: json(
        z.object({
          Response: z.array(
            z.object({
              Decision: z.enum(['Permit', 'Deny', 'NotApplicable', 'Indeterminate']),
              Status: z.object({ StatusCode: z.object({ Value: z.string() }) }),
            }),
          ),
        }),
        'Decision',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/mock/altinn/authorization/api/v1/decision',
    summary: `${devOnly}Mock Altinn PDP: same as authorize`,
    request: { body: body(z.record(z.string(), z.unknown())) },
    responses: {
      200: json(
        z.object({
          Response: z.array(
            z.object({
              Decision: z.enum(['Permit', 'Deny', 'NotApplicable', 'Indeterminate']),
              Status: z.object({ StatusCode: z.object({ Value: z.string() }) }),
            }),
          ),
        }),
        'Decision',
      ),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

const register = (app: unknown, routes: RouteConfig[]) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of routes) registry.registerPath(route);
};

export const documentAccessRoutes = (app: unknown) => register(app, accessRoutes);
export const documentMockRoutes = (app: unknown) => register(app, mockRoutes);
