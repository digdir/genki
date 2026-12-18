export interface WaitClock {
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
}

// Bounded by the clock, not by counting sleeps: a 20 ms timer takes about 31 ms on Windows.
export const waitWhile = async (
  busy: () => boolean,
  limitMs: number,
  stepMs: number,
  clock: WaitClock,
): Promise<void> => {
  const until = clock.now() + limitMs;
  while (busy() && clock.now() < until) await clock.sleep(stepMs);
};
