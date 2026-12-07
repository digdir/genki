import { Dropdown, Heading, Link, Paragraph, Skeleton } from '@digdir/designsystemet-react';
import { CalendarIcon, CheckmarkCircleIcon, ChevronRightIcon } from '@navikt/aksel-icons';
import { intlLocale } from '@genai/i18n';
import { useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { strategyFor } from '../../data/strategies';
import { usePortalFormat } from '../../format';
import { useFlag } from '../../flags';
import { useAsync, type AsyncState } from '../../hooks';
import { channelKeys, channelOn, datasetsOf } from '../../data/service-form';
import { mediaKind } from '../../data/unmasked-input';
import type { ServiceSpec } from '../../data/service-definition';
import { useT, type PlainKey } from '../../i18n';
import type { FeedbackItem, Residency, TaskRow, UsageReport, VersionSummary } from '../../types';
import { shortWhen } from '../service/dev-format';
import {
  monthCost,
  qualityTrend,
  serviceDays,
  unusedDays,
  type DayFigures,
} from '../service/overview-model';
import {
  Bars,
  PublishedEntries,
  RecentRunsTable,
  useWhoUses,
  WhoUsesList,
  type WhoUses,
} from '../service/overview-parts';
import { channelText } from '../service/OverviewSection';
import { PausedBanner } from '../service/PausedBanner';
import { useQualityStore } from './compare-store';
import { measuredAt } from './compare';
import { useServiceV3 } from './context';
import { useKr } from './money';
import { startKeysFor } from './starts';
import { answerPeriods, periodStart, runTitle, type AnswerPeriod } from './log-answers';
import { appliesTo, gateStopText, judgeGate } from './quality-gates';
import { changesAnswers, useMeasuredStale } from './publish-gate';
import { useRecipeLine } from './recipe-line';
import { useModelName } from './run-answer';
import { residencyWord } from './residency';
import { modelKey } from './setup-models';
import { v3Href } from './tabs';
import { V3Layout, V3Section } from './layout';
import './overview.css';

const Part = ({
  id,
  title,
  action,
  loading,
  side = false,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  loading: boolean;
  side?: boolean;
  children: ReactNode;
}) => (
  <V3Section
    titleId={id}
    title={title}
    action={action}
    size={side ? '2xs' : 'xs'}
    className={loading ? 'v3-overview-part' : undefined}
  >
    {loading ? (
      <div className="stack-sm" aria-busy="true">
        <Skeleton variant="text" width="80%" />
        <Skeleton variant="text" width="65%" />
        <Skeleton variant="text" width="72%" />
      </div>
    ) : (
      children
    )}
  </V3Section>
);

export const failedShareLimit = 0.05;

const idleKeyDays = 60;
const maxBars = 30;
const recentCount = 6;

const residencyKeys: Record<string, PlainKey> = {
  norway: 'serviceHealth.residencyNorway',
  eu: 'serviceHealth.residencyEu',
  global: 'serviceHealth.residencyGlobal',
};

const periodKeys: Record<AnswerPeriod, PlainKey> = {
  today: 'v3Log.periodToday',
  week: 'v3Log.periodWeek',
  month: 'v3Log.periodMonth',
  all: 'v3Log.periodAll',
};

const usageDays: Record<AnswerPeriod, number> = { today: 1, week: 7, month: 30, all: 190 };

interface Need {
  key: string;
  text: string;
  href: string;
  action: string;
}

interface RunCounts {
  answers: number;
  failed: number;
}

type ServiceUsage = UsageReport['byService'][number];

interface PeriodUsage {
  total: ServiceUsage | undefined;
  days: DayFigures[];
}

interface HealthData {
  period: AnswerPeriod;
  setPeriod: (period: AnswerPeriod) => void;
  runs: AsyncState<RunCounts | undefined>;
  usage: AsyncState<PeriodUsage | undefined>;
  feedback: AsyncState<FeedbackItem[]>;
  month: AsyncState<{ cost: ReturnType<typeof monthCost>; date: string | undefined } | undefined>;
  who: WhoUses;
}

export const bucketed = (values: number[], mean = false, max = maxBars) => {
  if (values.length <= max) return values;
  const size = Math.ceil(values.length / max);
  const out: number[] = [];
  for (let i = values.length; i > 0; i -= size) {
    const part = values.slice(Math.max(0, i - size), i);
    const sum = part.reduce((a, b) => a + b, 0);
    out.unshift(mean ? sum / part.length : sum);
  }
  return out;
};

const useShortDate = () => {
  const { f } = usePortalFormat();
  return (iso: string) =>
    new Intl.DateTimeFormat(intlLocale(f.locale), {
      day: 'numeric',
      month: 'short',
      timeZone: 'Europe/Oslo',
    })
      .format(new Date(iso))
      .replace(/\.$/, '');
};

export const failedShare = (runs: RunCounts | undefined) =>
  runs && runs.answers > 0 ? runs.failed / runs.answers : undefined;

const useHealthData = (now: () => Date, on: boolean): HealthData => {
  const { api, tenant, id } = useServiceV3();
  const [period, setPeriod] = useState<AnswerPeriod>('week');
  const [from] = useState(() => new Map<AnswerPeriod, string | undefined>());
  if (!from.has(period)) from.set(period, periodStart(period, now()));
  const since = from.get(period);
  const [runs] = useAsync(
    async (signal) => {
      if (!on) return undefined;
      const query = { service: id, from: since, limit: 1, offset: 0 };
      const count = async (extra: { status?: string }) =>
        (await api.serviceTabs.taskPage(tenant, { ...query, ...extra }, signal)).total;
      const [answers, failed] = await Promise.all([count({}), count({ status: 'failed' })]);
      return { answers, failed };
    },
    [api, tenant, id, since, on],
  );
  const [usage] = useAsync(
    async (signal) => {
      if (!on) return undefined;
      const report = await api.usage(tenant, usageDays[period], signal);
      return {
        total: report.byService.find((s) => s.service === id),
        days: serviceDays(report, id),
      };
    },
    [api, tenant, id, period, on],
  );
  const [dayOfMonth] = useState(() => now().getDate());
  const [month] = useAsync(
    async (signal) => {
      if (!on) return undefined;
      const days = serviceDays(await api.usage(tenant, dayOfMonth + 31, signal), id);
      return { cost: monthCost(days), date: days.at(-1)?.date };
    },
    [api, tenant, id, dayOfMonth, on],
  );
  const who = useWhoUses(api, tenant, id, since);
  const [feedback] = useAsync(
    async (signal) =>
      on
        ? (await api.listFeedback(tenant, id, signal)).filter((item) => !since || item.at >= since)
        : [],
    [api, tenant, id, since, on],
  );
  return { period, setPeriod, runs, usage, feedback, month, who };
};

const Tile = ({
  label,
  href,
  value,
  sub,
  extra,
  loading,
  wide,
  bars,
}: {
  label: string;
  href: string;
  value: string | undefined;
  sub?: string | undefined;
  extra?: (string | undefined)[];
  loading: boolean;
  wide?: boolean | 'full';
  bars?: ReactNode;
}) => (
  <a className="v3-overview-tile" href={href} data-wide={wide || undefined}>
    <span className="v3-overview-tile-label">{label}</span>
    {loading ? (
      <Skeleton variant="text" width="60%" />
    ) : (
      <>
        <span className="v3-overview-tile-value">{value}</span>
        {sub ? <span className="v3-overview-tile-sub">{sub}</span> : null}
        {extra?.filter(Boolean).map((line) => (
          <span key={line} className="v3-overview-tile-sub">
            {line}
          </span>
        ))}
        {bars ? <span className="v3-overview-tile-bars">{bars}</span> : null}
      </>
    )}
  </a>
);

export const nothingReaches = (spec: ServiceSpec, keys: number, frontends: number) =>
  keys === 0 && frontends === 0 && !channelKeys.some((key) => channelOn(spec, key));

const useNeeds = (health: HealthData | undefined, now: () => Date): Need[] => {
  const { t, f } = usePortalFormat();
  const { api, tenant, live, routeId, definition, inUse, changes } = useServiceV3();
  const modelName = useModelName();
  const store = useQualityStore();
  const [options] = useAsync(
    async (signal) =>
      live ? await api.playground.options(tenant, signal).catch(() => undefined) : undefined,
    [api, tenant, live],
  );
  const quality = v3Href(routeId, 'quality');
  const stale = useMeasuredStale(store.comparison.stale);
  const needs: Need[] = [];
  const share = failedShare(health?.runs.status === 'ready' ? health.runs.data : undefined);
  if (share !== undefined && share > failedShareLimit)
    needs.push({
      key: 'failed',
      text: t('v3Overview.needFailed', { share: f.percent(share, 0) }),
      href: v3Href(routeId, 'log'),
      action: t('v3Overview.needOpenLog'),
    });
  const listed = definition.spec.evaluation?.gates ?? [];
  const judged = store.gates
    .filter((g) => appliesTo(g, listed))
    .map((g) => judgeGate(g, store.comparison));
  for (const j of judged.filter((j) => j.state === 'stops'))
    needs.push({
      key: `gate-${j.gate.id}`,
      text: gateStopText(t, f, j),
      href: quality,
      action: t('v3Overview.needSeeQuality'),
    });
  const answerChanges = changes.filter(changesAnswers);
  if (answerChanges.length > 0 && stale)
    needs.push({
      key: 'stale',
      text: t('v3Overview.needStale', { count: answerChanges.length }),
      href: quality,
      action: t('v3Overview.needRunTests'),
    });
  const gate =
    options.status === 'ready' && options.data
      ? new Map(options.data.models.map((m) => [modelKey(m.id), m.status]))
      : undefined;
  const models = [
    ...new Set([definition.spec.model.primary, inUse?.spec.model.primary].filter(Boolean)),
  ] as string[];
  for (const model of models) {
    const status = gate?.get(modelKey(model));
    if (!status || status === 'allowed') continue;
    needs.push({
      key: `model-${model}`,
      text: t(
        status === 'requires_approval'
          ? 'v3Overview.needModelApproval'
          : 'v3Overview.needModelRefused',
        { name: modelName(model) },
      ),
      href: v3Href(routeId, 'setup', 'test', '/model'),
      action: t('v3Overview.needChangeModel'),
    });
  }
  if (health && store.ready && !store.failed && store.sets.length === 0)
    needs.push({
      key: 'test-set',
      text: t('v3Overview.needTestSet'),
      href: quality,
      action: t('v3Overview.needMakeTestSet'),
    });
  const who = health?.who.status === 'ready' ? health.who.data : undefined;
  if (
    who?.keys &&
    who.shared &&
    inUse &&
    nothingReaches(inUse.spec, who.keys.length, who.shared.frontends.length)
  )
    needs.push({
      key: 'reach',
      text: t('v3Overview.needReach'),
      href: v3Href(routeId, 'advanced', 'test', '/channels'),
      action: t('v3Overview.needOpenChannels'),
    });
  const keys = who?.keys ?? [];
  const idle = keys
    .map((k) => ({ k, days: unusedDays(k.lastUsedAt ?? k.createdAt, now()) ?? 0 }))
    .filter((x) => x.days >= idleKeyDays)
    .sort((a, b) => b.days - a.days)[0];
  if (idle)
    needs.push({
      key: 'key',
      text: t('v3Overview.needKeyIdle', { name: idle.k.name, days: idle.days }),
      href: v3Href(routeId, 'advanced', 'test', '/channels'),
      action: t('v3Overview.needSeeKeys'),
    });
  return needs;
};

const Needs = ({ needs }: { needs: Need[] }) => {
  const t = useT();
  if (needs.length === 0) return null;
  return (
    <section className="v3-overview-needs" aria-labelledby="v3-overview-needs">
      <Heading level={2} data-size="2xs" id="v3-overview-needs">
        {t('v3Overview.needsTitle')}
      </Heading>
      <ul className="v3-overview-need-list">
        {needs.map((n) => (
          <li key={n.key}>
            <span>{n.text}</span>
            <Link href={n.href}>
              {n.action}
              <Icon icon={ChevronRightIcon} size={16} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};

const About = () => {
  const { t, f, actor } = usePortalFormat();
  const { api, tenant, id, live, isNew, definition, inUse, edition, datasets } = useServiceV3();
  const modelName = useModelName();
  const published = !isNew && inUse !== undefined;
  const s = (inUse ?? definition).spec;
  const recipe = useRecipeLine(s);
  const [where] = useAsync(
    async (signal) =>
      live
        ? (await api.services(tenant, signal)).data.find((x) => x.id === id)?.dataLocation
        : undefined,
    [api, tenant, id, live],
  );
  const residency = where.status === 'ready' && where.data ? residencyKeys[where.data] : undefined;
  const sources = datasetsOf(s).map((ref) => {
    const found = datasets?.find(
      (d) => d.id === ref.dataset || `${tenant}/${d.id}` === ref.dataset,
    );
    return found ? (
      <Link key={ref.dataset} href={`#/datasets/${encodeURIComponent(found.id)}`}>
        {found.name}
      </Link>
    ) : (
      <span key={ref.dataset}>{ref.dataset}</span>
    );
  });
  const consent = s.riskConfirmation;
  const testModel = definition.spec.model.primary;
  const inUseModel = inUse?.spec.model.primary;
  const model =
    published && edition === 'test' && inUseModel && modelKey(inUseModel) !== modelKey(testModel)
      ? t('v3Overview.modelPerEdition', {
          test: modelName(testModel),
          inUse: modelName(inUseModel),
        })
      : modelName(inUseModel ?? testModel);
  const how =
    recipe?.name ??
    (s.strategy.id === 'agent-loop'
      ? t('v3Overview.howAgent')
      : strategyFor(s.strategy.id, t)?.name);
  const notSet = t('v3Overview.notSet');
  const starts = startKeysFor(
    channelKeys.filter((key) => channelOn(s, key)),
    true,
  ).map((key) => t(key));
  return (
    <V3Section titleId="v3-overview-about" title={t('v3Overview.aboutTitle')}>
      <dl className="v3-overview-facts">
        <dt>{t('v3Overview.purpose')}</dt>
        <dd>{s.purpose || notSet}</dd>
        <dt>{t('v3Overview.startsFrom')}</dt>
        <dd>{starts.length ? starts.join(', ') : notSet}</dd>
        <dt>{t('v3Overview.model')}</dt>
        <dd>
          {model}
          {residency ? (
            <span className="v3-overview-meta">
              {' '}
              {t('serviceHealth.dataIn', { where: t(residency) })}
            </span>
          ) : null}
        </dd>
        {s.model.residency ? (
          <>
            <dt>{t('v3Advanced.residencyLabel')}</dt>
            <dd>{residencyWord(t, s.model.residency as Residency)}</dd>
          </>
        ) : null}
        <dt>{t(recipe ? 'v3Overview.recipe' : 'v3Overview.how')}</dt>
        <dd>{how ?? notSet}</dd>
        <dt>{t('v3Overview.sources')}</dt>
        <dd className="v3-overview-sources">
          {sources.length ? sources : t('serviceOverview.noDatasets')}
        </dd>
        {consent?.unmaskedInput?.length ? (
          <>
            <dt>{t('unmaskedInput.overviewLabel')}</dt>
            <dd>
              {consent.unmaskedInput.map((u) => (
                <span key={u.mediaType} className="v3-overview-line">
                  {t('unmaskedInput.overviewLine', {
                    kind: mediaKind(t, u.mediaType),
                    mediaType: u.mediaType,
                    reason: u.reason,
                  })}
                </span>
              ))}
              {consent.by ? (
                <span className="v3-overview-meta">
                  {t('unmaskedInput.overviewBy', {
                    who: actor(consent.by),
                    when: consent.at ? f.date(consent.at, 'medium') : '',
                  })}
                </span>
              ) : null}
            </dd>
          </>
        ) : null}
      </dl>
    </V3Section>
  );
};

const Verdict = ({ runs, calm }: { runs: AsyncState<RunCounts | undefined>; calm: boolean }) => {
  const t = useT();
  if (!calm || runs.status !== 'ready' || !runs.data) return null;
  return (
    <Paragraph data-size="sm" className="v3-overview-verdict" data-tone="ok">
      <Icon icon={CheckmarkCircleIcon} size={18} />
      {runs.data.answers === 0 ? t('v3Overview.verdictQuiet') : t('v3Overview.verdictGood')}
    </Paragraph>
  );
};

const Health = ({ health, calm }: { health: HealthData; calm: boolean }) => {
  const { t, f, kroner } = usePortalFormat();
  const kr = useKr();
  const { routeId, changes, inUseVersion } = useServiceV3();
  const store = useQualityStore();
  const shortDate = useShortDate();
  const [open, setOpen] = useState(false);
  const { period, setPeriod, runs, usage, feedback, month } = health;
  const notAvailable = t('v3Overview.notAvailable');
  const notMeasured = t('v3Overview.notMeasured');
  const log = v3Href(routeId, 'log');
  const seconds = (ms: number) =>
    t('common.seconds', { value: f.number(ms / 1000, { maximumFractionDigits: 1 }) });

  const counted = runs.status === 'ready' ? runs.data : undefined;
  const share = failedShare(counted);
  const runsValue = runs.status === 'error' ? notAvailable : f.number(counted?.answers ?? 0);
  const failedValue = runs.status === 'error' ? notAvailable : f.number(counted?.failed ?? 0);
  const failedSub =
    share !== undefined && share > 0
      ? t('v3Overview.failedShare', {
          share: f.percent(share, 0),
          total: f.number(counted?.answers ?? 0),
        })
      : undefined;

  const used = usage.status === 'ready' ? usage.data?.total : undefined;
  const days = usage.status === 'ready' && period !== 'today' ? usage.data?.days : undefined;
  const bars = (pick: (d: DayFigures) => number, mean = false) =>
    days?.length ? <Bars values={bucketed(days.map(pick), mean)} tone="accent" /> : undefined;
  const latency = used?.latency;
  const latencyValue =
    usage.status === 'error' ? notAvailable : latency ? seconds(latency.p50Ms) : notMeasured;
  const cost = used?.usage.costMicroNok ?? 0;
  const costValue = usage.status === 'error' ? notAvailable : kroner(cost);
  const answers = counted?.answers ?? 0;
  const costSub =
    answers > 0 && cost > 0
      ? t('v3Overview.costPerAnswer', { cost: kr(cost / answers / 1_000_000) })
      : undefined;
  const monthNow = month.status === 'ready' ? month.data?.cost : undefined;
  const monthDate = month.status === 'ready' ? month.data?.date : undefined;
  const monthLine =
    monthNow && monthDate
      ? t('v3Overview.costMonth', {
          month: new Intl.DateTimeFormat(intlLocale(f.locale), {
            month: 'long',
            timeZone: 'Europe/Oslo',
          })
            .format(new Date(`${monthDate}T12:00:00Z`))
            .replace(/^./, (c) => c.toUpperCase()),
          spent: kroner(monthNow.spent),
          forecast: kroner(monthNow.forecast),
        })
      : undefined;

  const { inUse, draft } = store.comparison;
  const shown = inUse ?? draft;
  const score = shown?.values.passed;
  const at = shown ? (shown.run.endedAt ?? shown.run.startedAt) : measuredAt(store.comparison);
  const cases = shown?.run.total ?? store.testSet?.cases ?? 0;
  const qualityValue = store.failed
    ? notAvailable
    : score === undefined
      ? notMeasured
      : f.percent(score, 0);
  const qualitySub =
    score !== undefined && at
      ? t(inUse ? 'v3Overview.basisInUse' : 'v3Overview.basisTest', {
          count: cases,
          date: shortDate(at),
        })
      : undefined;
  const stale = useMeasuredStale(store.comparison.stale) && changes.some(changesAnswers);
  const draftScore = draft?.values.passed;
  const qualityExtra =
    inUse &&
    draftScore !== undefined &&
    score !== undefined &&
    (stale || Math.round(draftScore * 100) !== Math.round(score * 100))
      ? t(stale ? 'v3Overview.qualityTestStale' : 'v3Overview.qualityTest', {
          score: f.percent(draftScore, 0),
        })
      : !inUse && stale && score !== undefined
        ? t('v3Overview.measuredBeforeChanges')
        : undefined;
  const trend = qualityTrend(store.runs, store.sets);
  const comparable =
    inUse &&
    score !== undefined &&
    trend !== undefined &&
    trend.latest.version === inUseVersion &&
    Math.round((trend.latest.score ?? 0) * 100) === Math.round(score * 100);
  const before = comparable ? trend?.previous : undefined;
  const trendLine =
    before && typeof before.version === 'number' && score !== undefined
      ? t(
          score > (before.score ?? 0)
            ? 'v3Overview.qualityUpFrom'
            : score < (before.score ?? 0)
              ? 'v3Overview.qualityDownFrom'
              : 'v3Overview.qualitySameAs',
          { score: f.percent(before.score ?? 0, 0), version: before.version },
        )
      : undefined;
  const trendBars =
    comparable && trend && trend.points.length > 1 ? (
      <Bars values={trend.points.map(([, v]) => v)} tone="success" />
    ) : undefined;

  const items = feedback.status === 'ready' ? feedback.data : [];
  const up = items.filter((i) => i.rating === 'up').length;
  const noFeedback = feedback.status === 'ready' && items.length === 0;
  const feedbackValue = feedback.status === 'error' ? notAvailable : f.number(items.length);
  const feedbackSub = items.length
    ? t('v3Overview.feedbackSplit', { up: f.number(up), down: f.number(items.length - up) })
    : undefined;

  return (
    <V3Section
      className="v3-overview-health"
      titleId="v3-overview-health"
      title={t('v3Overview.healthTitle')}
      meta={t('v3Overview.fromInUse')}
      action={
        <Dropdown.TriggerContext>
          <Dropdown.Trigger
            variant="tertiary"
            data-size="sm"
            className="v3-overview-period"
            aria-label={`${t('v3Log.periodLabel')}: ${t(periodKeys[period])}`}
            onClick={() => setOpen((o) => !o)}
          >
            <Icon icon={CalendarIcon} />
            {t(periodKeys[period])}
          </Dropdown.Trigger>
          <Dropdown
            open={open}
            onClose={() => setOpen(false)}
            placement="bottom-end"
            data-size="sm"
            aria-label={t('v3Log.periodLabel')}
          >
            <Dropdown.List>
              {answerPeriods.map((key) => (
                <Dropdown.Item key={key}>
                  <Dropdown.Button
                    aria-current={period === key || undefined}
                    onClick={() => {
                      setPeriod(key);
                      setOpen(false);
                    }}
                  >
                    {t(periodKeys[key])}
                  </Dropdown.Button>
                </Dropdown.Item>
              ))}
            </Dropdown.List>
          </Dropdown>
        </Dropdown.TriggerContext>
      }
    >
      <Verdict runs={runs} calm={calm} />
      <div className="v3-overview-tiles">
        <Tile
          label={t('v3Overview.runs')}
          href={log}
          value={runsValue}
          loading={runs.status === 'loading'}
          bars={bars((d) => d.runs)}
        />
        <Tile
          label={t('v3Overview.failed')}
          href={log}
          value={failedValue}
          sub={failedSub}
          loading={runs.status === 'loading'}
        />
        <Tile
          label={t('v3Overview.latency')}
          href="#/statistics"
          value={latencyValue}
          sub={latency ? t('v3Overview.latencySub', { p95: seconds(latency.p95Ms) }) : undefined}
          loading={usage.status === 'loading'}
          bars={bars((d) => d.latency?.p50Ms ?? 0, true)}
        />
        <Tile
          label={t('v3Overview.cost')}
          href="#/statistics"
          value={costValue}
          sub={costSub}
          extra={[monthLine]}
          loading={usage.status === 'loading'}
          bars={bars((d) => d.costMicroNok)}
        />
        <Tile
          label={t('v3Overview.quality')}
          href={v3Href(routeId, 'quality')}
          value={qualityValue}
          sub={qualitySub}
          extra={[qualityExtra, trendLine]}
          loading={!store.ready && !store.failed}
          bars={trendBars}
          wide={noFeedback ? 'full' : false}
        />
        {noFeedback ? null : (
          <Tile
            label={t('v3Overview.feedback')}
            href={v3Href(routeId, 'quality')}
            value={feedbackValue}
            sub={feedbackSub}
            loading={feedback.status === 'loading'}
          />
        )}
      </div>
    </V3Section>
  );
};

const Recent = ({ who }: { who: WhoUses }) => {
  const { t, f } = usePortalFormat();
  const { api, tenant, id, routeId, rail } = useServiceV3();
  const [recent] = useAsync(
    (signal) => api.tasks(tenant, { service: id, limit: recentCount }, signal),
    [api, tenant, id],
  );
  const runs: TaskRow[] =
    recent.status === 'ready'
      ? (recent.data.data ?? [])
          .filter((r) => r.service === id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      : [];
  const frontends = who.status === 'ready' ? who.data.shared?.frontends : undefined;
  const frontendName = (frontendId: string) => frontends?.find((fe) => fe.id === frontendId)?.name;
  return (
    <Part
      id="v3-overview-recent"
      title={t('v3Overview.recentTitle')}
      loading={recent.status === 'loading'}
      action={<Link href={v3Href(routeId, 'log')}>{t('v3Overview.wholeLog')}</Link>}
    >
      {recent.status === 'error' ? (
        <Paragraph data-size="sm">{t('v3Overview.notAvailable')}</Paragraph>
      ) : runs.length ? (
        <RecentRunsTable
          runs={runs}
          labelledBy="v3-overview-recent"
          when={(iso) => shortWhen(iso, f)}
          from={(r) => channelText(r, t, frontendName)}
          question={(r) => (
            <button
              type="button"
              className="v3-overview-open"
              aria-current={rail.run === r.id || undefined}
              onClick={() => rail.showRun(r.id)}
            >
              {runTitle(r, t, channelText(r, t, frontendName))}
            </button>
          )}
        />
      ) : (
        <Paragraph data-size="sm">{t('v3Overview.recentEmpty')}</Paragraph>
      )}
    </Part>
  );
};

const Who = ({ who }: { who: WhoUses }) => {
  const t = useT();
  const { id, routeId, tenantName, tenant } = useServiceV3();
  return (
    <Part
      id="v3-overview-who"
      title={t('v3Overview.whoTitle')}
      loading={who.status === 'loading'}
      side
    >
      <WhoUsesList
        who={who}
        org={tenantName || tenant}
        channelsHref={v3Href(routeId, 'advanced', 'test', '/channels')}
        accessHref={`#/access/services?open=${encodeURIComponent(id)}`}
        shareOfKey="v3Overview.frontendShareOfAnswers"
      />
    </Part>
  );
};

const Published = ({ versions, loading }: { versions: VersionSummary[]; loading: boolean }) => {
  const { t, f } = usePortalFormat();
  const { routeId } = useServiceV3();
  if (!loading && versions.length === 0) return null;
  return (
    <Part
      id="v3-overview-published"
      title={t('v3Overview.changesTitle')}
      loading={loading}
      side
      action={
        <Link href={v3Href(routeId, 'log', 'test', '/changes')}>{t('v3Overview.allChanges')}</Link>
      }
    >
      <ol className="plain-list ov-changes">
        <PublishedEntries
          versions={[...versions].reverse().slice(0, 2)}
          when={(iso) => shortWhen(iso, f)}
          entryKey="v3Overview.versionEntry"
        />
      </ol>
    </Part>
  );
};

const Glance = ({ who }: { who: WhoUses }) => {
  const t = useT();
  const { id, routeId, tenantName, tenant } = useServiceV3();
  const data = who.status === 'ready' ? who.data : undefined;
  const channels = v3Href(routeId, 'advanced', 'test', '/channels');
  const frontends = data?.shared?.frontends.length;
  const keys = data?.keys?.filter((k) => !k.client).length;
  return (
    <Part
      id="v3-overview-who"
      title={t('v3Overview.whoTitle')}
      loading={who.status === 'loading'}
      side
    >
      {who.status === 'error' ? (
        <Paragraph data-size="sm">{t('v3Overview.notAvailable')}</Paragraph>
      ) : (
        <ul className="plain-list v3-glance">
          <li>
            <Link href={`#/access/services?open=${encodeURIComponent(id)}`}>
              {data?.selected
                ? t('v3Overview.glanceSelected', { count: data.selected.members.length })
                : t('serviceHealth.everyone', { org: tenantName || tenant })}
            </Link>
          </li>
          {frontends === undefined ? null : (
            <li>
              <Link href={channels}>{t('v3Overview.glanceFrontends', { count: frontends })}</Link>
            </li>
          )}
          {keys === undefined ? null : (
            <li>
              <Link href={channels}>{t('v3Overview.glanceKeys', { count: keys })}</Link>
            </li>
          )}
        </ul>
      )}
    </Part>
  );
};

const LastPublished = ({ versions, loading }: { versions: VersionSummary[]; loading: boolean }) => {
  const { t, f, actor } = usePortalFormat();
  const { routeId } = useServiceV3();
  const last = versions.at(-1);
  if (!loading && !last) return null;
  return (
    <Part
      id="v3-overview-published"
      title={t('v3Overview.lastPublishedTitle')}
      loading={loading}
      side
    >
      {last ? (
        <Link href={v3Href(routeId, 'log', 'test', '/changes')} className="v3-glance-line">
          {t('v3Overview.lastPublished', {
            version: last.version,
            when: shortWhen(last.publishedAt, f),
            who: actor(last.publishedBy, last.publishedByName),
          })}
        </Link>
      ) : null}
    </Part>
  );
};

export const OverviewV3 = ({ now = () => new Date() }: { now?: () => Date }) => {
  const t = useT();
  const v4 = useFlag('serviceV4');
  const { api, tenant, id, live, isNew, inUse, inUseVersion, definition } = useServiceV3();
  const published = !isNew && inUse !== undefined;
  const health = useHealthData(now, live && published);
  const needs = useNeeds(published ? health : undefined, now);
  const [history] = useAsync(
    async (signal) =>
      live && published && inUseVersion !== undefined
        ? (await api.getDefinition(tenant, 'Service', id, signal)).versions
        : [],
    [api, tenant, id, live, published, inUseVersion],
  );
  const versions = history.status === 'ready' ? history.data : [];
  return (
    <section className="v3-overview" aria-label={t('v3Overview.title')}>
      {live ? (
        <PausedBanner api={api} tenant={tenant} id={id} name={definition.metadata.name || id} />
      ) : null}
      <Needs needs={needs} />
      {published ? (
        <>
          <V3Layout
            side={
              v4 ? (
                <>
                  <Glance who={health.who} />
                  <LastPublished versions={versions} loading={history.status === 'loading'} />
                </>
              ) : (
                <>
                  <Who who={health.who} />
                  <Published versions={versions} loading={history.status === 'loading'} />
                </>
              )
            }
          >
            <Health health={health} calm={needs.length === 0} />
            <Recent who={health.who} />
          </V3Layout>
        </>
      ) : (
        <>
          <Paragraph className="v3-overview-empty">{t('v3Overview.notPublishedYet')}</Paragraph>
          <About />
        </>
      )}
    </section>
  );
};
