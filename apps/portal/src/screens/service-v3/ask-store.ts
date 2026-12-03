export type AskDecision = 'applied' | 'discarded';

type Decisions = Record<string, AskDecision>;

const byScope = new Map<string, Decisions>();
const listeners = new Set<() => void>();
const none: Decisions = {};

export const askDecisions = {
  read: (scope: string) => byScope.get(scope) ?? none,
  set: (scope: string, key: string, decision: AskDecision) => {
    byScope.set(scope, { ...(byScope.get(scope) ?? none), [key]: decision });
    listeners.forEach((listen) => listen());
  },
  subscribe: (listen: () => void) => {
    listeners.add(listen);
    return () => {
      listeners.delete(listen);
    };
  },
  clear: () => {
    byScope.clear();
    listeners.forEach((listen) => listen());
  },
};
