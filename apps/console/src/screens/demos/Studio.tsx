import {
  Alert,
  Button,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Popover,
} from '@digdir/designsystemet-react';
import {
  approvalUsd,
  demoBriefMaxChars,
  demoVoiceOf,
  demoVoices,
  filmCostUsd,
  filmPaletteOf,
  filmStyles,
  retakeCostUsd,
  voiceCostUsd,
  voiceNeedsApproval,
  type FilmStyle,
} from '@genai/contracts';
import { useFormat } from '@genai/i18n/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ApiError,
  type ApiClient,
  type DemoDetail,
  type DemoSpec,
  type DirectorChange,
  type DirectorProposal,
  type LinePreview,
} from '../../api';
import { navigate, useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { EmptyState, ErrorState, Loading } from '../../states';
import { Flash } from '../../ui';
import { slugOf } from './Editor';
import {
  openRecordingOf,
  progressOf,
  sceneIdOf,
  sceneTitleOf,
  sceneTagOf,
  spokenSeconds,
  stageOf,
  stages,
  type Stage,
} from './scenes';
import {
  canRecord,
  clock,
  ServiceAppPicker,
  startPathOf,
  editHref,
  editionsOf,
  failureText,
  hasFile,
  isOpen,
  problemText,
  progressText,
  queueing,
  recordingHref,
  soundHref,
  specOnly,
  stepsDone,
  useActions,
  useFileUrl,
  useOnce,
  workflowUrl,
} from './shared';
import { Preview, SceneCard, type CanvasScene } from './StudioCanvas';
import {
  StudioChat,
  type ChatAction,
  type ChatChange,
  type ChatItem,
  type Chip,
} from './StudioChat';
import { hasEditList, useFilm } from './useFilm';

const pollMs = 3000;
const linePollMs = 1500;

const stageLabel: Record<Stage, PlainKey> = {
  idea: 'studio.pathIdea',
  scenes: 'studio.pathScenes',
  recording: 'studio.pathRecording',
  film: 'studio.pathFilm',
};

const styleLabel: Record<FilmStyle, PlainKey> = {
  digdir: 'studio.lookDigdir',
  walkthrough: 'studio.lookWalkthrough',
};

const draftInvalidType = 'urn:genai:problem:demo-draft-invalid';

const lengths = [
  { label: 'studio.length30', seconds: 30 },
  { label: 'studio.length60', seconds: 60 },
  { label: 'studio.length120', seconds: 120 },
  { label: 'studio.length180', seconds: 180 },
  { label: 'studio.length300', seconds: 300 },
] as const;

const apps = [
  { label: 'studio.appPortal', app: 'portal' },
  { label: 'studio.appConsole', app: 'console' },
  { label: 'studio.appServiceApp', app: 'service-app' },
] as const;

const sceneChips = ['studio.chipShorter', 'studio.chipPlainer', 'studio.chipFormal'] as const;
const boardChips = [
  'studio.chipShorterStart',
  'studio.chipFormalTone',
  'studio.chipPlainer',
] as const;
const filmChips = ['studio.chipShorterStart', 'studio.chipMusic', 'studio.chipCalmer'] as const;

const handoff = new Map<string, ChatItem[]>();

const usdOf = (f: ReturnType<typeof useFormat>, value: number) =>
  f.number(value, { maximumFractionDigits: 2, minimumFractionDigits: 2 });

const Path = ({ stage }: { stage: Stage }) => {
  const t = useT();
  const at = stages.indexOf(stage);
  return (
    <ol className="dstudio-path" aria-label={t('studio.progress')}>
      {stages.map((s, i) => (
        <li key={s} className={i < at ? 'is-done' : i === at ? 'is-now' : undefined}>
          <span className="dstudio-dot" aria-hidden="true" />
          {t(stageLabel[s])}
          {i <= at ? (
            <span className="visually-hidden">
              {`, ${i < at ? t('studio.pathDone') : t('studio.pathNow')}`}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
};

const Head = ({
  title,
  stage,
  look,
  actions,
}: {
  title: string;
  stage: Stage;
  look?: ReactNode;
  actions?: ReactNode;
}) => {
  const t = useT();
  return (
    <header className="dstudio-head">
      <a className="dstudio-crumb" href="#/demos">
        {t('demos.title')}
      </a>
      <span className="dstudio-crumb" aria-hidden="true">
        /
      </span>
      <Heading level={1} data-size="2xs" className="dstudio-title">
        {title}
      </Heading>
      <Path stage={stage} />
      <span className="grow" />
      {look}
      {actions}
    </header>
  );
};

const RecordsOn = ({ target }: { target: NonNullable<DemoDetail['serviceApp']> }) => {
  const t = useT();
  return 'hostname' in target ? (
    <span className="dstudio-host">{t('demos.recordsOn', { hostname: target.hostname })}</span>
  ) : (
    <span className="dstudio-host is-bad">{target.message}</span>
  );
};

const EmptyBoard = () => {
  const t = useT();
  return (
    <div className="dboard-empty">
      <strong>{t('studio.scenesComing')}</strong>
      <span>{t('studio.scenesComingText')}</span>
      <div className="dboard-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
};

export const NewStudio = ({ api }: { api: ApiClient }) => {
  const t = useT();
  const f = useFormat();
  const [length, setLength] = useState<number | undefined>(undefined);
  const [app, setApp] = useState<DemoSpec['app']>('portal');
  const [service, setService] = useState<string>();
  const needsService = app === 'service-app' && !service;
  const [items, setItems] = useState<ChatItem[]>([
    { key: 'hello', role: 'director', text: t('studio.ideaHello') },
  ]);
  const [busy, setBusy] = useState(false);
  const lengthLabel = lengths.find((l) => l.seconds === length)?.label;
  const appName = t(apps.find((a) => a.app === app)?.label ?? 'studio.appPortal');
  const briefSuffix = length ? `\n${t('studio.ideaBrief', { seconds: length })}` : '';
  const save = async (spec: DemoSpec) => {
    const base = (slugOf(spec.title) || 'ny-film').slice(0, 60);
    for (const id of [base, `${base}-2`, `${base}-3`]) {
      try {
        return await api.saveDemo(id, specOnly(spec), t('studio.reasonFromIdea'), 0);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
      }
    }
    throw new Error('no free address');
  };
  const send = async (text: string) => {
    const idea = text || t('studio.ideaDefault', { app: appName });
    const said: ChatItem = {
      key: 'idea',
      role: 'user',
      text: idea,
      note: lengthLabel ? `${t(lengthLabel)} · ${appName}` : appName,
    };
    setItems((all) => [...all, said, { key: 'typing', role: 'director', text: '', typing: true }]);
    setBusy(true);
    const brief = `${idea}${briefSuffix}`;
    try {
      const forService = app === 'service-app' && service ? { service } : {};
      const draft = await api.draftDemo(brief, {
        app,
        ...forService,
        ...(length && length >= 60 ? { minutes: Math.round(length / 60) } : {}),
      });
      const spec = { ...draft.spec, app, ...forService, path: startPathOf(app) };
      const saved = await save(spec);
      const seconds = spec.steps.reduce((sum, s) => sum + spokenSeconds(s.say), 0);
      handoff.set(saved.id, [
        items[0] ?? { key: 'hello', role: 'director', text: '' },
        said,
        {
          key: 'drafted',
          role: 'director',
          text: t('studio.drafted', { count: spec.steps.length, length: clock(seconds) }),
          changes: spec.steps.map((s, i) => ({ n: i + 1, after: sceneTitleOf(s) })),
          ...(draft.usage ? { costNok: draft.usage.costNok } : {}),
        },
      ]);
      navigate('/demos', { demo: saved.id });
    } catch (error) {
      const broken =
        error instanceof ApiError && error.problem?.type === draftInvalidType
          ? draftErrorLines(t, error.problem.errors ?? [])
          : undefined;
      setItems((all) => [
        ...all.filter((i) => !i.typing),
        {
          key: `failed-${all.length}`,
          role: 'director',
          text: broken?.length
            ? t('studio.draftInvalidRules')
            : broken
              ? t('studio.draftInvalid')
              : briefProblem(t, f.number, error, brief, 'studio.draftFailed'),
          ...(broken?.length ? { list: broken } : {}),
        },
      ]);
    } finally {
      setBusy(false);
    }
  };
  const chips: Chip[] = [
    ...lengths.map((l) => ({
      label: t(l.label),
      group: 'length' as const,
      pressed: l.seconds === length,
    })),
    ...apps.map((a) => ({ label: t(a.label), group: 'app' as const, pressed: a.app === app })),
  ];
  return (
    <div className="dstudio" data-size="sm">
      <Head
        title={t('studio.newFilm')}
        stage="idea"
        look={
          <a className="dstudio-advanced" href="#/demos?new=1&advanced=1">
            {t('studio.advanced')}
          </a>
        }
      />
      <div className="dstudio-body is-idea">
        <StudioChat
          items={items}
          chips={chips}
          placeholder={t('studio.ideaPlaceholder')}
          busy={busy || needsService}
          allowEmpty
          maxChars={demoBriefMaxChars - briefSuffix.length}
          onSend={(text) => void send(text)}
          onChip={(chip) => {
            const l = lengths.find((x) => t(x.label) === chip.label);
            if (l) setLength(l.seconds === length ? undefined : l.seconds);
            const a = apps.find((x) => t(x.label) === chip.label);
            if (a) setApp(a.app);
          }}
          onSelect={() => undefined}
          onClearScope={() => undefined}
        />
        <section className="dcanvas" aria-label={t('studio.canvas')}>
          {app === 'service-app' ? (
            <ServiceAppPicker
              api={api}
              id="dstudio-service"
              value={service}
              onChange={setService}
            />
          ) : null}
          <EmptyBoard />
        </section>
      </div>
    </div>
  );
};

const Look = ({
  demo,
  busy,
  onSave,
}: {
  demo: DemoDetail;
  busy: boolean;
  onSave: (change: Partial<DemoSpec> | 'no-music', reason: string) => void;
}) => {
  const t = useT();
  const style = demo.style ?? 'digdir';
  const language = demoVoiceOf(demo.voice)?.language ?? demo.language;
  const voices = demoVoices.filter((v) => v.language === language);
  const voiceName = demoVoiceOf(demo.voice)?.name ?? demo.voice;
  const chip = (label: string, pressed: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      className="dchat-chip"
      aria-pressed={pressed}
      disabled={busy}
      onClick={pressed ? undefined : onClick}
    >
      {label}
    </button>
  );
  return (
    <Popover.TriggerContext>
      <Popover.Trigger variant="secondary" data-size="sm" className="dstudio-look">
        <i
          className="dstudio-swatch"
          style={{ background: filmPaletteOf(style).accentBase }}
          aria-hidden="true"
        />
        {t(styleLabel[style])} · {voiceName}
      </Popover.Trigger>
      <Popover placement="bottom-end" data-size="sm">
        <div className="dstudio-look-pop">
          <Heading level={2} data-size="2xs">
            {t('studio.voice')}
          </Heading>
          <div className="dchat-chips">
            {voices.map((v) =>
              chip(v.name, v.id === demo.voice, () =>
                onSave(
                  { voice: v.id, language: v.language },
                  t('studio.reasonVoice', { voice: v.name }),
                ),
              ),
            )}
          </div>
          <a href={soundHref(demo.id)} className="small">
            {t('studio.hearVoices')}
          </a>
          <Heading level={2} data-size="2xs">
            {t('studio.look')}
          </Heading>
          <div className="dchat-chips">
            {filmStyles.map((s) =>
              chip(t(styleLabel[s]), s === style, () =>
                onSave({ style: s }, t('studio.reasonStyle', { style: t(styleLabel[s]) })),
              ),
            )}
          </div>
          <Heading level={2} data-size="2xs">
            {t('studio.music')}
          </Heading>
          <div className="dchat-chips">
            {chip(t('studio.musicPulse'), demo.music === 'pulse', () =>
              onSave(
                { music: 'pulse' },
                t('studio.reasonMusic', { music: t('studio.musicPulse') }),
              ),
            )}
            {chip(t('studio.musicNone'), !demo.music, () =>
              onSave('no-music', t('studio.reasonMusic', { music: t('studio.musicNone') })),
            )}
          </div>
          <a href={editHref(demo.id)} className="small">
            {t('studio.advanced')}
          </a>
        </div>
      </Popover>
    </Popover.TriggerContext>
  );
};

const DeleteDemo = ({
  api,
  demo,
  open,
  onClose,
}: {
  api: ApiClient;
  demo: DemoDetail;
  open: boolean;
  onClose: () => void;
}) => {
  const t = useT();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setError(undefined);
  }, [open]);
  const confirm = async () => {
    setBusy(true);
    try {
      await api.deleteDemo(demo.id, t('studio.reasonDelete'), demo.version);
      navigate('/demos');
    } catch (e) {
      setError(
        e instanceof ApiError && e.problem?.type === 'urn:genai:problem:recording-open'
          ? t('studio.deleteRecordingOpen')
          : e instanceof ApiError && e.status === 409
            ? t('demos.saveMoved')
            : t('studio.deleteFailed'),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      closeButton={t('common.close')}
      aria-labelledby="ddelete-h"
    >
      {open ? (
        <div className="stack">
          <Heading level={2} data-size="xs" id="ddelete-h">
            {t('studio.deleteTitle', { title: demo.title })}
          </Heading>
          <Paragraph data-size="sm">{t('studio.deleteText')}</Paragraph>
          {error ? <Alert data-color="danger">{error}</Alert> : null}
          <div className="actions-row">
            <Button data-color="danger" loading={busy} onClick={() => void confirm()}>
              {t('studio.deleteDemo')}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
};

const Share = ({
  api,
  demo,
  recording,
  open,
  onClose,
}: {
  api: ApiClient;
  demo: DemoDetail;
  recording: DemoDetail['recordings'][number] | undefined;
  open: boolean;
  onClose: () => void;
}) => {
  const t = useT();
  const actions = useActions(api);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      closeButton={t('common.close')}
      aria-labelledby="dshare-h"
      className="dshare"
    >
      <Flash message={actions.flash.message} />
      <div className="stack">
        <Heading level={2} data-size="xs" id="dshare-h">
          {t('studio.shareTitle')}
        </Heading>
        <Paragraph data-size="sm" className="muted">
          {t('studio.shareWho')}
        </Paragraph>
        <div className="actions-row">
          <Button data-size="sm" onClick={() => void actions.copy(demo.id)}>
            {t('demos.copyLink')}
          </Button>
          {recording ? (
            <Button
              data-size="sm"
              variant="secondary"
              onClick={() => void actions.download(recording, 'demo.mp4')}
            >
              {t('demos.downloadMp4')}
            </Button>
          ) : null}
          {recording && hasFile(recording, 'demo.srt') ? (
            <Button
              data-size="sm"
              variant="secondary"
              onClick={() => void actions.download(recording, 'demo.srt')}
            >
              {t('demos.downloadSrt')}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
};

const textFields = new Set(['say', 'chapter', 'title']);

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

type Translate = ReturnType<typeof useT>;

export const briefProblem = (
  t: Translate,
  formatNumber: (n: number) => string,
  error: unknown,
  sent: string,
  fallback: PlainKey,
): string => {
  if (!(error instanceof ApiError)) return t(fallback);
  if (error.status === 503) return t('studio.directorUnavailable');
  if (error.status === 429) return t('studio.draftBudget');
  if (error.status !== 400) return t(fallback);
  if (sent.trim().length > demoBriefMaxChars)
    return t('studio.briefTooLong', { max: formatNumber(demoBriefMaxChars) });
  const errors = error.problem?.errors ?? [];
  if (errors.some((e) => /key or token/.test(e.message))) return t('studio.briefHasKey');
  return t('studio.briefRefusedPlain');
};

const draftRules: { match: RegExp; rule: PlainKey }[] = [
  {
    match: /^(not a screen of the demo app|ikke en skjerm i demoappen)/,
    rule: 'studio.draftRuleScreen',
  },
  {
    match: /^(not a step of the stored demo|ikke et steg i den lagrede demoen)/,
    rule: 'studio.draftRuleKeep',
  },
  { match: /^(a draft has no links|et utkast har ingen lenker)/, rule: 'studio.draftRuleLink' },
  { match: /never a selector/, rule: 'studio.draftRuleFocus' },
  { match: /^Too big/, rule: 'studio.draftRuleTooLong' },
];

const cueOf = /(?:, and "(.{1,80})" is not|, og "(.{1,80})" er ikke det)$/;
const stepOf = /^steps\.(\d{1,2})(?:\.|$)/;
const shownLines = 6;

export const draftErrorLines = (
  t: Translate,
  errors: readonly { path?: string; message: string }[],
): string[] => {
  const lines = [
    ...new Set(
      errors.map((e) => {
        const found = cueOf.exec(e.message);
        const cue = found?.[1] ?? found?.[2];
        const rule = cue
          ? t('studio.draftRuleCue', { cue })
          : t(draftRules.find((r) => r.match.test(e.message))?.rule ?? 'studio.draftRuleOther');
        const step = stepOf.exec(e.path ?? '')?.[1];
        return step === undefined
          ? t('studio.draftRuleFilm', { rule })
          : t('studio.draftRuleScene', { n: Number(step) + 1, rule });
      }),
    ),
  ];
  return lines.length > shownLines
    ? [
        ...lines.slice(0, shownLines - 1),
        t('studio.draftRulesMore', { count: lines.length - shownLines + 1 }),
      ]
    : lines;
};

// Ends early, and leaves no timer, when the signal aborts.
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const stop = () => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      done();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

const StudioView = ({
  api,
  demo,
  chosen,
  retry,
}: {
  api: ApiClient;
  demo: DemoDetail;
  chosen: string | undefined;
  retry: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const editions = useMemo(() => editionsOf(demo.recordings), [demo.recordings]);
  const edition = editions.find((e) => e.recording.id === chosen) ?? editions.at(-1);
  const recording = edition?.recording;
  const open = openRecordingOf(demo);
  const anyOpen = demo.recordings.find(isOpen);
  const latest = demo.recordings
    .filter((r) => r.upTo === undefined && !isOpen(r) && r.status !== 'cancelled')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const stage = stageOf(demo, editions.length);
  const says = useMemo(() => demo.steps.map((s) => s.say), [demo.steps]);
  const film = useFilm(api, recording, says);
  const timeline = film.timeline;
  const timed = timeline !== undefined && timeline.lines.length === demo.steps.length;
  const recordedSays = useMemo(
    () =>
      timeline && hasEditList(recording)
        ? timeline.shots.map((s) => s.say)
        : film.cues.length === demo.steps.length
          ? film.cues.map((c) => c.text)
          : undefined,
    [timeline, recording, film.cues, demo.steps.length],
  );
  const changedSteps = new Set(recording?.changedSteps ?? []);
  const done = open ? stepsDone(open) : 0;
  const length = timed ? timeline.length : undefined;
  let at = 0;
  const scenes: CanvasScene[] = demo.steps.map((step, i) => {
    const n = i + 1;
    const from = timed ? (timeline.shots[i]?.at ?? at) : at;
    const next = timed ? (timeline.shots[i + 1]?.at ?? length ?? from) : undefined;
    const seconds = next !== undefined ? Math.max(next - from, 1) : spokenSeconds(step.say);
    at = from + seconds;
    return {
      n,
      id: sceneIdOf(step, i),
      step,
      title: sceneTitleOf(step),
      say: step.say,
      from,
      seconds,
      changed: recording !== undefined && changedSteps.has(n),
      recorded: recording !== undefined,
      progress: progressOf(open, n, done),
      canUndo: recordedSays?.[i] !== undefined && recordedSays[i] !== step.say,
    };
  });
  const total = scenes.reduce((sum, s) => Math.max(sum, s.from + s.seconds), 0);
  const [selected, setSelected] = useState<number | undefined>();
  const [sharing, setSharing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [flash, setFlash] = useState<{ text: string; color?: 'danger' } | undefined>();
  const [pendingItems, setPendingItems] = useState<ChatItem[]>([]);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState<ReadonlySet<number>>(new Set());
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pending, once] = useOnce((error) =>
    setFlash({ text: failureText(error, t), color: 'danger' }),
  );
  const [thread, refetchThread] = useAsync(
    (signal) => api.directorThread(demo.id, signal),
    [api, demo.id],
  );
  const refresh = () => {
    retry();
    refetchThread();
  };

  useEffect(() => {
    if (!anyOpen) return;
    const timer = setInterval(() => {
      void api
        .recording(anyOpen.id)
        .catch(() => undefined)
        .then(retry);
    }, pollMs);
    return () => clearInterval(timer);
  }, [anyOpen?.id, api, retry]);

  const usd = (value: number) => usdOf(f, value);
  const filmEstimate = filmCostUsd(says, demo.voice);
  const filmCap = approvalUsd(filmEstimate);
  const filmVoice = recording?.voice ?? demo.voice;
  const retakeVoiced = recording?.narrated !== false && voiceNeedsApproval(filmVoice);
  const retakeEstimate = (ns: number[]) =>
    retakeCostUsd(
      ns.map((n) => says[n - 1] ?? ''),
      filmVoice,
    );
  const changed = scenes.filter((s) => s.changed).map((s) => s.n);
  const canRetake =
    canRecord(demo.recorder) &&
    hasEditList(recording) &&
    recording?.steps === demo.steps.length &&
    !anyOpen;

  const recordFilm = () =>
    once(async () => {
      const estimate = filmEstimate;
      const cap = filmCap;
      const reason = t('studio.reasonRecord', { usd: usd(estimate), cap });
      if (!demo.storyboard?.approved) await api.approveStoryboard(demo.id, reason, demo.version);
      await queueing(t, () => api.requestRecording(demo.id, reason, undefined, cap));
      setFlash(undefined);
      retry();
    });
  const trySilently = () =>
    once(async () => {
      await queueing(t, () =>
        api.requestRecording(demo.id, t('studio.reasonSilent'), demo.steps.length),
      );
      setFlash(undefined);
      retry();
    });
  const retake = (ns: number[]) =>
    once(async () => {
      if (!recording) return;
      const estimate = retakeEstimate(ns);
      const cap = approvalUsd(estimate);
      await queueing(t, () =>
        api.requestRetake(
          demo.id,
          t('studio.reasonRetake', { scenes: ns.join(', '), usd: usd(estimate), cap }),
          recording.id,
          ns,
          retakeVoiced ? cap : undefined,
        ),
      );
      setFlash(undefined);
      retry();
    });
  const cancel = () =>
    once(async () => {
      if (!open) return;
      await api.cancelRecording(open.id, t('studio.reasonCancel'));
      retry();
    });
  const saveScene = (scene: CanvasScene, say: string) =>
    void (async () => {
      try {
        await api.saveScene(
          demo.id,
          scene.id,
          { say },
          t('studio.reasonLine', { n: scene.n }),
          sceneTagOf(scene.step, scene.id, demo),
        );
      } catch (error) {
        retry();
        const text =
          error instanceof ApiError && error.status === 409
            ? t('demos.saveMoved')
            : (problemText(error, t) ?? failureText(error, t));
        setFlash({ text, color: 'danger' });
        return;
      }
      setFlash(undefined);
      retry();
    })();
  const undoScene = (scene: CanvasScene) => {
    const before = recordedSays?.[scene.n - 1];
    if (before !== undefined) saveScene(scene, before);
  };
  const lineCostUsd = (say: string) =>
    voiceNeedsApproval(demo.voice) ? voiceCostUsd([say], demo.voice) : undefined;
  const play = async (preview: LinePreview, signal: AbortSignal) => {
    const url = URL.createObjectURL(await api.linePreviewAudio(preview.id, signal));
    if (signal.aborted) return URL.revokeObjectURL(url);
    const audio = new Audio(url);
    audio.onended = () => URL.revokeObjectURL(url);
    await audio.play()?.catch(() => URL.revokeObjectURL(url));
  };
  const listen = async (scene: CanvasScene, say: string) => {
    if (listening.has(scene.n)) return;
    const cost = lineCostUsd(say);
    setListening((all) => new Set(all).add(scene.n));
    try {
      let preview = await api.previewLine(
        demo.id,
        scene.id,
        say,
        t('studio.reasonListen', { n: scene.n }),
        cost === undefined ? undefined : approvalUsd(cost),
      );
      const signal = leaving.current.signal;
      for (let i = 0; preview.status === 'queued' && i < 120 && !signal.aborted; i++) {
        await sleep(linePollMs, signal);
        if (signal.aborted) break;
        preview = await api.linePreview(preview.id, signal);
      }
      if (signal.aborted) return;
      if (preview.status !== 'ready') throw new Error(preview.failure ?? 'not ready');
      await play(preview, signal);
    } catch (error) {
      if (leaving.current.signal.aborted) return;
      setFlash({
        text:
          error instanceof ApiError && error.status === 503
            ? t('studio.listenNoRecorder')
            : t('studio.listenFailed'),
        color: 'danger',
      });
    } finally {
      if (!leaving.current.signal.aborted)
        setListening((all) => {
          const next = new Set(all);
          next.delete(scene.n);
          return next;
        });
    }
  };
  const saveLook = (change: Partial<DemoSpec> | 'no-music', reason: string) =>
    once(async () => {
      await api.saveDemo(
        demo.id,
        specOnly(
          change === 'no-music' ? (({ music: _, ...rest }) => rest)(demo) : { ...demo, ...change },
        ),
        reason,
        demo.version,
      );
      retry();
    });
  const ask = async (text: string) => {
    if (asking) return;
    const scene = scenes.find((s) => s.n === selected);
    setAsking(true);
    setPendingItems([
      { key: 'me', role: 'user', text },
      { key: 'typing', role: 'director', text: '', typing: true },
    ]);
    try {
      const reply = await api.askDirector(
        demo.id,
        text,
        scene ? t('studio.reasonDirectorScene', { n: scene.n }) : t('studio.reasonDirector'),
        scene?.id,
      );
      const note = reply.refused?.length
        ? t('studio.directorRefused')
        : reply.skipped.length
          ? t('studio.directorSkipped', { count: reply.skipped.length })
          : undefined;
      if (note) setNotes((all) => ({ ...all, [reply.runId]: note }));
      setPendingItems([]);
      refresh();
    } catch (error) {
      setPendingItems([
        { key: 'me', role: 'user', text },
        {
          key: 'failed',
          role: 'director',
          text: briefProblem(t, f.number, error, text, 'studio.directorFailed'),
        },
      ]);
    } finally {
      setAsking(false);
    }
  };
  const undo = (runId: string) =>
    once(async () => {
      try {
        await api.undoChange(demo.id, runId, t('studio.reasonUndo'));
      } catch (error) {
        refresh();
        if (error instanceof ApiError && error.status === 409) {
          setFlash({ text: t('studio.undoSuperseded'), color: 'danger' });
          return;
        }
        throw error;
      }
      setFlash(undefined);
      refresh();
    });

  const nOf = (sceneId: string | null) => {
    if (sceneId === null) return undefined;
    const i = demo.steps.findIndex((s, k) => sceneIdOf(s, k) === sceneId);
    return i >= 0 ? i + 1 : undefined;
  };
  const voiceName = demoVoiceOf(demo.voice)?.name ?? demo.voice;
  const greeting: ChatItem[] = handoff.get(demo.id) ?? [
    {
      key: 'hello',
      role: 'director',
      text: edition ? t('studio.filmHello', { n: edition.n }) : t('studio.scenesHello'),
    },
  ];
  const changeOf = (c: DirectorChange): ChatChange => {
    const n = c.field === 'step' && c.position !== undefined ? c.position + 1 : nOf(c.sceneId);
    const where = n !== undefined ? { n } : {};
    if (c.field === 'step')
      return {
        id: c.id,
        ...where,
        after: c.after === null ? t('studio.sceneRemoved') : t('studio.sceneAdded'),
      };
    if (!textFields.has(c.field)) return { id: c.id, ...where, after: t('studio.otherChange') };
    const before = textOf(c.before);
    return { id: c.id, ...where, ...(before ? { before } : {}), after: textOf(c.after) };
  };
  const actionOf = (p: DirectorProposal, key: string): ChatAction | undefined => {
    if (p.kind === 'recording' && p.silent)
      return { key, label: t('studio.recordSilent'), run: trySilently };
    if (p.kind === 'recording')
      return {
        key,
        label: t('studio.recordFilm', { usd: usd(filmEstimate) }),
        title: t('studio.recordFilmTitle', { cap: filmCap }),
        run: () => recordFilm(),
      };
    const ns = (p.sceneIds ?? []).flatMap((id) => nOf(id) ?? []);
    if (!ns.length || !canRetake) return undefined;
    const estimate = retakeEstimate(ns);
    return {
      key,
      label: retakeVoiced
        ? t('studio.retakeScenes', { count: ns.length, usd: usd(estimate) })
        : t('studio.retakeScenesFree', { count: ns.length }),
      run: () => retake(ns),
    };
  };
  const newestDirector =
    thread.status === 'ready'
      ? thread.data.messages.findLast((m) => m.role === 'director')?.id
      : undefined;
  const fromThread: ChatItem[] =
    thread.status === 'ready'
      ? thread.data.messages.map((m, i) => {
          const asked = m.role === 'user' && m.sceneId ? nOf(m.sceneId) : undefined;
          const note = m.runId ? notes[m.runId] : undefined;
          const actions =
            canRecord(demo.recorder) && !anyOpen && m.id === newestDirector
              ? (m.proposals ?? []).flatMap((p, k) => actionOf(p, `${m.id}-${k}`) ?? [])
              : [];
          return {
            key: m.id || `m${i}`,
            role: m.role,
            text: m.text,
            ...(asked ? { note: t('studio.sceneN', { n: asked }) } : {}),
            ...(note ? { note } : {}),
            ...(m.changes?.length ? { changes: m.changes.map(changeOf) } : {}),
            ...(m.runId ? { runId: m.runId } : {}),
            ...(typeof m.costUsd === 'number'
              ? { costUsd: m.costUsd }
              : m.costNok !== undefined
                ? { costNok: m.costNok }
                : {}),
            ...(m.undone ? { undone: true } : {}),
            ...(actions.length ? { actions } : {}),
          };
        })
      : [];
  const status: ChatItem[] = open
    ? [
        {
          key: 'recording',
          role: 'director',
          text:
            open.status === 'queued'
              ? progressText(open, t, demo.recorder)
              : open.retakeSteps
                ? t('studio.retakeStarted', { scenes: open.retakeSteps.join(', ') })
                : t('studio.recordingStarted', { voice: voiceName }),
          ...(open.costCapUsd !== undefined
            ? { note: t('studio.capOf', { cap: open.costCapUsd }) }
            : {}),
        },
      ]
    : latest?.status === 'failed' && !latest.editOf
      ? [
          {
            key: 'failed',
            role: 'director',
            text: t('studio.stoppedAtScene', { n: latest.failure?.step ?? 0 }),
          },
        ]
      : [];
  const items = [...greeting, ...fromThread, ...status, ...pendingItems];

  const selectedScene = scenes.find((s) => s.n === selected);
  const chips: Chip[] = (
    selectedScene ? sceneChips : stage === 'film' ? filmChips : boardChips
  ).map((k) => ({ label: t(k) }));

  const primary = (() => {
    if (!canRecord(demo.recorder)) return null;
    if (stage === 'scenes')
      return (
        <Button
          data-size="sm"
          disabled={pending || Boolean(anyOpen)}
          title={t('studio.recordFilmTitle', { cap: filmCap })}
          onClick={recordFilm}
        >
          {t('studio.recordFilm', { usd: usd(filmEstimate) })}
        </Button>
      );
    if (stage === 'recording' && open)
      return (
        <>
          <Button data-size="sm" variant="tertiary" disabled={pending} onClick={cancel}>
            {t('studio.cancel')}
          </Button>
          <Button data-size="sm" disabled>
            {open.status === 'queued'
              ? t('studio.queued')
              : open.retakeSteps || open.editOf
                ? t('studio.retakingNow')
                : t('studio.recordingNow', {
                    n: Math.min(done + 1, open.steps),
                    steps: open.steps,
                  })}
          </Button>
        </>
      );
    return (
      <>
        {changed.length && canRetake ? (
          <Button
            data-size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => retake(changed)}
          >
            {retakeVoiced
              ? t('studio.retakeScenes', {
                  count: changed.length,
                  usd: usd(retakeEstimate(changed)),
                })
              : t('studio.retakeScenesFree', { count: changed.length })}
          </Button>
        ) : null}
        {!canRetake && !anyOpen ? (
          <Button
            data-size="sm"
            variant="secondary"
            disabled={pending}
            title={t('studio.recordFilmTitle', { cap: filmCap })}
            onClick={recordFilm}
          >
            {t('studio.recordAgain', { usd: usd(filmEstimate) })}
          </Button>
        ) : null}
        <Button data-size="sm" onClick={() => setSharing(true)}>
          {t('studio.share')}
        </Button>
      </>
    );
  })();

  const notices: ReactNode[] = [];
  if (!canRecord(demo.recorder))
    notices.push(
      <span key="workflow">
        {t('demos.workflowOnly', { id: demo.id })}{' '}
        <Link href={workflowUrl} target="_blank" rel="noreferrer">
          {t('demos.workflowLink')}
        </Link>
      </span>,
    );
  if (!open && latest?.status === 'failed' && !latest.editOf)
    notices.push(
      <span key="failed">
        {t('studio.stoppedAtScene', { n: latest.failure?.step ?? 0 })}{' '}
        <Link href={recordingHref(latest.id)}>{t('demos.seeFailure')}</Link>
      </span>,
    );

  const video = useFileUrl(api, recording?.id, recording ? 'demo.mp4' : undefined);
  const poster = useFileUrl(
    api,
    hasFile(recording, 'poster.jpg') ? recording?.id : undefined,
    'poster.jpg',
  );
  const select = (n: number | undefined) => setSelected(n);

  return (
    <div className="dstudio" data-size="sm">
      <Flash message={flash} />
      <Share
        api={api}
        demo={demo}
        recording={recording}
        open={sharing}
        onClose={() => setSharing(false)}
      />
      <DeleteDemo api={api} demo={demo} open={deleting} onClose={() => setDeleting(false)} />
      <Head
        title={demo.title}
        stage={stage}
        look={
          <>
            {demo.serviceApp ? <RecordsOn target={demo.serviceApp} /> : null}
            <Look demo={demo} busy={pending} onSave={saveLook} />
          </>
        }
        actions={
          <>
            {primary}
            <Button
              data-size="sm"
              variant="tertiary"
              data-color="danger"
              disabled={pending}
              onClick={() => setDeleting(true)}
            >
              {t('studio.deleteDemo')}
            </Button>
          </>
        }
      />
      <div className="dstudio-body">
        <StudioChat
          items={items}
          chips={chips}
          scope={
            selectedScene
              ? t('studio.sceneOf', { n: selectedScene.n, name: selectedScene.title })
              : undefined
          }
          placeholder={
            selectedScene
              ? t('studio.askScene', { n: selectedScene.n })
              : t('studio.askPlaceholder')
          }
          busy={asking}
          actionsDisabled={pending}
          onSend={(text) => void ask(text)}
          onChip={(chip) => void ask(chip.label)}
          onSelect={select}
          onClearScope={() => setSelected(undefined)}
          onUndo={undo}
        />
        <section className="dcanvas" aria-label={t('studio.canvas')}>
          {notices.length ? (
            <div className="dcanvas-notice" role="status">
              {notices}
            </div>
          ) : null}
          <Preview
            scenes={scenes}
            selected={selected}
            video={video.status === 'ready' ? video.url : undefined}
            poster={poster.status === 'ready' ? poster.url : undefined}
            cues={film.cues}
            label={edition ? t('studio.edition', { n: edition.n }) : t('studio.noRecording')}
            videoLabel={t('demos.videoLabel', { title: demo.title })}
            onSelect={select}
          />
          <div className="dboard-head">
            <Heading level={2} data-size="2xs">
              {t('studio.scenes')}
            </Heading>
            <span className="muted small">
              {t('studio.boardMeta', { count: scenes.length, length: clock(total) })}
            </span>
          </div>
          <div className="dboard">
            {scenes.map((scene) => (
              <SceneCard
                key={scene.id}
                api={api}
                recording={recording}
                scene={scene}
                selected={scene.n === selected}
                locked={scene.progress === 'busy'}
                retaking={Boolean(open?.retakeSteps)}
                retakeLabel={
                  canRetake
                    ? retakeVoiced
                      ? t('studio.retakeOne', { usd: usd(retakeEstimate([scene.n])) })
                      : t('studio.retakeOneFree')
                    : undefined
                }
                listenLabel={
                  listening.has(scene.n)
                    ? t('studio.listenWaiting')
                    : lineCostUsd(scene.say) !== undefined
                      ? t('studio.listenPriced', { usd: usd(lineCostUsd(scene.say) ?? 0) })
                      : t('studio.listen')
                }
                onSelect={() => select(scene.n)}
                onSave={(say) => saveScene(scene, say)}
                onListen={(say) => void listen(scene, say)}
                onUndo={() => undoScene(scene)}
                onRetake={canRetake ? () => retake([scene.n]) : undefined}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};

export const DemoStudio = ({
  api,
  id,
  recording,
}: {
  api: ApiClient;
  id: string;
  recording?: string | undefined;
}) => {
  const t = useT();
  const [state, retry] = useAsync((signal) => api.demo(id, signal), [api, id]);
  if (state.status === 'loading') return <Loading label={t('demos.loading')} />;
  if (state.status === 'error')
    return (state.error as { status?: number }).status === 404 ? (
      <EmptyState title={t('demos.notFoundTitle')}>
        <Paragraph>{t('demos.notFoundText')}</Paragraph>
      </EmptyState>
    ) : (
      <ErrorState error={state.error} onRetry={retry} />
    );
  return <StudioView api={api} demo={state.data} chosen={recording} retry={retry} />;
};
