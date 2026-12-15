import { Label, Link, Paragraph, Select, Skeleton, Tag } from '@digdir/designsystemet-react';
import { useFormat, useLocale } from '@genai/i18n/react';
import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  type ApiClient,
  type Demo,
  type DemoApp,
  type DemoAudience,
  type DemoRecording,
  type DemoServiceApp,
  type DemoSpec,
  type RecorderMode,
} from '../../api';
import { useAsync } from '../../hooks';
import { useT, type PlainKey, type T } from '../../i18n';
import { personOf } from '../queue/lanes';
import { DialogError, useFlash } from '../../ui';

export type DemoState = 'ready' | 'outdated' | 'failed' | 'none';

export const states: DemoState[] = ['ready', 'outdated', 'failed', 'none'];

export const stateLabel: Record<DemoState, PlainKey> = {
  ready: 'demos.stateReady',
  outdated: 'demos.stateOutdated',
  failed: 'demos.stateFailed',
  none: 'demos.stateNone',
};

const stateColor: Record<DemoState, 'success' | 'warning' | 'danger' | 'neutral'> = {
  ready: 'success',
  outdated: 'warning',
  failed: 'danger',
  none: 'neutral',
};

export const appLabel: Record<DemoApp, PlainKey> = {
  portal: 'demos.appPortal',
  console: 'demos.appConsole',
  'service-app': 'demos.appServiceApp',
};

export const startPathOf = (app: DemoApp) => (app === 'portal' ? '/#/' : '/');

const nameOf = (name: DemoServiceApp['name'], locale: string) =>
  typeof name === 'string' ? name : locale === 'en' ? name.en : name.nb;

/** Picks the service whose hosted app a demo records, and says which hostname it records on. */
export const ServiceAppPicker = ({
  api,
  id,
  value,
  onChange,
}: {
  api: ApiClient;
  id: string;
  value: string | undefined;
  onChange: (service: string) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const [apps] = useAsync((signal) => api.demoServiceApps(signal), [api]);
  if (apps.status === 'loading')
    return (
      <Skeleton variant="rectangle" height="40px" aria-label={t('demos.serviceAppsLoading')} />
    );
  if (apps.status === 'error') return null;
  const { tenant, signIn, data } = apps.data;
  const note = !signIn
    ? t('demos.serviceAppsOff')
    : !tenant
      ? t('demos.serviceAppsNoTenant')
      : data.length === 0
        ? t('demos.serviceAppsNone')
        : undefined;
  if (!signIn || !tenant)
    return (
      <Paragraph data-size="sm">
        {signIn ? <Link href="#/demos?settings=1">{note}</Link> : note}
      </Paragraph>
    );
  if (note) return <Paragraph data-size="sm">{note}</Paragraph>;
  const chosen = data.find((a) => a.service === value);
  return (
    <div className="field">
      <Label htmlFor={id}>{t('demos.fieldService')}</Label>
      <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {chosen ? null : <Select.Option value="">{''}</Select.Option>}
        {data.map((a) => (
          <Select.Option key={a.service} value={a.service}>
            {`${nameOf(a.name, locale)} (${a.service})`}
          </Select.Option>
        ))}
      </Select>
      {chosen ? (
        <Paragraph data-size="sm">{t('demos.recordsOn', { hostname: chosen.hostname })}</Paragraph>
      ) : null}
    </div>
  );
};

export const audienceLabel: Record<DemoAudience, PlainKey> = {
  municipality: 'demos.audienceMunicipality',
  'state-agency': 'demos.audienceStateAgency',
  internal: 'demos.audienceInternal',
};

export const demoState = (demo: Demo, genkiVersion: string | null): DemoState => {
  if (demo.latest?.status === 'failed' && !demo.latest.editOf) return 'failed';
  if (!demo.recorded) return 'none';
  return genkiVersion && demo.recorded.genkiVersion !== genkiVersion ? 'outdated' : 'ready';
};

export const clock = (seconds: number) => {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

export const hasFile = (recording: DemoRecording | undefined, name: string) =>
  recording?.files.some((f) => f.name === name) ?? false;

export const stepsDone = (recording: Pick<DemoRecording, 'files'>) =>
  Math.max(
    0,
    ...recording.files.flatMap((f) => {
      const found = /^step-(\d{1,2})\.png$/.exec(f.name);
      return found ? [Number(found[1])] : [];
    }),
  );

export const canRecord = (recorder: RecorderMode | undefined) =>
  recorder === 'job' || recorder === 'scheduled';

export const isOpen = (recording: Pick<DemoRecording, 'status'>) =>
  recording.status === 'queued' || recording.status === 'running';

export const actorName = (actor: string | undefined, t: T) => personOf(actor, t);

export const demoHref = (id: string) => `#/demos?demo=${encodeURIComponent(id)}`;
export const recordingHref = (id: string) => `#/demos?recording=${encodeURIComponent(id)}`;
export const editHref = (id: string, step?: number) =>
  `#/demos?edit=${encodeURIComponent(id)}${step ? `&step=${step}` : ''}`;

export const soundHref = (id: string) => `#/demos?demo=${encodeURIComponent(id)}&sound=1`;

export const workflowUrl = 'https://github.com/digdir/genki/actions/workflows/demos.yml';

const demoLink = (id: string) =>
  `${window.location.origin}${window.location.pathname}${demoHref(id)}`;

const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

export const useActions = (api: ApiClient) => {
  const t = useT();
  const flash = useFlash();
  return {
    flash,
    download: async (recording: DemoRecording, name: string) => {
      try {
        save(await api.demoFile(recording.id, name), `${recording.demo}-${name}`);
      } catch {
        flash.show(t('demos.downloadFailed'), 'danger');
      }
    },
    copy: async (id: string) => {
      try {
        await navigator.clipboard.writeText(demoLink(id));
        flash.show(t('demos.linkCopied'));
      } catch {
        flash.show(t('demos.linkNotCopied'), 'danger');
      }
    },
  };
};

export const StateTag = ({ state }: { state: DemoState }) => {
  const t = useT();
  return (
    <Tag data-color={stateColor[state]} data-size="sm">
      {t(stateLabel[state])}
    </Tag>
  );
};

export const RecordingTag = () => {
  const t = useT();
  return (
    <Tag data-color="info" data-size="sm">
      {t('demos.stateRecording')}
    </Tag>
  );
};

export const progressText = (
  recording: DemoRecording,
  t: ReturnType<typeof useT>,
  recorder?: RecorderMode,
) =>
  recording.status === 'queued'
    ? t(recorder === 'scheduled' ? 'demos.recordingQueuedScheduled' : 'demos.recordingQueued')
    : t('demos.recordingProgress', { done: stepsDone(recording), steps: recording.steps });

export const Crumbs = ({ title, href }: { title?: string | undefined; href?: string }) => {
  const t = useT();
  return (
    <nav aria-label={t('demos.breadcrumb')} className="demo-crumbs">
      <Link href="#/demos">{t('demos.back')}</Link>
      {title ? (
        <>
          <span aria-hidden="true">/</span>
          {href ? <Link href={href}>{title}</Link> : <span aria-current="page">{title}</span>}
        </>
      ) : null}
    </nav>
  );
};

export type FileState =
  { status: 'loading' | 'missing' | 'error' } | { status: 'ready'; url: string };

export const useFileUrl = (
  api: ApiClient,
  recording: string | undefined,
  name: string | undefined,
) => {
  const [state, setState] = useState<FileState>({ status: 'loading' });
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!recording || !name) {
      setState({ status: 'missing' });
      return;
    }
    const controller = new AbortController();
    void api.demoFile(recording, name, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        const previous = current.current;
        current.current = URL.createObjectURL(blob);
        setState({ status: 'ready', url: current.current });
        if (previous) URL.revokeObjectURL(previous);
      },
      () => !controller.signal.aborted && setState({ status: 'error' }),
    );
    return () => controller.abort();
  }, [api, recording, name]);
  useEffect(
    () => () => {
      if (current.current) URL.revokeObjectURL(current.current);
    },
    [],
  );
  return state;
};

export const requestRecording = (
  api: ApiClient,
  id: string,
  reason: string,
  t: ReturnType<typeof useT>,
  upTo?: number,
  costCapUsd?: number,
) => queueing(t, () => api.requestRecording(id, reason, upTo, costCapUsd));

export const CostLine = ({ recording }: { recording: DemoRecording }) => {
  const t = useT();
  const f = useFormat();
  return recording.costCapUsd === undefined ? null : (
    <Paragraph data-size="sm" className="muted">
      {recording.costUsd === undefined
        ? t('demos.costApproved', { cap: recording.costCapUsd })
        : t('demos.costSpent', {
            spent: f.decimal(recording.costUsd, 2),
            cap: recording.costCapUsd,
          })}
    </Paragraph>
  );
};

export const HeardLines = ({ recording }: { recording: DemoRecording }) => {
  const t = useT();
  const f = useFormat();
  const weak = (recording.lines ?? []).filter((l) => l.score > 0);
  const { sound } = recording;
  if (!sound && !recording.lines?.length) return null;
  const none = t('demos.heardNone');
  const level = (v: number | undefined) => (v === undefined ? none : f.decimal(v, 1));
  return (
    <section aria-labelledby="recording-heard" className="stack">
      <Paragraph data-size="sm" className="muted" id="recording-heard">
        {[
          recording.lines?.length
            ? weak.length
              ? t('demos.heardWeak', { weak: weak.length, lines: recording.lines.length })
              : t('demos.heardClean', { lines: recording.lines.length })
            : '',
          sound
            ? t('demos.loudness', {
                voice: level(sound.voice),
                music: level(sound.music),
                mix: level(sound.mix),
              })
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
      </Paragraph>
      {weak.length ? (
        <ul className="muted">
          {weak.map((l) => (
            <li key={l.step}>
              {t('demos.heardLine', {
                step: l.step,
                score: l.score,
                missing: l.missing.join(', ') || none,
                extra: l.extra.join(', ') || none,
                takes: l.takes,
              })}
              {l.wordsPerSecond === undefined
                ? ''
                : ` ${t('demos.heardPace', { pace: f.decimal(l.wordsPerSecond, 1) })}`}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};

export const queueing = async (t: ReturnType<typeof useT>, send: () => Promise<DemoRecording>) => {
  try {
    return await send();
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.problem?.type === 'urn:genai:problem:storyboard-not-approved'
    )
      throw new DialogError(t('studio.storyboardNotApproved'));
    if (
      error instanceof ApiError &&
      error.problem?.type === 'urn:genai:problem:claim-without-source'
    )
      throw new DialogError(t('studio.claimsNeedSource'));
    if (error instanceof ApiError && error.status === 409)
      throw new DialogError(t('demos.recordingBusy'));
    if (error instanceof ApiError && error.status === 503)
      throw new DialogError(t('demos.recordingNotSetUp'));
    throw error;
  }
};

export interface Edition {
  n: number;
  recording: DemoRecording;
}

export const editionsOf = (recordings: DemoRecording[]): Edition[] =>
  recordings
    .filter((r) => r.status === 'recorded' && r.upTo === undefined)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((recording, i) => ({ n: i + 1, recording }));

export type Tone = 'ok' | 'warn' | 'bad';

export const toneOf = (score: number): Tone => (score === 0 ? 'ok' : score <= 3 ? 'warn' : 'bad');

export const scoreOf = (recording: DemoRecording | undefined, step: number) =>
  recording?.lines?.find((l) => l.step === step);

export const specOnly = (spec: DemoSpec): DemoSpec => ({
  title: spec.title,
  description: spec.description ?? '',
  audience: spec.audience ?? [],
  language: spec.language,
  voice: spec.voice,
  ...(spec.viewport ? { viewport: spec.viewport } : {}),
  app: spec.app,
  ...(spec.app === 'service-app' && spec.service ? { service: spec.service } : {}),
  path: spec.path,
  ...(spec.signedIn !== undefined ? { signedIn: spec.signedIn } : {}),
  ...(spec.ready ? { ready: spec.ready } : {}),
  ...(spec.intro ? { intro: spec.intro } : {}),
  ...(spec.outro ? { outro: spec.outro } : {}),
  ...(spec.respell ? { respell: spec.respell } : {}),
  ...(spec.music ? { music: spec.music } : {}),
  ...(spec.exampleData !== undefined ? { exampleData: spec.exampleData } : {}),
  ...(spec.scrub ? { scrub: spec.scrub } : {}),
  ...(spec.colorScheme ? { colorScheme: spec.colorScheme } : {}),
  ...(spec.style ? { style: spec.style } : {}),
  ...(spec.density ? { density: spec.density } : {}),
  ...(spec.claims ? { claims: spec.claims } : {}),
  steps: spec.steps.map((s) => ({
    ...(s.id ? { id: s.id } : {}),
    say: s.say,
    ...(s.do && s.do.length > 0 ? { do: s.do } : {}),
    ...(s.hold !== undefined ? { hold: s.hold } : {}),
    ...(s.chapter ? { chapter: s.chapter } : {}),
    ...(s.focus ? { focus: s.focus } : {}),
    ...(s.spoken ? { spoken: s.spoken } : {}),
    ...(s.scene ? { scene: s.scene } : {}),
    ...(s.page ? { page: s.page } : {}),
    ...(s.still ? { still: s.still } : {}),
    ...(s.music ? { music: s.music } : {}),
    ...(s.effect ? { effect: s.effect } : {}),
    ...(s.cardEffect ? { cardEffect: s.cardEffect } : {}),
  })),
});

export const problemText = (error: unknown, t: ReturnType<typeof useT>) => {
  if (error instanceof ApiError && error.status === 409) return t('demos.saveMoved');
  if (error instanceof ApiError && error.problem?.errors?.length)
    return `${t('demos.saveRefused')} ${error.problem.errors
      .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
      .join('; ')}`;
  return undefined;
};

export const failureText = (error: unknown, t: ReturnType<typeof useT>) =>
  error instanceof DialogError ? error.message : t('studio.saveFailed');

export const useOnce = (onError: (error: unknown) => void) => {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const once = (run: () => Promise<unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    void run()
      .catch(onError)
      .finally(() => {
        inFlight.current = false;
        setPending(false);
      });
  };
  return [pending, once] as const;
};
