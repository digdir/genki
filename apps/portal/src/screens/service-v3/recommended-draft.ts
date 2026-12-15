import type { Recipe } from '../../api/recipes';
import { applySpec, forTenant, type ServiceDefinition } from '../../data/service-definition';
import { serviceFromTemplate } from '../../data/service-form';
import { recipeStart } from './recommended';

export const recommendedDraft = ({
  tenant,
  template,
  recipe,
  name,
}: {
  tenant: string;
  template: Record<string, unknown>;
  recipe: Recipe | undefined;
  name: string;
}): ServiceDefinition => {
  const plain = serviceFromTemplate(template, name);
  const started = applySpec(recipe ? applySpec(plain, recipeStart(recipe)) : plain, (d) => ({
    purpose: '',
    knowledge: { ...d.spec.knowledge, datasets: [] },
  }));
  const stamped = forTenant(started, { tenant, id: 'ny-tjeneste', version: 1 });
  return { ...stamped, metadata: { ...stamped.metadata, name } };
};
