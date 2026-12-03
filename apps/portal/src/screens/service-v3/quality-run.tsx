import { Button } from '@digdir/designsystemet-react';
import type { ServiceTestSet } from '../../api/quality';
import { usePortalFormat } from '../../format';
import type { QualityStore } from './compare-store';
import { useServiceV3 } from './context';
import { useKr, useRunEstimate } from './money';

/** Starts a test set, with its price on the button: every edition that must run is counted. */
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
  const estimateFor = useRunEstimate();
  if (readOnly || !set || store.running) return null;
  const estimate = estimateFor(set.cases * store.sidesFor(set));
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
