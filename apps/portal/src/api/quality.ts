import type { ApiContext } from '../api';
import { translator, type T } from '../i18n';
import { ApiError } from './error';

export type CaseType = 'criteria' | 'exact' | 'must_reject';
export type CaseSplit = 'locked' | 'open';
export type RunVersion = 'draft' | 'published' | number;

export interface ServiceTestSet {
  id: string;
  name: string;
  cases: number;
  split?: { locked: number; open: number };
  /** The Langfuse dataset its sent runs are linked to, in the connection covering the service. */
  dataset?: { connection: string; name: string };
}

export interface ServiceCase {
  id: string;
  input: string;
  expected: string;
  type: CaseType;
  split: CaseSplit;
}

/** A reference answer and named criteria, as a judge reads them. */
export interface CaseExpectation {
  referenceAnswer?: string;
  criteria?: Record<string, string>;
}

export type NewServiceCase = Omit<ServiceCase, 'id' | 'expected'> & {
  expected: string | CaseExpectation;
};

export interface MetricSummary {
  mean: number;
  ci: [number, number];
  n: number;
}

export interface EvalRun {
  id: string;
  status:
    | 'running'
    | 'waiting-for-scores'
    | 'completed'
    | 'failed'
    | 'interrupted'
    | 'cancelled'
    | (string & {});
  testSet: string;
  version: RunVersion;
  draftRevision?: number;
  model?: string;
  selected?: string[];
  startedAt: string;
  startedBy?: string;
  startedByName?: string;
  startedByYou?: true;
  endedAt?: string | null;
  score?: number | null;
  passed?: number | null;
  total?: number | null;
  finished?: number;
  queuePlace?: number;
  /** The cases running now and when each started. */
  current?: { case: string; startedAt: string }[];
  secondsPerCase?: number;
  /** When the run should be done at the pace it keeps. */
  endsAt?: string;
  /** How many times the run was taken up again after a restart. */
  resumed?: number;
  cost?: number | null;
  answerCost?: number | null;
  metrics?: Record<string, MetricSummary>;
  incomplete?: {
    evaluator: string;
    reason: string;
    missing?: number;
    failed?: number;
    of?: number;
  }[];
  judges?: string[];
  /** Judges recorded at an older version than the one in use now. */
  staleJudges?: string[];
  /** Why a failed or interrupted run stopped. */
  error?: string;
  /** Langfuse judges: advisory, shown apart from genki's metrics. */
  sinkJudges?: SinkJudgeSummary[];
  /** Where Langfuse shows the run as an experiment. */
  experiment?: string;
  /** The USD/NOK rate the run shows reported costs with, and its day. */
  usdNok?: { rate: number; date: string };
  /** What Langfuse judges the run did not use cost on its cases, such as one switched on during it. */
  sinkOthers?: ReportedCost;
  /** The Langfuse judges in use that did not score the run, because it was not sent. */
  unsentJudges?: { id: string; name: string }[];
}

export interface SinkJudgeSummary {
  id: string;
  name: string;
  version: string;
  dataType?: string;
  metric?: MetricSummary;
  categories?: Record<string, number>;
  notApplicable: number;
  missing: number;
  failed: number;
  of: number;
  /** What changed in the judge since the run started; empty when nothing did. */
  changed: string[];
  /** What Langfuse reports the judge's own calls used; only for those who see usage. */
  reported?: ReportedCost;
  /** Agreement with the accepted labels of the same judge (tenant, connection, name). */
  labels?: SinkAgreement;
}

/** Cohen's kappa and the share alike over accepted labels; how many another version scored. */
export interface SinkAgreement {
  n: number;
  kappa?: number;
  observed?: number;
  otherVersions: number;
  unpaired: number;
}

/** What Langfuse reports judge calls cost: tokens, USD where priced, and calls not yet reported. */
export interface ReportedCost {
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  unpriced: number;
  unread?: number;
}

export interface CaseJudgement {
  judge: string;
  state: 'scored' | 'not-applicable' | 'pending' | 'failed' | 'missing';
  value: number | null;
  dataType?: string;
  asItCame?: unknown;
  reason?: string;
}

export interface EvalCaseResult {
  caseId: string;
  input: string;
  expected: string;
  output: string;
  pass: boolean;
  reason?: string;
  judges?: CaseJudgement[];
  task?: string;
}

export type RunResidency = 'norway' | 'eu' | 'global';

/** Where a run would be sent and which Langfuse judges would score it, before it starts. */
export interface RunSending {
  connection?: { id: string; residency: RunResidency };
  judges: { id: string; name: string }[];
  /** Judges in the project whose filters leave the test set out, such as another test set's. */
  elsewhere?: { id: string; name: string }[];
  /** Judges that reach the test set and are not taken in use, whatever else refuses the run. */
  notInUse?: string[];
  /** Rules that reach the test set and refuse a sent run, whatever else refuses it. */
  unreadable?: string[];
  refused?:
    | { reason: 'residency'; service: RunResidency; connection: RunResidency }
    | { reason: 'covered-twice'; connections: string[] }
    | { reason: 'no-content'; connection: string }
    | { reason: 'judges-differ'; connection: string; notInUse: string[]; unreadable: string[] }
    | { reason: 'judges-unreadable'; connection: string; message: string };
}

export interface EvalRunDetail extends EvalRun {
  cases: EvalCaseResult[];
}

export type CandidateOrigin = 'feedback' | 'playground' | 'assistant' | (string & {});

export interface Candidate {
  id: string;
  input: string;
  expected?: string;
  origin: CandidateOrigin;
  status: string;
  createdAt: string;
}

export interface NewCandidate {
  service: string;
  input: string;
  expected?: string;
  origin: CandidateOrigin;
  task?: string;
  testSet?: string;
}

export interface CandidateReview {
  decision: 'accept' | 'reject';
  testSet?: string;
  expected?: string;
  type?: CaseType;
}

export type ImprovementStatus = 'running' | 'ready' | 'failed' | 'approved' | 'rejected';

export interface Improvement {
  id: string;
  status: ImprovementStatus;
  language?: string;
  change?: { path: string; before: string; after: string };
  scores?: {
    testSet: string;
    before: number;
    after: number;
    passedBefore: number;
    passedAfter: number;
    total: number;
  };
  examples?: { input: string; before: string; after: string }[];
  reasons?: string[] | string;
  createdAt: string;
  decision?: { approved: boolean; at: string; reason: string };
}

export interface ServiceDraft {
  revision: number;
  definition: Record<string, unknown>;
  files: Record<string, string>;
  at: string;
  reason: string;
  by?: string;
  byName?: string | null;
  baseVersion?: number;
  latestVersion?: number;
}

export interface ServiceDraftSummary {
  id: string;
  name: string | null;
  purpose: string;
  outputKind: string;
  latestVersion: number | null;
  revision: number;
  at: string;
  by: string;
  byName?: string;
}

export interface DraftConflict {
  path: string;
  published: unknown;
  draft: unknown;
}

export interface OpenedDraft extends ServiceDraft {
  behind: boolean;
  conflicts: DraftConflict[];
  rebasedFrom?: number;
}

export interface DraftRebase {
  draft: ServiceDraft;
  conflicts: DraftConflict[];
  applied: boolean;
}

const isFinished = (r: EvalRun) => r.status === 'completed' && typeof r.total === 'number';

export const latestRunFact = (runs: EvalRun[], t: T = translator('nb')) => {
  const done = runs.filter(isFinished).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const last = done[0];
  if (!last || !last.total) return t('services.scoreNotRun');
  const passed = last.passed ?? 0;
  return t('services.scorePassed', {
    passed,
    total: last.total,
    percent: Math.round((passed / last.total) * 100),
  });
};

export const qualityApi = ({ get, request, tenantPath, invalidate }: ApiContext) => {
  const service = (tenant: string, id: string) =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(id)}`;
  const set = (tenant: string, id: string) =>
    `${tenantPath(tenant)}/test-sets/${encodeURIComponent(id)}`;
  const why = (reason: string) => ({ 'change-reason': reason });

  const api = {
    drafts: async (tenant: string, signal?: AbortSignal) =>
      (await get<{ data: ServiceDraftSummary[] }>(`${tenantPath(tenant)}/service-drafts`, signal))
        .data,
    draft: async (tenant: string, id: string, signal?: AbortSignal) => {
      try {
        const draft = await get<Partial<ServiceDraft> | undefined>(
          `${service(tenant, id)}/draft`,
          signal,
        );
        return draft?.definition && typeof draft.revision === 'number'
          ? ({ files: {}, ...draft } as ServiceDraft)
          : undefined;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return undefined;
        throw error;
      }
    },
    openDraft: async (
      tenant: string,
      id: string,
      reason: string,
      retry = true,
    ): Promise<OpenedDraft | undefined> => {
      try {
        const draft = await request<
          | (Partial<OpenedDraft> & { baseVersion?: number | null; latestVersion?: number | null })
          | null
        >('GET', `${service(tenant, id)}/draft?rebase=clean`, undefined, why(reason));
        if (typeof draft?.rebasedFrom === 'number') invalidate?.(tenant);
        if (!draft?.definition || typeof draft.revision !== 'number') return undefined;
        const { baseVersion, latestVersion, ...rest } = draft;
        return {
          files: {},
          ...rest,
          ...(typeof baseVersion === 'number' ? { baseVersion } : {}),
          ...(typeof latestVersion === 'number' ? { latestVersion } : {}),
          behind: draft.behind === true,
          conflicts: draft.conflicts ?? [],
        } as OpenedDraft;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return undefined;
        if (retry && error instanceof ApiError && error.status === 409)
          return api.openDraft(tenant, id, reason, false);
        throw error;
      }
    },
    saveDraft: (
      tenant: string,
      id: string,
      body: {
        definition: Record<string, unknown>;
        files: Record<string, string>;
        revision: number;
      },
      reason: string,
    ) => request<ServiceDraft>('PUT', `${service(tenant, id)}/draft`, body, why(reason)),
    rebaseDraft: async (tenant: string, id: string, reason: string, onlyIfClean = false) => {
      const result = await request<{
        draft: Omit<ServiceDraft, 'files'> & { files?: Record<string, string> };
        conflicts?: DraftConflict[];
        applied?: boolean;
      }>(
        'POST',
        `${service(tenant, id)}/draft/rebase`,
        onlyIfClean ? { onlyIfClean } : {},
        why(reason),
      );
      return {
        draft: { ...result.draft, files: result.draft.files ?? {} },
        conflicts: result.conflicts ?? [],
        applied: result.applied ?? true,
      } satisfies DraftRebase;
    },
    deleteDraft: (tenant: string, id: string, revision: number, reason: string) =>
      request<{ revision: number }>(
        'DELETE',
        `${service(tenant, id)}/draft`,
        { revision },
        why(reason),
      ),
    testSets: async (tenant: string, id: string, signal?: AbortSignal) =>
      (await get<{ data: ServiceTestSet[] }>(`${service(tenant, id)}/test-sets`, signal)).data,
    createTestSet: (
      tenant: string,
      body: { id?: string; name: string; service: string },
      reason: string,
    ) => request<ServiceTestSet>('POST', `${tenantPath(tenant)}/test-sets`, body, why(reason)),
    cases: async (tenant: string, setId: string, signal?: AbortSignal) =>
      (await get<{ data: ServiceCase[] }>(`${set(tenant, setId)}/cases`, signal)).data,
    addCase: (tenant: string, setId: string, body: NewServiceCase, reason: string) =>
      request<ServiceCase>('POST', `${set(tenant, setId)}/cases`, body, why(reason)),
    deleteCase: (tenant: string, setId: string, caseId: string, reason: string) =>
      request<unknown>(
        'DELETE',
        `${set(tenant, setId)}/cases/${encodeURIComponent(caseId)}`,
        {},
        why(reason),
      ),
    startRun: (
      tenant: string,
      id: string,
      body: {
        testSet: string;
        version?: RunVersion;
        split?: CaseSplit;
        cases?: string[];
        trace?: boolean;
      },
      reason: string,
    ) => request<{ id: string }>('POST', `${service(tenant, id)}/eval-runs`, body, why(reason)),
    runs: async (tenant: string, id: string, signal?: AbortSignal) =>
      (await get<{ data: EvalRun[] }>(`${service(tenant, id)}/eval-runs`, signal)).data,
    /** What a run of the test set sent to Langfuse would meet there, before it starts. */
    sending: (
      tenant: string,
      id: string,
      version: RunVersion,
      testSet: string,
      signal?: AbortSignal,
    ) =>
      get<RunSending>(
        `${service(tenant, id)}/eval-runs/sending?${
          version === 'published' ? '' : `version=${encodeURIComponent(String(version))}&`
        }testSet=${encodeURIComponent(testSet)}`,
        signal,
      ),
    run: (tenant: string, runId: string, signal?: AbortSignal) =>
      get<EvalRunDetail>(`${tenantPath(tenant)}/eval-runs/${encodeURIComponent(runId)}`, signal),
    candidates: async (tenant: string, id: string, signal?: AbortSignal) =>
      (
        await get<{ data: Candidate[] }>(
          `${tenantPath(tenant)}/testcase-candidates?service=${encodeURIComponent(id)}`,
          signal,
        )
      ).data,
    proposeCandidate: (tenant: string, body: NewCandidate, reason: string) =>
      request<Candidate>(
        'POST',
        `${tenantPath(tenant)}/testcase-candidates`,
        { ...body, question: body.input },
        why(reason),
      ),
    reviewCandidate: (tenant: string, candidateId: string, body: CandidateReview, reason: string) =>
      request<unknown>(
        'POST',
        `${tenantPath(tenant)}/testcase-candidates/${encodeURIComponent(candidateId)}/review`,
        body,
        why(reason),
      ),
    startImprovement: (tenant: string, id: string, reason: string, language?: string) =>
      request<{ id: string }>(
        'POST',
        `${service(tenant, id)}/improvements`,
        language ? { language } : {},
        why(reason),
      ),
    improvements: async (tenant: string, id: string, signal?: AbortSignal) =>
      (await get<{ data: Improvement[] }>(`${service(tenant, id)}/improvements`, signal)).data,
    decideImprovement: (
      tenant: string,
      id: string,
      improvementId: string,
      approve: boolean,
      reason: string,
    ) =>
      request<Improvement>(
        'POST',
        `${service(tenant, id)}/improvements/${encodeURIComponent(improvementId)}/decision`,
        { approve },
        why(reason),
      ),
  };
  return api;
};
