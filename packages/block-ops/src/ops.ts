import { applyToDefinition } from './apply.js';
import { diffDefinitions } from './diff.js';
import { applySourceOps, parseSource, sourceWithIds } from './source.js';
import type { DraftState, Op, SourceProblem } from './types.js';

export const applyOps = (
  state: DraftState,
  ops: readonly Op[],
): { state: DraftState; inverse: Op[] } => {
  const { inverse } = applyToDefinition(state.definition, ops);
  return { state: applySourceOps(state, ops), inverse };
};

export type SourceDiff =
  { ok: true; state: DraftState; ops: Op[] } | { ok: false; problems: SourceProblem[] };

export const diffSource = (before: DraftState, text: string): SourceDiff => {
  const parsed = parseSource(text);
  if (!parsed.ok) return parsed;
  const state = sourceWithIds({ definition: parsed.definition, source: text });
  return { ok: true, state, ops: diffDefinitions(before.definition, state.definition) };
};

export const setProp = (name: string, schema?: unknown): Op => ({
  op: 'setField',
  path: ['spec', 'props', 'properties', name],
  ...(schema === undefined ? {} : { value: schema }),
});

export const setVariant = (name: string, variant?: unknown): Op => ({
  op: 'setField',
  path: ['spec', 'template', 'variants', name],
  ...(variant === undefined ? {} : { value: variant }),
});

export const setToken = (name: string, value?: string): Op => ({
  op: 'setField',
  path: ['spec', 'template', 'tokens', name],
  ...(value === undefined ? {} : { value }),
});
