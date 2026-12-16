import { Alert, Button, Paragraph, Switch } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import { useReason } from '../../reason';

export interface ListedPipeline {
  id: string;
  spec: Record<string, unknown> & { enabled?: boolean; source?: { kind?: string } };
  availability?: { available: boolean; reason?: string };
}

/**
 * «Innlesing på» for a dataset with one pipeline that is not an upload (issue 1436): saved as the
 * pipeline's enabled with a reason, on the pipeline read again, so nothing else in it changes.
 */
export const PipelinePause = ({
  api,
  base,
  pipeline,
  onSaved,
}: {
  api: ApiClient;
  base: string;
  pipeline: ListedPipeline;
  onSaved: () => void;
}) => {
  const t = useT();
  const stored = pipeline.spec.enabled !== false;
  const [enabled, setEnabled] = useState(stored);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const reason = useReason();
  const path = `${base}/${encodeURIComponent(pipeline.id)}`;
  const save = async () => {
    const why = reason.require();
    if (!why || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const current = (await api.getJson(path)) as { spec: Record<string, unknown> };
      await api.configSave(path, { ...current.spec, enabled }, { reason: why });
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack-sm" aria-label={t('config.ingestionOn')}>
      <Switch
        label={t('config.ingestionOn')}
        description={t('config.ingestionOnHelp')}
        checked={enabled}
        onChange={(e) => setEnabled(e.target.checked)}
      />
      {pipeline.availability?.available === false && pipeline.availability.reason ? (
        <Paragraph data-size="sm">{pipeline.availability.reason}</Paragraph>
      ) : null}
      {enabled !== stored ? (
        <>
          {reason.field(t('config.ingestionOnReason'))}
          <Button
            data-size="sm"
            className="align-start"
            loading={busy}
            aria-disabled={busy || undefined}
            onClick={() => void save()}
          >
            {t('config.save')}
          </Button>
        </>
      ) : null}
      {failed ? (
        <Alert data-color="danger" data-size="sm" role="alert">
          {t('config.ingestionOnFailed')}
        </Alert>
      ) : null}
    </section>
  );
};
