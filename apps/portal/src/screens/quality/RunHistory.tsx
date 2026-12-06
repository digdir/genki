import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Fieldset,
  Heading,
  Link,
  Paragraph,
  Table,
  Tag,
} from '@digdir/designsystemet-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../api';
import type {
  CaseJudgement,
  EvalRun,
  ReportedCost,
  RunSending,
  RunVersion,
  ServiceTestSet,
  SinkAgreement,
} from '../../api/quality';
import { storageLabels } from '../../data/building-blocks';
import { formatKroner, httpStatusOf, usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import type { Format, PlainKey, T } from '../../i18n';
import { modelLabel } from '../../models';
import { needsRight, useRights } from '../../Shell';
import { ErrorState, Loading } from '../../states';
import { durationBetween, formatDuration } from '../log/format';
import { problemTitle, type SetFlash } from './shared';

const pollMs = 2000;

export const versionText = (t: T, v: RunVersion) =>
  v === 'draft'
    ? t('quality.versionDraft')
    : v === 'published'
      ? t('quality.versionPublished')
      : t('quality.versionN', { version: v });

const statusTag = (
  t: T,
  r: EvalRun,
): [string, 'success' | 'danger' | 'warning' | 'info' | 'neutral'] =>
  r.status === 'completed'
    ? [t('quality.runDone'), 'success']
    : r.status === 'failed'
      ? [t('quality.runFailed'), 'danger']
      : r.status === 'interrupted'
        ? [t('quality.runInterrupted'), 'warning']
        : r.status === 'waiting-for-scores'
          ? [t('quality.runWaiting'), 'info']
          : typeof r.queuePlace === 'number' && r.status === 'running'
            ? [t('quality.runQueued', { place: r.queuePlace }), 'neutral']
            : r.status === 'running'
              ? [t('quality.runRunning'), 'info']
              : [r.status, 'neutral'];

const percent = (f: Format, score: number | null | undefined) =>
  typeof score === 'number' ? f.percent(score) : '–';

const passedText = (t: T, r: EvalRun) =>
  typeof r.passed !== 'number' || typeof r.total !== 'number'
    ? '–'
    : typeof r.finished === 'number' && r.finished < r.total
      ? t('quality.passedOfFinished', { passed: r.passed, finished: r.finished, total: r.total })
      : t('quality.passedOf', { passed: r.passed, total: r.total });

const costText = (t: T, f: Format, r: EvalRun) =>
  typeof r.cost === 'number'
    ? formatKroner(r.cost, f, t)
    : t(r.status === 'interrupted' ? 'quality.costUnknown' : 'quality.notPricedLower');

export const active = (r: EvalRun) => r.status === 'running' || r.status === 'waiting-for-scores';

const leftText = (t: T, endsAt: string) => {
  const minutes = Math.ceil((Date.parse(endsAt) - Date.now()) / 60_000);
  return minutes > 0 ? t('quality.runLeft', { minutes }) : t('quality.runLeftSoon');
};

/** What a run is doing: the cases running now, its pace and the time left. */
const RunActivity = ({ run }: { run: EvalRun }) => {
  const { t } = usePortalFormat();
  const running = run.status === 'running';
  const lines = [
    ...(running && run.current?.length
      ? [t('quality.runNow', { cases: run.current.map((c) => c.case).join(', ') })]
      : []),
    ...(running && typeof run.secondsPerCase === 'number'
      ? [t('quality.runPace', { seconds: run.secondsPerCase })]
      : []),
    ...(running && run.endsAt ? [leftText(t, run.endsAt)] : []),
    ...(run.resumed ? [t('quality.runResumed')] : []),
  ];
  return lines.map((line) => (
    <div key={line} className="small">
      {line}
    </div>
  ));
};

const metricKeys: Record<string, PlainKey> = {
  'exact-text': 'quality.metricExactText',
  'non-empty-answer': 'quality.metricNonEmpty',
  refusal: 'quality.metricRefusal',
  'judge.criteria': 'quality.metricCriteria',
  'answer-pattern': 'quality.metricAnswerPattern',
};

export const metricLabel = (t: T, metric: string) => {
  const key = metricKeys[metric];
  return key ? t(key) : metric;
};

/** What a judge left unscored, said from the counts so it reads in the person's language. */
const incompleteText = (t: T, i: NonNullable<EvalRun['incomplete']>[number]) =>
  i.of === undefined
    ? i.reason
    : [
        ...(i.missing
          ? [t('quality.runMissing', { judge: i.evaluator, count: i.missing, of: i.of })]
          : []),
        ...(i.failed
          ? [t('quality.runJudgeFailed', { judge: i.evaluator, count: i.failed, of: i.of })]
          : []),
      ].join(' ');

/** A Langfuse judge's name on a case: its rule, as the run's summary names it. */
const sinkJudgeName = (run: EvalRun, judge: string) =>
  run.sinkJudges?.find((j) => j.id === judge)?.name ?? judge.slice(judge.indexOf('/') + 1);

const verdictText = (t: T, f: Format, j: CaseJudgement) => {
  if (j.state === 'not-applicable') return t('quality.verdictNotApplicable');
  if (j.state === 'pending') return t('quality.verdictPending');
  if (j.state === 'missing') return t('quality.verdictMissing');
  if (j.state === 'failed') return t('quality.verdictFailed');
  if (j.asItCame !== undefined) return String(j.asItCame);
  if (j.dataType === 'BOOLEAN')
    return t(j.value === 1 ? 'quality.verdictYes' : 'quality.verdictNo');
  return j.value === null ? '' : f.percent(j.value);
};

/** A Langfuse judge's agreement with its accepted labels, as one line (ADR 0003's kappa). */
const agreementText = (t: T, f: Format, labels: SinkAgreement) =>
  [
    labels.n === 0 || labels.kappa === undefined || labels.observed === undefined
      ? t('quality.sinkAgreementNone')
      : [
          t('quality.sinkAgreement', {
            kappa: f.decimal(labels.kappa, 2),
            alike: f.percent(labels.observed),
            n: labels.n,
          }),
          ...(labels.otherVersions > 0
            ? [t('quality.sinkAgreementOther', { count: labels.otherVersions })]
            : []),
        ].join(' '),
    ...(labels.unpaired > 0
      ? [t('quality.sinkAgreementUnpaired', { count: labels.unpaired })]
      : []),
  ].join(' · ');

/** What Langfuse reports calls cost: kroner at the run's rate, dollars until one is known. */
const reportedCostText = (t: T, f: Format, reported: ReportedCost, usdNok: EvalRun['usdNok']) => {
  const tokens = f.number(reported.inputTokens + reported.outputTokens);
  const cost =
    reported.costUsd === null
      ? t('quality.sinkCostTokens', { tokens })
      : usdNok
        ? t('quality.sinkCostKroner', {
            kroner: f.currency(reported.costUsd * usdNok.rate, { digits: 2 }),
            usd: f.decimal(reported.costUsd, 4),
            rate: f.decimal(usdNok.rate, 4),
            date: f.date(usdNok.date),
            tokens,
          })
        : t('quality.sinkCostUsd', { usd: f.decimal(reported.costUsd, 4), tokens });
  return [
    cost,
    ...(reported.unpriced > 0 ? [t('quality.sinkCostUnpriced', { count: reported.unpriced })] : []),
    ...((reported.unread ?? 0) > 0
      ? [t('quality.sinkCostUnread', { count: reported.unread ?? 0 })]
      : []),
  ].join(' ');
};

export const NotSentNote = ({ run }: { run: EvalRun }) => {
  const { t } = usePortalFormat();
  return run.unsentJudges?.length ? (
    <Paragraph data-size="sm">
      {t('quality.runNotSent', { judges: run.unsentJudges.map((j) => j.name).join(', ') })}
    </Paragraph>
  ) : null;
};

/**
 * Langfuse judges are advisory: shown apart from genki's metrics and never in a gate. A run not
 * sent to Langfuse names the judges in use that did not score it.
 */
const SinkJudges = ({ run }: { run: EvalRun }) => {
  const { t, f } = usePortalFormat();
  const judges = run.sinkJudges ?? [];
  if (judges.length === 0) return <NotSentNote run={run} />;
  return (
    <section aria-labelledby="sink-judges-h" className="stack-sm">
      <Heading level={4} data-size="2xs" id="sink-judges-h">
        {t('quality.sinkJudgesTitle')}
      </Heading>
      <Paragraph data-size="sm">{t('quality.sinkJudgesAdvisory')}</Paragraph>
      {judges.map((j) => (
        <div key={j.id} className="stack-xs">
          <Heading level={5} data-size="2xs">
            {j.name}
          </Heading>
          {j.metric ? (
            <Paragraph data-size="sm">
              {t(j.dataType === 'BOOLEAN' ? 'quality.sinkJudgeYes' : 'quality.sinkJudgeMean', {
                mean: f.percent(j.metric.mean),
                low: f.percent(j.metric.ci[0]),
                high: f.percent(j.metric.ci[1]),
                n: j.metric.n,
              })}
            </Paragraph>
          ) : null}
          {j.categories ? (
            <Paragraph data-size="sm">
              {t('quality.sinkJudgeCategories', {
                categories: Object.entries(j.categories)
                  .map(([answer, count]) => `${answer}: ${count}`)
                  .join(', '),
              })}
            </Paragraph>
          ) : null}
          {j.notApplicable > 0 ? (
            <Paragraph data-size="sm">
              {t('quality.sinkJudgeNotApplicable', { count: j.notApplicable })}
            </Paragraph>
          ) : null}
          {j.missing > 0 ? (
            <Paragraph data-size="sm" className="danger-text">
              {t('quality.runMissing', { judge: j.name, count: j.missing, of: j.of })}
            </Paragraph>
          ) : null}
          {j.failed > 0 ? (
            <Paragraph data-size="sm" className="danger-text">
              {t('quality.runJudgeFailed', { judge: j.name, count: j.failed, of: j.of })}
            </Paragraph>
          ) : null}
          {j.changed.length > 0 ? (
            <Paragraph data-size="sm">{t('quality.sinkJudgeChanged')}</Paragraph>
          ) : null}
          {j.labels ? <Paragraph data-size="sm">{agreementText(t, f, j.labels)}</Paragraph> : null}
          {j.reported ? (
            <Paragraph data-size="sm">
              {t('quality.sinkCostLabel', {
                cost: reportedCostText(t, f, j.reported, run.usdNok),
              })}
            </Paragraph>
          ) : null}
        </div>
      ))}
      {run.sinkOthers ? (
        <Paragraph data-size="sm">
          {t('quality.sinkOthersLabel', {
            cost: reportedCostText(t, f, run.sinkOthers, run.usdNok),
          })}
        </Paragraph>
      ) : null}
      {run.experiment ? (
        <Paragraph data-size="sm">
          <Link href={run.experiment} target="_blank" rel="noreferrer">
            {t('quality.sinkJudgeExperiment')}
          </Link>
        </Paragraph>
      ) : null}
    </section>
  );
};

const RunMetrics = ({ run }: { run: EvalRun }) => {
  const { t, f } = usePortalFormat();
  const sink = new Set((run.sinkJudges ?? []).map((j) => j.id));
  const metrics = Object.entries(run.metrics ?? {}).filter(([m]) => !sink.has(m));
  const judges = (run.judges ?? []).filter((j) => !j.startsWith('langfuse:'));
  if (metrics.length === 0) return null;
  return (
    <>
      <Heading level={4} data-size="2xs">
        {t('quality.runMetrics')}
      </Heading>
      {judges.length ? (
        <Paragraph data-size="sm">
          {t('quality.runJudges', { judges: judges.join(', ') })}
        </Paragraph>
      ) : null}
      {run.staleJudges?.length ? (
        <Paragraph data-size="sm">
          {t('quality.runStaleJudges', { judges: run.staleJudges.join(', ') })}
        </Paragraph>
      ) : null}
      {(run.incomplete ?? [])
        .filter((i) => !sink.has(i.evaluator))
        .map((i) => (
          <Paragraph key={i.evaluator} data-size="sm" className="danger-text">
            {incompleteText(t, i)}
          </Paragraph>
        ))}
      <Table data-size="sm" zebra>
        <Table.Head>
          <Table.Row>
            <Table.HeaderCell scope="col">{t('quality.runMetric')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('quality.runMean')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('quality.runInterval')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('quality.runCases')}</Table.HeaderCell>
          </Table.Row>
        </Table.Head>
        <Table.Body>
          {metrics.map(([metric, m]) => (
            <Table.Row key={metric}>
              <Table.Cell>{metricLabel(t, metric)}</Table.Cell>
              <Table.Cell>{f.percent(m.mean)}</Table.Cell>
              <Table.Cell>
                {f.percent(m.ci[0])} – {f.percent(m.ci[1])}
              </Table.Cell>
              <Table.Cell>{m.n}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </>
  );
};

/** Why a run sent to Langfuse cannot start, before it is started. */
export const sendingRefusal = (t: T, plan: RunSending | undefined, judges: string) => {
  const refused = plan?.refused;
  if (!refused) return undefined;
  if (refused.reason === 'judges-differ')
    return [
      t('quality.judgesDiffer', { connection: refused.connection }),
      ...(refused.notInUse.length > 0
        ? [t('quality.judgesNotInUse', { judges: refused.notInUse.join(', ') })]
        : []),
      ...(refused.unreadable.length > 0
        ? [t('quality.judgesUnreadable', { judges: refused.unreadable.join(', ') })]
        : []),
    ].join(' ');
  if (refused.reason === 'judges-unreadable')
    return t('quality.judgesNotRead', {
      connection: refused.connection,
      status: httpStatusOf(refused.message),
    });
  if (refused.reason === 'covered-twice')
    return t('quality.sendCoveredTwice', { connections: refused.connections.join(', ') });
  if (refused.reason === 'no-content')
    return t('quality.judgeNoContent', { judges, connection: refused.connection });
  return t('quality.sendResidencyRefused', {
    connection: plan.connection?.id ?? '',
    where: t(storageLabels[refused.connection]),
    service: t(storageLabels[refused.service]),
  });
};

const usageDays = 30;

export const perCaseFromRuns = (runs: EvalRun[]) => {
  const casesOf = (r: EvalRun) => r.finished ?? r.total ?? 0;
  const priced = runs.filter((r) => !active(r) && typeof r.cost === 'number' && casesOf(r) > 0);
  const cases = priced.reduce((n, r) => n + casesOf(r), 0);
  return cases > 0 ? priced.reduce((n, r) => n + (r.cost ?? 0), 0) / cases : undefined;
};

export const RunEstimate = ({
  api,
  tenant,
  serviceId,
  runs,
  cases,
}: {
  api: ApiClient;
  tenant: string;
  serviceId: string;
  runs: EvalRun[];
  cases: number;
}) => {
  const { t, f } = usePortalFormat();
  const fromRuns = perCaseFromRuns(runs);
  const canSeeUsage = useRights().has('view-usage');
  const [usage, retryUsage] = useAsync(
    async (signal) => {
      if (fromRuns !== undefined || !canSeeUsage) return undefined;
      const report = await api.usage(tenant, usageDays, signal).catch(() => undefined);
      const own = report?.byService.find((s) => s.service === serviceId)?.usage;
      const count = own?.runs ?? own?.requests ?? 0;
      return own && typeof own.costMicroNok === 'number' && count > 0
        ? own.costMicroNok / count
        : undefined;
    },
    [api, tenant, serviceId, fromRuns, canSeeUsage],
  );
  if (fromRuns === undefined && usage.status === 'loading')
    return (
      <Loading label={t('quality.estimateLoading')} shape="list" rows={1} onRetry={retryUsage} />
    );
  const perCase = fromRuns ?? (usage.status === 'ready' ? usage.data : undefined);
  if (perCase === undefined)
    return <Paragraph data-size="sm">{t('quality.estimateUnknown', { count: cases })}</Paragraph>;
  return (
    <Paragraph data-size="sm">
      {t(fromRuns === undefined ? 'quality.estimateFromUsage' : 'quality.estimateFromRuns', {
        cost: formatKroner(perCase * cases, f, t),
        count: cases,
        days: usageDays,
      })}
    </Paragraph>
  );
};

const RunDetail = ({
  api,
  tenant,
  runId,
  onClose,
}: {
  api: ApiClient;
  tenant: string;
  runId: string;
  onClose: () => void;
}) => {
  const { t, f } = usePortalFormat();
  const [state, retry] = useAsync(
    (signal) => api.quality.run(tenant, runId, signal),
    [api, tenant, runId],
  );
  return (
    <section aria-labelledby="run-detail-h" className="quality-panel">
      <div className="row-between">
        <Heading level={3} data-size="xs" id="run-detail-h">
          {t('quality.resultPerCase')}
        </Heading>
        <Button variant="tertiary" data-size="sm" onClick={onClose}>
          {t('quality.close')}
        </Button>
      </div>
      {state.status === 'loading' ? (
        <Loading
          label={t('quality.runLoading')}
          shape="table"
          columns={[
            t('quality.runMetric'),
            t('quality.runMean'),
            t('quality.runInterval'),
            t('quality.runCases'),
          ]}
          headingLevel={4}
          onRetry={retry}
        />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={retry} headingLevel={4} />
      ) : state.data.cases.length === 0 && state.data.status !== 'interrupted' ? (
        <Paragraph data-size="sm" className={state.data.error ? 'danger-text' : undefined}>
          {state.data.error
            ? t('quality.runStopped', { error: state.data.error })
            : t('quality.runNoResults')}
        </Paragraph>
      ) : (
        <>
          {state.data.status === 'interrupted' ? (
            <Paragraph data-size="sm">
              {t('quality.runInterruptedNote', {
                finished: state.data.cases.length,
                total: state.data.total ?? state.data.cases.length,
              })}
            </Paragraph>
          ) : null}
          <RunMetrics run={state.data} />
          <SinkJudges run={state.data} />
          <ul className="live-case-list">
            {state.data.cases.map((c) => (
              <li key={c.caseId}>
                <dl className="case-detail run-case">
                  <dt>{t('quality.input')}</dt>
                  <dd>{c.input}</dd>
                  <dt>{t('quality.goodAnswer')}</dt>
                  <dd>{c.expected}</dd>
                  <dt>{t('quality.theAnswer')}</dt>
                  <dd>{c.output}</dd>
                  <dt>{t('quality.result')}</dt>
                  <dd>
                    <Tag data-size="sm" data-color={c.pass ? 'success' : 'danger'}>
                      {t(c.pass ? 'quality.passed' : 'quality.notPassed')}
                    </Tag>
                  </dd>
                  {c.reason ? (
                    <>
                      <dt>{t('quality.reasoning')}</dt>
                      <dd className={c.pass ? undefined : 'danger-text'}>{c.reason}</dd>
                    </>
                  ) : null}
                  {(c.judges ?? []).map((j) => (
                    <Fragment key={j.judge}>
                      <dt>
                        {t('quality.sinkJudgeOnCase', { name: sinkJudgeName(state.data, j.judge) })}
                      </dt>
                      <dd>
                        <strong>{verdictText(t, f, j)}</strong>
                        {j.state === 'scored' && j.reason ? (
                          <>
                            {' '}
                            <span>{j.reason}</span>
                          </>
                        ) : null}
                      </dd>
                    </Fragment>
                  ))}
                </dl>
                {c.task ? (
                  <Link
                    href={`#/log/${encodeURIComponent(c.task)}`}
                    aria-label={t('quality.caseTimelineFor', { case: c.caseId })}
                  >
                    {t('quality.caseTimeline')}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};

export const RunHistory = ({
  api,
  tenant,
  serviceId,
  testSet,
  cases,
  marked,
  onClearMarks,
  setFlash,
  openRun,
}: {
  api: ApiClient;
  tenant: string;
  serviceId: string;
  testSet: ServiceTestSet;
  cases: number;
  marked: string[];
  onClearMarks: () => void;
  setFlash: SetFlash;
  openRun?: string;
}) => {
  const { t, f, dateTime } = usePortalFormat();
  const canManage = useRights().has('manage-services');
  const canRun = canManage && cases > 0;
  const [confirming, setConfirming] = useState<'all' | 'marked'>();
  // Unticking every marked case closes the question, so it cannot start a run of no cases.
  if (confirming === 'marked' && marked.length === 0) setConfirming(undefined);
  const [round, setRound] = useState(0);
  const [picked, setVersion] = useState<'draft' | 'published'>('draft');
  const [draft] = useAsync(
    (signal) => api.quality.draft(tenant, serviceId, signal).then(Boolean),
    [api, tenant, serviceId],
  );
  const [draftGone, setDraftGone] = useState(false);
  const noDraft = draftGone || (draft.status === 'ready' && !draft.data);
  const version = noDraft ? 'published' : picked;
  const versions = noDraft ? (['published'] as const) : (['draft', 'published'] as const);
  const [models] = useAsync((signal) => api.listModels({ all: true }, signal), [api]);
  const modelList = models.status === 'ready' ? models.data : [];
  const [starting, setStarting] = useState(false);
  const [trace, setTrace] = useState(false);
  const [sinks] = useAsync(
    (signal) => api.tracing.list(tenant, signal).catch(() => []),
    [api, tenant],
  );
  const sink =
    sinks.status === 'ready'
      ? sinks.data.find((c) => !c.removing && c.services.includes(serviceId))
      : undefined;
  // What a run sent to Langfuse would meet there: the judges in use, or why it would be refused.
  const [sending] = useAsync(
    (signal) =>
      confirming && sink
        ? api.quality.sending(tenant, serviceId, version, testSet.id, signal).catch(() => undefined)
        : Promise.resolve(undefined),
    [api, tenant, serviceId, version, testSet.id, confirming, sink?.id],
  );
  const plan = sending.status === 'ready' ? sending.data : undefined;
  const judgeNames = (plan?.judges ?? []).map((j) => j.name).join(', ');
  const judged = (plan?.judges.length ?? 0) > 0;
  const refusedText = trace ? sendingRefusal(t, plan, judgeNames) : undefined;
  const [startedId, setStartedId] = useState<string>();
  const [open, setOpen] = useState<string | undefined>(openRun);
  const [state, retry] = useAsync(
    (signal) => api.quality.runs(tenant, serviceId, signal),
    [api, tenant, serviceId, round],
  );
  const seen = useRef<EvalRun[] | undefined>(undefined);
  if (state.status === 'ready') seen.current = state.data;
  const runs = (seen.current ?? []).filter((r) => r.testSet === testSet.id);
  const costShown = runs.some((r) => r.cost !== undefined);
  const running = runs.some(active);

  const startedDone = runs.some((r) => r.id === startedId && !active(r));
  useEffect(() => {
    if (!startedDone) return;
    setStartedId(undefined);
    setFlash({ text: t('quality.runFinished'), color: 'success' });
  }, [startedDone]);

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setRound((r) => r + 1), pollMs);
    return () => clearTimeout(timer);
  }, [running, round]);

  const start = async (choice: 'all' | 'marked') => {
    if (
      starting ||
      running ||
      !canRun ||
      draft.status === 'loading' ||
      refusedText ||
      (choice === 'marked' && marked.length === 0)
    )
      return;
    setConfirming(undefined);
    setStarting(true);
    try {
      const gone = version === 'draft' && !(await api.quality.draft(tenant, serviceId));
      if (gone) setDraftGone(true);
      const runOn = gone ? 'published' : version;
      const names = { name: testSet.name, version: versionText(t, runOn).toLowerCase() };
      const started = await api.quality.startRun(
        tenant,
        serviceId,
        {
          testSet: testSet.id,
          version: runOn,
          ...(choice === 'marked' ? { cases: marked } : {}),
          ...(trace && sink ? { trace: true } : {}),
        },
        choice === 'marked'
          ? t('quality.runMarkedReason', { ...names, count: marked.length })
          : t('quality.runReason', names),
      );
      setStartedId(started.id);
      setFlash({ text: t('quality.runStarted'), color: 'info' });
      setRound((r) => r + 1);
    } catch (error) {
      setFlash({ text: problemTitle(error, t), color: 'danger' });
    } finally {
      setStarting(false);
    }
  };

  const blocked = starting || running || !canRun || draft.status === 'loading';
  const chosen = confirming === 'marked' ? marked.length : cases;

  return (
    <section aria-labelledby="kj-h" className="stack-sm">
      <Heading level={2} data-size="xs" id="kj-h">
        {t('quality.runsTitle')}
      </Heading>
      <div className="filter-row align-end">
        <Fieldset>
          <Fieldset.Legend>{t('quality.runOn')}</Fieldset.Legend>
          <div className="tag-row">
            {versions.map((v) => (
              <Chip.Radio
                key={v}
                name="run-version"
                checked={version === v}
                onChange={() => setVersion(v)}
              >
                {versionText(t, v)}
              </Chip.Radio>
            ))}
          </div>
        </Fieldset>
        <Button
          variant="secondary"
          aria-disabled={blocked || undefined}
          aria-describedby={!canRun ? 'run-hint' : undefined}
          aria-expanded={canRun ? confirming === 'all' : undefined}
          onClick={() => {
            if (blocked) return;
            // Each run is sent to Langfuse only when the person ticks it for that run.
            setTrace(false);
            setConfirming('all');
          }}
        >
          {t('quality.runSet')}
        </Button>
        {marked.length > 0 ? (
          <>
            <Button
              variant="tertiary"
              aria-disabled={blocked || undefined}
              aria-expanded={canRun ? confirming === 'marked' : undefined}
              onClick={() => {
                if (blocked) return;
                setTrace(false);
                setConfirming('marked');
              }}
            >
              {t('quality.runMarked', { count: marked.length })}
            </Button>
            <Button
              variant="tertiary"
              onClick={() => {
                if (confirming === 'marked') setConfirming(undefined);
                onClearMarks();
              }}
            >
              {t('quality.clearMarks')}
            </Button>
          </>
        ) : null}
        {!canRun ? (
          <span id="run-hint" className="small">
            {canManage ? t('quality.addCasesFirst') : needsRight('manage-services', t)}
          </span>
        ) : null}
      </div>
      {confirming && canRun ? (
        <Alert data-color="info" data-size="sm">
          <Heading level={3} data-size="2xs">
            {confirming === 'marked'
              ? t('quality.confirmMarkedTitle', { count: marked.length })
              : t('quality.confirmRunTitle', { count: cases })}
          </Heading>
          <RunEstimate api={api} tenant={tenant} serviceId={serviceId} runs={runs} cases={chosen} />
          {sink ? (
            <Checkbox
              data-size="sm"
              label={t('quality.sendToTrace', { connection: sink.id })}
              checked={trace}
              {...(judged
                ? { description: t('quality.judgesOnlyWhenSent', { judges: judgeNames }) }
                : {})}
              onChange={(e) => setTrace(e.target.checked)}
            />
          ) : null}
          {refusedText ? (
            <Alert data-color="danger" data-size="sm">
              <Paragraph data-size="sm">{refusedText}</Paragraph>
              <Paragraph data-size="sm">{t('quality.untickToRun')}</Paragraph>
            </Alert>
          ) : null}
          <div className="actions">
            <Button
              variant="primary"
              data-size="sm"
              aria-disabled={blocked || refusedText !== undefined || undefined}
              onClick={() => void start(confirming)}
            >
              {t('quality.confirmRun')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setConfirming(undefined)}>
              {t('quality.cancel')}
            </Button>
          </div>
        </Alert>
      ) : null}
      {state.status === 'loading' && !seen.current ? (
        <Loading label={t('quality.runsLoading')} shape="list" headingLevel={3} onRetry={retry} />
      ) : state.status === 'error' && !seen.current ? (
        <ErrorState error={state.error} onRetry={retry} headingLevel={3} />
      ) : runs.length === 0 ? (
        <Paragraph data-size="sm">{t('quality.notRunYet')}</Paragraph>
      ) : (
        <div tabIndex={0} role="region" aria-labelledby="kj-h" className="table-scroll">
          {state.status === 'error' ? (
            <ErrorState error={state.error} onRetry={retry} headingLevel={3} />
          ) : null}
          <Table
            className="runs-table"
            aria-busy={(state.status === 'loading' && !running) || undefined}
          >
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell scope="col">{t('quality.started')}</Table.HeaderCell>
                <Table.HeaderCell scope="col">{t('quality.duration')}</Table.HeaderCell>
                <Table.HeaderCell scope="col">{t('quality.version')}</Table.HeaderCell>
                <Table.HeaderCell scope="col">{t('quality.model')}</Table.HeaderCell>
                <Table.HeaderCell scope="col">{t('quality.status')}</Table.HeaderCell>
                <Table.HeaderCell scope="col" className="right">
                  {t('quality.score')}
                </Table.HeaderCell>
                <Table.HeaderCell scope="col">{t('quality.passed')}</Table.HeaderCell>
                {costShown ? (
                  <Table.HeaderCell scope="col">{t('quality.cost')}</Table.HeaderCell>
                ) : null}
                <Table.HeaderCell scope="col">
                  <span className="visually-hidden">{t('quality.details')}</span>
                </Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {runs.map((r) => {
                const [text, color] = statusTag(t, r);
                const took = durationBetween(r.startedAt, r.endedAt);
                return (
                  <Table.Row key={r.id}>
                    <Table.Cell>{dateTime(r.startedAt)}</Table.Cell>
                    <Table.Cell>{took === undefined ? '–' : formatDuration(took, f, t)}</Table.Cell>
                    <Table.Cell>{versionText(t, r.version)}</Table.Cell>
                    <Table.Cell>{r.model ? modelLabel(r.model, modelList) : '–'}</Table.Cell>
                    <Table.Cell>
                      <Tag data-size="sm" data-color={color}>
                        {text}
                      </Tag>
                      <RunActivity run={r} />
                      {r.staleJudges?.length ? (
                        <>
                          {' '}
                          <Tag data-size="sm" data-color="warning">
                            {t('quality.runStaleJudge')}
                          </Tag>
                        </>
                      ) : null}
                    </Table.Cell>
                    <Table.Cell className="right numeric">{percent(f, r.score)}</Table.Cell>
                    <Table.Cell>{passedText(t, r)}</Table.Cell>
                    {costShown ? <Table.Cell>{costText(t, f, r)}</Table.Cell> : null}
                    <Table.Cell>
                      {active(r) ? null : (
                        <Button
                          variant="tertiary"
                          data-size="sm"
                          aria-expanded={open === r.id}
                          aria-label={t('quality.showResultFrom', { when: dateTime(r.startedAt) })}
                          onClick={() => setOpen(open === r.id ? undefined : r.id)}
                        >
                          {t('quality.showResult')}
                        </Button>
                      )}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        </div>
      )}
      {open ? (
        <RunDetail api={api} tenant={tenant} runId={open} onClose={() => setOpen(undefined)} />
      ) : null}
    </section>
  );
};
