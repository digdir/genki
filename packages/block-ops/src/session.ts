import { applyToDefinition } from './apply.js';
import { applyOps, diffSource } from './ops.js';
import { rebase, resolution } from './rebase.js';
import { applySourceOps, parseSource, sameData } from './source.js';
import type {
  Conflict,
  DraftEntry,
  DraftState,
  Op,
  OpsRequest,
  OpsResponse,
  SourceProblem,
} from './types.js';

export type SessionStatus =
  'saved' | 'saving' | 'offline' | 'conflict' | 'invalid' | 'refused' | 'gone';

export class OpsRefused extends Error {
  constructor(readonly reason: unknown) {
    super('the server refused the edits');
    this.name = 'OpsRefused';
  }
}

export interface SessionDraft {
  id: string;
  revision: number;
  state: DraftState;
}

export interface SessionOptions {
  draft: SessionDraft;
  send: (request: OpsRequest) => Promise<OpsResponse>;
  client?: string;
}

interface Group {
  ops: Op[];
  inverse: Op[];
  before: string;
  after: string;
  label?: string;
}

interface Inflight {
  ops: Op[];
  source?: string;
  base: DraftState;
}

const opsOf = (entries: DraftEntry[], client: string | undefined) =>
  entries
    .filter((entry) => client === undefined || entry.client !== client)
    .flatMap((entry) => entry.ops);

export const createDraftSession = (options: SessionOptions) => {
  const { send, client } = options;
  const draftId = options.draft.id;
  let confirmed = { revision: options.draft.revision, state: options.draft.state };
  let visible = confirmed.state;
  let inflight: Inflight | undefined;
  let buffer: Op[] = [];
  let bufferSource: string | undefined;
  let conflicts: Conflict[] = [];
  let problems: SourceProblem[] = [];
  let refusal: unknown;
  let status: SessionStatus = 'saved';
  const undoStack: Group[] = [];
  const redoStack: Group[] = [];
  const listeners = new Set<() => void>();

  const notify = () => listeners.forEach((listener) => listener());

  const settle = () => {
    if (status === 'gone') return;
    status =
      refusal !== undefined
        ? 'refused'
        : problems.length > 0
          ? 'invalid'
          : conflicts.length > 0
            ? 'conflict'
            : inflight || buffer.length > 0 || bufferSource !== undefined
              ? 'saving'
              : 'saved';
  };

  const push = (ops: Op[], next: DraftState, source?: string) => {
    refusal = undefined;
    buffer = [...buffer, ...ops];
    bufferSource = source;
    visible = next;
    settle();
    notify();
  };

  const record = (group: Group) => {
    undoStack.push(group);
    redoStack.length = 0;
  };

  const apply = (ops: Op[], label?: string) => {
    if (status === 'gone' || ops.length === 0) return;
    const before = visible.source;
    const result = applyOps(visible, ops);
    record({
      ops,
      inverse: result.inverse,
      before,
      after: result.state.source,
      ...(label ? { label } : {}),
    });
    push(ops, result.state);
  };

  const setSource = (text: string): SourceProblem[] => {
    if (status === 'gone') return [];
    const diffed = diffSource(visible, text);
    if (!diffed.ok) {
      problems = diffed.problems;
      settle();
      notify();
      return problems;
    }
    problems = [];
    if (diffed.state.source === visible.source) {
      settle();
      notify();
      return [];
    }
    const before = visible.source;
    const { inverse } = applyToDefinition(visible.definition, diffed.ops);
    record({ ops: diffed.ops, inverse, before, after: diffed.state.source, label: 'source' });
    push(diffed.ops, diffed.state, diffed.state.source);
    return [];
  };

  const step = (from: Group[], to: Group[], forward: boolean) => {
    const group = from.pop();
    if (!group || status === 'gone') return;
    const ops = forward ? group.ops : group.inverse;
    const exact = visible.source === (forward ? group.before : group.after);
    try {
      const { definition } = applyToDefinition(visible.definition, ops);
      const target = forward ? group.after : group.before;
      const parsed = exact ? parseSource(target) : undefined;
      const next =
        parsed?.ok && sameData(parsed.definition, definition)
          ? { definition, source: target }
          : applySourceOps(visible, ops);
      to.push(group);
      push(ops, next, next.source === target ? target : undefined);
    } catch {
      from.push(group);
      settle();
      notify();
    }
  };

  const keepText = (state: DraftState, text: string): DraftState => {
    const parsed = parseSource(text);
    return parsed.ok && sameData(parsed.definition, state.definition)
      ? { definition: state.definition, source: text }
      : state;
  };

  const rebaseLocal = (base: DraftState, server: DraftState, theirs: Op[], mine: Op[]) => {
    const rebased = rebase(base.definition, mine, theirs);
    conflicts = [...conflicts, ...rebased.conflicts];
    buffer = rebased.ops;
    try {
      visible = applyOps(server, buffer).state;
    } catch {
      buffer = [];
      visible = server;
    }
  };

  const flush = async (): Promise<void> => {
    if (inflight || status === 'gone' || refusal !== undefined) return;
    if (buffer.length === 0 && bufferSource === undefined) return;
    const base = confirmed.state;
    inflight = {
      ops: buffer,
      base,
      ...(bufferSource === undefined ? {} : { source: bufferSource }),
    };
    const sent = inflight;
    buffer = [];
    bufferSource = undefined;
    settle();
    notify();
    let response: OpsResponse;
    try {
      response = await send({
        draft: draftId,
        revision: confirmed.revision,
        ops: sent.ops,
        ...(sent.source === undefined ? {} : { source: sent.source }),
        ...(client === undefined ? {} : { client }),
      });
    } catch (error) {
      inflight = undefined;
      if (error instanceof OpsRefused) {
        refusal = error.reason;
        bufferSource = undefined;
        try {
          visible = applyOps(confirmed.state, buffer).state;
        } catch {
          buffer = [];
          visible = confirmed.state;
        }
        settle();
        notify();
        return;
      }
      buffer = [...sent.ops, ...buffer];
      if (sent.source !== undefined && buffer.length === sent.ops.length)
        bufferSource = sent.source;
      inflight = undefined;
      status = 'offline';
      notify();
      return;
    }
    inflight = undefined;
    if (!response.ok && response.reason === 'gone') {
      status = 'gone';
      notify();
      return;
    }
    const server = { definition: response.definition, source: response.source };
    const theirs = opsOf(response.missed, client);
    const pending = buffer;
    const pendingSource = bufferSource;
    confirmed = { revision: response.revision, state: server };
    if (response.ok && theirs.length === 0) {
      try {
        const next = applyOps(server, pending).state;
        visible = pendingSource === undefined ? next : keepText(next, pendingSource);
      } catch {
        rebaseLocal(server, server, [], pending);
      }
    } else if (response.ok) {
      bufferSource = undefined;
      const written = applyToDefinition(base.definition, sent.ops).definition;
      rebaseLocal({ definition: written, source: '' }, server, theirs, pending);
    } else {
      bufferSource = undefined;
      rebaseLocal(base, server, theirs, [...sent.ops, ...pending]);
    }
    settle();
    notify();
  };

  const receive = (entries: DraftEntry[]) => {
    if (inflight || status === 'gone') return;
    const fresh = entries
      .filter((entry) => entry.revision > confirmed.revision)
      .sort((a, b) => a.revision - b.revision);
    if (fresh.length === 0) return;
    let server = confirmed.state;
    let revision = confirmed.revision;
    for (const entry of fresh) {
      if (entry.revision !== revision + 1) break;
      const data = applyToDefinition(server.definition, entry.ops).definition;
      const parsed = entry.source === undefined ? undefined : parseSource(entry.source);
      server =
        parsed?.ok && entry.source !== undefined && sameData(parsed.definition, data)
          ? { definition: data, source: entry.source }
          : applySourceOps(server, entry.ops);
      revision = entry.revision;
    }
    const base = confirmed.state;
    const theirs = opsOf(
      fresh.filter((entry) => entry.revision <= revision),
      client,
    );
    confirmed = { revision, state: server };
    if (buffer.length === 0) visible = server;
    else {
      bufferSource = undefined;
      rebaseLocal(base, server, theirs, buffer);
    }
    settle();
    notify();
  };

  const resolve = (conflict: Conflict, choice: 'mine' | 'theirs') => {
    conflicts = conflicts.filter((known) => known !== conflict);
    const ops = resolution(conflict, choice);
    if (ops.length > 0) {
      try {
        const result = applyOps(visible, ops);
        record({
          ops,
          inverse: result.inverse,
          before: visible.source,
          after: result.state.source,
          label: 'resolve',
        });
        push(ops, result.state);
        return;
      } catch {
        conflicts = [...conflicts, { ...conflict, reason: 'invalid' }];
      }
    }
    settle();
    notify();
  };

  return {
    get state() {
      return visible;
    },
    get revision() {
      return confirmed.revision;
    },
    get draft() {
      return draftId;
    },
    get status() {
      return status;
    },
    get conflicts() {
      return conflicts;
    },
    get problems() {
      return problems;
    },
    get refusal() {
      return refusal;
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    get pending() {
      return buffer.length + (inflight?.ops.length ?? 0);
    },
    apply,
    setSource,
    undo: () => step(undoStack, redoStack, false),
    redo: () => step(redoStack, undoStack, true),
    flush,
    receive,
    resolve,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export type DraftSession = ReturnType<typeof createDraftSession>;
