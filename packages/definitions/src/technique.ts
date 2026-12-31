import { z } from 'zod';
import {
  runSeconds,
  slotFills,
  techniqueBinding,
  type BindingAnswer,
  type FlowStep,
  type SlotFills,
  type StepFlowDefinition,
  type TechniqueBinding,
  type TechniqueLimits,
  type TechniquePreset,
  type TechniqueSpec,
} from './schema.js';

export type TechniqueDefinition = StepFlowDefinition & {
  spec: StepFlowDefinition['spec'] & { technique: TechniqueSpec };
};

export const isTechnique = (definition: StepFlowDefinition): definition is TechniqueDefinition =>
  definition.spec.technique !== undefined;

export const techniqueGuarantees = [
  'citations@1',
  'not-covered-without-sources@1',
  'model-gate@1',
  'residency@1',
  'untrusted-tool-output@1',
  'failure-visible@1',
  'budget@1',
] as const;
export type TechniqueGuarantee = (typeof techniqueGuarantees)[number];

export const agentLoopStages = [
  'read-signal-eval',
  'sufficiency-gate',
  'grounding-gate',
  'response-validation',
] as const;
export type AgentLoopStage = (typeof agentLoopStages)[number];

export const slotInterfaceIds = [
  'Verifier@1',
  'RoundCheck@1',
  'StopRule@1',
  'ContextPolicy@1',
  'ToolResultFilter@1',
  'Reranker@1',
] as const;
export type SlotInterfaceId = (typeof slotInterfaceIds)[number];

interface Text {
  nb: string;
  en: string;
}

/** What an option turns into: agent-loop keys for an agent@2 slot, or a step for a slot step. */
export interface SlotOption {
  ref: string;
  title: Text;
  honoured: boolean;
  agent?: {
    verification?: 'final';
    ablate?: AgentLoopStage[];
    stopRule?: 'plan-covered';
    reranker?: 'none';
    context?: 'ledger';
  };
  step?: { block: string; params?: Record<string, unknown> };
}

export interface SlotInterface {
  id: SlotInterfaceId;
  title: Text;
  options: SlotOption[];
}

export const emptyFill = 'empty@1';

export const slotInterfaces: Record<SlotInterfaceId, SlotInterface> = {
  'Verifier@1': {
    id: 'Verifier@1',
    title: { nb: 'Kontroll', en: 'Verifier' },
    options: [
      {
        ref: 'cascade-classic@1',
        title: { nb: 'Kildereparasjon som i dag', en: 'Citation repair as today' },
        honoured: true,
        agent: {},
      },
      {
        ref: 'verify-claims-final@1',
        title: { nb: 'Én kontroll til slutt', en: 'One check at the end' },
        honoured: true,
        agent: { verification: 'final' },
      },
      {
        ref: emptyFill,
        title: { nb: 'Ingen kontroll', en: 'No check' },
        honoured: true,
        agent: { ablate: ['grounding-gate', 'response-validation'] },
      },
    ],
  },
  'RoundCheck@1': {
    id: 'RoundCheck@1',
    title: { nb: 'Sjekk per runde', en: 'Check per round' },
    options: [
      {
        ref: 'cascade-classic@1',
        title: { nb: 'Lesedommer og grunnlagsdommer', en: 'Read judge and sufficiency judge' },
        honoured: true,
        agent: {},
      },
      {
        ref: 'read-signal-judge@1',
        title: { nb: 'Bare lesedommer', en: 'Read judge only' },
        honoured: true,
        agent: { ablate: ['sufficiency-gate'] },
      },
      {
        ref: 'sufficiency-gate@1',
        title: { nb: 'Bare grunnlagsdommer', en: 'Sufficiency judge only' },
        honoured: true,
        agent: { ablate: ['read-signal-eval'] },
      },
      {
        ref: emptyFill,
        title: { nb: 'Ingen sjekk per runde', en: 'No check per round' },
        honoured: true,
        agent: { ablate: ['read-signal-eval', 'sufficiency-gate'] },
      },
    ],
  },
  'StopRule@1': {
    id: 'StopRule@1',
    title: { nb: 'Stopperegel', en: 'Stop rule' },
    options: [
      {
        ref: 'model-answers@1',
        title: { nb: 'Stopp når modellen svarer', en: 'Stop when the model answers' },
        honoured: true,
        agent: {},
      },
      {
        ref: 'plan-covered@1',
        title: { nb: 'Stopp når planen har kilder', en: 'Stop when the plan has sources' },
        honoured: true,
        agent: { stopRule: 'plan-covered' },
      },
    ],
  },
  'ContextPolicy@1': {
    id: 'ContextPolicy@1',
    title: { nb: 'Kontekst', en: 'Context' },
    options: [
      {
        ref: 'keep-all@1',
        title: { nb: 'Behold alt', en: 'Keep everything' },
        honoured: true,
        agent: {},
      },
      {
        ref: 'ledger@1',
        title: { nb: 'Tøm brukte svar', en: 'Clear used results' },
        honoured: true,
        agent: { context: 'ledger' },
      },
    ],
  },
  'ToolResultFilter@1': {
    id: 'ToolResultFilter@1',
    title: { nb: 'Etter verktøy', en: 'After tools' },
    options: [
      {
        ref: 'untrusted-note@1',
        title: { nb: 'Merket som ikke-klarert', en: 'Marked as untrusted' },
        honoured: true,
        agent: {},
      },
      {
        ref: 'injection-screen@1',
        title: { nb: 'Skjerm verktøysvar', en: 'Screen tool results' },
        honoured: false,
      },
    ],
  },
  'Reranker@1': {
    id: 'Reranker@1',
    title: { nb: 'Rangering', en: 'Ranking' },
    options: [
      {
        ref: 'rerank@1',
        title: { nb: 'Ranger treffene', en: 'Rank the results' },
        honoured: true,
        step: { block: 'rerank@1' },
      },
      {
        ref: 'service-reranker@1',
        title: { nb: 'Tjenestens rangering', en: "The service's ranking" },
        honoured: true,
        agent: {},
      },
      {
        ref: 'no-reranker@1',
        title: { nb: 'Ingen rangering', en: 'No ranking' },
        honoured: true,
        agent: { reranker: 'none' },
      },
    ],
  },
};

export const agentSlots = {
  verifier: 'Verifier@1',
  roundCheck: 'RoundCheck@1',
  stopRule: 'StopRule@1',
  context: 'ContextPolicy@1',
  afterTools: 'ToolResultFilter@1',
  reranker: 'Reranker@1',
} as const satisfies Record<string, SlotInterfaceId>;
export type AgentSlot = keyof typeof agentSlots;

export const classicFills: Record<AgentSlot, string> = {
  verifier: 'cascade-classic@1',
  roundCheck: 'cascade-classic@1',
  stopRule: 'model-answers@1',
  context: 'keep-all@1',
  afterTools: 'untrusted-note@1',
  reranker: 'service-reranker@1',
};

export const agentBlockRef = 'agent@2';

export const slotOption = (iface: string, ref: string): SlotOption | undefined =>
  slotInterfaces[iface as SlotInterfaceId]?.options.find((o) => o.ref === ref);

const agentBudget = z.strictObject({
  searches: z.number().int().positive().optional(),
  reads: z.number().int().positive().optional(),
  readChars: z.number().int().positive().optional(),
  chunksPerRead: z.number().int().min(1).max(50).optional(),
  seconds: runSeconds.optional(),
  answerSeconds: z.number().int().min(0).max(300).optional(),
});

export const agentLoopKeys = [
  'instructions',
  'promptSections',
  'languageInstructions',
  'generationPrompt',
  'budget',
  'maxIterations',
  'temperature',
  'synthesisTemperature',
  'synthesisMaxTokens',
  'maxOutputTokens',
  'effort',
  'continueCutAnswers',
  'followUpSources',
  'evaluatorTemperature',
  'noToolCallRetry',
  'noAnswerText',
  'readBeforeDecline',
  'declineNote',
  'gapCitations',
  'instructionsInAnswer',
  'vocabulary',
  'citeBy',
  'sources',
  'strictAnswers',
  'search',
  'ablate',
  'verification',
  'abstain',
  'stopRule',
  'context',
] as const;

const typedKeys = [
  'instructions',
  'promptSections',
  'generationPrompt',
  'budget',
  'maxIterations',
  'synthesisTemperature',
  'synthesisMaxTokens',
  'citeBy',
  'ablate',
  'verification',
  'stopRule',
  'context',
] as const;

export const agent2Params = z.strictObject({
  instructions: z.unknown().optional(),
  promptSections: z.record(z.string(), z.string()).optional(),
  writer: z
    .strictObject({
      generationPrompt: z.string().min(1).optional(),
      temperature: z.number().min(0).max(2).optional(),
      maxTokens: z.number().int().positive().optional(),
      citeBy: z.enum(['document', 'excerpt']).optional(),
    })
    .optional(),
  stop: z
    .strictObject({
      maxIterations: z.number().int().min(1).max(30).optional(),
      budget: agentBudget.optional(),
    })
    .optional(),
  effort: z.enum(['fast', 'deep', 'custom']).optional(),
  advanced: z
    .record(z.string(), z.unknown())
    .refine((a) => typedKeys.every((k) => !Object.hasOwn(a, k)), {
      message: `advanced may not set ${typedKeys.join(', ')}; use the typed params or a slot`,
    })
    .optional(),
  serviceSettings: z.boolean().optional(),
});
export type Agent2Params = z.output<typeof agent2Params>;

const reasoningEffort = { fast: 'low', deep: 'high' } as const;

const fillsFor = (fills: SlotFills | undefined): Record<AgentSlot, string> => ({
  ...classicFills,
  ...Object.fromEntries(Object.entries(fills ?? {}).filter(([slot]) => slot in agentSlots)),
});

/** Turns agent@2 params and slot fills into today's agent-loop config, keys in agent-loop order. */
export const agentLoopConfigOf = (
  params: Agent2Params,
  fills?: SlotFills,
): Record<string, unknown> => {
  const effective = fillsFor(fills);
  const ablate = new Set<AgentLoopStage>();
  let verification: 'final' | undefined;
  let stopRule: 'plan-covered' | undefined;
  let context: 'ledger' | undefined;
  for (const [slot, ref] of Object.entries(effective)) {
    const option = slotOption(agentSlots[slot as AgentSlot], ref);
    if (!option?.honoured || !option.agent) throw new Error(`slot ${slot} cannot run ${ref} yet`);
    for (const stage of option.agent.ablate ?? []) ablate.add(stage);
    verification = option.agent.verification ?? verification;
    stopRule = option.agent.stopRule ?? stopRule;
    context = option.agent.context ?? context;
  }
  const values: Record<string, unknown> = {
    ...params.advanced,
    instructions: params.instructions,
    promptSections: params.promptSections,
    generationPrompt: params.writer?.generationPrompt,
    budget: params.stop?.budget,
    maxIterations: params.stop?.maxIterations,
    synthesisTemperature: params.writer?.temperature,
    synthesisMaxTokens: params.writer?.maxTokens,
    ...(params.effort === 'custom' || params.effort === undefined
      ? {}
      : { effort: reasoningEffort[params.effort] }),
    citeBy: params.writer?.citeBy,
    ablate: ablate.size > 0 ? agentLoopStages.filter((s) => ablate.has(s)) : undefined,
    verification,
    stopRule,
    context,
  };
  const known = new Set<string>(agentLoopKeys);
  return Object.fromEntries(
    [...agentLoopKeys, ...Object.keys(values).filter((k) => !known.has(k))]
      .filter((k) => values[k] !== undefined)
      .map((k) => [k, values[k]]),
  );
};

export const rerankerOff = (fills?: SlotFills): boolean =>
  slotOption(agentSlots.reranker, fillsFor(fills).reranker)?.agent?.reranker === 'none';

export interface TechniqueProblem {
  path: string;
  message: string;
}

export interface CompiledTechnique {
  config: { flow: string } & TechniqueBinding;
  preset: TechniquePreset;
  fills: Record<string, string>;
  steps: FlowStep[];
  skipped: string[];
  agents: Record<string, Record<string, unknown>>;
  models: TechniquePreset['models'];
  budget: TechniquePreset['budget'];
  residency: TechniquePreset['residency'];
  guarantees: readonly TechniqueGuarantee[];
}

export type CompileResult =
  { ok: true; value: CompiledTechnique } | { ok: false; errors: TechniqueProblem[] };

const walk = (steps: FlowStep[], visit: (step: FlowStep, path: string) => void, base: string) =>
  steps.forEach((step, i) => {
    const path = `${base}[${i}]`;
    visit(step, path);
    if (step.repeat) walk(step.repeat.steps, visit, `${path}.repeat.steps`);
    if (step.forEach) walk(step.forEach.steps, visit, `${path}.forEach.steps`);
    step.cases?.forEach((c, j) => walk(c.steps, visit, `${path}.cases[${j}].steps`));
    if (step.else) walk(step.else, visit, `${path}.else`);
  });

/** Every slot a technique offers, by id, with its interface and where it sits. */
export const slotsOf = (steps: FlowStep[]) => {
  const slots = new Map<
    string,
    { iface: string; path: string; kind: 'agent' | 'step'; default?: string }
  >();
  walk(
    steps,
    (step, path) => {
      if (step.slot)
        slots.set(step.slot.id, {
          iface: step.slot.iface,
          path,
          kind: 'step',
          default: step.slot.default,
        });
      if (step.block === agentBlockRef)
        for (const [slot, iface] of Object.entries(agentSlots))
          if (!slots.has(slot))
            slots.set(slot, {
              iface,
              path,
              kind: 'agent',
              default: step.fills?.[slot] ?? classicFills[slot as AgentSlot],
            });
      if (step.subflow)
        for (const [slot, ref] of Object.entries(step.fills ?? {}))
          if (!slots.has(slot) && slot in agentSlots)
            slots.set(slot, {
              iface: agentSlots[slot as AgentSlot],
              path,
              kind: 'agent',
              default: ref,
            });
    },
    'spec.steps',
  );
  return slots;
};

const fillProblem = (
  iface: string,
  slot: string,
  ref: string,
  path: string,
  kind?: 'agent' | 'step',
) => {
  const option = slotOption(iface, ref);
  if (!option) return { path, message: `${ref} is not an option for the slot ${slot} (${iface})` };
  if (!option.honoured)
    return {
      path,
      message: `${ref} for the slot ${slot} is not something the runtime can run yet`,
    };
  if (kind && !option[kind])
    return {
      path,
      message: `${ref} fills ${kind === 'agent' ? 'a step' : 'an agent'}, not the slot ${slot}`,
    };
  return undefined;
};

const guaranteeIds = new Set<string>(techniqueGuarantees);

/** Problems beyond the schema: fills the runtime cannot run, presets naming what is not there. */
export const checkTechnique = (definition: StepFlowDefinition): TechniqueProblem[] => {
  const technique = definition.spec.technique;
  const problems: TechniqueProblem[] = [];
  const stepIds = new Set<string>();
  walk(
    definition.spec.steps,
    (step, path) => {
      stepIds.add(step.id);
      if (step.slot && !technique)
        problems.push({ path: `${path}.slot`, message: 'a slot step needs spec.technique' });
      if (step.slot) {
        const problem = fillProblem(
          step.slot.iface,
          step.slot.id,
          step.slot.default,
          `${path}.slot.default`,
        );
        if (problem) problems.push(problem);
        else if (!slotOption(step.slot.iface, step.slot.default)?.step)
          problems.push({
            path: `${path}.slot.iface`,
            message: `${step.slot.iface} fills agent slots, not a step`,
          });
      }
      if (step.fills && step.block !== undefined && step.block !== agentBlockRef)
        problems.push({
          path: `${path}.fills`,
          message: `only ${agentBlockRef} and subflow steps take fills`,
        });
      for (const [slot, ref] of Object.entries(step.fills ?? {})) {
        const iface = agentSlots[slot as AgentSlot];
        const problem = iface
          ? fillProblem(iface, slot, ref, `${path}.fills.${slot}`, 'agent')
          : { path: `${path}.fills.${slot}`, message: `there is no slot ${slot}` };
        if (problem) problems.push(problem);
      }
      if (step.block === agentBlockRef) {
        const parsed = agent2Params.safeParse(step.params ?? {});
        if (!parsed.success)
          problems.push(
            ...parsed.error.issues.map((issue) => ({
              path: [`${path}.params`, ...issue.path.map(String)].join('.'),
              message: issue.message,
            })),
          );
      }
    },
    'spec.steps',
  );
  if (!technique) return problems;
  const slots = slotsOf(definition.spec.steps);
  technique.slots.forEach((slot, i) => {
    if (!slots.has(slot))
      problems.push({
        path: `spec.technique.slots[${i}]`,
        message: `no step offers the slot ${slot}`,
      });
  });
  const declared = definition.spec.settings?.properties ?? {};
  technique.presets.forEach((preset, i) => {
    const base = `spec.technique.presets[${i}]`;
    (preset.off ?? []).forEach((id, j) => {
      if (guaranteeIds.has(id) || guaranteeIds.has(`${id}@1`))
        problems.push({
          path: `${base}.off[${j}]`,
          message: `${id} is a guarantee and cannot be switched off`,
        });
      else if (!stepIds.has(id))
        problems.push({ path: `${base}.off[${j}]`, message: `there is no step ${id}` });
    });
    for (const [slot, ref] of Object.entries(preset.fills ?? {})) {
      const open = technique.slots.includes(slot) ? slots.get(slot) : undefined;
      const problem = open
        ? fillProblem(open.iface, slot, ref, `${base}.fills.${slot}`, open.kind)
        : {
            path: `${base}.fills.${slot}`,
            message: `the slot ${slot} is not open in this technique`,
          };
      if (problem) problems.push(problem);
    }
    for (const key of Object.keys(preset.settings ?? {})) {
      const [head] = key.split('.');
      if (!(key in declared) && !(head !== undefined && stepIds.has(head) && key.includes('.')))
        problems.push({
          path: `${base}.settings.${key}`,
          message: `${key} is neither a declared setting nor a step param`,
        });
    }
  });
  if (problems.length > 0) return problems;
  return (technique?.presets ?? []).flatMap((preset, i) => {
    const compiled = resolveTechnique(definition as TechniqueDefinition, preset, {});
    return compiled.ok
      ? []
      : compiled.errors.map((e) => ({ ...e, path: `spec.technique.presets[${i}].${e.path}` }));
  });
};

/** Problems in a service's preset and fills for this technique. */
export const checkTechniqueBinding = (
  definition: TechniqueDefinition,
  binding: unknown,
): TechniqueProblem[] => {
  const parsed = techniqueBinding.safeParse(stripFlow(binding));
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
  const { preset, fills } = parsed.data;
  const problems: TechniqueProblem[] = [];
  if (preset !== undefined && !definition.spec.technique.presets.some((p) => p.id === preset))
    problems.push({ path: 'preset', message: `${preset} is not a preset of this technique` });
  const slots = slotsOf(definition.spec.steps);
  for (const [slot, ref] of Object.entries(fills ?? {})) {
    if (!definition.spec.technique.slots.includes(slot)) {
      problems.push({
        path: `fills.${slot}`,
        message: `the slot ${slot} is not open in this technique`,
      });
      continue;
    }
    const open = slots.get(slot);
    const problem = fillProblem(open?.iface ?? '', slot, ref, `fills.${slot}`, open?.kind);
    if (problem) problems.push(problem);
  }
  if (parsed.data.answer)
    problems.push(...answerProblems(parsed.data.answer, definition.spec.technique.limits));
  return problems;
};

const answerProblems = (
  answer: BindingAnswer,
  limits: TechniqueLimits | undefined,
): TechniqueProblem[] => {
  const problems: TechniqueProblem[] = [];
  const notOpen = (path: string) =>
    problems.push({ path, message: `the technique does not let a service change ${path}` });
  const above = (path: string, max: number) =>
    problems.push({ path, message: `${path} may be at most ${max} for this technique` });
  if (answer.maxTokens !== undefined) {
    if (limits?.maxTokens === undefined) notOpen('answer.maxTokens');
    else if (answer.maxTokens > limits.maxTokens) above('answer.maxTokens', limits.maxTokens);
  }
  if (answer.citeBy !== undefined && !limits?.citeBy?.includes(answer.citeBy))
    problems.push({
      path: 'answer.citeBy',
      message: limits?.citeBy
        ? `answer.citeBy must be one of ${limits.citeBy.join(', ')} for this technique`
        : 'the technique does not let a service change answer.citeBy',
    });
  if (answer.sayWhenCut !== undefined && limits?.sayWhenCut !== true) notOpen('answer.sayWhenCut');
  for (const [key, value] of Object.entries(answer.budget ?? {})) {
    const max = limits?.budget?.[key as keyof NonNullable<TechniqueLimits['budget']>];
    if (value === undefined) continue;
    if (max === undefined) notOpen(`answer.budget.${key}`);
    else if (value > max) above(`answer.budget.${key}`, max);
  }
  return problems;
};

const bindingKeys = ['preset', 'fills', 'serviceInstructions', 'answer', 'models'] as const;

const stripFlow = (binding: unknown) => {
  if (!binding || typeof binding !== 'object') return binding ?? {};
  const given = binding as Record<string, unknown>;
  return Object.fromEntries(
    bindingKeys.flatMap((key) => (given[key] === undefined ? [] : [[key, given[key]]])),
  );
};

type BindingAnswerBudget = NonNullable<BindingAnswer['budget']>;

export type BindingOverrides = Pick<TechniqueBinding, 'serviceInstructions' | 'answer' | 'models'>;

export const bindingOverridesOf = (config: unknown): BindingOverrides => {
  const given = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  return Object.fromEntries(
    (['serviceInstructions', 'answer', 'models'] as const).flatMap((key) =>
      given[key] === undefined ? [] : [[key, given[key]]],
    ),
  ) as BindingOverrides;
};

export const subflowOverrides = (
  definition: StepFlowDefinition,
  overrides: BindingOverrides,
): BindingOverrides => {
  const limits = definition.spec.technique?.limits;
  const answer = overrides.answer ?? {};
  const capped = (value: number | undefined, max: number | undefined) =>
    value === undefined || max === undefined ? undefined : Math.min(value, max);
  const budget = Object.fromEntries(
    Object.entries(answer.budget ?? {}).flatMap(([key, value]) => {
      const kept = capped(value, limits?.budget?.[key as keyof BindingAnswerBudget]);
      return kept === undefined ? [] : [[key, kept]];
    }),
  );
  const maxTokens = capped(answer.maxTokens, limits?.maxTokens);
  const within: BindingAnswer = {
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(answer.citeBy !== undefined && limits?.citeBy?.includes(answer.citeBy)
      ? { citeBy: answer.citeBy }
      : {}),
    ...(answer.sayWhenCut !== undefined && limits?.sayWhenCut === true
      ? { sayWhenCut: answer.sayWhenCut }
      : {}),
    ...(Object.keys(budget).length > 0 ? { budget } : {}),
  };
  return {
    ...(overrides.serviceInstructions
      ? { serviceInstructions: overrides.serviceInstructions }
      : {}),
    ...(Object.keys(within).length > 0 ? { answer: within } : {}),
  };
};

export const takesBindingKeys = (config: unknown) =>
  config !== null &&
  typeof config === 'object' &&
  bindingKeys.some((key) => (config as Record<string, unknown>)[key] !== undefined);

export const defaultPreset = (technique: TechniqueSpec): TechniquePreset =>
  technique.presets.find((p) => p.default) ?? (technique.presets[0] as TechniquePreset);

const setPath = (target: Record<string, unknown>, path: string[], value: unknown) => {
  const [head, ...rest] = path;
  if (head === undefined) return;
  if (rest.length === 0) {
    target[head] = value;
    return;
  }
  const inner = target[head];
  const next = inner && typeof inner === 'object' ? { ...(inner as Record<string, unknown>) } : {};
  target[head] = next;
  setPath(next, rest, value);
};

/** Resolves a technique for one preset and set of fills into the steps the step-flow runtime runs. */
export const compileTechnique = (
  definition: StepFlowDefinition,
  preset?: string,
  fills?: SlotFills,
  overrides: BindingOverrides = {},
): CompileResult => {
  if (!isTechnique(definition))
    return { ok: false, errors: [{ path: 'spec.technique', message: 'not a technique' }] };
  const errors = [
    ...checkTechnique(definition),
    ...checkTechniqueBinding(definition, { preset, fills, ...overrides }),
  ];
  if (errors.length > 0) return { ok: false, errors };
  const technique = definition.spec.technique;
  const chosen = technique.presets.find((p) => p.id === preset) ?? defaultPreset(technique);
  return resolveTechnique(definition, chosen, slotFills.parse(fills ?? {}), overrides);
};

const after = (own: unknown, service: string) =>
  typeof own === 'string' && own.trim() ? `${own.trim()}\n\n${service}` : service;

const layered = (own: unknown, service: string): unknown =>
  own && typeof own === 'object' && !Array.isArray(own)
    ? Object.fromEntries(
        Object.entries(own as Record<string, unknown>).map(([language, text]) => [
          language,
          after(text, service),
        ]),
      )
    : after(own, service);

const withOverrides = (
  params: Record<string, unknown>,
  overrides: BindingOverrides,
): Record<string, unknown> => {
  const next = { ...params };
  const record = (value: unknown) =>
    value && typeof value === 'object' ? { ...(value as Record<string, unknown>) } : {};
  if (overrides.serviceInstructions) {
    next.instructions = layered(next.instructions, overrides.serviceInstructions);
    next.advanced = { ...record(next.advanced), instructionsInAnswer: true };
  }
  const answer = overrides.answer;
  if (answer?.maxTokens !== undefined || answer?.citeBy !== undefined)
    next.writer = {
      ...record(next.writer),
      ...(answer.maxTokens !== undefined ? { maxTokens: answer.maxTokens } : {}),
      ...(answer.citeBy !== undefined ? { citeBy: answer.citeBy } : {}),
    };
  if (answer?.budget) {
    const stop = record(next.stop);
    next.stop = { ...stop, budget: { ...record(stop.budget), ...answer.budget } };
  }
  if (answer?.sayWhenCut !== undefined)
    next.advanced = { ...record(next.advanced), strictAnswers: answer.sayWhenCut };
  return next;
};

export const refineBlockRef = 'refine@1';

export const withRefineOverrides = (
  params: Record<string, unknown>,
  overrides: BindingOverrides,
): Record<string, unknown> => ({
  ...params,
  ...(overrides.serviceInstructions
    ? {
        instructions:
          typeof params.instructions === 'string' && params.instructions.trim()
            ? after(params.instructions, overrides.serviceInstructions)
            : overrides.serviceInstructions,
      }
    : {}),
  ...(overrides.answer?.maxTokens !== undefined ? { maxTokens: overrides.answer.maxTokens } : {}),
});

const problemsOf = (error: unknown): TechniqueProblem[] =>
  error instanceof z.ZodError
    ? error.issues.map((issue) => ({
        path: ['params', ...issue.path.map(String)].join('.'),
        message: issue.message,
      }))
    : [{ path: 'settings', message: error instanceof Error ? error.message : String(error) }];

const resolveTechnique = (
  definition: TechniqueDefinition,
  chosen: TechniquePreset,
  callerFills: SlotFills,
  overrides: BindingOverrides = {},
): CompileResult => {
  const technique = definition.spec.technique;
  const slots = slotsOf(definition.spec.steps);
  const effective = Object.fromEntries(
    technique.slots.map((slot) => [
      slot,
      callerFills[slot] ?? chosen.fills?.[slot] ?? slots.get(slot)?.default ?? '',
    ]),
  );
  const off = new Set(chosen.off ?? []);
  const stepSettings = Object.entries(chosen.settings ?? {}).filter(([key]) => key.includes('.'));
  const skipped: string[] = [];
  const agents: Record<string, Record<string, unknown>> = {};

  const resolve = (steps: FlowStep[]): FlowStep[] =>
    steps.flatMap((step): FlowStep[] => {
      if (off.has(step.id)) {
        skipped.push(step.id);
        return [];
      }
      let next: FlowStep = { ...step };
      const own = stepSettings.filter(([key]) => key.split('.')[0] === step.id);
      if (own.length > 0) {
        const params = { ...(next.params ?? {}) };
        for (const [key, value] of own) setPath(params, key.split('.').slice(1), value);
        next.params = params;
      }
      if (next.slot) {
        const ref = effective[next.slot.id] ?? next.slot.default;
        const option = slotOption(next.slot.iface, ref);
        const rest = { ...next };
        delete rest.slot;
        next = {
          ...rest,
          block: option?.step?.block,
          params: { ...option?.step?.params, ...rest.params },
        };
      }
      if (next.block === agentBlockRef || next.subflow) {
        const merged = {
          ...next.fills,
          ...Object.fromEntries(Object.entries(effective).filter(([slot]) => slot in agentSlots)),
        };
        if (Object.keys(merged).length > 0) next.fills = merged;
      }
      if (next.block === agentBlockRef) {
        if (Object.keys(overrides).length > 0)
          next.params = withOverrides(next.params ?? {}, overrides);
        agents[next.id] = agentLoopConfigOf(agent2Params.parse(next.params ?? {}), next.fills);
      }
      if (next.block === refineBlockRef)
        next.params = withRefineOverrides(next.params ?? {}, overrides);
      if (next.repeat) next.repeat = { ...next.repeat, steps: resolve(next.repeat.steps) };
      if (next.forEach) next.forEach = { ...next.forEach, steps: resolve(next.forEach.steps) };
      if (next.cases) next.cases = next.cases.map((c) => ({ ...c, steps: resolve(c.steps) }));
      if (next.else) next.else = resolve(next.else);
      return [next];
    });

  let steps: FlowStep[];
  try {
    steps = resolve(definition.spec.steps);
  } catch (error) {
    return { ok: false, errors: problemsOf(error) };
  }
  const flow = `${definition.metadata.id}@${definition.metadata.version ?? 1}`;
  return {
    ok: true,
    value: {
      config: {
        flow,
        preset: chosen.id,
        ...(Object.keys(callerFills).length > 0 ? { fills: callerFills } : {}),
        ...overrides,
      },
      preset: chosen,
      fills: effective,
      steps,
      skipped,
      agents,
      models:
        chosen.models || overrides.models ? { ...chosen.models, ...overrides.models } : undefined,
      budget: chosen.budget,
      residency: chosen.residency,
      guarantees: techniqueGuarantees,
    },
  };
};
