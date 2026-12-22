import {
  Alert,
  Button,
  Heading,
  Paragraph,
  Skeleton,
  Tabs,
  Tag,
  Link,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import {
  isOpen,
  skippedCount,
  skippedOf,
  type DatasetDeleteResult,
  type DatasetDetailView,
  type DatasetEffective,
  type ExecutionView,
  type ExecutionsView,
} from '../../api/datasets';
import { BackLink } from '../../components/BackLink';
import { prefetchSignal } from '../../api/cache';
import { statusColors, statusKeys, type DatasetStatus } from '../../data/datasets';
import { navigate, useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { datasetContentRights, needsRight, useRights } from '../../Shell';
import { ErrorState, Loading } from '../../states';
import { admissionRunsOutSoon } from './admission';
import { backoffDelay } from './backoff';
import { DeleteDataset, LeaveDialog, SourceSettings, Technical } from './DatasetSettings';
import { CancelDialog, Run, RunTable, scheduleLine, Skipped } from './Ingestions';
import { Content } from './Content';
import {
  refusalText,
  countText,
  datasetStatus,
  isOwnEndpoint,
  ownEndpointText,
  runDatasetStatus,
  externalSourceText,
  scheduleText,
  isForeign,
  sharedSourceText,
  sourceText,
  failureText,
  lastSucceeded,
  uploadAccept,
  sentence,
} from './live-model';
import { datasetTabPath, toIngestionSwitch, type DetailTab, type PushedBy } from './model';
import { SearchEngine } from './SearchEngine';
import { UsedBy } from './UsedBy';
import { Uploads } from './Uploads';
import { LicenceFacts } from './LicenceCard';
import './search-engine.css';

export const pollMs = 1500;

const detailTabs = [
  ['content', 'datasets.tabContent'],
  ['ingestions', 'datasets.tabIngestions'],
  ['source', 'datasets.tabSource'],
  ['used-by', 'datasets.tabUsedBy'],
] as const satisfies readonly (readonly [DetailTab, PlainKey])[];

const Deleted = ({ name, result }: { name: string; result: DatasetDeleteResult }) => {
  const t = useT();
  const f = useFormat();
  const endpoint = result.removed.endpoint
    ? t(result.removed.secret ? 'datasets.deletedEndpointAndKey' : 'datasets.deletedEndpoint', {
        endpoint: result.removed.endpoint,
      })
    : '';
  const kept =
    (result.removed.knowledgeRecords ?? result.kept.knowledgeRecords)
      ? t('datasets.deletedDroppingRecords')
      : result.kept.generations.length
        ? t('datasets.deletedKeptGenerations', {
            count: result.kept.generations.length,
            list: result.kept.generations.join(', '),
          })
        : t('datasets.deletedNothingKept');
  return (
    <div className="stack dataset-page">
      <BackLink label={t('datasets.title')} href="#/datasets" />
      <Heading level={1} data-size="md">
        {t('datasets.deletedTitle', { name })}
      </Heading>
      <Alert data-color={result.kept.generations.length ? 'warning' : 'success'}>
        <p className="alert-text">
          {t('datasets.deletedRemoved', {
            pipelines: f.number(result.removed.pipelines.length),
            uploads: f.number(result.removed.uploads.length),
            generations: f.number(result.removed.generations.length),
          })}
          {endpoint ? ` ${endpoint}` : ''}
        </p>
        <p className="alert-text">{kept}</p>
      </Alert>
      <Paragraph>
        <a href="#/datasets">{t('datasets.goToDatasets')}</a>
      </Paragraph>
    </div>
  );
};

const engineName = (e: { engine?: string; engineTitle?: string; endpoint: string }) =>
  e.engineTitle ?? e.engine ?? e.endpoint;

const EffectiveLine = ({ effective }: { effective: DatasetEffective }) => {
  const t = useT();
  return (
    <p className="meta">
      {[
        t('datasets.effectiveEngine', { engine: engineName(effective) }),
        ...(effective.generation
          ? [t('datasets.effectiveGeneration', { generation: effective.generation })]
          : []),
      ].join(' · ')}
    </p>
  );
};

const EffectiveMismatch = ({ effective }: { effective: DatasetEffective }) => {
  const t = useT();
  const f = useFormat();
  const expected = effective.expected;
  if (!expected) return null;
  return (
    <Alert data-color="warning">
      <Heading level={2} data-size="2xs">
        {t('datasets.effectiveSeedTitle')}
      </Heading>
      <p className="alert-text">
        {t('datasets.effectiveMismatch', {
          current: engineName(effective),
          expected: engineName(expected),
          version: f.number(expected.version),
          when: f.dateTime(expected.at),
        })}
      </p>
    </Alert>
  );
};

export const LiveDatasetDetail = ({
  api,
  tenant,
  tenantName,
  id,
  tab,
  toSwitch = false,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  id: string;
  tab: DetailTab;
  /** The address asks for the ingestion switch on Innstillinger (issue 1436). */
  toSwitch?: boolean;
}) => {
  const t = useT();
  const [detail, retryDetail] = useAsync(
    (signal) => api.datasets.get(tenant, id, signal),
    [api, tenant, id],
  );
  if (detail.status === 'loading')
    return (
      <div className="stack dataset-page">
        <BackLink label={t('datasets.title')} href="#/datasets" />
        <Skeleton variant="rectangle" width="40%" height={32} aria-hidden="true" />
        <Tabs value={tab} onChange={(next) => navigate(datasetTabPath(id, next as DetailTab))}>
          <DatasetTabs />
        </Tabs>
        <Loading label={t('datasets.loadingOne')} shape="detail" onRetry={retryDetail} />
      </div>
    );
  if (detail.status === 'error')
    return detail.error instanceof ApiError && detail.error.status === 404 ? (
      <>
        <Heading level={1} data-size="lg">
          {t('datasets.notFound')}
        </Heading>
        <Paragraph>
          {t('datasets.notFoundText')} <a href="#/datasets">{t('datasets.goToDatasets')}</a>
        </Paragraph>
      </>
    ) : (
      <>
        <Heading level={1} data-size="lg">
          {t('datasets.title')}
        </Heading>
        <ErrorState error={detail.error} onRetry={retryDetail} />
      </>
    );
  return (
    <Loaded
      api={api}
      tenant={tenant}
      tenantName={tenantName}
      initial={detail.data}
      tab={tab}
      toSwitch={toSwitch}
      onTab={(next) => navigate(datasetTabPath(id, next))}
    />
  );
};

const DatasetTabs = () => {
  const t = useT();
  return (
    <Tabs.List aria-label={t('datasets.tabsLabel')}>
      {detailTabs.map(([value, label]) => (
        <Tabs.Tab key={value} value={value}>
          {t(label)}
        </Tabs.Tab>
      ))}
    </Tabs.List>
  );
};

const Loaded = ({
  api,
  tenant,
  tenantName,
  initial,
  tab,
  toSwitch,
  onTab,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  initial: DatasetDetailView;
  toSwitch: boolean;
  tab: DetailTab;
  onTab: (tab: DetailTab) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const tRef = useRef(t);
  tRef.current = t;
  const [view, setView] = useState(initial);
  const uploadInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [openRun, setOpenRun] = useState<string>();
  const [runs, setRuns] = useState<ExecutionsView>();
  const [runsError, setRunsError] = useState<unknown>();
  const [pollFailures, setPollFailures] = useState(0);
  const [flash, setFlash] = useState('');
  const [failure, setFailure] = useState('');
  const [finished, setFinished] = useState<ExecutionView>();
  const [deleted, setDeleted] = useState<DatasetDeleteResult>();
  const [askCancel, setAskCancel] = useState<ExecutionView>();
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<string>();
  const [formKey, setFormKey] = useState(0);
  const onDirty = useCallback((next: boolean) => setDirty(next), []);
  const watching = useRef(isOpen(initial.lastExecution));
  /** The run this page started or an upload named: watched by id, since a push run may end first. */
  const watched = useRef<string | undefined>(undefined);
  const rights = useRights();
  const editable = view.editable !== false;
  const canEdit = editable && rights.has('manage-datasets');
  const readsContent = rights.hasAny(datasetContentRights);
  const [pipelines, retryPipelines] = useAsync(
    (signal) => (editable ? api.datasets.pipelines(tenant, view.id, signal) : Promise.resolve([])),
    [api, tenant, view.id, editable],
  );
  const pipeline = pipelines.status === 'ready' ? pipelines.data[0] : undefined;
  // The API says before a click when a run would be refused, and why (issue 1436).
  const refusal =
    pipeline?.availability?.available === false ? (pipeline.availability.reason ?? '') : undefined;
  const ownEndpoint = isOwnEndpoint(view);
  const [engine] = useAsync(
    (signal) =>
      ownEndpoint
        ? api.searchEngines.datasetEngine(tenant, view.fullId, signal)
        : Promise.resolve(undefined),
    [api, tenant, view.fullId, ownEndpoint],
  );
  const endpointHost =
    engine.status === 'ready' && engine.data?.engine.engine === 'http-search'
      ? engine.data.engine.runsAt
      : undefined;

  useEffect(() => {
    if (initial.source === 'upload' && initial.editable !== false && readsContent)
      void api.datasets.uploads(tenant, initial.id, prefetchSignal()).catch(() => undefined);
  }, [api, tenant, initial.id, initial.source, initial.editable, readsContent]);

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[href^="#"]');
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      setLeaving(link.getAttribute('href') ?? undefined);
    };
    document.addEventListener('click', guard, true);
    return () => document.removeEventListener('click', guard, true);
  }, [dirty]);

  const changeTab = (next: DetailTab) => {
    if (next === tab) return;
    if (dirty) setLeaving(`#${datasetTabPath(view.fullId, next)}`);
    else onTab(next);
  };

  const refresh = useCallback(async () => {
    if (!pipeline) return;
    const next = await api.datasets.executions(tenant, view.id, pipeline.id);
    setRuns(next);
    const id = watched.current;
    // A watched run not listed yet is still starting.
    const latest = id === undefined ? next.data[0] : next.data.find((r) => r.id === id);
    if (latest && !isOpen(latest) && watching.current) {
      watching.current = false;
      watched.current = undefined;
      setFinished(latest);
      setOpenRun(latest.id);
      setView(await api.datasets.get(tenant, view.id));
    }
    if (isOpen(latest) || (id !== undefined && !latest)) watching.current = true;
  }, [api, tenant, view.id, pipeline]);

  const load = useCallback(async () => {
    try {
      await refresh();
      setRunsError(undefined);
      setPollFailures(0);
    } catch (error) {
      setRunsError(error);
      setPollFailures((n) => n + 1);
    }
  }, [refresh]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = isOpen(runs?.data[0]);
  const polling =
    running || (watching.current && (runsError !== undefined || watched.current !== undefined));
  useEffect(() => {
    if (!polling) return;
    const timer = setTimeout(() => void load(), backoffDelay(pollMs, pollFailures));
    return () => clearTimeout(timer);
  }, [polling, load, pollFailures, runs]);

  // A ref, not the state: two clicks in one frame both see the state from before the first.
  const starting = useRef(false);
  /** Starts a run after `before`, unless `before` started a push run to watch instead. */
  const run = async (before?: () => Promise<{ pushed?: string }>) => {
    if (!pipeline || refusal !== undefined || running || starting.current) return;
    starting.current = true;
    setFailure('');
    setFlash('');
    setFinished(undefined);
    try {
      const pushed = (await before?.())?.pushed;
      const started =
        pushed ??
        (
          await api.datasets.execute(
            tenant,
            view.id,
            pipeline.id,
            tRef.current('datasets.runReason'),
          )
        ).id;
      watched.current = started;
      watching.current = true;
      await load();
    } catch (error) {
      setFailure(
        error instanceof ApiError &&
          error.status === 409 &&
          error.problem?.errors?.some((e) => e.path === 'backend')
          ? `${tRef.current('config.writeKeyNotice')}. ${failureText(tRef.current, error)}`
          : failureText(tRef.current, error),
      );
    } finally {
      starting.current = false;
    }
  };

  const pushedSince = async (pipelineId: string, before: ReadonlySet<string>) =>
    (await api.datasets.executions(tenant, view.id, pipelineId)).data.find(
      (r) => r.push && !before.has(r.id),
    )?.id;

  const awaitingPipeline = useRef<Parameters<typeof ingestChanged> | undefined>(undefined);
  const ingestChanged = async (
    done: string,
    push: PushedBy,
    before: ReadonlySet<string> = new Set(runs?.data.map((r) => r.id)),
  ) => {
    if (pipelines.status === 'loading') {
      awaitingPipeline.current = [done, push, before];
      return;
    }
    if (!pipeline) {
      if (pipelines.status === 'error') setFailure(failureText(tRef.current, pipelines.error));
      else setFlash(tRef.current('datasets.changedNotIngested'));
      return;
    }
    setFailure('');
    try {
      const started =
        (push === 'find' ? await pushedSince(pipeline.id, before) : push.run) ??
        (
          await api.datasets.execute(
            tenant,
            view.id,
            pipeline.id,
            tRef.current('datasets.runReason'),
          )
        ).id;
      watched.current = started;
      watching.current = true;
      setFlash(done);
      await load();
    } catch (error) {
      if (runAlreadyQueued(error)) setFlash(done);
      else setFailure(failureText(tRef.current, error));
    }
  };

  useEffect(() => {
    const waiting = awaitingPipeline.current;
    if (waiting === undefined || pipelines.status === 'loading') return;
    awaitingPipeline.current = undefined;
    void ingestChanged(...waiting);
  }, [pipelines.status]);

  const [redriving, setRedriving] = useState(false);
  const [redriveFailure, setRedriveFailure] = useState('');
  const redrive = async (execution: ExecutionView) => {
    if (!pipeline || redriving) return;
    setRedriveFailure('');
    setFlash('');
    setRedriving(true);
    try {
      await api.datasets.redriveExecution(
        tenant,
        view.id,
        pipeline.id,
        execution.id,
        tRef.current('datasets.redriveReason'),
      );
      watching.current = true;
      setFlash(tRef.current('datasets.redriveSent'));
      await load();
    } catch (error) {
      setRedriveFailure(refusalText(tRef.current, error));
    } finally {
      setRedriving(false);
    }
  };
  const canRedrive = (r: ExecutionView) =>
    canEdit &&
    !!r.runsAsJobs &&
    !isOpen(r) &&
    (r.status === 'succeeded' || r.status === 'failed') &&
    (r.report?.failedDocuments ?? 0) > 0;

  // Read again through the cache, once no write follows: every part that shows the files gets them.
  const listFiles = () => void api.datasets.uploads(tenant, view.id).catch(() => undefined);

  const uploadAndRun = async (files: File[]) => {
    if (!files.length || uploading || refusal !== undefined) return;
    setUploading(true);
    try {
      await run(async () => {
        const result = await api.datasets.upload(
          tenant,
          view.id,
          files,
          tRef.current('datasets.uploadReason', { name: view.name }),
        );
        if (result.uploaded.length === 0) throw new Error(tRef.current('datasets.noneUploaded'));
        // A dataset on the knowledge database writes the files in a push run of their own.
        return result.run === undefined ? {} : { pushed: result.run };
      });
      listFiles();
    } finally {
      setUploading(false);
      if (uploadInput.current) uploadInput.current.value = '';
    }
  };

  const cancel = async (execution: ExecutionView) => {
    setAskCancel(undefined);
    if (!pipeline) return;
    setFailure('');
    setFlash('');
    try {
      await api.datasets.cancelExecution(
        tenant,
        view.id,
        pipeline.id,
        execution.id,
        tRef.current('datasets.cancelReason'),
      );
      setFlash(tRef.current('datasets.ingestionCancelled'));
      await load();
    } catch (error) {
      setFailure(failureText(tRef.current, error));
    }
  };

  // The open run whose admission runs out first; the list starts with the newest, often a queued one.
  const admitted = runs?.data
    .filter(
      (r) =>
        (r.status === 'queued' || r.status === 'running') &&
        r.admissionRunsOutAt &&
        !r.cancelRequestedAt,
    )
    .sort((a, b) => (a.admissionRunsOutAt ?? '').localeCompare(b.admissionRunsOutAt ?? ''))[0];
  const runsOut = admitted?.admissionRunsOutAt;
  const [readmitting, setReadmitting] = useState(false);
  const [readmitFailure, setReadmitFailure] = useState('');

  const readmit = async () => {
    if (!pipeline || !admitted || readmitting) return;
    setReadmitFailure('');
    setReadmitting(true);
    try {
      await api.datasets.readmitExecution(
        tenant,
        view.id,
        pipeline.id,
        admitted.id,
        tRef.current('datasets.readmitReason'),
      );
      await load();
    } catch (error) {
      setReadmitFailure(refusalText(tRef.current, error));
    } finally {
      setReadmitting(false);
    }
  };

  const latest = runs?.data[0];
  const paused = view.state === 'paused';
  const status: DatasetStatus = paused
    ? 'Satt på pause'
    : view.state !== 'external' && latest
      ? runDatasetStatus({ status: latest.status, skipped: skippedCount(latest) })
      : datasetStatus(view);
  const nextRun = runs?.nextRunAt !== undefined ? runs.nextRunAt : view.nextRunAt;
  const failedRun = latest?.status === 'failed' && !paused ? latest : undefined;
  const skippedNow = finished
    ? skippedOf(finished).length
      ? skippedOf(finished)
      : (view.skipped ?? [])
    : [];
  const lastStarted = latest?.startedAt ?? view.lastExecution?.startedAt;
  const lastOk = lastSucceeded(runs?.data ?? []);
  const meta = [
    sharedSourceText(t, view, endpointHost),
    ...(isForeign(view)
      ? []
      : [
          ownEndpoint
            ? t('datasets.lastEndpoint')
            : view.state === 'external'
              ? t('datasets.lastExternal')
              : failedRun && lastOk
                ? t('datasets.metaLastOk', { when: f.dateTime(lastOk.startedAt) })
                : lastStarted
                  ? t('datasets.metaLast', { when: f.dateTime(lastStarted) })
                  : t('datasets.metaNotYet'),
        ]),
    ...(view.documents !== null ? [t('datasets.metaDocuments', { count: view.documents })] : []),
  ].join(' · ');

  if (deleted) return <Deleted name={view.name} result={deleted} />;
  return (
    <div className="stack dataset-page">
      <BackLink label={t('datasets.title')} href="#/datasets" />
      <div className="page-head">
        <div className="page-head-text">
          <div className="row-wrap">
            <Heading level={1} data-size="md">
              {view.name}
            </Heading>
            <Tag data-color={statusColors[status]}>{t(statusKeys[status])}</Tag>
          </div>
          {view.description ? <Paragraph className="lead">{view.description}</Paragraph> : null}
          <p className="meta">{meta}</p>
          {view.effective ? <EffectiveLine effective={view.effective} /> : null}
        </div>
        {canEdit && pipeline ? (
          <div className="actions">
            <Button
              variant="secondary"
              aria-disabled={running || uploading || refusal !== undefined || undefined}
              aria-describedby={refusal !== undefined ? 'run-refusal' : undefined}
              onClick={() => void run()}
            >
              {t('datasets.runNow')}
            </Button>
            {view.source === 'upload' ? (
              <>
                <Button
                  variant="primary"
                  aria-disabled={running || uploading || refusal !== undefined || undefined}
                  aria-describedby={refusal !== undefined ? 'run-refusal' : undefined}
                  onClick={() =>
                    !running && !uploading && refusal === undefined && uploadInput.current?.click()
                  }
                >
                  {uploading ? t('datasets.uploadingFiles') : t('datasets.uploadFiles')}
                </Button>
                <input
                  ref={uploadInput}
                  type="file"
                  multiple
                  hidden
                  accept={uploadAccept}
                  aria-label={t('datasets.chooseFilesToUpload')}
                  onChange={(e) => void uploadAndRun([...(e.currentTarget.files ?? [])])}
                />
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div aria-live="polite" className="stack-sm">
        {canEdit && refusal !== undefined ? (
          <div className="stack-sm">
            <Paragraph data-size="sm" id="run-refusal">
              {sentence(refusal)}
            </Paragraph>
            <Link href={`#${datasetTabPath(view.fullId, 'source', toIngestionSwitch)}`}>
              {t('datasets.turnOnInSettings')}
            </Link>
          </div>
        ) : null}
        {view.effective ? <EffectiveMismatch effective={view.effective} /> : null}
        {failedRun ? (
          <Alert data-color="danger">
            <Heading level={2} data-size="2xs">
              {t('datasets.failedAt', { when: f.dateTime(failedRun.startedAt) })}
            </Heading>
            <p className="alert-text">
              {failedRun.error
                ? `${t('datasets.failedCause', { message: failedRun.error.replace(/[.\s]*$/, '.') })} `
                : ''}
              {lastOk
                ? t('datasets.servicesUseFrom', { when: f.date(lastOk.startedAt) })
                : t('datasets.nothingChanged')}
              {pipeline?.spec.source.kind === 'website'
                ? ` ${t('datasets.failedWebsiteHelp')}`
                : ''}
            </p>
            {canEdit && pipeline ? (
              <div className="row-wrap">
                {canRedrive(failedRun) ? (
                  <Button
                    variant="secondary"
                    data-size="sm"
                    loading={redriving}
                    onClick={() => void redrive(failedRun)}
                  >
                    {t('datasets.redrive')}
                  </Button>
                ) : (
                  <Button variant="secondary" data-size="sm" onClick={() => void run()}>
                    {t('common.tryAgain')}
                  </Button>
                )}
                {pipeline.spec.source.kind === 'website' ? (
                  <a href={`#${datasetTabPath(view.fullId, 'source')}`}>
                    {t('datasets.changeAddress')}
                  </a>
                ) : null}
              </div>
            ) : null}
          </Alert>
        ) : null}
        {running ? (
          <Alert data-color={latest?.status === 'waiting' ? 'warning' : 'info'} data-size="sm">
            <span role="status">
              {t(
                latest?.status === 'queued'
                  ? 'datasets.queuedLeave'
                  : latest?.status === 'waiting'
                    ? 'datasets.waitingLeave'
                    : 'datasets.runningLeave',
              )}
            </span>
          </Alert>
        ) : null}
        {runsOut ? (
          <div className="stack-xs">
            {admissionRunsOutSoon(runsOut) ? (
              <Alert data-color="warning" data-size="sm">
                {t('datasets.admissionSoon', { time: f.dateTime(runsOut) })}
              </Alert>
            ) : (
              <p className="meta">{t('datasets.admission', { time: f.dateTime(runsOut) })}</p>
            )}
            {canEdit ? (
              <Button
                variant="secondary"
                data-size="sm"
                className="align-start"
                loading={readmitting}
                onClick={() => void readmit()}
              >
                {t('datasets.readmit')}
              </Button>
            ) : null}
            {readmitFailure ? (
              <Alert data-color="danger" data-size="sm" role="alert">
                {t('datasets.readmitFailed', { problem: readmitFailure })}
              </Alert>
            ) : null}
          </div>
        ) : null}
        {finished?.status === 'succeeded' ? (
          <Alert data-color={skippedNow.length ? 'warning' : 'success'}>
            <Heading level={2} data-size="2xs">
              {t('datasets.ingestionDone')}
            </Heading>
            <p className="alert-text">
              {t('datasets.storedDocuments', { amount: f.number(finished.report?.stored ?? 0) })}{' '}
              {skippedNow.length
                ? t('datasets.someSkipped', { amount: f.number(skippedNow.length) })
                : t('datasets.noneSkippedShort')}
            </p>
            {skippedNow.length ? <Skipped list={skippedNow} /> : null}
          </Alert>
        ) : null}
        {failure ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {t('datasets.couldNotStart', { problem: failure })}
          </Alert>
        ) : null}
        {redriveFailure ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {t('datasets.redriveFailed', { problem: redriveFailure })}
          </Alert>
        ) : null}
        {flash ? (
          <Alert data-color="success" data-size="sm" role="status">
            {flash}
          </Alert>
        ) : null}
      </div>

      <Tabs value={tab} onChange={(v) => changeTab(v as DetailTab)}>
        <DatasetTabs />
        <Tabs.Panel value="content">
          {tab === 'content' && !readsContent ? (
            <p className="meta">{needsRight('manage-datasets', t)}</p>
          ) : tab === 'content' ? (
            <Content
              api={api}
              tenant={tenant}
              view={view}
              canUpload={canEdit && view.source === 'upload' && !!pipeline}
              canManage={canEdit}
              onUpload={() => uploadInput.current?.click()}
              onRemoved={() => void ingestChanged('', 'find')}
            />
          ) : null}
        </Tabs.Panel>
        <Tabs.Panel value="ingestions">
          {ownEndpoint ? (
            <p className="meta">{t('datasets.endpointIngestions')}</p>
          ) : !editable ? (
            <p className="meta">
              {view.state === 'external'
                ? t('datasets.externalIngestions')
                : t('datasets.sharedIngestions')}
            </p>
          ) : pipelines.status === 'error' ? (
            <ErrorState error={pipelines.error} onRetry={retryPipelines} headingLevel={3} />
          ) : runsError !== undefined && !runs ? (
            <ErrorState error={runsError} onRetry={() => void load()} headingLevel={3} />
          ) : pipelines.status === 'loading' || (pipeline && !runs) ? (
            <Loading
              label={t('datasets.loadingRuns')}
              shape="list"
              headingLevel={3}
              onRetry={retryPipelines}
            />
          ) : (
            <section className="stack-sm" aria-labelledby="runs-h">
              <Heading level={2} data-size="xs" id="runs-h">
                {t('datasets.tabIngestions')}
              </Heading>
              {pipeline ? (
                <Paragraph data-size="sm">{scheduleLine(t, f, pipeline, nextRun)}</Paragraph>
              ) : null}
              {!runs || runs.data.length === 0 ? (
                <p className="meta">{t('datasets.noIngestions')}</p>
              ) : (
                <>
                  {runsError !== undefined ? (
                    <Alert data-color="warning" data-size="sm">
                      <Paragraph data-size="sm">
                        {polling ? t('datasets.runsRetrying') : t('datasets.runsStale')}
                      </Paragraph>
                      {polling ? null : (
                        <Button variant="secondary" data-size="sm" onClick={() => void load()}>
                          {t('common.tryAgain')}
                        </Button>
                      )}
                    </Alert>
                  ) : null}
                  {pipeline?.spec.source.kind === 'website' ? (
                    <RunTable
                      runs={runs.data}
                      {...(canEdit ? { onCancel: (r: ExecutionView) => setAskCancel(r) } : {})}
                      canRedrive={canRedrive}
                      onRedrive={(r) => void redrive(r)}
                      redriving={redriving}
                    />
                  ) : (
                    <ol className="runs" aria-label={t('datasets.tabIngestions')}>
                      {runs.data.map((r) => (
                        <Run
                          key={r.id}
                          run={r}
                          open={openRun === r.id}
                          onToggle={() => setOpenRun(openRun === r.id ? undefined : r.id)}
                          {...(canEdit && isOpen(r) ? { onCancel: () => setAskCancel(r) } : {})}
                          {...(canRedrive(r) ? { onRedrive: () => void redrive(r) } : {})}
                          redriving={redriving}
                        />
                      ))}
                    </ol>
                  )}
                </>
              )}
            </section>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="used-by">
          <UsedBy
            api={api}
            tenant={tenant}
            dataset={view.fullId}
            readers={view.usedBy ?? []}
            documents={countText(t, f, view.documents)}
          />
        </Tabs.Panel>
        <Tabs.Panel value="source">
          {canEdit && pipelines.status === 'loading' ? (
            <Loading
              label={t('datasets.loadingOne')}
              shape="form"
              headingLevel={3}
              onRetry={retryPipelines}
            />
          ) : canEdit ? (
            <SourceSettings
              key={`${view.name}-${pipeline?.version ?? 0}-${formKey}`}
              api={api}
              tenant={tenant}
              tenantName={tenantName}
              view={view}
              pipeline={pipeline}
              onlyPipeline={pipelines.status === 'ready' && pipelines.data.length === 1}
              focusSwitch={toSwitch}
              onDirty={onDirty}
              active={tab === 'source'}
              onSaved={(text) => {
                setFlash(text);
                retryPipelines();
                void api.datasets.get(tenant, view.id).then(setView, () => undefined);
              }}
            >
              {view.source === 'upload' ? (
                <Uploads
                  api={api}
                  tenant={tenant}
                  dataset={view.id}
                  datasetName={view.name}
                  canEdit={canEdit}
                  onChanged={(text, push) => void ingestChanged(text, push).finally(listFiles)}
                />
              ) : null}
            </SourceSettings>
          ) : (
            <div className="stack">
              <section aria-labelledby="kilde-h" className="source-card">
                <h2 id="kilde-h" className="card-title">
                  {t('datasets.factSource')}
                </h2>
                <dl className="source-dl">
                  <div>
                    <dt>{t('datasets.factSource')}</dt>
                    <dd>
                      {ownEndpoint
                        ? ownEndpointText(t, endpointHost)
                        : view.state === 'external'
                          ? externalSourceText(t, view)
                          : isForeign(view)
                            ? t('datasets.unknown')
                            : t(sourceText[view.source])}
                    </dd>
                  </div>
                  {pipeline ? (
                    <div>
                      <dt>{t('datasets.update')}</dt>
                      <dd>{t(scheduleText[pipeline.spec.schedule] ?? scheduleText.none)}</dd>
                    </div>
                  ) : null}
                </dl>
                {!editable ? (
                  <Alert data-color="info" data-size="sm">
                    {view.state === 'external'
                      ? t('datasets.externalWithYou')
                      : t('datasets.sharedWithYou')}
                  </Alert>
                ) : null}
              </section>
              <LicenceFacts view={view} />
              {view.source === 'upload' && readsContent ? (
                <Uploads
                  api={api}
                  tenant={tenant}
                  dataset={view.id}
                  datasetName={view.name}
                  canEdit={false}
                  onChanged={() => undefined}
                />
              ) : null}
            </div>
          )}
          <div className="stack dataset-settings-after">
            <Technical view={view}>
              {(open) =>
                open ? (
                  <SearchEngine
                    api={api}
                    tenant={tenant}
                    tenantName={tenantName}
                    datasetId={view.fullId}
                    datasetName={view.name}
                    docs={countText(t, f, view.documents)}
                    chunks={countText(t, f, view.chunks)}
                    canEdit={canEdit}
                  />
                ) : null
              }
            </Technical>
            {canEdit ? (
              <DeleteDataset api={api} tenant={tenant} view={view} onDeleted={setDeleted} />
            ) : null}
          </div>
        </Tabs.Panel>
      </Tabs>
      {askCancel ? (
        <CancelDialog
          run={askCancel}
          onKeep={() => setAskCancel(undefined)}
          onCancel={() => void cancel(askCancel)}
        />
      ) : null}
      {leaving ? (
        <LeaveDialog
          onStay={() => setLeaving(undefined)}
          onLeave={() => {
            const target = leaving;
            setLeaving(undefined);
            setDirty(false);
            setFormKey((k) => k + 1);
            window.location.hash = target;
          }}
        />
      ) : null}
    </div>
  );
};
const runAlreadyQueued = (error: unknown) =>
  error instanceof ApiError &&
  error.status === 409 &&
  !!error.problem?.errors?.some((e) => e.path === 'dataset');
