import { flowOf } from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import type { Flow } from '../../data/stepflows';
import { useT } from '../../i18n';
import { useFlow } from './step-composer';
import { flowRefParts, recipeChangeCount } from './step-flow';

/** The technique's title in the user's language, from its recipe listing, when it has one. */
const recipeTitle = (flow: Flow, locale: string): string | undefined => {
  const title = flow.recipe?.title;
  if (typeof title !== 'object' || title === null) return undefined;
  const titles = title as Record<string, unknown>;
  const shown = titles[locale] ?? titles.nb;
  return typeof shown === 'string' && shown.trim() ? shown : undefined;
};

export const useRecipeLine = (spec: ServiceSpec) => {
  const t = useT();
  const ref = spec.strategy.id === 'step-flow' ? flowOf(spec) : undefined;
  const [state] = useFlow(ref || undefined);
  if (!ref) return undefined;
  const loaded = state.status === 'ready' ? state.data : undefined;
  return {
    name:
      (loaded ? recipeTitle(loaded.flow, t.locale) : undefined) ||
      loaded?.flow.name ||
      flowRefParts(ref).id,
    changes: loaded ? recipeChangeCount(loaded.flow.settings, spec.strategy.config.settings) : 0,
  };
};
