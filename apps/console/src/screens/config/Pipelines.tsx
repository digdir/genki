import {
  Alert,
  Button,
  Heading,
  Paragraph,
  Spinner,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { PipelineRun, ValidationProblem } from '../../types';
import { ErrorState, Loading } from '../../states';
import { PipelineRuns } from './PipelineRuns';
import { Registry } from './Registry';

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

/** The run in execute's 202 answer: its id and status, when the answer holds them. */
const runOf = (body: unknown): Pick<PipelineRun, 'id' | 'status'> | undefined => {
  const run = body as Partial<PipelineRun> | null | undefined;
  return typeof run?.id === 'string' && typeof run.status === 'string'
    ? { id: run.id, status: run.status }
    : undefined;
};

const messagesOf = (problem: ValidationProblem | undefined) =>
  problem?.errors?.map((e) => e.message).join(' ') ?? '';

/**
 * Kjør. It is busy and sends nothing more while its request runs, so a double click starts one
 * run. A 409 is either ingestion not being available (the write-key notice) or a run the
 * pipeline already has, each with its own text.
 */
const Run = ({
  api,
  base,
  id,
  onStarted,
}: {
  api: ApiClient;
  base: string;
  id: string;
  onStarted: (run: Pick<PipelineRun, 'id' | 'status'> | undefined) => void;
}) => {
  const t = useT();
  const [reason, setReason] = useState('');
  const [state, setState] = useState<RunState>({ kind: 'idle' });
  // A ref, not the state: two clicks in one frame both see the state from before the first.
  const sending = useRef(false);
  const run = async () => {
    if (sending.current) return;
    sending.current = true;
    setState({ kind: 'busy' });
    try {
      const started = runOf(
        await api.configPost(
          `${base}/${encodeURIComponent(id)}/execute`,
          reason || t('config.ingestionDefaultReason'),
        ),
      );
      setState({ kind: started?.status === 'queued' ? 'queued' : 'started' });
      onStarted(started);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const problem = error.problem as ValidationProblem | undefined;
        const unavailable = problem?.errors?.some((e) => e.path === 'backend') ?? false;
        setState({
          kind: unavailable ? 'unavailable' : 'conflict',
          reason: messagesOf(problem) || (problem?.title ?? ''),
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
        label={t('config.ingestionReasonLabel')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <Button
        variant="secondary"
        data-size="sm"
        className="align-start"
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => void run()}
      >
        {busy ? <Spinner aria-hidden data-size="xs" /> : null}
        {t('config.run')}
      </Button>
      {state.kind === 'unavailable' ? (
        <Alert data-color="info" data-size="sm" role="status">
          <Heading level={5} data-size="2xs">
            {t('config.writeKeyNotice')}
          </Heading>
          <Paragraph data-size="sm">
            {t('config.ingestionBlocked')}
            {state.reason ? ` (${state.reason})` : ''}
          </Paragraph>
        </Alert>
      ) : null}
      {state.kind === 'conflict' ? (
        <Alert data-color="warning" data-size="sm" role="status">
          {t('config.ingestionConflict')}
          {state.reason ? ` (${state.reason})` : ''}
        </Alert>
      ) : null}
      {state.kind === 'started' ? (
        <Alert data-color="success" data-size="sm" role="status">
          {t('config.ingestionStarted')}
        </Alert>
      ) : null}
      {state.kind === 'queued' ? (
        <Alert data-color="info" data-size="sm" role="status">
          {t('config.ingestionQueued')}
        </Alert>
      ) : null}
      {state.kind === 'failed' ? (
        <Alert data-color="danger" data-size="sm" role="alert">
          {t('config.ingestionFailed')}
        </Alert>
      ) : null}
    </div>
  );
};

/** Kjør and the pipeline's runs; a run started here shows in the list at once, opened. */
const PipelineDetail = ({ api, base, id }: { api: ApiClient; base: string; id: string }) => {
  const [started, setStarted] = useState(0);
  const [startedRun, setStartedRun] = useState<string>();
  return (
    <>
      <Run
        api={api}
        base={base}
        id={id}
        onStarted={(run) => {
          setStartedRun(run?.id);
          setStarted((n) => n + 1);
        }}
      />
      <PipelineRuns
        api={api}
        base={base}
        id={id}
        started={started}
        {...(startedRun ? { startedRun } : {})}
      />
    </>
  );
};

export const Pipelines = ({ api, base }: { api: ApiClient; base: string }) => {
  const t = useT();
  const [state, retry] = useAsync((signal) => api.configList(base, signal), [api, base]);
  if (state.status === 'loading')
    return <Loading label={t('config.loadingPipelines')} shape="list" onRetry={retry} />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  const backend = state.data.backend;
  return (
    <section className="stack-sm" aria-label={t('config.ingestion')}>
      <Heading level={4} data-size="2xs">
        {t('config.ingestion')}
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
        label={t('config.pipelines')}
        paths={{
          list: base,
          create: base,
          item: (id) => `${base}/${encodeURIComponent(id)}`,
          history: (id) => `${base}/${encodeURIComponent(id)}/versions`,
        }}
        template={pipelineTemplate}
        describe={(p) => String((p.spec as { name?: string }).name ?? '')}
        detail={(p) => <PipelineDetail api={api} base={base} id={p.id} />}
      />
    </section>
  );
};
