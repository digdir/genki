import { defaultsOf } from '@genai/schema-forms';
import type { Recipe } from '../../api/recipes';
import { flowOf, guardOn, withGuard, withModel } from '../../data/service-form';
import { keepOwnInstructions } from '../../data/service-languages';
import type {
  ServiceDefinition,
  SpecEdit,
  SpecPatch,
  StrategyRef,
} from '../../data/service-definition';
import { modelKey } from './setup-models';
import { citesSources, flowRefParts } from './step-flow';

export interface Recommendation {
  recipe: Recipe | undefined;
  recommended: boolean;
  model: { primary: string; residency?: string | undefined };
  requireSources: boolean;
}

export type Difference =
  | { kind: 'model'; current: string; recommended: string }
  | { kind: 'settings'; count: number }
  | { kind: 'sources'; current: boolean; recommended: boolean }
  | { kind: 'limits'; count: number };

const requiredWithoutDefault = (recipe: Recipe) => {
  const defaults = defaultsOf(recipe.settings) as Record<string, unknown>;
  return (recipe.settings.required ?? []).filter((key) => defaults[key] === undefined);
};

export const startsWithoutChoices = (recipe: Recipe) => requiredWithoutDefault(recipe).length === 0;

/**
 * The technique a new service starts on. One with a required setting and no default is never
 * picked: it cannot publish until someone makes that choice, so the service starts on the
 * template's own strategy instead.
 */
export const firstReadyRecipe = (recipes: Recipe[]): Recipe | undefined =>
  recipes.find((r) => r.origin === 'shared' && startsWithoutChoices(r)) ??
  recipes.find(startsWithoutChoices);

export const recipeStrategy = (recipe: Recipe): StrategyRef => ({
  id: 'step-flow',
  version: 1,
  config: { flow: recipe.ref, settings: defaultsOf(recipe.settings) },
});

export const recipeStart =
  (recipe: Recipe): SpecEdit =>
  (d) => ({
    strategy: keepOwnInstructions(d.spec, recipeStrategy(recipe)),
    ...(citesSources(recipe.steps)
      ? { guardrails: { ...d.spec.guardrails, 'require-sources': true } }
      : {}),
  });

export const recommendationFor = (
  definition: ServiceDefinition,
  template: ServiceDefinition,
  recipes: Recipe[],
): Recommendation | undefined => {
  const s = definition.spec;
  const own = s.strategy.id === 'step-flow' ? flowRefParts(flowOf(s)).id : '';
  const recipe = own ? recipes.find((r) => r.id === own) : undefined;
  return {
    recipe,
    recommended: recipe
      ? recipe.id === firstReadyRecipe(recipes)?.id
      : s.strategy.id === template.spec.strategy.id,
    model: { primary: template.spec.model.primary, residency: template.spec.model.residency },
    requireSources: recipe ? citesSources(recipe.steps) : (s.knowledge?.datasets?.length ?? 0) > 0,
  };
};

const changedSettings = (recipe: Recipe, values: unknown) => {
  const defaults = defaultsOf(recipe.settings) as Record<string, unknown>;
  const own = new Set(requiredWithoutDefault(recipe));
  const current = values && typeof values === 'object' ? (values as Record<string, unknown>) : {};
  return [...new Set([...Object.keys(defaults), ...Object.keys(current)])].filter(
    (key) => !own.has(key) && JSON.stringify(current[key]) !== JSON.stringify(defaults[key]),
  ).length;
};

export const differencesFrom = (
  definition: ServiceDefinition,
  rec: Recommendation,
): Difference[] => {
  const s = definition.spec;
  const out: Difference[] = [];
  if (rec.recommended && modelKey(s.model.primary) !== modelKey(rec.model.primary))
    out.push({ kind: 'model', current: s.model.primary, recommended: rec.model.primary });
  if (rec.recipe) {
    const count = changedSettings(rec.recipe, s.strategy.config.settings);
    if (count) out.push({ kind: 'settings', count });
  }
  const claims = guardOn(s, 'require-sources');
  if (s.output.kind !== 'fields' && claims !== rec.requireSources)
    out.push({ kind: 'sources', current: claims, recommended: rec.requireSources });
  const limits = Object.keys(s.settings ?? {}).length;
  if (limits) out.push({ kind: 'limits', count: limits });
  return out;
};

export const resetTo =
  (rec: Recommendation): SpecEdit =>
  (d): SpecPatch => {
    const s = d.spec;
    const recipe = rec.recipe;
    return {
      ...(rec.recommended ? withModel(s, rec.model.primary) : {}),
      ...(recipe ? { strategy: recipeDefaultsKeepingChoices(recipe, s.strategy) } : {}),
      ...(s.output.kind === 'fields' ? {} : withGuard(s, 'require-sources', rec.requireSources)),
      settings: undefined,
    };
  };

export const resetWay =
  (rec: Recommendation): SpecEdit =>
  (d): SpecPatch => ({
    ...(rec.recipe ? { strategy: recipeDefaultsKeepingChoices(rec.recipe, d.spec.strategy) } : {}),
    settings: undefined,
  });

const recipeDefaultsKeepingChoices = (recipe: Recipe, strategy: StrategyRef): StrategyRef => {
  const settings = (strategy.config.settings ?? {}) as Record<string, unknown>;
  const ownChoices = Object.fromEntries(
    requiredWithoutDefault(recipe).flatMap((key) =>
      settings[key] === undefined ? [] : [[key, settings[key]]],
    ),
  );
  return {
    ...strategy,
    config: {
      ...strategy.config,
      settings: { ...(defaultsOf(recipe.settings) as Record<string, unknown>), ...ownChoices },
    },
  };
};

export type SetupArea = 'model' | 'rules' | 'how';

export const areaMatches = (
  definition: ServiceDefinition,
  rec: Recommendation,
): Partial<Record<SetupArea, boolean>> => {
  const s = definition.spec;
  return {
    ...(rec.model.primary
      ? { model: modelKey(s.model.primary) === modelKey(rec.model.primary) }
      : {}),
    ...(s.output.kind === 'fields'
      ? {}
      : { rules: guardOn(s, 'require-sources') === rec.requireSources }),
    ...(rec.recipe ? { how: changedSettings(rec.recipe, s.strategy.config.settings) === 0 } : {}),
  };
};

export const resetArea =
  (rec: Recommendation, area: SetupArea): SpecEdit =>
  (d): SpecPatch => {
    const s = d.spec;
    if (area === 'model') return rec.model.primary ? withModel(s, rec.model.primary) : {};
    if (area === 'rules')
      return s.output.kind === 'fields' ? {} : withGuard(s, 'require-sources', rec.requireSources);
    return rec.recipe ? { strategy: recipeDefaultsKeepingChoices(rec.recipe, s.strategy) } : {};
  };

export const fillFromRecipe =
  (recipe: Recipe, template: ServiceDefinition): SpecEdit =>
  (d): SpecPatch => {
    const s = d.spec;
    const ref = flowRefParts(flowOf(s));
    const pinned = s.strategy.id === 'step-flow' && ref.id === recipe.id && !!ref.version;
    const current = (s.strategy.config.settings ?? {}) as Record<string, unknown>;
    const strategy: StrategyRef = pinned
      ? {
          ...s.strategy,
          config: {
            ...s.strategy.config,
            settings: { ...(defaultsOf(recipe.settings) as Record<string, unknown>), ...current },
          },
        }
      : keepOwnInstructions(s, recipeStrategy(recipe));
    const claims =
      s.output.kind !== 'fields' &&
      citesSources(recipe.steps) &&
      s.guardrails?.['require-sources'] === undefined;
    return {
      strategy,
      ...(s.model.primary ? {} : { model: template.spec.model }),
      ...(claims ? { guardrails: { ...s.guardrails, 'require-sources': true } } : {}),
    };
  };
