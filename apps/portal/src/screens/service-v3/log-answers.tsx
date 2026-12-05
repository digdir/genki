import { Button, Chip, Dropdown, Paragraph, Tag } from '@digdir/designsystemet-react';
import { CalendarIcon } from '@navikt/aksel-icons';
import { useState, type ReactNode } from 'react';
import type { TaskQuery } from '../../api/service-tabs';
import { Icon } from '../../components/Icon';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import type { PlainKey, T } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import type { TaskRow } from '../../types';
import { shortWhen } from '../service/dev-format';
import { channelText } from '../service/OverviewSection';
import { useServiceV3 } from './context';
import { useRunChanges } from './run-changes';

const dayMs = 86_400_000;
const pageSize = 25;

export const answerFilters = ['all', 'waiting', 'uncovered', 'failed', 'trial'] as const;
export type AnswerFilter = (typeof answerFilters)[number];

export const answerPeriods = ['today', 'week', 'month', 'all'] as const;
export type AnswerPeriod = (typeof answerPeriods)[number];

const filterKeys: Record<AnswerFilter, PlainKey> = {
  all: 'v3Log.filterAll',
  waiting: 'v3Log.filterWaiting',
  uncovered: 'v3Log.filterUncovered',
  failed: 'v3Log.filterFailed',
  trial: 'v3Log.filterTrial',
};

const periodKeys: Record<AnswerPeriod, PlainKey> = {
  today: 'v3Log.periodToday',
  week: 'v3Log.periodWeek',
  month: 'v3Log.periodMonth',
  all: 'v3Log.periodAll',
};

const metaKeys = {
  today: 'v3Log.metaToday',
  week: 'v3Log.metaWeek',
  month: 'v3Log.metaMonth',
  all: 'v3Log.metaAll',
} as const;

export const periodStart = (period: AnswerPeriod, now: Date) => {
  if (period === 'all') return undefined;
  if (period === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  return new Date(now.getTime() - (period === 'week' ? 7 : 30) * dayMs).toISOString();
};

const fromText = (r: TaskRow, trial: boolean, t: T) =>
  trial || r.channel === 'playground'
    ? t('v3Log.fromTrial')
    : r.channel === 'batch'
      ? t('v3Log.fromQuality')
      : t('v3Log.fromInUse');

export const runTitle = (r: TaskRow, t: T, from = channelText(r, t)) =>
  r.excerpt || (r.erasure ? t('logRuns.erased') : t('v3Log.runFrom', { from }));

export const LogAnswers = ({
  view,
  now = () => new Date(),
}: {
  view: ReactNode;
  now?: () => Date;
}) => {
  const { api, tenant, id, rail } = useServiceV3();
  const { t, f, kroner, status: statusText } = usePortalFormat();
  const [filter, setFilter] = useState<AnswerFilter>('all');
  const [period, setPeriod] = useState<AnswerPeriod>('week');
  const [periodOpen, setPeriodOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [from] = useState(() => new Map<AnswerPeriod, string | undefined>());
  if (!from.has(period)) from.set(period, periodStart(period, now()));
  const since = from.get(period);
  const changed = useRunChanges();

  const query = (extra: Partial<TaskQuery>): TaskQuery =>
    ({ service: id, from: since, limit: 1, offset: 0, ...extra }) as TaskQuery;
  const [state, retry, pending] = useAsync(
    (signal) =>
      filter === 'uncovered'
        ? Promise.resolve(undefined)
        : api.serviceTabs.taskPage(
            tenant,
            query({
              limit: pageSize,
              offset,
              ...(filter === 'failed' ? { status: 'failed' } : {}),
              ...(filter === 'waiting' ? { status: 'interrupted' } : {}),
              ...(filter === 'trial' ? { origin: 'playground' } : {}),
            }),
            signal,
          ),
    [api, tenant, id, filter, since, offset, changed],
    { keepPreviousFor: `${id}/${filter}` },
  );
  const [counts] = useAsync(
    async (signal) => {
      const [failed, trial, waiting] = await Promise.all([
        api.serviceTabs.taskPage(tenant, query({ status: 'failed' }), signal),
        api.serviceTabs.taskPage(tenant, query({ origin: 'playground' }), signal),
        api.serviceTabs.taskPage(tenant, query({ status: 'interrupted' }), signal),
      ]);
      return { failed: failed.total, trial: trial.total, waiting: waiting.total };
    },
    [api, tenant, id, since, changed],
  );
  const count = (key: AnswerFilter) =>
    counts.status !== 'ready'
      ? undefined
      : key === 'failed'
        ? counts.data.failed
        : key === 'trial'
          ? counts.data.trial
          : key === 'waiting'
            ? counts.data.waiting
            : undefined;

  const choose = (next: AnswerFilter) => {
    setFilter(next);
    setOffset(0);
  };
  const choosePeriod = (next: AnswerPeriod) => {
    setPeriod(next);
    setPeriodOpen(false);
    setOffset(0);
  };
  const page = state.status === 'ready' ? state.data : undefined;
  const rows = [...(page?.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const seconds = (r: TaskRow) =>
    r.endedAt
      ? t('common.seconds', {
          value: f.number((Date.parse(r.endedAt) - Date.parse(r.createdAt)) / 1000, {
            maximumFractionDigits: 1,
          }),
        })
      : '';

  return (
    <div className="v3-log-answers">
      <div className="v3-log-bar">
        {view}
        <fieldset className="v3-log-chips">
          <legend className="visually-hidden">{t('v3Log.filterLabel')}</legend>
          {answerFilters.map((key) => {
            const n = count(key);
            if (key === 'waiting' && !n && filter !== 'waiting') return null;
            return (
              <Chip.Radio
                key={key}
                name="v3-log-filter"
                data-size="sm"
                data-color="neutral"
                checked={filter === key}
                onChange={() => choose(key)}
              >
                {t(filterKeys[key])}
                {n ? <span className="v3-log-count">{f.number(n)}</span> : null}
              </Chip.Radio>
            );
          })}
        </fieldset>
        <Dropdown.TriggerContext>
          <Dropdown.Trigger
            variant="secondary"
            data-size="sm"
            className="v3-log-period"
            aria-label={`${t('v3Log.periodLabel')}: ${t(periodKeys[period])}`}
            onClick={() => setPeriodOpen((o) => !o)}
          >
            <Icon icon={CalendarIcon} />
            {t(periodKeys[period])}
          </Dropdown.Trigger>
          <Dropdown
            open={periodOpen}
            onClose={() => setPeriodOpen(false)}
            placement="bottom-end"
            data-size="sm"
            aria-label={t('v3Log.periodLabel')}
          >
            <Dropdown.List>
              {answerPeriods.map((key) => (
                <Dropdown.Item key={key}>
                  <Dropdown.Button
                    aria-current={period === key || undefined}
                    onClick={() => choosePeriod(key)}
                  >
                    {t(periodKeys[key])}
                  </Dropdown.Button>
                </Dropdown.Item>
              ))}
            </Dropdown.List>
          </Dropdown>
        </Dropdown.TriggerContext>
      </div>
      {filter === 'uncovered' ? (
        <Paragraph data-size="sm" className="v3-log-meta">
          {t('v3Log.uncoveredUnknown')}
        </Paragraph>
      ) : null}
      {state.status === 'loading' && !page ? (
        <Loading label={t('v3Log.loading')} shape="list" onRetry={retry} />
      ) : null}
      {state.status === 'error' ? <ErrorState error={state.error} onRetry={retry} /> : null}
      {page && rows.length === 0 ? (
        <Paragraph data-size="sm" className="v3-log-meta">
          {t('v3Log.empty')}
        </Paragraph>
      ) : null}
      {page && rows.length ? (
        <>
          <table className="v3-log-table" aria-busy={pending || undefined}>
            <thead>
              <tr>
                <th scope="col">{t('v3Log.colTime')}</th>
                <th scope="col">{t('v3Log.colQuestion')}</th>
                <th scope="col">{t('v3Log.colResult')}</th>
                <th scope="col">{t('v3Log.colFrom')}</th>
                <th scope="col" className="v3-log-num">
                  {t('v3Log.colDuration')}
                </th>
                <th scope="col" className="v3-log-num">
                  {t('v3Log.colCost')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = statusText(r.status);
                const selected = rail.run === r.id;
                return (
                  <tr key={r.id} data-selected={selected || undefined}>
                    <td className="v3-log-when">{shortWhen(r.createdAt, f)}</td>
                    <td>
                      <button
                        type="button"
                        className="v3-log-open"
                        aria-current={selected || undefined}
                        onClick={() => rail.showRun(r.id)}
                      >
                        {runTitle(r, t)}
                      </button>
                    </td>
                    <td className="v3-log-nowrap">
                      <Tag data-size="sm" data-color={s.color}>
                        {s.text}
                      </Tag>
                    </td>
                    <td className="v3-log-nowrap">{fromText(r, filter === 'trial', t)}</td>
                    <td className="v3-log-num">{seconds(r)}</td>
                    <td className="v3-log-num">
                      {r.usage && r.usage.costMicroNok !== null ? kroner(r.usage.costMicroNok) : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="v3-log-foot">
            <Paragraph data-size="sm" className="v3-log-meta">
              {t(metaKeys[period], { count: page.total })}
            </Paragraph>
            {page.total > pageSize ? (
              <nav aria-label={t('v3Log.pages')} className="v3-log-pager">
                <span className="v3-log-meta">
                  {t('v3Log.pageRange', {
                    from: f.number(offset + 1),
                    to: f.number(offset + rows.length),
                    total: f.number(page.total),
                  })}
                </span>
                <Button
                  variant="tertiary"
                  data-size="sm"
                  aria-disabled={offset === 0 || undefined}
                  onClick={() => offset > 0 && setOffset(Math.max(0, offset - pageSize))}
                >
                  {t('v3Log.previous')}
                </Button>
                <Button
                  variant="tertiary"
                  data-size="sm"
                  aria-disabled={offset + pageSize >= page.total || undefined}
                  onClick={() => offset + pageSize < page.total && setOffset(offset + pageSize)}
                >
                  {t('v3Log.next')}
                </Button>
              </nav>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
};
