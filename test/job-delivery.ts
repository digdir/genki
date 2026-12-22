import { expect } from 'vitest';

/** Makes each call in `deps` that returns a promise a step, not calls on what such a call answers with. */
export type Watch = <D extends object>(deps: D) => D;

export interface DeletedMidRun {
  /** Runs the job on the watched deps, and again when it fails on purpose to be tried again. */
  run: () => Promise<unknown>;
  /** Deletes the target as its owner would, on the unwatched deps. */
  deleteTarget: () => Promise<unknown>;
  /** Expects that nothing of the target is left. */
  check: () => unknown;
}

/** A copy of a message, as a queue delivers it, with what cannot be cloned, its signal, shared. */
const delivered = <M>(message: M): M => {
  if (message instanceof AbortSignal) return message;
  const plain =
    message !== null &&
    typeof message === 'object' &&
    Object.getPrototypeOf(message) === Object.prototype;
  if (!plain) return structuredClone(message);
  return Object.fromEntries(
    Object.entries(message).map(([key, value]) => [key, delivered(value)]),
  ) as M;
};

/** Delivers a message twice and expects the outcome of once; `outcome` returns plain data. */
export const deliverTwice = async <M, R>(
  handler: (message: M) => Promise<unknown>,
  message: M,
  outcome: () => R | Promise<R>,
): Promise<R> => {
  await handler(delivered(message));
  // A copy, so an outcome the second delivery changes in place still differs.
  const once = structuredClone(await outcome());
  await handler(delivered(message));
  expect(await outcome(), 'a job delivered twice gives the outcome of once').toEqual(once);
  return once;
};

/** An object to watch inside the deps: not a built-in such as a Date or a Uint8Array. */
const isWatchable = (value: unknown): value is object => {
  if (value === null || typeof value !== 'object') return false;
  const name = (value as { constructor?: { name?: string } }).constructor?.name ?? 'Object';
  return name === 'Object' || Reflect.get(globalThis, name) !== value.constructor;
};

/** `deps` with `settled` awaited after each call in it that returns a promise, fulfilled or not. */
const watched = <D extends object>(deps: D, settled: (name: string) => Promise<void>): D => {
  const calling = (call: object, self: unknown, name: string | symbol): object =>
    new Proxy(call, {
      apply: (target, _self, args) => {
        const result: unknown = Reflect.apply(target as () => unknown, self, args);
        if (result instanceof Promise) return result.finally(() => settled(String(name)));
        const streams = isWatchable(result) && Symbol.asyncIterator in result;
        return streams || (name === Symbol.asyncIterator && isWatchable(result))
          ? watched(result, settled)
          : result;
      },
    });
  if (deps instanceof Function) return calling(deps, undefined, deps.name) as D;
  return new Proxy(deps, {
    get: (from, name) => {
      const value: unknown = Reflect.get(from, name, from);
      if (typeof value === 'function') return calling(value, from, name);
      return isWatchable(value) ? watched(value, settled) : value;
    },
  });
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
    let undeleted: { cause: unknown } | undefined;
    const watch: Watch = (deps) =>
      watched(deps, async (name) => {
        // What the scenario itself sets up is no step of the job.
        if (!running) return;
        step += 1;
        if (step !== target) return;
        moment = `after step ${step} (${name})`;
        // Kept for after the run, since the job may catch it.
        await job.deleteTarget().catch((cause: unknown) => (undeleted = { cause }));
      });
    const job = await scenario(watch);
    running = true;
    try {
      if (target === 0) await job.deleteTarget();
      await job.run();
      if (undeleted) throw undeleted.cause;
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
