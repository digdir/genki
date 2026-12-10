import type { ApiClient } from '../../api';
import type { Recipe } from '../../api/recipes';
import { applySpec } from '../../data/service-definition';
import { keepOwnInstructions } from '../../data/service-languages';
import { writeToTestEdition } from '../catalogue/test-edition';
import { firstReadyRecipe } from '../service-v3/recommended';
import { recommendedDraft } from '../service-v3/recommended-draft';
import { newDraftId } from '../services/draft-id';
import {
  bindingOf,
  copyTechnique,
  usedBy,
  type Technique,
  type TechniqueState,
} from '../techniques/store';

export const pickableTechniques = (store: TechniqueState) =>
  store.techniques.filter((t) => t.purpose !== 'part');

export const recommendedTechnique = (store: TechniqueState) =>
  [...pickableTechniques(store)].sort(
    (a, b) =>
      Number(b.owner === 'digdir') - Number(a.owner === 'digdir') ||
      Number(b.purpose === 'answer') - Number(a.purpose === 'answer') ||
      usedBy(store, b.id).direct.length - usedBy(store, a.id).direct.length,
  )[0];

export const ownTechnique = async (
  technique: Technique,
  copyName: string,
  copyReason: string,
): Promise<Technique> => {
  if (technique.owner !== 'digdir') return technique;
  const own = await copyTechnique(technique.id, copyName, copyReason);
  if (!own) throw new Error(`no technique ${technique.id}`);
  return own;
};

export const bindTechnique = (
  api: ApiClient,
  tenant: string,
  service: string,
  technique: Technique,
  reason: string,
) =>
  writeToTestEdition(
    api,
    tenant,
    service,
    (spec) => ({
      strategy: keepOwnInstructions(spec, bindingOf(technique, technique.presets[0]?.id ?? '')),
    }),
    reason,
  );

export const techniqueDraft = ({
  tenant,
  template,
  recipes,
  technique,
  name,
}: {
  tenant: string;
  template: Record<string, unknown>;
  recipes: Recipe[];
  technique: Technique;
  name: string;
}) =>
  applySpec(recommendedDraft({ tenant, template, recipe: firstReadyRecipe(recipes), name }), {
    strategy: bindingOf(technique, technique.presets[0]?.id ?? ''),
  });

export const startServiceFromTechnique = async (
  api: ApiClient,
  tenant: string,
  technique: Technique,
  name: string,
  reason: string,
) => {
  const [template, recipes] = await Promise.all([
    api.definitionTemplate(tenant, 'Service'),
    api.recipes.list(tenant).catch(() => []),
  ]);
  const definition = techniqueDraft({ tenant, template, recipes, technique, name });
  const id = newDraftId();
  await api.quality.saveDraft(
    tenant,
    id,
    { definition: definition as unknown as Record<string, unknown>, files: {}, revision: 0 },
    reason,
  );
  return id;
};
