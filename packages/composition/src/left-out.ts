import { leftOutList, maxLeftOut, maxLeftOutId, type Input, type Ref } from '@genai/contracts';
import type { InvocationContext, Strategy, UseOptions } from '@genai/kernel';
import { leaveOutDocuments, type KnowledgePort } from '@genai/port-knowledge';

/** The documents a person took out of their filter's selection, and the dataset they took them from. */
export interface LeftOutDocuments {
  documents: string[];
  /** The dataset the documents are in; every dataset of the service when left out. */
  dataset?: string;
}

type ReadLeftOut = { ok: true; leftOut?: LeftOutDocuments } | { ok: false };

/** Reads a left-out list with the limits every path that takes one keeps. */
const readLeftOut = (value: unknown): ReadLeftOut => {
  if (value === undefined) return { ok: true };
  const v = value as { documents?: unknown; dataset?: unknown } | null;
  if (typeof v !== 'object' || v === null) return { ok: false };
  if (v.dataset !== undefined && (typeof v.dataset !== 'string' || v.dataset === ''))
    return { ok: false };
  const list = leftOutList(v.documents);
  if (!list.ok) return { ok: false };
  if (list.ids.length === 0) return { ok: true };
  return {
    ok: true,
    leftOut: { documents: list.ids, ...(v.dataset === undefined ? {} : { dataset: v.dataset }) },
  };
};

/** The question's left-out list; a list past the limits fails the run, whichever way it came. */
export const leftOutOf = (input: Input): LeftOutDocuments | undefined => {
  const read = readLeftOut((input.data as { leftOut?: unknown } | undefined)?.leftOut);
  if (!read.ok)
    throw new Error(
      `leftOut is a list of at most ${maxLeftOut} document ids of 1 to ${maxLeftOutId} characters`,
    );
  return read.leftOut;
};

const leftOutContext = (
  ctx: InvocationContext,
  resolve: (dataset: string) => string | undefined,
  leftOut: LeftOutDocuments,
): InvocationContext => {
  const target = leftOut.dataset && (resolve(leftOut.dataset) ?? leftOut.dataset);
  const use = async <P>(port: string, ref: Ref, options?: UseOptions): Promise<P> => {
    const opened = await ctx.use<P>(port, ref, options);
    if (port !== 'knowledge' || ref.kind !== 'dataset') return opened;
    if (target && (resolve(ref.id) ?? ref.id) !== target) return opened;
    return leaveOutDocuments(opened as KnowledgePort, leftOut.documents) as P;
  };
  return { ...ctx, use };
};

const leftOutKey = 'left-out-documents';

/** Leaves the documents a question names out of every dataset search of the run, and of its resumption. */
export const withLeftOutDocuments = <C>(
  resolve: (dataset: string) => string | undefined,
  inner: Strategy<C>,
): Strategy<C> => {
  const resume = inner.resume;
  return {
    ...inner,
    run: async function* (ctx, input, config) {
      const leftOut = leftOutOf(input);
      if (leftOut) await ctx.state.put('task', leftOutKey, leftOut);
      yield* inner.run(leftOut ? leftOutContext(ctx, resolve, leftOut) : ctx, input, config);
    },
    ...(resume
      ? {
          resume: async function* (ctx, checkpoint, response, config) {
            const stored = readLeftOut((await ctx.state.get<unknown>('task', leftOutKey))?.value);
            const leftOut = stored.ok ? stored.leftOut : undefined;
            yield* resume(
              leftOut ? leftOutContext(ctx, resolve, leftOut) : ctx,
              checkpoint,
              response,
              config,
            );
          },
        }
      : {}),
  };
};
