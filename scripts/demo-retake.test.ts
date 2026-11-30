import { describe, expect, it } from 'vitest';
import type { CaptureLog, StepLog } from './demo-events.ts';
import { keptScores, retakeLinesOf, spliceArgs, spliceLog } from './demo-retake.ts';

const step = (say: string, start: number, end: number, file: string): StepLog => ({
  say,
  start,
  cue: start + 1,
  end,
  voice: { file, seconds: end - start - 1 },
  words: [{ text: say, at: 0.2, seconds: 1 }],
  landmarks: [],
  moves: [{ at: start + 0.5, seconds: 0.4, from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }],
  clicks: [{ at: start + 0.9, x: 10, y: 10 }],
  scrolls: [],
});

const log = (steps: StepLog[], seconds: number): CaptureLog => ({
  viewport: [1920, 1080],
  scale: 1.5,
  seconds,
  language: 'nb-NO',
  steps,
});

const old = log(
  [step('Først', 0, 10, 'a.mp3'), step('Så', 10, 20, 'b.mp3'), step('Til slutt', 20, 30, 'c.mp3')],
  31,
);

const fresh = log([step('Først', 0, 2, 'a.mp3'), step('Nå', 2, 9, 'd.mp3')], 9.5);

describe('splicing a retake into a film', () => {
  it('takes the retaken step from the new capture and keeps every other step from the old one', () => {
    const { cuts, log: spliced } = spliceLog(old, fresh, [2]);

    expect(cuts).toEqual([
      { from: 'old', start: 0, end: 10 },
      { from: 'new', start: 2, end: 9.5 },
      { from: 'old', start: 20, end: 31 },
    ]);
    expect(spliced.steps.map((s) => [s.say, s.voice.file, s.start, s.end])).toEqual([
      ['Først', 'a.mp3', 0, 10],
      ['Nå', 'd.mp3', 10, 17],
      ['Til slutt', 'c.mp3', 17.5, 27.5],
    ]);
    expect(spliced.seconds).toBe(28.5);
  });

  it('moves the pointer and the clicks of a spliced step with it, and leaves word times on the line', () => {
    const { log: spliced } = spliceLog(old, fresh, [2]);
    const moved = spliced.steps[1] as StepLog;

    expect(moved.moves[0]?.at).toBe(10.5);
    expect(moved.clicks[0]?.at).toBe(10.9);
    expect(moved.cue).toBe(11);
    expect(moved.words[0]?.at).toBe(0.2);
  });

  it('moves the typing and waits of a spliced step with it, so the cut still finds its dead time', () => {
    const typed = log(
      [
        step('Først', 0, 2, 'a.mp3'),
        {
          ...step('Nå', 2, 9, 'd.mp3'),
          typing: [{ at: 3, seconds: 2 }],
          waits: [{ at: 5.5, seconds: 1 }],
        },
      ],
      9.5,
    );
    const moved = spliceLog(old, typed, [2]).log.steps[1] as StepLog;

    expect(moved.typing).toEqual([{ at: 11, seconds: 2 }]);
    expect(moved.waits).toEqual([{ at: 13.5, seconds: 1 }]);
  });

  it('refuses a new capture that stopped before the last retaken step', () => {
    expect(() => spliceLog(old, fresh, [3])).toThrow(/reached step 2 of 3/);
  });

  it('cuts both captures in the order of the film and joins them without sound', () => {
    const args = spliceArgs(spliceLog(old, fresh, [2]).cuts, 'old.mp4', 'new.mp4', 'out.mp4');
    const graph = args[args.indexOf('-filter_complex') + 1];

    expect(graph).toBe(
      '[0:v]trim=start=0:end=10,setpts=PTS-STARTPTS[v0];[1:v]trim=start=2:end=9.5,setpts=PTS-STARTPTS[v1];[0:v]trim=start=20:end=31,setpts=PTS-STARTPTS[v2];[v0][v1][v2]concat=n=3:v=1:a=0[v]',
    );
    expect(args.slice(0, 5)).toEqual(['-y', '-i', 'old.mp4', '-i', 'new.mp4']);
    expect(args).toContain('-an');
    expect(args.at(-1)).toBe('out.mp4');
  });

  it('voices only the retaken lines', () => {
    expect(retakeLinesOf(['a', 'b', 'c', 'd'], [2, 4])).toEqual(['b', 'd']);
  });

  it('keeps the scores of the steps it did not take again', () => {
    expect(
      keptScores(
        [
          { step: 1, score: 0 },
          { step: 2, score: 40 },
        ],
        [{ step: 2, score: 5 }],
        [2],
      ),
    ).toEqual([
      { step: 1, score: 0 },
      { step: 2, score: 5 },
    ]);
  });
});
