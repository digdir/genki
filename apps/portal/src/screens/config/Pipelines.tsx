import { Alert, Heading, Paragraph, Tag, Textfield } from '@digdir/designsystemet-react';
import { useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { BusyButton } from '../../components/BusyButton';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import { Registry } from './Registry';

export const writeKeyNotice = 'Krever egen skrivenøkkel og en beslutning';

export const pipelineTemplate = {
  name: '',
  source: { kind: 'website', sitemap: 'https://', include: [], exclude: [] },
  parallelism: 2,
  enabled: true,
};

type RunState =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'conflict'; reason: string }
  | { kind: 'started' }
  | { kind: 'queued' }
  | { kind: 'failed' };

/** Kjør: busy and silent while its request runs; a 409 is the write-key notice or a run conflict. */
const Run = ({ api, base, id }: { api: ApiClient; base: string; id: string }) => {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const [reason, setReason] = useState('');
  const [state, setState] = useState<RunState>({ kind: 'idle' });
  // A ref, not the state: two clicks in one frame both see the state from before the first.
  const sending = useRef(false);
  const run = async () => {
    if (sending.current) return;
    sending.current = true;
    setState({ kind: 'busy' });
    try {
      const started = (await api.configPost(
        `${base}/${encodeURIComponent(id)}/execute`,
        reason || tRef.current('config.runReason'),
      )) as { status?: unknown } | null | undefined;
      setState({ kind: started?.status === 'queued' ? 'queued' : 'started' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const errors = error.problem?.errors;
        setState({
          kind: errors?.some((e) => e.path === 'backend') ? 'unavailable' : 'conflict',
          reason: errors?.map((e) => e.message).join(' ') ?? '',
        });
      } else setState({ kind: 'failed' });
    } finally {
      sending.current = false;
    }
  };
  const busy = state.kind === 'busy';
  return (
    <div className="stack-sm">
      <Textfield
        label={t('config.runReasonLabel')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <BusyButton
        variant="secondary"
        data-size="sm"
        className="align-start"
        busy={busy}
        busyLabel={t('config.runStarting')}
        onClick={() => void run()}
      >
        {t('config.runAction')}
      </BusyButton>
      {state.kind === 'unavailable' ? (
        <Alert data-color="info" data-size="sm" role="status">
          <Heading level={5} data-size="2xs">
            {t('config.writeKeyNotice')}
          </Heading>
          <Paragraph data-size="sm">
            {t('config.writeKeyBody')}
            {state.reason ? ` (${state.reason})` : ''}
          </Paragraph>
        </Alert>
      ) : null}
      {state.kind === 'conflict' ? (
        <Alert data-color="warning" data-size="sm" role="status">
          {t('config.runConflict')}
          {state.reason ? ` (${state.reason})` : ''}
        </Alert>
      ) : null}
      {state.kind === 'started' ? (
        <Alert data-color="success" data-size="sm" role="status">
          {t('config.runStarted')}
        </Alert>
      ) : null}
      {state.kind === 'queued' ? (
        <Alert data-color="info" data-size="sm" role="status">
          {t('config.runQueued')}
        </Alert>
      ) : null}
      {state.kind === 'failed' ? (
        <Alert data-color="danger" data-size="sm" role="alert">
          {t('config.runFailed')}
        </Alert>
      ) : null}
    </div>
  );
};

export const Pipelines = ({
  api,
  base,
  scope,
}: {
  api: ApiClient;
  base: string;
  scope: string;
}) => {
  const t = useT();
  const [state, retry] = useAsync((signal) => api.configList(base, signal), [api, base]);
  if (state.status === 'loading')
    return <Loading label={t('config.pipelinesLoading')} shape="list" onRetry={retry} />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  const backend = state.data.backend;
  return (
    <section className="stack-sm" aria-label={t('config.pipelinesTitle')}>
      <Heading level={4} data-size="2xs">
        {t('config.pipelinesTitle')}
      </Heading>
      {backend && !backend.available ? (
        <Paragraph data-size="sm">
          <Tag data-size="sm" data-color="info">
            {t('config.writeKeyNotice')}
          </Tag>
        </Paragraph>
      ) : null}
      <Registry
        api={api}
        scope={scope}
        label={t('config.pipelinesLabel')}
        paths={{
          list: base,
          create: base,
          item: (id) => `${base}/${encodeURIComponent(id)}`,
          history: (id) => `${base}/${encodeURIComponent(id)}/versions`,
        }}
        template={pipelineTemplate}
        describe={(p) => String((p.spec as { name?: string }).name ?? '')}
        detail={(p) => <Run api={api} base={base} id={p.id} />}
      />
    </section>
  );
};
