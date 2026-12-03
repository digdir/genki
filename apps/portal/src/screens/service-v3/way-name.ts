import { strategyFor } from '../../data/strategies';
import type { T } from '../../i18n';

export const wayName = (id: string, t: T) =>
  id === 'agent-loop' ? t('v3Setup.agentWay') : (strategyFor(id, t)?.name ?? id);
