import { randomUUID } from 'node:crypto';
import { adoptionKind, blockKey, latestUsdNok } from '@genai/composition';
import type { Part, Principal } from '@genai/contracts';
import { validateDefinition, variantId, variantModelOf, type Variant } from '@genai/definitions';
import { residencies, residencyAllows, type Residency } from '@genai/port-model';
import { newServiceResidency } from './residency.js';
import { z } from 'zod';
import {
  answerText,
  bootstrapMean,
  caseTypeOf,
  caseView,
  cellSupportJudgeId,
  claimSupportJudgeId,
  criteriaJudgeId,
  defaultObserve,
  evalRun,
  gradeAnswer,
  mean,
  perCaseMeans,
  judgedAgainst,
  readsCandidate,
  runState,
  splitsFor,
  staleJudges,
  sumUsage,
  type CaseSplit,
  type CaseType,
  type EvalRun,
  type PriorAttempt,
  type Score,
  type StoredRun,
  type TestCase,
  type TestSet,
  type SinkAgreement,
  type OptInEvaluator,
  trajectoryId,
  researchChecksId,
} from '@genai/eval';
import {
  backgroundLeases,
  restartMessage,
  type BackgroundLeases,
  type LeaseOptions,
} from './background-lease.js';
import { actorOf } from './admin.js';
import { appendVersion } from './config-store.js';
import { answerSubject, definitionSubject } from './definition-subject.js';
import {
  connectionsCovering,
  deliveryGate,
  type SinkRun,
  type TraceConnection,
} from './trace-connections.js';
import type { DraftModelUsage, PreparedDraft } from './draft-runner.js';
import { traceDatasets } from './trace-datasets.js';
import { modelChoice, type Meter } from './model-choice.js';
import { evalSlots, type QueueWatch } from './eval-slots.js';
import { markedNotFound } from './not-found.js';
import type { ModuleDeps } from './platform-modules.js';
import { serviceDrafts } from './service-drafts.js';
import { chooseEnvironment } from './service-environments.js';
import { runCanceller } from './tenant-run-cancel.js';
import { platformRefusalPatterns } from './refusal-patterns.js';

export const judgedModels = (byModel: DraftModelUsage[]) =>
  byModel.filter(judgedAgainst).map((m) => m.model);

export const quotaStopMessage = 'Stoppet fordi månedskvoten for tokens er brukt opp';
export const serviceEvalResumeKind = 'service-eval-resume';
export const serviceEvalCancelKind = 'service-eval-cancel';
export const maxResumes = 3;
export { serviceDraftKind, type ServiceDraft } from './service-drafts.js';

export type RunVersion = 'draft' | number;

/** A sink judge's verdict on one case, with its reason while the case's task keeps it. */
export interface CaseJudgement {
  judge: string;
  state: Score['state'];
  value: number | null;
  dataType?: string;
  asItCame?: unknown;
  reason?: string;
}

export interface CaseResult {
  caseId: string;
  input: string;
  expected: string;
  type: CaseType;
  split: CaseSplit;
  output: string;
  pass: boolean;
  reason?: string;
  judges?: CaseJudgement[];
  task?: string;
}

/** Whether an evaluator is a sink's judge: advisory, shown apart from the platform's metrics. */
export type IsSinkJudge = (evaluator: string) => boolean;
const noSinkJudge: IsSinkJudge = () => false;

/** Each sink judge of a run: its score, what it could not judge, and whether it changed. */
export const sinkJudgesOf = (
  run: EvalRun,
  isSinkJudge: IsSinkJudge,
  agreements?: Map<string, SinkAgreement>,
) =>
  [...new Set(run.results.flatMap((r) => r.scores.map((s) => s.evaluator)).filter(isSinkJudge))]
    .sort()
    .map((id) => {
      const scores = run.results.flatMap((r) => r.scores.filter((s) => s.evaluator === id));
      const applicable = scores.filter((s) => s.state !== 'not-applicable');
      const gap = run.incomplete.find((i) => i.evaluator === id);
      const changed = [
        ...new Set(
          scores.flatMap((s) =>
            Array.isArray(s.details?.judgeChanged) ? (s.details.judgeChanged as string[]) : [],
          ),
        ),
      ];
      const categories: Record<string, number> = {};
      for (const s of scores)
        if (s.state === 'scored' && s.value === null && s.details?.asItCame !== undefined) {
          const key = String(s.details.asItCame);
          categories[key] = (categories[key] ?? 0) + 1;
        }
      // Advisory scores stay out of the run's metrics, so the judge's own summary is made here.
      const values = [...perCaseMeans(run, id).values()];
      const metric =
        values.length > 0
          ? { mean: mean(values), ci: bootstrapMean(values), n: values.length }
          : undefined;
      const reported = run.usage?.reported?.[id];
      const labels = agreements?.get(id);
      const dataType = scores.find((s) => typeof s.details?.dataType === 'string')?.details
        ?.dataType as string | undefined;
      return {
        id,
        name: id.slice(id.indexOf('/') + 1),
        version: scores[0]?.version ?? '',
        ...(dataType ? { dataType } : {}),
        ...(metric ? { metric } : {}),
        ...(reported ? { reported } : {}),
        ...(labels ? { labels } : {}),
        ...(Object.keys(categories).length > 0 ? { categories } : {}),
        notApplicable: scores.length - applicable.length,
        missing: gap?.missing ?? applicable.filter((s) => s.state === 'pending').length,
        failed: gap?.failed ?? 0,
        of: applicable.length,
        changed,
      };
    });

/** The draft or version cannot be run, for the reasons the draft runner gives. */
export class RunRefused extends Error {
  constructor(readonly errors: { path: string; message: string }[]) {
    super(errors.map((e) => e.message).join('; '));
    this.name = 'RunRefused';
  }
}

/** Sending a run's traces is refused: no connection covers the service, or residency forbids it. */
export class TraceRefused extends Error {
  /** Every reason the run is refused, the first being the message. */
  readonly messages: string[];
  constructor(message: string, more: string[] = []) {
    super(message);
    this.name = 'TraceRefused';
    this.messages = [message, ...more];
  }
}

const residencyOf = (definition: Record<string, unknown>): Residency => {
  const residency = (
    isRecord(definition.spec) && isRecord(definition.spec.model)
      ? definition.spec.model.residency
      : undefined
  ) as unknown;
  return residencies.includes(residency as Residency) ? (residency as Residency) : 'global';
};

export interface Subject {
  definition: Record<string, unknown>;
  files: Record<string, string>;
  version: RunVersion;
  draftRevision?: number;
  environment?: string;
  variant?: string;
}

/** What taking a run up again needs: who started it, and the draft or version it tests. */
export interface Resumable {
  principal: Principal;
  service: string;
  subject: Subject;
  split?: CaseSplit;
  only?: string[];
}

export interface Outcome {
  results: CaseResult[];
  passed: number;
  total: number;
  score: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const casesIn = (set: TestSet, split?: CaseSplit, only?: string[]) =>
  set.spec.cases.filter(
    (c) => (!split || splitsFor(split).includes(c.split)) && (!only || only.includes(c.id)),
  );

export const threadCases = (cases: TestCase[]) => cases.filter((c) => c.thread).map((c) => c.id);

export const threadCasesMessage = (ids: string[]) =>
  `cases ${ids.join(', ')} are threads of several turns; run them with npm run eval:arms`;

const refuseThreads = (cases: TestCase[]) => {
  const ids = threadCases(cases);
  if (ids.length > 0) throw new RunRefused([{ path: 'testSet', message: threadCasesMessage(ids) }]);
};

export const summarize = (results: CaseResult[]): Outcome => {
  const passed = results.filter((r) => r.pass).length;
  return {
    results,
    passed,
    total: results.length,
    score: results.length ? passed / results.length : null,
  };
};

/** In this order: a criteria case that must also refuse is still decided by its criteria. */
const verdictMetrics = ['judge.criteria', 'exact-text', 'refusal'];

/** A case passes on its case type's own metric: the criteria judge, the exact text or the refusal. */
export const verdictOf = (scores: Score[]) =>
  verdictMetrics
    .map((m) => scores.find((s) => s.metric === m && s.state !== 'not-applicable'))
    .find((s) => s !== undefined);

export const passes = (scores: Score[]) => {
  const verdict = verdictOf(scores);
  return verdict?.state === 'scored' && verdict.value === 1;
};

/** A case's answer as the portal shows it: its text, or a structured answer's fields as JSON. */
export const answerOfParts = (parts: unknown) =>
  Array.isArray(parts) ? answerText(defaultObserve(parts as Part[], [])) : '';

/** What a sink reports judges the run did not use cost, such as one switched on during the run. */
const sinkOthersOf = (run: EvalRun, isSinkJudge: IsSinkJudge) => {
  const judges = new Set(run.results.flatMap((r) => r.scores.map((s) => s.evaluator)));
  const others = Object.entries(run.usage?.reported ?? {}).filter(
    ([key]) => isSinkJudge(key) && !judges.has(key),
  );
  return others.length > 0 ? { sinkOthers: others[0]?.[1] } : {};
};

/** A test run as the portal lists it, read from the eval run. */
export const runSummary = (
  run: EvalRun,
  isSinkJudge: IsSinkJudge = noSinkJudge,
  agreements?: Map<string, SinkAgreement>,
) => {
  const state = runState(run);
  // Every case counts, as the case list shows it: one without a verdict did not pass.
  const counted = run.results;
  const passed = counted.filter((r) => passes(r.scores)).length;
  const used = [run.usage?.answers, run.usage?.judges].filter((u) => u !== undefined);
  const usage = used.length > 0 ? sumUsage(used) : undefined;
  const stale = staleJudges(run.provenance.judges);
  return {
    id: run.id,
    status: state,
    testSet: run.testSet.id,
    testSetVersion: run.testSet.version,
    version: run.tested?.version ?? 'draft',
    ...(run.tested?.draftRevision ? { draftRevision: run.tested.draftRevision } : {}),
    ...(run.tested?.variant ? { variant: run.tested.variant } : {}),
    ...(run.tested?.split ? { split: run.tested.split } : {}),
    ...(run.tested?.environment ? { environment: run.tested.environment } : {}),
    ...(run.tested?.model ? { model: run.tested.model } : {}),
    ...(run.tested?.selected ? { selected: run.tested.selected } : {}),
    ...(run.queuePlace ? { queuePlace: run.queuePlace } : {}),
    ...(state === 'running' && run.current?.length
      ? { current: run.current.map((c) => ({ case: c.case, startedAt: c.startedAt })) }
      : {}),
    ...(run.pace?.cases
      ? { secondsPerCase: Math.round(run.pace.caseMs / run.pace.cases / 1000) }
      : {}),
    ...(state === 'running' && run.pace?.endsAt ? { endsAt: run.pace.endsAt } : {}),
    ...(run.resumes ? { resumed: run.resumes } : {}),
    startedAt: run.startedAt,
    endedAt: state === 'running' || state === 'waiting-for-scores' ? null : run.endedAt,
    score: state === 'completed' && counted.length > 0 ? passed / counted.length : null,
    passed,
    total: state === 'completed' ? counted.length : (run.progress?.total ?? 0),
    ...(state === 'completed' ? {} : { finished: counted.length }),
    ...(run.progress ? { progress: run.progress } : {}),
    metrics: run.metrics,
    incomplete: run.incomplete,
    judges: run.provenance.judges,
    ...(stale.length > 0 ? { staleJudges: stale } : {}),
    cost: usage ? usage.costMicroNok : null,
    ...(run.usage?.answers ? { answerCost: run.usage.answers.costMicroNok } : {}),
    tokens: { input: usage?.inputTokens ?? 0, output: usage?.outputTokens ?? 0 },
    ...(run.error ? { error: run.error } : {}),
    sinkJudges: sinkJudgesOf(run, isSinkJudge, agreements),
    ...sinkOthersOf(run, isSinkJudge),
    ...(run.usage?.usdNok ? { usdNok: run.usage.usdNok } : {}),
    ...(run.tested?.experiment ? { experiment: run.tested.experiment } : {}),
    ...(run.tested?.unsentJudges
      ? {
          unsentJudges: run.tested.unsentJudges.map((id) => ({
            id,
            name: id.slice(id.indexOf('/') + 1),
          })),
        }
      : {}),
  };
};

/** One test run with each case as a person reads it: what it asked, answered and why it passed. */
export const runDetail = (
  run: EvalRun,
  set: TestSet | undefined,
  answers: Map<string, string>,
  sink: {
    isSinkJudge: IsSinkJudge;
    reasons?: Map<string, Map<string, string>>;
    agreements?: Map<string, SinkAgreement>;
  } = {
    isSinkJudge: noSinkJudge,
  },
) => ({
  ...runSummary(run, sink.isSinkJudge, sink.agreements),
  byTag: run.byTag,
  cases: run.results.map((r): CaseResult => {
    const found = set?.spec.cases.find((c) => c.id === r.case);
    const view = found ? caseView(found) : undefined;
    const reason = verdictOf(r.scores)?.reason;
    const said = sink.reasons?.get(`${r.case}#${r.repeat}`);
    const judges = r.scores
      .filter((s) => sink.isSinkJudge(s.evaluator))
      .map((s): CaseJudgement => {
        const why = s.reason ?? said?.get(s.evaluator);
        return {
          judge: s.evaluator,
          state: s.state,
          value: s.value,
          ...(typeof s.details?.dataType === 'string' ? { dataType: s.details.dataType } : {}),
          ...(s.details?.asItCame !== undefined ? { asItCame: s.details.asItCame } : {}),
          ...(why ? { reason: why } : {}),
        };
      });
    return {
      caseId: r.case,
      input: view?.input ?? '',
      expected: view?.expected ?? '',
      type: view?.type ?? 'criteria',
      split: view?.split ?? 'open',
      output: answers.get(`${r.case}#${r.repeat}`) ?? '',
      pass: passes(r.scores),
      task: r.task,
      ...(reason ? { reason } : {}),
      ...(judges.length > 0 ? { judges } : {}),
    };
  }),
});

/** A run that runs no case any more: not in line, no case in flight and no time left to show. */
export const ended = (run: EvalRun): EvalRun => {
  const rest = { ...run };
  delete rest.queuePlace;
  delete rest.current;
  delete rest.released;
  if (rest.pace) {
    const pace = { ...rest.pace };
    delete pace.endsAt;
    rest.pace = pace;
  }
  return rest;
};

/** A run its stopping instance leaves for another to take up, with the cases it finished. */
export const handedOver = (run: EvalRun): EvalRun => ({ ...ended(run), released: true });

/**
 * A run left running by an instance that stopped is interrupted, ended at its last heartbeat. Any
 * reader can tell, since a live run's heartbeat is never older than the lease allows.
 */
export const interruptedIfAbandoned = (
  tenant: string,
  run: EvalRun,
  leases: Pick<BackgroundLeases, 'abandoned'>,
): EvalRun => {
  const state = runState(run);
  if (state !== 'running' && state !== 'waiting-for-scores') return run;
  if (!leases.abandoned(`${tenant}/${run.id}`, run, run.startedAt)) return run;
  return {
    ...ended(run),
    status: 'interrupted',
    endedAt: run.heartbeatAt ?? run.startedAt,
    error: restartMessage,
  };
};

/** A run as a reader sees it: never its lease, and what it used only with view-usage. */
export const shownRun = (run: EvalRun, usage: boolean): EvalRun => {
  const shown = { ...run };
  delete shown.owner;
  delete shown.heartbeatAt;
  delete shown.released;
  if (!usage) delete shown.usage;
  return shown;
};

const finished = (run: EvalRun) => {
  const state = runState(run);
  return state !== 'running' && state !== 'waiting-for-scores';
};

/**
 * Progress from the eval task; a run that has finished keeps what it finished with. The case just
 * finished joins the ones before it, in the order rank gives (the test set's).
 */
export const progressed = (
  run: EvalRun,
  progress: { done: number; total: number },
  usage?: EvalRun['usage'],
  result?: EvalRun['results'][number],
  rank: (r: EvalRun['results'][number]) => number = () => 0,
  at?: string,
  served?: { servedModels: string[]; services: string[] },
): EvalRun => {
  if (finished(run)) return run;
  const rest = { ...run };
  // A case has started, so the run no longer waits in line.
  delete rest.queuePlace;
  const same = (c: { case: string; repeat: number }) =>
    result !== undefined && c.case === result.case && c.repeat === result.repeat;
  const results = result
    ? [...run.results.filter((r) => !same(r)), result].sort((a, b) => rank(a) - rank(b))
    : run.results;
  const began = run.current?.find(same);
  const current = run.current?.filter((c) => !same(c));
  if (current) rest.current = current;
  if (at && run.pace) {
    const caseMs = began ? Math.max(0, Date.parse(at) - Date.parse(began.startedAt)) : 0;
    const doneNow = progress.done - run.pace.done;
    const perCase = doneNow > 0 ? (Date.parse(at) - Date.parse(run.pace.since)) / doneNow : 0;
    rest.pace = {
      since: run.pace.since,
      done: run.pace.done,
      caseMs: run.pace.caseMs + caseMs,
      cases: run.pace.cases + (began ? 1 : 0),
      ...(perCase > 0
        ? {
            endsAt: new Date(
              Date.parse(at) + perCase * Math.max(0, progress.total - progress.done),
            ).toISOString(),
          }
        : {}),
    };
  }
  if (served)
    rest.provenance = {
      ...run.provenance,
      servedModels: served.servedModels,
      services: served.services,
    };
  return { ...rest, progress, ...(usage ? { usage } : {}), results };
};

/** A case the run has started, and the pace it keeps from its first case on this instance. */
export const caseStarted = (
  run: EvalRun,
  item: { case: string; repeat: number },
  at: string,
): EvalRun => {
  if (finished(run)) return run;
  const rest = { ...run };
  delete rest.queuePlace;
  return {
    ...rest,
    current: [
      ...(run.current ?? []).filter((c) => c.case !== item.case || c.repeat !== item.repeat),
      { ...item, startedAt: at },
    ],
    pace: run.pace ?? { since: at, done: run.results.length, caseMs: 0, cases: 0 },
  };
};

/** The run's place in line for a case slot, or none once a slot is free. */
export const queued = (run: EvalRun, place: number | undefined): EvalRun => {
  if (finished(run)) return run;
  const rest = { ...run };
  delete rest.queuePlace;
  return place === undefined ? rest : { ...rest, queuePlace: place };
};

export const waitingForScores = (run: EvalRun): EvalRun =>
  finished(run) ? run : { ...run, status: 'waiting-for-scores' };

const modelsOf = (definition: Record<string, unknown>) => {
  const model = (isRecord(definition.spec) ? definition.spec.model : undefined) as
    { primary?: unknown; fallback?: unknown } | undefined;
  return [model?.primary, model?.fallback].filter((m): m is string => typeof m === 'string');
};

// Without a chosen variant, the first one, as the draft runner does.
export const answeringModel = ({
  definition,
  variant,
}: Pick<Subject, 'definition'> & Partial<Subject>) => {
  const variants = isRecord(definition.spec) ? definition.spec.variants : undefined;
  const list = Array.isArray(variants) ? (variants as Variant[]) : [];
  const chosen = variant === undefined ? list[0] : list.find((v) => variantId(v) === variant);
  return (chosen && variantModelOf(chosen)) ?? modelsOf(definition)[0];
};

export const serviceEval = (
  deps: ModuleDeps,
  leaseOptions: LeaseOptions = {},
  onBackground?: (work: Promise<void>) => void,
) => {
  const choice = modelChoice(deps);
  const slots = deps.evalSlots ?? evalSlots();
  const leases = backgroundLeases(leaseOptions);
  const datasets = traceDatasets({
    configEntries: deps.configEntries,
    ...(deps.traceSinks ? { traceSinks: deps.traceSinks } : {}),
    testSets: deps.evalStores.testSets,
  });

  const drafts = serviceDrafts(deps.configEntries, deps.definitions);
  const draftOf = drafts.draftOf;
  const saveDraft = drafts.save;
  const deleteDraft = drafts.remove;

  const published = async (
    tenant: string,
    service: string,
    version?: number,
  ): Promise<Subject | undefined> => {
    const found = await deps.definitions.get('Service', tenant, service, version);
    return found
      ? {
          definition: structuredClone(found.definition) as unknown as Record<string, unknown>,
          files: { ...found.files },
          version: found.version,
        }
      : undefined;
  };

  const subjectOf = async (
    tenant: string,
    service: string,
    version: unknown,
    inline?: { definition?: unknown; files?: unknown; environment?: unknown },
  ): Promise<Subject | undefined> => {
    if (version === 'draft') {
      if (isRecord(inline?.definition)) {
        const files = isRecord(inline.files)
          ? Object.fromEntries(
              Object.entries(inline.files).filter(
                (e): e is [string, string] => typeof e[1] === 'string',
              ),
            )
          : {};
        const metadata = isRecord(inline.definition.metadata) ? inline.definition.metadata : {};
        return {
          definition: { ...inline.definition, metadata: { ...metadata, tenant, id: service } },
          files,
          version: 'draft',
        };
      }
      const draft = await draftOf(tenant, service);
      return draft
        ? {
            definition: draft.spec.definition,
            files: draft.spec.files,
            version: 'draft',
            draftRevision: draft.version,
          }
        : undefined;
    }
    if (version === undefined || version === 'published') {
      const requested = typeof inline?.environment === 'string' ? inline.environment : undefined;
      const environment = await chooseEnvironment(
        deps.configEntries,
        { tenant, id: service },
        requested,
      );
      if (!environment.ok) return undefined;
      const found = await published(tenant, service, environment.version);
      return found && { ...found, ...(environment.name ? { environment: environment.name } : {}) };
    }
    return typeof version === 'number' && Number.isInteger(version)
      ? published(tenant, service, version)
      : undefined;
  };

  const runCases = async (
    principal: Principal,
    tenant: string,
    subject: Subject,
    cases: TestCase[],
    meter: Meter,
    options: {
      avoidAsJudge?: string[];
      chargeTo?: string;
      run?: string;
      onCaseStart?: () => void;
      onCase?: (index: number, result: CaseResult) => Promise<void>;
      onQueue?: QueueWatch;
    } = {},
  ): Promise<Outcome> => {
    refuseThreads(cases);
    const served = modelsOf(subject.definition);
    const judgeTenant = options.chargeTo ?? tenant;
    const judgeId = cases.some((c) => caseTypeOf(c) === 'criteria')
      ? choice.pickJudge(await choice.usable(judgeTenant), judgeTenant, [
          ...served,
          ...(options.avoidAsJudge ?? []),
        ])
      : undefined;
    const judge = judgeId
      ? choice.judgeModel(principal, judgeTenant, judgeId, 'builder', meter)
      : undefined;
    const runCase = async (c: TestCase): Promise<CaseResult> => {
      const view = caseView(c);
      const base = {
        caseId: c.id,
        input: view.input,
        expected: view.expected,
        type: view.type,
        split: view.split,
      };
      const outcome = await deps.drafts.run({
        principal,
        tenant,
        definition: subject.definition,
        files: subject.files,
        parts: [{ kind: 'text', text: view.input }],
        origin: 'builder',
        ...(subject.variant ? { variant: subject.variant } : {}),
        ...(options.chargeTo ? { chargeTo: options.chargeTo } : {}),
      });
      meter.add(outcome);
      if (!outcome.ok)
        return {
          ...base,
          output: '',
          pass: false,
          reason: outcome.errors.map((e) => e.message).join('; '),
        };
      const usedModels = judgedModels(outcome.usage.byModel);
      const grade = await gradeAnswer(
        c,
        {
          ...defaultObserve(outcome.parts, []),
          text: outcome.answer,
          noAnswer: markedNotFound(outcome),
        },
        {
          ...(judge ? { judge } : {}),
          context: {
            servedModels: usedModels.length ? usedModels : served,
            modelFamily: choice.familyOf,
            refusalPatterns: platformRefusalPatterns,
          },
        },
      );
      return {
        ...base,
        output: outcome.answer,
        pass: grade.pass,
        ...(grade.reason ? { reason: grade.reason } : {}),
      };
    };
    const results: (CaseResult | undefined)[] = Array.from({ length: cases.length });
    const session = slots.session(options.run ?? randomUUID(), judgeTenant, options.onQueue);
    let next = 0;
    let stop: { error: unknown } | undefined;
    const worker = async () => {
      while (!stop && next < cases.length) {
        let release: () => void;
        try {
          release = await session.acquire();
        } catch (error) {
          stop ??= { error };
          return;
        }
        try {
          if (stop || next >= cases.length) return;
          const index = next++;
          if ((await deps.quota?.(judgeTenant, { fresh: true }))?.exhausted) {
            stop = { error: new Error(quotaStopMessage) };
            return;
          }
          const c = cases[index] as TestCase;
          options.onCaseStart?.();
          const result = await runCase(c);
          results[index] = result;
          await options.onCase?.(index, result);
        } catch (error) {
          stop ??= { error };
        } finally {
          release();
        }
      }
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(slots.limits.perRun, cases.length) }, worker),
      );
    } finally {
      session.end();
    }
    if (stop) throw stop.error;
    return summarize(results.filter((r): r is CaseResult => r !== undefined));
  };

  const optInEvaluatorIds: Record<OptInEvaluator, string> = {
    'claim-support': claimSupportJudgeId,
    'cell-support': cellSupportJudgeId,
    trajectory: trajectoryId,
    research: researchChecksId,
  };

  /** The deterministic evaluators that compute a publishing gate's metric from the answers alone. */
  const gateEvaluators: Record<string, string> = {
    'klarsprak-overall': 'klarsprak-checklist',
    'nynorsk-chrf': 'nynorsk-reference',
  };

  /** The gates a definition lists, so a run of it scores what those gates read. */
  const gatesOf = (spec: unknown): string[] => {
    const gates = (spec as { evaluation?: { gates?: unknown } } | undefined)?.evaluation?.gates;
    return Array.isArray(gates) ? gates.filter((g): g is string => typeof g === 'string') : [];
  };

  const evaluatorsFor = (cases: TestCase[], gates: string[] = [], set?: TestSet) => [
    'contract',
    ...(cases.some((c) => c.expected.sources.length > 0) ? ['retrieval'] : []),
    ...(cases.some((c) => c.grounding === 'sources-and-answer') ? ['claim-coverage'] : []),
    ...(cases.some((c) => caseTypeOf(c) === 'criteria') ? [criteriaJudgeId] : []),
    ...new Set(gates.flatMap((g) => (gateEvaluators[g] ? [gateEvaluators[g]] : []))),
    ...new Set((set?.spec.evaluators ?? []).map((e) => optInEvaluatorIds[e.id])),
  ];

  const save = (stored: StoredRun) => deps.evalStores.runs.save(stored);

  /** A run whose instance stopped is taken up again where it can be, and interrupted otherwise. */
  const settled = async (stored: StoredRun): Promise<StoredRun> => {
    const run = interruptedIfAbandoned(stored.tenant, stored.run, leases);
    if (run === stored.run) return stored;
    const resumed = await resume(stored).catch(() => undefined);
    if (resumed) return resumed;
    const interrupted: StoredRun = { ...stored, run };
    const replaced = await deps.evalStores.runs
      .replace(interrupted, { status: stored.run.status, heartbeatAt: stored.run.heartbeatAt })
      .catch(() => false);
    if (replaced) return interrupted;
    // The owner saved the run after it was read: show what it saved.
    return (await deps.evalStores.runs.get(stored.run.id)) ?? stored;
  };

  const runOf = async (tenant: string, id: string) => {
    const stored = await deps.evalStores.runs.get(id);
    return stored?.tenant === tenant ? settled(stored) : undefined;
  };

  const runsOf = async (tenant: string, service: string) =>
    Promise.all(
      (await deps.evalStores.runs.list({ tenant, service }))
        .filter((s) => s.run.tested !== undefined)
        .map(settled),
    );

  const latestCompleted = async (tenant: string, service: string, testSet?: string) =>
    (await runsOf(tenant, service)).find(
      (s) =>
        runState(s.run) === 'completed' &&
        // A run of a few marked cases does not show how the whole test set does.
        !s.run.tested?.selected &&
        (testSet === undefined || s.run.testSet.id === testSet),
    );

  const publishedBaseline = async (
    tenant: string,
    service: string,
    testSet: string,
    except: string,
  ) => {
    const found = await subjectOf(tenant, service, undefined);
    if (!found || typeof found.version !== 'number') return undefined;
    const validated = validateDefinition(found.definition, deps.plugins);
    const subject = definitionSubject(
      validated.ok ? validated.definition.spec : found.definition.spec,
    );
    return (await runsOf(tenant, service)).find(
      (s) =>
        s.run.id !== except &&
        s.run.testSet.id === testSet &&
        runState(s.run) === 'completed' &&
        !s.run.tested?.selected &&
        !s.run.tested?.split &&
        !s.run.tested?.variant &&
        !readsCandidate(s.run) &&
        (s.subject === subject || s.run.tested?.version === found.version),
    );
  };

  /** What each case answered, read from its task; empty once the task's content is erased. */
  const answersOf = async (run: EvalRun) => {
    const answers = new Map<string, string>();
    for (const r of run.results) {
      let answer = '';
      try {
        for await (const event of deps.events(r.task))
          if (event.type === 'kernel.result') answer = answerOfParts(event.data);
      } catch {
        answer = '';
      }
      answers.set(`${r.case}#${r.repeat}`, answer);
    }
    return answers;
  };

  /** The judges of a connection that the tenant has taken in use as building blocks. */
  const adoptedJudges = async (tenant: string, connection: string) => {
    const judgeOf = deps.traceSinks?.judgeOf;
    if (!judgeOf) return [];
    const prefix = blockKey('judge', '');
    return (await deps.configEntries.latest({ kind: adoptionKind, scope: tenant }))
      .filter(
        (e) =>
          !e.deleted &&
          (e.spec as { status?: string }).status === 'in_use' &&
          e.id.startsWith(prefix) &&
          judgeOf(connection, e.id.slice(prefix.length)),
      )
      .map((e) => e.id.slice(prefix.length))
      .sort();
  };

  /**
   * The rules of the connection's project as they meet a run of the test set (ADR 0040): the
   * adopted judges that reach it, and what refuses it. A judge whose filters leave the test set
   * out is no part of the run; a refused judge that reaches it, one not taken in use, and a rule
   * that would judge every span or that genki cannot read, refuse it.
   */
  const reachOf = async (
    tenant: string,
    connection: TraceConnection,
    adopted: string[],
    run: SinkRun,
  ) => {
    const sinks = deps.traceSinks;
    if (!sinks?.forRun) return undefined;
    const found = await sinks.forRun(tenant, connection, run);
    const reaching = found.judges.filter((j) => j.refused?.reason !== 'paused');
    return {
      ...found,
      used: found.judges.filter((j) => adopted.includes(j.id)),
      notInUse: reaching.filter((j) => !adopted.includes(j.id) && !j.refused),
      refused: reaching.filter((j) => !adopted.includes(j.id) && j.refused),
      unreadable: [
        ...reaching.filter((j) => !adopted.includes(j.id) && j.refused).map((j) => j.name),
        ...found.refusing.map((r) => r.name),
      ],
      gone: adopted.filter(
        (id) => !found.judges.some((j) => j.id === id) && !found.elsewhere.some((j) => j.id === id),
      ),
    };
  };

  /** The adopted judges that reach the run, as the project has them now; throws when it is refused. */
  const snapshotJudges = async (
    tenant: string,
    connection: TraceConnection,
    adopted: string[],
    run: SinkRun,
  ) => {
    const found = await reachOf(tenant, connection, adopted, run).catch((error: unknown) => {
      throw new TraceRefused(
        `the judges of the connection ${connection.id} could not be read: ${messageOf(error)}`,
      );
    });
    if (!found) return [];
    // Each refusal names its judge or rule, and reads in the person's language on its own.
    const unread = [...found.notInUse, ...found.refused].map((j) => j.name);
    const messages = [
      ...found.used.flatMap((j) => (j.refused ? [j.refused.message] : [])),
      ...(unread.length > 0
        ? [
            `the project of the connection ${connection.id} has active judges genki does not read: ${unread.join(', ')}; take them in use or switch them off in Langfuse`,
          ]
        : []),
      // A judge taken in use that now judges every span is refused for that, not as gone.
      ...found.refusing.map((r) => r.message),
      ...found.gone
        .filter((id) => !found.refusing.some((r) => id.endsWith(`/${r.name}`)))
        .map(
          (id) =>
            `the judge ${id} is no longer an active experiment judge in the project of the connection ${connection.id}`,
        ),
    ];
    const [first, ...more] = messages;
    if (first) throw new TraceRefused(first, more);
    return found.used;
  };

  /** The sink judges' reasons, kept only on each case's task for as long as its retention keeps them. */
  const judgeReasonsOf = async (run: EvalRun, isSinkJudge: IsSinkJudge) => {
    const reasons = new Map<string, Map<string, string>>();
    for (const r of run.results) {
      if (!r.scores.some((s) => isSinkJudge(s.evaluator) && s.state === 'scored')) continue;
      const said = new Map<string, string>();
      try {
        for await (const event of deps.events(r.task)) {
          const score = event.type === 'kernel.score' ? (event.data as Partial<Score>) : undefined;
          if (score?.evaluator && isSinkJudge(score.evaluator) && typeof score.reason === 'string')
            said.set(score.evaluator, score.reason);
        }
      } catch {
        continue;
      }
      reasons.set(`${r.case}#${r.repeat}`, said);
    }
    return reasons;
  };

  /** The residency a run of the definition has: as stated, or as completion fills it from its primary model. */
  const runResidency = (definition: Record<string, unknown>): Residency => {
    const stated = (
      isRecord(definition.spec) && isRecord(definition.spec.model)
        ? definition.spec.model.residency
        : undefined
    ) as Residency | undefined;
    if (stated && residencies.includes(stated)) return stated;
    const primary = modelsOf(definition)[0];
    return primary ? newServiceResidency(choice.residencyOf(primary)) : 'global';
  };

  /**
   * Where a run of the subject on the test set would be sent and which sink judges would score
   * it, before it starts, with the judges of other test sets apart.
   */
  const sendingOf = async (tenant: string, service: string, subject: Subject, set: TestSet) => {
    const covering = await connectionsCovering(deps.configEntries, tenant, service);
    const sink = covering[0];
    if (!sink) return { judges: [] };
    const adopted = await adoptedJudges(tenant, sink.id);
    const residency = runResidency(subject.definition);
    const dataset = await datasets.recorded(tenant, sink, service, set.metadata.id);
    const run: SinkRun = {
      testSet: set.metadata.id,
      version: set.metadata.version,
      ...(dataset ? { dataset: dataset.id } : {}),
    };
    // Judges that cannot be read refuse the run when it starts: say so before.
    const read = await reachOf(tenant, sink, adopted, run).catch((error: unknown) => ({
      error: messageOf(error),
    }));
    const unread = () => {
      if (!read) return undefined;
      if ('error' in read)
        return {
          reason: 'judges-unreadable' as const,
          connection: sink.id,
          message: read.error,
        };
      return read.notInUse.length + read.unreadable.length > 0
        ? {
            reason: 'judges-differ' as const,
            connection: sink.id,
            notInUse: read.notInUse.map((j) => j.name),
            unreadable: read.unreadable,
          }
        : undefined;
    };
    const reached = read && !('error' in read) ? read : undefined;
    const refused =
      covering.length > 1
        ? { reason: 'covered-twice' as const, connections: covering.map((c) => c.id) }
        : !residencyAllows(residency, sink.residency)
          ? { reason: 'residency' as const, service: residency, connection: sink.residency }
          : adopted.length > 0 && !sink.content
            ? { reason: 'no-content' as const, connection: sink.id }
            : unread();
    const named = (id: string) => ({ id, name: id.slice(id.indexOf('/') + 1) });
    return {
      connection: { id: sink.id, residency: sink.residency },
      // What reaches the test set, whatever else refuses the run.
      ...(reached
        ? { notInUse: reached.notInUse.map((j) => j.name), unreadable: reached.unreadable }
        : {}),
      judges: reached ? reached.used.map((j) => named(j.id)) : adopted.map(named),
      ...(reached && reached.elsewhere.length > 0
        ? { elsewhere: reached.elsewhere.map((j) => named(j.id)) }
        : {}),
      ...(refused ? { refused } : {}),
    };
  };

  type RunLease = ReturnType<typeof leases.hold<EvalRun>>;

  const keptPrincipal = (principal: Principal): Principal => {
    const kept = { ...principal };
    delete kept.name;
    delete kept.email;
    delete kept.orgNames;
    delete kept.expiresAt;
    if (kept.actor) kept.actor = keptPrincipal(kept.actor);
    return kept;
  };

  const remember = (tenant: string, run: string, resumable: Resumable) =>
    appendVersion<Resumable>(deps.configEntries, {
      kind: serviceEvalResumeKind,
      scope: tenant,
      id: run,
      spec: { ...resumable, principal: keptPrincipal(resumable.principal) },
      deleted: false,
      by: actorOf(resumable.principal.actor ?? resumable.principal),
      reason: 'Testkjøringen kan tas opp igjen etter en omstart',
    });

  const forget = (tenant: string, run: string) =>
    appendVersion(deps.configEntries, {
      kind: serviceEvalResumeKind,
      scope: tenant,
      id: run,
      spec: {},
      deleted: true,
      by: 'platform:eval',
      reason: 'Testkjøringen er ferdig',
    }).catch(() => undefined);

  const resumableOf = async (tenant: string, run: string) => {
    const entry = (await deps.configEntries.history(serviceEvalResumeKind, tenant, run)).at(-1);
    return entry && !entry.deleted ? (entry.spec as Resumable) : undefined;
  };

  const cancelMarked = async (tenant: string, run: string) => {
    const entry = (await deps.configEntries.history(serviceEvalCancelKind, tenant, run)).at(-1);
    return entry !== undefined && !entry.deleted;
  };

  const cancelledRun = (run: EvalRun): EvalRun => ({
    ...ended(run),
    status: 'cancelled',
    endedAt: leases.now().toISOString(),
  });

  const isCancel = (error: unknown) =>
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'cancelled';

  const tokensOf = (usage: EvalRun['usage']) =>
    [usage?.answers, usage?.judges].reduce(
      (n, u) => n + (u ? u.inputTokens + u.outputTokens : 0),
      0,
    );

  /** Runs the eval task of a run, from its first case or from where an earlier try left it. */
  const launch = (go: {
    principal: Principal;
    tenant: string;
    service: string;
    set: TestSet;
    cases: TestCase[];
    spec: unknown;
    prepared: PreparedDraft;
    lease: RunLease;
    first: EvalRun;
    setTask: (task: string) => void;
    resumable: boolean;
    sinkJudges: Awaited<ReturnType<typeof snapshotJudges>>;
    sink?: TraceConnection;
    prior?: PriorAttempt;
  }) => {
    const { principal, tenant, service, cases, prepared, lease, first, sink, sinkJudges } = go;
    // A finished case takes its place in the test set's order, repeat by repeat.
    const order = new Map(cases.map((c, i) => [c.id, i]));
    const rankOf = (r: { case: string; repeat: number }) =>
      r.repeat * cases.length + (order.get(r.case) ?? cases.length);
    // The draft's capability lives for one try; the service it tests is what runs compare by.
    const named = (services: string[]) =>
      services.map((s) =>
        s.startsWith(`${prepared.capability}@`)
          ? `${tenant}/${service}${s.slice(prepared.capability.length)}`
          : s,
      );
    let handed = false;
    return (async () => {
      try {
        if (await cancelMarked(tenant, first.id))
          throw Object.assign(new Error('the run was cancelled'), { code: 'cancelled' });
        const invoked = await deps.kernel.invoke(principal, deps.evalCapability as string, {
          data: {
            id: first.id,
            capability: prepared.capability,
            testSet: go.set,
            evaluators: [
              ...evaluatorsFor(cases, gatesOf(go.spec), go.set),
              ...sinkJudges.map((j) => j.id),
            ],
            provenance: { commit: first.provenance.commit, data: first.provenance.data },
            splits: first.splits,
            repeats: first.repeats,
            ...(sink ? { sink: sink.id } : {}),
            ...(sinkJudges.length > 0 ? { sinkJudges: sinkJudges.map((j) => j.snapshot) } : {}),
            // The judge is picked outside every model the service may answer with, fallback too.
            avoidAsJudge: modelsOf(go.prepared.definition),
            ...(go.prior ? { prior: go.prior } : {}),
          },
        });
        go.setTask(invoked.task);
        if (await cancelMarked(tenant, first.id))
          await deps.kernel.cancel(runCanceller, invoked.task).catch(() => undefined);
        // Notices are applied in order to the latest state, and never reopen a finished run.
        void (async () => {
          for await (const event of invoked.events) {
            const data = event.data as
              | {
                  kind?: string;
                  done?: number;
                  total?: number;
                  usage?: unknown;
                  result?: unknown;
                  place?: number;
                  case?: unknown;
                  repeat?: unknown;
                  served?: { servedModels?: unknown; services?: unknown };
                }
              | undefined;
            if (event.type !== 'kernel.notice') continue;
            if (data?.kind === 'eval.case' && typeof data.case === 'string') {
              const item = {
                case: data.case,
                repeat: typeof data.repeat === 'number' ? data.repeat : 0,
              };
              await lease.update(
                (run) => caseStarted(run, item, leases.now().toISOString()),
                'case',
              );
            }
            if (data?.kind === 'eval.progress' && data.done !== undefined) {
              const usage = evalRun.shape.usage.safeParse(data.usage);
              const result = evalRun.shape.results.element.safeParse(data.result);
              const servedModels = z.array(z.string()).safeParse(data.served?.servedModels);
              const services = z.array(z.string()).safeParse(data.served?.services);
              const at = leases.now().toISOString();
              let line: Record<string, unknown> | undefined;
              await lease.update((run) => {
                const next = progressed(
                  run,
                  { done: data.done ?? 0, total: data.total ?? 0 },
                  usage.success ? usage.data : undefined,
                  result.success ? result.data : undefined,
                  rankOf,
                  at,
                  servedModels.success && services.success
                    ? { servedModels: servedModels.data, services: named(services.data) }
                    : undefined,
                );
                if (result.success && next !== run) {
                  const began = run.current?.find(
                    (c) => c.case === result.data.case && c.repeat === result.data.repeat,
                  );
                  line = {
                    run: run.id,
                    tenant,
                    case: rankOf(result.data) + 1,
                    of: data.total,
                    ...(began ? { ms: Date.parse(at) - Date.parse(began.startedAt) } : {}),
                    tokens: tokensOf(next.usage) - tokensOf(run.usage),
                    outcome: passes(result.data.scores) ? 'passed' : 'failed',
                  };
                }
                return next;
              }, 'progress');
              if (line) deps.logger?.('eval case', line);
            }
            if (data?.kind === 'eval.queued')
              await lease.update((run) => queued(run, data.place), 'queued');
            if (data?.kind === 'eval.waiting') await lease.update(waitingForScores, 'waiting');
          }
        })().catch(() => undefined);
        const parts = await invoked.result;
        const json = parts.find((p) => p.body.kind === 'json')?.body;
        const result = evalRun.parse(json?.kind === 'json' ? json.json : undefined);
        // A cost a sink reports in USD is shown with the rate of its day, kept with the run.
        const usdNok =
          result.usage?.reported && Object.keys(result.usage.reported).length > 0
            ? await latestUsdNok(deps.configEntries).catch(() => undefined)
            : undefined;
        await lease.update((run) => {
          const { pace } = ended(run);
          return {
            ...result,
            startedAt: run.startedAt,
            ...(usdNok && result.usage ? { usage: { ...result.usage, usdNok } } : {}),
            provenance: { ...result.provenance, services: named(result.provenance.services) },
            ...(first.tested ? { tested: first.tested } : {}),
            progress: { done: cases.length * first.repeats, total: cases.length * first.repeats },
            ...(pace ? { pace } : {}),
            ...(run.resumes ? { resumes: run.resumes } : {}),
          };
        }, 'completed');
      } catch (error) {
        if (isCancel(error) || (await cancelMarked(tenant, first.id).catch(() => false))) {
          await lease.update(cancelledRun, 'cancelled').catch(() => undefined);
          return;
        }
        if (slots.draining()) {
          handed = go.resumable;
          await lease
            .update(
              go.resumable
                ? handedOver
                : (run) => ({
                    ...ended(run),
                    status: 'interrupted',
                    endedAt: leases.now().toISOString(),
                    error: restartMessage,
                  }),
              go.resumable ? 'handed over' : 'interrupted',
            )
            .catch(() => undefined);
          return;
        }
        await lease
          .update(
            (run) => ({
              ...ended(run),
              status: 'failed',
              endedAt: leases.now().toISOString(),
              // The eval run stops at the quota before a case; say so as the portal's runs do.
              error: messageOf(error).endsWith('the monthly token quota is used up')
                ? quotaStopMessage
                : messageOf(error),
            }),
            'failed',
          )
          .catch(() => undefined);
      } finally {
        lease.release();
        prepared.release();
        if (go.resumable && !handed) await forget(tenant, first.id);
        // Deliveries are recorded before each batch goes out (deliveryGate); closing only flushes.
        if (sink) await deps.traceSinks?.close(first.id).catch(() => []);
      }
    })();
  };

  const startRun = async (
    principal: Principal,
    tenant: string,
    service: string,
    set: TestSet,
    subject: Subject,
    split?: CaseSplit,
    only?: string[],
    options: { trace?: boolean; data?: string; repeats?: number } = {},
  ) => {
    if (!deps.evalCapability) throw new Error('the platform has no eval capability');
    refuseThreads(casesIn(set, split, only));
    // Locked cases never leave the platform, so a run of them alone sends nothing anywhere.
    const sendable = split !== 'locked';
    const covering = sendable ? await connectionsCovering(deps.configEntries, tenant, service) : [];
    const adopted = new Map(
      await Promise.all(
        covering.map(async (c) => [c.id, await adoptedJudges(tenant, c.id)] as const),
      ),
    );
    // A run goes to a sink only when it asks, and the sink's judges score only a run sent there.
    const traced = sendable && options.trace === true;
    const unsentJudges = traced ? [] : [...adopted.values()].flat();
    const sink = traced ? covering[0] : undefined;
    if (traced) {
      if (!sink || !deps.traceSinks)
        throw new TraceRefused(`no trace connection covers the service ${service}`);
      if (covering.length > 1)
        throw new TraceRefused(
          `two trace connections cover the service ${service}: ${covering.map((c) => c.id).join(', ')}`,
        );
    }
    const prepared = await deps.drafts.prepare({
      principal,
      tenant,
      definition: subject.definition,
      files: subject.files,
      origin: 'builder',
      ...(typeof subject.version === 'number' ? { version: subject.version } : {}),
      ...(subject.variant ? { variant: subject.variant } : {}),
    });
    if (!prepared.ok) throw new RunRefused(prepared.errors);
    if (sink) {
      // The residency the run has, filled from its model when the draft leaves it out.
      const residency = residencyOf(prepared.definition);
      if (!residencyAllows(residency, sink.residency)) {
        prepared.release();
        throw new TraceRefused(
          `the service's residency ${residency} does not allow the connection's ${sink.residency}`,
        );
      }
    }
    // Looked up only after the run's checks pass, so a refused run writes nothing (ADR 0040).
    const dataset = sink
      ? await datasets.ensure(tenant, sink, service, set.metadata.id).catch((error: unknown) => {
          prepared.release();
          throw new TraceRefused(
            `the dataset of the test set ${set.metadata.id} could not be found or made in the project of the connection ${sink.id}: ${messageOf(error)}`,
          );
        })
      : undefined;
    const sinkJudges = sink
      ? await snapshotJudges(tenant, sink, adopted.get(sink.id) ?? [], {
          testSet: set.metadata.id,
          version: set.metadata.version,
          ...(dataset ? { dataset: dataset.id } : {}),
        }).catch((error: unknown) => {
          prepared.release();
          throw error;
        })
      : [];
    const cases = casesIn(set, split, only);
    const model = answeringModel(subject);
    const runId = randomUUID();
    // Where the sink shows the run's experiment; a run is no less valid without the link.
    const experiment =
      sink && deps.traceSinks?.experimentUrl
        ? await deps.traceSinks.experimentUrl(tenant, sink, runId).catch(() => undefined)
        : undefined;
    const startedAt = leases.now().toISOString();
    const validated = validateDefinition(subject.definition, deps.plugins);
    const spec = validated.ok ? validated.definition.spec : subject.definition.spec;
    const first: EvalRun = {
      id: runId,
      testSet: { tenant, id: set.metadata.id, version: set.metadata.version },
      capability: prepared.capability,
      splits: split ? splitsFor(split) : ['train', 'validation', 'holdout'],
      repeats: options.repeats ?? 1,
      startedAt,
      endedAt: startedAt,
      provenance: {
        commit: deps.appVersion ?? 'dev',
        // What the service read: the live catalog, or a candidate generation it was granted.
        data: options.data ?? 'live',
        servedModels: [],
        judges: [],
        services: [],
      },
      results: [],
      metrics: {},
      byTag: {},
      incomplete: [],
      status: 'running',
      progress: { done: 0, total: cases.length * (options.repeats ?? 1) },
      tested: {
        version: subject.version,
        ...(subject.draftRevision ? { draftRevision: subject.draftRevision } : {}),
        ...(subject.variant ? { variant: subject.variant } : {}),
        ...(split ? { split } : {}),
        ...(sink ? { sink: sink.id } : {}),
        ...(experiment ? { experiment } : {}),
        ...(unsentJudges.length > 0 ? { unsentJudges } : {}),
        ...(subject.environment ? { environment: subject.environment } : {}),
        ...(model ? { model } : {}),
        ...(only ? { selected: only } : {}),
        answers: answerSubject(spec, subject.files),
      },
      ...leases.stamp(),
    };
    const record = { tenant, service, subject: definitionSubject(spec) };
    let task = '';
    const lease = leases.hold(`${tenant}/${first.id}`, first, (run) =>
      save({ ...record, task, run }),
    );
    // A run sent to a sink is not taken up again: its judges and dataset belong to the first try.
    const resumable = !sink;
    try {
      if (resumable)
        await remember(tenant, first.id, {
          principal,
          service,
          subject,
          ...(split ? { split } : {}),
          ...(only ? { only } : {}),
        });
      await lease.update((run) => run, 'started');
    } catch (error) {
      lease.release();
      prepared.release();
      if (resumable) await forget(tenant, first.id);
      throw error;
    }
    if (sink)
      deps.traceSinks?.open(
        first.id,
        tenant,
        sink,
        deps.traceDeliveries
          ? deliveryGate({
              configEntries: deps.configEntries,
              deliveries: deps.traceDeliveries,
              tenant,
              sink: sink.id,
              opened: { host: sink.host, publicKey: sink.publicKey },
              now: () => leases.now().toISOString(),
            })
          : undefined,
        deps.traceSinks.fieldsOf?.(sinkJudges) ?? [],
        dataset?.id,
      );
    const done = launch({
      principal,
      tenant,
      service,
      set: only ? { ...set, spec: { ...set.spec, cases } } : set,
      cases,
      spec,
      prepared,
      lease,
      first,
      setTask: (t) => (task = t),
      resumable,
      sinkJudges,
      ...(sink ? { sink } : {}),
    });
    slots.track(done);
    return { run: first, done };
  };

  /** Takes up a run another instance left: only its unfinished cases, as the person who started it. */
  const resume = async (stored: StoredRun): Promise<StoredRun | undefined> => {
    const { tenant, run } = stored;
    if (finished(run)) return undefined;
    if (await cancelMarked(tenant, run.id)) {
      const stopped: StoredRun = { ...stored, run: cancelledRun(run) };
      const won = await deps.evalStores.runs
        .replace(stopped, { status: run.status, heartbeatAt: run.heartbeatAt })
        .catch(() => false);
      await forget(tenant, run.id);
      return won ? stopped : ((await deps.evalStores.runs.get(run.id)) ?? stored);
    }
    if (runState(run) !== 'running' || !stored.service) return undefined;
    const resumable = await resumableOf(tenant, run.id);
    if (!resumable) return undefined;
    if ((run.resumes ?? 0) >= maxResumes) {
      await forget(tenant, run.id);
      return undefined;
    }
    // A stopping instance leaves the run to the next one.
    if (slots.draining()) return stored;
    const set = await deps.evalStores.testSets.get(tenant, run.testSet.id, run.testSet.version);
    if (!set) {
      await forget(tenant, run.id);
      return undefined;
    }
    const { principal, subject } = resumable;
    const cases = casesIn(set, resumable.split, resumable.only);
    const claimed: EvalRun = { ...ended(run), resumes: (run.resumes ?? 0) + 1, ...leases.stamp() };
    delete claimed.pace;
    const record = {
      tenant,
      service: stored.service,
      ...(stored.subject ? { subject: stored.subject } : {}),
    };
    let task = stored.task;
    const lease = leases.hold(`${tenant}/${run.id}`, claimed, (r) =>
      save({ ...record, task, run: r }),
    );
    const won = await deps.evalStores.runs
      .replace(
        { ...record, task, run: claimed },
        { status: run.status, heartbeatAt: run.heartbeatAt },
      )
      .catch(() => false);
    if (!won) {
      lease.release();
      return (await deps.evalStores.runs.get(run.id)) ?? stored;
    }
    const prepared = await deps.drafts
      .prepare({
        principal,
        tenant,
        definition: subject.definition,
        files: subject.files,
        origin: 'builder',
        ...(typeof subject.version === 'number' ? { version: subject.version } : {}),
        ...(subject.variant ? { variant: subject.variant } : {}),
      })
      .catch((error: unknown) => ({ ok: false as const, errors: [{ message: messageOf(error) }] }));
    if (!prepared.ok) {
      await lease
        .update(
          (r) => ({
            ...ended(r),
            status: 'failed',
            endedAt: leases.now().toISOString(),
            error: prepared.errors.map((e) => e.message).join('; '),
          }),
          'failed',
        )
        .catch(() => undefined);
      lease.release();
      await forget(tenant, run.id);
      return (await deps.evalStores.runs.get(run.id)) ?? stored;
    }
    const validated = validateDefinition(subject.definition, deps.plugins);
    const done = launch({
      principal,
      tenant,
      service: stored.service,
      set: resumable.only ? { ...set, spec: { ...set.spec, cases } } : set,
      cases,
      spec: validated.ok ? validated.definition.spec : subject.definition.spec,
      prepared,
      lease,
      first: claimed,
      setTask: (t) => (task = t),
      resumable: true,
      sinkJudges: [],
      prior: {
        results: run.results,
        usage: run.usage,
        servedModels: run.provenance.servedModels,
        services: run.provenance.services,
      },
    });
    slots.track(done);
    onBackground?.(done);
    return { ...record, task, run: claimed };
  };

  const cancelRun = async (
    tenant: string,
    service: string,
    id: string,
    by: string,
    reason: string,
  ): Promise<{ state: EvalRun['status'] | 'cancelling' } | undefined> => {
    const stored = await deps.evalStores.runs.get(id);
    if (!stored || stored.tenant !== tenant || stored.service !== service) return undefined;
    if (finished(stored.run)) return { state: runState(stored.run) };
    if (!(await cancelMarked(tenant, id)))
      await appendVersion(deps.configEntries, {
        kind: serviceEvalCancelKind,
        scope: tenant,
        id,
        spec: { run: id },
        deleted: false,
        by,
        reason,
      });
    const current = await settled(stored);
    if (finished(current.run)) return { state: runState(current.run) };
    if (current.task) await deps.kernel.cancel(runCanceller, current.task).catch(() => undefined);
    return { state: 'cancelling' };
  };

  /** Every run left unfinished on any instance, taken up again or settled. */
  const resumeAbandoned = async () => {
    if (slots.draining()) return;
    for (const entry of await deps.configEntries.latest({ kind: serviceEvalResumeKind })) {
      if (entry.deleted) continue;
      const stored = await deps.evalStores.runs.get(entry.id).catch(() => undefined);
      if (!stored || stored.tenant !== entry.scope) continue;
      if (finished(stored.run)) await forget(stored.tenant, stored.run.id);
      else await settled(stored).catch(() => undefined);
    }
  };

  return {
    choice,
    drafts,
    draftOf,
    saveDraft,
    deleteDraft,
    published,
    subjectOf,
    runCases,
    runOf,
    runsOf,
    latestCompleted,
    publishedBaseline,
    answersOf,
    judgeReasonsOf,
    sendingOf,
    leases,
    startRun,
    cancelRun,
    resumeAbandoned,
  };
};

export type ServiceEval = ReturnType<typeof serviceEval>;
