import {
  Alert,
  Button,
  Chip,
  Fieldset,
  FieldsetLegend,
  Heading,
  Paragraph,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api';
import { useT, type PlainKey, type T } from '../i18n';
import { useTenantNames } from '../tenant-names';
import { useAsync } from '../hooks';
import { useReason } from '../reason';
import { EmptyState, ErrorState, Loading } from '../states';
import type { QuarantinedDefinition, RunningTask } from '../types';
import { formatWhen, TableRegion } from '../ui';
import { OperationsPage } from './operate/OperationsPage';

const statusLabel: Record<string, readonly [PlainKey, string]> = {
  running: ['operations.taskRunning', 'info'],
  queued: ['operations.taskQueued', 'neutral'],
  completed: ['operations.statusCompleted', 'success'],
  failed: ['operations.statusFailed', 'danger'],
  cancelled: ['operations.statusCancelled', 'neutral'],
  interrupted: ['operations.statusInterrupted', 'warning'],
};

const taskFilters = [
  ['running', 'operations.statusRunning'],
  ['completed', 'operations.statusCompleted'],
  ['failed', 'operations.statusFailed'],
  ['cancelled', 'operations.statusCancelled'],
  ['interrupted', 'operations.statusInterrupted'],
] as const satisfies readonly (readonly [string, PlainKey])[];

type TaskFilter = (typeof taskFilters)[number][0];

const statusTag = (status: string, t: T) => {
  const known = statusLabel[status];
  return (
    <Tag data-size="sm" data-color={known?.[1] ?? 'neutral'}>
      {known ? t(known[0]) : status}
    </Tag>
  );
};

const Running = ({ api, refresh }: { api: ApiClient; refresh: number }) => {
  const t = useT();
  const f = useFormat();
  const tRef = useRef(t);
  tRef.current = t;
  const tenantName = useTenantNames(api);
  const [tenant, setTenant] = useState('');
  const [service, setService] = useState('');
  const [status, setStatus] = useState<TaskFilter>('running');
  const running = status === 'running';
  const [state, retry, refreshing] = useAsync(
    async (signal) => ({
      status,
      list: running
        ? await api.runningTasks({ tenant: tenant.trim(), service: service.trim() }, signal)
        : (await api.tasks(status, signal)).filter(
            (task) => !tenant.trim() || task.tenant === tenant.trim(),
          ),
    }),
    [api, tenant, running ? service : '', status],
  );
  const seen = useRef(refresh);
  useEffect(() => {
    if (seen.current === refresh) return;
    seen.current = refresh;
    retry();
  }, [refresh, retry]);
  const [loaded, setLoaded] = useState<{ status: TaskFilter; list: RunningTask[] }>();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>();
  const reason = useReason();
  const tasks = loaded?.list ?? [];

  useEffect(() => {
    if (state.status === 'ready') setLoaded(state.data);
  }, [state]);

  const cancel = async (task: RunningTask) => {
    const why = reason.require();
    if (!why) return;
    setMessage(undefined);
    try {
      await api.cancelTask(task.task, why);
      setLoaded((all) => all && { ...all, list: all.list.filter((x) => x.task !== task.task) });
      setMessage({ ok: true, text: tRef.current('operations.taskCancelled', { task: task.task }) });
    } catch {
      setMessage({
        ok: false,
        text: tRef.current('operations.taskCancelFailed', { task: task.task }),
      });
    }
  };

  return (
    <section className="stack" aria-labelledby="kjor-h">
      <Heading level={2} data-size="xs" id="kjor-h">
        {running ? t('operations.runningTitle') : t('operations.tasksTitle')}
      </Heading>
      <div className="filters">
        <Textfield
          label={t('operations.tenant')}
          description={t('operations.orgNumber')}
          value={tenant}
          onChange={(e) => setTenant(e.target.value)}
        />
        {running ? (
          <Textfield
            label={t('operations.service')}
            value={service}
            onChange={(e) => setService(e.target.value)}
          />
        ) : null}
        <Fieldset>
          <FieldsetLegend>{t('operations.showTasks')}</FieldsetLegend>
          <div className="chips">
            {taskFilters.map(([value, label]) => (
              <Chip.Radio
                key={value}
                name="task-status"
                checked={status === value}
                onChange={() => setStatus(value)}
              >
                {t(label)}
              </Chip.Radio>
            ))}
          </div>
        </Fieldset>
      </div>
      {running ? reason.field(t('operations.cancelReasonHint')) : null}
      {message ? (
        <Alert
          data-color={message.ok ? 'success' : 'danger'}
          data-size="sm"
          role={message.ok ? 'status' : 'alert'}
        >
          {message.text}
        </Alert>
      ) : null}
      {state.status === 'loading' || (state.status === 'ready' && loaded?.status !== status) ? (
        <Loading
          label={running ? t('operations.loadingRunning') : t('operations.loadingTasks')}
          shape="table"
          onRetry={retry}
        />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={retry} />
      ) : tasks.length === 0 ? (
        running ? (
          <EmptyState title={t('operations.noRunningTitle')}>
            <Paragraph>
              {tenant || service ? t('operations.noMatch') : t('operations.allDone')}
            </Paragraph>
          </EmptyState>
        ) : (
          <EmptyState title={t('operations.noTasksTitle')} />
        )
      ) : (
        <TableRegion
          label={running ? t('operations.runningLabel') : t('operations.tasksLabel')}
          busy={refreshing}
        >
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell scope="col">{t('operations.colRun')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.tenant')}</TableHeaderCell>
                {running ? (
                  <TableHeaderCell scope="col">{t('operations.service')}</TableHeaderCell>
                ) : null}
                <TableHeaderCell scope="col">{t('operations.colStatus')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colChanged')}</TableHeaderCell>
                {running ? (
                  <TableHeaderCell scope="col">{t('operations.colAction')}</TableHeaderCell>
                ) : null}
              </TableRow>
            </TableHead>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.task}>
                  <TableCell>
                    <code>{task.task}</code>
                  </TableCell>
                  <TableCell>{tenantName(task.tenant)}</TableCell>
                  {running ? (
                    <TableCell>
                      {task.service ?? <span className="meta">{t('operations.unknown')}</span>}
                    </TableCell>
                  ) : null}
                  <TableCell>{statusTag(task.status, t)}</TableCell>
                  <TableCell>{f.dateTime(task.at, 'short')}</TableCell>
                  {running ? (
                    <TableCell>
                      <Button
                        variant="secondary"
                        data-size="sm"
                        onClick={() => void cancel(task)}
                        aria-label={t('operations.cancelRun', { task: task.task })}
                      >
                        {t('operations.cancel')}
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableRegion>
      )}
    </section>
  );
};

const errorText = (e: QuarantinedDefinition['errors'][number]) =>
  typeof e === 'string' ? e : e.path ? `${e.path}: ${e.message}` : e.message;

const kindLabel: Record<string, PlainKey> = {
  Service: 'operations.kindService',
  StepFlow: 'operations.kindStepFlow',
  Skill: 'operations.kindSkill',
};

const Quarantine = ({ api }: { api: ApiClient }) => {
  const t = useT();
  const f = useFormat();
  const [state, retry, refreshing] = useAsync(
    (signal) => api.quarantinedDefinitions(signal),
    [api],
  );
  const tenantName = useTenantNames(api);
  return (
    <section className="stack" aria-labelledby="karantene-h">
      <Heading level={2} data-size="xs" id="karantene-h">
        {t('operations.quarantineTitle')}
      </Heading>
      <Paragraph data-size="sm">{t('operations.quarantineText')}</Paragraph>
      {state.status === 'loading' ? (
        <Loading label={t('operations.loadingQuarantine')} shape="table" onRetry={retry} />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={retry} />
      ) : state.data.length === 0 ? (
        <Paragraph>{t('operations.noQuarantine')}</Paragraph>
      ) : (
        <TableRegion label={t('operations.quarantineLabel')} busy={refreshing}>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell scope="col">{t('operations.colDefinition')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.tenant')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colError')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colQuarantined')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {state.data.map((d) => (
                <TableRow key={`${d.tenant}/${d.kind}/${d.id}/${d.version ?? ''}`}>
                  <TableCell>
                    <span className="two-line">
                      <span className="label-strong">{d.id}</span>
                      <span className="meta">
                        {kindLabel[d.kind] ? t(kindLabel[d.kind] as PlainKey) : d.kind}
                        {d.version === undefined
                          ? ''
                          : t('operations.version', { version: d.version })}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>{tenantName(d.tenant)}</TableCell>
                  <TableCell className="sm">
                    <ul className="plain">
                      {d.errors.map((e) => (
                        <li key={errorText(e)}>{errorText(e)}</li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="sm nowrap">{formatWhen(d.at, f, t)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableRegion>
      )}
    </section>
  );
};

/** Data on the knowledge server the catalog has never known (issue 250): reported, never deleted. */
const KnowledgeOrphans = ({ api }: { api: ApiClient }) => {
  const t = useT();
  const f = useFormat();
  const [state, retry, refreshing] = useAsync((signal) => api.knowledgeOrphans(signal), [api]);
  return (
    <section className="stack" aria-labelledby="kunnskapsdata-h">
      <Heading level={2} data-size="xs" id="kunnskapsdata-h">
        {t('operations.orphansTitle')}
      </Heading>
      <Paragraph data-size="sm">{t('operations.orphansText')}</Paragraph>
      {state.status === 'loading' ? (
        <Loading label={t('operations.loadingOrphans')} shape="table" onRetry={retry} />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={retry} />
      ) : state.data.length === 0 ? (
        <Paragraph>{t('operations.noOrphans')}</Paragraph>
      ) : (
        <TableRegion label={t('operations.orphansLabel')} busy={refreshing}>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell scope="col">{t('operations.colDataset')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colGenerations')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colDocuments')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colChunks')}</TableHeaderCell>
                <TableHeaderCell scope="col">{t('operations.colLastChange')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {state.data.map((o) => (
                <TableRow key={o.dataset}>
                  <TableCell className="label-strong">{o.dataset}</TableCell>
                  <TableCell className="sm">
                    <ul className="plain">
                      {o.generations.map((g) => (
                        <li key={g}>{g}</li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell>{f.number(o.documents)}</TableCell>
                  <TableCell>{f.number(o.chunks)}</TableCell>
                  <TableCell className="sm nowrap">
                    {o.lastChange ? formatWhen(o.lastChange, f, t) : t('operations.unknown')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableRegion>
      )}
    </section>
  );
};

export const Operations = ({ api, tab }: { api: ApiClient; tab?: string | undefined }) => (
  <OperationsPage
    api={api}
    tab={tab}
    after={(tick) => (
      <>
        <Running api={api} refresh={tick} />
        <Quarantine api={api} />
        <KnowledgeOrphans api={api} />
      </>
    )}
  />
);
