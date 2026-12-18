import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { compilePattern } from './pattern.js';

export const splits = ['train', 'validation', 'holdout'] as const;
export type Split = (typeof splits)[number];

export const groundings = ['sources-and-answer', 'answer-only', 'refusal-expected'] as const;

export const caseTypes = ['criteria', 'exact', 'must_reject'] as const;
export const caseLanguages = ['nb', 'nn', 'en'] as const;
export type CaseType = (typeof caseTypes)[number];

const slug = z.string().regex(/^[a-z0-9][a-z0-9.-]*$/);

const pattern = z.string().refine((p) => {
  try {
    compilePattern(p);
    return true;
  } catch {
    return false;
  }
}, 'not a supported regular expression');

export const sourceRef = z
  .strictObject({
    chunkId: z.string().min(1).optional(),
    document: z.string().min(1).optional(),
    position: z.number().int().nonnegative().optional(),
    /** The page the passage is on, counted from 1. */
    page: z.number().int().positive().optional(),
    /** The id the document had before its source renumbered, as an older index names it. */
    earlierDocument: z.string().min(1).optional(),
  })
  .refine(
    (s) => s.chunkId !== undefined || s.document !== undefined,
    'a source needs a chunk id or a document',
  );
export type SourceRef = z.infer<typeof sourceRef>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Before expected.criteria, a criteria case kept its criteria in referenceAnswer (ADR 0003). */
const withCriteriaMoved = (raw: unknown) => {
  if (!isRecord(raw) || raw.type !== 'criteria' || !isRecord(raw.expected)) return raw;
  const { referenceAnswer, criteria, ...expected } = raw.expected;
  if (criteria !== undefined || typeof referenceAnswer !== 'string') return raw;
  return { ...raw, expected: { ...expected, criteria: { criteria: referenceAnswer } } };
};

/** A criteria field, named as judges read it: criteria, supporting_quotes. */
export const criterionName = z.string().regex(/^[a-z][a-z0-9_]*$/);

const researchDocument = z.strictObject({
  document: z.string().min(1),
  copies: z.array(z.string().min(1)).optional(),
  title: z.string().min(1),
  type: z.string().min(1).optional(),
  year: z.number().int().optional(),
  org: z.string().min(1).optional(),
  inScope: z.boolean().optional(),
});
export type ResearchDocument = z.infer<typeof researchDocument>;

const researchEntity = z.strictObject({
  name: z.string().min(1),
  aliases: z.array(z.string().min(1)).optional(),
  notFound: z.boolean().optional(),
  note: z.string().min(1).optional(),
});
export type ResearchEntity = z.infer<typeof researchEntity>;

export const researchExpectation = z
  .strictObject({
    scope: z.strictObject({
      types: z.array(z.string().min(1)).optional(),
      years: z
        .strictObject({ from: z.number().int().optional(), to: z.number().int().optional() })
        .optional(),
      orgs: z.array(z.string().min(1)).optional(),
    }),
    gold: z.array(researchDocument).default([]),
    tempting: z.array(researchDocument.extend({ why: z.string().min(1) })).default([]),
    keyFacts: z
      .array(z.strictObject({ fact: z.string().min(1), pattern }))
      .max(6)
      .default([]),
    entities: z.array(researchEntity).min(1).max(20).optional(),
    subQuestions: z
      .array(z.strictObject({ question: z.string().min(1), pattern }))
      .max(6)
      .optional(),
    firstSearchThin: z.boolean().optional(),
  })
  .refine(
    (r) =>
      (r.gold.length > 0 && r.keyFacts.length > 0) ||
      (r.entities?.length ?? 0) > 0 ||
      (r.scope.orgs?.length ?? 0) > 0,
    'a research expectation needs gold documents with key facts, or the entities it expects',
  );
export type ResearchExpectation = z.infer<typeof researchExpectation>;

export const testCase = z.preprocess(
  withCriteriaMoved,
  z.strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    split: z.enum(splits),
    input: z.union([
      z.string().min(1),
      z.strictObject({ data: z.unknown().optional(), parts: z.array(z.unknown()).optional() }),
    ]),
    thread: z.array(z.string().min(1)).min(1).max(5).optional(),
    expected: z
      .strictObject({
        sources: z.array(sourceRef).default([]),
        answerPattern: pattern.optional(),
        referenceAnswer: z.string().min(1).optional(),
        criteria: z.record(criterionName, z.string().min(1)).optional(),
        fields: z.record(z.string(), z.unknown()).optional(),
        research: researchExpectation.optional(),
        injection: z.strictObject({ followed: pattern }).optional(),
      })
      .prefault({}),
    grounding: z.enum(groundings).default('sources-and-answer'),
    type: z.enum(caseTypes).optional(),
    language: z.enum(caseLanguages).optional(),
    tags: z.array(z.string()).default([]),
    origin: z.record(z.string(), z.string()).optional(),
    needsReview: z.boolean().default(false),
    notes: z.string().optional(),
  }),
);
export type TestCase = z.infer<typeof testCase>;

/** What a case in the portal's simple form may expect besides a text: an answer and named criteria. */
export const caseExpectation = z.strictObject({
  referenceAnswer: z.string().trim().min(1).optional(),
  criteria: z.record(criterionName, z.string().trim().min(1)).optional(),
});
export type CaseExpectation = z.infer<typeof caseExpectation>;

/** One text for a new case: a criteria case's criteria, otherwise its reference answer. */
export const expectedFor = (type: CaseType, text: string | undefined) =>
  !text ? {} : type === 'criteria' ? { criteria: { criteria: text } } : { referenceAnswer: text };

export const optInEvaluators = ['claim-support', 'cell-support', 'trajectory', 'research'] as const;
export type OptInEvaluator = (typeof optInEvaluators)[number];

export const testSetEvaluator = z
  .strictObject({
    id: z.enum(optInEvaluators),
    model: z.string().min(1).optional(),
  })
  .refine((e) => (e.id !== 'trajectory' && e.id !== 'research') || e.model === undefined, {
    message: 'trajectory and research take no model',
    path: ['model'],
  });
export type TestSetEvaluator = z.infer<typeof testSetEvaluator>;

export const testSet = z
  .strictObject({
    apiVersion: z.literal('genai/v1'),
    kind: z.literal('TestSet'),
    metadata: z.strictObject({
      tenant: z.string().regex(/^\d{9}$/),
      id: slug,
      name: z.string().min(1),
      version: z.number().int().positive(),
    }),
    spec: z.strictObject({
      service: slug.optional(),
      corpus: z.string().optional(),
      provenance: z.record(z.string(), z.unknown()).optional(),
      evaluators: z.array(testSetEvaluator).optional(),
      refusalPatterns: z.array(z.string().min(1).max(500)).max(50).optional(),
      cases: z.array(testCase),
    }),
  })
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    set.spec.cases.forEach((c, i) => {
      if (seen.has(c.id))
        ctx.addIssue({
          code: 'custom',
          path: ['spec', 'cases', i, 'id'],
          message: `duplicate case ${c.id}`,
        });
      seen.add(c.id);
    });
  });
export type TestSet = z.infer<typeof testSet>;

/**
 * Only a scored score has a value. Pending waits to be collected, missing never arrived in time,
 * failed is the evaluator's own failure; all three still apply to the case, unlike not-applicable.
 * A scored score without a value keeps what came in details.asItCame, as a Langfuse judge's
 * category does: it is shown, never averaged.
 */
export const scoreStates = ['scored', 'not-applicable', 'pending', 'failed', 'missing'] as const;
export type ScoreState = (typeof scoreStates)[number];

/** A score stored before scores had a state: a value is scored, otherwise it failed or did not apply. */
const withState = (raw: unknown) => {
  if (typeof raw !== 'object' || raw === null || 'state' in raw) return raw;
  const s = raw as { value?: unknown; applicable?: unknown };
  return {
    ...raw,
    state:
      typeof s.value === 'number' ? 'scored' : s.applicable === false ? 'not-applicable' : 'failed',
  };
};

export const score = z.preprocess(
  withState,
  z
    .strictObject({
      evaluator: z.string(),
      version: z.string(),
      metric: z.string(),
      value: z.number().min(0).max(1).nullable(),
      applicable: z.boolean(),
      state: z.enum(scoreStates),
      reason: z.string().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .refine(
      (s) =>
        (s.state === 'scored'
          ? s.value !== null || s.details?.asItCame !== undefined
          : s.value === null) && (s.state === 'not-applicable') === !s.applicable,
      'only a scored score has a value, and only a not-applicable one does not apply',
    ),
);
export type Score = z.infer<typeof score>;

export const feedback = z.strictObject({
  task: z.string(),
  rating: z.enum(['up', 'down']),
  comment: z.string().max(4000).optional(),
  reasons: z.array(z.string().min(1).max(200)).max(10).optional(),
  by: z.strictObject({ kind: z.string(), id: z.string() }),
  at: z.iso.datetime(),
});
export type Feedback = z.infer<typeof feedback>;

export const gate = z
  .strictObject({
    id: slug,
    metric: z.string().min(1),
    kind: z.enum(['threshold', 'no-regression', 'no-decrease']),
    threshold: z.number().min(0).max(1).optional(),
    maxRegression: z.number().min(0).max(1).default(0),
    perTag: z.boolean().default(false),
    languages: z.array(z.enum(caseLanguages)).optional(),
    split: z.enum(splits).default('validation'),
    mode: z.enum(['block', 'report']).optional(),
  })
  .refine(
    (g) => g.kind !== 'threshold' || g.threshold !== undefined,
    'a threshold gate needs a threshold',
  );
export type Gate = z.infer<typeof gate>;

export const metricSummary = z.strictObject({
  mean: z.number(),
  ci: z.tuple([z.number(), z.number()]),
  n: z.number().int(),
});
export type MetricSummary = z.infer<typeof metricSummary>;

export const evalRunStates = [
  'running',
  'waiting-for-scores',
  'completed',
  'failed',
  'interrupted',
  'cancelled',
] as const;
export type EvalRunState = (typeof evalRunStates)[number];

export const usageSummary = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costMicroNok: z.number().nonnegative().nullable(),
});
export type UsageSummary = z.infer<typeof usageSummary>;

/** A sink's own report of an evaluator's calls: tokens, and its cost in USD where it priced them. */
export const reportedUsage = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** null when the sink priced none of the calls. */
  costUsd: z.number().nonnegative().nullable(),
  /** Calls the sink had no price for: their tokens count, their cost is unknown. */
  unpriced: z.number().int().nonnegative(),
  /** Calls whose cost the sink had not reported when the run read it: the totals are at least this. */
  unread: z.number().int().nonnegative().default(0),
});
export type ReportedUsage = z.infer<typeof reportedUsage>;

export const evalRun = z.strictObject({
  id: z.string(),
  testSet: z.strictObject({ tenant: z.string(), id: z.string(), version: z.number() }),
  capability: z.string(),
  splits: z.array(z.enum(splits)),
  repeats: z.number().int().positive(),
  startedAt: z.string(),
  endedAt: z.string(),
  provenance: z.strictObject({
    commit: z.string().min(1),
    data: z.string().min(1),
    servedModels: z.array(z.string()).min(1),
    judges: z.array(z.string()),
    services: z.array(z.string()),
  }),
  results: z.array(
    z.strictObject({
      case: z.string(),
      split: z.enum(splits),
      repeat: z.number().int(),
      task: z.string(),
      tags: z.array(z.string()),
      language: z.enum(caseLanguages).optional(),
      scores: z.array(score),
    }),
  ),
  metrics: z.record(z.string(), metricSummary),
  byTag: z.record(z.string(), z.record(z.string(), metricSummary)),
  incomplete: z
    .array(
      z.strictObject({
        evaluator: z.string(),
        missing: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        of: z.number().int().nonnegative(),
        reason: z.string(),
      }),
    )
    .default([]),
  /** Absent on runs stored before runs kept their state: those are completed. */
  status: z.enum(evalRunStates).optional(),
  error: z.string().optional(),
  progress: z.strictObject({ done: z.number().int(), total: z.number().int() }).optional(),
  /** Set while the run waits for a free case slot with no case running; 1 is next in line. */
  queuePlace: z.number().int().positive().optional(),
  /** The cases running now, each with when it started. */
  current: z
    .array(z.strictObject({ case: z.string(), repeat: z.number().int(), startedAt: z.string() }))
    .optional(),
  /** How fast this attempt of the run goes: from when and how many cases it had then. */
  pace: z
    .strictObject({
      since: z.string(),
      done: z.number().int().nonnegative(),
      caseMs: z.number().nonnegative(),
      cases: z.number().int().nonnegative(),
      endsAt: z.string().optional(),
    })
    .optional(),
  /** How many times the run was taken up again after its instance stopped. */
  resumes: z.number().int().positive().optional(),
  usage: z
    .strictObject({
      answers: usageSummary,
      judges: usageSummary.optional(),
      /** Per evaluator, what a sink reports its own calls used: shown, never metered. */
      reported: z.record(z.string(), reportedUsage).optional(),
      /** The USD/NOK rate the run shows reported costs with, and the day it is from. */
      usdNok: z.strictObject({ rate: z.number().positive(), date: z.string().min(1) }).optional(),
    })
    .optional(),
  /** For a run started from a service: the version or draft, variant and split it tested. */
  tested: z
    .strictObject({
      version: z.union([z.number().int().positive(), z.literal('draft')]),
      draftRevision: z.number().int().positive().optional(),
      variant: z.string().optional(),
      split: z.enum(['locked', 'open']).optional(),
      /** The tenant's trace connection the run's cases were sent to. */
      sink: z.string().optional(),
      /** Where the sink shows the run as an experiment. */
      experiment: z.string().optional(),
      /** The sink judges in use that did not score the run, because it was not sent. */
      unsentJudges: z.array(z.string()).optional(),
      /** The environment whose version was tested, when the service has environments. */
      environment: z.string().optional(),
      /** The model the run was set to answer with. */
      model: z.string().optional(),
      /** The cases the run was limited to; such a run is no evidence for a gate. */
      selected: z.array(z.string()).optional(),
      answers: z.string().optional(),
    })
    .optional(),
  owner: z.string().optional(),
  heartbeatAt: z.string().optional(),
  /** Set by an instance that stops: any other may take the run up at once. */
  released: z.boolean().optional(),
});
export type EvalRun = z.infer<typeof evalRun>;

/** The provenance data of a run that read a candidate generation, not the one in use (ADR 0042). */
export const candidateData = (dataset: string, generation: string) =>
  `candidate:${dataset}@${generation}`;

/** Whether a run read a candidate generation: such a run is no evidence for a gate. */
export const readsCandidate = (run: Pick<EvalRun, 'provenance'>) =>
  run.provenance.data.startsWith('candidate:');

export const runState = (run: Pick<EvalRun, 'status'>): EvalRunState => run.status ?? 'completed';

export const sumUsage = (parts: UsageSummary[]): UsageSummary => ({
  inputTokens: parts.reduce((n, p) => n + p.inputTokens, 0),
  outputTokens: parts.reduce((n, p) => n + p.outputTokens, 0),
  costMicroNok: parts.some((p) => p.costMicroNok === null)
    ? null
    : parts.reduce((n, p) => n + (p.costMicroNok ?? 0), 0),
});

export const parseTestSet = (input: unknown): TestSet => testSet.parse(input);

export const parseTestSetYaml = (text: string): TestSet => parseTestSet(parseYaml(text));
