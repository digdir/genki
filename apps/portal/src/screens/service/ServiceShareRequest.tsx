import { Alert, Button } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';

export const ServiceShareRequest = ({
  api,
  tenant,
  service,
  canManage,
}: {
  api: ApiClient;
  tenant: string;
  service: string;
  canManage: boolean;
}) => {
  const t = useT();
  const [state, retry] = useAsync(
    (signal) =>
      api.serviceRequests
        .share(tenant, service, signal)
        .then((r) => (Array.isArray(r.data) ? r : undefined))
        .catch(() => undefined),
    [api, tenant, service],
  );
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [showReasonError, setShowReasonError] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sent, setSent] = useState(false);
  const known = state.status === 'ready' ? state.data : undefined;
  if (!known || known.availableTo === '*') return null;
  const latest = known.data[0];

  const send = async () => {
    if (sending) return;
    if (reasonProblem(reason, t)) {
      setShowReasonError(true);
      return;
    }
    setSending(true);
    setFailed(false);
    try {
      await api.serviceRequests.askShare(tenant, service, '*', reason.trim());
      setOpen(false);
      setSent(true);
      retry();
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  if (latest?.state === 'pending')
    return (
      <span className="meta" role="status">
        {sent ? t('serviceRequests.shareSent') : t('serviceRequests.sharePending')}
      </span>
    );
  return (
    <span className="stack-xs">
      {latest?.state === 'rejected' ? (
        <span className="meta">
          {t('serviceRequests.shareRejected', { reason: latest.decision?.reason ?? '' })}
        </span>
      ) : null}
      {canManage && !open ? (
        <span>
          <Button variant="tertiary" data-size="sm" onClick={() => setOpen(true)}>
            {t('serviceRequests.shareAsk')}
          </Button>
        </span>
      ) : null}
      {open ? (
        <span className="stack-xs" role="group" aria-label={t('serviceRequests.shareAsk')}>
          <span className="meta">{t('serviceRequests.shareExplain')}</span>
          <ReasonField value={reason} onChange={setReason} showError={showReasonError} />
          {failed ? (
            <Alert data-color="danger" data-size="sm" role="alert">
              {t('serviceRequests.shareFailed')}
            </Alert>
          ) : null}
          <span className="row-wrap">
            <Button
              variant="primary"
              data-size="sm"
              aria-busy={sending || undefined}
              onClick={() => void send()}
            >
              {t('serviceRequests.send')}
            </Button>
            <Button variant="secondary" data-size="sm" onClick={() => setOpen(false)}>
              {t('serviceRequests.cancel')}
            </Button>
          </span>
        </span>
      ) : null}
    </span>
  );
};
