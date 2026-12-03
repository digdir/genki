import { useFormat } from '@genai/i18n/react';
import { formatKr } from '../../data/playground';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { estimatePerAnswer, roundKr } from '../../model-cost';
import { useServiceV3 } from './context';
import { measuredByModel, modelKey } from './setup-models';

export const useKr = () => {
  const f = useFormat();
  const t = useT();
  return (value: number) => formatKr(value, f, t);
};

export const useCostPerAnswer = () => {
  const { api, tenant, id, live, isNew, definition, inUseVersion } = useServiceV3();
  const [catalog] = useAsync((signal) => api.models.catalog(signal), [api]);
  const [runs] = useAsync(
    async (signal) =>
      live && !isNew ? api.quality.runs(tenant, id, signal).catch(() => undefined) : undefined,
    [api, tenant, id, live, isNew],
  );
  const selected = definition.spec.model.primary;
  const models = catalog.status === 'ready' ? catalog.data : [];
  const price = (
    models.find((m) => m.id === selected && m.price) ??
    models.find((m) => modelKey(m.id) === modelKey(selected) && m.price)
  )?.price;
  const measured =
    runs.status === 'ready' && Array.isArray(runs.data)
      ? measuredByModel(runs.data, inUseVersion).get(modelKey(selected))?.costPerAnswer
      : undefined;
  if (measured != null) return { perAnswer: roundKr(measured), measured: true };
  const estimated = price ? estimatePerAnswer(price, definition) : undefined;
  return estimated === undefined ? undefined : { perAnswer: estimated, measured: false };
};

export const useRunEstimate = () => {
  const cost = useCostPerAnswer();
  return (answers: number) => (cost === undefined ? undefined : cost.perAnswer * answers);
};
