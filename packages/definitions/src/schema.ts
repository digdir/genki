import {
  blockEvents,
  blockSharings,
  blockStates,
  blockTiers,
  blockZones,
  inputFieldId,
  inputFieldKinds,
} from '@genai/contracts';

const validPattern = (pattern: string) => {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
};
import { z } from 'zod';
import { blockCode } from './block-code.js';
import { blockLook } from './block-look.js';
import { blockTemplate, extensible } from './block-template.js';
import { flowSettingsSchema } from './flow-settings.js';
import { chatModesOf, serviceInterface } from './service-interface.js';

export const orgNumber = z.string().regex(/^\d{9}$/, 'must be a nine-digit organisation number');
const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'must be lowercase letters, digits and dashes');
export const versionedRef = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]*@\d+(\.\d+)*$/,
    'must be a versioned reference, like digdir.klarsprak@2.3',
  );
const publicName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/, 'must be a lowercase public name');
const unique = <T>(list: T[]) => new Set(list).size === list.length;

const mime = z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/, 'must be a MIME type');

export const residencies = ['norway', 'eu', 'global'] as const;
export const answerLanguages = ['nb', 'nn', 'en'] as const;
export const improvable = ['instructions', 'examples', 'retrieval', 'model'] as const;
export const callOverrideEntryPoints = ['mcp', 'openai', 'rest', 'a2a'] as const;
export type CallOverrideEntryPoint = (typeof callOverrideEntryPoints)[number];
export type CallOverrideAllowlist = Partial<Record<CallOverrideEntryPoint, string[]>>;

const alias = z.union([publicName, z.strictObject({ name: publicName })]);

const strategyRef = z.strictObject({
  id: slug,
  version: z.number().int().positive(),
  config: z.unknown(),
});

/** A fixed retrieval filter, in the same shape as the `filters` a caller sends with a question. */
export const retrievalFilter = z.strictObject({
  fields: z
    .array(
      z.strictObject({
        field: z.string().min(1),
        type: z.enum(['multiselect', 'contains', 'not-in-set']).optional(),
        'value-type': z.enum(['string', 'integer']).optional(),
        'selected-options': z.array(z.union([z.string().min(1), z.number()])).min(1),
      }),
    )
    .min(1),
});
export type RetrievalFilter = z.infer<typeof retrievalFilter>;

const variant = z.union([
  slug,
  z.strictObject({
    id: slug,
    title: z
      .strictObject({ nb: z.string().trim().min(1), en: z.string().trim().min(1) })
      .optional(),
    publicName: publicName.optional(),
    model: z.string().min(1).optional(),
    strategy: strategyRef.optional(),
    chat: z.boolean().optional(),
    aliases: z.array(alias).default([]),
    overrides: z.record(z.string(), z.unknown()).default({}),
    filters: retrievalFilter.optional(),
  }),
]);

const outputField = z.strictObject({
  name: z.string().min(1),
  label: z.string().trim().min(1).optional(),
  type: z.enum(['string', 'number', 'boolean', 'date', 'list']),
  description: z.string().min(1),
  required: z.boolean().optional(),
});

export const tableColumnTypes = ['string', 'number', 'enum'] as const;

const tableColumn = z.strictObject({
  key: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'must be letters, digits, _ or -'),
  name: z.string().trim().min(1),
  type: z.enum(tableColumnTypes).default('string'),
  description: z.string().trim().min(1).optional(),
  kind: z.enum(['document', 'assessment']).default('document'),
  values: z.array(z.string().trim().min(1)).min(1).optional(),
});

const trigger = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('schedule'), cron: z.string().min(1) }),
  z.strictObject({ kind: z.literal('queue-message'), queue: z.string().min(1) }),
  z.strictObject({ kind: z.literal('document-arrives'), folder: z.string().min(1) }),
]);

const tool = z.union([versionedRef, z.looseObject({ use: versionedRef })]);

export const serviceVisibilities = ['tenant', 'internal'] as const;

export const serviceSpec = z.strictObject({
  purpose: z.string().min(1),
  exampleQuestions: z
    .array(
      z.union([
        z.string().trim().min(1),
        z.strictObject({ nb: z.string().trim().min(1), en: z.string().trim().min(1) }),
      ]),
    )
    .max(6)
    .optional(),
  audience: z
    .array(z.enum(['employees', 'public']))
    .min(1)
    .default(['employees']),
  riskClass: z.enum(['minimal', 'limited', 'high']),
  decidesAboutPeople: z.boolean().optional(),
  riskConfirmation: z
    .strictObject({
      by: z.string().min(1).optional(),
      at: z.string().min(1).optional(),
      reasons: z.array(z.string()).default([]),
      riskClass: z.enum(['minimal', 'limited', 'high']).optional(),
      unmaskedInput: z
        .array(
          z.strictObject({
            mediaType: z
              .string()
              .regex(
                /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(?:\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/,
                'must be a media type such as audio/wav or audio/*',
              ),
            reason: z.string().trim().min(10, 'say why this input may leave unmasked'),
          }),
        )
        .optional(),
    })
    .optional(),
  variants: z.array(variant).min(1).default(['default']),
  languages: z
    .array(z.enum(answerLanguages))
    .min(1)
    .refine((l) => new Set(l).size === l.length, 'list each language once')
    .default(['nb', 'en']),
  input: z.strictObject({
    accepts: z.array(mime).min(1),
    ocr: z.boolean().default(false),
    fields: z
      .array(
        z.strictObject({
          id: z
            .string()
            .regex(inputFieldId, 'must start with a lowercase letter, then letters, digits or _'),
          label: z.string().trim().min(1),
          kind: z.enum(inputFieldKinds),
          required: z.boolean().default(false),
          help: z.string().trim().min(1).optional(),
          options: z.array(z.string().trim().min(1)).min(1).optional(),
          optionsFrom: z
            .strictObject({
              dataset: z.string().min(1),
              facet: z.string().min(1),
              min: z.number().optional(),
              max: z.number().optional(),
              pattern: z
                .string()
                .min(1)
                .max(200)
                .refine(validPattern, 'must be a valid regular expression')
                .optional(),
            })
            .refine((o) => o.min === undefined || o.max === undefined || o.min <= o.max, {
              message: 'min must not be greater than max',
              path: ['min'],
            })
            .optional(),
          default: z.union([z.string(), z.number(), z.array(z.string())]).optional(),
          dependsOn: z.string().min(1).optional(),
        }),
      )
      .optional(),
  }),
  output: z
    .strictObject({
      kind: z.enum(['answer', 'fields', 'document', 'table']),
      fields: z.array(outputField).optional(),
      columns: z.array(tableColumn).min(1).optional(),
      rowKey: z.string().min(1).optional(),
      withSources: z.boolean().default(false),
      template: z.string().optional(),
    })
    .refine((o) => o.kind !== 'fields' || (o.fields?.length ?? 0) > 0, {
      message: 'an output of kind fields needs at least one field',
      path: ['fields'],
    }),
  strategy: strategyRef,
  knowledge: z
    .strictObject({
      datasets: z
        .array(
          z.strictObject({
            dataset: z.string().min(1),
            filters: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .default([]),
      runtimeDocuments: z.boolean().default(false),
      retrieval: z.record(z.string(), z.unknown()).optional(),
      reranker: z.string().min(1).optional(),
    })
    .default({ datasets: [], runtimeDocuments: false }),
  // Where a person's uploads go (ADR 0077). `conversation`: the service takes files sent with a
  // question, kept for that conversation; one too big for the prompt is searched there (#1170). It
  // means what `knowledge.runtimeDocuments` means, which is read the same way until a later release
  // drops it; it takes every type genki reads, whatever `input.accepts` says (#1312). `kept`: the service searches each
  // person's own kept documents («Dine dokumenter») beside its datasets. `projectDocuments`: the
  // documents a person keeps in their projects are searched in that project's threads (#1374); left
  // out, it follows `kept`, as before it existed. `keptTurns`: whether colleagues with Administrere
  // tjenester see the question and answer of a turn that read one; operators and trace sinks never do.
  uploads: z
    .strictObject({
      conversation: z.boolean().default(false),
      kept: z.boolean().default(false),
      projectDocuments: z.boolean().optional(),
      keptTurns: z.enum(['hidden', 'visible']).default('hidden'),
    })
    .optional(),
  // Memory across conversations (ADR 0088); absent means off.
  memory: z
    .strictObject({
      about: z.boolean().default(true),
      learn: z.boolean().default(true),
      retentionDays: z.number().int().min(1).max(365).default(180),
      model: z.string().min(1).optional(),
    })
    .optional(),
  tools: z.array(tool).default([]),
  skills: z.array(versionedRef).default([]),
  model: z.strictObject({
    primary: z.string().default(''),
    fallback: z.string().min(1).optional(),
    roles: z
      .strictObject({
        synthesis: z.string().min(1).optional(),
        planner: z.string().min(1).optional(),
        judge: z.string().min(1).optional(),
        verifier: z.string().min(1).optional(),
        followUps: z.string().min(1).optional(),
      })
      .optional(),
    operations: z
      .record(z.string().regex(/^[a-z][a-z0-9-]*$/, 'must be an operation kind'), z.string().min(1))
      .optional(),
    residency: z.enum(residencies),
  }),
  guardrails: z.record(slug, z.unknown()).default({}),
  settings: z.record(z.string(), z.unknown()).default({}),
  callOverrides: z
    .strictObject(
      Object.fromEntries(
        callOverrideEntryPoints.map((e) => [e, z.array(z.string().min(1)).optional()]),
      ) as Record<CallOverrideEntryPoint, z.ZodOptional<z.ZodArray<z.ZodString>>>,
    )
    .optional(),
  exposure: z
    .strictObject({
      chat: z.boolean().default(false),
      mcp: z.boolean().default(false),
      openai: z.boolean().default(false),
      rest: z.boolean().default(false),
      a2a: z.boolean().default(false),
      a2aPublicCard: z.boolean().default(false),
    })
    .default({
      chat: false,
      mcp: false,
      openai: false,
      rest: false,
      a2a: false,
      a2aPublicCard: false,
    }),
  availableTo: z.union([z.literal('*'), z.array(orgNumber)]).optional(),
  visibility: z.enum(serviceVisibilities).optional(),
  triggers: z.array(trigger).default([]),
  batch: z.strictObject({ enabled: z.boolean() }).optional(),
  evaluation: z
    .strictObject({
      testSets: z.array(z.string()).default([]),
      gates: z.array(z.string()).default([]),
      fromTechnique: z.boolean().optional(),
    })
    .default({ testSets: [], gates: [] }),
  improve: z
    .strictObject({ allow: z.array(z.enum(improvable)).default([]) })
    .default({ allow: [] }),
  interface: serviceInterface.optional(),
});

const metadata = z.strictObject({
  tenant: orgNumber,
  id: slug,
  name: z.string().min(1).optional(),
  version: z.number().int().positive().optional(),
});

export const serviceDefinition = z.strictObject({
  apiVersion: z.literal('genai/v1'),
  kind: z.literal('Service'),
  metadata,
  spec: serviceSpec,
});

const onError = z.enum(['stop', 'skip', 'use-default']);

export interface CoveredUntil {
  covered: string;
  sources: string;
}

export type RepeatUntil = string | CoveredUntil;

export const isCoveredUntil = (until: RepeatUntil): until is CoveredUntil =>
  typeof until === 'object';

export const maxPresetRounds = 10;

export const maxRunSeconds = 300;

export const runSeconds = z
  .number()
  .int()
  .min(10)
  .max(maxRunSeconds, {
    message: `budget.seconds can be at most ${maxRunSeconds}: every run stops after ${maxRunSeconds} seconds`,
  });

export interface FlowStep {
  id: string;
  name?: string | undefined;
  block?: string | undefined;
  input?: Record<string, unknown> | undefined;
  params?: Record<string, unknown> | undefined;
  onError?: 'stop' | 'skip' | 'use-default' | undefined;
  default?: unknown;
  repeat?: { until: RepeatUntil; max: number; steps: FlowStep[] } | undefined;
  forEach?: { in: string; as: string; steps: FlowStep[] } | undefined;
  switchOn?: string | undefined;
  cases?: { when: unknown; steps: FlowStep[] }[] | undefined;
  else?: FlowStep[] | undefined;
  subflow?: string | undefined;
  slot?: { id: string; iface: string; default: string } | undefined;
  fills?: Record<string, string> | undefined;
}

export const slotInterfaceRef = z
  .string()
  .regex(/^[A-Z][A-Za-z0-9]*@\d+$/, 'must be a slot interface, like Verifier@1');

export const slotId = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,62}$/, 'must be a slot id, like roundCheck');

export const slotFills = z.record(slotId, versionedRef);
export type SlotFills = z.infer<typeof slotFills>;

export const slotStep = z.strictObject({
  id: slotId,
  iface: slotInterfaceRef,
  default: versionedRef,
});

export const flowStep: z.ZodType<FlowStep> = z.lazy(() =>
  z
    .strictObject({
      id: slug,
      name: z.string().optional(),
      block: versionedRef.optional(),
      input: z.record(z.string(), z.unknown()).optional(),
      params: z.record(z.string(), z.unknown()).optional(),
      onError: onError.optional(),
      default: z.unknown().optional(),
      repeat: z
        .strictObject({
          until: z.union([
            z.string().min(1),
            z.strictObject({ covered: z.string().min(1), sources: z.string().min(1) }),
          ]),
          max: z.number().int().min(1).max(100),
          steps: z.array(flowStep).min(1),
        })
        .optional(),
      forEach: z
        .strictObject({ in: z.string().min(1), as: slug, steps: z.array(flowStep).min(1) })
        .optional(),
      switchOn: z.string().min(1).optional(),
      cases: z
        .array(z.strictObject({ when: z.unknown(), steps: z.array(flowStep).min(1) }))
        .optional(),
      else: z.array(flowStep).optional(),
      subflow: versionedRef.optional(),
      slot: slotStep.optional(),
      fills: slotFills.optional(),
    })
    .refine(
      (s) =>
        [s.block, s.repeat, s.forEach, s.switchOn, s.subflow, s.slot].filter((x) => x !== undefined)
          .length === 1,
      {
        message: 'a step needs exactly one of block, repeat, forEach, switchOn, subflow or slot',
      },
    )
    .refine((s) => s.fills === undefined || s.subflow !== undefined || s.block !== undefined, {
      message: 'only a subflow or block step takes fills',
      path: ['fills'],
    })
    .refine((s) => s.switchOn === undefined || (s.cases?.length ?? 0) > 0, {
      message: 'switchOn needs at least one case',
      path: ['cases'],
    })
    .refine((s) => s.onError !== 'use-default' || s.default !== undefined, {
      message: 'onError use-default needs a default',
      path: ['default'],
    }),
);

export const techniquePurposes = [
  'answer',
  'documents',
  'write',
  'route',
  'background',
  'check',
  'part',
] as const;

export const presetModelRoles = ['primary', 'synthesis', 'planner', 'judge', 'verifier'] as const;
export type PresetModelRole = (typeof presetModelRoles)[number];

const fixedGuarantees = z
  .unknown()
  .refine(() => false, 'guarantees are fixed for every technique and cannot be named or dropped')
  .optional();

const localText = z.strictObject({ nb: z.string().trim().min(1), en: z.string().trim().min(1) });

export const techniquePreset = z.strictObject({
  id: slug,
  title: localText.optional(),
  default: z.boolean().optional(),
  off: z.array(slug).optional(),
  settings: z.record(z.string().min(1), z.unknown()).optional(),
  models: z.partialRecord(z.enum(presetModelRoles), z.string().min(1)).optional(),
  fills: slotFills.optional(),
  rounds: z.number().int().min(1).max(maxPresetRounds).optional(),
  budget: z
    .strictObject({
      seconds: runSeconds.optional(),
      kr: z.number().positive().optional(),
    })
    .optional(),
  residency: z.enum(residencies).optional(),
  guarantees: fixedGuarantees,
});
export type TechniquePreset = z.output<typeof techniquePreset>;

export const citeByModes = ['document', 'excerpt'] as const;

const answerBudget = z.strictObject({
  searches: z.number().int().positive().optional(),
  reads: z.number().int().positive().optional(),
  readChars: z.number().int().positive().optional(),
  seconds: runSeconds.optional(),
});

export const techniqueLimits = z.strictObject({
  maxTokens: z.number().int().positive().max(64_000).optional(),
  citeBy: z.array(z.enum(citeByModes)).min(1).optional(),
  sayWhenCut: z.boolean().optional(),
  budget: answerBudget.optional(),
});
export type TechniqueLimits = z.output<typeof techniqueLimits>;

export const techniqueSpec = z
  .strictObject({
    origin: versionedRef.optional(),
    purpose: z.enum(techniquePurposes),
    trigger: z.string().min(1).optional(),
    output: z.string().min(1).optional(),
    slots: z.array(slotId).default([]),
    presets: z.array(techniquePreset).min(1),
    limits: techniqueLimits.optional(),
    testSets: z.array(z.string().min(1)).default([]),
    gates: z.array(z.string().min(1)).optional(),
    ownOrganisationOnly: z.literal(true).optional(),
    guarantees: fixedGuarantees,
  })
  .refine((t) => unique(t.slots), { message: 'list each slot once', path: ['slots'] })
  .refine((t) => unique(t.presets.map((p) => p.id)), {
    message: 'preset ids must differ',
    path: ['presets'],
  })
  .refine((t) => t.presets.filter((p) => p.default).length <= 1, {
    message: 'at most one preset is the default',
    path: ['presets'],
  });
export type TechniqueSpec = z.output<typeof techniqueSpec>;

export const bindingModelRoles = ['synthesis', 'planner', 'judge', 'verifier'] as const;

export const maxBindingInstructionChars = 64 * 1024;

export const bindingAnswer = z.strictObject({
  maxTokens: z.number().int().positive().optional(),
  citeBy: z.enum(citeByModes).optional(),
  sayWhenCut: z.boolean().optional(),
  budget: answerBudget.optional(),
});
export type BindingAnswer = z.output<typeof bindingAnswer>;

export const techniqueBindingShape = {
  preset: slug.optional(),
  fills: slotFills.optional(),
  serviceInstructions: z.string().trim().min(1).max(maxBindingInstructionChars).optional(),
  answer: bindingAnswer.optional(),
  models: z.partialRecord(z.enum(bindingModelRoles), z.string().min(1)).optional(),
};
export const techniqueBinding = z.strictObject(techniqueBindingShape);
export type TechniqueBinding = z.output<typeof techniqueBinding>;

const stepFlowListing = z.strictObject({
  title: z.strictObject({ nb: z.string().trim().min(1), en: z.string().trim().min(1) }),
  summary: z.strictObject({ nb: z.string().trim().min(1), en: z.string().trim().min(1) }),
});

export const stepFlowDefinition = z.strictObject({
  apiVersion: z.literal('genai/v1'),
  kind: z.literal('StepFlow'),
  metadata,
  spec: z.strictObject({
    purpose: z.string().min(1),
    input: z.record(z.string(), z.unknown()).default({}),
    listing: stepFlowListing.optional(),
    recipe: stepFlowListing.optional(),
    settings: flowSettingsSchema.optional(),
    technique: techniqueSpec.optional(),
    steps: z.array(flowStep).min(1),
  }),
});

export const skillCaseTypes = ['criteria', 'fields', 'must_reject'] as const;

export const skillSpec = z.strictObject({
  description: z.string().min(1),
  instructions: z.string().min(1),
  examples: z
    .array(z.strictObject({ input: z.string().min(1), expectedOutput: z.string().min(1) }))
    .default([]),
  tools: z.array(versionedRef).default([]),
  attachments: z
    .array(z.strictObject({ name: z.string().min(1), blob: z.string().min(1) }))
    .default([]),
  testset: z
    .strictObject({
      passThreshold: z.number().min(0).max(1).optional(),
      cases: z
        .array(
          z.strictObject({
            input: z.string().min(1),
            expected: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
            type: z.enum(skillCaseTypes),
            context: z.string().min(1).optional(),
            dataset: z.string().min(1).optional(),
          }),
        )
        .default([]),
    })
    .default({ cases: [] }),
});

export const skillDefinition = z.strictObject({
  apiVersion: z.literal('genai/v1'),
  kind: z.literal('Skill'),
  metadata,
  spec: skillSpec,
});

export { blockEvents, blockSharings, blockStates, blockTiers, blockZones };

export const BLOCK_PROPS_MAX_BYTES = 32 * 1024;
export const BLOCK_TEXTS_MAX_BYTES = 64 * 1024;

export const blockLimits = {
  title: 80,
  summary: 500,
  text: 1_000,
  props: 32,
  texts: 200,
  extensionBytes: 16 * 1024,
} as const;

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

const languageMap = (max: number) =>
  z
    .partialRecord(z.enum(answerLanguages), z.string().trim().min(1).max(max))
    .refine((texts) => texts.nb !== undefined, 'needs a text in bokmål (nb)');

const blockKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/, 'must be letters, digits and dashes');

const textKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9.-]{0,63}$/, 'must be letters, digits, dots and dashes');

const blockProps = z
  .strictObject({
    type: z.literal('object'),
    properties: z
      .record(blockKey, z.record(z.string(), z.unknown()))
      .refine(
        (properties) => Object.keys(properties).length <= blockLimits.props,
        `at most ${blockLimits.props} props`,
      ),
    required: z.array(blockKey).optional(),
  })
  .refine(
    (props) => (props.required ?? []).every((key) => Object.hasOwn(props.properties, key)),
    'a required prop must be one of the properties',
  )
  .refine(
    (props) => jsonBytes(props) <= BLOCK_PROPS_MAX_BYTES,
    `at most ${BLOCK_PROPS_MAX_BYTES} bytes as JSON`,
  );

const blockTexts = z
  .partialRecord(
    z.enum(answerLanguages),
    z
      .record(textKey, z.string().max(blockLimits.text))
      .refine(
        (texts) => Object.keys(texts).length <= blockLimits.texts,
        `at most ${blockLimits.texts} texts per language`,
      ),
  )
  .refine(
    (texts) => jsonBytes(texts) <= BLOCK_TEXTS_MAX_BYTES,
    `at most ${BLOCK_TEXTS_MAX_BYTES} bytes as JSON`,
  );

export const blockSpec = extensible({
  tier: z.enum(blockTiers),
  builtIn: slug.optional(),
  title: languageMap(blockLimits.title),
  summary: languageMap(blockLimits.summary).optional(),
  zones: z.array(z.enum(blockZones)).min(1).refine(unique, 'zones must differ'),
  sharing: z.enum(blockSharings).default('private'),
  props: blockProps.optional(),
  events: z.array(z.enum(blockEvents)).default([]).refine(unique, 'events must differ'),
  states: z.array(z.enum(blockStates)).default([]).refine(unique, 'states must differ'),
  texts: blockTexts.optional(),
  template: blockTemplate.optional(),
  code: blockCode.optional(),
  look: blockLook.optional(),
})
  .refine(
    (spec) =>
      jsonBytes(Object.entries(spec).filter(([key]) => key.startsWith('x-'))) <=
      blockLimits.extensionBytes,
    `x- keys hold at most ${blockLimits.extensionBytes} bytes as JSON`,
  )
  .refine((spec) => (spec.tier === 'built-in') === (spec.builtIn !== undefined), {
    message: 'builtIn names the host block of a built-in block, and only a built-in block',
    path: ['builtIn'],
  })
  .refine((spec) => (spec.tier === 'declarative') === (spec.template !== undefined), {
    message: 'a declarative block has a template, and only a declarative block',
    path: ['template'],
  })
  .refine((spec) => (spec.tier === 'code') === (spec.code !== undefined), {
    message: 'a code block has code, and only a code block',
    path: ['code'],
  });

export const blockDefinition = z.strictObject({
  apiVersion: z.literal('genai/v1'),
  kind: z.literal('Block'),
  metadata,
  spec: blockSpec,
});

export const definitionKinds = ['Service', 'StepFlow', 'Skill', 'Block'] as const;

export type ServiceDefinition = z.output<typeof serviceDefinition>;
export type StepFlowDefinition = z.output<typeof stepFlowDefinition>;

export const listingOf = (flow: Pick<StepFlowDefinition, 'spec'>) =>
  flow.spec.listing ?? flow.spec.recipe;
export type SkillDefinition = z.output<typeof skillDefinition>;
export type BlockDefinition = z.output<typeof blockDefinition>;
export type Definition = ServiceDefinition | StepFlowDefinition | SkillDefinition | BlockDefinition;
export type Variant = ServiceDefinition['spec']['variants'][number];
export type Tool = ServiceDefinition['spec']['tools'][number];

export const variantId = (v: Variant) => (typeof v === 'string' ? v : v.id);
export const toolRef = (t: Tool) => (typeof t === 'string' ? t : t.use);
export const refName = (ref: string) => ref.slice(0, ref.lastIndexOf('@'));

export const variantTitleOf = (v: Variant) => (typeof v === 'string' ? undefined : v.title);
export const variantModelOf = (v: Variant) => (typeof v === 'string' ? undefined : v.model);
export const variantChatOf = (v: Variant) => (typeof v === 'string' ? true : v.chat !== false);
export const variantStrategyOf = (spec: ServiceDefinition['spec'], v: Variant) =>
  (typeof v === 'string' ? undefined : v.strategy) ?? spec.strategy;

export const externalAgentStrategy = 'remote-agent';

export const serviceModelsOf = (spec: ServiceDefinition['spec']) =>
  new Set(
    [
      spec.model.primary,
      spec.model.fallback,
      ...Object.values(spec.model.roles ?? {}),
      ...(spec.variants ?? [])
        .filter((v) => variantStrategyOf(spec, v).id !== externalAgentStrategy)
        .map(variantModelOf),
    ].filter((m): m is string => typeof m === 'string' && m.length > 0),
  );

export const bindingModelsOf = (
  spec: ServiceDefinition['spec'],
  v: Variant,
): Record<string, string> => {
  if (variantStrategyOf(spec, v).id !== 'step-flow') return {};
  const config = {
    ...(variantStrategyOf(spec, v).config as Record<string, unknown> | undefined),
    ...(typeof v === 'string' ? {} : v.overrides),
  };
  const models = config.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) return {};
  return Object.fromEntries(
    Object.entries(models as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
    ),
  );
};

export interface FlowUse {
  flow: string;
  path: string;
  variant?: string;
}

const flowOf = (strategy: { id: string; config?: unknown }) => {
  const flow = (strategy.config as { flow?: unknown } | null | undefined)?.flow;
  return strategy.id === 'step-flow' && typeof flow === 'string' ? flow : undefined;
};

export const flowUsesOf = (
  spec: Pick<ServiceDefinition['spec'], 'strategy'> & {
    variants?: ServiceDefinition['spec']['variants'];
    interface?: ServiceDefinition['spec']['interface'];
  },
): FlowUse[] => {
  const service = flowOf(spec.strategy);
  return [
    ...(service ? [{ flow: service, path: 'spec.strategy.config.flow' }] : []),
    ...chatModesOf(spec.interface?.layout).map((mode) => ({
      flow: mode.technique,
      path: `${mode.path}.technique`,
    })),
    ...(spec.variants ?? []).flatMap((v, i): FlowUse[] => {
      if (typeof v === 'string') return [];
      const own = v.strategy && flowOf(v.strategy);
      const override = (v.overrides as Record<string, unknown> | undefined)?.flow;
      const runs = (v.strategy ?? spec.strategy).id === 'step-flow' && typeof override === 'string';
      return [
        ...(own
          ? [{ flow: own, path: `spec.variants[${i}].strategy.config.flow`, variant: v.id }]
          : []),
        ...(runs
          ? [{ flow: override, path: `spec.variants[${i}].overrides.flow`, variant: v.id }]
          : []),
      ];
    }),
  ];
};

export const publicNamesOf = (definition: ServiceDefinition, v: Variant) => {
  const id = variantId(v);
  const primary =
    (typeof v === 'string' ? undefined : v.publicName) ?? `${definition.metadata.id}__${id}`;
  const listed = typeof v === 'string' ? [] : v.aliases;
  return { primary, aliases: listed.map((a) => (typeof a === 'string' ? a : a.name)) };
};

/** The models a service names for one operation kind each, used only by its `call-operation` steps. */
export const operationModelsOf = (model: { operations?: Record<string, string> | undefined }) =>
  Object.values(model.operations ?? {});

export const decisionModelOf = (spec: Pick<ServiceDefinition['spec'], 'guardrails'>) => {
  const model = (spec.guardrails['purpose-check'] as { model?: unknown } | undefined)?.model;
  return typeof model === 'string' && model ? model : undefined;
};
