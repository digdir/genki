import type { ReactNode } from 'react';
import { Button, Field, Label, Link, Select, Tag, Textfield } from '@digdir/designsystemet-react';
import { LayersIcon, MagnifyingGlassIcon } from '@navikt/aksel-icons';
import type { UiSchema } from '@genai/schema-forms';
import type { ServiceSpec } from '../../data/service-definition';
import { flowOf } from '../../data/service-form';
import { strategyFor } from '../../data/strategies';
import type { StepBlockSchema } from '../../data/step-blocks';
import type { Step } from '../../data/stepflows';
import { useFlag } from '../../flags';
import { useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { useServiceV3 } from './context';
import {
  TechniqueBindAction,
  TechniqueHowCard,
  useServiceUsesTechnique,
} from '../techniques/ServiceTechnique';
import { useRecipeLine } from './recipe-line';
import { entryHref, recipesHref } from '../catalogue/entries';
import { useCostPerAnswer, useKr } from './money';
import {
  SettingButton,
  SettingCard,
  SetupRow,
  SetupSection,
  useOpenRow,
  useOtherEdition,
  type SectionMarker,
} from './setup-parts';
import { IoChips, useOutputWord } from './setup-io';
import { flowRefParts } from './step-flow';
import { useFlow } from './step-composer';
import { v3Href } from './tabs';
import { wayName } from './way-name';
import { wayDefaults, type WayDefault } from './way-defaults';

type Raw = Record<string, unknown>;

const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

export const changedSettingNames = (
  schema: unknown,
  values: unknown,
  locale: 'nb' | 'en',
): string[] => {
  if (!isRaw(values)) return [];
  const properties = isRaw(schema) && isRaw(schema.properties) ? schema.properties : {};
  const required = isRaw(schema) && Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(values).flatMap(([key, value]) => {
    const property = properties[key];
    const field = isRaw(property) ? property : {};
    if (field.default === undefined && required.includes(key)) return [];
    if (JSON.stringify(value) === JSON.stringify(field.default)) return [];
    const label = isRaw(field['x-label']) ? field['x-label'][locale] : undefined;
    return [
      typeof label === 'string' ? label : typeof field.title === 'string' ? field.title : key,
    ];
  });
};

export const stepName = (step: Step, blocks: StepBlockSchema[], locale: 'nb' | 'en') => {
  if (step.label && step.label !== step.id) return step.label;
  const name = step.kind === 'block' ? step.block.split('@')[0] : undefined;
  const block = name ? blocks.find((b) => b.name === name) : undefined;
  return block?.title[locale] || step.label || step.id;
};

export const useStepBlocks = (wanted: boolean) => {
  const { api, tenant } = useServiceV3();
  const [state] = useAsync(
    async (signal) =>
      wanted ? ((await api.listStepBlocks(tenant, signal).catch(() => [])) ?? []) : [],
    [api, tenant, wanted],
  );
  return state.status === 'ready' && Array.isArray(state.data) ? state.data : [];
};

const wayExplainKeys: Record<string, PlainKey> = {
  'agent-loop': 'v3Setup.wayExplainAgent',
  'rag-single-shot': 'v3Setup.wayExplainSearch',
  'single-call': 'v3Setup.wayExplainSingle',
  'step-flow': 'v3Setup.wayExplainFlow',
};

const WayCard = ({
  name,
  recommended,
  phases,
  changeLine,
  inUseName,
  defaults,
}: {
  name: string;
  recommended: boolean;
  phases: string[];
  changeLine: string | undefined;
  inUseName: string | undefined;
  defaults: WayDefault[];
}) => {
  const t = useT();
  const other = useOtherEdition();
  const kroner = useKr();
  const { id, routeId, definition, edition, readOnly } = useServiceV3();
  const techniques = useFlag('techniques');
  const cost = useCostPerAnswer();
  const outputWord = useOutputWord();
  const s = definition.spec;
  const recipe = s.strategy.id === 'step-flow' ? flowRefParts(flowOf(s)).id : '';
  const explainKey = wayExplainKeys[s.strategy.id];
  const explain = explainKey ? t(explainKey) : (strategyFor(s.strategy.id, t)?.description ?? '');
  const facts = [
    cost
      ? cost.measured
        ? t('v3Setup.wayCostMeasured', { cost: kroner(cost.perAnswer) })
        : t('v3Setup.costFromList', { cost: kroner(cost.perAnswer) })
      : '',
    other.shown && inUseName && inUseName !== name ? other.text(inUseName) : '',
  ].filter(Boolean);
  const details = [
    ...(phases.length ? [{ label: t('v3Setup.detailSteps'), value: phases.join(' → ') }] : []),
    {
      label: t('v3Setup.detailStrategy'),
      value: <code>{s.strategy.id || t('v3Setup.notSet')}</code>,
    },
    ...(recipe ? [{ label: t('v3Setup.recipeRow'), value: <code>{recipe}</code> }] : []),
    ...(changeLine ? [{ label: t('v3Setup.detailChanges'), value: changeLine }] : []),
  ];
  return (
    <SettingCard
      icon={LayersIcon}
      title={name}
      tag={
        recommended ? (
          <Tag data-size="sm" data-color="success" className="v3-setup-way-tag">
            {t('v3Setup.markRecommended')}
          </Tag>
        ) : null
      }
      explain={explain}
      facts={facts}
      io={<IoChips input={t('tech.trigger_question')} output={outputWord(s)} />}
      summary={{ title: t('v3Setup.wayDefaultsTitle'), rows: defaults }}
      details={details}
      detailsLink={
        <span className="v3-setting-links">
          <Link href={recipe ? entryHref({ kind: 'recipe', id: recipe }, id) : recipesHref()}>
            {t('v3Setup.openInCatalogue')}
          </Link>
          {readOnly ? null : (
            <Link href={v3Href(routeId, 'advanced', edition, '/how')}>
              {t('v3Setup.stepsEdit')}
            </Link>
          )}
        </span>
      }
      action={
        techniques ? (
          <TechniqueBindAction
            inline
            fallback={
              <Button asChild variant="secondary" data-size="sm">
                <a href={recipesHref(id)}>{t('v3Setup.switchWay')}</a>
              </Button>
            }
          />
        ) : undefined
      }
    />
  );
};

const DepthSection = ({ field }: { field: UiSchema }) => {
  const t = useT();
  const { definition, inUse, patch, isNew } = useServiceV3();
  const { isOpen, toggle } = useOpenRow('depth');
  const other = useOtherEdition();
  const valueOf = (spec: ServiceSpec) => {
    const v = spec.strategy.config.maxIterations;
    return typeof v === 'number' ? v : undefined;
  };
  const textOf = (spec: ServiceSpec) => {
    const v = valueOf(spec);
    return v === undefined ? t('v3Setup.lengthDefault') : t('v3Setup.depthValue', { count: v });
  };
  const value = valueOf(definition.spec);
  const set = (next: number | undefined) =>
    patch((cur) => {
      const rest = Object.fromEntries(
        Object.entries(cur.spec.strategy.config).filter(([k]) => k !== 'maxIterations'),
      );
      return {
        strategy: {
          ...cur.spec.strategy,
          config: next === undefined ? rest : { ...rest, maxIterations: next },
        },
      };
    });
  const editor = <DepthSelect field={field} value={value} onChange={set} />;
  const inUseText = inUse ? textOf(inUse.spec) : undefined;
  const range =
    field.minimum !== undefined && field.maximum !== undefined
      ? t('v3Setup.detailRangeValue', { min: field.minimum, max: field.maximum })
      : undefined;
  return (
    <SetupSection id="omrade-depth" title={t('v3Setup.depthRow')} question={t('v3Setup.depthAsk')}>
      {isNew ? (
        editor
      ) : (
        <SettingCard
          icon={MagnifyingGlassIcon}
          title={textOf(definition.spec)}
          explain={t('v3Setup.depthExplain')}
          facts={
            other.shown && inUseText && inUseText !== textOf(definition.spec)
              ? [other.text(inUseText)]
              : []
          }
          details={[
            {
              label: t('v3Setup.detailSetting'),
              value: <code>maxIterations: {value ?? t('v3Setup.notSet')}</code>,
            },
            ...(range ? [{ label: t('v3Setup.detailRange'), value: range }] : []),
            ...(typeof field.default === 'number'
              ? [{ label: t('v3Setup.detailDefault'), value: String(field.default) }]
              : []),
          ]}
          action={<SettingButton label={t('v3Setup.edit')} open={isOpen} onClick={toggle} />}
          editor={isOpen ? editor : null}
        />
      )}
    </SetupSection>
  );
};

const depthChoices = [2, 4, 8, 12, 20];

const DepthSelect = ({
  field,
  value,
  onChange,
}: {
  field: UiSchema;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) => {
  const t = useT();
  const min = typeof field.minimum === 'number' ? field.minimum : 1;
  const max = typeof field.maximum === 'number' ? field.maximum : 20;
  const choices = [...new Set([...depthChoices, ...(value !== undefined ? [value] : [])])]
    .filter((n) => n >= min && n <= max)
    .sort((a, b) => a - b);
  return (
    <Field>
      <Label>{t('v3Setup.depthLabel')}</Label>
      <Field.Description>{t('v3Setup.depthExplain')}</Field.Description>
      <Select
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        className="v3-setup-number"
      >
        <Select.Option value="">{t('v3Setup.lengthDefault')}</Select.Option>
        {choices.map((n) => (
          <Select.Option key={n} value={String(n)}>
            {t('v3Setup.depthValue', { count: n })}
          </Select.Option>
        ))}
      </Select>
    </Field>
  );
};

export const HowSection = ({
  schema,
  marker,
  recommended = false,
}: {
  schema: UiSchema | undefined;
  marker?: SectionMarker | undefined;
  recommended?: boolean;
}) => {
  const t = useT();
  const { definition, inUse, datasets } = useServiceV3();
  const locale = t.locale === 'en' ? 'en' : 'nb';
  const techniquesOn = useServiceUsesTechnique();
  const s = definition.spec;
  const strategy = strategyFor(s.strategy.id, t);
  const recipe = useRecipeLine(s);
  const inUseRecipe = useRecipeLine(inUse?.spec ?? s);
  const wayOf = (spec: ServiceSpec, line: ReturnType<typeof useRecipeLine>) =>
    line?.name ?? (spec.strategy.id ? wayName(spec.strategy.id, t) : t('v3Setup.notSet'));
  const [flow] = useFlow(flowOf(s) || undefined);
  const flowSteps = flow.status === 'ready' ? (flow.data?.flow.steps ?? []) : [];
  const blocks = useStepBlocks(flowSteps.length > 0);
  const changedNames =
    flow.status === 'ready' && flow.data
      ? changedSettingNames(flow.data.flow.settings, s.strategy.config.settings, locale)
      : [];
  const changeLine = changedNames.length
    ? t('v3Setup.recipeChangedList', { names: changedNames.join(', ') })
    : undefined;
  const defaults = wayDefaults({
    spec: s,
    t,
    steps: flowSteps,
    flowSettings: flow.status === 'ready' ? flow.data?.flow.settings : undefined,
    blocks,
    datasetNames: new Map((datasets ?? []).map((d) => [d.id, d.name])),
  });
  const props = schema?.properties ?? {};
  const pipeline = strategy?.pipeline ?? [];
  const stepNames = pipeline.length
    ? pipeline.map(([title]) => title)
    : flowSteps.map((step) => stepName(step, blocks, locale));
  if (techniquesOn) return <TechniqueHow />;
  const cardMarks = recommended && marker?.matches;
  return (
    <>
      <SetupSection
        id="omrade-how"
        title={t('v3Setup.howTitle')}
        question={t('v3Setup.howAsk')}
        marker={cardMarks ? undefined : marker}
      >
        <WayCard
          name={wayOf(s, recipe)}
          recommended={recommended}
          phases={stepNames}
          changeLine={changeLine}
          inUseName={inUse ? wayOf(inUse.spec, inUseRecipe) : undefined}
          defaults={defaults}
        />
      </SetupSection>
      {props.maxIterations ? <DepthSection field={props.maxIterations} /> : null}
    </>
  );
};

export const AboutSection = ({ extra }: { extra?: ReactNode }) => {
  const t = useT();
  const { definition, inUse, rename, isNew } = useServiceV3();
  if (isNew)
    return (
      <SetupSection id="omrade-purpose" title={t('v3Setup.aboutTitle')}>
        <div className="v3-setup-form">
          <Textfield
            label={t('v3Setup.nameRow')}
            value={definition.metadata.name ?? ''}
            onChange={(e) => rename(e.target.value)}
          />
          {extra}
        </div>
      </SetupSection>
    );
  return (
    <SetupSection id="omrade-purpose" title={t('v3Setup.aboutTitle')} lead={t('v3Setup.aboutLead')}>
      <div className="v3-setup-rows">
        <SetupRow
          rowKey="name"
          label={t('v3Setup.nameRow')}
          value={definition.metadata.name || definition.metadata.id}
          inUseValue={inUse ? inUse.metadata.name || inUse.metadata.id : undefined}
          editor={
            <Textfield
              label={t('v3Setup.nameRow')}
              value={definition.metadata.name ?? ''}
              onChange={(e) => rename(e.target.value)}
            />
          }
        />
        {extra}
      </div>
    </SetupSection>
  );
};

const TechniqueHow = () => {
  const t = useT();
  return (
    <SetupSection id="omrade-how" title={t('v3Setup.howTitle')}>
      <TechniqueHowCard />
    </SetupSection>
  );
};
