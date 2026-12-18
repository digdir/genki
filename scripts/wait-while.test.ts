import { describe, expect, it } from 'vitest';
import { waitWhile } from './wait-while.ts';

const coarseClock = (msPerSleep: number) => {
  let now = 0;
  let sleeps = 0;
  return {
    clock: {
      now: () => now,
      sleep: async () => {
        sleeps += 1;
        now += msPerSleep;
      },
    },
    elapsed: () => now,
    sleeps: () => sleeps,
  };
};

describe('waiting while the screen loads', () => {
  it('stops after the limit in real time, even when each 20 ms sleep takes 31 ms, as on Windows', async () => {
    const windows = coarseClock(31);
    await waitWhile(() => true, 12_000, 20, windows.clock);
    expect(windows.elapsed()).toBeLessThan(12_000 + 31);
    expect(windows.sleeps()).toBe(Math.ceil(12_000 / 31));
  });

  it('stops as soon as the screen is no longer busy', async () => {
    const clock = coarseClock(20);
    let busyFor = 3;
    await waitWhile(() => busyFor-- > 0, 12_000, 20, clock.clock);
    expect(clock.sleeps()).toBe(3);
  });

  it('does not sleep at all when the screen is not busy', async () => {
    const clock = coarseClock(20);
    await waitWhile(() => false, 12_000, 20, clock.clock);
    expect(clock.sleeps()).toBe(0);
  });
});
