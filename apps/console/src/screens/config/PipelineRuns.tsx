import {
  Alert,
  Button,
  Dialog,
  Heading,
  Paragraph,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { Fragment, useEffect, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { ReasonField } from '../../components/ReasonField';
import { useAsync } from '../../hooks';
import { useT, type T } from '../../i18n';
import { reasonProblem } from '../../reason';
import { ErrorState, Loading } from '../../states';
import type { PipelineRun, ValidationProblem } from '../../types';

/** How often the list is read again while a run is open. */
export const runsPollMs = 5_000;

const scheduledActor = 'platform:ingestion-schedule';
const replacementActor = 'replacement';

type Action = 'cancel' | 'redrive' | 'readmit';

const isOpen = (run: PipelineRun) =>
  run.status === 'queued' || run.status === 'running' || run.status === 'waiting';

const failedDocuments = (run: PipelineRun) => run.report?.failedDocuments ?? 0;

/** The actions the API takes on the run; an engine switch's fill run is the switch's to control. */
const actionsOf = (run: PipelineRun): Action[] => {
  if (run.engineSwitch) return [];
  const actions: Action[] = [];
  if (isOpen(run) && !run.cancelRequestedAt) actions.push('cancel');
  if (run.admissionRunsOutAt) actions.push('readmit');
  // Redrive sends the run's dead letters back: its documents', or the listing job's when the
  // listing failed after its retries, which ends the run as failed.
  if (
    run.runsAsJobs &&
    (run.status === 'failed' || (run.status === 'succeeded' && failedDocuments(run) > 0))
  )
    actions.push('redrive');
  return actions;
};

const statusOf = (
  t: T,
  run: PipelineRun,
): { text: string; color: 'info' | 'success' | 'warning' | 'danger' } => {
  if (isOpen(run) && run.cancelRequestedAt)
    return { text: t('config.runCancelling'), color: 'warning' };
  switch (run.status) {
    case 'queued':
      return { text: t('config.runQueued'), color: 'info' };
    case 'running':
      return { text: t('config.runRunning'), color: 'info' };
    case 'waiting':
      return { text: t('config.runWaiting'), color: 'warning' };
    case 'failed':
      return { text: t('config.runFailed'), color: 'danger' };
    case 'cancelled':
      return { text: t('config.runCancelled'), color: 'warning' };
    default:
      return failedDocuments(run) > 0
        ? { text: t('config.runSucceededFailed'), color: 'warning' }
        : { text: t('config.runSucceeded'), color: 'success' };
  }
};

const durationOf = (t: T, from: string, to: number) => {
  const seconds = Math.max(0, Math.round((to - Date.parse(from)) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0
    ? t('config.runDurationMinutes', { minutes, seconds: seconds % 60 })
    : t('config.runDurationSeconds', { seconds });
};

const startedByOf = (t: T, run: PipelineRun) =>
  run.startedBy === scheduledActor
    ? t('config.runStartedBySchedule')
    : run.startedBy === replacementActor
      ? t('config.runStartedByReplacement')
      : (run.startedByName ?? run.startedBy);

/** The API's own words for a refusal: its title and each error, each text once. */
const refusalOf = (error: unknown) => {
  if (!(error instanceof ApiError)) return undefined;
  const problem = error.problem as (ValidationProblem & { title?: string }) | undefined;
  const texts = [problem?.title, ...(problem?.errors?.map((e) => e.message) ?? [])];
  const unique = [...new Set(texts.filter((x): x is string => Boolean(x)))];
  return unique.join(' ') || undefined;
};

/**
 * What an open run is doing, from its report alone: listing until the listing has set its counts,
 * then how many of the documents it sends are done (new and changed, stored or skipped).
 */
const Progress = ({ run }: { run: PipelineRun }) => {
  const t = useT();
  if (run.status === 'queued') return <span className="meta">{t('config.runQueuedText')}</span>;
  const report = run.report;
  if (!report || (report.new === undefined && report.changed === undefined))
    return (
      <span className="run-progress">
        <progress aria-label={t('config.runProgressLabel')} />
        <span className="meta">
          {t('config.runListing', { elapsed: durationOf(t, run.startedAt, Date.now()) })}
        </span>
      </span>
    );
  const total = (report.new ?? 0) + (report.changed ?? 0);
  const done = Math.min(total, report.stored + report.skipped);
  return (
    <span className="run-progress">
      <progress aria-label={t('config.runProgressLabel')} value={done} max={total} />
      <span className="meta">{t('config.runProgress', { done, total })}</span>
    </span>
  );
};

const Report = ({ run }: { run: PipelineRun }) => {
  const t = useT();
  const f = useFormat();
  const report = run.report;
  const facts: [string, string][] = [
    [t('config.runColStartedBy'), startedByOf(t, run)],
    [t('config.runColStarted'), f.dateTime(run.startedAt)],
    [t('config.runEnded'), run.endedAt ? f.dateTime(run.endedAt) : t('config.runStillRunning')],
    [
      t('config.runDuration'),
      run.endedAt
        ? durationOf(t, run.startedAt, Date.parse(run.endedAt))
        : t('config.runStillRunning'),
    ],
  ];
  const counts: [string, number | undefined][] = report
    ? [
        [t('config.runReportNew'), report.new],
        [t('config.runReportChanged'), report.changed],
        [t('config.runReportUnchanged'), report.unchanged],
        [t('config.runReportStored'), report.stored],
        [t('config.runReportChunks'), report.chunks],
        [t('config.runReportFailedDocuments'), report.failedDocuments ?? 0],
      ]
    : [];
  return (
    <div className="stack-sm">
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {counts.length ? (
        <dl className="facts" role="group" aria-label={t('config.runReport')}>
          {counts
            .filter(([, value]) => value !== undefined)
            .map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{f.number(value ?? 0)}</dd>
              </div>
            ))}
        </dl>
      ) : null}
      {run.error ? (
        <Paragraph data-size="sm" className="code">
          {t('config.runErrorText', { message: run.error })}
        </Paragraph>
      ) : null}
    </div>
  );
};

const ActionDialog = ({
  run,
  action,
  runs,
  reason,
  onReason,
  onClose,
  onDone,
  send,
}: {
  run: PipelineRun;
  action: Action;
  runs: PipelineRun[];
  reason: string;
  onReason: (reason: string) => void;
  onClose: () => void;
  onDone: () => void;
  send: (reason: string) => Promise<unknown>;
}) => {
  const t = useT();
  const f = useFormat();
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState<string>();
  const [busy, setBusy] = useState(false);
  const titles = {
    cancel: t('config.runCancelTitle'),
    redrive: t('config.runRedriveTitle'),
    readmit: t('config.runReadmitTitle'),
  };
  const leads = {
    cancel: t('config.runCancelLead'),
    redrive: t('config.runRedriveLead'),
    readmit: t('config.runReadmitLead'),
  };
  const confirms = {
    cancel: t('config.runCancelConfirm'),
    redrive: t('config.runRedriveConfirm'),
    readmit: t('config.runReadmitConfirm'),
  };
  // The worker hands a run's end on to a replacement run, except for a push run and a
  // replacement run itself (`replacementRuns` in the worker).
  const mayReplace = action === 'redrive' && !run.push && !run.replaces;
  const earlier = runs.find((r) => r.replaces === run.id);
  const submit = async () => {
    const problem = reasonProblem(t, reason);
    setError(problem);
    if (problem) return;
    setBusy(true);
    setRefused(undefined);
    try {
      await send(reason.trim());
      onDone();
    } catch (failure) {
      const message = refusalOf(failure);
      setRefused(message ? t('config.runActionRefused', { message }) : t('config.runActionFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      closeButton={t('common.close')}
      aria-labelledby="run-action-h"
      className="reason-dialog"
    >
      <div className="stack">
        <Heading level={2} data-size="xs" id="run-action-h">
          {titles[action]}
        </Heading>
        <Paragraph>{leads[action]}</Paragraph>
        {mayReplace ? (
          <Alert data-color="warning" data-size="sm">
            <Paragraph data-size="sm">{t('config.runRedriveWarning')}</Paragraph>
            {earlier ? (
              <Paragraph data-size="sm">
                {t('config.runRedriveLastReplacement', { when: f.dateTime(earlier.startedAt) })}
              </Paragraph>
            ) : null}
          </Alert>
        ) : null}
        <ReasonField
          value={reason}
          error={error}
          onChange={(value) => {
            onReason(value);
            if (error) setError(reasonProblem(t, value));
          }}
        />
        {refused ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {refused}
          </Alert>
        ) : null}
        <div className="actions-row">
          <Button
            loading={busy}
            data-color={action === 'cancel' ? 'danger' : 'accent'}
            onClick={() => void submit()}
          >
            {confirms[action]}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

/** A pipeline's runs, newest first, with cancel, resend and readmit through the API's routes. */
export const PipelineRuns = ({
  api,
  base,
  id,
  pollMs = runsPollMs,
  started = 0,
}: {
  api: ApiClient;
  base: string;
  id: string;
  pollMs?: number;
  /** Counts the runs started from this screen, so the list is read again after each start. */
  started?: number;
}) => {
  const t = useT();
  const f = useFormat();
  const path = `${base}/${encodeURIComponent(id)}/executions`;
  const [state, reload] = useAsync((signal) => api.pipelineRuns(path, signal), [api, path]);
  const [expanded, setExpanded] = useState<string>();
  const [acting, setActing] = useState<{ run: PipelineRun; action: Action }>();
  // Kept here, outside the list, so a refetch while the dialog is open keeps what was typed.
  const [reason, setReason] = useState('');
  const runs = state.status === 'ready' ? state.data : undefined;
  const anyOpen = runs?.some(isOpen) ?? false;

  useEffect(() => {
    if (started > 0) reload();
  }, [started, reload]);

  useEffect(() => {
    if (!anyOpen) return;
    const timer = setTimeout(reload, pollMs);
    return () => clearTimeout(timer);
  }, [runs, anyOpen, pollMs, reload]);

  if (state.status === 'loading')
    return <Loading label={t('config.runsLoading')} shape="list" onRetry={reload} />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;

  const list = state.data;
  const byId = new Map(list.map((r) => [r.id, r]));
  const goTo = (target: string) => {
    setExpanded(target);
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-testid="run-${CSS.escape(target)}"]`);
      row?.scrollIntoView?.({ block: 'nearest' });
      row?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
    });
  };
  const send = (run: PipelineRun, action: Action) => (r: string) =>
    api.configPost(`${path}/${encodeURIComponent(run.id)}/${action}`, r);
  const actionLabels = {
    cancel: t('config.runCancel'),
    redrive: t('config.runRedrive'),
    readmit: t('config.runReadmit'),
  };

  return (
    <section className="stack-sm" aria-label={t('config.runs')}>
      <div className="actions-row">
        <Heading level={5} data-size="2xs">
          {t('config.runs')}
        </Heading>
        <Button variant="tertiary" data-size="sm" onClick={reload}>
          {t('config.runsRefresh')}
        </Button>
      </div>
      {anyOpen ? <Paragraph data-size="sm">{t('config.runsSelfUpdate')}</Paragraph> : null}
      {list.length === 0 ? (
        <Paragraph data-size="sm">{t('config.runsNone')}</Paragraph>
      ) : (
        <div className="table-region">
          <Table data-size="sm" aria-label={t('config.runs')}>
            <TableHead>
              <TableRow>
                <TableHeaderCell scope="col">{t('config.runColStarted')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('config.runColStatus')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('config.runColProgress')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('config.runColStartedBy')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('config.runColActions')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {list.map((run) => {
                const status = statusOf(t, run);
                const open = expanded === run.id;
                const sender = run.replaces ? byId.get(run.replaces) : undefined;
                const replacement = list.find((r) => r.replaces === run.id);
                const failed = failedDocuments(run);
                return (
                  <Fragment key={run.id}>
                    <TableRow data-testid={`run-${run.id}`}>
                      <TableCell>
                        <span className="stack-sm">
                          <span>{f.dateTime(run.startedAt)}</span>
                          {run.push ? <Tag data-size="sm">{t('config.runPush')}</Tag> : null}
                          {run.engineSwitch ? (
                            <Tag data-size="sm">{t('config.runEngineSwitch')}</Tag>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Tag data-size="sm" data-color={status.color} data-testid="run-status">
                          {status.text}
                        </Tag>
                      </TableCell>
                      <TableCell>
                        <span className="stack-sm">
                          {isOpen(run) && !run.cancelRequestedAt ? <Progress run={run} /> : null}
                          {!isOpen(run) && failed > 0 ? (
                            <span>{t('config.runFailedDocuments', { count: failed })}</span>
                          ) : null}
                          {run.replaces ? (
                            <span>
                              {t('config.runReplaces', {
                                when: sender ? f.dateTime(sender.startedAt) : run.replaces,
                              })}{' '}
                              {sender ? (
                                <Button
                                  variant="tertiary"
                                  data-size="sm"
                                  onClick={() => goTo(sender.id)}
                                >
                                  {t('config.runGoToSender')}
                                </Button>
                              ) : null}
                            </span>
                          ) : null}
                          {replacement ? (
                            <span>
                              {t('config.runReplacedBy', {
                                when: f.dateTime(replacement.startedAt),
                              })}{' '}
                              <Button
                                variant="tertiary"
                                data-size="sm"
                                onClick={() => goTo(replacement.id)}
                              >
                                {t('config.runGoToReplacement')}
                              </Button>
                            </span>
                          ) : null}
                          {run.engineSwitch ? (
                            <span className="meta">{t('config.runSwitchControls')}</span>
                          ) : null}
                          {run.status === 'cancelled' && run.runsAsJobs && !run.engineSwitch ? (
                            <span className="meta">{t('config.runCancelledNoResend')}</span>
                          ) : null}
                          {run.admissionRunsOutAt && !run.engineSwitch ? (
                            <span className="meta">
                              {t('config.runAdmissionRunsOut', {
                                when: f.dateTime(run.admissionRunsOutAt),
                              })}
                            </span>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell>{startedByOf(t, run)}</TableCell>
                      <TableCell>
                        <span className="actions-row">
                          {actionsOf(run).map((action) => (
                            <Button
                              key={action}
                              variant="secondary"
                              data-size="sm"
                              data-color={action === 'cancel' ? 'danger' : 'accent'}
                              onClick={() => {
                                setReason('');
                                setActing({ run, action });
                              }}
                            >
                              {actionLabels[action]}
                            </Button>
                          ))}
                          <Button
                            variant="tertiary"
                            data-size="sm"
                            aria-expanded={open}
                            onClick={() => setExpanded(open ? undefined : run.id)}
                          >
                            {open ? t('config.runHideDetails') : t('config.runShowDetails')}
                          </Button>
                        </span>
                      </TableCell>
                    </TableRow>
                    {open ? (
                      <TableRow>
                        <TableCell colSpan={5}>
                          <Report run={run} />
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {acting ? (
        <ActionDialog
          key={`${acting.run.id}/${acting.action}`}
          run={acting.run}
          action={acting.action}
          runs={list}
          reason={reason}
          onReason={setReason}
          onClose={() => setActing(undefined)}
          onDone={() => {
            setActing(undefined);
            setReason('');
            reload();
          }}
          send={send(acting.run, acting.action)}
        />
      ) : null}
    </section>
  );
};
