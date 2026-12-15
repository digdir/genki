import { Alert, Button, Dialog, Heading, Paragraph, Textfield } from '@digdir/designsystemet-react';
import { useState } from 'react';
import {
  adoptOrigin,
  originUpdate,
  removeTechnique,
  rollbackTechnique,
  useTechniqueState,
  type Technique,
  type TechniqueVersion,
} from './store';
import { useTx } from './text';

type Action = 'update' | 'rollback' | 'archive';

const minReason = 10;

export const TechniqueActions = ({
  technique,
  versions,
  inUse,
}: {
  technique: Technique;
  versions: TechniqueVersion[];
  inUse: boolean;
}) => {
  const { t, d } = useTx();
  const store = useTechniqueState();
  const [open, setOpen] = useState<Action>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (technique.owner === 'digdir') return null;
  const update = originUpdate(store, technique);
  const previous = versions.filter((v) => v.version < technique.version).at(-1);
  const close = () => {
    setOpen(undefined);
    setReason('');
    setFailed(false);
  };
  const run = () => {
    setBusy(true);
    setFailed(false);
    const work =
      open === 'update'
        ? adoptOrigin(technique.id, reason)
        : open === 'rollback' && previous
          ? rollbackTechnique(technique.id, previous.version, reason)
          : removeTechnique(technique.id, reason);
    work.then(
      () => {
        setBusy(false);
        if (open === 'archive') window.location.hash = '#/building-blocks?type=technique';
        close();
      },
      () => {
        setBusy(false);
        setFailed(true);
      },
    );
  };
  const title =
    open === 'update'
      ? t('tech.updateFromDigdir', { version: update?.version ?? '' })
      : open === 'rollback'
        ? t('tech.rollbackTo', { version: previous?.version ?? '' })
        : t('tech.archive');
  return (
    <>
      {update ? (
        <Button variant="secondary" data-size="sm" onClick={() => setOpen('update')}>
          {t('tech.updateFromDigdir', { version: update.version })}
        </Button>
      ) : null}
      {previous ? (
        <Button variant="tertiary" data-size="sm" onClick={() => setOpen('rollback')}>
          {t('tech.rollbackTo', { version: previous.version })}
        </Button>
      ) : null}
      {inUse ? null : (
        <Button
          variant="tertiary"
          data-color="danger"
          data-size="sm"
          onClick={() => setOpen('archive')}
        >
          {t('tech.archive')}
        </Button>
      )}
      {open ? (
        <Dialog open modal closeButton={false} onClose={close} aria-labelledby="tq-act-h">
          <div className="stack-sm">
            <Heading level={2} data-size="xs" id="tq-act-h">
              {title}
            </Heading>
            <Paragraph data-size="sm">
              {t(`tech.${open}Line` as 'tech.updateLine', { name: d(technique.name) })}
            </Paragraph>
            <Textfield
              data-size="sm"
              label={t('tech.reasonLabel')}
              description={t('tech.reasonMin', { count: minReason })}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            {failed ? (
              <Alert data-color="danger" data-size="sm">
                {t('tech.saveFailed')}
              </Alert>
            ) : null}
            <div className="tq-actions">
              <Button
                data-size="sm"
                {...(open === 'archive' ? { 'data-color': 'danger' } : {})}
                disabled={busy || reason.trim().length < minReason}
                onClick={run}
              >
                {title}
              </Button>
              <Button variant="tertiary" data-size="sm" onClick={close}>
                {t('tech.cancel')}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
};
