import type { ServiceSpec, VariantSpec } from '../../data/service-definition';
import { variantsOf } from '../../data/service-form';

export const presetRoles = ['planner', 'primary', 'synthesis', 'judge', 'verifier'] as const;
export type PresetRole = (typeof presetRoles)[number];

export interface RawPreset {
  id: string;
  title?: { nb?: string; en?: string };
  default?: boolean;
  models?: Record<string, string>;
}

export interface BoundTechnique {
  id: string;
  name: string;
  presets: RawPreset[];
}

export interface RoleModel {
  role: PresetRole;
  model: string;
}

export interface RunModels {
  variants: VariantSpec[];
  technique?: { id: string; name: string; preset: RawPreset } | undefined;
  primaryFromTechnique: boolean;
  roles: RoleModel[];
}

export const pinnedFlow = (config: Record<string, unknown> | undefined) => {
  if (typeof config?.flow !== 'string') return undefined;
  const [id, at] = config.flow.split('@');
  const version = Number(at);
  return id ? { id, ...(Number.isInteger(version) && version > 0 ? { version } : {}) } : undefined;
};

export type TechniqueOf = (id: string, version?: number) => BoundTechnique | undefined;

export const rawPresetsOf = (definition: unknown): RawPreset[] => {
  const spec = (definition as { spec?: { technique?: { presets?: unknown } } } | undefined)?.spec;
  const presets = spec?.technique?.presets;
  return Array.isArray(presets) ? (presets as RawPreset[]) : [];
};

export const runOf = (
  spec: ServiceSpec,
  variant: VariantSpec,
  techniqueOf: TechniqueOf,
): Omit<RunModels, 'variants'> => {
  const strategy = variant.strategy ?? spec.strategy;
  const pinned = strategy.id === 'step-flow' ? pinnedFlow(strategy.config) : undefined;
  const technique = pinned ? techniqueOf(pinned.id, pinned.version) : undefined;
  const wanted = strategy.config?.preset;
  const preset = technique
    ? (technique.presets.find((p) => p.id === wanted) ??
      technique.presets.find((p) => p.default) ??
      technique.presets[0])
    : undefined;
  const models = preset?.models ?? {};
  const primary = models.primary ?? variant.model ?? spec.model.primary;
  const roles = presetRoles.flatMap<RoleModel>((role) =>
    role === 'primary'
      ? [{ role, model: primary }]
      : models[role]
        ? [{ role, model: models[role] as string }]
        : [],
  );
  return {
    ...(technique && preset
      ? { technique: { id: technique.id, name: technique.name, preset } }
      : {}),
    primaryFromTechnique: models.primary !== undefined,
    roles,
  };
};

export const pinnedTechniques = (spec: ServiceSpec) =>
  [
    ...new Set(
      variantsOf(spec).flatMap((variant) => {
        const strategy = variant.strategy ?? spec.strategy;
        const pinned = strategy.id === 'step-flow' ? pinnedFlow(strategy.config) : undefined;
        return pinned?.version ? [`${pinned.id}@${pinned.version}`] : [];
      }),
    ),
  ].sort();

export const runModelsOf = (spec: ServiceSpec, techniqueOf: TechniqueOf): RunModels[] => {
  const groups: RunModels[] = [];
  for (const variant of variantsOf(spec)) {
    const run = runOf(spec, variant, techniqueOf);
    const same = groups.find(
      (g) => JSON.stringify([g.technique, g.roles]) === JSON.stringify([run.technique, run.roles]),
    );
    if (same) same.variants.push(variant);
    else groups.push({ ...run, variants: [variant] });
  }
  return groups;
};
