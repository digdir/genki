import { Button, Heading, Link, Tag } from '@digdir/designsystemet-react';
import { useEffect, useState, type ReactNode } from 'react';
import { flowOf } from '../../data/service-form';
import { useFlag } from '../../flags';
import { useT, type PlainKey } from '../../i18n';
import { ConfigView } from './config-view';
import { useServiceV3 } from './context';
import { openRecipeSave } from './recipe-save';
import { differencesFrom } from './recommended';
import { recipesHref } from '../catalogue/entries';
import { V3Section } from './layout';
import { EnvironmentsSection } from '../service/EnvironmentsSection';
import { RecommendedSetup, useRecommendation } from './recommended-setup';
import { FlowWay, StrategyWay, useFlow, type LoadedFlow } from './step-composer';
import { flowRefParts, recipeChangeCount } from './step-flow';
import {
  isV3BlockItem,
  v3AdvancedItemOf,
  v3AdvancedItems,
  v3Href,
  type V3AdvancedItem,
  type V3BlockItem,
  type V3MenuItem,
} from './tabs';
import { blockLabel } from '../services/blocks/BlocksPanel';
import './advanced.css';
import { TechniqueAdvanced, useServiceUsesTechnique } from '../techniques/ServiceTechnique';
import { wayName } from './way-name';
import { LanguageTexts } from './setup-instructions';
import { ExamplesEditor, MemoryItem } from './advanced-items';

const itemLabels: Record<Exclude<V3MenuItem, V3BlockItem>, PlainKey> = {
  how: 'v3Advanced.itemHow',
  instructions: 'v3Advanced.itemInstructions',
  tools: 'v3Advanced.itemTools',
  variants: 'v3Advanced.itemVariants',
  memory: 'v3Advanced.itemMemory',
  limits: 'v3Advanced.itemLimits',
  channels: 'v3Advanced.itemChannels',
  environments: 'v3Advanced.itemEnvironments',
  app: 'v3Advanced.itemApp',
  access: 'v3Advanced.itemAccess',
  config: 'v3Advanced.itemConfig',
};

const itemLeads: Partial<Record<Exclude<V3MenuItem, V3BlockItem>, PlainKey>> = {
  instructions: 'v3Advanced.leadInstructions',
  tools: 'v3Advanced.leadTools',
  variants: 'v3Advanced.leadVariants',
  memory: 'v3Advanced.leadMemory',
  limits: 'v3Advanced.leadLimits',
  channels: 'v3Advanced.leadChannels',
  app: 'v3Advanced.leadApp',
  access: 'v3Advanced.leadAccess',
  config: 'v3Advanced.leadConfig',
};

const HowItem = () => {
  const t = useT();
  const techniques = useFlag('techniques');
  const { definition, routeId, edition, readOnly, id } = useServiceV3();
  const recommendation = useRecommendation();
  const rec = recommendation.status === 'ready' ? recommendation.data : undefined;
  const ref = flowOf(definition.spec);
  const stepBased = definition.spec.strategy.id === 'step-flow';
  const [state] = useFlow(stepBased ? ref : undefined);
  const [last, setLast] = useState<LoadedFlow>();
  useEffect(() => {
    if (state.status === 'ready') setLast(state.data);
  }, [state]);
  const loaded =
    state.status === 'ready' ? state.data : state.status === 'loading' ? last : undefined;
  const pinned = flowRefParts(ref);
  const name = stepBased
    ? (loaded?.flow.name ?? (pinned.id || wayName(definition.spec.strategy.id, t)) ?? '')
    : wayName(definition.spec.strategy.id, t);
  const version = stepBased
    ? (loaded?.flow.version ?? pinned.version ?? definition.spec.strategy.version)
    : definition.spec.strategy.version;
  const changes =
    stepBased && loaded
      ? recipeChangeCount(loaded.flow.settings, definition.spec.strategy.config.settings)
      : 0;
  const href = (rest: string) => v3Href(routeId, 'advanced', edition, rest);

  const body: ReactNode = !stepBased ? (
    <StrategyWay />
  ) : !ref ? (
    <p className="v3-adv-note">{t('v3Advanced.flowNone')}</p>
  ) : loaded ? (
    <FlowWay key={loaded.flow.id} loaded={loaded} />
  ) : state.status === 'loading' ? (
    <p className="v3-adv-meta">{t('v3Advanced.loading')}</p>
  ) : (
    <p className="v3-adv-note">{t('v3Advanced.flowMissing', { flow: ref })}</p>
  );

  const wayMatches = rec
    ? differencesFrom(definition, rec).every((d) => d.kind !== 'settings' && d.kind !== 'limits')
    : false;
  return (
    <V3Section
      title={t('v3Advanced.itemHow')}
      size="xs"
      meta={
        <span className="v3-adv-way">
          {t('v3Advanced.wayLine', { name, version })}
          {rec?.recommended && wayMatches ? (
            <Tag data-size="sm" data-color="success">
              {t('v3Setup.markRecommended')}
            </Tag>
          ) : null}
          {changes ? (
            <>
              <span>{t('v3Advanced.recipeChanges', { count: changes })}</span>
              <Link href={href('/config')}>{t('v3Advanced.showChanges')}</Link>
            </>
          ) : null}
        </span>
      }
      action={
        readOnly ? undefined : (
          <>
            {techniques ? (
              <Button asChild variant="tertiary" data-size="sm">
                <a href={recipesHref(id)}>{t('v3Setup.switchWay')}</a>
              </Button>
            ) : null}
            <Button variant="secondary" data-size="sm" onClick={openRecipeSave}>
              {t('v3Advanced.saveRecipe')}
            </Button>
          </>
        )
      }
    >
      {rec && !wayMatches ? <RecommendedSetup rec={rec} /> : null}
      <div className="v3-adv-how">{body}</div>
    </V3Section>
  );
};

export const AdvancedV3 = ({ legacy }: { legacy: (item: V3AdvancedItem) => ReactNode }) => {
  const t = useT();
  const { api, tenant, id, routeId, edition, detail } = useServiceV3();
  const current = v3AdvancedItemOf(detail);
  const lead = isV3BlockItem(current) ? undefined : itemLeads[current];
  const label = (item: V3MenuItem) =>
    isV3BlockItem(item)
      ? t(blockLabel(item))
      : item === 'how' && techniquesOn
        ? t('tech.advancedItem')
        : t(itemLabels[item]);
  const techniquesOn = useServiceUsesTechnique();
  return (
    <div className="v3-adv">
      <nav className="v3-adv-menu" aria-label={t('v3Advanced.menu')}>
        <ul>
          {v3AdvancedItems.map((item) => (
            <li key={item}>
              <a
                href={v3Href(routeId, 'advanced', edition, `/${item}`)}
                aria-current={item === current ? 'page' : undefined}
              >
                {label(item)}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="v3-adv-content">
        {current === 'how' && techniquesOn ? (
          <TechniqueAdvanced />
        ) : current === 'how' ? (
          <HowItem />
        ) : current === 'instructions' ? (
          <V3Section title={label(current)} lead={lead ? t(lead) : undefined}>
            <LanguageTexts />
            <ExamplesEditor />
          </V3Section>
        ) : current === 'memory' ? (
          <V3Section title={label(current)} lead={lead ? t(lead) : undefined}>
            <MemoryItem />
          </V3Section>
        ) : isV3BlockItem(current) ? (
          <V3Section
            title={label(current)}
            lead={t('v3Advanced.leadBlock', { block: label(current) })}
          >
            {legacy(current)}
          </V3Section>
        ) : current === 'environments' ? (
          <div className="v3-adv-environments">
            <EnvironmentsSection api={api} tenant={tenant} serviceId={id} />
          </div>
        ) : current === 'config' ? (
          <ConfigView
            title={
              <Heading level={2} data-size="xs">
                {t(itemLabels[current])}
              </Heading>
            }
            lead={lead ? <p className="v3-adv-lead">{t(lead)}</p> : null}
            editor={legacy('config')}
          />
        ) : (
          <V3Section title={label(current)} lead={lead ? t(lead) : undefined}>
            <div className="v3-adv-legacy">{legacy(current)}</div>
          </V3Section>
        )}
      </div>
    </div>
  );
};
