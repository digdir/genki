import { Alert, Button, Paragraph, Switch } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import { useReason } from '../../reason';

/** The API's words as a sentence, capitalised and ending in a full stop. */
const sentence = (text: string) => {
  const capital = text.charAt(0).toLocaleUpperCase('nb') + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

export interface ListedPipeline {
  id: string;
  spec: Record<string, unknown> & { enabled?: boolean; source?: { kind?: string } };
  availability?: { available: boolean; reason?: string };
}

/** «Innlesing på» for a dataset's one pipeline, saved as enabled with a reason (issue 1436). */
export const PipelinePause = ({
  api,
  base,
  pipeline,
  onSaved,
}: {
  api: ApiClient;
  base: string;
  pipeline: ListedPipeline;
  onSaved: (enabled: boolean) => void;
}) => {
  const t = useT();
  const [stored, setStored] = useState(pipeline.spec.enabled !== false);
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
      const current = (await api.getJson(path)) as {
        version: number;
        spec: Record<string, unknown>;
      };
      await api.configSave(
        path,
        { ...current.spec, enabled },
        { reason: why, ifVersion: current.version },
      );
      setStored(enabled);
      onSaved(enabled);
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
        <Paragraph data-size="sm">{sentence(pipeline.availability.reason)}</Paragraph>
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
