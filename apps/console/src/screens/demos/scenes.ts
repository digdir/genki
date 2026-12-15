import { sceneName } from './film';
import type { DemoDetail, DemoRecording, DemoStep } from '../../api';
import { isOpen } from './shared';

export type Stage = 'idea' | 'scenes' | 'recording' | 'film';

export const stages: Stage[] = ['idea', 'scenes', 'recording', 'film'];

export const sceneIdOf = (step: DemoStep, i: number) => step.id ?? String(i + 1);

export const sceneTagOf = (step: DemoStep, id: string, demo: Pick<DemoDetail, 'sceneTags'>) =>
  step.version ?? demo.sceneTags?.[id] ?? '';

export const spokenSeconds = (say: string) =>
  Math.round(say.trim().split(/\s+/).filter(Boolean).length / 2.5) + 4;

export const sceneTitleOf = (step: DemoStep) => {
  const named = sceneName(step.scene);
  if (named) return named;
  if (step.chapter) return step.chapter;
  return step.say
    .split(/\s+/)
    .slice(0, 4)
    .join(' ')
    .replace(/[,.:;!?]$/, '');
};

export const openRecordingOf = (demo: DemoDetail) =>
  demo.recordings.find((r) => isOpen(r) && r.upTo === undefined);

export const stageOf = (demo: DemoDetail, editions: number): Stage => {
  if (openRecordingOf(demo)) return 'recording';
  return editions > 0 ? 'film' : 'scenes';
};

export type SceneProgress = 'waiting' | 'busy' | 'done';

export const progressOf = (
  recording: DemoRecording | undefined,
  n: number,
  done: number,
): SceneProgress | undefined => {
  if (!recording) return undefined;
  if (recording.retakeSteps) return recording.retakeSteps.includes(n) ? 'busy' : undefined;
  if (recording.editOf) return 'busy';
  if (recording.status === 'queued') return 'waiting';
  return n <= done ? 'done' : n === done + 1 ? 'busy' : 'waiting';
};
