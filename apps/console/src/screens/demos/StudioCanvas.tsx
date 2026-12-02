import { Button } from '@digdir/designsystemet-react';
import { useEffect, useRef, useState } from 'react';
import type { ApiClient, DemoRecording, DemoStep } from '../../api';
import { useT } from '../../i18n';
import type { Cue } from './film';
import type { SceneProgress } from './scenes';
import { clock, hasFile, useFileUrl } from './shared';

export interface CanvasScene {
  n: number;
  id: string;
  step: DemoStep;
  title: string;
  say: string;
  from: number;
  seconds: number;
  changed: boolean;
  recorded: boolean;
  progress: SceneProgress | undefined;
  canUndo: boolean;
}

const Shot = ({ scene, caption }: { scene: CanvasScene; caption?: boolean | undefined }) => {
  const template = scene.step.scene?.template;
  const card = template === 'title' || template === 'close';
  return (
    <div className={`shot ${card ? 'is-card' : 'is-screen'}`}>
      {card ? (
        <strong className="shot-title">{scene.title}</strong>
      ) : (
        <>
          <span className="shot-name">{scene.title}</span>
          <span className="shot-app" aria-hidden="true">
            <i />
            <span>
              <b />
              <em />
              <em />
              <em />
            </span>
          </span>
        </>
      )}
      {caption ? <span className="shot-caption">{scene.say}</span> : null}
    </div>
  );
};

const Thumb = ({
  api,
  recording,
  scene,
}: {
  api: ApiClient;
  recording: DemoRecording | undefined;
  scene: CanvasScene;
}) => {
  const name = `step-${scene.n}.png`;
  const image = useFileUrl(
    api,
    hasFile(recording, name) ? recording?.id : undefined,
    hasFile(recording, name) ? name : undefined,
  );
  return image.status === 'ready' ? (
    <img src={image.url} alt="" className="shot-image" />
  ) : (
    <Shot scene={scene} />
  );
};

const PlayIcon = ({ playing }: { playing: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d={playing ? 'M4 2h3v12H4zM9 2h3v12H9z' : 'M4 2v12l10-6z'} fill="currentColor" />
  </svg>
);

const sceneAt = (scenes: CanvasScene[], at: number) =>
  scenes.findLast((s) => at >= s.from) ?? scenes[0];

export const Preview = ({
  scenes,
  selected,
  video,
  poster,
  cues,
  label,
  videoLabel,
  onSelect,
}: {
  scenes: CanvasScene[];
  selected: number | undefined;
  video: string | undefined;
  poster: string | undefined;
  cues: Cue[];
  label: string;
  videoLabel: string;
  onSelect: (n: number | undefined) => void;
}) => {
  const t = useT();
  const player = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = scenes.at(-1);
  const length = last ? last.from + last.seconds : 0;
  useEffect(() => {
    if (video || !playing) return;
    const started = performance.now() - now * 1000;
    const timer = setInterval(() => {
      const at = (performance.now() - started) / 1000;
      if (at >= length) {
        setNow(length);
        setPlaying(false);
      } else setNow(at);
    }, 100);
    return () => clearInterval(timer);
  }, [playing, video, length]);
  useEffect(() => {
    if (selected === undefined || playing) return;
    const scene = scenes.find((s) => s.n === selected);
    if (!scene) return;
    setNow(scene.from);
    if (player.current) player.current.currentTime = scene.from;
  }, [selected]);
  const shown =
    playing || selected === undefined ? sceneAt(scenes, now) : scenes.find((s) => s.n === selected);
  const cue = cues.find((c) => now >= c.from && now < c.to);
  const toggle = () => {
    const v = player.current;
    if (v) {
      if (v.paused) void v.play()?.catch(() => undefined);
      else v.pause();
      return;
    }
    if (!playing) {
      onSelect(undefined);
      if (now >= length - 0.1) setNow(0);
    }
    setPlaying(!playing);
  };
  const seek = (scene: CanvasScene) => {
    setNow(scene.from);
    if (player.current) player.current.currentTime = scene.from;
    onSelect(scene.n);
  };
  return (
    <div className="dpreview">
      <div className="dpreview-stage">
        {video ? (
          <video
            ref={player}
            src={video}
            poster={poster}
            playsInline
            preload="metadata"
            aria-label={videoLabel}
            onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onClick={toggle}
          />
        ) : shown ? (
          <Shot scene={shown} caption />
        ) : null}
        {video && cue ? <span className="shot-caption">{cue.text}</span> : null}
        {video ? null : <span className="dpreview-sketch">{t('studio.sketch')}</span>}
      </div>
      <div className="dpreview-transport">
        <button
          type="button"
          className="dpreview-play"
          aria-label={playing ? t('studio.pause') : t('demos.play')}
          onClick={toggle}
        >
          <PlayIcon playing={playing} />
        </button>
        <span className="dpreview-time num">
          {clock(now)} / {clock(length)}
        </span>
        <div className="dpreview-scrub" role="group" aria-label={t('studio.scrub')}>
          {scenes.map((s) => {
            const part = Math.max(0, Math.min(1, (now - s.from) / Math.max(s.seconds, 0.1)));
            return (
              <button
                key={s.n}
                type="button"
                style={{ flexGrow: Math.max(s.seconds, 1) }}
                className={`${s.n === selected ? 'is-selected' : ''}${s.changed ? ' is-changed' : ''}`}
                aria-label={t('studio.showScene', { n: s.n })}
                aria-pressed={s.n === selected}
                onClick={() => seek(s)}
              >
                <i style={{ width: `${part * 100}%` }} />
              </button>
            );
          })}
        </div>
        <span className="dpreview-label">{label}</span>
      </div>
    </div>
  );
};

const statusOf = (scene: CanvasScene, retaking: boolean) => {
  if (scene.progress === 'busy')
    return { key: retaking ? 'studio.retaking' : 'studio.recordingScene', tone: 'busy' } as const;
  if (scene.progress === 'waiting') return { key: 'studio.waiting', tone: '' } as const;
  if (scene.changed) return { key: 'studio.changed', tone: 'changed' } as const;
  if (scene.recorded || scene.progress === 'done')
    return { key: 'studio.recorded', tone: 'ok' } as const;
  return { key: 'studio.notRecorded', tone: '' } as const;
};

export const SceneCard = ({
  api,
  recording,
  scene,
  selected,
  locked,
  retaking,
  retakeLabel,
  listenLabel,
  onSelect,
  onSave,
  onListen,
  onUndo,
  onRetake,
}: {
  api: ApiClient;
  recording: DemoRecording | undefined;
  scene: CanvasScene;
  selected: boolean;
  locked: boolean;
  retaking: boolean;
  retakeLabel: string | undefined;
  listenLabel: string;
  onSelect: () => void;
  onSave: (say: string) => void;
  onListen: (say: string) => void;
  onUndo: () => void;
  onRetake: (() => void) | undefined;
}) => {
  const t = useT();
  const [text, setText] = useState(scene.say);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(scene.say);
  }, [scene.say]);
  const status = statusOf(scene, retaking);
  return (
    <article
      className={`scene-card${selected ? ' is-selected' : ''}`}
      aria-label={t('studio.sceneN', { n: scene.n })}
    >
      <button
        type="button"
        className="scene-thumb"
        aria-label={t('studio.showScene', { n: scene.n })}
        onClick={onSelect}
      >
        <Thumb api={api} recording={recording} scene={scene} />
      </button>
      <div className="scene-body">
        <div className="scene-top">
          <span className="scene-n">{scene.n}</span>
          <span className="scene-title">{scene.title}</span>
          <span className="num">{clock(scene.seconds)}</span>
        </div>
        <textarea
          className="scene-say"
          aria-label={t('studio.lineOfScene', { n: scene.n })}
          value={text}
          disabled={locked}
          rows={3}
          onFocus={() => {
            editing.current = true;
            onSelect();
          }}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            editing.current = false;
            const next = text.trim();
            if (next && next !== scene.say) onSave(next);
            else setText(scene.say);
          }}
        />
        {scene.progress === 'busy' ? (
          <div className="scene-bar" aria-hidden="true">
            <i />
          </div>
        ) : null}
        <div className="scene-foot">
          <span className={`scene-status${status.tone ? ` is-${status.tone}` : ''}`}>
            {t(status.key)}
          </span>
          <button type="button" className="mini-button" onClick={() => onListen(text)}>
            {listenLabel}
          </button>
          {scene.changed && !scene.progress && scene.canUndo ? (
            <button type="button" className="mini-button" onClick={onUndo}>
              {t('studio.undo')}
            </button>
          ) : null}
          {scene.changed && !scene.progress && onRetake && retakeLabel ? (
            <Button variant="secondary" data-size="sm" className="scene-retake" onClick={onRetake}>
              {retakeLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
};
