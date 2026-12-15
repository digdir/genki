import type { ServiceSpec } from '../../data/service-definition';
import { datasetsOf } from '../../data/service-form';
import type { StepBlockSchema } from '../../data/step-blocks';
import type { Step } from '../../data/stepflows';
import { strategyEntry } from '../../data/strategies';
import type { T } from '../../i18n';
import { datasetName } from '../services/SetupTab';

export interface WayDefault {
  label: string;
  value: string;
}

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

const settingRef = /^\{\{\s*settings\.([\w-]+)\s*\}\}$/;

const fieldText = (field: Raw, value: unknown, locale: 'nb' | 'en') => {
  const labels = isRaw(field['x-enumLabels']) ? field['x-enumLabels'] : {};
  const label = labels[String(value)];
  return isRaw(label) && typeof label[locale] === 'string' ? label[locale] : String(value);
};

const labelOf = (field: Raw, locale: 'nb' | 'en', fallback: string) => {
  const label = field['x-label'];
  return isRaw(label) && typeof label[locale] === 'string' ? label[locale] : fallback;
};

export const wayDefaults = ({
  spec,
  t,
  steps,
  flowSettings,
  blocks,
  datasetNames,
}: {
  spec: ServiceSpec;
  t: T;
  steps: Step[];
  flowSettings: unknown;
  blocks: StepBlockSchema[];
  datasetNames: Map<string, string>;
}): WayDefault[] => {
  const locale = t.locale === 'en' ? 'en' : 'nb';
  const config = spec.strategy.config as Raw;
  const sets = datasetsOf(spec).map((d) => datasetName(d.dataset, datasetNames));
  const searchIn = {
    label: t('v3Setup.wayDefSearchIn'),
    value: sets.join(', ') || t('v3Setup.wayDefNoSets'),
  };
  const yesNo = (on: boolean) => t(on ? 'v3Setup.wayDefYes' : 'v3Setup.wayDefNo');
  const showSources =
    spec.output.kind === 'answer' && typeof spec.output.withSources === 'boolean'
      ? [
          {
            label: t('v3Setup.wayDefShowSources'),
            value: t(spec.output.withSources ? 'v3Setup.wayDefShown' : 'v3Setup.wayDefHidden'),
          },
        ]
      : [];
  const noAnswer =
    typeof config.noAnswerText === 'string' && config.noAnswerText
      ? [{ label: t('v3Setup.wayDefNoCover'), value: `«${config.noAnswerText}»` }]
      : [];

  if (spec.strategy.id === 'step-flow') {
    const schema =
      isRaw(flowSettings) && isRaw(flowSettings.properties) ? flowSettings.properties : {};
    const chosen = isRaw(config.settings) ? config.settings : {};
    const resolve = (value: unknown) => {
      const match = typeof value === 'string' ? settingRef.exec(value) : null;
      if (!match?.[1]) return value;
      const field = schema[match[1]];
      return chosen[match[1]] ?? (isRaw(field) ? field.default : undefined);
    };
    const blockSteps = steps.flatMap((s) => (s.kind === 'block' ? [s] : []));
    const blockOf = (name: string) => blockSteps.find((s) => s.block.split('@')[0] === name);
    const paramOf = (name: string, param: string) => {
      const step = blockOf(name);
      if (!step) return undefined;
      const own = resolve(step.p[param]);
      if (own !== undefined && own !== '') return own;
      const block = blocks.find((b) => b.name === name);
      const field =
        block && isRaw(block.params.properties) ? block.params.properties[param] : undefined;
      return isRaw(field) ? field.default : undefined;
    };
    const plan = paramOf('retrieve', 'plan');
    const usedSettings = new Set(
      blockSteps.flatMap((s) =>
        Object.values(s.p).flatMap((v) => {
          const m = typeof v === 'string' ? settingRef.exec(v) : null;
          return m?.[1] ? [m[1]] : [];
        }),
      ),
    );
    const settingRows = Object.entries(schema).flatMap(([key, field]) => {
      if (!isRaw(field) || !usedSettings.has(key)) return [];
      const value = chosen[key] ?? field.default;
      if (value === undefined) return [];
      if (key === 'maxSources' && typeof value === 'number')
        return [
          {
            label: t('v3Setup.wayDefReadsAtMost'),
            value: t('v3Setup.wayDefPassages', { count: value }),
          },
        ];
      return [{ label: labelOf(field, locale, key), value: fieldText(field, value, locale) }];
    });
    return [
      ...(typeof plan === 'boolean'
        ? [
            {
              label: t('v3Setup.wayDefFirst'),
              value: t(plan ? 'v3Setup.wayDefPlans' : 'v3Setup.wayDefNoPlan'),
            },
          ]
        : []),
      ...(blockOf('retrieve') ? [searchIn] : []),
      ...settingRows,
      ...(blocks.length
        ? [{ label: t('v3Setup.wayDefCheck'), value: yesNo(Boolean(blockOf('evidence-gate'))) }]
        : []),
      ...noAnswer,
      ...showSources,
    ];
  }

  const entry = strategyEntry(spec.strategy.id);
  if (!entry) return [];
  const merged = { ...entry.newConfig, ...config } as Raw;
  const budget = isRaw(merged.budget) ? merged.budget : {};
  const phaseIds = (entry.phases ?? []).map((p) => (p as { id?: string }).id);
  const searches = entry.how !== 'single';
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  const rows: (WayDefault | false)[] = [
    searches &&
      phaseIds.length > 0 && {
        label: t('v3Setup.wayDefFirst'),
        value: t(phaseIds[0] === 'plan' ? 'v3Setup.wayDefPlans' : 'v3Setup.wayDefNoPlan'),
      },
    searches && searchIn,
    num(merged.maxIterations) !== undefined && {
      label: t('v3Setup.wayDefRounds'),
      value: String(merged.maxIterations),
    },
    num(budget.searches) !== undefined && {
      label: t('v3Setup.wayDefSearches'),
      value: String(budget.searches),
    },
    num(budget.chunksPerRead) !== undefined && {
      label: t('v3Setup.wayDefPerRead'),
      value: String(budget.chunksPerRead),
    },
    num(budget.seconds) !== undefined && {
      label: t('v3Setup.wayDefSeconds'),
      value: t('v3Setup.wayDefSecondsValue', { count: num(budget.seconds) ?? 0 }),
    },
    searches &&
      phaseIds.length > 0 && {
        label: t('v3Setup.wayDefCheck'),
        value: yesNo(phaseIds.includes('assess')),
      },
  ];
  return [...rows.filter((r): r is WayDefault => Boolean(r)), ...noAnswer, ...showSources];
};
