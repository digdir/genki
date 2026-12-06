import { Alert, Button, Checkbox, Paragraph } from '@digdir/designsystemet-react';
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
      aria-disabled={store.starting || store.refused !== undefined || undefined}
      onClick={() => !store.starting && !store.refused && void store.start(set)}
    >
      {estimate === undefined ? t('v3Quality.run') : t('v3Quality.runCost', { cost: kr(estimate) })}
    </Button>
  );
};

export const SendToLangfuse = ({ store }: { store: QualityStore }) => {
  const { t } = usePortalFormat();
  const { readOnly } = useServiceV3();
  if (readOnly || !store.sink || !store.testSet || store.running) return null;
  return (
    <div className="v3-quality-send">
      <Checkbox
        data-size="sm"
        label={t('quality.sendToTrace', { connection: store.sink.id })}
        checked={store.trace}
        {...(store.sendingJudges
          ? { description: t('quality.judgesOnlyWhenSent', { judges: store.sendingJudges }) }
          : {})}
        onChange={(e) => store.setTrace(e.target.checked)}
      />
    </div>
  );
};

export const SendingRefused = ({ store }: { store: QualityStore }) => {
  const { t } = usePortalFormat();
  if (!store.refused) return null;
  return (
    <Alert data-color="danger" data-size="sm">
      <Paragraph data-size="sm">{store.refused}</Paragraph>
      <Paragraph data-size="sm">{t('quality.untickToRun')}</Paragraph>
    </Alert>
  );
};
