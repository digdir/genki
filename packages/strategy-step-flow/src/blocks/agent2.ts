import { textPart, type Part } from '@genai/contracts';
import { agent2Params, agentLoopConfigOf, rerankerOff, slotFills } from '@genai/definitions';
import type { Emitted } from '@genai/kernel';
import { agentLoopConfig, attachedMeta, searchedMeta } from '@genai/strategy-agent-loop';
import { z } from 'zod';
import type { Block, FlowRuntimeConfig } from '../blocks.js';
import { SOURCES_MIME } from './retrieval.js';

const agentInput = z.looseObject({
  query: z.string().min(1),
  history: z.array(z.looseObject({ role: z.string(), text: z.string() })).optional(),
});

const params = agent2Params.extend({ fills: slotFills.optional() });

type Params = z.output<typeof params>;

const textOf = (parts: Part[]) =>
  parts.flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : [])).join('\n');

const sourcesOf = (parts: Part[]) =>
  parts.flatMap((p) =>
    p.mime === SOURCES_MIME && p.body.kind === 'json'
      ? ((p.body.json as { sources?: unknown[] }).sources ?? [])
      : [],
  );

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const chunkIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((c) => {
        const id = record(c).id ?? record(c).chunkId;
        return typeof id === 'string' ? [id] : [];
      })
    : [];

const citedIn = (parts: Part[]) =>
  parts.flatMap((p) =>
    p.mime.startsWith('text/') && Array.isArray(p.meta?.citations)
      ? chunkIds(p.meta.citations)
      : [],
  );

export interface ClaimTally {
  checked: number;
  supported: number;
  total?: number;
}

export interface EvidenceTally {
  read: Set<string>;
  claims?: ClaimTally;
}

export const evidenceNotice = (
  step: string,
  read: Iterable<string>,
  cited: string[],
  claims?: ClaimTally,
): Emitted => ({
  type: 'kernel.notice',
  data: {
    stage: 'evidence',
    step,
    read: [...new Set(read)],
    cited: [...new Set(cited)],
    ...(claims ? { claims } : {}),
  },
});

const conversationFiles = (input: Record<string, unknown>): Part[] =>
  (Array.isArray(input.parts) ? (input.parts as Part[]) : []).filter(
    (p) => p.meta?.[attachedMeta] === true || p.meta?.[searchedMeta] === true,
  );

const withoutReranker = (config: FlowRuntimeConfig): FlowRuntimeConfig => {
  const knowledge = { ...config.knowledge };
  delete knowledge.reranker;
  return { ...config, knowledge };
};

const tally = (event: Emitted, seen: EvidenceTally) => {
  if (event.type !== 'kernel.notice') return;
  const data = record(event.data);
  if (data.kind === 'read') for (const id of chunkIds(data.chunks)) seen.read.add(id);
  if (data.stage === 'verifier' && typeof data.claims === 'number') {
    const removed = typeof data.removed === 'number' ? data.removed : 0;
    const checked = typeof data.checked === 'number' ? data.checked : data.claims;
    seen.claims = {
      checked,
      supported: Math.max(0, checked - removed),
      ...(checked < data.claims ? { total: data.claims } : {}),
    };
  }
};

export const agent2Block: Block<z.infer<typeof agentInput>, Params> = {
  name: 'agent',
  version: '2',
  models: [
    { use: 'primary' },
    { use: 'planner', fallback: 'primary' },
    { use: 'judge', fallback: 'primary' },
    { use: 'verifier', fallback: 'judge' },
    { use: 'synthesis', fallback: 'primary' },
  ],
  description: 'Run the agent loop as one step, with typed settings and slots',
  input: agentInput,
  params,
  output: z.looseObject({ parts: z.array(z.unknown()), text: z.string() }),
  run: async function* (ctx, input, params) {
    const { fills, ...typed } = params;
    const agent = ctx.services.agent;
    if (!agent)
      throw new Error(`step ${ctx.step} needs the agent strategy, and none is configured`);
    const strategy = agentLoopConfig.parse(agentLoopConfigOf(typed, fills));
    const base = rerankerOff(fills) ? withoutReranker(ctx.config) : ctx.config;
    const own = { ...base, strategy };
    const config =
      typed.serviceSettings && ctx.services.agentSettings
        ? ctx.services.agentSettings(ctx.invocation, own)
        : own;
    yield {
      type: 'kernel.notice',
      data: { kind: 'step', step: ctx.step, stage: 'agent', variant: 'technique' },
    };
    let parts: Part[] = [];
    const seen: EvidenceTally = { read: new Set() };
    const overrides = record(ctx.input.overrides);
    const run = agent.run(
      ctx.invocation,
      {
        data: {
          query: input.query,
          history: input.history ?? [],
          ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
        },
        parts: [textPart(input.query), ...conversationFiles(ctx.input)],
      },
      config,
    );
    for await (const event of run) {
      if (event.type === 'kernel.result') parts = event.data as Part[];
      else {
        tally(event, seen);
        yield event;
      }
    }
    yield evidenceNotice(ctx.step, seen.read, citedIn(parts), seen.claims);
    return { parts, text: textOf(parts), sources: sourcesOf(parts) };
  },
};
