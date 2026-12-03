import { useFormat } from '@genai/i18n/react';
import type { CatalogModel } from '../../api/models';
import type { EvalRun } from '../../api/quality';
import { formatKr } from '../../data/playground';
import type { ServiceDefinition } from '../../data/service-definition';
import { useAsync } from '../../hooks';
import { useT, type Format, type T } from '../../i18n';
import { judgeTokensFor, listCostPerAnswer, roundKr, typicalTokensFor } from '../../model-cost';
import { usable } from '../../models';
import { useServiceV3 } from './context';
import { modelKey } from './setup-models';

export const krText = (value: number, f: Format, t: T) =>
  value > 0 && value < 0.005 ? t('v3Quality.underOre') : formatKr(value, f, t);

export const useKr = () => {
  const f = useFormat();
  const t = useT();
  return (value: number) => krText(value, f, t);
};

export type PricedEdition = 'draft' | 'inUse';

export interface EditionCost {
  perAnswer: number;
  perCase: number;
  measured: boolean;
}

const priceOf = (models: CatalogModel[], id: string) =>
  (
    models.find((m) => m.id === id && m.price) ??
    models.find((m) => modelKey(m.id) === modelKey(id) && m.price)
  )?.price;

/** Like the API's pickJudge: the first usable model of another family. */
export const judgePriceFor = (models: CatalogModel[], answering: string) => {
  const family = models.find((m) => modelKey(m.id) === modelKey(answering))?.family;
  return models.find(
    (m) =>
      usable(m) &&
      m.family !== undefined &&
      m.family !== family &&
      modelKey(m.id) !== modelKey(answering),
  )?.price;
};

const latestRun = (runs: EvalRun[], matches: (run: EvalRun) => boolean) =>
  runs
    .filter((r) => r.status === 'completed' && typeof r.cost === 'number' && r.total && matches(r))
    .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt))[0];

/** What one answer and one test case cost on an edition, measured on its own state or from list price. */
export const editionCost = ({
  definition,
  edition,
  runs,
  models,
  inUseVersion,
  draftRevision,
  unchanged,
}: {
  definition: ServiceDefinition;
  edition: PricedEdition;
  runs: EvalRun[];
  models: CatalogModel[];
  inUseVersion: number | undefined;
  draftRevision: number;
  unchanged: boolean;
}): EditionCost | undefined => {
  const model = definition.spec.model.primary;
  const sameModel = (r: EvalRun) => !!r.model && modelKey(r.model) === modelKey(model);
  const isDraft = (r: EvalRun) => r.version === 'draft' && (r.draftRevision ?? 0) === draftRevision;
  const isInUse = (r: EvalRun) => inUseVersion !== undefined && r.version === inUseVersion;
  const run = latestRun(
    runs,
    (r) =>
      sameModel(r) && (edition === 'draft' ? isDraft(r) || (unchanged && isInUse(r)) : isInUse(r)),
  );
  if (run && typeof run.cost === 'number' && run.total) {
    const perCase = run.cost / run.total / 1_000_000;
    const perAnswer =
      typeof run.answerCost === 'number' ? run.answerCost / run.total / 1_000_000 : perCase;
    return { perAnswer, perCase, measured: true };
  }
  const price = priceOf(models, model);
  if (!price) return undefined;
  const tokens = typicalTokensFor(definition);
  const perAnswer = listCostPerAnswer(price, tokens);
  const judge = judgePriceFor(models, model) ?? price;
  return {
    perAnswer,
    perCase: perAnswer + listCostPerAnswer(judge, judgeTokensFor(tokens)),
    measured: false,
  };
};

export const useEditionCosts = () => {
  const { api, tenant, id, live, isNew, definition, inUse, inUseVersion, draftRevision, changes } =
    useServiceV3();
  const [catalog] = useAsync((signal) => api.models.catalog(signal), [api]);
  const [runs] = useAsync(
    async (signal) =>
      live && !isNew ? api.quality.runs(tenant, id, signal).catch(() => undefined) : undefined,
    [api, tenant, id, live, isNew],
  );
  const models = catalog.status === 'ready' ? catalog.data : [];
  const list = runs.status === 'ready' && Array.isArray(runs.data) ? runs.data : [];
  return (edition: PricedEdition) => {
    const shown = edition === 'draft' ? definition : inUse;
    return shown
      ? editionCost({
          definition: shown,
          edition,
          runs: list,
          models,
          inUseVersion,
          draftRevision,
          unchanged: changes.length === 0,
        })
      : undefined;
  };
};

export const useCostPerAnswer = () => {
  const cost = useEditionCosts()('draft');
  return cost && { perAnswer: roundKr(cost.perAnswer), measured: cost.measured };
};
