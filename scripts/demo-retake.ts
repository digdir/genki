import type { CaptureLog, StepLog } from './demo-events.ts';

export interface Cut {
  from: 'old' | 'new';
  start: number;
  end: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

const shifted = (step: StepLog, by: number): StepLog => ({
  ...step,
  start: round(step.start + by),
  ...(step.navigateAt !== undefined ? { navigateAt: round(step.navigateAt + by) } : {}),
  cue: round(step.cue + by),
  end: round(step.end + by),
  moves: step.moves.map((m) => ({ ...m, at: round(m.at + by) })),
  clicks: step.clicks.map((c) => ({ ...c, at: round(c.at + by) })),
  scrolls: step.scrolls.map((s) => ({ ...s, at: round(s.at + by) })),
  ...(step.typing ? { typing: step.typing.map((s) => ({ ...s, at: round(s.at + by) })) } : {}),
  ...(step.waits ? { waits: step.waits.map((s) => ({ ...s, at: round(s.at + by) })) } : {}),
});

export const lastRetaken = (retake: readonly number[]) => Math.max(0, ...retake);

export const spliceLog = (old: CaptureLog, fresh: CaptureLog, retake: readonly number[]) => {
  const last = lastRetaken(retake);
  if (fresh.steps.length < last)
    throw new Error(`The retake reached step ${fresh.steps.length} of ${last}`);
  const cuts: Cut[] = [];
  const steps: StepLog[] = [];
  let at = 0;
  for (const [i, kept] of old.steps.entries()) {
    const again = retake.includes(i + 1);
    const log = again ? fresh : old;
    const step = again ? (fresh.steps[i] as StepLog) : kept;
    const start = i === 0 ? 0 : step.start;
    const next = log.steps[i + 1];
    const end = next ? next.start : log.seconds;
    cuts.push({ from: again ? 'new' : 'old', start: round(start), end: round(end) });
    steps.push(shifted(step, at - start));
    at += end - start;
  }
  return { log: { ...old, seconds: round(at), steps }, cuts };
};

export const spliceArgs = (cuts: readonly Cut[], old: string, fresh: string, out: string) => {
  const trims = cuts.map(
    (c, i) =>
      `[${c.from === 'old' ? 0 : 1}:v]trim=start=${c.start}:end=${c.end},setpts=PTS-STARTPTS[v${i}]`,
  );
  const joined = `${cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${cuts.length}:v=1:a=0[v]`;
  return [
    '-y',
    '-i',
    old,
    '-i',
    fresh,
    '-filter_complex',
    [...trims, joined].join(';'),
    '-map',
    '[v]',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    out,
  ];
};

export const retakeLinesOf = <T>(steps: readonly T[], retake: readonly number[]) =>
  steps.filter((_, i) => retake.includes(i + 1));

export const keptScores = <T extends { step: number }>(
  old: readonly T[] | undefined,
  fresh: readonly T[],
  retake: readonly number[],
) =>
  [...(old ?? []).filter((l) => !retake.includes(l.step)), ...fresh].sort(
    (a, b) => a.step - b.step,
  );
