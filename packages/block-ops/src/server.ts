import { applyToDefinition } from './apply.js';
import { applyOps } from './ops.js';
import { rebase } from './rebase.js';
import { parseSource, sameData } from './source.js';
import {
  OpError,
  type DraftEntry,
  type DraftState,
  type OpsRequest,
  type OpsResponse,
} from './types.js';

export interface ServedDraft {
  draft: string;
  revision: number;
  state: DraftState;
}

export type Answer =
  { response: OpsResponse; next?: ServedDraft; entry?: DraftEntry } | { invalid: OpError };

const publicEntry = ({ inverse: _inverse, ...entry }: DraftEntry): DraftEntry => entry;

export const answerOps = (
  current: ServedDraft,
  missed: readonly DraftEntry[],
  request: OpsRequest,
  author: { by: string; at: string },
): Answer => {
  if (request.draft !== current.draft) return { response: { ok: false, reason: 'gone' } };
  if (
    !Number.isInteger(request.revision) ||
    request.revision > current.revision ||
    request.revision < 0
  )
    return { invalid: new OpError('unknown-place', 'the revision is not one this draft has had') };
  const others = missed.filter((entry) => entry.revision > request.revision);
  if (others.length !== current.revision - request.revision)
    return {
      invalid: new OpError('unknown-place', 'the draft log does not reach back to that revision'),
    };
  const theirs = others.flatMap((entry) => entry.ops);
  try {
    let ops = request.ops;
    if (theirs.length > 0) {
      const undo = [...others].reverse().flatMap((entry) => entry.inverse ?? []);
      const base = applyToDefinition(current.state.definition, undo).definition;
      const merged = rebase(base, request.ops, theirs);
      if (merged.conflicts.length > 0)
        return {
          response: {
            ok: false,
            reason: 'conflict',
            revision: current.revision,
            source: current.state.source,
            definition: current.state.definition,
            conflicts: merged.conflicts,
            missed: others.map(publicEntry),
          },
        };
      ops = merged.ops;
    }
    const applied = applyOps(current.state, ops);
    const hinted =
      theirs.length === 0 && request.source !== undefined ? parseSource(request.source) : undefined;
    const sourceReplaced =
      hinted?.ok === true &&
      sameData(hinted.definition, applied.state.definition) &&
      request.source !== applied.state.source;
    const state = sourceReplaced
      ? { definition: applied.state.definition, source: request.source as string }
      : applied.state;
    const revision = current.revision + 1;
    const entry: DraftEntry = {
      revision,
      ops,
      sourceReplaced,
      ...(sourceReplaced ? { source: state.source } : {}),
      ...(request.client === undefined ? {} : { client: request.client }),
      by: author.by,
      at: author.at,
      inverse: applied.inverse,
    };
    return {
      response: {
        ok: true,
        draft: current.draft,
        revision,
        source: state.source,
        definition: state.definition,
        missed: others.map(publicEntry),
      },
      next: { draft: current.draft, revision, state },
      entry,
    };
  } catch (error) {
    if (error instanceof OpError) return { invalid: error };
    throw error;
  }
};
