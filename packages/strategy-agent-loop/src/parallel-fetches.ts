import type { ToolCall } from '@genai/port-model';
import {
  parseArguments,
  plannedFetches,
  type PlannedFetch,
  type ToolEnvironment,
} from './tools.js';
import type { AgentRetrieval, FilterField, PartReadKind } from './workspace.js';

export const maxParallelFetches = 4;

const keyOf = (fetch: PlannedFetch) => {
  switch (fetch.op) {
    case 'search':
      return JSON.stringify([
        'search',
        fetch.queries,
        fetch.options.userIntent ?? null,
        fetch.options.filters ?? null,
        fetch.options.sources ?? null,
      ]);
    case 'read':
      return JSON.stringify(['read', fetch.chunkIds]);
    case 'range':
      return JSON.stringify(['range', fetch.document, fetch.from, fetch.to]);
    case 'parts':
      return JSON.stringify(['parts', fetch.chunkId, fetch.read, fetch.n, fetch.budget]);
  }
};

const withinBudget = (
  env: Pick<ToolEnvironment, 'workspace'>,
  planned: { name: string; fetches: PlannedFetch[] }[],
) => {
  const budget = env.workspace.budget();
  let searches = budget.searchesRemaining;
  let reads = budget.readsRemaining;
  return planned.flatMap(({ name, fetches }) => {
    if (fetches.length === 0) return [];
    if (name === 'search') return searches-- > 0 ? fetches : [];
    return reads-- > 0 ? fetches : [];
  });
};

const limiter = (most: number) => {
  let running = 0;
  const waiting: (() => void)[] = [];
  return <T>(run: () => Promise<T>): Promise<T> => {
    const go = () => {
      running += 1;
      return run().finally(() => {
        running -= 1;
        waiting.shift()?.();
      });
    };
    if (running < most) return go();
    return new Promise<T>((resolve, reject) => waiting.push(() => void go().then(resolve, reject)));
  };
};

export const parallelRetrieval = (
  env: Pick<ToolEnvironment, 'workspace' | 'retrieval' | 'dedupeReads'>,
  calls: ToolCall[],
  signal: AbortSignal,
): AgentRetrieval => {
  const { retrieval } = env;
  if (calls.length < 2) return retrieval;
  const planned = calls.map((call) => {
    const args = parseArguments(call.arguments);
    return { name: call.name, fetches: args.ok ? plannedFetches(env, call.name, args.value) : [] };
  });
  const fetches = withinBudget(env, planned);
  if (fetches.length < 2) return retrieval;
  const limited = limiter(maxParallelFetches);
  const started = new Map<string, Promise<unknown>[]>();
  const fetchOf = (fetch: PlannedFetch): Promise<unknown> => {
    switch (fetch.op) {
      case 'search':
        return retrieval.search(fetch.queries, fetch.options, signal);
      case 'read':
        return retrieval.read(fetch.chunkIds, signal);
      case 'range':
        return retrieval.readRange(fetch.document, fetch.from, fetch.to, signal);
      case 'parts':
        return retrieval.readParts
          ? retrieval.readParts(fetch.chunkId, fetch.read, fetch.n, fetch.budget, signal)
          : Promise.reject(new Error('this collection cannot read parts'));
    }
  };
  for (const fetch of fetches) {
    const promise = limited(() => fetchOf(fetch));
    promise.catch(() => undefined);
    const key = keyOf(fetch);
    started.set(key, [...(started.get(key) ?? []), promise]);
  }
  const take = <T>(fetch: PlannedFetch, run: () => Promise<T>): Promise<T> => {
    const found = started.get(keyOf(fetch))?.shift();
    return found ? (found as Promise<T>) : run();
  };
  const wrapped = Object.create(retrieval) as AgentRetrieval;
  wrapped.search = (
    queries: string[],
    options: { filters?: FilterField[]; userIntent?: string; sources?: string[] },
    s: AbortSignal,
  ) => take({ op: 'search', queries, options }, () => retrieval.search(queries, options, s));
  wrapped.read = (chunkIds: string[], s: AbortSignal) =>
    take({ op: 'read', chunkIds }, () => retrieval.read(chunkIds, s));
  wrapped.readRange = (document: string, from: number, to: number, s: AbortSignal) =>
    take({ op: 'range', document, from, to }, () => retrieval.readRange(document, from, to, s));
  const readParts = retrieval.readParts?.bind(retrieval);
  if (readParts)
    wrapped.readParts = (
      chunkId: string,
      read: PartReadKind,
      n: number,
      budget: number,
      s: AbortSignal,
    ) =>
      take({ op: 'parts', chunkId, read, n, budget }, () => readParts(chunkId, read, n, budget, s));
  return wrapped;
};
