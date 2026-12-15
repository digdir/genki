import { Alert, Button, Textfield } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState } from 'react';
import type { CostCapView } from '../../api/cost-cap';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';

export const costCapText = (
  view: CostCapView,
  t: ReturnType<typeof useT>,
  f: ReturnType<typeof useFormat>,
) =>
  view.spentKr === undefined
    ? view.krPerMonth === null
      ? t('v3Advanced.costCapNoneOnly')
      : t('v3Advanced.costCapOnly', { cap: f.currency(view.krPerMonth) })
    : view.krPerMonth === null
      ? t('v3Advanced.costCapNone', { spent: f.currency(view.spentKr) })
      : t('v3Advanced.costCapLine', {
          spent: f.currency(view.spentKr),
          cap: f.currency(view.krPerMonth),
        });

export const CostCapEditor = ({
  api,
  tenant,
  service,
  view,
  onSaved,
  onClose,
}: Pick<ScreenProps, 'api' | 'tenant'> & {
  service: string;
  view: CostCapView;
  onSaved: (view: CostCapView) => void;
  onClose: () => void;
}) => {
  const t = useT();
  const [amount, setAmount] = useState(view.krPerMonth === null ? '' : String(view.krPerMonth));
  const [reason, setReason] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const kr = Number(amount.replace(',', '.'));
  const amountError = !(kr > 0 && kr <= 1_000_000) ? t('v3Advanced.costCapInvalid') : undefined;

  const save = async (krPerMonth: number | null) => {
    if (sending) return;
    if (reasonProblem(reason, t) || (krPerMonth !== null && amountError)) {
      setShowErrors(true);
      return;
    }
    setSending(true);
    setFailed(false);
    try {
      onSaved(await api.costCap.set(tenant, service, krPerMonth, reason.trim()));
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="stack-xs" role="group" aria-label={t('v3Advanced.costCapTitle')}>
      {failed ? (
        <Alert data-color="danger" data-size="sm" role="alert">
          {t('v3Advanced.costCapFailed')}
        </Alert>
      ) : null}
      <Textfield
        label={t('v3Advanced.costCapField')}
        inputMode="decimal"
        value={amount}
        error={showErrors ? amountError : undefined}
        onChange={(e) => setAmount(e.target.value)}
      />
      <ReasonField value={reason} onChange={setReason} showError={showErrors} />
      <div className="row-wrap">
        <Button
          variant="primary"
          data-size="sm"
          aria-busy={sending || undefined}
          onClick={() => void save(kr)}
        >
          {t('common.save')}
        </Button>
        {view.krPerMonth !== null ? (
          <Button variant="secondary" data-size="sm" onClick={() => void save(null)}>
            {t('v3Advanced.costCapRemove')}
          </Button>
        ) : null}
        <Button variant="tertiary" data-size="sm" onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
};
