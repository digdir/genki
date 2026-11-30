import { Button } from '@digdir/designsystemet-react';
import { approvalUsd, sampleCostUsd } from '@genai/contracts';
import { useFormat } from '@genai/i18n/react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient, type DemoVoiceSample, type DemoVoiceSamples } from '../../api';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { DialogError, ReasonDialog } from '../../ui';
import { canRecord } from './shared';

const recordingOpenType = 'urn:genai:problem:recording-open';

export interface VoiceSamplesState {
  samples: DemoVoiceSamples | undefined;
  refresh: () => void;
}

export const useVoiceSamples = (api: ApiClient | undefined): VoiceSamplesState => {
  const [state, retry] = useAsync(
    async (signal) => (api ? api.demoVoices(signal) : undefined),
    [api],
  );
  return { samples: state.status === 'ready' ? state.data : undefined, refresh: retry };
};

const play = (url: string) => {
  try {
    void new Audio(url).play()?.catch(() => undefined);
  } catch {
    return;
  }
};

export const VoiceSample = ({
  api,
  voice,
  name,
  samples,
}: {
  api: ApiClient;
  voice: string;
  name: string;
  samples: VoiceSamplesState;
}) => {
  const t = useT();
  const f = useFormat();
  const sample: DemoVoiceSample | undefined = samples.samples?.data.find((s) => s.voice === voice);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );
  if (!sample) return null;
  const estimate = sampleCostUsd(voice);
  const cap = approvalUsd(estimate);
  const price = {
    name,
    usd: f.number(estimate, { maximumFractionDigits: 2 }),
    cap: f.number(cap, { maximumFractionDigits: 2 }),
  };
  const makeLabel = sample.needsApproval
    ? t('demos.sampleMakePriced', price)
    : t('demos.sampleMake');

  const listen = async () => {
    setFailed(false);
    try {
      url.current ??= URL.createObjectURL(await api.voiceSample(voice));
      play(url.current);
    } catch {
      setFailed(true);
    }
  };

  if (sample.status === 'ready')
    return (
      <span className="voice-sample">
        <Button
          variant="secondary"
          data-size="sm"
          aria-label={t('studio.listenTo', { name })}
          onClick={() => void listen()}
        >
          {t('studio.listen')}
        </Button>
        {failed ? <span className="muted small">{t('demos.sampleFailed')}</span> : null}
      </span>
    );
  if (sample.status === 'queued')
    return <span className="voice-sample muted small">{t('demos.sampleQueued')}</span>;
  return (
    <span className="voice-sample">
      <span className="muted small">
        {sample.status === 'failed' ? t('demos.sampleRetry') : t('demos.sampleNone')}
      </span>
      {canRecord(samples.samples?.recorder) ? (
        <Button
          variant="tertiary"
          data-size="sm"
          aria-label={
            sample.needsApproval
              ? t('demos.sampleMakeOfPriced', price)
              : t('demos.sampleMakeOf', { name })
          }
          onClick={() => setAsking(true)}
        >
          {makeLabel}
        </Button>
      ) : null}
      <ReasonDialog
        open={asking}
        title={t('demos.sampleMakeTitle', { name })}
        text={sample.needsApproval ? t('demos.sampleMakePaid') : t('demos.sampleMakeFree')}
        confirmLabel={makeLabel}
        onClose={() => setAsking(false)}
        onConfirm={async (reason) => {
          try {
            await api.requestVoiceSample(voice, reason, sample.needsApproval ? cap : undefined);
          } catch (error) {
            if (error instanceof ApiError && error.problem?.type === recordingOpenType)
              throw new DialogError(t('demos.sampleRecorderBusy'));
            if (error instanceof ApiError && error.status === 409)
              throw new DialogError(t('demos.sampleExists'));
            if (error instanceof ApiError && error.status === 503)
              throw new DialogError(t('demos.recordingNotSetUp'));
            throw error;
          }
          setAsking(false);
          samples.refresh();
        }}
      />
    </span>
  );
};
