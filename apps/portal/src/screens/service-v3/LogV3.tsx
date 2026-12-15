import { ToggleGroup } from '@digdir/designsystemet-react';
import { navigate } from '../../hooks';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import { LogAnswers } from './log-answers';
import { LogChanges } from './log-changes-view';
import { v3Path } from './tabs';
import './log.css';

export const LogV3 = ({ now }: { now?: () => Date }) => {
  const t = useT();
  const { routeId, logView } = useServiceV3();
  const view = (
    <ToggleGroup
      data-size="sm"
      variant="secondary"
      aria-label={t('v3Log.viewLabel')}
      value={logView}
      onChange={(v) => navigate(v3Path(routeId, 'log', v === 'changes' ? '/changes' : ''))}
      className="v3-log-view"
    >
      <ToggleGroup.Item value="answers">{t('v3Log.viewAnswers')}</ToggleGroup.Item>
      <ToggleGroup.Item value="changes">{t('v3Log.viewChanges')}</ToggleGroup.Item>
    </ToggleGroup>
  );
  return (
    <section className="v3-log" aria-label={t('v3Log.title')}>
      {logView === 'changes' ? (
        <LogChanges view={view} />
      ) : (
        <LogAnswers view={view} {...(now ? { now } : {})} />
      )}
    </section>
  );
};
