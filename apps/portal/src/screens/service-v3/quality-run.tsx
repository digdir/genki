import { Button } from '@digdir/designsystemet-react';
import type { ServiceTestSet } from '../../api/quality';
import { usePortalFormat } from '../../format';
import type { QualityStore } from './compare-store';
import { useServiceV3 } from './context';
import { useEditionCosts, useKr } from './money';

/** What starting a test set costs: every edition the run starts, each priced on its own model. */
export const useRunPrice = (store: QualityStore) => {
  const costOf = useEditionCosts();
  const { changes, inUse } = useServiceV3();
  return (set: ServiceTestSet | undefined, cases = set?.cases ?? 0) => {
    const first = costOf(changes.length > 0 || !inUse ? 'draft' : 'inUse');
    const second = store.sidesFor(set) === 2 ? costOf('inUse') : undefined;
    if (!first || cases === 0 || (store.sidesFor(set) === 2 && !second)) return undefined;
    return (first.perCase + (second?.perCase ?? 0)) * cases;
  };
};

export const RunButton = ({
  store,
  set = store.testSet,
  variant = 'secondary',
}: {
  store: QualityStore;
  set?: ServiceTestSet;
  variant?: 'primary' | 'secondary';
}) => {
  const { t } = usePortalFormat();
  const { readOnly } = useServiceV3();
  const kr = useKr();
  const priceOf = useRunPrice(store);
  if (readOnly || !set || store.running) return null;
  const estimate = priceOf(set);
  return (
    <Button
      variant={variant}
      data-size="sm"
      aria-disabled={store.starting || undefined}
      onClick={() => !store.starting && void store.start(set)}
    >
      {estimate === undefined ? t('v3Quality.run') : t('v3Quality.runCost', { cost: kr(estimate) })}
    </Button>
  );
};
