import type { CatalogModel, ModelUnavailableReason } from '../../api/models';
import { shortModelName } from '../../data/playground';
import { estimatePerAnswer, listCostPerAnswer } from '../../model-cost';
import type { ServiceDefinition } from '../../data/service-definition';
import { useAsync } from '../../hooks';
import type { PlaygroundModelStatus } from '../../api/playground';
import type { EvalRun } from '../../api/quality';
import { displayName, modelLabel, usable } from '../../models';
import type { ModelOption, ModelPrice, Residency } from '../../types';
import { useServiceV3 } from './context';

export const modelKey = (id: string) => id.slice(id.lastIndexOf('/') + 1).toLowerCase();

const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9.]/g, '');

export const catalogModelName = (
  id: string,
  models: Pick<ModelOption, 'id' | 'name'>[],
): string | undefined => {
  const same = models.filter((m) => modelKey(m.id) === modelKey(id));
  const found =
    same.find((m) => m.name) ??
    same.find((m) => m.id === id) ??
    models.find((m) => m.name && nameKey(shortModelName(m.name)) === nameKey(id));
  return found ? displayName(found) : undefined;
};

export const useModelName = () => {
  const { api, modelCatalog } = useServiceV3();
  const [catalog] = useAsync((signal) => api.models.catalog(signal), [api]);
  const models = catalog.status === 'ready' ? catalog.data : [];
  return (id: string) =>
    id
      ? (catalogModelName(id, models) ?? catalogModelName(id, modelCatalog ?? []) ?? modelLabel(id))
      : '';
};

export interface ModelRow {
  key: string;
  id: string;
  name: string;
  residency: Residency;
  available: boolean;
  reason: ModelUnavailableReason | undefined;
  price: ModelPrice | undefined;
}

/** One row per model, with a model served by two providers shown once. */
export const modelRows = (
  catalog: CatalogModel[],
  current: string,
  gate?: Map<string, PlaygroundModelStatus>,
  listPrices?: Map<string, ModelPrice>,
): ModelRow[] => {
  const groups = new Map<string, CatalogModel[]>();
  for (const m of catalog) groups.set(modelKey(m.id), [...(groups.get(modelKey(m.id)) ?? []), m]);
  return [...groups].flatMap(([key, members]) => {
    const pick =
      members.find((m) => m.id === current) ?? members.find((m) => usable(m)) ?? members[0];
    if (!pick) return [];
    const named = members.find((m) => m.name);
    const gated = gate?.get(key);
    const allowed = gated ? gated === 'allowed' : members.some((m) => usable(m));
    return [
      {
        key,
        id: pick.id,
        name: named ? displayName(named) : displayName(pick),
        residency: pick.residency,
        available: allowed,
        reason: allowed
          ? undefined
          : gated && gated !== 'allowed'
            ? gated
            : (pick.reason ?? 'not_allowed'),
        price: members.find((m) => m.price)?.price ?? listPrices?.get(key),
      },
    ];
  });
};

export const visibleRows = (rows: ModelRow[], all: boolean, current: string) =>
  all ? rows : rows.filter((r) => r.available || r.key === modelKey(current));

export type MeasuredEdition = 'draft' | 'inUse' | number;

export interface Measured {
  score: number | null;
  costPerAnswer: number | null;
  cases: number;
  at: string;
  testSet: string;
  edition: MeasuredEdition;
  inUseScore?: number;
}

const finished = (r: EvalRun) => r.status === 'completed' && typeof r.score === 'number';

const endOf = (r: EvalRun) => r.endedAt ?? r.startedAt;

const editionOf = (run: EvalRun, inUseVersion: number | undefined): MeasuredEdition =>
  run.version === 'draft'
    ? 'draft'
    : run.version === inUseVersion
      ? 'inUse'
      : typeof run.version === 'number'
        ? run.version
        : 'inUse';

const answerCostOf = (run: EvalRun, draftRevision: number | undefined) => {
  const stale =
    run.version === 'draft' &&
    draftRevision !== undefined &&
    (run.draftRevision ?? 0) !== draftRevision;
  const cost = typeof run.answerCost === 'number' ? run.answerCost : run.cost;
  return !stale && typeof cost === 'number' && run.total ? cost / run.total / 1_000_000 : null;
};

const rank = (e: MeasuredEdition) => (e === 'draft' ? 0 : e === 'inUse' ? 1 : 2);

/** Per model, the run the quality page would show for it. */
export const measuredByModel = (
  runs: EvalRun[],
  inUseVersion?: number,
  draftRevision?: number,
): Map<string, Measured> => {
  const done = runs.filter(finished).sort((a, b) => endOf(b).localeCompare(endOf(a)));
  const testSet =
    done.find((r) => r.version === 'draft')?.testSet ??
    done.find((r) => r.version === inUseVersion)?.testSet;
  const latest = new Map<string, { run: EvalRun; edition: MeasuredEdition }>();
  const inUse = new Map<string, number>();
  for (const run of done) {
    if (!run.model || (testSet && run.testSet !== testSet)) continue;
    const key = modelKey(run.model);
    const edition = editionOf(run, inUseVersion);
    if (edition === 'inUse' && !inUse.has(key) && typeof run.score === 'number')
      inUse.set(key, run.score);
    const seen = latest.get(key);
    if (!seen || rank(edition) < rank(seen.edition)) latest.set(key, { run, edition });
  }
  return new Map(
    [...latest].map(([key, { run, edition }]): [string, Measured] => {
      const inUseScore = edition === 'draft' ? inUse.get(key) : undefined;
      return [
        key,
        {
          score: typeof run.score === 'number' ? run.score : null,
          costPerAnswer: answerCostOf(run, draftRevision),
          cases: run.total ?? 0,
          at: endOf(run),
          testSet: run.testSet,
          edition,
          ...(inUseScore === undefined ? {} : { inUseScore }),
        },
      ];
    }),
  );
};

export { listCostPerAnswer };

export const listEstimates =
  (definition: ServiceDefinition) => (row: Pick<ModelRow, 'price'> | undefined) =>
    row?.price ? estimatePerAnswer(row.price, definition) : undefined;
