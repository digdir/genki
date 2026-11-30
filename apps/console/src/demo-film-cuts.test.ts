import { describe, expect, it } from 'vitest';
import { timelineOf, type FilmEdl, type FilmEvents } from './screens/demos/film';

const edl: FilmEdl = {
  steps: [{ step: 1, showAction: false, enter: 'cut', lead: 0.5, tail: 0.5 }],
  camera: [],
};

const eventsWith = (typing: { at: number; seconds: number }[]): FilmEvents => ({
  steps: [{ say: 'Hei.', start: 0, cue: 1, end: 10, voice: { seconds: 6 }, words: [], typing }],
});

describe('dead-time cuts on the timeline', () => {
  it('marks a cut inside a piece but not dead time trimmed from its start, like the render', () => {
    const cuts = timelineOf(
      edl,
      eventsWith([
        { at: 0, seconds: 2 },
        { at: 3, seconds: 2 },
      ]),
    ).cuts;

    expect(cuts).toHaveLength(1);
    expect(cuts[0]?.seconds).toBeCloseTo(1.2);
  });
});
