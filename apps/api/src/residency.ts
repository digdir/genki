import type { DatasetLocation, PluginSchemas } from '@genai/definitions';
import { residencies, type Residency } from '@genai/port-model';
import type { CatalogItem, CatalogRegistry } from './catalog-registry.js';
import type { EngineDescription } from './knowledge-engines.js';

/** Where genki stores what it stores itself, its own engines included (ADR 0045). */
export const platformDataLocation: Residency = 'eu';

export const widest = (...values: (Residency | undefined)[]): Residency =>
  values.reduce<Residency>(
    (acc, r) => (r && residencies.indexOf(r) > residencies.indexOf(acc) ? r : acc),
    'norway',
  );

export const newServiceResidency = (model: Residency) => widest(model, platformDataLocation);

export const setupResidency = (model: Residency | undefined, datasets: (Residency | undefined)[]) =>
  widest(model ?? 'global', platformDataLocation, ...datasets);

export interface LocationDeps {
  catalog: Pick<CatalogRegistry, 'get' | 'qualify'>;
  engines(): EngineDescription[];
  embeddingResidency(model: string): Residency | undefined;
}

export const isResidency = (value: unknown): value is Residency =>
  residencies.includes(value as Residency);

export const locationOf = (deps: LocationDeps, item: CatalogItem): DatasetLocation => {
  const spec = item.spec as {
    residency?: unknown;
    endpoint?: unknown;
    embedding?: { model?: unknown };
  };
  const endpoint = String(spec.endpoint ?? '');
  const endpointItem =
    deps.catalog.get('knowledge-endpoint', deps.catalog.qualify(item.scope, endpoint)) ??
    deps.catalog.get('knowledge-endpoint', endpoint);
  const engine = deps.engines().find((e) => e.engine === endpointItem?.spec.engine);
  const declared = isResidency(spec.residency) ? spec.residency : 'global';
  const model = typeof spec.embedding?.model === 'string' ? spec.embedding.model : undefined;
  return {
    stored: engine?.builtin
      ? (engine.dataLocation ?? declared)
      : widest(declared, engine?.dataLocation),
    ...(model ? { embedding: { model, residency: deps.embeddingResidency(model) } } : {}),
  };
};

export const effectiveResidency = (location: DatasetLocation): Residency =>
  widest(
    location.stored,
    location.embedding ? (location.embedding.residency ?? 'global') : undefined,
  );

export const datasetDataLocation = (
  plugins: Pick<PluginSchemas, 'datasetLocation'>,
  dataset: string,
): Residency | undefined => {
  const location = plugins.datasetLocation?.(dataset);
  return location ? effectiveResidency(location) : undefined;
};
