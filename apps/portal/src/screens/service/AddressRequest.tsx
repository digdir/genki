import { Alert, Button, Paragraph } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { problemText } from './ServiceKeys';

export const GiveOrAskAddress = ({
  api,
  tenant,
  service,
  busy,
  onGive,
}: {
  api: ApiClient;
  tenant: string;
  service: string;
  busy: boolean;
  onGive: () => void;
}) => {
  const t = useT();
  const [state, retry] = useAsync(
    (signal) => api.serviceRequests.address(tenant, service, signal).catch(() => undefined),
    [api, tenant, service],
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [showReasonError, setShowReasonError] = useState(false);
  if (state.status === 'loading') return null;
  const known = state.status === 'ready' ? state.data : undefined;
  if (!known?.operatorOnly)
    return (
      <div>
        <Button
          variant="secondary"
          data-size="sm"
          aria-disabled={busy || undefined}
          onClick={onGive}
        >
          {t('serviceAddress.give')}
        </Button>
      </div>
    );
  const latest = known.data[0];
  if (latest?.state === 'pending')
    return (
      <Paragraph data-size="sm" className="meta" role="status">
        {t('serviceRequests.pending')}
      </Paragraph>
    );
  const ask = async () => {
    if (sending) return;
    if (reasonProblem(reason, t)) {
      setShowReasonError(true);
      return;
    }
    setSending(true);
    setError('');
    try {
      await api.serviceRequests.askAddress(tenant, service, reason.trim());
      setOpen(false);
      retry();
    } catch (e) {
      setError(problemText(e, t));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="stack-xs">
      <Paragraph data-size="sm" className="meta">
        {latest?.state === 'rejected'
          ? t('serviceRequests.rejected', { reason: latest.decision?.reason ?? '' })
          : t('serviceRequests.operatorsOnly')}
      </Paragraph>
      {error ? (
        <Alert data-color="danger" data-size="sm" role="alert">
          {error}
        </Alert>
      ) : null}
      {open ? (
        <div className="stack-xs" role="group" aria-label={t('serviceRequests.ask')}>
          <ReasonField value={reason} onChange={setReason} showError={showReasonError} />
          <div className="row-wrap">
            <Button
              variant="primary"
              data-size="sm"
              aria-busy={sending || undefined}
              onClick={() => void ask()}
            >
              {t('serviceRequests.send')}
            </Button>
            <Button variant="secondary" data-size="sm" onClick={() => setOpen(false)}>
              {t('serviceRequests.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button variant="secondary" data-size="sm" onClick={() => setOpen(true)}>
            {t('serviceRequests.ask')}
          </Button>
        </div>
      )}
    </div>
  );
};
