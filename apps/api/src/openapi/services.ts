import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { maxLeftOut, maxLeftOutId, phaseModelSlots } from '@genai/contracts';
import { definitionKinds } from '@genai/definitions';
import { evalRunStates, metricSummary } from '@genai/eval';
import { caseChanges } from '../eval-compare.js';
import { serviceIntents, skillIntents, unavailableReasons } from '@genai/strategy-builder';
import { turnBody } from '../assistant.js';
import { AnswerFigure, InputField, ResearchPlan } from '../frontend-openapi.js';
import { changeReason, problemContent } from '../http.js';
import { ServiceAddressOutcome } from './access.js';
import { blockDraftRoutes } from './block-drafts.js';
import { blockReviewRoutes } from './block-reviews.js';
import { serviceRequestRoutes } from './service-requests.js';
import { blockRoutes } from './blocks.js';
import { realAnswerRoutes } from './real-answers.js';
import { liveDraftRoutes } from './live-drafts.js';
import { designConnectorRoutes } from './design-connector.js';
import type { PlatformModuleFactory } from '../platform-modules.js';
import { documentedRunSchema } from '../playground.js';
import { withContentReasons } from './content-reason.js';

const pathParam = (name: string, example?: string) =>
  z.string().openapi({ param: { name, in: 'path' }, ...(example ? { example } : {}) });
const tenant = pathParam('tenant', '991825827');
const service = pathParam('id', 'klarsprak');
const skill = pathParam('id', 'klart-sprak');
const pid = pathParam('pid');
const runId = pathParam('runId');

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const taskHeader = z.object({
  'genai-task': z.string().openapi({ description: 'The audit task that recorded the change' }),
});
const audited = <T extends z.ZodType>(schema: T, description: string) => ({
  ...json(schema, description),
  headers: taskHeader,
});
const problem = (description: string) => ({ description, content: problemContent });
const sse = (description: string) => ({
  description,
  content: { 'text/event-stream': { schema: z.string() } },
});
const body = <T extends z.ZodType>(schema: T, required = true) => ({
  required,
  content: { 'application/json': { schema } },
});
const optionalReason = (fallback: string) =>
  z.object({
    'change-reason': z
      .string()
      .optional()
      .openapi({
        param: { name: 'change-reason', in: 'header' },
        description: `Why; recorded in the audit log. Defaults to "${fallback}"`,
      }),
  });

const withOldRecipePath = (route: RouteConfig, old: string): RouteConfig[] => [
  route,
  { ...route, path: old, deprecated: true, summary: `Old path of ${route.path}` },
];

const signedIn = { 401: problem('Not signed in') };
const tenantErrors = {
  ...signedIn,
  403: problem('Missing right'),
  404: problem('The tenant is not reachable for the caller'),
};
const operatorErrors = { ...signedIn, 403: problem('Not an operator') };

const record = z.record(z.string(), z.unknown());
const files = z.record(z.string(), z.string());
const fieldError = z.object({ path: z.string(), message: z.string() });
const ServiceCostCap = z
  .object({
    krPerMonth: z.number().nullable(),
    spentKr: z.number().optional().describe('Only for a member who may see usage (view-usage)'),
    since: z.string(),
  })
  .openapi('ServiceCostCap');
const residency = z.enum(['norway', 'eu', 'global']);
const scalar = z.union([z.string(), z.number()]);
const filterValue = z.union([
  scalar,
  z.boolean(),
  z.array(scalar),
  z.object({ gte: scalar.optional(), lte: scalar.optional() }),
]);
const inputValue = z.union([z.string(), z.number(), z.array(z.string())]);
const part = z
  .object({ mime: z.string(), body: record, meta: record.optional() })
  .openapi({ description: 'A typed part: text, json, blob or file in `body.kind`' });
const tokens = z.object({ input: z.number(), output: z.number() });

const ServiceSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    purpose: z.string(),
    outputKind: z.string(),
    channels: z.array(z.string()),
    model: z
      .object({
        id: z.string(),
        residency: residency
          .nullable()
          .describe(
            "Where the model processes data, from the platform's model list; null when the model is not in it",
          ),
      })
      .nullable()
      .describe(
        "The primary model. Its residency is the model's own, not spec.model.residency, which is the widest the service allows",
      ),
    dataLocation: residency
      .nullable()
      .describe(
        "Where the service processes data: the widest place of the models, datasets, reranker and agents it uses, and of the trace sink when it receives content, from the platform's catalogue. null when one of them is not in it",
      ),
    latestVersion: z.number().int().nullable(),
    status: z.enum(['active', 'paused']),
    statusReason: z.string().nullable(),
    lifecycle: z.enum(['active', 'paused', 'archived']),
    warnings: z.array(z.object({ model: z.string(), message: z.string() })),
    updatedAt: z.string().nullable(),
    updatedBy: z.string().nullable(),
    updatedByName: z.string().optional(),
    runsThisWeek: z.number().int(),
  })
  .openapi('ServiceSummary');

const ServiceDraft = z
  .object({
    revision: z.number().int(),
    definition: record,
    files,
    baseVersion: z.number().int().nullable(),
    latestVersion: z.number().int().nullable(),
    at: z.string(),
    reason: z.string(),
    by: z.string().openapi({ description: 'Who saved the draft last' }),
    byName: z.string().nullable().openapi({
      description: 'The name of who saved the draft last; null when genki does not know it',
    }),
  })
  .openapi('ServiceDraft');

const FileLimit = z.object({
  accepts: z.array(z.string()).describe('The media types a caller may send'),
  maxBytes: z.number().int().describe('The largest file accepted, in bytes'),
  maxCount: z.number().int().describe('The most files accepted in one run'),
});

const FileInput = z
  .object({
    documents: FileLimit.nullable().describe(
      'Document types read into the run: every type genki reads, PDF and Word where a worker reads them, when the definition takes conversation files (uploads.conversation, or the older knowledge.runtimeDocuments); null when it takes none',
    ),
    media: FileLimit.nullable().describe(
      'Audio and image parts (audio/ and image/ types in input.accepts); null when the definition takes none. File parts a step flow takes have the same limits',
    ),
    maxRequestBytes: z.number().int().describe('The largest request body a run accepts, in bytes'),
  })
  .openapi('ServiceFileInput', {
    description:
      'The files a run of the definition may carry, with the limits the OpenAI-compatible run API enforces and reports on /v1/models',
  });

const ServiceDraftSummary = z
  .object({
    id: z.string(),
    name: z.string().nullable().openapi({ description: 'null until the draft is named' }),
    purpose: z.string(),
    outputKind: z.string(),
    latestVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: 'The latest published version; null for a service never published' }),
    revision: z.number().int(),
    at: z.string(),
    by: z.string().openapi({ description: 'Who saved the draft last' }),
    byName: z.string().optional(),
  })
  .openapi('ServiceDraftSummary');

const DraftConflict = z
  .object({ path: z.string(), published: z.unknown(), draft: z.unknown() })
  .openapi('DraftConflict');

const OpenedDraft = ServiceDraft.extend({
  behind: z.boolean().openapi({
    description:
      'The draft still builds on an older published version; true after open only when the caller may not rebase or the rebase has conflicts',
  }),
  conflicts: z.array(DraftConflict).openapi({
    description:
      'Paths changed both in the draft and in a newer published version; the draft keeps its value until the person picks one',
  }),
  rebasedFrom: z.number().int().optional().openapi({
    description: 'Set when opening rebased the draft cleanly; the version it was built on before',
  }),
}).openapi('OpenedServiceDraft');

const UiText = z
  .object({ nb: z.string(), en: z.string() })
  .openapi('UiText', { description: 'A text in bokmål and English' });

const StrategyPhase = z
  .object({
    id: z.string(),
    title: UiText,
    description: UiText,
    repeats: z
      .literal(true)
      .optional()
      .openapi({ description: 'The phase can run more than once' }),
    settings: z.array(z.string()).openapi({
      description:
        'Dotted paths in spec.strategy.config that tune the phase, such as budget.searches; for a recipe, settings.<name> for each recipe setting its step reads. A top-level config key belongs to the phase that names it or a path under it, unless several phases do',
    }),
    instructions: z.string().optional().openapi({
      description:
        "Where the phase's instructions are edited: a path in spec.strategy.config such as promptSections.workflow, or for a recipe step the param path such as params.generationPrompt",
    }),
    models: z
      .array(
        z.object({
          use: z.enum(phaseModelSlots).openapi({
            description: 'spec.model.primary, or the role in spec.model.roles',
          }),
          fallback: z.enum(phaseModelSlots).optional().openapi({
            description: 'What the phase calls when the role is not set',
          }),
        }),
      )
      .optional()
      .openapi({
        description:
          'The models the phase calls. Agent-loop: plan runs the agent on primary and plan_queries on planner, search-read on primary, assess judges on judge and makes the final check (verification: final) on verifier, which falls back to judge, and answer writes with synthesis, or with primary when the loop runs out. rag-single-shot plans its queries on planner and answers on synthesis; single-call uses primary. In a recipe, model, extract, classify and synthesize steps use primary, a retrieve step plans on planner unless its plan param is false, and an agent step runs the agent loop with all its models',
      }),
    tools: z.array(z.string()).openapi({ description: 'The tools the phase may call' }),
  })
  .openapi('StrategyPhase', {
    description:
      'One phase of a strategy, with the settings, instructions, model and tools that belong to it',
  });

const PlatformToolEntry = z
  .object({
    ref: z
      .string()
      .openapi({ description: 'The ref a service puts in spec.tools', example: 'source-facts@1' }),
    name: UiText,
    description: UiText.openapi({ description: 'One line on what the tool answers' }),
    strategies: z.array(z.string()).openapi({
      description: 'The strategy ids that can use the tool; the builder offers it on no other',
    }),
    needs: z.array(z.enum(['dataset'])).openapi({
      description: 'What a service must have before the tool can answer, such as a dataset',
    }),
  })
  .openapi('PlatformTool', {
    description: 'A tool the platform itself runs, which a service adds by its ref',
  });

const StrategyCatalogueEntry = z
  .object({
    id: z.string(),
    version: z.number().int(),
    how: z.enum(['single', 'agent', 'flow']).openapi({
      description: 'The kind of strategy: one step, an agent, or a step flow',
    }),
    default: z.boolean().openapi({
      description: 'The strategy to pick when a person chooses only the kind',
    }),
    title: UiText,
    description: UiText,
    pipeline: z
      .array(z.object({ title: UiText, description: UiText, repeats: z.literal(true).optional() }))
      .openapi({ description: 'The phases as display text only, read from phases' }),
    phases: z.array(StrategyPhase).openapi({
      description: 'The phases of the strategy, empty for a step flow whose phases are its steps',
    }),
    newConfig: record.openapi({
      description: 'Starting values for spec.strategy.config when a service switches to it',
    }),
    takes: z
      .object({
        instructions: z.enum(['required', 'optional', 'no']),
        examples: z.enum(['required', 'optional', 'no']),
      })
      .openapi({
        description:
          'Whether spec.strategy.config takes the service instructions and examples, read from its schema',
      }),
    defaultInstructions: z
      .object({
        text: UiText.openapi({
          description:
            'The instructions the strategy uses when the service has none, per answer language. A placeholder such as {date} is filled in at run time',
        }),
        note: UiText.optional().openapi({
          description: 'What the platform adds to the instructions at run time',
        }),
        sections: z
          .array(
            z.object({
              id: z.string(),
              title: UiText,
              reason: UiText.openapi({ description: 'Why the platform has the section' }),
              text: z.string(),
            }),
          )
          .optional()
          .openapi({
            description:
              'The sections of the built-in instructions, in order. A service edits one in spec.strategy.config.promptSections under its id; an empty text leaves it out',
          }),
        layered: z.literal(true).optional().openapi({
          description:
            'Instructions written in the service are added after the sections instead of replacing them',
        }),
      })
      .optional()
      .openapi({
        description:
          'The built-in instructions, only for a strategy that has them. Writing instructions in the service replaces them, unless layered is true',
      }),
    schema: z.string().openapi({ description: 'The config schema, with labels, under /schemas' }),
  })
  .openapi('StrategyCatalogueEntry');

const TestSetSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    version: z.number().int(),
    cases: z.number().int(),
    splits: z.object({ locked: z.number().int(), open: z.number().int() }),
    split: z.enum(['locked', 'open']).optional(),
    dataset: z
      .object({ connection: z.string(), name: z.string() })
      .optional()
      .describe(
        "The Langfuse dataset genki/<service>/<test set> that the test set's sent runs are linked to, in the connection covering the service (ADR 0040)",
      ),
  })
  .openapi('ServiceTestSetSummary');

/** A Langfuse judge on a run: advisory, shown apart from the platform's metrics (ADR 0040). */
export const SinkJudgeSummary = z
  .object({
    id: z.string().describe('The evaluator and its metric, langfuse:<connection>/<rule>'),
    name: z.string().describe("The evaluation rule's name"),
    version: z.string().describe('v<evaluator version>+<provider>/<model>'),
    dataType: z.string().optional().describe('BOOLEAN, NUMERIC or CATEGORICAL'),
    metric: metricSummary.optional(),
    categories: z
      .record(z.string(), z.number().int())
      .optional()
      .describe('Count per answer, for a score shown as it came'),
    notApplicable: z.number().int(),
    missing: z.number().int(),
    failed: z.number().int(),
    of: z.number().int(),
    changed: z
      .array(z.string())
      .describe('What changed in the judge since the run started; empty when nothing did'),
    reported: z
      .object({
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
        costUsd: z.number().nullable().describe('null when Langfuse priced none of the calls'),
        unpriced: z.number().int().describe('Calls Langfuse had no price for'),
        unread: z.number().int().describe('Calls whose cost was not reported yet'),
      })
      .optional()
      .describe("What Langfuse reports the judge's own calls used; only with view-usage"),
    labels: z
      .object({
        n: z.number().int().describe('Accepted labels paired with a verdict of the judge'),
        kappa: z.number().optional().describe("Cohen's kappa over them; absent without labels"),
        observed: z.number().optional().describe('Share where the label and the judge agree'),
        otherVersions: z
          .number()
          .int()
          .describe('Of n, labels another version or model of the judge scored'),
        unpaired: z.number().int().describe('Accepted labels on cases the judge did not score'),
      })
      .optional()
      .describe(
        "The judge's agreement with the accepted labels of the same tenant, connection and name",
      ),
  })
  .openapi('SinkJudgeSummary');

/** Run fields for its Langfuse judges. */
export const staleJudgesField = z
  .array(z.string())
  .optional()
  .describe(
    "The judges recorded at an older version than the platform's judge has now; their scores are not comparable with the current judge's",
  );

export const sinkJudgeFields = {
  sinkJudges: z.array(SinkJudgeSummary),
  experiment: z.string().optional().describe('Where Langfuse shows the run as an experiment'),
  sinkOthers: z
    .object({
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      costUsd: z.number().nullable(),
      unpriced: z.number().int(),
      unread: z.number().int(),
    })
    .optional()
    .describe(
      'What Langfuse judges the run did not use cost on its cases, such as one switched on during the run; only with view-usage',
    ),
  usdNok: z
    .object({ rate: z.number(), date: z.string() })
    .optional()
    .describe("Norges Bank's USD/NOK rate the run shows reported costs with; only with view-usage"),
  unsentJudges: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .optional()
    .describe('The Langfuse judges in use that did not score the run, because it was not sent'),
};

const RunSending = z
  .object({
    connection: z
      .object({ id: z.string(), residency: z.enum(['norway', 'eu', 'global']) })
      .optional(),
    judges: z
      .array(z.object({ id: z.string(), name: z.string() }))
      .describe(
        'The Langfuse judges taken in use from the connection whose filters reach the test set',
      ),
    elsewhere: z
      .array(z.object({ id: z.string(), name: z.string() }))
      .optional()
      .describe(
        "Judges in the project whose filters leave the test set out, such as another test set's",
      ),
    notInUse: z
      .array(z.string())
      .optional()
      .describe(
        'Judges that reach the test set and are not taken in use, whatever else refuses the run',
      ),
    unreadable: z
      .array(z.string())
      .optional()
      .describe('Rules that reach the test set and refuse a sent run, whatever else refuses it'),
    refused: z
      .union([
        z.object({
          reason: z.literal('residency'),
          service: z.enum(['norway', 'eu', 'global']),
          connection: z.enum(['norway', 'eu', 'global']),
        }),
        z.object({ reason: z.literal('covered-twice'), connections: z.array(z.string()) }),
        z.object({ reason: z.literal('no-content'), connection: z.string() }),
        z.object({
          reason: z.literal('judges-differ'),
          connection: z.string(),
          notInUse: z
            .array(z.string())
            .describe(
              'Active judges in the project that reach the test set and are not taken in use',
            ),
          unreadable: z
            .array(z.string())
            .describe(
              'Active rules that reach the test set and that genki cannot read: refused judges, rules that would judge every span, and filters genki cannot read',
            ),
        }),
        z.object({
          reason: z.literal('judges-unreadable'),
          connection: z.string(),
          message: z.string().describe('What the sink answered, such as its HTTP status'),
        }),
      ])
      .optional()
      .describe('Why a run that is sent to the connection would be refused'),
  })
  .openapi('EvalRunSending');

const EvalRunSummary = z
  .object({
    id: z.string(),
    status: z.enum(evalRunStates),
    testSet: z.string(),
    testSetVersion: z.number().int(),
    version: z.union([z.literal('draft'), z.number().int()]),
    draftRevision: z
      .number()
      .int()
      .optional()
      .describe(
        'The revision of the saved draft the run tested; left out when it ran a published version or an unsaved definition',
      ),
    variant: z.string().optional(),
    environment: z
      .string()
      .optional()
      .describe('The service environment the version was taken from, when no version was named'),
    split: z.enum(['locked', 'open']).optional(),
    model: z
      .string()
      .optional()
      .describe("The model the run answers with: the variant's own model, else the primary model"),
    selected: z
      .array(z.string())
      .optional()
      .describe(
        'The cases the run was limited to; such a run does not stand for the whole test set',
      ),
    startedAt: z.string(),
    startedBy: z
      .string()
      .optional()
      .describe(
        "Who started the run, as <kind>:<issuer>:<subject>; set while it is running or waiting for scores, for a starter of the caller's own tenant",
      ),
    startedByName: z
      .string()
      .optional()
      .describe('The name of who started it, when genki knows it'),
    startedByYou: z
      .literal(true)
      .optional()
      .describe('Set when the caller started the run, and may cancel it with use-services'),
    endedAt: z.string().nullable(),
    score: z
      .number()
      .nullable()
      .describe(
        'Share of cases that pass on their type: the criteria judge, the exact text or the refusal',
      ),
    passed: z.number().int(),
    total: z.number().int(),
    finished: z
      .number()
      .int()
      .optional()
      .describe('The cases done so far, while the run is not completed; passed counts only these'),
    queuePlace: z
      .number()
      .int()
      .optional()
      .describe('Set while the run waits for a free case slot on its instance; 1 is next in line'),
    current: z
      .array(z.object({ case: z.string(), startedAt: z.string() }))
      .optional()
      .describe('The cases running now, each with when it started'),
    secondsPerCase: z
      .number()
      .int()
      .optional()
      .describe('How long a case has taken on average, from its start to its result'),
    endsAt: z
      .string()
      .optional()
      .describe('When a running run should be done, at the pace it has kept'),
    resumed: z
      .number()
      .int()
      .optional()
      .describe('How many times the run was taken up again after its instance stopped'),
    progress: z.object({ done: z.number().int(), total: z.number().int() }).optional(),
    metrics: z.record(z.string(), metricSummary),
    incomplete: z.array(
      z.object({
        evaluator: z.string(),
        missing: z.number().int(),
        failed: z.number().int(),
        of: z.number().int(),
        reason: z.string(),
      }),
    ),
    judges: z.array(z.string()).describe('Each judge as <id>@<version>+<model>'),
    staleJudges: staleJudgesField,
    cost: z.number().nullable().optional(),
    answerCost: z
      .number()
      .nullable()
      .optional()
      .describe(
        'What the answers cost in micro-NOK, without the judge calls; only with view-usage',
      ),
    tokens: tokens.optional(),
    error: z.string().optional(),
    ...sinkJudgeFields,
  })
  .openapi('ServiceEvalRunSummary');

const ComparedRun = z
  .object({
    id: z.string(),
    status: z.enum(evalRunStates),
    version: z.union([z.literal('draft'), z.number().int()]),
    variant: z.string().optional(),
    environment: z.string().optional(),
    split: z.enum(['locked', 'open']).optional(),
    selected: z.array(z.string()).optional(),
    testSetVersion: z.number().int(),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    score: z.number().nullable().describe('Share of cases that pass, once the run is completed'),
    passed: z.number().int(),
    cases: z.number().int().describe('Cases with a result so far'),
    judges: z.array(z.string()).describe('Each judge as <id>@<version>+<model>'),
  })
  .openapi('ServiceEvalComparedRun');

const CaseOutcome = z
  .object({
    pass: z.boolean(),
    score: z
      .number()
      .nullable()
      .describe("The case type's own verdict score, the mean over repeats; null when not scored"),
    reason: z.string().optional().describe("The judge's reason"),
  })
  .nullable();

const EvalComparison = z
  .object({
    testSet: z.string(),
    baseline: ComparedRun.extend({
      published: z
        .boolean()
        .describe('Whether the baseline was chosen as the run of the published version'),
    }),
    candidate: ComparedRun,
    counts: z.record(z.enum(caseChanges), z.number().int()).describe('Cases per change, all pages'),
    data: z.array(
      z.object({
        case: z.string(),
        input: z.string(),
        type: z.string(),
        split: z.enum(['locked', 'open']),
        change: z
          .enum(caseChanges)
          .describe(
            'better or worse when the verdict flipped, same when it did not, new or missing when only the candidate or the baseline has the case, pending when the run without it is still running. A case outside the split or selected cases of the run without it is left out',
          ),
        baseline: CaseOutcome,
        candidate: CaseOutcome,
      }),
    ),
    total: z.number().int().describe('Cases that match change, before offset and limit'),
    offset: z.number().int(),
    limit: z.number().int(),
  })
  .openapi('ServiceEvalComparison');

const Improvement = z
  .object({
    id: z.string(),
    status: z.enum(['running', 'ready', 'failed', 'approved', 'rejected']),
    language: z.string().optional(),
    change: z.object({ path: z.string(), before: z.string(), after: z.string() }).nullable(),
    scores: z
      .object({
        testSet: z.string(),
        before: z.number().nullable(),
        after: z.number().nullable(),
        passedBefore: z.number().int(),
        passedAfter: z.number().int(),
        total: z.number().int(),
      })
      .nullable(),
    examples: z.array(z.object({ input: z.string(), before: z.string(), after: z.string() })),
    reasons: z.array(z.string()),
    createdAt: z.string(),
    decision: z.object({ approved: z.boolean(), at: z.string(), reason: z.string() }).optional(),
    error: z.string().optional(),
  })
  .openapi('ServiceImprovement');

const Lifecycle = z
  .object({
    state: z.enum(['active', 'paused', 'archived']),
    reason: z.string().optional(),
    by: z.string().optional(),
    byName: z
      .string()
      .optional()
      .describe('The name of the person who paused or archived the service, when genki knows it'),
    at: z.string().optional(),
  })
  .openapi('ServiceLifecycle');

const ServiceEnvironments = z
  .object({
    environments: z.array(
      z.object({
        name: z.string(),
        version: z.number().int().nullable().describe('The version an unpinned call runs'),
        followsPublishes: z
          .boolean()
          .describe('True when every publish moves the environment to the new version'),
        previousVersion: z
          .number()
          .int()
          .nullable()
          .describe('Where a rollback without a version goes'),
        description: z
          .string()
          .optional()
          .describe('Who uses the environment, such as testerne i HR, when one is set'),
      }),
    ),
    latestVersion: z.number().int(),
    address: ServiceAddressOutcome.optional().describe(
      "The service's address after a change that moved the version prod runs",
    ),
  })
  .openapi('ServiceEnvironments');

const environment = pathParam('environment', 'test');

const blockParams = z.object({
  tenant,
  id: service,
  environment,
  publisher: pathParam('publisher', '991825827'),
  blockId: pathParam('blockId', 'sporsmal-kort'),
});

const EnvironmentBlockMoved = ServiceEnvironments.extend({
  environment: z.string(),
  version: z.number().int().describe('The version the environment runs now'),
  previousVersion: z.number().int().describe('The version it ran before'),
  block: z.object({
    publisher: z.string(),
    id: z.string(),
    version: z.number().int().describe('The edition the environment uses now'),
    previousVersion: z.number().int().describe('The edition it used before'),
  }),
  published: z
    .array(z.number().int())
    .describe(
      'The versions published: the one for the environment, then, when the environment was pinned, a copy of the latest version so the latest and the environments that follow publishes keep what they had',
    ),
  warnings: z
    .array(z.object({ path: z.string(), message: z.string() }))
    .optional()
    .describe(
      'At latestVersion when the copy of the latest version could not be published, so the followers were pinned instead',
    ),
}).openapi('EnvironmentBlockMoved');

const blockErrors = {
  400: problem(
    'Missing reason, or a version or environmentVersion that is not a positive whole number',
  ),
  ...tenantErrors,
  404: problem(
    'No such service or environment, or an edition of the design element this organisation may not use',
  ),
  409: problem(
    'The version the environment runs does not use the design element, already uses that edition, or no longer is environmentVersion; or the service is archived or was published meanwhile',
  ),
  422: problem('The new version fails the checks of a publish'),
};

const blockProblemTypes =
  'Types: urn:genai:problem:environment-moved, environment-published-meanwhile, environment-block-not-placed, environment-block-unchanged, environment-block-unknown, environment-block-no-earlier and environment-block-live-only';

const RiskConfirmation = z
  .object({ riskClass: z.enum(['limited', 'high']), by: z.string(), at: z.string() })
  .openapi('RiskConfirmation');

const range = z.object({ low: z.number(), high: z.number() });
const perItem = z.object({
  inputTokens: range,
  outputTokens: range,
  costMicroNok: range.nullable(),
});
const BatchDocument = z.object({ id: z.string(), title: z.string(), url: z.string().optional() });
const batchItemStatus = z.enum(['queued', 'running', 'succeeded', 'notFound', 'failed', 'skipped']);

const BatchEstimate = z
  .object({
    id: z.string(),
    service: z.string(),
    version: z.number().int(),
    model: z.string().nullable(),
    priced: z.boolean(),
    dataset: z.string(),
    filters: z.record(z.string(), filterValue),
    prompt: z.string().optional(),
    input: z.record(z.string(), inputValue).optional(),
    found: z.number().int().optional(),
    excluded: z
      .object({
        duplicates: z.array(z.object({ document: BatchDocument, keptId: z.string() })),
        otherYear: z.array(BatchDocument),
      })
      .optional(),
    items: z.number().int(),
    perItem,
    maxOutputTokens: z.number().int(),
    tokens: range,
    costMicroNok: range.nullable(),
    basis: z.enum(['measured', 'assumed']),
    samples: z.array(
      z.object({
        document: z.string(),
        inputTokens: z.number(),
        outputTokens: z.number(),
        costMicroNok: z.number().nullable(),
        output: z.string(),
        error: z.string().optional(),
      }),
    ),
    createdAt: z.string(),
    expiresAt: z.string(),
    preview: z.array(BatchDocument).openapi({ description: 'The first 20 documents' }),
    approval: z.object({ limitNok: z.number(), required: z.boolean() }),
  })
  .openapi('BatchEstimate');

const BatchRun = z
  .object({
    id: z.string(),
    name: z.string().optional().describe('The name given at start, when one was'),
    service: z.string(),
    version: z.number().int(),
    model: z.string().nullable(),
    priced: z.boolean(),
    dataset: z.string(),
    filters: z.record(z.string(), filterValue),
    prompt: z.string().optional(),
    input: z.record(z.string(), inputValue).optional(),
    estimate: z.string(),
    startedBy: z.string().optional(),
    startedByName: z.string().optional(),
    costApproval: z
      .object({ by: z.string(), at: z.string(), reason: z.string(), limitNok: z.number() })
      .optional(),
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'stopped']),
    total: z.number().int(),
    concurrency: z.number().int(),
    cap: z
      .object({ costMicroNok: z.number().optional(), tokens: z.number().optional() })
      .optional(),
    perItem: perItem.optional(),
    maxOutputTokens: z.number().int().optional(),
    pass: z.number().int(),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    error: z.string().optional(),
    errorCode: z.string().optional(),
    counts: z.record(batchItemStatus, z.number().int()),
    tokens: tokens.optional(),
    costMicroNok: z.number().nullable().optional(),
  })
  .openapi('BatchRun');

const BatchItem = z
  .object({
    run: z.string(),
    index: z.number().int(),
    document: BatchDocument,
    status: batchItemStatus,
    attempts: z.number().int(),
    pass: z.number().int(),
    task: z.string().optional(),
    version: z.number().int().optional(),
    output: z.string().optional(),
    noAnswer: z.boolean().optional(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
    errorCode: z.string().optional(),
    sources: z.array(
      z.object({
        title: z.string().optional(),
        url: z.string().optional(),
        document: z.string().optional(),
      }),
    ),
    models: z.array(z.string()),
    tokens: tokens.optional(),
    costMicroNok: z.number().optional(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
  })
  .openapi('BatchItem');

const BatchExport = z
  .object({
    run: z.object({
      id: z.string(),
      service: z.string(),
      version: z.number().int(),
      model: z.string().nullable(),
      dataset: z.string(),
      filters: z.record(z.string(), filterValue),
      prompt: z.string().nullable(),
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      status: z.string(),
      approval: record.optional(),
    }),
    items: z.array(
      z.object({
        index: z.number().int(),
        document: BatchDocument.extend({ dataset: z.string() }),
        status: batchItemStatus,
        output: z.string().nullable(),
        noAnswer: z.boolean(),
        truncated: z.boolean(),
        error: z.string().nullable(),
        sources: z.array(record),
        service: z.string(),
        version: z.number().int(),
        models: z.array(z.string()),
        tokens: tokens.optional(),
        costMicroNok: z.number().nullable().optional(),
        task: z.string().nullable(),
        attempts: z.number().int(),
        approved: z.boolean().optional(),
      }),
    ),
  })
  .openapi('BatchExport');

const proposalShape = {
  id: z.string(),
  level: z.number().int().min(1).max(4),
  kind: z.enum(['change', 'connector', 'building_block', 'platform_change', 'interface']),
  title: z.string(),
  detail: z.string(),
  section: z.string().optional(),
  patch: z.array(record).optional(),
  after: record.optional(),
  validation: z.object({ ok: z.boolean(), errors: z.array(fieldError).optional() }),
  requiresApproval: z.boolean(),
  appliedToDraft: z.literal(false),
  storedProposalId: z.string().optional(),
  mapping: z.array(record).optional(),
  source: record.optional(),
  permissions: z.array(record).optional(),
  tests: z.array(record).optional(),
  quality: z.string().optional(),
  platformChange: record.optional(),
  approval: z.object({ right: z.string() }).optional(),
  flows: z.array(record).optional(),
  blocks: z.array(z.string()).optional(),
};

const AssistantTurn = z
  .object({
    turnId: z.string(),
    status: z.enum(['completed', 'refused', 'unavailable', 'budget_exhausted']),
    reason: z.enum(unavailableReasons).optional().openapi({
      description:
        'Why the assistant is unavailable, only with `status: unavailable`: `not_published` (the builder service is not published), `no_model` (no usable model with tool support), `model_failed` (the model run failed; `turnId` is the task id), `empty_result` (the run gave no result; `turnId` is the task id)',
    }),
    message: z.string(),
    questions: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          options: z.array(z.string()),
          allowOther: z.boolean(),
        }),
      )
      .optional(),
    proposals: z.array(z.object(proposalShape)),
    rejected: z
      .array(z.object({ attempted: z.string(), reason: z.string(), code: z.string() }))
      .optional(),
    policy: record.optional(),
    improvedInstructions: z
      .object({ before: z.string(), after: z.string(), changes: z.array(z.string()) })
      .optional(),
    testCases: z
      .array(
        z.object({
          id: z.string(),
          input: z.string(),
          expected: z.string(),
          source: z.string().optional(),
        }),
      )
      .optional(),
    usage: z.object({
      tokens: z.number(),
      budgetLeftToday: z.number(),
      dailyBudget: z.number(),
    }),
  })
  .openapi('AssistantTurn');

const assistantTurnRoute = (path: string, target: string, intents: readonly string[]) =>
  createRoute({
    method: 'post',
    path,
    summary: `Ask the builder assistant about a ${target} draft; proposals are never applied to the draft. Needs manage-services; the turn runs as an audited task`,
    request: {
      params: z.object({ tenant, id: pathParam('id') }),
      body: body(turnBody.extend({ intent: z.enum(intents as [string, ...string[]]).optional() })),
    },
    responses: {
      200: {
        description:
          'The turn. With `stream: true` the body is text/event-stream with delta, paragraph, question, rejected and proposal events, then `done` carrying `{turn}`',
        content: {
          'application/json': { schema: AssistantTurn },
          'text/event-stream': { schema: z.string() },
        },
      },
      400: problem('Invalid body or intent'),
      ...signedIn,
      403: problem(
        'Not allowed for this tenant, missing right, or the draft belongs to another tenant',
      ),
      422: problem('The draft is not valid YAML'),
    },
  });

const CatalogProposal = z
  .object({
    id: z.string(),
    title: z.string().optional(),
    level: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    createdBy: z.literal('assistant'),
    forService: z.object({ id: z.string(), name: z.string() }),
    createdAt: z.string(),
    ask: z.string().optional(),
    detail: z.string().optional(),
    item: record.optional(),
    mapping: z.array(record).optional(),
    source: record.optional(),
    permissions: z.array(
      z.object({ type: z.string(), value: z.string(), note: z.string().optional() }),
    ),
    tests: z.array(
      z.object({ name: z.string(), passed: z.boolean(), reason: z.string().optional() }),
    ),
    quality: z.string().optional(),
    state: z.enum(['pending', 'sent_for_approval', 'approved', 'rejected']),
    platformChange: z
      .object({
        summary: z.string(),
        caseId: z.string(),
        status: z.enum(['sent', 'under_review', 'planned', 'rejected']),
        rejectionReason: z.string().optional(),
      })
      .optional(),
    decision: z
      .object({ by: z.string(), byName: z.string().optional(), at: z.string(), reason: z.string() })
      .optional(),
  })
  .openapi('CatalogProposal');

const ProposalDecision = z
  .object({
    proposal: CatalogProposal,
    changedBy: z.object({
      by: z.string(),
      byName: z.string().optional(),
      at: z.string(),
      reason: z.string(),
    }),
  })
  .openapi('ProposalDecision');

const OperatorProposal = CatalogProposal.extend({
  tenant: z.string(),
  tenantName: z.string(),
  title: z.string(),
  summary: z.string(),
  status: z.enum(['pending', 'approved', 'rejected']),
  caseId: z.string().optional(),
}).openapi('OperatorProposal');

const reasonBody = z.object({
  reason: z
    .string()
    .optional()
    .openapi({ description: 'Used instead of the change-reason header' }),
});

const proposalDecisionRoute = (op: string, summary: string) =>
  createRoute({
    method: 'post',
    path: `/tenants/{tenant}/proposals/{pid}/${op}`,
    summary,
    request: {
      params: z.object({ tenant, pid }),
      headers: changeReason,
      body: body(
        op === 'approve'
          ? z.object({
              connection: z
                .object({
                  host: z.string().optional(),
                  port: z.number().int().optional(),
                  database: z.string().optional(),
                  user: z.string(),
                  password: z.string(),
                  tls: z.boolean().optional(),
                })
                .optional()
                .openapi({ description: 'Level 2: how the platform logs in to the database' }),
              source: record.optional().openapi({
                description: 'Level 2: table and fields, when the proposal lacks them',
              }),
            })
          : z.object({}),
        false,
      ),
    },
    responses: {
      200: audited(ProposalDecision, 'Decided'),
      400: problem('Missing or short reason'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such tenant for you, or no such proposal'),
      409: problem('Already decided, a platform change, or database connectors are off'),
      422: problem('Level 2 or 3 approval could not connect or register the building block'),
    },
  });

const SkillPublisher = z.object({ type: z.enum(['own', 'digdir', 'shared']), name: z.string() });
const shareState = z.enum(['none', 'pending_digdir', 'shared', 'rejected']);

const SkillSummary = z
  .object({
    id: z.string(),
    owner: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.number().int().nullable(),
    draftRevision: z.number().int().nullable(),
    hasChanges: z.boolean(),
    status: z.enum(['draft', 'published']),
    share: shareState,
    sharedWith: z.number().int(),
    publisher: SkillPublisher,
    usedBy: z.number().int(),
    services: z.array(
      z.object({ service: z.string(), name: z.string(), version: z.number().int() }),
    ),
    readOnly: z.boolean(),
  })
  .openapi('SkillSummary');

const SkillVersion = z
  .object({
    version: z.number().int(),
    publishedAt: z.string(),
    by: z.string(),
    reason: z.string(),
    score: z.number().nullable(),
    passed: z.number().int().optional(),
    total: z.number().int().optional(),
  })
  .openapi('SkillVersion');

const SkillTestRun = z
  .object({
    id: z.number().int(),
    skill: z.string(),
    draftRevision: z.number().int(),
    startedAt: z.string(),
    endedAt: z.string(),
    by: z.string(),
    model: z.string(),
    judge: z.string().nullable(),
    judgePrompt: z.string().optional().openapi({
      description:
        'The criteria judge prompt and its version, such as skill-criteria@2. A run judged with an earlier prompt no longer counts for the draft.',
    }),
    passed: z.number().int(),
    total: z.number().int(),
    passRate: z.number(),
    threshold: z.number(),
    costNok: z.number(),
    cases: z.array(
      z.object({
        index: z.number().int(),
        input: z.string(),
        expected: z.union([z.string(), record]),
        type: z.enum(['criteria', 'fields', 'must_reject']),
        context: z.string().optional(),
        dataset: z.string().optional(),
        passed: z.boolean(),
        answer: z.string(),
        fields: record.optional(),
        score: z.number().nullable(),
        reason: z.string().optional(),
        task: z.string().optional(),
        costNok: z.number(),
      }),
    ),
  })
  .openapi('SkillTestRun');

const SkillRequirement = z
  .object({
    id: z.enum(['tested-on-draft', 'pass-rate', 'must-reject', 'published-tools']),
    label: z.string(),
    met: z.boolean(),
    detail: z.string().optional(),
    reason: z.enum(['no_cases', 'not_run', 'stale']).optional(),
    passedCases: z.number().int().optional(),
    total: z.number().int().optional(),
    threshold: z.number().optional(),
    unpublishedTools: z.array(z.string()).optional(),
  })
  .openapi('SkillRequirement');

const SkillShare = z
  .object({
    id: z.string().openapi({ description: '<tenant>-<skill>' }),
    tenant: z.string(),
    skill: z.string(),
    version: z.number().int(),
    state: shareState,
    by: z.string(),
    at: z.string(),
    reason: z.string(),
    decision: z
      .object({
        approved: z.boolean(),
        by: z.string(),
        byName: z.string().optional(),
        at: z.string(),
        reason: z.string(),
      })
      .optional(),
  })
  .openapi('SkillShare');

const SkillDetail = SkillSummary.extend({
  draft: z
    .object({
      revision: z.number().int(),
      definition: record,
      by: z.string(),
      at: z.string(),
      reason: z.string(),
      problems: z.array(fieldError),
      copiedFrom: z
        .object({ owner: z.string(), id: z.string(), version: z.number().int() })
        .optional(),
    })
    .nullable(),
  published: record.nullable().openapi({ description: 'The latest published Skill definition' }),
  versions: z.array(SkillVersion),
  lastTestRun: SkillTestRun.nullable(),
  stale: z.boolean(),
  threshold: z.number(),
  requirements: z.array(SkillRequirement),
  shareRequest: SkillShare.nullable(),
  attachmentSizes: z.record(z.string(), z.number()),
}).openapi('SkillDetail');

const SkillFix = z
  .object({
    id: z.string(),
    fixId: z.string(),
    skill: z.string(),
    draftRevision: z.number().int(),
    before: z.string(),
    after: z.string(),
    reasons: z.array(z.string()),
    status: z.enum(['proposed', 'applied']),
  })
  .openapi('SkillFix');

const ownerQuery = z.object({
  owner: z
    .string()
    .optional()
    .openapi({ description: 'The tenant that owns a shared skill; defaults to the caller tenant' }),
});

const ifMatchHeader = z.object({
  'if-match': z
    .string()
    .optional()
    .openapi({ description: 'The draft revision you edited; a newer draft gives 409' }),
});

const fileUpload = {
  required: true,
  content: {
    'multipart/form-data': { schema: z.object({ file: z.string().openapi({ format: 'binary' }) }) },
    'application/json': {
      schema: z.object({
        name: z.string().optional(),
        fileName: z.string().optional(),
        contentBase64: z.string(),
      }),
    },
    'application/octet-stream': {
      schema: z.string().openapi({ format: 'binary', description: 'Name in the `name` query' }),
    },
  },
};

const PlaygroundQuota = z.object({ usedPercent: z.number(), monthlyTokens: z.number() });
const playgroundPolicy = z.object({
  block: z.string(),
  rule: z.string(),
  ownedBy: z.string(),
  link: z.string(),
});
const blockStatus = z.enum(['allowed', 'requires_approval', 'not_allowed']);
const playgroundOutput = z.enum(['text', 'fields']);
const PlaygroundStrategy = z
  .object({
    id: z.string(),
    version: z.number().int(),
    title: UiText,
    takesInstructions: z
      .boolean()
      .describe(
        'Whether the strategy has one instructions field that setup.instructions can replace in a run',
      ),
    flow: z
      .object({ ref: z.string(), id: z.string(), version: z.number().int(), title: UiText })
      .optional()
      .describe('The step flow a step-flow strategy runs; title is its recipe title, or its name'),
  })
  .openapi('PlaygroundStrategy');

const PlaygroundOptions = z
  .object({
    services: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        chat: z.boolean(),
        exampleQuestions: z.array(z.string()),
        versions: z.array(
          z.object({
            version: z.number().int(),
            draft: z.boolean(),
            inUse: z.boolean().describe('True for the version prod runs'),
            environments: z
              .array(z.string())
              .optional()
              .describe('The service environments that run this version'),
            setup: z.object({
              model: z.string(),
              datasets: z.array(z.string()),
              skills: z.array(z.string()),
              blocks: z.array(z.string()),
              output: playgroundOutput,
            }),
            strategy: PlaygroundStrategy.optional().describe("The version's spec.strategy"),
            variants: z
              .array(
                z.object({
                  id: z.string(),
                  title: z.string().optional(),
                  model: z.string().optional(),
                  strategy: PlaygroundStrategy.optional().describe(
                    'Only when the variant has its own strategy',
                  ),
                }),
              )
              .optional(),
            inputFields: z.array(InputField).optional(),
          }),
        ),
        latestVersion: z.number().int(),
      }),
    ),
    models: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        dataLocation: residency,
        status: blockStatus,
        policy: playgroundPolicy.optional(),
        candidate: z.literal(true).optional(),
        price: z
          .object({ inputPerThousand: z.number(), outputPerThousand: z.number() })
          .nullable()
          .describe('Kroner per 1,000 tokens, as GET /models gives it, or null without a price'),
      }),
    ),
    datasets: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        dataLocation: residency,
        status: blockStatus,
      }),
    ),
    skills: z.array(
      z.object({ id: z.string(), name: z.string(), version: z.number().int(), ref: z.string() }),
    ),
    blocks: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.literal('guardrail'),
        status: blockStatus,
      }),
    ),
    testSets: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        cases: z.number().int(),
        service: z.string().optional(),
      }),
    ),
    outputs: z.array(playgroundOutput),
    quota: PlaygroundQuota,
  })
  .openapi('PlaygroundOptions');

const PlaygroundResult = z
  .object({
    text: z.string().optional(),
    fields: record.optional(),
    table: z.unknown().optional(),
    csv: z.string().optional(),
    noAnswer: z.literal(true).optional(),
    sources: z.array(
      z.object({
        chunkId: z.string(),
        title: z.string().optional(),
        url: z
          .string()
          .optional()
          .describe('Present only for an http or https link people can open.'),
        text: z.string().optional(),
        headers: z.array(z.string()).optional(),
        page: z.number().int().optional(),
        pageEnd: z.number().int().optional(),
        fileUrl: z
          .string()
          .optional()
          .describe("The chunk's PDF as its document's record names it, for a link to `#page=N`."),
        elementId: z
          .string()
          .optional()
          .describe(
            'The id of the element of its web page the chunk starts in, for a link to `url#id`.',
          ),
        document: z.string().optional(),
        position: z.number().optional(),
        version: z.union([z.string(), z.number()]).optional(),
        publishedAt: z.string().optional(),
        publisher: z.string().optional(),
        documentType: z.string().optional(),
        score: z.number().optional(),
        kind: z
          .literal('lookup')
          .optional()
          .describe("`lookup` for a source from a tool's own data, as in `/v1`'s `Source`."),
        credit: z
          .object({ text: z.string(), licence: z.string().optional(), url: z.string().optional() })
          .optional()
          .describe('On a `lookup`: whom the data is credited to and under which licence.'),
      }),
    ),
    citations: z.array(z.object({ index: z.number().int(), chunkId: z.string() })).optional(),
    markers: z
      .array(
        z.object({
          marker: z.string(),
          chunk_id: z.string(),
          document: z.string(),
          quote: z
            .object({
              type: z.literal('TextQuoteSelector'),
              exact: z.string(),
              prefix: z.string(),
              suffix: z.string(),
            })
            .optional()
            .describe('The words the marker rests on in its excerpt, when the model cited them.'),
        }),
      )
      .optional()
      .describe(
        'The excerpt each `[N]` in the answer cites, in marker order, as `/v1` gives them. Left out when the answer cites documents, where `[N]` names the N-th document, or cites no excerpt among the sources.',
      ),
    figures: z
      .array(AnswerFigure)
      .max(5)
      .optional()
      .describe(
        "The figures drawn from the tools' data, as `/v1` gives them; the answer refers to figure N as «(figur N)». Left out when there are none (ADR 0085).",
      ),
    plan: ResearchPlan.optional().describe(
      'The plan the run answered with instead of an answer, as `/v1` gives it (ADR 0089).',
    ),
    clarification: z.object({ question: z.string(), options: z.array(z.string()) }).optional(),
    byModel: z.array(
      z.object({
        model: z.string(),
        inputTokens: z.number(),
        outputTokens: z.number(),
        costNok: z.number(),
      }),
    ),
    steps: z.array(record).openapi({ description: 'Timeline steps, as in the task timeline' }),
    stats: z.object({
      iterations: z.number(),
      toolCalls: z.number(),
      chunksRead: z.number(),
      documents: z.number(),
      warnings: z.array(z.string()),
      inputTokens: z.number(),
      outputTokens: z.number(),
      cachedInputTokens: z.number().optional(),
      byModel: z.array(
        z.object({
          model: z.string(),
          inputTokens: z.number(),
          outputTokens: z.number(),
          calls: z.number(),
        }),
      ),
    }),
    searchNotes: z.array(z.object({ document: z.string(), reason: z.string() })),
    timeMs: z.number(),
    tokensIn: z.number(),
    tokensOut: z.number(),
    costNok: z.number(),
    dataLocation: residency.nullable(),
    runId: z.string(),
  })
  .openapi('PlaygroundResult');

const PlaygroundUnavailable = z
  .object({
    type: z.literal('urn:genai:problem:playground-unavailable'),
    status: z.literal(502),
    title: z.string(),
    setup: z.enum(['setup', 'compareWith']),
    code: z.string(),
    step: z.string().optional(),
    detail: z.string().optional(),
    runId: z.string().optional(),
  })
  .openapi('PlaygroundUnavailable');

const playgroundErrors = {
  400: problem('Invalid request, or the input does not fit the input fields (code invalid_input)'),
  ...signedIn,
  403: problem(
    'Needs manage-services or manage-datasets, or a block in the setup is refused by policy (with `setup` and `policy`)',
  ),
  404: problem('The tenant is not reachable for the caller'),
  409: problem('The playground is turned off for the tenant'),
  413: problem('The file is too large'),
  422: problem(
    'Invalid setup or file, a dataset the tenant may not use, or instructions for a strategy without one instructions field; urn:genai:problem:definition-outdated when a published version no longer fits the platform (with `service`, `version` and `latestVersion`)',
  ),
  429: problem('The monthly token quota is used up (with `quota`)'),
};

const DriftItem = z.object({
  kind: z.enum(definitionKinds),
  tenant: z.string(),
  id: z.string(),
  file: z.string().optional(),
  state: z.enum(['in-sync', 'drifted', 'not-published', 'missing-from-git']),
  published: z
    .object({ version: z.number().int(), by: z.string(), at: z.string(), reason: z.string() })
    .optional(),
  differences: z.array(z.string()).optional(),
});

const DatasetDriftItem = z.object({
  id: z.string(),
  state: z.enum(['in-sync', 'drifted', 'removed']),
  published: z
    .object({ version: z.number().int(), by: z.string(), at: z.string(), reason: z.string() })
    .optional(),
  differences: z
    .array(z.object({ field: z.string(), git: z.unknown(), live: z.unknown() }))
    .optional(),
});

export const serviceRoutes: RouteConfig[] = withContentReasons([
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services',
    summary:
      "The tenant's services with status, channels and runs this week, archived included. Any member",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(ServiceSummary) }), 'Services'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/service-drafts',
    summary:
      "The tenant's saved service drafts, newest first, including drafts of services that were never published. Any member",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(ServiceDraftSummary) }), 'Service drafts'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/draft',
    summary:
      "The service's saved draft, or null when it has none. With rebase=clean a draft built on an older published version is rebased on read when that has no conflicts (audited, needs manage-services); otherwise the conflicts are returned for the person to choose. Needs manage-services, else 403",
    request: {
      params: z.object({ tenant, id: service }),
      query: z.object({
        rebase: z
          .enum(['clean'])
          .optional()
          .openapi({ description: 'Rebase a behind draft onto the latest version on read' }),
      }),
      headers: optionalReason('Utkast oppdatert med publiserte endringer'),
    },
    responses: {
      200: json(
        z.union([OpenedDraft, ServiceDraft]).nullable(),
        'The draft or null; with rebase=clean the opened draft',
      ),
      ...tenantErrors,
      409: problem('The draft was changed by someone else while it was rebased'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/services/{id}/draft',
    summary:
      'Save the service draft; send the revision you edited to guard against lost updates. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: optionalReason('Utkast lagret'),
      body: body(
        z.object({
          definition: record,
          files: files.optional(),
          baseVersion: z
            .number()
            .int()
            .optional()
            .openapi({ description: 'The published version the draft started from' }),
          revision: z.number().int().optional(),
          reason: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: audited(ServiceDraft, 'Saved'),
      400: problem('Missing definition or invalid baseVersion'),
      ...tenantErrors,
      409: problem('The draft was changed by someone else'),
      422: problem(
        'An internal service from someone who is not an operator, or a new ref to an archived block',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/draft/checks',
    summary:
      "Run the checks a publish runs on the service's saved draft, without publishing it (manage-services, else 403; not audited)",
    description:
      'The same checks as publishing the draft: the definition schema, an archived service, the platform modules (building block policy, risk confirmation, models and the rest), step flows, datasets and the evaluation gates against test runs already recorded. on_publish hooks are not run, so `ready` cannot promise they let the publish through. No model is called and nothing is stored.',
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(
        z.object({
          service: z.string(),
          revision: z.number().int().describe('The draft revision checked'),
          ready: z.boolean().describe('True when publishing the draft now would pass the checks'),
          problems: z.array(z.object({ path: z.string(), message: z.string() })),
          hooksSkipped: z
            .literal(true)
            .optional()
            .describe(
              'Present when the organisation has enabled on_publish hooks: they are not run here and can still refuse the publish',
            ),
        }),
        'The checks',
      ),
      ...tenantErrors,
      404: problem('No draft, or the tenant is not reachable'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/draft/rebase',
    summary:
      'Merge newer published changes into the draft; conflicts are listed and the draft keeps its value. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: optionalReason('Utkast oppdatert med publiserte endringer'),
      body: body(
        z.object({
          revision: z.number().int().optional(),
          onlyIfClean: z
            .boolean()
            .optional()
            .openapi({ description: 'Change nothing when there are conflicts' }),
          reason: z.string().optional(),
        }),
        false,
      ),
    },
    responses: {
      200: audited(
        z.object({ draft: ServiceDraft, conflicts: z.array(DraftConflict), applied: z.boolean() }),
        'Rebased',
      ),
      400: problem('Refused'),
      ...tenantErrors,
      404: problem('No draft, or the tenant is not reachable'),
      409: problem('The draft was changed by someone else'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/services/{id}/draft',
    summary: 'Discard the service draft. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: optionalReason('Utkast slettet'),
      body: body(
        z.object({ revision: z.number().int().optional(), reason: z.string().optional() }),
        false,
      ),
    },
    responses: {
      200: audited(z.object({ revision: z.number().int(), deleted: z.literal(true) }), 'Deleted'),
      400: problem('Refused'),
      ...tenantErrors,
      404: problem('No draft, or the tenant is not reachable'),
      409: problem('The draft was changed by someone else'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/test-sets',
    summary: "The service's test sets with case counts per split. Needs manage-services",
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(z.object({ data: z.array(TestSetSummary) }), 'Test sets'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/eval-runs',
    summary:
      'Start an evaluation of the published service, a version, or the draft against a test set; runs in the background. Needs manage-services',
    request: {
      params: z.object({ tenant, id: service }),
      body: body(
        z.object({
          testSet: z.string(),
          version: z
            .union([z.literal('draft'), z.number().int()])
            .optional()
            .openapi({ description: 'Defaults to the version the environment runs' }),
          environment: z.string().optional().openapi({
            description: 'Without a version: the environment whose version to run; prod by default',
          }),
          split: z.enum(['locked', 'open']).optional(),
          cases: z
            .array(z.string())
            .min(1)
            .optional()
            .openapi({ description: 'Run only these cases of the test set, by id' }),
          definition: record.optional().openapi({
            description: 'With version draft: run this definition instead of the saved draft',
          }),
          files: files.optional(),
          trace: z.boolean().optional().openapi({
            description:
              "Send each case's trace to the tenant's trace connection that covers the service, as one experiment. Holdout cases are never sent. The connection's Langfuse judges in use score only a run that is sent",
          }),
          repeats: z.number().int().min(1).max(20).optional().openapi({
            description:
              'How many times each case is answered, 1 by default. A compare reads the mean of each case',
          }),
          engineSwitch: z.string().optional().openapi({
            description:
              "An engine switch that is ready, as <dataset>:<number>: the run reads the switch's generation of that dataset instead of the active one, and records candidate:<dataset>@<generation> as its provenance data, so it feeds no publishing gate. Needs manage-datasets in the organisation that owns the dataset",
            example: 'digdir/kudos:3',
          }),
        }),
      ),
    },
    responses: {
      202: json(z.object({ id: z.string() }), 'Started'),
      400: problem(
        'Missing test set, invalid split or repeats, or a case the test set does not have',
      ),
      ...tenantErrors,
      404: problem('No such test set, version or engine switch'),
      409: problem(
        "The engine switch is not ready, the test set has no cases, or the run is sent but no connection covers the service, the service's residency does not allow the connection's, a Langfuse judge taken in use is refused or gone, or the connection's project has active judges genki does not read",
      ),
      422: problem('The draft or version cannot run'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/eval-runs/sending',
    summary:
      'Where a run would be sent and which Langfuse judges would score it, before it starts. Needs manage-services',
    request: {
      params: z.object({ tenant, id: service }),
      query: z.object({
        version: z
          .string()
          .optional()
          .openapi({ description: 'draft, or a version number; defaults to the published one' }),
        testSet: z.string().openapi({
          description: 'The test set the run is of: the judges that reach it depend on its dataset',
        }),
      }),
    },
    responses: {
      200: json(RunSending, 'What the run would send'),
      ...tenantErrors,
      404: problem('No such version, or no such test set in the service'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/eval-runs',
    summary: "The service's evaluation runs without case results. Needs manage-services",
    request: { params: z.object({ tenant, id: service }) },
    responses: { 200: json(z.object({ data: z.array(EvalRunSummary) }), 'Runs'), ...tenantErrors },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/eval-runs/{runId}/cancel',
    summary:
      'Cancel a running test run: no further case starts, finished cases are kept and the run ends as cancelled. The person who started it needs use-services, anyone else manage-services; audited, and a cancelled run answers 200 again without a new entry',
    request: {
      params: z.object({
        tenant,
        id: service,
        runId: z.string().openapi({ param: { name: 'runId', in: 'path' } }),
      }),
      headers: changeReason,
      body: body(z.object({}).describe('Empty'), false),
    },
    responses: {
      200: audited(z.object({ id: z.string(), status: z.literal('cancelled') }), 'Cancelled'),
      202: audited(
        z.object({ id: z.string(), status: z.literal('cancelling') }),
        'Asked to stop; the instance running it ends it as cancelled before its next case',
      ),
      400: problem('Missing reason'),
      ...tenantErrors,
      404: problem('No such test run for this service'),
      409: problem('urn:genai:problem:run-finished: the run has already ended'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/eval-runs/compare',
    summary:
      'Two test runs of the service on the same test set, case by case: each verdict and whether the candidate did better or worse. Needs manage-services',
    request: {
      params: z.object({ tenant, id: service }),
      query: z.object({
        candidate: z.string().openapi({ description: 'The run to judge, by id' }),
        baseline: z.string().optional().openapi({
          description:
            'The run to compare with, by id, or published (the default): the newest completed run of the whole test set by the version the prod environment runs',
        }),
        change: z
          .enum(caseChanges)
          .optional()
          .openapi({ description: 'Only cases with this change' }),
        limit: z
          .string()
          .optional()
          .openapi({ description: 'Cases per page, 1 to 200, default 50' }),
        offset: z
          .string()
          .optional()
          .openapi({ description: 'Cases to skip, 0 to 100000, default 0' }),
      }),
    },
    responses: {
      200: json(EvalComparison, 'Comparison'),
      400: problem(
        'Missing candidate, an invalid change, limit or offset (eval-compare-invalid), or runs of different test sets (eval-runs-not-comparable)',
      ),
      ...tenantErrors,
      404: problem(
        'No such run of this service, or no completed run of the published version on the test set',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/improvements',
    summary:
      'Ask the optimiser for better instructions, scored on a test set; runs in the background. Needs manage-services',
    request: {
      params: z.object({ tenant, id: service }),
      body: body(
        z.object({ testSet: z.string().optional(), language: z.string().optional() }),
        false,
      ),
    },
    responses: {
      202: json(z.object({ id: z.string() }), 'Started'),
      400: problem('Invalid request'),
      ...tenantErrors,
      404: problem('No published service or test set'),
      409: problem('Cannot start now'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/improvements',
    summary: 'Improvement proposals for the service. Needs manage-services',
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(z.object({ data: z.array(Improvement) }), 'Proposals'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/improvements/{pid}/decision',
    summary:
      'Approve (writes the new instructions into the draft) or reject an improvement. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, pid }),
      headers: optionalReason('Forbedringsforslag godkjent / avvist'),
      body: body(z.object({ approve: z.boolean(), reason: z.string().optional() })),
    },
    responses: {
      200: audited(Improvement, 'Decided'),
      400: problem('approve is not true or false'),
      ...tenantErrors,
      404: problem('No such improvement for this service'),
      409: problem('Already decided, or the draft instructions changed since'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/lifecycle',
    summary: 'Whether the service is active, paused or archived. Needs use-services',
    request: { params: z.object({ tenant, id: service }) },
    responses: { 200: json(Lifecycle, 'State'), ...tenantErrors, 404: problem('No such service') },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/services/{id}/lifecycle',
    summary:
      'Pause, archive or reactivate the service; paused and archived services refuse runs. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(z.object({ state: z.enum(['active', 'paused', 'archived']) })),
    },
    responses: {
      200: audited(Lifecycle, 'State'),
      400: problem('Missing reason or invalid state'),
      ...tenantErrors,
      404: problem('No such service'),
      409: problem(
        'urn:genai:problem:service-outdated: activating a paused or archived service checks its latest version against the catalog as publishing does, and it no longer validates, for example because a model it names was deleted while it was archived. errors names what is missing; pause it, publish a fixed version, then activate it',
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/services/{id}',
    summary:
      'Delete an archived service for good: its definition, every version, its draft, its environments, the step flows of the organisation that nothing else still stored runs, and the hosted Client genki made for its address, whose hostnames are released. Runs, conversations and documents stay and follow normal retention (ADR 0011). The id can be used again. Needs manage-services; audited',
    request: { params: z.object({ tenant, id: service }), headers: changeReason },
    responses: {
      200: audited(
        z.object({
          id: z.string(),
          deleted: z.literal(true),
          versions: z.number().int(),
          stepFlows: z.array(z.string()),
          address: z.object({ client: z.string(), hostnames: z.array(z.string()) }).optional(),
        }),
        'Deleted',
      ),
      400: problem('Missing reason, or the address genki made could not be removed'),
      ...tenantErrors,
      404: problem('No such service'),
      409: {
        description:
          'urn:genai:problem:service-not-archived: only an archived service can be deleted. urn:genai:problem:service-in-use: a frontend someone made, a live API key or another service that is not archived still uses it; errors name them, with path frontends, apiKeys or services and the id of each one in this organisation',
        content: {
          'application/problem+json': {
            schema: z.object({
              type: z.enum([
                'urn:genai:problem:service-not-archived',
                'urn:genai:problem:service-in-use',
              ]),
              title: z.string(),
              status: z.literal(409),
              errors: z.array(
                z.object({ path: z.string(), message: z.string(), id: z.string().optional() }),
              ),
            }),
          },
        },
      },
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/step-flows/{id}',
    summary:
      "Archive one of the organisation's own step flows: Stegflyter and Byggeklosser stop listing it, its versions stay so runs and history keep working, and publishing it again lists it again. Refused while the latest version, or a version an environment is pinned to, of any service that is not archived runs it, directly or as a subflow, internal services included. Needs manage-services; audited",
    request: {
      params: z.object({ tenant, id: z.string().openapi({ param: { name: 'id', in: 'path' } }) }),
      headers: changeReason,
    },
    responses: {
      200: audited(
        z.object({ id: z.string(), archived: z.literal(true), version: z.number().int() }),
        'Archived',
      ),
      400: problem('Missing reason'),
      ...tenantErrors,
      404: problem('No such step flow in the organisation, or it is already archived'),
      409: {
        description:
          "urn:genai:problem:step-flow-in-use: services still run the step flow. usedBy names those in the caller's own organisation it may see; otherOrganisations counts services elsewhere and internalServices the internal ones it may not see",
        content: {
          'application/problem+json': {
            schema: z.object({
              type: z.literal('urn:genai:problem:step-flow-in-use'),
              title: z.string(),
              status: z.literal(409),
              errors: z.array(z.object({ path: z.string(), message: z.string() })),
              usedBy: z.array(z.object({ tenant: z.string(), service: z.string() })),
              otherOrganisations: z.number().int().optional(),
              internalServices: z.number().int().optional(),
            }),
          },
        },
      },
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/environments',
    summary:
      'The environments of the service and the version each one runs; prod alone, following every publish, until another is added. Needs use-services',
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(ServiceEnvironments, 'Environments'),
      ...tenantErrors,
      404: problem('No published service'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/environment-history',
    summary:
      'Changes to the environments of the service, newest first: added, removed, promoted, rolled back and described, with who and why. Needs use-services',
    request: {
      params: z.object({ tenant, id: service }),
      query: z.object({
        environment: z.string().optional().describe('Only changes to this environment'),
        limit: z.string().optional().describe('1 to 200, default 50'),
      }),
    },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              environment: z.string(),
              action: z
                .enum(['added', 'removed', 'promoted', 'rolled-back', 'described', 'changed'])
                .describe(
                  'changed: a version change saved before changes were recorded, so whether it was a promotion or a rollback is not known',
                ),
              version: z
                .number()
                .int()
                .nullable()
                .describe(
                  'The version the environment runs after it; null while it follows every publish, or once removed',
                ),
              previousVersion: z.number().int().nullable(),
              from: z.string().optional().describe('On a promotion: the environment it came from'),
              block: z
                .object({
                  publisher: z.string(),
                  id: z.string(),
                  version: z.number().int(),
                  previousVersion: z.number().int(),
                })
                .optional()
                .describe('When one design element changed: its edition after and before'),
              at: z.string(),
              by: z.string(),
              byName: z.string().optional().describe('When genki knows the name'),
              reason: z.string(),
            }),
          ),
          total: z.number().int().describe('Changes that match, before limit'),
        }),
        'History',
      ),
      400: problem('An environment that is not a name, or a limit outside 1 to 200'),
      ...tenantErrors,
      404: problem('No published service'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/environments',
    summary:
      'Add an environment that follows every publish; prod stays on the version it runs. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(
        z.object({
          name: z.string().describe('Lowercase name such as test'),
          description: z
            .string()
            .max(200)
            .optional()
            .describe('Who uses the environment, such as testerne i HR'),
        }),
      ),
    },
    responses: {
      201: audited(ServiceEnvironments, 'Added'),
      400: problem(
        'Missing reason, invalid name, prod, too many environments, or a description over 200 characters',
      ),
      ...tenantErrors,
      404: problem('No published service'),
      409: problem('The environment exists'),
    },
  }),
  createRoute({
    method: 'patch',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}',
    summary:
      'Set or clear the description of an environment, who uses it. Changes no version. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, environment }),
      headers: changeReason,
      body: body(
        z.object({
          description: z
            .string()
            .max(200)
            .nullable()
            .describe('Who uses the environment; null or empty clears it'),
        }),
      ),
    },
    responses: {
      200: audited(ServiceEnvironments, 'Described'),
      400: problem('Missing reason, or a description over 200 characters'),
      ...tenantErrors,
      404: problem('No such service or environment'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}',
    summary:
      'Remove an environment other than prod. Removing the last one lets prod follow publishes again, so prod must run the latest version first. Needs manage-services; audited',
    request: { params: z.object({ tenant, id: service, environment }), headers: changeReason },
    responses: {
      200: audited(ServiceEnvironments, 'Removed'),
      400: problem('Missing reason, or prod'),
      ...tenantErrors,
      404: problem('No such service or environment'),
      409: problem('prod does not run the latest version'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}/promote',
    summary:
      'Set the environment, usually prod, to the version another environment runs (test unless from says otherwise), without publishing. With version, refused unless the source still runs that version. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, environment }),
      headers: changeReason,
      body: body(
        z.object({ from: z.string().optional(), version: z.number().int().positive().optional() }),
      ),
    },
    responses: {
      200: audited(ServiceEnvironments, 'Promoted'),
      400: problem('Missing reason, or promoting an environment to itself'),
      ...tenantErrors,
      404: problem('No such service or environment'),
      409: problem('prod is the only environment, or the source no longer runs version'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/cost-cap',
    summary:
      "The service's cost cap in kroner per calendar month (UTC), or null, and what it has spent since the month began, priced like the usage page, for a member who may see usage. Needs use-services",
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(ServiceCostCap, 'The cap and the spend'),
      ...tenantErrors,
      404: problem('No such service'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/services/{id}/cost-cap',
    summary:
      'Set or remove the cost cap of a service. Once its spend this month reaches the cap, a new run of the published service answers 429 urn:genai:problem:service-cost-cap-reached and is audited as platform.service.cost-cap.refused, and a batch run stops; a run already going is not stopped, and quality runs, drafts and the playground are not capped. Needs manage-services and a change reason; audited as platform.service.cost-cap',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(
        z.object({
          krPerMonth: z
            .number()
            .positive()
            .max(1_000_000)
            .nullable()
            .describe('Kroner per month, rounded to øre; null removes the cap'),
        }),
      ),
    },
    responses: {
      200: audited(ServiceCostCap, 'Set'),
      400: problem('Missing reason, or a cap that is not a positive number up to 1000000'),
      ...tenantErrors,
      404: problem('No such service'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}/rollback',
    summary:
      'Set the environment to an earlier published version, or to the version it ran before its last change, without publishing. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, environment }),
      headers: changeReason,
      body: body(z.object({ version: z.number().int().positive().optional() })),
    },
    responses: {
      200: audited(ServiceEnvironments, 'Rolled back'),
      400: problem('Missing reason, no such version, or nothing to roll back to'),
      ...tenantErrors,
      404: problem('No such service or environment'),
      409: problem('prod is the only environment'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}/blocks/{publisher}/{blockId}',
    summary: `Put one edition of a design element into one environment: publishes a new version from the version the environment runs with only that pin moved, and points the environment at it. Environments that follow publishes keep what they run. Needs manage-services; audited. ${blockProblemTypes}`,
    request: {
      params: blockParams,
      headers: changeReason,
      body: body(
        z.object({
          version: z.number().int().positive().describe('The edition of the design element'),
          environmentVersion: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('Refused unless the environment still runs this version'),
        }),
      ),
    },
    responses: { 200: audited(EnvironmentBlockMoved, 'Moved'), ...blockErrors },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/environments/{environment}/blocks/{publisher}/{blockId}/rollback',
    summary:
      'Put back the edition of a design element prod, the edition in use, used before its last change through the call above, or a named edition, the same way; the test edition stays where it is. Needs manage-services; audited',
    request: {
      params: blockParams,
      headers: changeReason,
      body: body(
        z.object({
          version: z.number().int().positive().optional().describe('The edition to put back'),
          environmentVersion: z.number().int().positive().optional(),
        }),
        false,
      ),
    },
    responses: {
      200: audited(EnvironmentBlockMoved, 'Rolled back'),
      ...blockErrors,
      400: problem(
        'Missing reason, an environment other than prod, or a version that is not a positive whole number',
      ),
      409: problem(
        'Nothing to roll back to, the environment no longer uses the edition its last change put in, or as for the call above',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/risk-confirmations',
    summary: 'Who confirmed the risk class of the service, oldest first. Any member',
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(z.object({ data: z.array(RiskConfirmation) }), 'Confirmations'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/risk-confirmations',
    summary:
      'Confirm the risk class; a high-risk service needs two different people before it can be published. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(
        z.object({
          riskClass: z.enum(['limited', 'high']),
          reasons: z.array(z.string()).optional(),
        }),
      ),
    },
    responses: {
      201: audited(RiskConfirmation, 'Confirmed'),
      400: problem('riskClass is not limited or high'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/batch-runs/sources',
    summary:
      'Datasets the service may run over, with the select filters and their values; the ones the service uses come first. Any member',
    request: { params: z.object({ tenant, id: service }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              usedByService: z.boolean(),
              filters: z.array(
                z.object({
                  field: z.string(),
                  values: z.array(z.object({ value: z.string(), count: z.number().int() })),
                }),
              ),
            }),
          ),
        }),
        'Sources',
      ),
      ...tenantErrors,
      404: problem('No published service'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/batch-runs/estimate',
    summary:
      'Estimate tokens and cost of running the service over matching documents; a sample run measures it unless sample is false. Needs manage-services',
    request: {
      params: z.object({ tenant, id: service }),
      headers: optionalReason('Beregnet kostnad for kjøring over dokumenter'),
      body: body(
        z.object({
          dataset: z.string(),
          filters: z.record(z.string(), filterValue).optional(),
          documents: z.array(z.string()).optional(),
          leftOut: z
            .array(z.string().regex(/\S/))
            .optional()
            .describe(
              `Documents of the selection to leave out, with the limits of \`genai_left_out\` on a question: at most ${maxLeftOut} different ids, each 1 to ${maxLeftOutId} characters once trimmed.`,
            ),
          prompt: z.string().optional(),
          input: z.record(z.string(), inputValue).optional(),
          sample: z.boolean().optional(),
          reason: z.string().optional(),
        }),
      ),
    },
    responses: {
      201: json(BatchEstimate, 'Estimate; start a run with its id before it expires'),
      400: problem('Missing dataset or invalid filters, documents or input'),
      ...tenantErrors,
      404: problem('No published service or dataset'),
      409: problem('Cannot estimate now'),
      422: problem('Invalid filters for the dataset'),
      503: problem('The search engine is unavailable'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/batch-runs',
    summary:
      'Start a run over the documents of an estimate; above the approval limit it needs an approval. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(
        z.object({
          estimate: z.string(),
          maxCostNok: z.number().positive().optional(),
          maxTokens: z.number().positive().optional(),
          concurrency: z.number().positive().optional(),
          approval: z.string().optional(),
          name: z
            .string()
            .max(120)
            .optional()
            .describe('A name for the run, shown in the list, such as Spørsmål fra HR-postkassen'),
        }),
      ),
    },
    responses: {
      202: json(BatchRun, 'Started'),
      400: problem('Missing estimate or reason, or a name over 120 characters'),
      ...tenantErrors,
      404: problem('No such estimate'),
      409: problem('The estimate expired, the service changed, or approval is needed'),
      422: problem('Invalid limits'),
      503: problem('The search engine is unavailable'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/batch-runs',
    summary: 'Runs over documents for the service, with totals. Needs manage-services, else 403',
    request: { params: z.object({ tenant, id: service }) },
    responses: { 200: json(z.object({ data: z.array(BatchRun) }), 'Runs'), ...tenantErrors },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/batch-runs/{runId}',
    summary: 'One run with every item. Needs manage-services, else 403',
    request: { params: z.object({ tenant, id: service, runId }) },
    responses: {
      200: json(BatchRun.extend({ items: z.array(BatchItem) }), 'Run'),
      ...tenantErrors,
      404: problem('No such run'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/batch-runs/{runId}/export',
    summary:
      'Download the results as JSON or as semicolon-separated CSV with a BOM. Needs manage-services, else 403',
    request: {
      params: z.object({ tenant, id: service, runId }),
      query: z.object({ format: z.enum(['json', 'csv']).optional() }),
    },
    responses: {
      200: {
        description: 'The results as an attachment',
        content: {
          'application/json': { schema: BatchExport },
          'text/csv': { schema: z.string() },
        },
      },
      ...tenantErrors,
      404: problem('No such run'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/batch-runs/{runId}/cancel',
    summary: 'Stop a run; items already started finish. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, runId }),
      headers: changeReason,
      body: body(z.object({}), false),
    },
    responses: {
      202: json(z.object({ id: z.string(), cancelling: z.literal(true) }), 'Cancelling'),
      400: problem('Missing reason'),
      ...tenantErrors,
      404: problem('No such run'),
      409: problem('The run has ended'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{id}/batch-runs/{runId}/retry',
    summary: 'Run failed items again, or the listed item indexes. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: service, runId }),
      headers: changeReason,
      body: body(
        z.object({
          maxCostNok: z.number().positive().optional(),
          maxTokens: z.number().positive().optional(),
          items: z.array(z.number().int()).optional(),
        }),
        false,
      ),
    },
    responses: {
      202: json(BatchRun.extend({ retried: z.number().int() }), 'Retrying'),
      400: problem('Invalid request or missing reason'),
      ...tenantErrors,
      404: problem('No such run'),
      409: problem('The run is still going or nothing to retry'),
    },
  }),
  assistantTurnRoute('/tenants/{tenant}/services/{id}/assistant/turns', 'service', serviceIntents),
  assistantTurnRoute('/tenants/{tenant}/skills/{id}/assistant/turns', 'skill', [
    'chat',
    ...skillIntents,
  ]),
  assistantTurnRoute('/tenants/{tenant}/step-flows/{id}/assistant/turns', 'step flow', ['chat']),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/definitions/template',
    summary:
      'A valid starting Service definition with a model the tenant may use. Needs manage-services',
    request: {
      params: z.object({ tenant }),
      query: z.object({ kind: z.literal('Service').optional() }),
    },
    responses: {
      200: json(z.object({ definition: record }), 'Template'),
      400: problem('No template for this kind'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
      409: problem('No enabled model the tenant may use'),
      500: problem('The template is not valid'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/definitions/strategies',
    summary:
      'The strategies a service can use: way, default, texts in bokmål and English, steps, starting config and schema. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(StrategyCatalogueEntry) }), 'Strategies'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/definitions/tools',
    summary:
      'The tools the platform itself runs, from the same list the definition check accepts: ref, name and one line in bokmål and English, the strategies that can use each and what it needs. No connection tool. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(PlatformToolEntry) }), 'Platform tools'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/definitions/complete',
    summary:
      'Fill in what the platform derives for a Service definition: a missing residency as the wider of the model residency and EU/EEA, form field ids from labels, the starting strategy config, human approval for high risk, no required sources for a fields output, only the output parts of its kind, and a result field description from its name. Nothing is saved. Needs manage-services',
    request: { params: z.object({ tenant }), body: body(z.object({ definition: record })) },
    responses: {
      200: json(
        z.object({
          definition: record,
          applied: z.array(
            z.object({
              path: z.string(),
              rule: z.enum([
                'residency-from-model',
                'field-id-from-label',
                'strategy-starting-config',
                'human-approval-for-high-risk',
                'no-required-sources-for-fields',
                'output-for-kind',
                'field-description-from-name',
              ]),
            }),
          ),
        }),
        'The completed definition and the rules that changed it',
      ),
      400: problem('Missing definition, or not a Service'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/definitions/input-fields',
    summary:
      'The input form a definition would show, with options filled in. Needs manage-services',
    request: { params: z.object({ tenant }), body: body(z.object({ definition: z.unknown() })) },
    responses: {
      200: json(z.object({ fields: z.array(InputField), files: FileInput }), 'Fields'),
      400: problem('Missing definition'),
      ...tenantErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/definitions/test-run',
    summary:
      'Run an unpublished definition once with a question or form input. The definition is completed as by /definitions/complete first; nothing is saved. Needs manage-services; the run is a task',
    request: {
      params: z.object({ tenant }),
      body: body(
        z.object({
          definition: z.unknown(),
          files: files.optional(),
          query: z.string().optional(),
          input: record.optional(),
        }),
      ),
    },
    responses: {
      200: {
        ...json(
          z.object({
            ok: z.literal(true),
            task: z.string(),
            answer: z.string(),
            parts: z.array(part),
          }),
          'Answer',
        ),
        headers: taskHeader,
      },
      400: problem('Missing definition or query, or input that does not fit (code invalid_input)'),
      ...tenantErrors,
      422: problem('Invalid definition'),
      429: problem('The monthly token quota is used up'),
      502: problem('The run failed; `code`, `step` and `runId` say where'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/step-flows/blocks',
    summary:
      'Built-in step-flow blocks with their names in bokmål and English and JSON Schemas for input, params (with x-label) and output. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          blocks: z.array(
            z.object({
              ref: z.string(),
              name: z.string(),
              version: z.string(),
              description: z.string(),
              title: UiText,
              summary: UiText,
              input: record,
              params: record,
              output: record,
            }),
          ),
        }),
        'Blocks',
      ),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/step-flows/operations',
    summary:
      'The reviewed operations a call-operation step may use here: described or typed descriptors whose kind is in production, with their typed input and the models that offer the kind. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          environment: z.enum(['test', 'production']).optional(),
          data: z.array(
            z.object({
              id: z.string().openapi({ example: 'example/generate-image@1' }),
              operation: z.string().openapi({ example: 'generate-image' }),
              summary: z.string(),
              status: z.enum(['described', 'typed']),
              input: z.array(
                z.object({
                  name: z.string(),
                  type: z.enum(['text', 'number', 'boolean', 'choice', 'list', 'object']),
                  required: z.boolean(),
                  values: z.array(z.string()).optional(),
                }),
              ),
              media: z.array(z.string()).openapi({ example: ['image/png'] }),
              models: z.array(
                z.object({
                  id: z.string(),
                  name: z.string(),
                  residency: z.enum(['norway', 'eu', 'global']),
                  processorRecord: z.boolean(),
                }),
              ),
            }),
          ),
        }),
        'Operations',
      ),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
    },
  }),
  ...withOldRecipePath(
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/step-flows/techniques',
      summary:
        "The tenant's own step flows offered as techniques, then those Digdir shares, with plain settings as JSON Schema with x- metadata; with builtin=true also the built-in strategies as Digdir techniques. The list is under recipes, its old name. Any member",
      request: {
        params: z.object({ tenant }),
        query: z.object({
          builtin: z
            .enum(['true', 'false'])
            .optional()
            .openapi({ description: 'true adds the built-in strategies, read-only' }),
        }),
      },
      responses: {
        200: json(
          z.object({
            recipes: z.array(
              z.object({
                ref: z.string(),
                id: z.string(),
                version: z.number(),
                name: z.string().optional(),
                title: z.object({ nb: z.string(), en: z.string() }),
                summary: z.object({ nb: z.string(), en: z.string() }),
                origin: z.enum(['own', 'shared']),
                shared: z.boolean().optional(),
                from: z.literal('digdir').optional(),
                readOnly: z.literal(true).optional(),
                builtin: z
                  .object({ strategy: z.string(), version: z.number(), config: record })
                  .optional()
                  .openapi({
                    description:
                      'A built-in strategy: a service uses it as its strategy with this config',
                  }),
                purpose: z.string(),
                settings: record,
                steps: z.array(record),
                phases: z.array(StrategyPhase).openapi({
                  description: 'One phase per step; for a built-in strategy, the strategy phases',
                }),
              }),
            ),
          }),
          'Recipes',
        ),
        ...signedIn,
        404: problem('Not a member of this tenant'),
      },
    }),
    '/tenants/{tenant}/step-flows/recipes',
  ),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{id}/recipe-source',
    summary:
      "A published service's strategy as recipe steps, to save as the organisation's own recipe with POST /definitions: an agent-loop service becomes one agent step with its agent settings, a step-flow service its flow's steps and settings. Needs manage-services",
    request: {
      params: z.object({ tenant, id: z.string() }),
      query: z.object({
        version: z.string().optional().openapi({ description: 'Defaults to the latest' }),
        variant: z.string().optional().openapi({ description: 'Defaults to default' }),
      }),
    },
    responses: {
      200: json(
        z.object({
          service: z.object({ id: z.string(), version: z.number(), variant: z.string() }),
          strategy: z.object({ id: z.string(), version: z.number() }),
          steps: z.array(record),
          settings: record.optional(),
        }),
        'Recipe source',
      ),
      ...signedIn,
      403: problem('Needs manage-services'),
      404: problem('No such service, version or variant in the tenant'),
      422: problem('The strategy cannot be saved as a recipe'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/playground/options',
    summary:
      'What the playground can combine: services and versions, models, datasets, skills, guardrails, test sets and quota. Needs manage-services or manage-datasets',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(PlaygroundOptions, 'Options'),
      ...signedIn,
      403: problem('Needs manage-services or manage-datasets'),
      404: problem('The tenant is not reachable for the caller'),
      409: problem('The playground is turned off for the tenant'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/playground/runs',
    summary:
      'Run a setup, and optionally a second one to compare, on a text, file or form input; counts towards the monthly quota. Needs manage-services or manage-datasets; each run is a task',
    request: { params: z.object({ tenant }), body: body(documentedRunSchema) },
    responses: {
      200: json(
        PlaygroundResult.extend({ compare: PlaygroundResult.optional(), quota: PlaygroundQuota }),
        'Result',
      ),
      ...playgroundErrors,
      502: {
        content: { 'application/problem+json': { schema: PlaygroundUnavailable } },
        description: 'The model or a step failed; not counted',
      },
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/playground/runs/stream',
    summary:
      'As /playground/runs, streamed as server-sent events: started, step, remove, delta, retract, status, stats, result or failed per setup, then done with the quota',
    request: { params: z.object({ tenant }), body: body(documentedRunSchema) },
    responses: { 200: sse('Event stream'), ...playgroundErrors },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/proposals',
    summary:
      'Catalogue proposals the builder assistant stored for the tenant, newest first. Needs use-services',
    request: {
      params: z.object({ tenant }),
      query: z.object({
        level: z.enum(['2', '3', '4']).optional(),
        state: z.enum(['pending', 'sent_for_approval', 'approved', 'rejected']).optional(),
      }),
    },
    responses: {
      200: json(z.object({ data: z.array(CatalogProposal) }), 'Proposals'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such tenant for you'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/proposals/{pid}',
    summary: 'One catalogue proposal. Needs use-services',
    request: { params: z.object({ tenant, pid }) },
    responses: {
      200: json(CatalogProposal, 'Proposal'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such tenant for you, or no such proposal'),
    },
  }),
  proposalDecisionRoute(
    'approve',
    'Approve a proposal: level 2 connects the database, level 3 registers the building block. Needs manage-services plus the rights the level asks for; audited',
  ),
  proposalDecisionRoute('reject', 'Reject a proposal. Needs manage-services; audited'),
  proposalDecisionRoute(
    'send-for-approval',
    'Send a pending proposal to someone with the right to approve it. Needs use-services; audited',
  ),
  createRoute({
    method: 'get',
    path: '/operator/proposals',
    summary: 'Proposals from every tenant, with tenant names and queue status. Operators only',
    request: {
      query: z.object({
        level: z.enum(['2', '3', '4']).optional(),
        status: z
          .string()
          .optional()
          .openapi({ description: 'pending, approved or rejected, or a platform change status' }),
      }),
    },
    responses: {
      200: json(z.object({ data: z.array(OperatorProposal) }), 'Proposals'),
      ...operatorErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/proposals/{pid}/decision',
    summary: 'Plan or reject a platform change (level 4). Operators only; audited in the tenant',
    request: {
      params: z.object({ pid }),
      headers: changeReason,
      body: body(
        z.object({
          approve: z.boolean(),
          caseId: z.string().optional(),
        }),
      ),
    },
    responses: {
      200: audited(ProposalDecision, 'Decided'),
      400: problem('approve missing or short reason'),
      ...operatorErrors,
      404: problem('No such platform change'),
      409: problem('Already planned or rejected'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/proposals/{pid}/status',
    summary:
      'Move a platform change to under_review, planned or rejected. Operators only; audited in the tenant',
    request: {
      params: z.object({ pid }),
      headers: changeReason,
      body: body(z.object({ status: z.enum(['under_review', 'planned', 'rejected']) })),
    },
    responses: {
      200: audited(ProposalDecision, 'Moved'),
      400: problem('Invalid status or short reason'),
      ...operatorErrors,
      404: problem('No such platform change'),
      409: problem('Already planned or rejected'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills',
    summary: "The tenant's own skills and skills shared by other tenants. Any member",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(SkillSummary) }), 'Skills'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills',
    summary: 'Create a skill as a draft. Needs manage-services; audited',
    request: {
      params: z.object({ tenant }),
      headers: changeReason,
      body: body(
        z.object({
          id: z.string().optional().openapi({ description: 'Or metadata.id in the definition' }),
          name: z.string().optional(),
          definition: record.optional(),
          reason: z.string().optional(),
        }),
      ),
    },
    responses: {
      201: audited(SkillDetail, 'Created'),
      400: problem('An attachment outside skills/<id>/, named by spec.attachments.<i>.blob'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
      409: problem('The id is taken'),
      422: problem('Invalid id'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/import',
    summary: 'Import a skill package (zip) as a new draft. Needs manage-services; audited',
    request: {
      params: z.object({ tenant }),
      headers: changeReason,
      body: fileUpload,
    },
    responses: {
      201: audited(SkillDetail, 'Imported'),
      400: problem('No file'),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
      403: problem('Missing right'),
      409: problem('The id is taken'),
      422: problem('Invalid package'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}',
    summary:
      'A skill with its draft, versions, last test run, publish requirements and sharing. Any member',
    request: { params: z.object({ tenant, id: skill }), query: ownerQuery },
    responses: {
      200: json(SkillDetail, 'Skill'),
      ...signedIn,
      404: problem('No such skill visible to the tenant'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/skills/{id}',
    summary: 'Save the skill draft. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason.merge(ifMatchHeader),
      body: body(z.object({ definition: record, reason: z.string().optional() })),
    },
    responses: {
      200: audited(SkillDetail, 'Saved'),
      400: problem(
        'Missing definition, or an attachment outside skills/<id>/, named by spec.attachments.<i>.blob',
      ),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such own skill, or the tenant is not reachable for the caller'),
      409: problem('The draft was changed by someone else'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}/versions',
    summary: 'Published versions of a skill with their test scores. Any member',
    request: { params: z.object({ tenant, id: skill }), query: ownerQuery },
    responses: {
      200: json(z.object({ data: z.array(SkillVersion) }), 'Versions'),
      ...signedIn,
      404: problem('No such skill visible to the tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}/usage',
    summary:
      'Services that use the skill; for a shared skill only the caller tenant services. Any member',
    request: { params: z.object({ tenant, id: skill }), query: ownerQuery },
    responses: {
      200: json(
        z.object({
          latestVersion: z.number().int().nullable(),
          usedBy: z.array(
            z.object({
              tenant: z.string(),
              service: z.string(),
              name: z.string(),
              version: z.number().int(),
              updateAvailable: z.boolean(),
            }),
          ),
        }),
        'Usage',
      ),
      ...signedIn,
      404: problem('No such skill visible to the tenant'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}/test-runs',
    summary: 'Test runs of the skill draft, newest first. Any member',
    request: { params: z.object({ tenant, id: skill }) },
    responses: {
      200: json(z.object({ data: z.array(SkillTestRun) }), 'Runs'),
      ...signedIn,
      404: problem('No such own skill, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/test-runs',
    summary: 'Run the test set of the skill draft and judge the answers. Needs manage-services',
    request: {
      params: z.object({ tenant, id: skill }),
      body: body(z.object({ model: z.string().optional(), judge: z.string().optional() }), false),
    },
    responses: {
      200: json(SkillTestRun, 'Run'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such own skill or draft, or the tenant is not reachable for the caller'),
      422: problem('The test set cannot run'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/skills/{id}/testcases/{index}',
    summary: 'Remove a test case from the skill draft by index. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill, index: pathParam('index', '0') }),
      headers: changeReason.merge(ifMatchHeader),
    },
    responses: {
      200: audited(SkillDetail, 'Removed'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem(
        'No such skill, draft or test case, or the tenant is not reachable for the caller',
      ),
      409: problem('The draft was changed by someone else'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/fix',
    summary:
      'Ask the optimiser to rewrite the instructions from the failed cases of the last test run. Needs manage-services; audited',
    request: { params: z.object({ tenant, id: skill }) },
    responses: {
      201: audited(SkillFix, 'Proposed fix'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such skill or draft, or the tenant is not reachable for the caller'),
      409: problem('No failed cases, the optimiser is not published, or no model is available'),
      422: problem('The assistant did not answer or proposed no change'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/fix/{fixId}/apply',
    summary: 'Write a proposed fix into the skill draft. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill, fixId: pathParam('fixId') }),
      headers: changeReason,
    },
    responses: {
      200: audited(SkillDetail, 'Applied'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such skill, draft or fix, or the tenant is not reachable for the caller'),
      409: problem('The draft changed since the fix was proposed'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}/requirements',
    summary: 'What must hold before the skill draft can be published. Any member',
    request: { params: z.object({ tenant, id: skill }) },
    responses: {
      200: json(
        z.object({ threshold: z.number(), requirements: z.array(SkillRequirement) }),
        'Requirements',
      ),
      ...signedIn,
      404: problem('No such own skill, or the tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/publish',
    summary:
      'Publish the skill draft as the next version when every requirement is met. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason,
      body: body(reasonBody, false),
    },
    responses: {
      200: audited(
        z.object({
          ok: z.literal(true),
          version: z.number().int(),
          publishedAt: z.string(),
          task: z.string(),
          requirements: z.array(SkillRequirement),
        }),
        'Published',
      ),
      400: problem('Missing or short reason'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such skill or draft, or the tenant is not reachable for the caller'),
      409: problem('No changes to publish'),
      422: {
        description:
          'A problem: unmet requirements (with `ok: false` and `requirements`), or the definition is refused (with `errors`)',
        content: {
          'application/problem+json': {
            schema: z.object({
              type: z.string(),
              title: z.string(),
              status: z.number().int(),
              ok: z.literal(false).optional(),
              requirements: z.array(SkillRequirement).optional(),
              errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
            }),
          },
        },
      },
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/share',
    summary:
      'Ask Digdir to share the latest published version with every tenant; confirm it holds no personal data. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason,
      body: body(reasonBody.extend({ confirm: z.literal(true) })),
    },
    responses: {
      202: audited(SkillShare, 'Requested'),
      400: problem('Missing or short reason'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such own skill, or the tenant is not reachable for the caller'),
      409: problem('Already pending or shared'),
      422: problem('Not confirmed, or no published version'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/skills/{id}/share',
    summary: 'Withdraw a share request or stop sharing. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason,
    },
    responses: {
      200: audited(SkillShare, 'Withdrawn'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem(
        'No such skill or nothing shared, or the tenant is not reachable for the caller',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/copy',
    summary:
      'Copy a published version of an own or shared skill into a new draft, attachments included. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason,
      body: body(
        z.object({
          owner: z.string().optional(),
          version: z.number().int().optional(),
          id: z
            .string()
            .optional()
            .openapi({ description: 'The new id; defaults to the source id' }),
          reason: z.string().optional(),
        }),
        false,
      ),
    },
    responses: {
      201: audited(SkillDetail, 'Copied'),
      400: problem('The version names an attachment outside skills/<id>/'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such skill or version, or the tenant is not reachable for the caller'),
      409: problem('The id is taken'),
      422: problem('Invalid id'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skills/{id}/export',
    summary:
      'Download the skill as a zip package: the draft for own skills, otherwise the latest or given version. Any member',
    request: {
      params: z.object({ tenant, id: skill }),
      query: ownerQuery.extend({ version: z.string().optional() }),
    },
    responses: {
      200: {
        description: 'The package; with Accept: application/json as base64',
        content: {
          'application/zip': { schema: z.string().openapi({ format: 'binary' }) },
          'application/json': {
            schema: z.object({ fileName: z.string(), contentBase64: z.string() }),
          },
        },
      },
      ...signedIn,
      404: problem('No such skill visible to the tenant'),
      422: problem('The skill is not complete'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/skills/{id}/attachments',
    summary:
      'Upload an attachment for the skill; add it to the draft yourself. Needs manage-services; audited',
    request: {
      params: z.object({ tenant, id: skill }),
      headers: changeReason,
      body: fileUpload,
    },
    responses: {
      201: audited(
        z.object({ name: z.string(), blob: z.string(), size: z.number().int() }),
        'Stored',
      ),
      400: problem('No file'),
      ...signedIn,
      403: problem('Missing right'),
      404: problem('No such own skill, or the tenant is not reachable for the caller'),
      422: problem('No name, too large, or refused by the store'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/skill-tools',
    summary:
      'Tools a skill may name, from the tenant and platform tool connections, with versions. Any member',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({ id: z.string(), name: z.string(), versions: z.array(z.string()) }),
          ),
        }),
        'Tools',
      ),
      ...signedIn,
      404: problem('The tenant is not reachable for the caller'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/skills/shares',
    summary: 'Skill share requests from every tenant, with the content to review. Operators only',
    request: { query: z.object({ state: shareState.optional() }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            SkillShare.extend({
              byName: z.string().optional(),
              tenantName: z.string(),
              skillName: z.string(),
              detail: z.object({
                description: z.string(),
                instructions: z.string(),
                tools: z.array(z.string()),
                test: z.object({
                  score: z.number().nullable(),
                  passed: z.number().int().optional(),
                  total: z.number().int().optional(),
                  threshold: z.number(),
                }),
                previous: z
                  .object({ version: z.number().int(), instructions: z.string() })
                  .optional(),
              }),
            }),
          ),
        }),
        'Requests',
      ),
      ...operatorErrors,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/skills/shares/{id}/decision',
    summary: 'Approve or reject a skill share request. Operators only; audited',
    request: {
      params: z.object({ id: pathParam('id', '991825827-klart-sprak') }),
      headers: changeReason,
      body: body(reasonBody.extend({ approve: z.boolean() })),
    },
    responses: {
      200: audited(SkillShare, 'Decided'),
      400: problem('approve missing or short reason'),
      ...operatorErrors,
      404: problem('No pending request'),
      409: problem('Refused'),
    },
  }),
  ...withOldRecipePath(
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/step-flows/techniques/{id}/versions/{version}',
      summary:
        'One version of a technique the tenant owns or that is or was shared with it, for a variant pinned to that version, under recipe, its old name. Any member',
      request: {
        params: z.object({ tenant, id: pathParam('id'), version: pathParam('version', '1') }),
      },
      responses: {
        200: json(
          z.object({
            recipe: z.object({
              ref: z.string(),
              id: z.string(),
              version: z.number(),
              origin: z.enum(['own', 'shared']),
              title: record,
              summary: record,
              purpose: z.string(),
              settings: record,
              steps: z.array(record),
              phases: z.array(StrategyPhase).openapi({
                description: 'One phase per step; for a built-in strategy, the strategy phases',
              }),
            }),
          }),
          'Recipe',
        ),
        ...signedIn,
        404: problem('No such technique version for this tenant'),
      },
    }),
    '/tenants/{tenant}/step-flows/recipes/{id}/versions/{version}',
  ),
  ...withOldRecipePath(
    createRoute({
      method: 'get',
      path: '/operator/techniques/shares',
      summary:
        "Digdir's techniques and whether each is shared with every organisation. Operators only",
      responses: {
        200: json(
          z.object({
            data: z.array(
              z.object({
                flow: z.string(),
                version: z.number(),
                title: record,
                shared: z.boolean(),
              }),
            ),
          }),
          'Recipes',
        ),
        ...operatorErrors,
      },
    }),
    '/operator/recipes/shares',
  ),
  ...(['put', 'delete'] as const).flatMap((method) =>
    withOldRecipePath(
      createRoute({
        method,
        path: '/operator/techniques/shares/{flow}',
        summary:
          method === 'put'
            ? "Share one of Digdir's techniques with every organisation. Operators only; audited"
            : 'Stop sharing a technique; services already published keep their pinned version. Operators only; audited',
        request: {
          params: z.object({ flow: pathParam('flow', 'ordered-sources-answer') }),
          headers: changeReason,
        },
        responses: {
          200: audited(z.object({ flow: z.string(), shared: z.boolean() }), 'Changed'),
          400: problem('Missing or short change reason'),
          ...operatorErrors,
          404: problem('No published technique with this id'),
        },
      }),
      '/operator/recipes/shares/{flow}',
    ),
  ),
  createRoute({
    method: 'get',
    path: '/shared-services',
    summary: 'Services shared with every tenant, with their public names. Any signed-in caller',
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              tenant: z.string(),
              id: z.string(),
              name: z.string(),
              purpose: z.string(),
              version: z.number().int().nullable(),
              riskClass: z.string().nullable(),
              residency: z
                .string()
                .nullable()
                .describe('The widest place the service allows, spec.model.residency'),
              dataLocation: residency
                .nullable()
                .describe(
                  "Where the service processes data: the widest place of the models, datasets, reranker and agents it uses, and of the trace sink when it receives content, from the platform's catalogue. null when one of them is not in it",
                ),
              model: z.string().nullable(),
              exposure: z.array(z.string()),
              storage: z
                .object({ keepsText: z.boolean(), logDays: z.number().int() })
                .optional()
                .describe(
                  "Whether questions and answers are kept, and for how many days, under the owner's retention",
                ),
              languages: z
                .object({ in: z.array(z.string()), out: z.string() })
                .optional()
                .describe(
                  'The languages it takes questions in, and the language it answers in: same, nb or nn',
                ),
              estimatedCostPerThousandRuns: z
                .object({ microNok: z.number().int(), basis: z.string() })
                .optional()
                .describe(
                  "What a thousand runs cost at the model's price, from the owner's completed runs of the last 30 days, rounded to two significant digits; absent with fewer than 20 priced runs",
                ),
              variants: z.array(
                z.object({ id: z.string(), publicName: z.string(), aliases: z.array(z.string()) }),
              ),
            }),
          ),
        }),
        'Shared services',
      ),
      ...signedIn,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/shared-services',
    summary: 'Every non-archived service with who it is shared with. Operators only',
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              tenant: z.string(),
              id: z.string(),
              name: z.string(),
              version: z.number().int(),
              availableTo: z.union([z.literal('*'), z.array(z.string())]).nullable(),
              publicNames: z.array(z.string()),
            }),
          ),
        }),
        'Services',
      ),
      ...operatorErrors,
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/shared-services/{tenant}/{id}',
    summary:
      'Share a service with every tenant ("*"), listed org numbers, or nobody (null); publishes a new version. Operators only; audited',
    request: {
      params: z.object({ tenant, id: service }),
      headers: changeReason,
      body: body(
        z.object({
          availableTo: z
            .union([z.literal('*'), z.array(z.string().regex(/^\d{9}$/)).min(1)])
            .nullable(),
        }),
      ),
    },
    responses: {
      200: audited(
        z.object({
          version: z.number().int(),
          availableTo: z.union([z.literal('*'), z.array(z.string())]).nullable(),
        }),
        'Shared',
      ),
      400: problem('Missing reason or invalid availableTo'),
      ...operatorErrors,
      404: problem('No such service'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/definitions/quarantine',
    summary: 'Stored definitions the runtime refused to load, with the errors. Operators only',
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              kind: z.enum(definitionKinds),
              tenant: z.string(),
              id: z.string(),
              version: z.number().int(),
              errors: z.array(fieldError),
              at: z.string(),
            }),
          ),
        }),
        'Quarantined definitions',
      ),
      ...operatorErrors,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/definitions/drift',
    summary:
      'Compare the definitions and the datasets in git with what is published. Operators only',
    responses: {
      200: json(
        z.object({
          checkedAt: z.string(),
          summary: z.record(
            z.enum(['in-sync', 'drifted', 'not-published', 'missing-from-git']),
            z.number().int(),
          ),
          items: z.array(DriftItem),
          unreadable: z.array(z.object({ file: z.string(), error: z.string() })),
          datasets: z.array(DatasetDriftItem),
        }),
        'Drift report',
      ),
      ...operatorErrors,
    },
  }),
]);

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentServiceRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of [
    ...serviceRoutes,
    ...blockRoutes,
    ...blockDraftRoutes,
    ...liveDraftRoutes,
    ...blockReviewRoutes,
    ...serviceRequestRoutes,
    ...realAnswerRoutes,
    ...designConnectorRoutes,
  ])
    registry.registerPath(route);
};

export const servicesOpenApiModule: PlatformModuleFactory = () => ({
  id: 'services-openapi',
  mount: (app) => documentServiceRoutes(app),
});
