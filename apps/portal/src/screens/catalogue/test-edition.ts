import { defaultsOf } from '@genai/schema-forms';
import { ApiError, type ApiClient } from '../../api';
import type { Recipe } from '../../api/recipes';
import {
  applySpec,
  asServiceDefinition,
  forTenant,
  type ServiceDefinition,
  type ServiceSpec,
  type SpecPatch,
  type StrategyRef,
} from '../../data/service-definition';
import { datasetsOf, serviceFromTemplate, toolRef } from '../../data/service-form';
import { keepOwnInstructions } from '../../data/service-languages';
import { newDraftId } from '../services/draft-id';

export interface PickableService {
  id: string;
  name: string;
  published: boolean;
}

export const pickableServices = async (api: ApiClient, tenant: string, signal?: AbortSignal) => {
  const [listed, drafts] = await Promise.all([
    api.services(tenant, signal),
    api.quality.drafts(tenant, signal).catch(() => []),
  ]);
  const services: PickableService[] = listed.data
    .filter((s) => s.lifecycle !== 'archived' && s.latestVersion !== null)
    .map((s) => ({ id: s.id, name: s.name || s.id, published: true }));
  for (const d of drafts)
    if (d.latestVersion === null && !services.some((s) => s.id === d.id))
      services.push({ id: d.id, name: d.name || d.id, published: false });
  return services.sort((a, b) => a.name.localeCompare(b.name, 'nb'));
};

const publishedOf = async (api: ApiClient, tenant: string, service: string) => {
  try {
    return await api.getDefinition(tenant, 'Service', service);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
};

export const testEditionSpec = async (
  api: ApiClient,
  tenant: string,
  service: string,
  signal?: AbortSignal,
): Promise<ServiceSpec | undefined> => {
  const draft = await api.quality.draft(tenant, service, signal);
  if (draft) return asServiceDefinition(draft.definition).spec;
  const published = await publishedOf(api, tenant, service);
  return published ? asServiceDefinition(published.latest.definition).spec : undefined;
};

export const writeToTestEdition = async (
  api: ApiClient,
  tenant: string,
  service: string,
  edit: (spec: ServiceSpec) => SpecPatch,
  reason: string,
) => {
  const [published, opened] = await Promise.all([
    publishedOf(api, tenant, service),
    api.quality.openDraft(tenant, service, reason),
  ]);
  const current = opened ?? published?.latest;
  if (!current) throw new ApiError(404, undefined);
  const definition = asServiceDefinition(current.definition);
  const changed = forTenant(
    applySpec(definition, (d) => edit(d.spec)),
    { tenant, id: service, version: (published?.latest.version ?? 0) + 1 },
  );
  return api.quality.saveDraft(
    tenant,
    service,
    {
      definition: changed as unknown as Record<string, unknown>,
      files: current.files ?? {},
      revision: opened?.revision ?? 0,
    },
    reason,
  );
};

export const recipeStrategy = (recipe: Recipe): StrategyRef => ({
  id: 'step-flow',
  version: 1,
  config: { flow: recipe.ref, settings: defaultsOf(recipe.settings) },
});

export const pinnedRecipe = (spec: ServiceSpec) => {
  const flow = spec.strategy.config.flow;
  return spec.strategy.id === 'step-flow' && typeof flow === 'string'
    ? flow.slice(0, flow.lastIndexOf('@'))
    : undefined;
};

export type Proposal =
  | { kind: 'model'; to: string }
  | { kind: 'tools'; refs: string[]; labels: string[] }
  | { kind: 'dataset'; dataset: string }
  | { kind: 'skill'; ref: string }
  | { kind: 'recipe'; recipe: Recipe };

export const alreadyHas = (spec: ServiceSpec, proposal: Proposal) => {
  if (proposal.kind === 'model') return spec.model.primary === proposal.to;
  if (proposal.kind === 'tools') {
    const refs = (spec.tools ?? []).map(toolRef);
    return proposal.refs.every((r) => refs.includes(r));
  }
  if (proposal.kind === 'dataset')
    return datasetsOf(spec).some((d) => d.dataset === proposal.dataset);
  if (proposal.kind === 'skill') return (spec.skills ?? []).includes(proposal.ref);
  return pinnedRecipe(spec) === proposal.recipe.id;
};

export const applyProposal = (spec: ServiceSpec, proposal: Proposal): SpecPatch => {
  if (proposal.kind === 'model') return { model: { ...spec.model, primary: proposal.to } };
  if (proposal.kind === 'tools') {
    const refs = (spec.tools ?? []).map(toolRef);
    return { tools: [...(spec.tools ?? []), ...proposal.refs.filter((r) => !refs.includes(r))] };
  }
  if (proposal.kind === 'dataset')
    return {
      knowledge: {
        ...spec.knowledge,
        datasets: [...datasetsOf(spec), { dataset: proposal.dataset }],
      },
    };
  if (proposal.kind === 'skill')
    return { skills: [...(spec.skills ?? []).filter((s) => s !== proposal.ref), proposal.ref] };
  return { strategy: keepOwnInstructions(spec, recipeStrategy(proposal.recipe)) };
};

export const undoPatch = (before: ServiceSpec, change: SpecPatch): SpecPatch =>
  Object.fromEntries(
    Object.keys(change).map((key) => [key, before[key as keyof ServiceSpec]]),
  ) as SpecPatch;

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Reverses only what applying the proposal to `before` added, against the spec as it is now. */
export const undoProposal =
  (before: ServiceSpec, proposal: Proposal) =>
  (now: ServiceSpec): SpecPatch => {
    if (proposal.kind === 'model')
      return now.model.primary === proposal.to
        ? { model: { ...now.model, primary: before.model.primary } }
        : {};
    if (proposal.kind === 'tools') {
      const had = (before.tools ?? []).map(toolRef);
      const added = proposal.refs.filter((r) => !had.includes(r));
      return { tools: (now.tools ?? []).filter((tool) => !added.includes(toolRef(tool))) };
    }
    if (proposal.kind === 'dataset')
      return datasetsOf(before).some((d) => d.dataset === proposal.dataset)
        ? {}
        : {
            knowledge: {
              ...now.knowledge,
              datasets: datasetsOf(now).filter((d) => d.dataset !== proposal.dataset),
            },
          };
    if (proposal.kind === 'skill')
      return (before.skills ?? []).includes(proposal.ref)
        ? {}
        : { skills: (now.skills ?? []).filter((s) => s !== proposal.ref) };
    return sameJson(now.strategy, keepOwnInstructions(before, recipeStrategy(proposal.recipe)))
      ? { strategy: before.strategy }
      : {};
  };

export const startServiceFromRecipe = async (
  api: ApiClient,
  tenant: string,
  recipe: Recipe,
  name: string,
  reason: string,
) => {
  const template = await api.definitionTemplate(tenant, 'Service');
  const id = newDraftId();
  const definition = serviceFromTemplate(template, name);
  const withRecipe: ServiceDefinition = applySpec(definition, { strategy: recipeStrategy(recipe) });
  const stamped = forTenant(withRecipe, { tenant, id: 'ny-tjeneste', version: 1 });
  await api.quality.saveDraft(
    tenant,
    id,
    {
      definition: { ...stamped, metadata: { ...stamped.metadata, name } } as unknown as Record<
        string,
        unknown
      >,
      files: {},
      revision: 0,
    },
    reason,
  );
  return id;
};

const plain = (text: string) =>
  text
    .toLowerCase()
    .replaceAll('æ', 'ae')
    .replaceAll('ø', 'o')
    .replaceAll('å', 'a')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');

export const recipeIdFor = (name: string, taken: readonly string[]) => {
  const base = plain(name) || 'technique';
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
};

export interface RecipeSource {
  steps: Record<string, unknown>[];
  settings?: Record<string, unknown> | undefined;
}

export const recipeDefinition = ({
  tenant,
  id,
  name,
  fits,
  source,
}: {
  tenant: string;
  id: string;
  name: string;
  fits: string;
  source: RecipeSource;
}) => ({
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant, id, name },
  spec: {
    purpose: fits || name,
    recipe: { title: { nb: name, en: name }, summary: { nb: fits || name, en: fits || name } },
    ...(source.settings ? { settings: source.settings } : {}),
    steps: source.steps,
  },
});

export const recipeSourceOf = async (
  api: ApiClient,
  tenant: string,
  spec: ServiceSpec,
  signal?: AbortSignal,
): Promise<RecipeSource | undefined> => {
  if (spec.strategy.id !== 'step-flow') return undefined;
  const inline = spec.strategy.config.steps;
  if (Array.isArray(inline) && inline.length > 0)
    return { steps: inline as Record<string, unknown>[] };
  const flow = spec.strategy.config.flow;
  if (typeof flow !== 'string') return undefined;
  const at = flow.lastIndexOf('@');
  const id = at > 0 ? flow.slice(0, at) : flow;
  const version = Number(flow.slice(at + 1));
  const recipe =
    at > 0 && Number.isInteger(version)
      ? await api.recipes.version(tenant, id, version, signal).catch(() => undefined)
      : undefined;
  if (recipe) return { steps: recipe.steps, settings: recipe.settings };
  const found = await api.getDefinition(tenant, 'StepFlow', id, signal).catch(() => undefined);
  const flowSpec = (found?.latest.definition as { spec?: RecipeSource } | undefined)?.spec;
  return flowSpec?.steps?.length
    ? { steps: flowSpec.steps, settings: flowSpec.settings }
    : undefined;
};
