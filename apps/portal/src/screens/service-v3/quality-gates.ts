import type { ConfigEntry } from '../../api';
import type { Format, T } from '../../i18n';
import type { EditionComparison } from './compare';

export type GateState = 'passes' | 'stops' | 'advisory' | 'waiting' | 'stale';

interface GateSpec {
  metric?: string;
  kind?: string;
  threshold?: number;
  maxRegression?: number;
}

const specOf = (gate: ConfigEntry) => gate.spec as GateSpec;

const metricName = (t: T, metric: string | undefined) =>
  metric === 'judge.criteria'
    ? t('qualityTabs.gateShareName')
    : metric === 'refusal'
      ? t('qualityTabs.gateRefusal')
      : metric === 'exact-text'
        ? t('qualityTabs.judgeExact')
        : metric === 'citations-grounded'
          ? t('v3Quality.rowWithSource')
          : t('v3Quality.otherMetric');

/** The gate in the words the quality page uses, never its id. */
export const gateName = (t: T, f: Format, gate: ConfigEntry) => {
  const spec = specOf(gate);
  if (spec.kind !== 'threshold')
    return t('v3Quality.gateNoRegression', {
      metric: metricName(t, spec.metric),
      points: Math.round(Number(spec.maxRegression ?? 0) * 100),
    });
  return t('v3Quality.gateAtLeast', {
    metric: metricName(t, spec.metric),
    threshold: f.percent(Number(spec.threshold ?? 0), 0),
  });
};

export const appliesTo = (gate: ConfigEntry, listed: readonly string[]) =>
  gate.mandatory === true || listed.includes(gate.id);

export interface JudgedGate {
  gate: ConfigEntry;
  state: GateState;
  value?: number;
  n?: number;
  delta?: number;
}

const failing = (spec: GateSpec): GateState =>
  spec.metric?.startsWith('judge.') ? 'advisory' : 'stops';

const measure = (gate: ConfigEntry, c: EditionComparison): JudgedGate => {
  const spec = specOf(gate);
  const metric = spec.metric ? c.draft?.run.metrics?.[spec.metric] : undefined;
  if (!metric) return { gate, state: 'waiting' };
  if (spec.kind === 'threshold')
    return {
      gate,
      state: metric.mean >= Number(spec.threshold ?? 0) ? 'passes' : failing(spec),
      value: metric.mean,
      n: metric.n,
    };
  const before = spec.metric ? c.inUse?.run.metrics?.[spec.metric] : undefined;
  if (!before) return { gate, state: 'waiting' };
  const delta = Math.round((metric.mean - before.mean) * 100);
  const highest = metric.ci[1] - before.ci[0];
  return {
    gate,
    state: highest >= -Number(spec.maxRegression ?? 0) ? 'passes' : failing(spec),
    delta,
  };
};

export const judgeGate = (gate: ConfigEntry, c: EditionComparison): JudgedGate => {
  const judged = measure(gate, c);
  const metric = specOf(gate).metric;
  const measured = metric !== undefined && c.draft?.run.metrics?.[metric] !== undefined;
  return c.stale && measured ? { ...judged, state: 'stale' } : judged;
};

/** The last measured value of a gate, naming the edition it was measured on. */
export const gateMeasured = (t: T, f: Format, judged: JudgedGate) => {
  if (judged.value !== undefined)
    return t(
      specOf(judged.gate).metric === 'refusal' && judged.n
        ? 'v3Quality.gateMeasuredOf'
        : 'v3Quality.gateMeasured',
      {
        value: f.percent(judged.value, 0),
        n: Math.round(judged.value * (judged.n ?? 0)),
        m: judged.n ?? 0,
      },
    );
  if (judged.delta !== undefined)
    return t('v3Quality.gateMeasuredDelta', {
      delta: `${judged.delta > 0 ? '+' : judged.delta < 0 ? '−' : ''}${f.number(Math.abs(judged.delta))}`,
    });
  return undefined;
};

export const gateStopText = (t: T, f: Format, judged: JudgedGate) => {
  const spec = specOf(judged.gate);
  if (spec.kind === 'threshold' && judged.value !== undefined)
    return t('qualityTabs.gateBelow', {
      metric: metricName(t, spec.metric),
      value: f.percent(judged.value, 0),
      threshold: f.percent(Number(spec.threshold ?? 0), 0),
    });
  return t('v3Quality.gateFellBy', {
    metric: metricName(t, spec.metric),
    points: Math.abs(judged.delta ?? 0),
  });
};
