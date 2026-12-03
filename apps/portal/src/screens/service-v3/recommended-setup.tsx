import { Button, Card, Heading, Paragraph } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { CheckmarkCircleIcon, PencilIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useMemo, useRef } from 'react';
import type { Recipe } from '../../api/recipes';
import { Icon } from '../../components/Icon';
import { asServiceDefinition } from '../../data/service-definition';
import { flowOf } from '../../data/service-form';
import { useAsync, type AsyncState } from '../../hooks';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import {
  differencesFrom,
  fillFromRecipe,
  recommendationFor,
  resetTo,
  resetWay,
  type Difference,
  type Recommendation,
} from './recommended';
import { useModelName } from './setup-models';
import { flowRefParts } from './step-flow';
import './recommended-setup.css';
import { wayName } from './way-name';

export const useRecommendationSources = () => {
  const { api, tenant, live } = useServiceV3();
  const [state] = useAsync(
    async (signal) => {
      if (!live) return undefined;
      const [template, recipes] = await Promise.all([
        api.definitionTemplate(tenant, 'Service', signal),
        api.recipes.list(tenant, signal),
      ]);
      return { template: asServiceDefinition(template), recipes };
    },
    [api, tenant, live],
  );
  return state;
};

type Sources = ReturnType<typeof useRecommendationSources>;

export const useFillFromRecipe = (state: Sources) => {
  const { patch, readOnly, isNew } = useServiceV3();
  const { locale } = useLocale();
  const done = useRef(false);
  useEffect(() => {
    const [path = '', query = ''] = window.location.hash.split('?');
    const params = new URLSearchParams(query);
    const wanted = params.get('from-recipe');
    const applies = isNew && !readOnly;
    if (!wanted || done.current || (applies && state.status === 'loading')) return;
    done.current = true;
    const data = applies && state.status === 'ready' ? state.data : undefined;
    const recipe = data?.recipes.find((r) => r.id === wanted);
    if (data && recipe)
      patch(fillFromRecipe(recipe, data.template, recipe.summary[locale] || recipe.summary.nb));
    params.delete('from-recipe');
    const rest = params.toString();
    window.location.replace(`${path}${rest ? `?${rest}` : ''}`);
  }, [state, patch, readOnly, isNew, locale]);
};

export const useRecommendationFrom = (state: Sources): AsyncState<Recommendation | undefined> => {
  const { definition } = useServiceV3();
  return useMemo(
    () =>
      state.status === 'ready'
        ? {
            status: 'ready',
            data: state.data
              ? recommendationFor(definition, state.data.template, state.data.recipes)
              : undefined,
          }
        : state,
    [state, definition],
  );
};

export const useRecommendation = () => useRecommendationFrom(useRecommendationSources());

const recipeTitle = (recipe: Recipe | undefined, locale: 'nb' | 'en') =>
  recipe ? recipe.title[locale] || recipe.title.nb : '';

export const RecommendedSetup = ({
  rec,
  open,
  onToggle,
  onSwitchModel,
  wayOnly,
}: {
  rec: Recommendation;
  wayOnly?: boolean;
  open?: boolean;
  onToggle?: () => void;
  onSwitchModel?: () => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const { definition, patch, readOnly } = useServiceV3();
  const headingId = useId();
  const differences = differencesFrom(definition, rec).filter(
    (d) => !wayOnly || d.kind === 'settings' || d.kind === 'limits',
  );
  const listed = differences.filter((d) => d.kind !== 'model');
  const modelDiff = differences.find((d) => d.kind === 'model');
  const matches = differences.length === 0;
  const modelName = useModelName();
  const s = definition.spec;
  const name = rec.recipe
    ? recipeTitle(rec.recipe, locale)
    : s.strategy.id === 'step-flow'
      ? flowRefParts(flowOf(s)).id || t('v3Setup.notSet')
      : wayName(s.strategy.id, t);
  const title = rec.recommended
    ? t(matches ? 'v3Setup.recTitle' : 'v3Setup.recChangedTitle')
    : rec.recipe
      ? t(matches ? 'v3Setup.recipeTitle' : 'v3Setup.recipeChangedTitle', { name })
      : t(matches ? 'v3Setup.wayTitle' : 'v3Setup.wayChangedTitle', { name });
  const line = (d: Difference) => {
    switch (d.kind) {
      case 'model':
        return '';
      case 'settings':
        return t('v3Setup.recDiffSettings', { count: d.count });
      case 'sources':
        return rec.recipe && !rec.recommended
          ? t(d.current ? 'v3Setup.recipeDiffSourcesOn' : 'v3Setup.recipeDiffSourcesOff')
          : t(d.current ? 'v3Setup.recDiffSourcesOn' : 'v3Setup.recDiffSourcesOff');
      case 'limits':
        return t('v3Setup.recDiffLimits', { count: d.count });
    }
  };
  const current = s.model.primary;
  return (
    <Card data-color="neutral" className="v3-rec" asChild>
      <section aria-labelledby={headingId}>
        <span className="v3-tile" aria-hidden="true">
          <Icon icon={matches ? CheckmarkCircleIcon : PencilIcon} size={18} />
        </span>
        <div className="v3-rec-text">
          <Heading level={2} data-size="xs" id={headingId}>
            {title}
          </Heading>
          {rec.recommended && rec.recipe && matches ? (
            <Paragraph data-size="sm">{name}</Paragraph>
          ) : null}
          {listed.length ? (
            <ul className="v3-rec-diffs">
              {listed.map((d) => (
                <li key={d.kind}>{line(d)}</li>
              ))}
            </ul>
          ) : null}
          {wayOnly ? null : (
            <div className="v3-rec-model">
              <Paragraph data-size="sm">
                {modelDiff
                  ? t('v3Setup.recModelChanged', {
                      model: modelName(current),
                      recommended: modelName(modelDiff.recommended),
                    })
                  : t('v3Setup.recModel', { model: modelName(current) })}
              </Paragraph>
              {onSwitchModel && !readOnly ? (
                <Button variant="tertiary" data-size="sm" onClick={onSwitchModel}>
                  {t('v3Setup.switchModel')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
        <div className="v3-rec-actions">
          {matches || readOnly ? null : (
            <Button
              variant="secondary"
              data-size="sm"
              onClick={() => patch(wayOnly ? resetWay(rec) : resetTo(rec))}
            >
              {rec.recommended
                ? t('v3Setup.recReset')
                : rec.recipe
                  ? t('v3Setup.recipeReset')
                  : t('v3Setup.wayReset')}
            </Button>
          )}
          {onToggle ? (
            <Button variant="tertiary" data-size="sm" aria-expanded={!!open} onClick={onToggle}>
              {open ? t('v3Setup.recHideAll') : t('v3Setup.recShowAll')}
            </Button>
          ) : null}
        </div>
      </section>
    </Card>
  );
};
