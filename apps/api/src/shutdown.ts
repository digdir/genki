export interface Stoppable {
  stop(): void;
  drain(): Promise<void>;
}

export const inFlight = () => {
  const held = new Set<Promise<void>>();
  return {
    hold: (settled: Promise<void>) => {
      const kept = settled.catch(() => undefined).finally(() => held.delete(kept));
      held.add(kept);
    },
    drain: async () => {
      await Promise.all([...held]);
    },
  };
};

export const drainBeforeExit = async (
  kernel: Stoppable,
  cases: Pick<Stoppable, 'drain'>,
  graceMs: number,
  answers: Pick<Stoppable, 'drain'> = { drain: () => Promise.resolve() },
) => {
  kernel.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, graceMs);
    timer.unref?.();
  });
  try {
    await Promise.race([
      Promise.all([cases.drain(), kernel.drain().then(() => answers.drain())]),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
};
