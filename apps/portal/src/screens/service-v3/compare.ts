import type { EvalRun } from '../../api/quality';
import { formatKroner } from '../../format';
import type { Format, PlainKey, T } from '../../i18n';
import { completedRuns } from '../quality/QualityOverview';
import { perCaseFromRuns } from '../quality/RunHistory';

export type MetricId = 'passed' | 'withSource' | 'notCovered' | 'price' | 'time';

export interface EditionMeasure {
  run: EvalRun;
  values: Partial<Record<MetricId, number>>;
}

export interface EditionComparison {
  testSet: string | undefined;
  inUse: EditionMeasure | undefined;
  draft: EditionMeasure | undefined;
  stale: boolean;
}

const endedAt = (r: EvalRun) => r.endedAt ?? r.startedAt;

const answered = (r: EvalRun) => r.total ?? r.finished ?? 0;

export const measureOf = (run: EvalRun): EditionMeasure => {
  const values: Partial<Record<MetricId, number>> = {};
  const total = answered(run);
  if (typeof run.score === 'number') values.passed = run.score;
  else if (typeof run.passed === 'number' && total > 0) values.passed = run.passed / total;
  const grounded = run.metrics?.['citations-grounded'];
  if (grounded) values.withSource = grounded.mean;
  const notCovered = run.metrics?.['not-covered'];
  if (notCovered) values.notCovered = Math.round(notCovered.mean * notCovered.n);
  if (typeof run.cost === 'number' && total > 0) values.price = run.cost / total;
  if (typeof run.secondsPerCase === 'number') values.time = run.secondsPerCase;
  else if (run.endedAt && total > 0)
    values.time = (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000 / total;
  return { run, values };
};

/** The latest finished draft run and the run of the edition in use on the same test set. */
export const compareEditions = (
  runs: EvalRun[],
  inUseVersion: number | undefined,
  draftRevision: number,
): EditionComparison => {
  const done = completedRuns(runs);
  const draft =
    done.find((r) => r.version === 'draft' && r.draftRevision === draftRevision) ??
    done.find((r) => r.version === 'draft');
  const inUseRuns = done.filter((r) => inUseVersion !== undefined && r.version === inUseVersion);
  const testSet = draft?.testSet ?? inUseRuns[0]?.testSet;
  const inUse = inUseRuns.find((r) => r.testSet === testSet);
  return {
    testSet,
    inUse: inUse ? measureOf(inUse) : undefined,
    draft: draft ? measureOf(draft) : undefined,
    stale: draft !== undefined && draft.draftRevision !== draftRevision,
  };
};

export const measuredAt = (c: EditionComparison) => {
  const run = c.draft?.run ?? c.inUse?.run;
  return run ? endedAt(run) : undefined;
};

export const metricRows = (c: EditionComparison): MetricId[] => {
  const measured = (id: MetricId) =>
    c.inUse?.values[id] !== undefined || c.draft?.values[id] !== undefined;
  return (['passed', 'withSource', 'notCovered', 'price', 'time'] as const).filter(
    (id) => id !== 'notCovered' || measured(id),
  );
};

export const metricLabels: Record<MetricId, PlainKey> = {
  passed: 'qualityTabs.gateShareName',
  withSource: 'v3Quality.rowWithSource',
  notCovered: 'v3Quality.rowNotCovered',
  price: 'v3Quality.rowPrice',
  time: 'v3Quality.rowTime',
};

const higherIsBetter: Record<MetricId, boolean> = {
  passed: true,
  withSource: true,
  notCovered: false,
  price: false,
  time: false,
};

export const formatValue = (t: T, f: Format, id: MetricId, value: number | undefined) => {
  if (value === undefined) return t('v3Quality.notMeasured');
  if (id === 'passed' || id === 'withSource') return f.percent(value, 0);
  if (id === 'notCovered') return f.number(value);
  if (id === 'price') return formatKroner(value, f, t);
  return t('v3Quality.seconds', { n: f.number(Math.round(value)) });
};

export interface Change {
  arrow: '▲' | '▼' | '';
  text: string;
  tone: 'success' | 'danger' | 'neutral';
}

export const changeOf = (
  t: T,
  f: Format,
  id: MetricId,
  before: number | undefined,
  after: number | undefined,
): Change | undefined => {
  if (before === undefined || after === undefined) return undefined;
  const size =
    id === 'passed' || id === 'withSource'
      ? Math.round(after * 100) - Math.round(before * 100)
      : id === 'price'
        ? before === 0
          ? 0
          : Math.round(((after - before) / before) * 100)
        : Math.round(after) - Math.round(before);
  if (size === 0) return { arrow: '', text: t('v3Quality.unchanged'), tone: 'neutral' };
  const amount = f.number(Math.abs(size));
  const text =
    id === 'passed' || id === 'withSource'
      ? t('v3Quality.points', { count: Math.abs(size), n: amount })
      : id === 'price'
        ? `${amount} %`
        : id === 'time'
          ? t('v3Quality.seconds', { n: amount })
          : amount;
  const better = size > 0 === higherIsBetter[id];
  return { arrow: size > 0 ? '▲' : '▼', text, tone: better ? 'success' : 'danger' };
};

/** What running the test questions costs, in micro-kroner, from what earlier runs cost per answer. */
export const runEstimate = (runs: EvalRun[], cases: number, sides = 1) => {
  const perCase = perCaseFromRuns(runs);
  return perCase === undefined || cases === 0 ? undefined : perCase * cases * sides;
};

export const runCost = (f: Format, microKroner: number) =>
  f.currency(Math.max(1, Math.round(microKroner / 1_000_000)), { digits: 0 });
