import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { maxRunSeconds, techniquePurposes } from '@genai/definitions';
import { changeReason, problemContent } from '../http.js';

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const audited = <T extends z.ZodType>(schema: T, description: string) => ({
  ...json(schema, description),
  headers: z.object({
    'genai-task': z.string().openapi({ description: 'The audit task that recorded the change' }),
  }),
});
const problem = (description: string) => ({ description, content: problemContent });
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});

const tenant = pathParam('tenant', '991825827');
const id = pathParam('id', 'ka-svar');
const params = z.object({ tenant, id });

const ifMatch = (required: boolean) => {
  const header = z.string().openapi({
    param: { name: 'if-match', in: 'header' },
    description: 'The version the change was made from, like "3"',
    example: '"3"',
  });
  return required ? header : header.optional();
};
const writeHeaders = (match?: 'required' | 'optional') =>
  match ? changeReason.extend({ 'if-match': ifMatch(match === 'required') }) : changeReason;

const text = z.object({ nb: z.string(), en: z.string() });
const record = z.record(z.string(), z.unknown());

export const techniqueTypes = {
  digdirReadOnly: 'urn:genai:problem:technique-digdir-read-only',
  idTaken: 'urn:genai:problem:technique-id-taken',
  inUse: 'urn:genai:problem:technique-in-use',
  noOriginUpdate: 'urn:genai:problem:technique-no-origin-update',
  stale: 'urn:genai:problem:definition-stale',
} as const;

const Preset = z
  .object({
    id: z.string(),
    title: text.optional(),
    default: z.boolean().optional(),
    off: z.array(z.string()).optional(),
    settings: record.optional(),
    models: z.record(z.string(), z.string()).optional(),
    budget: z
      .object({ seconds: z.number().int().optional(), kr: z.number().optional() })
      .optional(),
    residency: z.enum(['norway', 'eu', 'global']).optional(),
  })
  .openapi('TechniquePreset');

const ServiceUse = z
  .object({
    service: z.string(),
    name: z.string(),
    version: z.number().int().openapi({ description: 'The technique version the service runs' }),
  })
  .openapi('TechniqueUse');

const Origin = z
  .object({
    ref: z.string().openapi({ example: 'agent@1' }),
    id: z.string(),
    version: z.number().int(),
    update: z.object({ version: z.number().int() }).optional().openapi({
      description: 'A newer version of the Digdir original, to take with update-from-origin',
    }),
  })
  .openapi('TechniqueOrigin', {
    description: 'The Digdir technique this one was copied from',
  });

const Budget = z.object({
  searches: z.number().int().positive().optional(),
  reads: z.number().int().positive().optional(),
  readChars: z.number().int().positive().optional(),
  seconds: z.number().int().min(10).max(maxRunSeconds).optional(),
});

const Limits = z
  .object({
    maxTokens: z.number().int().positive().optional(),
    citeBy: z.array(z.enum(['document', 'excerpt'])).optional(),
    sayWhenCut: z.boolean().optional(),
    budget: Budget.optional(),
  })
  .openapi('TechniqueLimits', {
    description:
      'What a service binding may change in the answer settings, and the most it may set. Absent: not changeable',
  });

const Technique = z
  .object({
    id: z.string(),
    owner: z.string().openapi({ description: 'The organisation number that owns it' }),
    publisher: z.enum(['digdir', 'own']).openapi({
      description: "digdir: read-only, copy it to change it. own: the organisation's own",
    }),
    name: z.string(),
    description: z.string(),
    purpose: z.enum(techniquePurposes),
    trigger: z.string().optional(),
    output: z.string().optional(),
    version: z.number().int(),
    updatedAt: z.string(),
    reason: z.string(),
    updatedBy: z
      .string()
      .optional()
      .openapi({ description: "Who saved the version; only on the organisation's own" }),
    origin: Origin.optional(),
    slots: z.array(z.string()).openapi({ description: 'The open slots a service may fill' }),
    presets: z.array(Preset),
    limits: Limits.optional(),
    testSets: z.array(z.string()),
    usedBy: z
      .array(ServiceUse)
      .openapi({ description: "The organisation's own services that run it" }),
  })
  .openapi('Technique');

const SlotOfTechnique = z
  .object({
    id: z.string(),
    iface: z.string().openapi({ example: 'Verifier@1' }),
    default: z.string().optional().openapi({ example: 'cascade-classic@1' }),
    open: z.boolean().openapi({ description: 'Whether a service may fill it' }),
  })
  .openapi('TechniqueSlot');

const TechniqueDetail = Technique.extend({
  latestVersion: z.number().int(),
  definition: record.openapi({ description: 'The StepFlow definition of this version' }),
  slotDetails: z.array(SlotOfTechnique),
  guarantees: z
    .array(z.string())
    .openapi({ description: 'Fixed for every technique; no definition can drop one' }),
}).openapi('TechniqueDetail');

const TechniqueVersion = z
  .object({
    version: z.number().int(),
    at: z.string(),
    reason: z.string(),
    by: z.string().optional().openapi({ description: "Only on the organisation's own" }),
    origin: z.string().optional(),
  })
  .openapi('TechniqueVersion');

const SlotInterface = z
  .object({
    id: z.string().openapi({ example: 'Verifier@1' }),
    title: text,
    options: z.array(
      z.object({
        ref: z.string().openapi({ example: 'verify-claims-final@1' }),
        title: text,
        honoured: z.boolean().openapi({
          description: 'false: the runtime cannot run it yet, so saving or compiling refuses it',
        }),
      }),
    ),
  })
  .openapi('SlotInterface');

const Fills = z.record(z.string(), z.string()).openapi({
  description: 'Slot id to option ref',
  example: { verifier: 'verify-claims-final@1' },
});

const BindingAnswer = z
  .object({
    maxTokens: z.number().int().positive().optional(),
    citeBy: z.enum(['document', 'excerpt']).optional(),
    sayWhenCut: z.boolean().optional(),
    budget: Budget.optional(),
  })
  .openapi('TechniqueBindingAnswer', {
    description: 'Answer settings for every agent@2 step, within the technique limits',
  });

const BindingModels = z
  .record(z.enum(['synthesis', 'planner', 'judge', 'verifier']), z.string())
  .openapi({
    description: 'Model per role for this binding; each must be a model the service names',
    example: { verifier: 'foundry-openai/gpt-5.4-mini' },
  });

const bindingFields = {
  serviceInstructions: z.string().optional().openapi({
    description:
      "The service's instructions, added after the technique's own on every agent@2 step and the answer writer",
  }),
  answer: BindingAnswer.optional(),
  models: BindingModels.optional(),
};

const Compiled = z
  .object({
    config: z
      .object({
        flow: z.string(),
        preset: z.string().optional(),
        fills: Fills.optional(),
        ...bindingFields,
      })
      .openapi({ description: 'What a service puts in its step-flow strategy config' }),
    preset: Preset,
    fills: Fills.openapi({ description: 'The fill of every open slot, given or default' }),
    steps: z.array(record),
    skipped: z.array(z.string()),
    agents: z.record(z.string(), record).openapi({
      description: 'The agent-loop config each agent@2 step runs, by step id',
    }),
    models: z.record(z.string(), z.string()).optional(),
    budget: z
      .object({ seconds: z.number().int().optional(), kr: z.number().optional() })
      .optional(),
    residency: z.enum(['norway', 'eu', 'global']).optional(),
    guarantees: z.array(z.string()),
  })
  .openapi('CompiledTechnique');

const reads = {
  401: problem('Not signed in'),
  404: problem('The tenant is not reachable for the caller, or no such technique'),
};
const writes = {
  413: problem('urn:genai:problem:definition-too-large: the body is over 4 MiB'),
  400: problem('No change-reason, or the body could not be read'),
  401: problem('Not signed in'),
  403: problem(
    `Missing manage-services. ${techniqueTypes.digdirReadOnly}: the technique is Digdir's; copy it to change it`,
  ),
  404: problem('The tenant is not reachable for the caller, or no such technique'),
};

export const techniqueRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/techniques',
    summary:
      "The organisation's own techniques and Digdir's, newest version of each, with the services that use them. Any member",
    request: { params: z.object({ tenant }) },
    responses: { 200: json(z.object({ data: z.array(Technique) }), 'The techniques'), ...reads },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/techniques/slots',
    summary:
      'The slot interfaces, the options each takes and whether the runtime honours them yet, and the fixed guarantees. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({ data: z.array(SlotInterface), guarantees: z.array(z.string()) }),
        'The slot interfaces',
      ),
      ...reads,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/techniques/{id}',
    summary:
      'One technique with its definition, the newest version or the one asked for. The organisation’s own first, then Digdir’s. Any member',
    request: {
      params,
      query: z.object({
        version: z.string().regex(/^\d+$/).optional().openapi({ example: '2' }),
        owner: z.enum(['digdir', 'own']).optional().openapi({
          description: 'Which one to read when the organisation has a technique with a Digdir id',
        }),
      }),
    },
    responses: { 200: json(TechniqueDetail, 'The technique'), ...reads },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/techniques/{id}/versions',
    summary: 'Every version of a technique, oldest first, with its reason. Any member',
    request: {
      params,
      query: z.object({ owner: z.enum(['digdir', 'own']).optional() }),
    },
    responses: {
      200: json(z.object({ data: z.array(TechniqueVersion) }), 'The versions'),
      ...reads,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/techniques',
    summary:
      "Copy a technique (Digdir's or the organisation's own) into the organisation as version 1, or start a blank one without from. A copy of a Digdir technique records it as origin. Needs manage-services; audited as platform.technique.copy",
    request: {
      params: z.object({ tenant }),
      headers: writeHeaders(),
      body: body(
        z.object({
          id: z.string().openapi({ example: 'vart-svar' }),
          name: z.string().min(1).max(120),
          from: z
            .string()
            .optional()
            .openapi({ description: 'id or id@version to copy', example: 'agent@1' }),
          owner: z.enum(['digdir', 'own']).optional().openapi({
            description: 'Whose technique from names; the own one first when left out',
          }),
          purpose: z.enum(techniquePurposes).optional().openapi({
            description: 'For a blank technique; answer when left out',
          }),
        }),
      ),
    },
    responses: {
      201: audited(TechniqueDetail, 'The new technique'),
      ...writes,
      404: problem('The tenant is not reachable for the caller, or no technique to copy'),
      409: problem(`${techniqueTypes.idTaken}: the organisation has a step flow with this id`),
      422: problem('The id or name is invalid, or the copy does not validate'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/techniques/{id}',
    summary:
      "Save a new version of the organisation's own technique. Send the version it was made from in if-match. The origin is kept as it was. Needs manage-services; audited as platform.technique.publish",
    request: {
      params,
      headers: writeHeaders('required'),
      body: body(
        z.object({
          definition: record.openapi({
            description:
              'The StepFlow with spec.technique; metadata.tenant and metadata.id follow the path',
          }),
        }),
      ),
    },
    responses: {
      200: audited(TechniqueDetail, 'The saved version'),
      ...writes,
      400: problem('No change-reason, no if-match, or the body could not be read'),
      409: problem(`${techniqueTypes.stale}: a newer version was saved since the one in if-match`),
      422: problem('The definition does not validate, or is not a technique'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/techniques/{id}/update-from-origin',
    summary:
      'Take the chosen parts of the newest version of the Digdir original into a new version, and move origin to it. Needs manage-services; audited as platform.technique.update',
    request: {
      params,
      headers: writeHeaders('optional'),
      body: body(
        z.object({
          take: z
            .array(z.enum(['steps', 'presets', 'slots', 'settings']))
            .min(1)
            .openapi({ example: ['steps', 'presets'] }),
        }),
      ),
    },
    responses: {
      200: audited(TechniqueDetail, 'The saved version'),
      ...writes,
      409: problem(
        `${techniqueTypes.noOriginUpdate}: no Digdir origin, or it has no newer version. ${techniqueTypes.stale}: if-match is not the newest version`,
      ),
      422: problem('The result does not validate'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/techniques/{id}/rollback',
    summary:
      'Save an earlier version again as the newest. Needs manage-services; audited as platform.technique.rollback',
    request: {
      params,
      headers: writeHeaders('optional'),
      body: body(z.object({ to: z.number().int().positive() })),
    },
    responses: {
      200: audited(TechniqueDetail, 'The saved version'),
      ...writes,
      404: problem('The tenant is not reachable for the caller, or no such technique or version'),
      409: problem(`${techniqueTypes.stale}: if-match is not the newest version`),
      422: problem('The version is already the newest, or no longer validates'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/techniques/{id}',
    summary:
      "Archive the organisation's own technique, refused while a service uses it. Needs manage-services; audited as platform.technique.archive",
    request: { params, headers: writeHeaders() },
    responses: {
      200: audited(
        z.object({ id: z.string(), archived: z.literal(true), version: z.number().int() }),
        'Archived',
      ),
      ...writes,
      409: problem(
        `${techniqueTypes.inUse}: a service runs it; usedBy names the organisation's own`,
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/techniques/{id}/compile',
    summary:
      'What a preset and fills turn the technique into: the step-flow config a service binds, the steps and agent configs that run. Changes nothing. Any member',
    request: {
      params,
      body: body(
        z.object({
          version: z.number().int().positive().optional(),
          owner: z.enum(['digdir', 'own']).optional(),
          preset: z.string().optional(),
          fills: Fills.optional(),
          ...bindingFields,
        }),
      ),
    },
    responses: {
      200: json(Compiled, 'The compiled technique'),
      400: problem('The body could not be read'),
      ...reads,
      413: problem('urn:genai:problem:definition-too-large: the body is over 4 MiB'),
      422: problem(
        'The preset, a fill or an answer setting is not one the technique takes, or not honoured yet',
      ),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentTechniqueRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of techniqueRoutes) registry.registerPath(route);
};
