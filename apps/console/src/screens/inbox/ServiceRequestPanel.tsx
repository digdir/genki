import { useFormat } from '@genai/i18n/react';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { ReasonField } from '../../components/ReasonField';
import { useT } from '../../i18n';
import type { InboxItem } from '../../operator-types';
import { reasonError } from '../../support-dialog';
import { daysBetween, orgHref, shortDay } from '../org/parts';
import { itemText } from './items';

type Verb = 'approve' | 'decline';

export const ServiceRequestPanel = ({
  api,
  item,
  onClose,
  onDone,
}: {
  api: ApiClient;
  item: InboxItem;
  onClose: () => void;
  onDone: (notice: string) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const uid = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [verb, setVerb] = useState<Verb>('approve');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const tenant = item.tenant ?? '';
  const tenantName = item.tenantName ?? tenant;
  const address = item.detail?.kind === 'service-address';

  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    if (busy) return;
    const problem = reasonError(t, reason);
    setError(problem);
    if (problem) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await api.decideServiceRequest(tenant, item.id, verb === 'approve', reason.trim());
    } catch (e) {
      setBusy(false);
      const status = e instanceof ApiError ? e.status : undefined;
      setFailed(
        status === 409
          ? t('inbox.requestGone')
          : status === 422
            ? t('inbox.serviceGone')
            : t('inbox.decideFailed'),
      );
      return;
    }
    onDone(
      verb === 'approve'
        ? t(address ? 'inbox.addressGiven' : 'inbox.shareGiven', {
            tenant: tenantName,
            what: item.what,
          })
        : t('inbox.serviceDeclined', { tenant: tenantName, what: item.what }),
    );
  };

  return (
    <>
      <div className="inbox-backdrop" aria-hidden="true" onClick={onClose} />
      <aside className="inbox-panel" role="dialog" aria-modal="true" aria-labelledby={`${uid}-h`}>
        <div className="inbox-panel-head">
          <div>
            <span className="org-subtle" style={{ fontSize: 14 }}>
              {t('inbox.serviceEyebrow', { days: daysBetween(item.waitingSince, new Date()) })}
            </span>
            <h2 id={`${uid}-h`} ref={heading} tabIndex={-1}>
              <a href={orgHref(tenant)}>{tenantName}</a>
            </h2>
          </div>
          <a
            href="#/queue"
            className="org-strong-link"
            style={{
              minHeight: 44,
              display: 'inline-flex',
              alignItems: 'center',
              padding: '0 4px',
            }}
            onClick={(e) => {
              e.preventDefault();
              onClose();
            }}
          >
            {t('inbox.close')}
          </a>
        </div>
        <dl className="inbox-facts">
          <div className="full">
            <dt>{t('inbox.asked')}</dt>
            <dd>{itemText(item, t, f)}</dd>
          </div>
          {Array.isArray(item.detail?.availableTo) ? (
            <div className="full">
              <dt>{t('inbox.shareWith')}</dt>
              <dd>{item.detail.availableTo.join(', ')}</dd>
            </div>
          ) : null}
          <div className="full">
            <dt>
              {t('inbox.askedBy', {
                name: item.from ?? '',
                date: shortDay(item.waitingSince, f),
              })}
            </dt>
            <dd>{t('inbox.quoted', { text: item.detail?.reason ?? '' })}</dd>
            {item.detail?.requestedBy ? (
              <dd className="org-subtle">{item.detail.requestedBy}</dd>
            ) : null}
          </div>
        </dl>
        <fieldset className="inbox-verbs">
          <legend>{t('inbox.decision')}</legend>
          {(
            [
              ['approve', t('inbox.approve')],
              ['decline', t('inbox.reject')],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <input
                type="radio"
                name={`${uid}-verb`}
                checked={verb === key}
                onChange={() => {
                  setVerb(key);
                  setFailed(undefined);
                }}
              />{' '}
              {label}
            </label>
          ))}
        </fieldset>
        <ReasonField
          description={verb === 'approve' ? t('inbox.hintApprove') : t('inbox.hintReject')}
          rows={3}
          value={reason}
          error={error}
          onChange={(v) => {
            setReason(v);
            setError(undefined);
          }}
        />
        {verb === 'approve' ? (
          <div className="inbox-change">
            <span className="label">{t('inbox.changeTitle')}</span>
            <span>{t(address ? 'inbox.addressChange' : 'inbox.shareChange')}</span>
          </div>
        ) : null}
        {failed ? (
          <p role="alert" className="error" style={{ margin: 0 }}>
            {failed}
          </p>
        ) : null}
        <div className="org-actions">
          <button
            type="button"
            className="org-btn primary"
            aria-disabled={busy || undefined}
            onClick={() => void submit()}
          >
            {verb === 'approve'
              ? t(address ? 'inbox.ctaAddress' : 'inbox.ctaShare')
              : t('inbox.ctaReject')}
          </button>
          <button type="button" className="org-btn" onClick={onClose}>
            {t('inbox.cancel')}
          </button>
        </div>
      </aside>
    </>
  );
};
