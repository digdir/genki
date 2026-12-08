import {
  FIGURES_MIME,
  figuresOf,
  figuresPart,
  isPlanTurn,
  pricedUsage,
  textPart,
  type Figure,
  unitPricesFor,
  type Input,
  type Part,
  type Usage,
} from '@genai/contracts';
import {
  bindingOverridesOf,
  compileTechnique,
  isTechnique,
  type CompiledTechnique,
  type StepFlowDefinition,
  type TechniqueGuarantee,
} from '@genai/definitions';
import { detectLanguage, platformMessages, SOURCES_MIME } from '@genai/guardrails';
import {
  KernelError,
  withUse,
  type Emitted,
  type InvocationContext,
  type GateCall,
  type PayloadGuard,
  type Strategy,
} from '@genai/kernel';

export interface GuaranteeOptions {
  flows: (
    ref: string,
    owner: string,
  ) => StepFlowDefinition | undefined | Promise<StepFlowDefinition | undefined>;
  /** Model prices by model id, to cost usage the result does not price itself. */
  prices?: Record<string, unknown>;
}

interface Bound {
  technique: CompiledTechnique;
  purpose: string;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const boundTechnique = async (
  options: GuaranteeOptions,
  ctx: InvocationContext,
  config: unknown,
): Promise<Bound | undefined> => {
  const runtime = record(config);
  const strategy = record(runtime.strategy);
  if (typeof strategy.flow !== 'string') return undefined;
  const tenant = record(runtime.model).tenant;
  const flow = await options.flows(strategy.flow, typeof tenant === 'string' ? tenant : ctx.tenant);
  if (!flow || !isTechnique(flow)) return undefined;
  const compiled = compileTechnique(
    flow,
    strategy.preset as string | undefined,
    strategy.fills as Record<string, string> | undefined,
    bindingOverridesOf(strategy),
  );
  if (!compiled.ok)
    throw new KernelError(
      'misconfigured',
      `technique ${flow.metadata.id} cannot run: ${compiled.errors.map((e) => e.message).join('; ')}`,
    );
  return { technique: compiled.value, purpose: flow.spec.technique.purpose };
};

const guaranteeNotice = (
  guarantee: TechniqueGuarantee,
  data: Record<string, unknown>,
): Emitted => ({
  type: 'kernel.notice',
  data: { kind: 'guarantee', guarantee, ...data },
});

const answerAt = (parts: Part[]) => parts.findIndex((p) => p.mime.startsWith('text/'));

const verifiable = (source: Record<string, unknown>) =>
  !('tool' in source) ||
  (typeof source.tool === 'string' &&
    source.tool.trim() !== '' &&
    typeof source.text === 'string' &&
    source.text.trim() !== '');

const sourceIds = (parts: Part[]) =>
  parts.flatMap((p) =>
    p.mime === SOURCES_MIME && p.body.kind === 'json'
      ? ((record(p.body.json).sources as unknown[] | undefined) ?? []).flatMap((s) => {
          const id = record(s).chunkId ?? record(s).id;
          return typeof id === 'string' && verifiable(record(s)) ? [id] : [];
        })
      : [],
  );

const noSources: Part = { mime: SOURCES_MIME, body: { kind: 'json', json: { sources: [] } } };

const sourcesPart = (parts: Part[]) =>
  parts.find((p) => p.mime === SOURCES_MIME && p.body.kind === 'json');

const noAnswerTexts = (technique: CompiledTechnique) =>
  new Set(
    Object.values(technique.agents).flatMap((agent) =>
      typeof agent.noAnswerText === 'string' ? [agent.noAnswerText.trim()] : [],
    ),
  );

/** An extracted figure keeps a cell only when it cites a source the run returned; its first column names the row. */
const checkedFigure = (
  figure: Figure,
  known: ReadonlySet<string>,
): { figure: Figure | undefined; removed: number } => {
  if (figure.origin !== 'extracted') return { figure, removed: 0 };
  const first = figure.table.columns[0]?.key;
  const cites: NonNullable<Figure['table']['cites']> = {};
  let removed = 0;
  let kept = 0;
  const rows = figure.table.rows.map((row, r) => {
    const out = { ...row };
    for (const { key } of figure.table.columns) {
      if (key === first || out[key] === null || out[key] === undefined) continue;
      const ids = (figure.table.cites?.[String(r)]?.[key] ?? []).filter((id) => known.has(id));
      if (ids.length === 0) {
        out[key] = null;
        removed += 1;
        continue;
      }
      (cites[String(r)] ??= {})[key] = ids;
      kept += 1;
    }
    return out;
  });
  if (kept === 0) return { figure: undefined, removed };
  return { figure: { ...figure, table: { ...figure.table, rows, cites } }, removed };
};

const guardedFigures = (parts: Part[]): { parts: Part[]; notices: Emitted[] } => {
  const figures = figuresOf(parts);
  if (!figures.some((f) => f.origin === 'extracted')) return { parts, notices: [] };
  const known = new Set(sourceIds(parts));
  let cells = 0;
  const kept = figures.flatMap((f) => {
    const checked = checkedFigure(f, known);
    cells += checked.removed;
    return checked.figure ? [checked.figure] : [];
  });
  const dropped = figures.length - kept.length;
  const others = parts.filter((p) => p.mime !== FIGURES_MIME);
  return {
    parts: kept.length ? [...others, figuresPart(kept)] : others,
    notices:
      cells || dropped
        ? [guaranteeNotice('citations@1', { status: 'enforced', cells, figures: dropped })]
        : [],
  };
};

/** Applies not-covered-without-sources@1 and citations@1 to a final result, its extracted figures included. */
export const guardedResult = (
  parts: Part[],
  bound: Bound,
): { parts: Part[]; notices: Emitted[] } => {
  const answer = guardedAnswer(parts, bound);
  const figures = guardedFigures(answer.parts);
  return { parts: figures.parts, notices: [...answer.notices, ...figures.notices] };
};

const guardedAnswer = (parts: Part[], bound: Bound): { parts: Part[]; notices: Emitted[] } => {
  const at = answerAt(parts);
  const answer = parts[at];
  if (!answer || answer.body.kind !== 'text') return { parts, notices: [] };
  const text = answer.body.text;
  const notCovered =
    answer.meta?.noAnswer === true || noAnswerTexts(bound.technique).has(text.trim());
  if (notCovered) {
    const removed = sourceIds(parts).length;
    const meta = Object.fromEntries(
      Object.entries(answer.meta ?? {}).filter(([key]) => key !== 'citations'),
    );
    const cleared = parts.map((p, i): Part => {
      if (i === at) return { ...p, meta };
      if (p.mime === SOURCES_MIME && p.body.kind === 'json')
        return { ...p, body: { kind: 'json', json: { ...record(p.body.json), sources: [] } } };
      return p;
    });
    return {
      parts: cleared,
      notices: removed
        ? [guaranteeNotice('not-covered-without-sources@1', { removed, status: 'enforced' })]
        : [],
    };
  }
  const sources = sourcesPart(parts) ?? noSources;
  if (bound.purpose !== 'answer' || !sources || sources.body.kind !== 'json')
    return { parts, notices: [] };
  if (record(sources.body.json).clarification !== undefined) return { parts, notices: [] };
  const known = new Set(sourceIds(parts));
  if (known.size === 0 && isPlanTurn(parts)) return { parts, notices: [] };
  const cited = Array.isArray(answer.meta?.citations) ? (answer.meta.citations as unknown[]) : [];
  const valid = cited.filter((c) => known.has(String(record(c).chunkId)));
  const marked = [...text.matchAll(/\[(\d+)\]/g)].some((m) => {
    const n = Number(m[1]);
    return n >= 1 && n <= known.size;
  });
  if (valid.length === 0 && !marked) {
    const language = detectLanguage(text).language === 'en' ? 'en' : 'nb';
    const smallTalk = answer.meta?.smallTalk === true;
    const read = Number(record(sources.body.json).excerptsRead) > 0;
    return {
      parts: [
        textPart(platformMessages[language][smallTalk ? 'smallTalk' : read ? 'untied' : 'sources']),
      ],
      notices: [
        guaranteeNotice('citations@1', {
          status: 'refused',
          reason: smallTalk ? 'small-talk' : 'uncited',
        }),
      ],
    };
  }
  if (valid.length === cited.length) return { parts, notices: [] };
  return {
    parts: parts.map((p, i) => (i === at ? { ...p, meta: { ...p.meta, citations: valid } } : p)),
    notices: [
      guaranteeNotice('citations@1', {
        status: 'enforced',
        removed: cited.length - valid.length,
      }),
    ],
  };
};

const terminal = new Set(['done', 'skipped', 'defaulted', 'failed']);

const ensureSettled = <T>(promise: Promise<T>) => {
  promise.catch(() => undefined);
  return promise;
};

export const reservedOutputTokens = 4096;

const estimatedCost = (
  prices: Record<string, unknown> | undefined,
  call: GateCall,
  body: unknown,
) => {
  const request = record(body);
  const outputTokens =
    typeof request.maxTokens === 'number' && request.maxTokens > 0
      ? request.maxTokens
      : reservedOutputTokens;
  const inputTokens = Math.ceil(JSON.stringify(request.messages ?? body ?? '').length / 4);
  return (
    pricedUsage({ inputTokens, outputTokens }, unitPricesFor(prices?.[call.model], 'chat'))
      .costMicroNok ?? 0
  );
};

export const costMeter = (kr: number | undefined, prices?: Record<string, unknown>) => {
  const cap = kr === undefined ? undefined : Math.round(kr * 1_000_000);
  const reserved = new Map<GateCall, number>();
  let held = 0;
  let spent = 0;
  let overspent = false;
  const release = (call: GateCall) => {
    held -= reserved.get(call) ?? 0;
    reserved.delete(call);
  };
  const overBudget = () =>
    new KernelError('budget_exceeded', `the technique's preset allows ${kr} kr a run`);
  const guard: PayloadGuard = {
    request: (call, body) => {
      if (cap === undefined) return body;
      const cost = estimatedCost(prices, call, body);
      if (spent >= cap || spent + held + cost > cap) {
        overspent = true;
        throw overBudget();
      }
      held += cost;
      reserved.set(call, (reserved.get(call) ?? 0) + cost);
      return body;
    },
    result: (call, body) => {
      release(call);
      const usage = record(body).usage as Usage | undefined;
      if (!usage) return body;
      spent += pricedUsage(usage, unitPricesFor(prices?.[call.model], 'chat')).costMicroNok ?? 0;
      if (cap !== undefined && spent > cap) overspent = true;
      return body;
    },
    failed: (call) => release(call),
  };
  return {
    ...guard,
    overspent: () => overspent,
    overBudget,
    spentMicroNok: () => spent,
    heldMicroNok: () => held,
    leftMicroNok: () => (cap === undefined ? undefined : cap - spent - held),
  };
};

async function* enforced(
  ctx: InvocationContext,
  bound: Bound,
  options: GuaranteeOptions,
  start: (ctx: InvocationContext) => AsyncIterable<Emitted>,
): AsyncGenerator<Emitted> {
  const budget = bound.technique.budget;
  const stop = new AbortController();
  const meter = costMeter(budget?.kr, options.prices);
  const residency = bound.technique.residency;
  const scoped: InvocationContext = {
    ...ctx,
    budget: {
      charge: (usage, model) => ctx.budget.charge(usage, model),
      remaining: () => {
        const left = ctx.budget.remaining();
        const own = meter.leftMicroNok();
        if (own === undefined) return left;
        const kernel = left?.costMicroNok;
        return { ...left, costMicroNok: kernel === undefined ? own : Math.min(kernel, own) };
      },
    },
    signal: AbortSignal.any([ctx.signal, stop.signal]),
    use: <P>(...[port, ref, use]: Parameters<InvocationContext['use']>) =>
      ctx.use<P>(
        port,
        ref,
        withUse(use, { guards: [meter], ...(residency ? { serviceResidency: residency } : {}) }),
      ),
  };
  const open = new Map<string, string>();
  const iterator = start(scoped)[Symbol.asyncIterator]();
  const deadline = budget?.seconds === undefined ? undefined : Date.now() + budget.seconds * 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = () => {
    const step = ensureSettled(iterator.next());
    if (deadline === undefined) return step;
    return Promise.race([
      step,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new KernelError(
                'deadline_exceeded',
                `the technique's preset allows ${budget?.seconds} seconds a run`,
              ),
            ),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };
  try {
    for (;;) {
      const { done, value: event } = await next();
      if (done) break;
      if (event.type === 'kernel.notice') {
        const data = record(event.data);
        if (
          data.kind === 'step' &&
          typeof data.status === 'string' &&
          typeof data.path === 'string'
        )
          if (data.status === 'started') open.set(data.path, String(data.step ?? data.path));
          else if (terminal.has(data.status)) open.delete(data.path);
      }
      if (event.type !== 'kernel.result') {
        yield event;
        continue;
      }
      if (meter.overspent()) throw meter.overBudget();
      const unsettled = [...open.values()];
      if (unsettled.length > 0)
        throw new KernelError(
          'invalid_state',
          `step ${unsettled.join(', ')} ended without saying whether it was done, skipped or failed`,
        );
      const guarded = guardedResult(event.data as Part[], bound);
      yield* guarded.notices;
      yield { ...event, data: guarded.parts };
    }
    if (meter.overspent()) throw meter.overBudget();
  } catch (error) {
    stop.abort(error);
    void iterator.return?.()?.catch(() => undefined);
    throw error;
  }
}

export const heldBackBy =
  (options: GuaranteeOptions) =>
  async (ctx: InvocationContext, config: unknown, parts: Part[]): Promise<boolean> => {
    try {
      const bound = await boundTechnique(options, ctx, config);
      return bound
        ? guardedResult(parts, bound).notices.some((n) => record(n.data).status === 'refused')
        : false;
    } catch {
      return true;
    }
  };

/** Enforces the fixed guarantees on a run bound to a technique; any other run passes through untouched. */
export const withGuarantees = <C>(
  strategy: Strategy<C>,
  options: GuaranteeOptions,
): Strategy<C> => {
  if (strategy.id !== 'step-flow') return strategy;
  const guarded = (
    ctx: InvocationContext,
    config: C,
    start: (ctx: InvocationContext) => AsyncIterable<Emitted>,
  ): AsyncIterable<Emitted> => ({
    [Symbol.asyncIterator]: async function* () {
      const bound = await boundTechnique(options, ctx, config);
      if (!bound) yield* start(ctx);
      else yield* enforced(ctx, bound, options, start);
    },
  });
  const resume = strategy.resume?.bind(strategy);
  return {
    ...strategy,
    run: (ctx: InvocationContext, input: Input, config: C) =>
      guarded(ctx, config, (scoped) => strategy.run(scoped, input, config)),
    ...(resume
      ? {
          resume: (ctx: InvocationContext, checkpoint: unknown, response: Input, config: C) =>
            guarded(ctx, config, (scoped) => resume(scoped, checkpoint, response, config)),
        }
      : {}),
  };
};
