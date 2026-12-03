import { flowOf } from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import { useFlow } from './step-composer';
import { flowRefParts, recipeChangeCount } from './step-flow';

export const useRecipeLine = (spec: ServiceSpec) => {
  const ref = spec.strategy.id === 'step-flow' ? flowOf(spec) : undefined;
  const [state] = useFlow(ref || undefined);
  if (!ref) return undefined;
  const loaded = state.status === 'ready' ? state.data : undefined;
  return {
    name: loaded?.flow.name || flowRefParts(ref).id,
    changes: loaded ? recipeChangeCount(loaded.flow.settings, spec.strategy.config.settings) : 0,
  };
};
