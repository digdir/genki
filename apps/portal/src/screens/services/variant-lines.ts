import type { ApiClient } from '../../api';
import type { ServiceSpec, VariantSpec } from '../../data/service-definition';
import { variantsOf } from '../../data/service-form';
import { modelLabel } from '../../models';
import type { ModelOption } from '../../types';
import { catalogModelName } from '../service-v3/setup-models';
import { rawPresetsOf, runOf, type BoundTechnique } from '../service-v3/setup-run-models';
import { techniqueById, useTechniqueState, type TechniqueState } from '../techniques/store';

type Lang = 'nb' | 'en';

export interface VariantLine {
  key: string;
  title: string;
  text: string;
}

const titleOf = (v: VariantSpec, lang: Lang) =>
  (lang === 'en' ? v.title?.en || v.title?.nb : v.title?.nb || v.title?.en) || v.id;

const boundFrom =
  (store: TechniqueState) =>
  (id: string): BoundTechnique | undefined => {
    const found = techniqueById(store, id);
    if (!found) return undefined;
    const raw = rawPresetsOf(found.api?.definition);
    return {
      id: found.id,
      name: found.name,
      presets: raw.length ? raw : found.presets.map((p) => ({ id: p.id })),
    };
  };

export const variantLines = (
  spec: ServiceSpec,
  lang: Lang,
  defaultTitle: string,
  techniqueOf: (id: string) => BoundTechnique | undefined,
  models: Pick<ModelOption, 'id' | 'name'>[],
): VariantLine[] =>
  variantsOf(spec).map((v, i) => {
    const run = runOf(spec, v, techniqueOf);
    const model = v.model ?? spec.model.primary;
    const text = run.technique
      ? `${run.technique.name} · ${run.technique.preset.title?.[lang] ?? run.technique.preset.id}`
      : (catalogModelName(model, models) ?? modelLabel(model));
    return { key: v.id, title: i === 0 ? defaultTitle : titleOf(v, lang), text };
  });

export const useVariantLines = (
  spec: ServiceSpec,
  lang: Lang,
  defaultTitle: string,
  models: Pick<ModelOption, 'id' | 'name'>[],
  api: ApiClient | undefined,
  tenant: string | undefined,
) => {
  const store = useTechniqueState(api && tenant ? { api, tenant, locale: lang } : undefined);
  return variantLines(spec, lang, defaultTitle, boundFrom(store), models);
};
