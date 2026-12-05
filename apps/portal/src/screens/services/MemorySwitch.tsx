import { Alert, Button, Details, Link, Switch, Textfield } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import type { ServiceSpec, SpecEdit } from '../../data/service-definition';
import { withMemory, withMemoryRetention } from '../../data/service-form';
import { useT } from '../../i18n';

const maxRetentionDays = 365;

/** «Husk brukeren»: `spec.memory` on or off, with retention and «Slett alle minner» under «Avansert». */
export const MemorySwitch = ({
  spec,
  patch,
  readOnly = false,
  clear,
  appAddress,
}: {
  spec: ServiceSpec;
  patch: (edit: SpecEdit) => void;
  readOnly?: boolean;
  clear?: { api: ApiClient; tenant: string; service: string } | undefined;
  appAddress?: string | undefined;
}) => {
  const t = useT();
  const on = spec.memory !== undefined;
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [tried, setTried] = useState(false);
  const [outcome, setOutcome] = useState<{ cleared: number } | 'failed'>();
  const remove = async () => {
    setTried(true);
    if (!clear || reasonProblem(reason, t)) return;
    try {
      setOutcome(await clear.api.serviceMemory.clear(clear.tenant, clear.service, reason.trim()));
      setAsking(false);
      setReason('');
      setTried(false);
    } catch {
      setOutcome('failed');
    }
  };
  return (
    <>
      <Switch
        label={t('memorySetup.remember')}
        description={t('memorySetup.rememberHelp')}
        checked={on}
        readOnly={readOnly}
        onChange={() => patch((cur) => withMemory(cur.spec, cur.spec.memory === undefined))}
      />
      {on && appAddress ? (
        <Link href={`${appAddress}#innstillinger`} target="_blank" rel="noopener noreferrer">
          {t('memorySetup.aboutYouLink')}
        </Link>
      ) : null}
      {on || clear ? (
        <Details data-size="sm">
          <Details.Summary>{t('memorySetup.advanced')}</Details.Summary>
          <Details.Content className="stack-sm">
            {on ? (
              <Textfield
                label={t('memorySetup.retentionDays')}
                type="number"
                inputMode="numeric"
                min={1}
                max={maxRetentionDays}
                readOnly={readOnly}
                value={spec.memory?.retentionDays ?? 180}
                onChange={(e) => {
                  const days = Number(e.target.value);
                  patch((cur) =>
                    withMemoryRetention(
                      cur.spec,
                      Number.isInteger(days) && days >= 1 && days <= maxRetentionDays
                        ? days
                        : undefined,
                    ),
                  );
                }}
              />
            ) : null}
            {clear ? (
              asking ? (
                <>
                  <ReasonField value={reason} onChange={setReason} showError={tried} />
                  <div className="actions">
                    <Button data-color="danger" data-size="sm" onClick={() => void remove()}>
                      {t('memorySetup.clearConfirm')}
                    </Button>
                    <Button variant="tertiary" data-size="sm" onClick={() => setAsking(false)}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                </>
              ) : (
                <Button
                  variant="secondary"
                  data-color="danger"
                  data-size="sm"
                  className="align-start"
                  onClick={() => {
                    setAsking(true);
                    setOutcome(undefined);
                  }}
                >
                  {t('memorySetup.clearAll')}
                </Button>
              )
            ) : null}
            {outcome === 'failed' ? (
              <Alert data-color="danger" data-size="sm">
                {t('memorySetup.clearFailed')}
              </Alert>
            ) : outcome ? (
              <Alert data-color="success" data-size="sm" role="status">
                {t('memorySetup.cleared', { count: outcome.cleared })}
              </Alert>
            ) : null}
          </Details.Content>
        </Details>
      ) : null}
    </>
  );
};
