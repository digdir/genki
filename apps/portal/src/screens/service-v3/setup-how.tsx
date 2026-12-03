import { Button, Card, Link, Radio, Tag, Textarea, Textfield } from '@digdir/designsystemet-react';
import { LayersIcon } from '@navikt/aksel-icons';
import type { UiSchema } from '@genai/schema-forms';
import type { ServiceSpec } from '../../data/service-definition';
import {
  audienceIds,
  flowOf,
  offeredAudiences,
  riskClasses,
  withRisk,
} from '../../data/service-form';
import { strategyEntry, strategyFor } from '../../data/strategies';
import type { StepBlockSchema } from '../../data/step-blocks';
import type { Step } from '../../data/stepflows';
import { useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { useServiceV3 } from './context';
import { useRecipeLine } from './recipe-line';
import { entryHref, recipesHref } from '../catalogue/entries';
import { useCostPerAnswer, useKr } from './money';
import {
  AdvancedLink,
  SetupRow,
  SetupSection,
  TypeTile,
  useOtherEdition,
  type SectionMarker,
} from './setup-parts';
import { flowRefParts } from './step-flow';
import { useFlow } from './step-composer';
import { v3Href } from './tabs';
import { wayName } from './way-name';

const ownKeys = new Set(['instructions', 'languageInstructions', 'examples', 'promptSections']);

export const recipeChanges = (spec: ServiceSpec) => {
  const base = strategyEntry(spec.strategy.id)?.newConfig;
  if (!base) return 0;
  const config = spec.strategy.config;
  return [...new Set([...Object.keys(base), ...Object.keys(config)])].filter(
    (key) => !ownKeys.has(key) && JSON.stringify(base[key]) !== JSON.stringify(config[key]),
  ).length;
};

const NumberEditor = ({
  label,
  value,
  field,
  onChange,
}: {
  label: string;
  value: number | undefined;
  field: UiSchema | undefined;
  onChange: (value: number | undefined) => void;
}) => (
  <Textfield
    label={label}
    type="number"
    className="v3-setup-number"
    value={value ?? ''}
    {...(field?.minimum !== undefined ? { min: field.minimum } : {})}
    {...(field?.maximum !== undefined ? { max: field.maximum } : {})}
    onChange={(e) => {
      const next = e.target.value === '' ? undefined : Number(e.target.value);
      if (next === undefined || Number.isInteger(next)) onChange(next);
    }}
  />
);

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

const useStepBlocks = (wanted: boolean) => {
  const { api, tenant } = useServiceV3();
  const [state] = useAsync(
    async (signal) =>
      wanted ? ((await api.listStepBlocks(tenant, signal).catch(() => [])) ?? []) : [],
    [api, tenant, wanted],
  );
  return state.status === 'ready' && Array.isArray(state.data) ? state.data : [];
};

const WayCard = ({
  name,
  recommended,
  phases,
  changeLine,
  inUseName,
}: {
  name: string;
  recommended: boolean;
  phases: string[];
  changeLine: string | undefined;
  inUseName: string | undefined;
}) => {
  const t = useT();
  const other = useOtherEdition();
  const kroner = useKr();
  const { id, definition, isNew, readOnly } = useServiceV3();
  const cost = useCostPerAnswer();
  const s = definition.spec;
  const recipe = s.strategy.id === 'step-flow' ? flowRefParts(flowOf(s)).id : '';
  const service = isNew ? undefined : id;
  const facts = [
    cost
      ? cost.measured
        ? t('v3Setup.wayCostMeasured', { cost: kroner(cost.perAnswer) })
        : t('v3Setup.costFromList', { cost: kroner(cost.perAnswer) })
      : '',
    changeLine ?? '',
    other.shown && inUseName && inUseName !== name ? other.text(inUseName) : '',
  ].filter(Boolean);
  return (
    <Card data-color="neutral" className="v3-setup-card">
      <div className="v3-setup-model v3-setup-way">
        <TypeTile icon={LayersIcon} />
        <div className="v3-setup-model-text">
          <span className="v3-setup-way-title">
            <span className="v3-setup-model-title">{name}</span>
            {recommended ? (
              <Tag data-size="sm" data-color="success" className="v3-setup-way-tag">
                {t('v3Setup.markRecommended')}
              </Tag>
            ) : null}
          </span>
          {phases.length ? <span className="v3-setup-way-phases">{phases.join(' · ')}</span> : null}
          {facts.length ? (
            <span className="v3-setup-model-facts">
              {facts.map((fact) => (
                <span key={fact}>{fact}</span>
              ))}
            </span>
          ) : null}
        </div>
        <span className="v3-setup-way-actions">
          {readOnly || !service ? null : (
            <Button asChild variant="secondary" data-size="sm">
              <a href={recipesHref(service)}>{t('v3Setup.switchWay')}</a>
            </Button>
          )}
          <Link href={recipe ? entryHref({ kind: 'recipe', id: recipe }, service) : recipesHref()}>
            {t('v3Setup.openInCatalogue')}
          </Link>
        </span>
      </div>
    </Card>
  );
};

export const HowSection = ({
  schema,
  marker,
  classic = false,
  recommended = false,
}: {
  schema: UiSchema | undefined;
  marker?: SectionMarker | undefined;
  classic?: boolean;
  recommended?: boolean;
}) => {
  const t = useT();
  const { definition, inUse, patch, routeId, edition, readOnly } = useServiceV3();
  const locale = t.locale === 'en' ? 'en' : 'nb';
  const s = definition.spec;
  const strategy = strategyFor(s.strategy.id, t);
  const recipe = useRecipeLine(s);
  const inUseRecipe = useRecipeLine(inUse?.spec ?? s);
  const wayOf = (spec: ServiceSpec, line: ReturnType<typeof useRecipeLine>) =>
    line?.name ?? (spec.strategy.id ? wayName(spec.strategy.id, t) : t('v3Setup.notSet'));
  const [flow] = useFlow(classic ? undefined : flowOf(s) || undefined);
  const flowSteps = flow.status === 'ready' ? (flow.data?.flow.steps ?? []) : [];
  const blocks = useStepBlocks(flowSteps.length > 0);
  const changedNames =
    flow.status === 'ready' && flow.data
      ? changedSettingNames(flow.data.flow.settings, s.strategy.config.settings, locale)
      : [];
  const changeLine = classic
    ? (recipe ? recipe.changes : recipeChanges(s))
      ? t('v3Setup.recipeChanges', { count: recipe ? recipe.changes : recipeChanges(s) })
      : undefined
    : changedNames.length
      ? t('v3Setup.recipeChangedList', { names: changedNames.join(', ') })
      : undefined;
  const props = schema?.properties ?? {};
  const numberOf = (key: string) => {
    const v = s.strategy.config[key];
    return typeof v === 'number' ? v : undefined;
  };
  const setConfig = (key: string, value: number | undefined) =>
    patch((cur) => {
      const rest = Object.fromEntries(
        Object.entries(cur.spec.strategy.config).filter(([k]) => k !== key),
      );
      return {
        strategy: {
          ...cur.spec.strategy,
          config: value === undefined ? rest : { ...rest, [key]: value },
        },
      };
    });
  const depth = numberOf('maxIterations');
  const length = numberOf('synthesisMaxTokens');
  const pipeline = strategy?.pipeline ?? [];
  const stepNames = pipeline.length
    ? pipeline.map(([title]) => title)
    : classic
      ? []
      : flowSteps.map((step) => stepName(step, blocks, locale));
  const stepsLink = (
    <AdvancedLink
      href={v3Href(routeId, 'advanced', edition, '/how')}
      label={t('v3Setup.stepsEdit')}
    />
  );
  const depthText = (spec: ServiceSpec) => {
    const v = spec.strategy.config.maxIterations;
    return typeof v === 'number'
      ? t('v3Setup.depthValue', { count: v })
      : t('v3Setup.lengthDefault');
  };
  const phases = pipeline.length > 0;
  const depthRow = props.maxIterations ? (
    <SetupRow
      rowKey="depth"
      label={t('v3Setup.depthRow')}
      value={depthText(s)}
      inUseValue={inUse ? depthText(inUse.spec) : undefined}
      editor={
        <NumberEditor
          label={t('v3Setup.depthLabel')}
          value={depth}
          field={props.maxIterations}
          onChange={(v) => setConfig('maxIterations', v)}
        />
      }
    />
  ) : null;
  if (!classic) {
    const cardMarks = recommended && marker?.matches;
    return (
      <SetupSection
        id="omrade-how"
        title={t('v3Setup.howTitle')}
        lead={t('v3Setup.howLead')}
        question={t('v3Setup.howAsk')}
        marker={cardMarks ? undefined : marker}
      >
        <WayCard
          name={wayOf(s, recipe)}
          recommended={recommended}
          phases={stepNames}
          changeLine={changeLine}
          inUseName={inUse ? wayOf(inUse.spec, inUseRecipe) : undefined}
        />
        {depthRow ? <div className="v3-setup-rows">{depthRow}</div> : null}
      </SetupSection>
    );
  }
  return (
    <SetupSection
      id="omrade-how"
      title={t('v3Setup.howTitle')}
      lead={t('v3Setup.howLead')}
      question={t('v3Setup.howAsk')}
      marker={marker}
    >
      <div className="v3-setup-rows">
        <SetupRow
          rowKey="recipe"
          {...(classic ? { icon: LayersIcon } : {})}
          label={t(recipe || classic ? 'v3Setup.recipeRow' : 'v3Setup.wayRow')}
          value={
            classic ? (recipe?.name ?? strategy?.name ?? t('v3Setup.notSet')) : wayOf(s, recipe)
          }
          meta={changeLine}
          inUseValue={inUse && !classic ? wayOf(inUse.spec, inUseRecipe) : undefined}
          {...(classic ? {} : { action: stepsLink })}
        />
        {depthRow}
        {classic && props.synthesisMaxTokens ? (
          <SetupRow
            rowKey="length"
            label={t('v3Setup.lengthRow')}
            value={
              length === undefined
                ? t('v3Setup.lengthDefault')
                : t('v3Setup.lengthValue', { count: length })
            }
            editor={
              <NumberEditor
                label={t('v3Setup.lengthLabel')}
                value={length}
                field={props.synthesisMaxTokens}
                onChange={(v) => setConfig('synthesisMaxTokens', v)}
              />
            }
          />
        ) : null}
        {stepNames.length ? (
          <SetupRow
            rowKey="steps"
            label={t(phases ? 'v3Setup.phasesRow' : 'v3Setup.stepsRow')}
            value={t(phases ? 'v3Setup.phasesCount' : 'v3Setup.stepsCount', {
              count: stepNames.length,
            })}
            meta={stepNames.join(', ')}
            {...(classic ? { action: stepsLink } : {})}
          />
        ) : classic && !readOnly ? (
          <SetupRow rowKey="steps" label={t('v3Setup.expertRow')} action={stepsLink} />
        ) : null}
      </div>
    </SetupSection>
  );
};

const audienceKeys: Record<string, PlainKey> = {
  employees: 'setup.audienceEmployees',
  agencies: 'setup.audienceAgencies',
  public: 'setup.audiencePublic',
};

const riskKeys: Record<string, [PlainKey, PlainKey]> = {
  minimal: ['setup.riskMinimal', 'setup.riskMinimalDesc'],
  limited: ['setup.riskLimited', 'setup.riskLimitedDesc'],
  high: ['setup.riskHigh', 'setup.riskHighDesc'],
};

export const AboutSection = () => {
  const t = useT();
  const { definition, inUse, patch, rename } = useServiceV3();
  const s = definition.spec;
  const audience = (s.audience ?? []) as string[];
  const audienceText = (spec: ServiceSpec) =>
    ((spec.audience ?? []) as string[])
      .map((id) => (audienceKeys[id] ? t(audienceKeys[id]) : id))
      .join(', ') || t('v3Setup.notSet');
  const riskText = (spec: ServiceSpec) => {
    const found = spec.riskClass ? riskKeys[spec.riskClass] : undefined;
    return found ? t(found[0]) : t('v3Setup.notSet');
  };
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
        <SetupRow
          rowKey="purpose"
          label={t('v3Setup.purposeRow')}
          value={s.purpose || t('v3Setup.notSet')}
          inUseValue={inUse ? inUse.spec.purpose || t('v3Setup.notSet') : undefined}
          editor={
            <Textarea
              aria-label={t('v3Setup.purposeRow')}
              rows={3}
              value={s.purpose}
              onChange={(e) => patch({ purpose: e.target.value })}
            />
          }
        />
        <SetupRow
          rowKey="audience"
          label={t('v3Setup.audienceRow')}
          value={audienceText(s)}
          inUseValue={inUse ? audienceText(inUse.spec) : undefined}
          editor={
            <fieldset className="plain-fieldset">
              <legend className="visually-hidden">{t('v3Setup.audienceRow')}</legend>
              {audienceIds
                .filter((id) => offeredAudiences.has(id))
                .map((id) => (
                  <Radio
                    key={id}
                    name="v3-audience"
                    label={t(audienceKeys[id] ?? 'v3Setup.notSet')}
                    checked={audience.includes(id)}
                    onChange={() => patch({ audience: [id as 'employees'] })}
                  />
                ))}
            </fieldset>
          }
        />
        <SetupRow
          rowKey="risk"
          id="omrade-risk"
          label={t('v3Setup.riskRow')}
          value={riskText(s)}
          inUseValue={inUse ? riskText(inUse.spec) : undefined}
          editor={
            <fieldset className="plain-fieldset">
              <legend className="visually-hidden">{t('v3Setup.riskRow')}</legend>
              {riskClasses.map((id) => (
                <Radio
                  key={id}
                  name="v3-risk"
                  label={t(riskKeys[id]?.[0] ?? 'v3Setup.notSet')}
                  description={t(riskKeys[id]?.[1] ?? 'v3Setup.notSet')}
                  checked={s.riskClass === id}
                  onChange={() => patch(withRisk(id))}
                />
              ))}
            </fieldset>
          }
        />
      </div>
    </SetupSection>
  );
};

export const NeighbourRows = () => {
  const t = useT();
  const { routeId, edition } = useServiceV3();
  return (
    <nav className="v3-setup-jump" aria-label={t('v3Setup.sideElsewhere')}>
      <span className="v3-setup-jump-title">{t('v3Setup.sideElsewhere')}</span>
      <ul>
        {(
          [
            ['v3Setup.lookRow', 'v3Setup.lookLink', v3Href(routeId, 'interface', edition)],
            ['v3Setup.techRow', 'v3Setup.techLink', v3Href(routeId, 'advanced', edition)],
          ] as const
        ).map(([label, link, href]) => (
          <li key={label} className="v3-setup-neighbour">
            <a href={href}>{t(link)}</a>
            <span className="v3-setup-neighbour-meta">{t(label)}</span>
          </li>
        ))}
      </ul>
    </nav>
  );
};
