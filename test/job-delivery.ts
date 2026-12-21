import { expect } from 'vitest';

/** Makes each awaited method call on `deps`, such as a blob store, a step of the run. */
export type Watch = <D extends object>(deps: D) => D;

export interface DeletedMidRun {
  /** Runs the job on the watched deps. */
  run: () => Promise<unknown>;
  /** Deletes the target as its owner would, on the unwatched deps. */
  deleteTarget: () => Promise<unknown>;
  /** Expects that nothing of the target is left. */
  check: () => unknown;
}

/** Delivers one message twice, expects the outcome of once, and returns it for the test to check. */
export const deliverTwice = async <M, R>(
  handler: (message: M) => Promise<unknown>,
  message: M,
  outcome: () => R | Promise<R>,
): Promise<R> => {
  await handler(message);
  // A copy, so an outcome the second delivery changes in place still differs.
  const once = structuredClone(await outcome());
  await handler(message);
  expect(await outcome(), 'a job delivered twice gives the outcome of once').toEqual(once);
  return once;
};

/** Runs a new scenario for each step of its job, with the target deleted right after that step. */
export const deleteAfterEachStep = async (
  scenario: (watch: Watch) => DeletedMidRun | Promise<DeletedMidRun>,
): Promise<string[]> => {
  const moments: string[] = [];
  for (let target = 0; ; target += 1) {
    let step = 0;
    let moment = target === 0 ? 'before the first step' : undefined;
    let running = false;
    const watch: Watch = (deps) =>
      new Proxy(deps, {
        get: (from, name) => {
          const value: unknown = Reflect.get(from, name, from);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            const result: unknown = Reflect.apply(value, from, args);
            // What the scenario itself sets up is no step of the job.
            if (!running || !(result instanceof Promise)) return result;
            return result.then(async (answer: unknown) => {
              step += 1;
              if (step === target) {
                moment = `after step ${step} (${String(name)})`;
                await job.deleteTarget();
              }
              return answer;
            });
          };
        },
      });
    const job = await scenario(watch);
    running = true;
    try {
      if (target === 0) await job.deleteTarget();
      await job.run();
      if (moment !== undefined) await job.check();
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`target deleted ${moment ?? 'never'}: ${reason}`, { cause });
    }
    if (moment === undefined) break;
    moments.push(moment);
  }
  if (moments.length < 2) throw new Error('the job took no step on what the scenario watches');
  return moments;
};
