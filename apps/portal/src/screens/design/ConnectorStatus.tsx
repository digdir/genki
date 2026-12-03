import { Button, Paragraph, Tag } from '@digdir/designsystemet-react';
import type { Locale } from '@genai/i18n';
import { useLocale } from '@genai/i18n/react';
import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../../api';
import type { ConnectorStatus } from '../../api/design';
import { useT } from '../../i18n';
import { dayOf } from './naming';

export type Connection = ConnectorStatus & { ended?: boolean };

const osloDay = (at: Date) => at.toLocaleDateString('nb-NO', { timeZone: 'Europe/Oslo' });

export const whenOf = (iso: string, locale: Locale) => {
  const at = new Date(iso);
  return osloDay(at) === osloDay(new Date())
    ? new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'nb-NO', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Oslo',
      }).format(at)
    : dayOf(iso, locale);
};

/** The signed-in person's own connector status, read again when the tab comes back into view. */
export const useConnection = (api: ApiClient, tenant: string) => {
  const [connection, setConnection] = useState<Connection | undefined>(undefined);
  const load = useCallback(() => {
    api.design.connectorStatus(tenant).then(
      (status) => setConnection((was) => (was?.ended && !status.authorized ? was : status)),
      () => setConnection(undefined),
    );
  }, [api, tenant]);
  useEffect(() => {
    load();
    const again = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [load]);
  const ended = useCallback(() => setConnection({ authorized: false, ended: true }), []);
  return { connection, refresh: load, ended };
};

export const connectionLabel = (
  connection: Connection,
  t: ReturnType<typeof useT>,
  locale: Locale,
) => {
  if (connection.authorized)
    return connection.lastUsedAt
      ? t('studio.claudeConnectedUsed', { when: whenOf(connection.lastUsedAt, locale) })
      : t('studio.claudeConnected');
  return connection.ended ? t('studio.claudeEnded') : t('studio.claudeNotConnected');
};

export const ConnectionLine = ({
  connection,
  onConnect,
}: {
  connection: Connection | undefined;
  onConnect?: () => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  if (!connection) return null;
  return (
    <div className="studio-conn" role="status">
      <span aria-hidden className="studio-claude-dot" data-on={connection.authorized} />
      <Paragraph data-size="sm" className="studio-grow">
        {connectionLabel(connection, t, locale)}
      </Paragraph>
      {!connection.authorized && onConnect ? (
        <Button variant="secondary" data-size="sm" onClick={onConnect}>
          {t('studio.claudeConnect')}
        </Button>
      ) : null}
    </div>
  );
};

export const WaitingTag = ({ picked }: { picked: boolean | undefined }) => {
  const t = useT();
  return (
    <Tag data-size="sm" data-color={picked ? 'info' : 'warning'}>
      {picked ? t('studio.statePicked') : t('studio.stateWaiting')}
    </Tag>
  );
};
