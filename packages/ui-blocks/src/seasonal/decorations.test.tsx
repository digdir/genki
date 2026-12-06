// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sources } from '../sources/Sources.js';
import { Welcome } from '../welcome/Welcome.js';
import { ChristmasLights, ChristmasShown, SeasonalTree } from './Decorations.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const trees = () => document.querySelectorAll('svg.christmas-tree');

describe('julepynt in the blocks', () => {
  it('twinkles every string of lights in step', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 10, 12));
    render(<ChristmasLights />);
    act(() => vi.advanceTimersByTime(400));
    render(<ChristmasLights />);
    for (const ms of [600, 900, 1300]) {
      act(() => vi.advanceTimersByTime(ms));
      const phases = [...document.querySelectorAll<HTMLElement>('.christmas-lights')].map(
        (lights) => lights.dataset.phase,
      );
      expect(phases[0]).toBeDefined();
      expect(phases[1]).toBe(phases[0]);
    }
  });

  it('draws a tree in the welcome and over «Ingen kilder ennå» only while julepynt is shown', () => {
    const blocks = (
      <>
        <Welcome name="Kari" />
        <Sources sources={[]} answerStatus="unasked" />
        <SeasonalTree />
      </>
    );
    render(blocks);
    expect(trees()).toHaveLength(0);
    cleanup();

    render(<ChristmasShown.Provider value>{blocks}</ChristmasShown.Provider>);
    expect(trees()).toHaveLength(3);
    expect(document.querySelector('.uib-welcome > .christmas-tree')).not.toBeNull();
    expect(document.querySelector('.uib-sources-empty > .christmas-tree')).not.toBeNull();
    expect([...trees()].every((tree) => tree.getAttribute('aria-hidden') === 'true')).toBe(true);
  });

  it('draws no tree over a failed or empty answer’s sources', () => {
    render(
      <ChristmasShown.Provider value>
        <Sources sources={[]} answerStatus="failed" />
        <Sources sources={[]} answerStatus="complete" />
      </ChristmasShown.Provider>,
    );
    expect(trees()).toHaveLength(0);
  });
});
