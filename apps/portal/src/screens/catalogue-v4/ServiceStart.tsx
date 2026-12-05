import {
  Alert,
  Button,
  Dialog,
  Fieldset,
  Heading,
  Link,
  Paragraph,
  Radio,
  Textfield,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import { navigate, useAsync } from '../../hooks';
import { needsRight, useRights } from '../../Shell';
import { pickableServices } from '../catalogue/test-edition';
import { servicePath } from '../service/sections';
import { techniqueById, useTechniqueState } from '../techniques/store';
import type { Tx } from '../techniques/text';
import { useCatalogueEnv } from './env';
import {
  ownTechnique,
  pickableTechniques,
  recommendedTechnique,
  startServiceFromTechnique,
} from './technique-service';

export const ForService = ({ service, x }: { service: string; x: Tx }) => {
  const env = useCatalogueEnv();
  const [list] = useAsync(
    (signal) => pickableServices(env.api, env.tenant, signal),
    [env.api, env.tenant],
  );
  const name =
    (list.status === 'ready' ? list.data.find((s) => s.id === service)?.name : undefined) ??
    service;
  return (
    <Alert data-color="info" data-size="sm">
      <Paragraph data-size="sm">
        {x.t('cat4.choosingFor', { service: name })}{' '}
        <Link href={`#${servicePath(service, 'setup')}`}>
          {x.t('cat4.backTo', { service: name })}
        </Link>
      </Paragraph>
    </Alert>
  );
};

export const NewServiceDialog = ({ x, onClose }: { x: Tx; onClose: () => void }) => {
  const { t, d } = x;
  const env = useCatalogueEnv();
  const store = useTechniqueState();
  const canWrite = useRights().has('manage-services');
  const options = pickableTechniques(store);
  const recommended = recommendedTechnique(store);
  const [pick, setPick] = useState<string>();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const chosen = techniqueById(store, pick ?? recommended?.id ?? '');
  const missing = tried && !name.trim();

  const start = async () => {
    setTried(true);
    if (!chosen || !name.trim() || busy || !canWrite) return;
    setBusy(true);
    setFailed(false);
    try {
      const own = await ownTechnique(
        chosen,
        t('tech.copyNameFor', { name: d(chosen.name), service: name.trim() }),
        t('tech.copyReason', { name: d(chosen.name), version: chosen.version }),
      );
      const id = await startServiceFromTechnique(
        env.api,
        env.tenant,
        own,
        name.trim(),
        t('cat4.newServiceReason', { name: d(chosen.name) }),
      );
      navigate(servicePath(id, 'setup'));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      modal
      closeButton={t('cat4.close')}
      onClose={onClose}
      className="c4-new"
      aria-labelledby="c4-new-service-h"
    >
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="c4-new-service-h">
          {t('cat4.newServiceTitle')}
        </Heading>
        <Textfield
          data-size="sm"
          label={t('cat4.serviceName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          {...(missing ? { error: t('cat4.serviceNameMissing') } : {})}
        />
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('cat4.new_technique')}</Fieldset.Legend>
          {options.map((o) => (
            <Radio
              key={o.id}
              name="c4-new-service-technique"
              value={o.id}
              label={
                o.id === recommended?.id ? t('tech.recommended', { name: d(o.name) }) : d(o.name)
              }
              description={d(o.line)}
              checked={chosen?.id === o.id}
              onChange={() => setPick(o.id)}
            />
          ))}
        </Fieldset>
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            {t('cat4.actionFailed')}
          </Alert>
        ) : null}
        {canWrite ? null : (
          <Paragraph data-size="sm" className="c4-muted">
            {needsRight('manage-services', t)}
          </Paragraph>
        )}
        <div className="c4-actions">
          <Button
            data-size="sm"
            disabled={!chosen || !canWrite}
            aria-busy={busy || undefined}
            onClick={() => void start()}
          >
            {t('cat4.createService')}
          </Button>
          <Button variant="tertiary" data-size="sm" onClick={onClose}>
            {t('cat4.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
