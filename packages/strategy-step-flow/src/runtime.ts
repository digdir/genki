import {
  figureOf,
  figuresOf,
  figuresPart,
  maxFiguresPerAnswer,
  planFrom,
  planOf,
  planPart,
  textPart,
  type Figure,
  type Input,
  type Part,
  type ResearchPlan,
} from '@genai/contracts';
import {
  agentBlockRef,
  bindingOverridesOf,
  compileTechnique,
  flowSettingsWithDefaults,
  isCoveredUntil,
  isTechnique,
  refineBlockRef,
  subflowOverrides,
  takesBindingKeys,
  techniqueBindingShape,
  withRefineOverrides,
  type BindingOverrides,
  type CompiledTechnique,
  type CoveredUntil,
  type FlowStep,
  type SlotFills,
  type StepFlowDefinition,
} from '@genai/definitions';
import {
  isMediaRef,
  mediaAttachments,
  mediaIdOf,
  mediaPart,
  mediaRefKind,
  mediaRefsIn,
  type Emitted,
  type InvocationContext,
  type MediaRef,
  type Strategy,
  withoutSteering,
  withSteering,
} from '@genai/kernel';
import { languageInstructionsConfig, untrustedData } from '@genai/port-model';
import {
  covers,
  questionLanguage,
  uncoveredNote,
  uncoveredQuestions,
} from '@genai/strategy-agent-loop';
import { z } from 'zod';
import { isPause, type BlockRegistry, type FlowRuntimeConfig } from './blocks.js';
import { StepFailure } from './blocks/model.js';
import { SOURCES_MIME } from './blocks/retrieval.js';
import { isTable, isYearColumn, TABLE_MIME, tableCsv } from './blocks/table.js';
import {
  evaluateCondition,
  render,
  resolvePath,
  sameValue,
  type Scope,
  type StepRecord,
} from './expressions.js';
import type { AgentSettings, FlowRetrievalFactory, FlowServices } from './services.js';

export const stepFlowConfig = z.strictObject({
  flow: z.string().regex(/^[a-z0-9][a-z0-9.-]*@\d+(\.\d+)*$/, 'must be a versioned flow reference'),
  vars: z.record(z.string(), z.unknown()).default({}),
  settings: z.record(z.string(), z.unknown()).optional(),
  result: z.string().min(1).optional(),
  maxSteps: z.number().int().positive().max(10_000).optional(),
  concurrency: z.number().int().min(1).max(16).optional(),
  languageInstructions: languageInstructionsConfig.optional(),
  ...techniqueBindingShape,
});

export type StepFlowConfig = z.infer<typeof stepFlowConfig>;

export const stepFlowRuntimeConfig = z.looseObject({ strategy: stepFlowConfig });

export type FlowResolver = (
  ref: string,
  owner: string,
) => StepFlowDefinition | undefined | Promise<StepFlowDefinition | undefined>;

export interface StepFlowOptions {
  blocks: BlockRegistry;
  flows: FlowResolver;
  retrieval?: FlowRetrievalFactory;
  agent?: Strategy<unknown>;
  agentSettings?: AgentSettings;
  now?: () => Date;
  maxSteps?: number;
  maxDepth?: number;
  concurrency?: number;
  describedOperations?: boolean;
}

interface Progress {
  version: 1;
  input: Input;
  done: Record<string, StepRecord>;
  pending?: string;
  executed: number;
}

const progressSchema = z.looseObject({
  version: z.literal(1),
  input: z.looseObject({}),
  done: z.record(z.string(), z.looseObject({ status: z.enum(['done', 'skipped', 'defaulted']) })),
  pending: z.string().optional(),
  executed: z.number().int().nonnegative(),
});

const failureCode = (error: unknown): string | undefined => {
  for (let e = error; e instanceof Error; e = e.cause) if (e instanceof StepFailure) return e.code;
  return undefined;
};

const frameStep = (step: string, text: string) => untrustedData(`step:${step}`, text);

class Paused extends Error {}

class BudgetExceeded extends Error {}

export const defaultConcurrency = 4;

export const tailShare = 0.25;

type Stop = 'deadline' | 'budget';

interface Item {
  index: number;
  count: number;
}

const withItem = (event: Emitted, item: Item | undefined): Emitted => {
  if (!item || event.type !== 'kernel.notice') return event;
  const data = event.data;
  if (typeof data !== 'object' || data === null || Array.isArray(data) || 'item' in data)
    return event;
  return { ...event, data: { ...data, item: item.index, items: item.count } };
};

async function* tagged<T>(
  run: AsyncGenerator<Emitted, T>,
  item: Item | undefined,
): AsyncGenerator<Emitted, T> {
  if (!item) return yield* run;
  let next = await run.next();
  while (!next.done) {
    yield withItem(next.value, item);
    next = await run.next();
  }
  return next.value;
}

type Pulled<T> = { at: number; next: IteratorResult<Emitted, T> } | { at: number; error: unknown };

async function* together<T>(
  count: number,
  limit: number,
  start: (at: number) => AsyncGenerator<Emitted, T>,
): AsyncGenerator<Emitted, T[]> {
  const values: T[] = new Array<T>(count);
  const running = new Map<number, { run: AsyncGenerator<Emitted, T>; pull: Promise<Pulled<T>> }>();
  const pull = (at: number, run: AsyncGenerator<Emitted, T>) =>
    run.next().then(
      (next): Pulled<T> => ({ at, next }),
      (error: unknown): Pulled<T> => ({ at, error }),
    );
  let started = 0;
  const fill = () => {
    while (running.size < limit && started < count) {
      const at = started;
      started += 1;
      const run = start(at);
      running.set(at, { run, pull: pull(at, run) });
    }
  };
  try {
    fill();
    while (running.size > 0) {
      const pulled = await Promise.race([...running.values()].map((r) => r.pull));
      const run = running.get(pulled.at)?.run as AsyncGenerator<Emitted, T>;
      running.delete(pulled.at);
      if ('error' in pulled) throw pulled.error;
      if (pulled.next.done) {
        values[pulled.at] = pulled.next.value;
        fill();
        continue;
      }
      yield pulled.next.value;
      running.set(pulled.at, { run, pull: pull(pulled.at, run) });
    }
    return values;
  } finally {
    await Promise.all(
      [...running.values()].map(async ({ run, pull: pending }) => {
        await pending;
        await run.return(undefined as T).catch(() => undefined);
      }),
    );
  }
}

/** A technique resolved for one preset and its fills; refuses one the runtime cannot run. */
export const resolveTechnique = (
  flow: StepFlowDefinition,
  preset?: string,
  fills?: SlotFills,
  overrides?: BindingOverrides,
): CompiledTechnique => {
  const compiled = compileTechnique(flow, preset, fills, overrides);
  if (!compiled.ok)
    throw new Error(
      `technique ${flow.metadata.id} cannot run: ${compiled.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    );
  return compiled.value;
};

const withPresetModels = (
  config: FlowRuntimeConfig,
  models: CompiledTechnique['models'],
): FlowRuntimeConfig => {
  const { primary, ...roles } = models ?? {};
  if (!primary && Object.keys(roles).length === 0) return config;
  const model = (config.model ?? {}) as NonNullable<FlowRuntimeConfig['model']> & {
    roles?: Record<string, string>;
  };
  return {
    ...config,
    model: {
      ...model,
      ...(primary ? { primary } : {}),
      ...(Object.keys(roles).length ? { roles: { ...model.roles, ...roles } } : {}),
    },
  };
};

const presetSkipped = (step: string, name: string | undefined): Emitted => ({
  type: 'kernel.notice',
  data: {
    kind: 'step',
    step,
    ...(name ? { name } : {}),
    path: step,
    status: 'skipped',
    reason: 'preset',
  },
});

const stepNames = (steps: FlowStep[], names = new Map<string, string>()) => {
  for (const step of steps) {
    if (step.name) names.set(step.id, step.name);
    for (const nested of [
      step.repeat?.steps,
      step.forEach?.steps,
      ...(step.cases ?? []).map((c) => c.steps),
      step.else,
    ])
      if (nested) stepNames(nested, names);
  }
  return names;
};

const techniqueRan = (flow: StepFlowDefinition, ref: string, preset: string): Emitted => ({
  type: 'kernel.notice',
  data: {
    kind: 'technique',
    technique: ref,
    ...(flow.metadata.name ? { name: flow.metadata.name } : {}),
    preset,
  },
});

const fileRefs = (input: Input): MediaRef[] =>
  (input.parts ?? []).flatMap((p) => {
    const ref = p.body.kind === 'blob' ? p.body.ref : undefined;
    const meta = p.meta ?? {};
    if (ref?.kind !== 'blob' || !ref.tenant || typeof meta.sha256 !== 'string') return [];
    return [
      {
        kind: mediaRefKind,
        mediaType: p.mime.split(';')[0]?.trim().toLowerCase() ?? p.mime,
        bytes: typeof meta.size === 'number' ? meta.size : 0,
        sha256: meta.sha256,
        tenant: ref.tenant,
        path: ref.id,
      },
    ];
  });

/** A caller's data without media references, which only the platform makes (ADR 0077), and nothing past 32 levels. */
const withoutMediaRefs = (value: unknown, depth = 0): unknown => {
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 32) return undefined;
  if (Array.isArray(value))
    return value.filter((v) => !isMediaRef(v)).map((v) => withoutMediaRefs(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => !isMediaRef(v))
      .map(([k, v]) => [k, withoutMediaRefs(v, depth + 1)]),
  );
};

const inputScope = (input: Input): Record<string, unknown> => {
  const given =
    typeof input.data === 'object' && input.data !== null && !Array.isArray(input.data)
      ? (withoutMediaRefs(input.data) as Record<string, unknown>)
      : {};
  // input.files comes only from the run's own file parts, never from the caller's data.
  const data = Object.fromEntries(Object.entries(given).filter(([key]) => key !== 'files'));
  const text = (input.parts ?? [])
    .flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : []))
    .join('\n')
    .trim();
  const query = typeof data.query === 'string' && data.query.trim() ? data.query : text;
  const files = fileRefs(input);
  return {
    ...data,
    ...(files.length > 0 ? { files } : {}),
    query,
    text,
    history: Array.isArray(data.history) ? data.history : [],
    parts: input.parts ?? [],
  };
};

const withQuestion = (scope: Record<string, unknown>, declared: Record<string, unknown> = {}) => {
  const names = Object.keys(declared);
  const only = names.length === 1 ? names[0] : undefined;
  if (only === undefined || !scope.query) return scope;
  const given = scope[only];
  return given === undefined || given === '' ? { ...scope, [only]: scope.query } : scope;
};

export const resultParts = (value: unknown): Part[] => {
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') return [textPart(value)];
  if (isTable(value))
    return [
      { mime: TABLE_MIME, body: { kind: 'json', json: value } },
      { mime: 'text/csv', body: { kind: 'text', text: tableCsv(value) } },
    ];
  if (
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { parts?: unknown }).parts)
  )
    return (value as { parts: Part[] }).parts;
  return [{ mime: 'application/json', body: { kind: 'json', json: value } }];
};

const withMedia = (result: Part[], progress: Progress, tenant: string): Part[] => {
  const parts = result.filter((p) => mediaAttachments([p]).every((a) => a.tenant === tenant));
  const returned = new Set(mediaAttachments(parts).map((a) => a.path));
  const made = mediaRefsIn(Object.values(progress.done).map((r) => r.output)).filter(
    (ref) => ref.tenant === tenant && !returned.has(ref.path),
  );
  return made.length ? [...parts, ...made.map(mediaPart)] : parts;
};

const fieldOf = (output: unknown, field: string): unknown =>
  typeof output === 'object' && output !== null
    ? (output as Record<string, unknown>)[field]
    : undefined;

/** Adds the figures and the plan of the steps whose block declares a part, unless the result has them. */
export const withBlockParts = (result: Part[], records: readonly StepRecord[]): Part[] => {
  const done = records.filter((r) => r.status === 'done');
  const figures: Figure[] = figuresOf(result).length
    ? []
    : done
        .flatMap((r) => {
          const figure = r.part === 'figure' ? figureOf(fieldOf(r.output, 'figure')) : undefined;
          return figure ? [figure] : [];
        })
        .slice(0, maxFiguresPerAnswer);
  let plan: ResearchPlan | undefined;
  if (!planFrom(result))
    for (const r of done)
      plan ??= r.part === 'plan' ? planOf(fieldOf(r.output, 'plan')) : undefined;
  return [
    ...result,
    ...(figures.length ? [figuresPart(figures)] : []),
    ...(plan ? [planPart(plan)] : []),
  ];
};

const textFields = ['title', 'text', 'content', 'excerpt', 'quote', 'summary'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sourceText = (source: unknown): string =>
  typeof source === 'string'
    ? source
    : isRecord(source)
      ? textFields.flatMap((f) => (typeof source[f] === 'string' ? [source[f]] : [])).join('\n')
      : '';

const sourceKey = (source: unknown): string => {
  const id = isRecord(source) ? (source.chunkId ?? source.id) : undefined;
  return typeof id === 'string' ? `id:${id}` : JSON.stringify(source);
};

const supportedSources = (value: unknown): unknown[] =>
  (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).filter(
    (s) => !(isRecord(s) && s.supported === false) && sourceText(s).trim() !== '',
  );

export type Coverage = 'covered' | 'thin' | 'missing';

export const maxCoverageQuestionLength = 300;

export const coverageOf = (questions: readonly string[], sources: readonly unknown[]) =>
  questions.map((question) => {
    const documents = new Set(
      sources
        .filter((s) => covers(question, sourceText(s)))
        .map((s) => (isRecord(s) && typeof s.document === 'string' ? s.document : sourceKey(s))),
    ).size;
    const status: Coverage = documents === 0 ? 'missing' : documents === 1 ? 'thin' : 'covered';
    return { question: question.slice(0, maxCoverageQuestionLength), status, documents };
  });

const questionsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((q): q is string => typeof q === 'string' && q.trim() !== '')
    : [];

const languageOf = (config: FlowRuntimeConfig, question: unknown): 'nb' | 'en' => {
  const languages = (config as { languages?: unknown }).languages;
  const fallback = Array.isArray(languages) && languages[0] === 'en' ? 'en' : 'nb';
  const asked = typeof question === 'string' ? questionLanguage(question, fallback) : fallback;
  return asked === 'en' ? 'en' : 'nb';
};

const declined = (result: Part[]) => result.some((p) => p.meta?.noAnswer === true);

const citedTexts = (result: Part[]) =>
  result.flatMap((p) => {
    const sources =
      p.mime === SOURCES_MIME && p.body.kind === 'json'
        ? (p.body.json as { sources?: unknown }).sources
        : [];
    return Array.isArray(sources) ? sources.map(sourceText).filter(Boolean) : [];
  });

const filled = (cell: unknown) => cell !== null && cell !== undefined && String(cell).trim() !== '';

const metadataKeys = new Set(['document', 'entity']);

const testable = (label: string) => /[\p{L}\p{N}]{3,}/u.test(label);

const filledColumns = (result: Part[]) =>
  figuresOf(result).flatMap((figure) =>
    figure.table.columns
      .filter((column) => !metadataKeys.has(column.key) && !isYearColumn(column.label))
      .filter((column) => figure.table.rows.some((row) => filled(row[column.key])))
      .flatMap((column) => [column.label.nb, column.label.en].filter(testable)),
  );

export const withGaps = (
  result: Part[],
  gaps: readonly string[],
  language: 'nb' | 'en',
): Part[] => {
  if (declined(result)) return result;
  const text = result.flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : [])).join('\n');
  const cited = citedTexts(result);
  const columns = filledColumns(result);
  const unnamed = [...new Set(gaps)].filter(
    (gap) =>
      !text.includes(gap) &&
      !covers(gap, text) &&
      !cited.some((source) => covers(gap, source)) &&
      !columns.some((label) => covers(label, gap)),
  );
  return unnamed.length
    ? [...result, textPart(`${text.trim() ? '\n\n' : ''}${uncoveredNote(unnamed, language)}`)]
    : result;
};

export interface RunBounds {
  rounds?: number;
  seconds?: number;
}

interface Round {
  microNok?: number;
  ms: number;
}

const matches = (when: unknown, value: unknown) =>
  Array.isArray(when) ? when.some((w) => sameValue(w, value)) : sameValue(when, value);

const actionOf = (step: FlowStep) =>
  step.block
    ? 'block'
    : step.repeat
      ? 'repeat'
      : step.forEach
        ? 'forEach'
        : step.switchOn
          ? 'switchOn'
          : 'subflow';

interface Frame {
  steps: Record<string, StepRecord>;
  input: Record<string, unknown>;
  vars: Record<string, unknown>;
  flows: string[];
  item?: Item;
  after?: Typical;
}

interface Typical {
  ms: number;
  open: boolean;
}

const none: Typical = { ms: 0, open: false };

const plus = (a: Typical, b: Typical): Typical => ({ ms: a.ms + b.ms, open: a.open || b.open });

class Runner {
  constructor(
    private readonly ctx: InvocationContext,
    private readonly config: FlowRuntimeConfig,
    private readonly strategy: StepFlowConfig,
    private readonly options: StepFlowOptions,
    private readonly services: FlowServices,
    private readonly progress: Progress,
    private readonly resumed: Input | undefined,
    private readonly settings: Record<string, unknown>,
    private readonly inTechnique: boolean,
    private readonly capsKroner = false,
    private readonly bounds: RunBounds = {},
  ) {
    this.started = services.now().getTime();
    this.startLeft = capsKroner ? ctx.budget.remaining()?.costMicroNok : undefined;
  }

  private readonly started: number;

  private readonly startLeft: number | undefined;

  private reserveMs(after: Typical | undefined) {
    const seconds = this.bounds.seconds;
    if (!after) return 0;
    return after.ms + (after.open && seconds !== undefined ? seconds * 1000 * tailShare : 0);
  }

  private itemGate(after: Typical | undefined) {
    const reserve = this.reserveMs(after);
    const leftAt = this.capsKroner ? this.leftMicroNok() : undefined;
    let started = 0;
    let longest = 0;
    const admit = (): Stop | undefined => {
      const seconds = this.bounds.seconds;
      if (
        seconds !== undefined &&
        this.services.now().getTime() - this.started + longest + reserve > seconds * 1000
      )
        return 'deadline';
      const left = this.leftMicroNok();
      if (this.capsKroner && started > 0 && leftAt !== undefined && left !== undefined) {
        const each = (leftAt - left) / started;
        if (left - each < (this.startLeft ?? 0) * tailShare) return 'budget';
      }
      started += 1;
      return undefined;
    };
    const finished = (ms: number) => {
      longest = Math.max(longest, ms);
    };
    return { admit, finished };
  }

  private leftMicroNok(): number | undefined {
    return this.ctx.budget.remaining()?.costMicroNok;
  }

  private roomFor(last: Round | undefined, after = 0): boolean {
    if (!last) return true;
    const left = this.leftMicroNok();
    if (left !== undefined && left < Math.max(last.microNok ?? 0, 1)) return false;
    const seconds = this.bounds.seconds;
    return (
      seconds === undefined ||
      this.services.now().getTime() - this.started + last.ms + after <= seconds * 1000
    );
  }

  private async *round(
    steps: FlowStep[],
    frame: Frame,
    path: string,
  ): AsyncGenerator<Emitted, { value: unknown; round: Round }> {
    const kr = this.leftMicroNok();
    const at = this.services.now().getTime();
    const value: unknown = yield* this.runSteps(steps, frame, path);
    const after = this.leftMicroNok();
    const ms = this.services.now().getTime() - at;
    return {
      value,
      round: { ms, ...(kr !== undefined && after !== undefined ? { microNok: kr - after } : {}) },
    };
  }

  private get owner() {
    return this.config.model?.tenant ?? this.ctx.tenant;
  }

  private get maxSteps() {
    return this.strategy.maxSteps ?? this.options.maxSteps ?? 200;
  }

  private scope(frame: Frame): Scope {
    return {
      input: frame.input,
      config: this.config,
      settings: this.settings,
      vars: frame.vars,
      steps: frame.steps,
    };
  }

  private saving: Promise<void> = Promise.resolve();

  private save(): Promise<void> {
    const next = this.saving.then(() => this.ctx.state.checkpoint(this.progress));
    this.saving = next.catch(() => undefined);
    return next;
  }

  private get concurrency() {
    return this.strategy.concurrency ?? this.options.concurrency ?? defaultConcurrency;
  }

  private runsTogether(steps: FlowStep[]): boolean {
    return steps.every((step) => {
      if (step.subflow) return false;
      if (step.block) {
        const block = this.options.blocks.get(step.block);
        return !block?.pauses && (step.params as { stream?: unknown } | undefined)?.stream !== true;
      }
      return [
        ...(step.repeat?.steps ?? []),
        ...(step.forEach?.steps ?? []),
        ...(step.cases ?? []).flatMap((c) => c.steps),
        ...(step.else ?? []),
      ].every((inner) => this.runsTogether([inner]));
    });
  }

  async *runFlow(
    flow: StepFlowDefinition,
    frame: Frame,
    path: string,
  ): AsyncGenerator<Emitted, unknown> {
    return yield* this.runSteps(flow.spec.steps, frame, path);
  }

  private async *runSteps(
    steps: FlowStep[],
    frame: Frame,
    path: string,
  ): AsyncGenerator<Emitted, unknown> {
    let last: unknown;
    for (const [i, step] of steps.entries()) {
      const after = plus(frame.after ?? none, this.typicalMs(steps.slice(i + 1)));
      last = yield* this.runStep(step, { ...frame, after }, path);
    }
    return last;
  }

  private typicalMs(steps: FlowStep[]): Typical {
    return steps.reduce((sum, step) => plus(sum, this.stepMs(step)), none);
  }

  private stepMs(step: FlowStep): Typical {
    if (step.block) {
      const seconds = this.options.blocks
        .get(step.block)
        ?.seconds?.((step.params ?? {}) as Record<string, unknown>);
      return seconds === undefined ? { ms: 0, open: true } : { ms: seconds * 1000, open: false };
    }
    if (step.repeat) return this.typicalMs(step.repeat.steps);
    if (step.forEach) return this.typicalMs(step.forEach.steps);
    if (step.switchOn) {
      const branches = [...(step.cases ?? []).map((c) => c.steps), step.else ?? []].map((steps) =>
        this.typicalMs(steps),
      );
      return {
        ms: Math.max(0, ...branches.map((b) => b.ms)),
        open: branches.some((b) => b.open),
      };
    }
    return { ms: 0, open: true };
  }

  private async *runStep(
    step: FlowStep,
    frame: Frame,
    path: string,
  ): AsyncGenerator<Emitted, unknown> {
    if (this.ctx.signal.aborted) throw new Error('the flow was cancelled');
    const key = `${path}${step.id}`;
    const cached = this.progress.done[key];
    if (cached) {
      frame.steps[step.id] = cached;
      return cached.output;
    }
    const action = actionOf(step);
    const started = Date.now();
    yield this.notice(step, key, action, 'started', frame.item);
    let record: StepRecord;
    if (step.block) record = yield* this.runBlock(step, frame, key);
    else if (step.repeat) record = yield* this.runRepeat(step, frame, key);
    else if (step.forEach) record = yield* this.runForEach(step, frame, key);
    else if (step.switchOn) record = yield* this.runSwitch(step, frame, key);
    else record = yield* this.runSubflow(step, frame, key);
    frame.steps[step.id] = record;
    this.progress.done[key] = record;
    await this.save();
    const media = step.block
      ? mediaRefsIn(record.output).filter((ref) => ref.tenant === this.ctx.tenant)
      : [];
    yield this.notice(step, key, action, record.status, frame.item, Date.now() - started, media);
    return record.output;
  }

  private notice(
    step: FlowStep,
    key: string,
    action: string,
    status: string,
    item: Item | undefined,
    ms?: number,
    media: MediaRef[] = [],
  ): Emitted {
    return {
      type: 'kernel.notice',
      data: {
        kind: 'step',
        step: step.id,
        ...(step.name ? { name: step.name } : {}),
        path: key,
        action,
        ...(step.block ? { block: step.block } : {}),
        status,
        ...(item ? { item: item.index, items: item.count } : {}),
        ...(ms === undefined ? {} : { ms }),
        ...(media.length
          ? {
              media: media.map((m) => ({
                id: mediaIdOf(m.path),
                mediaType: m.mediaType,
                bytes: m.bytes,
              })),
            }
          : {}),
      },
    };
  }

  private async *runBlock(
    step: FlowStep,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const ref = step.block as string;
    const block = this.options.blocks.get(ref);
    if (!block) throw new Error(`step ${step.id} uses unknown building block ${ref}`);
    try {
      this.progress.executed += 1;
      if (this.progress.executed > this.maxSteps)
        throw new BudgetExceeded(`the flow ran more than ${this.maxSteps} steps`);
      const scope = this.scope(frame);
      const input = block.input.parse(
        render(step.input ?? {}, scope, block.framesStepText ? frameStep : undefined),
      );
      const params = block.params.parse(
        render(
          ref === agentBlockRef && step.fills
            ? { ...step.params, fills: step.fills }
            : (step.params ?? {}),
          scope,
        ),
      );
      const resuming = this.progress.pending === key && this.resumed;
      const output: unknown = yield* tagged(
        block.run(
          {
            invocation: this.ctx,
            config: this.config,
            services: this.services,
            step: step.id,
            input: frame.input,
            ...(resuming
              ? {
                  resumed: {
                    response: withoutMediaRefs(this.resumed?.data),
                    parts: this.resumed?.parts ?? [],
                  },
                }
              : {}),
          },
          input,
          params,
        ),
        frame.item,
      );
      if (resuming) delete this.progress.pending;
      if (isPause(output)) {
        this.progress.pending = key;
        this.progress.executed -= 1;
        await this.save();
        yield {
          type: 'kernel.interrupt',
          data: {
            id: output.pause.id ?? `step:${key}`,
            reason: output.pause.reason,
            prompt: output.pause.prompt,
          },
        };
        throw new Paused();
      }
      const checked = block.output.safeParse(output);
      if (!checked.success)
        throw new Error(`block ${ref} returned an output that does not match its contract`);
      return { status: 'done', output, ...(block.part ? { part: block.part } : {}) };
    } catch (error) {
      if (error instanceof Paused || error instanceof BudgetExceeded || this.ctx.signal.aborted)
        throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (step.onError === 'skip') {
        yield {
          type: 'kernel.notice',
          data: {
            kind: 'step',
            step: step.id,
            ...(step.name ? { name: step.name } : {}),
            path: key,
            status: 'failed',
            error: message,
          },
        };
        return { status: 'skipped', output: null };
      }
      if (step.onError === 'use-default') {
        yield {
          type: 'kernel.notice',
          data: {
            kind: 'step',
            step: step.id,
            ...(step.name ? { name: step.name } : {}),
            path: key,
            status: 'failed',
            error: message,
          },
        };
        return { status: 'defaulted', output: step.default };
      }
      throw new Error(`step ${step.id} failed: ${message}`, { cause: error });
    }
  }

  private async *runRepeat(
    step: FlowStep,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const repeat = step.repeat as NonNullable<FlowStep['repeat']>;
    const max = Math.min(repeat.max, this.bounds.rounds ?? repeat.max);
    if (isCoveredUntil(repeat.until))
      return yield* this.runUntilCovered(step, repeat.until, max, frame, key);
    const until = repeat.until;
    const iterations: unknown[] = [];
    let met = false;
    let last: Round | undefined;
    for (let i = 0; i < max && !met && this.roomFor(last, frame.after?.ms); i += 1) {
      const vars = { ...frame.vars, loop: { index: i, previous: iterations.at(-1) ?? null } };
      const inner: Frame = { ...frame, vars };
      const done = yield* this.round(repeat.steps, inner, `${key}#${i}/`);
      iterations.push(done.value);
      last = done.round;
      met = evaluateCondition(until, this.scope(inner));
    }
    return {
      status: 'done',
      output: { iterations, last: iterations.at(-1) ?? null, exhausted: !met },
    };
  }

  private async *runUntilCovered(
    step: FlowStep,
    until: CoveredUntil,
    max: number,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const questions = questionsOf(resolvePath(until.covered, this.scope(frame)));
    const sources = new Map<string, unknown>();
    const gather = (scope: Scope) => {
      for (const source of supportedSources(resolvePath(until.sources, scope)))
        if (!sources.has(sourceKey(source))) sources.set(sourceKey(source), source);
    };
    const missingNow = () => uncoveredQuestions(questions, [...sources.values()].map(sourceText));
    const steps = (step.repeat as NonNullable<FlowStep['repeat']>).steps;
    const covered = (round: number): Emitted => ({
      type: 'kernel.notice',
      data: {
        kind: 'coverage',
        step: step.id,
        ...(step.name ? { name: step.name } : {}),
        path: key,
        round,
        coverage: coverageOf(questions, [...sources.values()]),
      },
    });
    gather(this.scope(frame));
    const iterations: unknown[] = [];
    let missing = missingNow();
    let last: Round | undefined;
    let stopped: 'covered' | 'max' | 'budget' = 'covered';
    for (let i = 0; missing.length > 0; i += 1) {
      if (i >= max) {
        stopped = 'max';
        break;
      }
      if (!this.roomFor(last, frame.after?.ms)) {
        stopped = 'budget';
        break;
      }
      const vars = {
        ...frame.vars,
        missing,
        loop: { index: i, previous: iterations.at(-1) ?? null },
      };
      const inner: Frame = { ...frame, vars };
      const done = yield* this.round(steps, inner, `${key}#${i}/`);
      iterations.push(done.value);
      last = done.round;
      gather(this.scope(inner));
      missing = missingNow();
      yield covered(i + 1);
    }
    if (iterations.length === 0 && questions.length > 0) yield covered(0);
    return {
      status: 'done',
      output: {
        iterations,
        last: iterations.at(-1) ?? null,
        exhausted: missing.length > 0,
        rounds: iterations.length,
        missing,
        sources: [...sources.values()],
        coverage: coverageOf(questions, [...sources.values()]),
        stopped,
      },
      ...(missing.length > 0 ? { gaps: missing } : {}),
    };
  }

  private async *runForEach(
    step: FlowStep,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const each = step.forEach as NonNullable<FlowStep['forEach']>;
    const items = resolvePath(each.in, this.scope(frame));
    if (!Array.isArray(items)) throw new Error(`step ${step.id}: ${each.in} is not a list`);
    const scopes = items.map(() => ({ ...frame.steps }));
    const gate = this.itemGate(frame.after);
    const runItem = (i: number) =>
      this.admitted(
        step,
        { ...frame, steps: scopes[i] ?? {}, item: { index: i, count: items.length } },
        key,
        items[i],
        i,
        gate,
      );
    const limit = this.runsTogether(each.steps) ? this.concurrency : 1;
    const outputs: unknown[] = yield* together(items.length, limit, runItem);
    Object.assign(frame.steps, scopes.at(-1));
    return { status: 'done', output: outputs };
  }

  private async *admitted(
    step: FlowStep,
    frame: Frame,
    key: string,
    item: unknown,
    i: number,
    gate: ReturnType<Runner['itemGate']>,
  ): AsyncGenerator<Emitted, unknown> {
    const stop = gate.admit();
    if (stop) {
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'step',
          step: step.id,
          ...(step.name ? { name: step.name } : {}),
          path: `${key}#${i}`,
          item: i,
          items: frame.item?.count ?? 0,
          status: 'skipped',
          reason: stop,
        },
      };
      return { skipped: true, code: stop };
    }
    const at = this.services.now().getTime();
    const output: unknown = yield* this.runItem(step, frame, key, item, i);
    gate.finished(this.services.now().getTime() - at);
    return output;
  }

  private async *runItem(
    step: FlowStep,
    frame: Frame,
    key: string,
    item: unknown,
    i: number,
  ): AsyncGenerator<Emitted, unknown> {
    const each = step.forEach as NonNullable<FlowStep['forEach']>;
    const vars = { ...frame.vars, [each.as]: item, loop: { index: i } };
    try {
      return yield* this.runSteps(each.steps, { ...frame, vars }, `${key}#${i}/`);
    } catch (error) {
      if (
        !step.onError ||
        step.onError === 'stop' ||
        error instanceof Paused ||
        error instanceof BudgetExceeded ||
        this.ctx.signal.aborted
      )
        throw error;
      const message = error instanceof Error ? error.message : String(error);
      const code = failureCode(error);
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'step',
          step: step.id,
          ...(step.name ? { name: step.name } : {}),
          path: `${key}#${i}`,
          item: i,
          ...(frame.item ? { items: frame.item.count } : {}),
          status: 'failed',
          error: message,
          ...(code ? { code } : {}),
        },
      };
      return step.onError === 'skip'
        ? { skipped: true, error: message, ...(code ? { code } : {}) }
        : step.default;
    }
  }

  private async *runSwitch(
    step: FlowStep,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const value = resolvePath(step.switchOn as string, this.scope(frame));
    const index = (step.cases ?? []).findIndex((c) => matches(c.when, value));
    const branch = index >= 0 ? step.cases?.[index]?.steps : step.else;
    if (!branch) return { status: 'skipped', output: null };
    const label = index >= 0 ? `case${index}` : 'else';
    return { status: 'done', output: yield* this.runSteps(branch, frame, `${key}:${label}/`) };
  }

  private async *runSubflow(
    step: FlowStep,
    frame: Frame,
    key: string,
  ): AsyncGenerator<Emitted, StepRecord> {
    const ref = step.subflow as string;
    if (frame.flows.includes(ref)) throw new Error(`step ${step.id}: flow ${ref} calls itself`);
    if (frame.flows.length >= (this.options.maxDepth ?? 8))
      throw new Error(`step ${step.id}: subflows are nested too deep`);
    const found = await this.options.flows(ref, this.owner);
    if (!found) throw new Error(`step ${step.id}: no step flow ${ref}`);
    if (isTechnique(found) && !this.inTechnique)
      throw new Error(
        `step ${step.id}: the technique ${ref} runs only inside a technique, where its guarantees hold`,
      );
    const flow = isTechnique(found) ? this.asTechnique(found, step.fills) : found;
    const input = step.input
      ? (render(step.input, this.scope(frame)) as Record<string, unknown>)
      : frame.input;
    const child: Frame = {
      steps: {},
      input: { ...frame.input, ...withoutSteering(input) },
      vars: frame.vars,
      flows: [...frame.flows, ref],
    };
    return { status: 'done', output: yield* this.runFlow(flow, child, `${key}>`) };
  }

  private asTechnique(flow: StepFlowDefinition, fills: SlotFills | undefined): StepFlowDefinition {
    const open = new Set(flow.spec.technique?.slots ?? []);
    const own = Object.fromEntries(Object.entries(fills ?? {}).filter(([slot]) => open.has(slot)));
    const compiled = resolveTechnique(
      flow,
      undefined,
      own,
      subflowOverrides(flow, bindingOverridesOf(this.strategy)),
    );
    return { ...flow, spec: { ...flow.spec, steps: compiled.steps } };
  }
}

const routesRefine = (steps: readonly FlowStep[]): boolean =>
  steps.some(
    (step) =>
      step.block === refineBlockRef ||
      routesRefine([
        ...(step.repeat?.steps ?? []),
        ...(step.forEach?.steps ?? []),
        ...(step.cases ?? []).flatMap((c) => c.steps),
        ...(step.else ?? []),
      ]),
  );

const refinedAnswer: FlowStep = {
  id: 'refined',
  block: 'answer@1',
  input: {
    text: '{{check.text ?? rewrite.fallback}}',
    chunks: '{{rewrite.sources}}',
    citations: '{{check.citations}}',
    meta: '{{check.meta}}',
  },
};

export const refineSteps = (overrides: BindingOverrides = {}): FlowStep[] => [
  {
    id: 'rewrite',
    block: refineBlockRef,
    input: { query: '{{input.query}}', refine: '{{input.refine}}' },
    params: withRefineOverrides({}, overrides),
  },
  {
    id: 'checked',
    switchOn: 'rewrite.chunks.length',
    cases: [
      {
        when: 0,
        steps: [{ id: 'uncovered', block: 'answer@1', input: { text: '{{rewrite.fallback}}' } }],
      },
    ],
    else: [
      {
        id: 'check',
        block: 'source-check@1',
        input: {
          text: '{{rewrite.text}}',
          chunks: '{{rewrite.chunks}}',
          query: '{{input.query}}',
          citeBy: '{{rewrite.citeBy}}',
          cut: '{{rewrite.cut}}',
        },
      },
      {
        id: 'shaped',
        switchOn: 'rewrite.citeBy',
        cases: [
          {
            when: 'excerpt',
            steps: [{ ...refinedAnswer, id: 'refined-excerpts', params: { sources: 'cited' } }],
          },
        ],
        else: [refinedAnswer],
      },
    ],
  },
];

const refineFlowRef = 'refine@1';

const refineFlow: StepFlowDefinition = {
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant: '000000000', id: 'refine' },
  spec: {
    purpose: 'Rewrite the previous answer from the excerpts it cited, without a new search',
    input: {},
    steps: refineSteps(),
  },
};

const runnerOf = (options: StepFlowOptions) => {
  const services: FlowServices = {
    now: options.now ?? (() => new Date()),
    ...(options.retrieval ? { retrieval: options.retrieval } : {}),
    ...(options.agent ? { agent: options.agent } : {}),
    ...(options.agentSettings ? { agentSettings: options.agentSettings } : {}),
  };

  async function* execute(
    ctx: InvocationContext,
    input: Input,
    raw: unknown,
    progress: Progress,
    resumed: Input | undefined,
    fixed?: StepFlowDefinition,
  ): AsyncGenerator<Emitted> {
    const config = stepFlowRuntimeConfig.parse(raw) as FlowRuntimeConfig & {
      strategy: StepFlowConfig;
    };
    const strategy = config.strategy;
    const found = fixed ?? (await options.flows(strategy.flow, config.model?.tenant ?? ctx.tenant));
    if (!found) throw new Error(`no step flow ${strategy.flow}`);
    if (!isTechnique(found) && takesBindingKeys(strategy))
      throw new Error(`${strategy.flow} is not a technique, so it takes no technique binding`);
    const technique = isTechnique(found)
      ? resolveTechnique(found, strategy.preset, strategy.fills, bindingOverridesOf(strategy))
      : undefined;
    const own = technique ? technique.steps : found.spec.steps;
    const refining =
      technique !== undefined && ctx.steering?.refine !== undefined && !routesRefine(own);
    const steps = refining ? refineSteps(bindingOverridesOf(strategy)) : own;
    const flow = { ...found, spec: { ...found.spec, steps } };
    const presetSettings = Object.fromEntries(
      Object.entries(technique?.preset.settings ?? {}).filter(([key]) => !key.includes('.')),
    );
    const settings = flowSettingsWithDefaults(
      flow.spec.settings,
      technique ? { ...presetSettings, ...strategy.settings } : strategy.settings,
    );
    const runner = new Runner(
      ctx,
      technique ? withPresetModels(config, technique.models) : config,
      strategy,
      options,
      services,
      progress,
      resumed,
      settings,
      technique !== undefined,
      technique?.budget?.kr !== undefined,
      {
        ...(technique?.preset.rounds === undefined ? {} : { rounds: technique.preset.rounds }),
        ...(technique?.budget?.seconds === undefined ? {} : { seconds: technique.budget.seconds }),
      },
    );
    const frame: Frame = {
      steps: {},
      input: withQuestion(withSteering(inputScope(input), ctx.steering), flow.spec.input),
      vars: { ...strategy.vars },
      flows: [strategy.flow],
    };
    if (technique && progress.executed === 0 && Object.keys(progress.done).length === 0) {
      yield techniqueRan(found, strategy.flow, technique.preset.id);
      const names = stepNames(found.spec.steps);
      if (!refining)
        for (const step of technique.skipped) yield presetSkipped(step, names.get(step));
    }
    try {
      const last = yield* runner.runFlow(flow, frame, '');
      const value = strategy.result
        ? resolvePath(strategy.result, {
            input: frame.input,
            config,
            settings,
            vars: frame.vars,
            steps: frame.steps,
          })
        : last;
      const records = Object.values(progress.done);
      const ownPart = records.some((r) => r.part !== undefined && r.output === value);
      const gaps = records.flatMap((r) => r.gaps ?? []);
      const parts = withGaps(
        withBlockParts(ownPart ? [] : resultParts(value), records),
        gaps,
        languageOf(config, frame.input.query),
      );
      yield { type: 'kernel.result', data: withMedia(parts, progress, ctx.tenant) };
    } catch (error) {
      if (error instanceof Paused) return;
      throw error;
    }
  }

  return execute;
};

export const createStepFlow = (options: StepFlowOptions): Strategy<unknown> => {
  const execute = runnerOf(options);
  return {
    id: 'step-flow',
    version: '1',
    requires: {
      kernel: 1,
      ports: ['model', 'tools', ...(options.describedOperations ? ['described'] : [])],
      features: ['checkpoint', 'interrupts'],
    },
    run: (ctx, input, raw) =>
      execute(ctx, input, raw, { version: 1, input, done: {}, executed: 0 }, undefined),
    resume: (ctx, checkpoint, response, raw) => {
      const progress = progressSchema.parse(checkpoint) as unknown as Progress;
      return execute(ctx, progress.input, raw, progress, response);
    },
  };
};

export const withRefineTurn = <C>(inner: Strategy<C>, options: StepFlowOptions): Strategy<C> => {
  const execute = runnerOf(options);
  const refine = (ctx: InvocationContext, input: Input, config: C) =>
    execute(
      ctx,
      input,
      { ...(config as Record<string, unknown>), strategy: { flow: refineFlowRef } },
      { version: 1, input, done: {}, executed: 0 },
      undefined,
      refineFlow,
    );
  return {
    ...inner,
    requires: {
      ...inner.requires,
      features: [...new Set([...inner.requires.features, 'checkpoint' as const])],
    },
    run: (ctx, input, config) =>
      ctx.steering?.refine ? refine(ctx, input, config) : inner.run(ctx, input, config),
  };
};
