import { useSyncExternalStore } from 'react';
import type { PlaygroundResult } from '../../api/playground';
import type { ServiceDefinition } from '../../data/service-definition';
import type { TimelineStep } from '../../types';
import type { DraftChange } from '../services/setup-diff';

export type TrySideKey = 'test' | 'inUse' | 'before';

export interface TrySide {
  edition: TrySideKey;
  status: 'running' | 'done' | 'failed';
  text: string;
  steps: TimelineStep[];
  model: string;
  runId?: string;
  result?: PlaygroundResult;
  retracted?: string;
  error?: string;
  refused?: boolean;
}

export interface TryAnswer {
  id: string;
  question: string;
  at: number;
  sides: Partial<Record<TrySideKey, TrySide>>;
  primary: TrySideKey;
  proposal?: boolean;
  setup?: string;
  changes?: DraftChange[];
}

export interface TryRequest {
  question: string;
  definition?: ServiceDefinition | undefined;
}

interface TryState {
  answers: TryAnswer[];
  requested?: TryRequest | undefined;
  trace?: string | undefined;
}

const states = new Map<string, TryState>();
const listeners = new Map<string, Set<() => void>>();
const empty: TryState = { answers: [] };

const emit = (key: string) => listeners.get(key)?.forEach((listen) => listen());

const write = (key: string, next: (state: TryState) => TryState) => {
  states.set(key, next(states.get(key) ?? empty));
  emit(key);
};

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, sorted(v)]),
        )
      : value;

export const setupKeyOf = (definition: unknown, files: Record<string, string> = {}) =>
  JSON.stringify(sorted({ definition, files }));

export const tryKey = (tenant: string, service: string) => `${tenant}/${service}`;

export const tryStore = {
  read: (key: string) => states.get(key) ?? empty,
  subscribe: (key: string, listen: () => void) => {
    const set = listeners.get(key) ?? new Set();
    set.add(listen);
    listeners.set(key, set);
    return () => {
      set.delete(listen);
    };
  },
  add: (key: string, answer: TryAnswer) =>
    write(key, (s) => ({ ...s, answers: [...s.answers, answer] })),
  side: (key: string, id: string, side: TrySideKey, change: (current: TrySide) => TrySide) =>
    write(key, (s) => ({
      ...s,
      answers: s.answers.map((a) => {
        const current = a.sides[side];
        return a.id === id && current
          ? { ...a, sides: { ...a.sides, [side]: change(current) } }
          : a;
      }),
    })),
  request: (key: string, question: string, definition?: ServiceDefinition) =>
    write(key, (s) => ({ ...s, requested: { question, definition } })),
  take: (key: string) => {
    const current = states.get(key);
    const requested = current?.requested;
    if (current && requested !== undefined) states.set(key, { ...current, requested: undefined });
    return requested;
  },
  showTrace: (key: string, runId: string) => write(key, (s) => ({ ...s, trace: runId })),
  traceShown: (key: string) => {
    const current = states.get(key);
    if (current?.trace !== undefined) states.set(key, { ...current, trace: undefined });
  },
  runOf: (key: string, runId: string) => {
    for (const answer of states.get(key)?.answers ?? [])
      for (const side of Object.values(answer.sides))
        if (side?.runId === runId) return { answer, side };
    return undefined;
  },
  clear: () => {
    states.clear();
    listeners.forEach((set) => set.forEach((listen) => listen()));
  },
};

export const useTryState = (key: string) =>
  useSyncExternalStore(
    (listen) => tryStore.subscribe(key, listen),
    () => tryStore.read(key),
  );

export const previousAnswer = (answers: TryAnswer[], answer: TryAnswer) =>
  answers
    .filter((a) => a.id !== answer.id && a.at < answer.at && a.question === answer.question)
    .at(-1);

export const questionKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export const sameQuestion = (a: string, b: string) => questionKey(a) === questionKey(b);
