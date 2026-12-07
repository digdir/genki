import {
  appendVersion,
  isRecipeShared,
  recipeShareKind,
  sharedRecipeFinder,
  type ConfigEntryStore,
  type RecipeShareSpec,
} from '@genai/composition';
import type { StrategyPhase } from '@genai/contracts';
import {
  listingOf,
  resolvePrompts,
  variantId,
  variantStrategyOf,
  type DefinitionStore,
  type FlowFinder,
  type ServiceDefinition,
  type StepFlowDefinition,
} from '@genai/definitions';
import { builtinBlocks, stepFlowPhases } from '@genai/strategy-step-flow';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { actorOf, type AdminHandler } from './admin.js';
import { changeReasonOf, isReasonLongEnough, problem, reasonTooShort } from './http.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { describeBlocks } from './step-blocks.js';
import { strategyCatalogue, type StrategyEntry } from './strategy-catalogue.js';

export interface Recipe {
  ref: string;
  id: string;
  version: number;
  origin: 'own' | 'shared';
  shared?: boolean;
  name?: string;
  title: { nb: string; en: string };
  summary: { nb: string; en: string };
  purpose: string;
  settings: Record<string, unknown>;
  steps: StepFlowDefinition['spec']['steps'];
  phases: StrategyPhase[];
  from?: 'digdir';
  readOnly?: true;
  builtin?: { strategy: string; version: number; config: Record<string, unknown> };
}

export interface RecipeSources {
  platformTenant: string;
  configEntries: ConfigEntryStore;
}

const blocks = builtinBlocks();
const blockTexts = new Map(describeBlocks(blocks).map((b) => [b.name, b]));

const recipeOf = (
  flow: StepFlowDefinition | undefined,
  version: number,
  origin: Recipe['origin'],
): Omit<Recipe, 'shared'> | undefined => {
  const listing = flow?.kind === 'StepFlow' ? listingOf(flow) : undefined;
  return flow && listing
    ? {
        ref: `${flow.metadata.id}@${version}`,
        id: flow.metadata.id,
        version,
        origin,
        ...(flow.metadata.name ? { name: flow.metadata.name } : {}),
        title: listing.title,
        summary: listing.summary,
        purpose: flow.spec.purpose,
        settings: flow.spec.settings ?? { type: 'object', properties: {}, required: [] },
        steps: flow.spec.steps,
        phases: stepFlowPhases(flow.spec.steps, blocks, (name) => blockTexts.get(name)),
      }
    : undefined;
};

const latestRecipes = async (
  store: DefinitionStore,
  tenant: string,
  origin: Recipe['origin'],
): Promise<Omit<Recipe, 'shared'>[]> => {
  const recipes: Omit<Recipe, 'shared'>[] = [];
  for (const entry of await store.list(tenant)) {
    if (entry.kind !== 'StepFlow') continue;
    const found = await store.get('StepFlow', tenant, entry.id);
    const recipe = found && recipeOf(found.definition as StepFlowDefinition, found.version, origin);
    if (recipe) recipes.push(recipe);
  }
  return recipes;
};

const byTitle = (a: Recipe, b: Recipe) => a.title.nb.localeCompare(b.title.nb, 'nb');

const fromDigdir = { from: 'digdir', readOnly: true } as const;

const noSettings = { type: 'object', properties: {}, required: [] };

export const agentRecipeSteps = (
  agent: Record<string, unknown>,
): StepFlowDefinition['spec']['steps'] => [
  {
    id: 'agent',
    block: 'agent@1',
    input: { query: '{{input.query}}', history: '{{input.history}}' },
    params: { agent, serviceSettings: true },
  },
];

export const builtinRecipeId = (strategy: string) => `strategy.${strategy}`;

const builtinRecipeOf = (entry: StrategyEntry): Recipe => ({
  ref: `${builtinRecipeId(entry.id)}@${entry.version}`,
  id: builtinRecipeId(entry.id),
  version: entry.version,
  origin: 'shared',
  ...fromDigdir,
  title: entry.title,
  summary: entry.description,
  purpose: entry.description.en,
  settings: noSettings,
  steps: entry.id === 'agent-loop' ? agentRecipeSteps(entry.newConfig) : [],
  phases: entry.phases,
  builtin: { strategy: entry.id, version: entry.version, config: entry.newConfig },
});

export const builtinRecipes = (strategies: StrategyEntry[]): Recipe[] =>
  strategies
    .filter((s) => s.how !== 'flow')
    .map(builtinRecipeOf)
    .sort(byTitle);

export const recipesOf = async (
  store: DefinitionStore,
  tenant: string,
  sources?: RecipeSources,
): Promise<Recipe[]> => {
  const own = await latestRecipes(store, tenant, 'own');
  if (!sources) return own.sort(byTitle);
  const sharedBy = (id: string) =>
    isRecipeShared(sources.configEntries, sources.platformTenant, id);
  if (tenant === sources.platformTenant)
    return (await Promise.all(own.map(async (r) => ({ ...r, shared: await sharedBy(r.id) })))).sort(
      byTitle,
    );
  const ownIds = new Set(own.map((r) => r.id));
  const platform = await latestRecipes(store, sources.platformTenant, 'shared');
  const shared: Recipe[] = [];
  for (const r of platform)
    if (!ownIds.has(r.id) && (await sharedBy(r.id))) shared.push({ ...r, ...fromDigdir });
  return [...own.sort(byTitle), ...shared.sort(byTitle)];
};

export interface RecipeSource {
  service: { id: string; version: number; variant: string };
  strategy: { id: string; version: number };
  steps: StepFlowDefinition['spec']['steps'];
  settings?: Record<string, unknown>;
}

export type RecipeSourceResult =
  | { ok: true; source: RecipeSource }
  | { ok: false; status: 404 | 422; message: string; path?: string };

const reference = /\{\{[^{}]+\}\}/;

const referencePath = (value: unknown, path: string): string | undefined => {
  if (typeof value === 'string') return reference.test(value) ? path : undefined;
  if (Array.isArray(value))
    return value.map((v, i) => referencePath(v, `${path}[${i}]`)).find(Boolean);
  if (value && typeof value === 'object')
    return Object.entries(value)
      .map(([k, v]) => referencePath(v, `${path}.${k}`))
      .find(Boolean);
  return undefined;
};

export const recipeSourceOf = async (
  store: DefinitionStore,
  sharedFlow: FlowFinder,
  tenant: string,
  service: string,
  wanted: { version?: number; variant?: string } = {},
): Promise<RecipeSourceResult> => {
  const stored = await store.get('Service', tenant, service, wanted.version);
  const definition = stored?.definition as ServiceDefinition | undefined;
  if (!stored || definition?.kind !== 'Service')
    return { ok: false, status: 404, message: 'Not found' };
  const variant = definition.spec.variants.find(
    (v) => variantId(v) === (wanted.variant ?? 'default'),
  );
  if (!variant) return { ok: false, status: 404, message: 'No such variant', path: 'variant' };
  const strategy = variantStrategyOf(definition.spec, variant);
  const overrides = typeof variant === 'string' ? {} : variant.overrides;
  const config = resolvePrompts(
    { ...(strategy.config as Record<string, unknown>), ...overrides },
    stored.files,
  );
  const from = {
    service: { id: service, version: stored.version, variant: variantId(variant) },
    strategy: { id: strategy.id, version: strategy.version },
  };
  if (strategy.id === 'agent-loop') {
    const path = referencePath(config, 'strategy.config');
    if (path)
      return {
        ok: false,
        status: 422,
        path,
        message: 'a technique step would read {{ }} in the agent settings as a reference',
      };
    return { ok: true, source: { ...from, steps: agentRecipeSteps(config) } };
  }
  const flow = strategy.id === 'step-flow' ? config.flow : undefined;
  if (typeof flow === 'string') {
    const at = flow.lastIndexOf('@');
    const id = flow.slice(0, at);
    const major = Number(flow.slice(at + 1).split('.')[0]);
    const found =
      ((await store.get('StepFlow', tenant, id, major))?.definition as
        StepFlowDefinition | undefined) ?? (await sharedFlow(tenant, id, major));
    if (found?.kind === 'StepFlow')
      return {
        ok: true,
        source: {
          ...from,
          steps: found.spec.steps,
          ...(found.spec.settings ? { settings: found.spec.settings } : {}),
        },
      };
  }
  return {
    ok: false,
    status: 422,
    path: 'strategy.id',
    message: `a ${strategy.id} service cannot be saved as a technique`,
  };
};

export const recipeShareActions = ['platform.recipe.share', 'platform.recipe.unshare'] as const;

export const recipesModule: PlatformModuleFactory = (deps) => {
  const sources = { platformTenant: deps.platformTenant, configEntries: deps.configEntries };
  const pinned = sharedRecipeFinder(
    deps.configEntries,
    () => deps.definitions,
    deps.platformTenant,
    'shared-once',
  );
  const builtins = () => builtinRecipes(strategyCatalogue(deps.plugins.strategies));

  const shareHandler =
    (state: RecipeShareSpec['state']): AdminHandler =>
    async (input, principal) => {
      const flow = String(input.flow ?? '');
      const target = `recipe-share:${flow}`;
      if (principal.kind !== 'operator')
        return {
          ok: false,
          errors: [{ path: 'principal', message: 'only operators share techniques' }],
          target,
        };
      const found = await deps.definitions.get('StepFlow', deps.platformTenant, flow);
      if (!found || !recipeOf(found.definition as StepFlowDefinition, found.version, 'own'))
        return {
          ok: false,
          errors: [{ path: 'flow', message: `no published technique ${flow} to share` }],
          target,
        };
      const saved = await appendVersion<RecipeShareSpec>(deps.configEntries, {
        kind: recipeShareKind,
        scope: deps.platformTenant,
        id: flow,
        spec: { flow, state },
        deleted: false,
        by: actorOf(principal),
        reason: input.reason,
      });
      return {
        ok: true,
        value: saved,
        target,
        audit: { scope: 'platform', after: { state, version: found.version } },
      };
    };

  return {
    id: 'recipes',
    handlers: {
      'platform.recipe.share': shareHandler('shared'),
      'platform.recipe.unshare': shareHandler('none'),
    },
    mount: (app, mountDeps) => {
      const list = async (c: Context) => {
        const principal = await mountDeps.authenticate(c.req.raw);
        if (!principal) return c.json({ title: 'Not authenticated', status: 401 }, 401);
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mountDeps.access, principal, tenant);
        if ('response' in entered) return entered.response;
        const recipes = await recipesOf(deps.definitions, tenant, sources);
        const withBuiltin = c.req.query('builtin') === 'true';
        return c.json({ recipes: withBuiltin ? [...recipes, ...builtins()] : recipes });
      };
      app.get('/tenants/:tenant/step-flows/techniques', list);
      app.get('/tenants/:tenant/step-flows/recipes', list);

      app.get('/tenants/:tenant/services/:id/recipe-source', async (c) => {
        const principal = await mountDeps.authenticate(c.req.raw);
        if (!principal) return c.json({ title: 'Not authenticated', status: 401 }, 401);
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mountDeps.access, principal, tenant, 'manage-services');
        if ('response' in entered) return entered.response;
        const asked = c.req.query('version');
        const version = asked === undefined ? undefined : Number(asked);
        if (version !== undefined && !(Number.isInteger(version) && version > 0))
          return problem(c, 404, 'Not found');
        const variant = c.req.query('variant');
        const result = await recipeSourceOf(
          deps.definitions,
          pinned,
          tenant,
          c.req.param('id') ?? '',
          { ...(version ? { version } : {}), ...(variant ? { variant } : {}) },
        );
        if (result.ok) return c.json(result.source);
        return problem(c, result.status, result.status === 404 ? 'Not found' : 'Not a technique', {
          errors: [{ path: result.path ?? 'service', message: result.message }],
        });
      });

      const atVersion = async (c: Context) => {
        const principal = await mountDeps.authenticate(c.req.raw);
        if (!principal) return c.json({ title: 'Not authenticated', status: 401 }, 401);
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mountDeps.access, principal, tenant);
        if ('response' in entered) return entered.response;
        const id = c.req.param('id') ?? '';
        const version = Number(c.req.param('version'));
        if (!Number.isInteger(version)) return problem(c, 404, 'Not found');
        const own = (await deps.definitions.get('StepFlow', tenant, id, version))?.definition;
        const shared = recipeOf(await pinned(tenant, id, version), version, 'shared');
        const recipe =
          recipeOf(own as StepFlowDefinition | undefined, version, 'own') ??
          (shared ? { ...shared, ...fromDigdir } : undefined) ??
          builtins().find((r) => r.id === id && r.version === version);
        return recipe ? c.json({ recipe }) : problem(c, 404, 'Not found');
      };
      app.get('/tenants/:tenant/step-flows/techniques/:id/versions/:version', atVersion);
      app.get('/tenants/:tenant/step-flows/recipes/:id/versions/:version', atVersion);

      const operator = async (c: Context) => {
        const principal = await mountDeps.authenticate(c.req.raw);
        if (!principal) return { response: problem(c, 401, 'Unauthorized') };
        if (principal.kind !== 'operator') return { response: problem(c, 403, 'Forbidden') };
        return { principal };
      };

      const shares = async (c: Context) => {
        const guard = await operator(c);
        if ('response' in guard) return guard.response;
        const data = (await recipesOf(deps.definitions, deps.platformTenant, sources)).map((r) => ({
          flow: r.id,
          version: r.version,
          title: r.title,
          shared: r.shared === true,
        }));
        return c.json({ data });
      };
      app.get('/operator/techniques/shares', shares);
      app.get('/operator/recipes/shares', shares);

      const decide = (action: (typeof recipeShareActions)[number]) => async (c: Context) => {
        const guard = await operator(c);
        if ('response' in guard) return guard.response;
        const reason = (changeReasonOf(c) ?? '').trim();
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', {
            errors: [{ path: 'change-reason', message: reasonTooShort }],
          });
        const flow = c.req.param('flow') ?? '';
        const result = await mountDeps.admin.perform<{ spec: RecipeShareSpec }>(
          { ...guard.principal, tenant: deps.platformTenant },
          action,
          { tenant: deps.platformTenant, reason, flow },
        );
        c.header('genai-task', result.task);
        if (!result.ok) return problem(c, 404, 'Not found', { errors: result.errors });
        return c.json({ flow, shared: result.value.spec.state === 'shared' });
      };
      for (const base of ['/operator/techniques/shares', '/operator/recipes/shares']) {
        app.put(`${base}/:flow`, decide('platform.recipe.share'));
        app.delete(`${base}/:flow`, decide('platform.recipe.unshare'));
      }
    },
  };
};
