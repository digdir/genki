// «Fremgangsmåte» from genki's step frames, with its titles in the assembly's catalogue, lifted
// from the UI blocks preview. Only what genki sends: a step's label or its tool's title, in
// progress until the next one starts.
import type { Locale } from '@genai/i18n';
import type { ApproachStep } from '@genai/ui-blocks';
import { translator, type AssemblyTranslator } from './i18n.js';

export type StepFrame = {
  event?: string;
  stage?: string;
  tool?: string;
  iteration?: number;
  label?: string;
} & Record<string, unknown>;

export interface Approach {
  frames: StepFrame[];
  startedAt: number;
  finishedAt?: number | undefined;
  ended?: 'stopped' | 'failed' | undefined;
}

const toolTitles = {
  plan_queries: 'assembly.stepPlanQueries',
  inspect_filters: 'assembly.stepInspectFilters',
  source_facts: 'assembly.stepSourceFacts',
  service_facts: 'assembly.stepServiceFacts',
  search: 'assembly.stepSearch',
  read_chunks: 'assembly.stepReadChunks',
  rerank_results: 'assembly.stepRerankResults',
  report_gaps: 'assembly.stepReportGaps',
  generate_response: 'assembly.stepGenerateResponse',
} as const;

const isKnownTool = (tool: string): tool is keyof typeof toolTitles =>
  Object.hasOwn(toolTitles, tool);

const removedClaims = new Set(['unsupported-claims', 'uncited-blocks']);
const discardedDrafts = new Set(['not-covered', 'no-answer', 'beyond-decline', 'uncited']);

const warningOf = (frame: StepFrame) => {
  const reason = typeof frame.reason === 'string' ? frame.reason : undefined;
  switch (frame.stage) {
    case 'time-budget':
      return reason === 'finalize' ? 'assembly.stepCheckSkipped' : 'assembly.stepOutOfTime';
    case 'answer-truncated':
      return 'assembly.stepAnswerCut';
    case 'answer-discarded':
      if (reason !== undefined && removedClaims.has(reason)) return 'assembly.stepClaimsRemoved';
      if (reason !== undefined ? discardedDrafts.has(reason) : frame.iteration !== undefined)
        return 'assembly.stepDraftDiscarded';
      return undefined;
    default:
      return undefined;
  }
};

const titleOf = (frame: StepFrame, t: AssemblyTranslator) =>
  (typeof frame.label === 'string' && frame.label.trim()) ||
  (frame.tool && isKnownTool(frame.tool) ? t(toolTitles[frame.tool]) : undefined);

/** The passages a finished turn says it read: the `chunk_ids` of its `read_chunks` calls. */
const passagesRead = (frame: StepFrame) =>
  readCalls(frame).reduce((total, call) => (call.failed ? total : total + call.chunks), 0);

const failedRead = /^(Error executing read_chunks|There is nothing to read around)/;

const readCalls = (frame: StepFrame) => {
  const calls = frame['tool-calls'];
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call: unknown) => {
    const {
      tool,
      args,
      'result-summary': summary,
    } = (call ?? {}) as {
      tool?: unknown;
      args?: { chunk_ids?: unknown };
      'result-summary'?: unknown;
    };
    if (tool !== 'read_chunks') return [];
    return [
      {
        chunks: Array.isArray(args?.chunk_ids) ? args.chunk_ids.length : 0,
        failed: typeof summary === 'string' && failedRead.test(summary),
      },
    ];
  });
};

/** The milliseconds genki says each tool call of a turn took, by the call's tool. */
const callTimes = (frame: StepFrame) => {
  const calls = frame['tool-calls'];
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((call: unknown) => {
    const { tool, 'duration-ms': ms } = (call ?? {}) as { tool?: unknown; 'duration-ms'?: unknown };
    return typeof tool === 'string' && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0
      ? [{ tool, ms }]
      : [];
  });
};

/**
 * The steps so far. Each frame with a title starts a step and ends the one before. A reading step
 * carries the passages genki says it read, as `excerptsRead`. Approach draws a run of the same
 * step as one line with a count, or with the passages the run read.
 */
export const stepsOf = (
  approach: Approach,
  working: boolean,
  locale: Locale = 'nb',
  /** Each step with the time genki says its tool calls took, as `duration`. */
  timed = false,
): ApproachStep[] => {
  const t = translator(locale);
  const steps: {
    id: string;
    title: string;
    tool?: string;
    passages: number;
    ms?: number;
    warning?: boolean;
    description?: string;
  }[] = [];
  // Where the turn being reported began: its calls are timed in the order its steps were.
  let turnFrom = 0;
  for (const frame of approach.frames) {
    const read = passagesRead(frame);
    const unread = readCalls(frame).some((call) => call.failed);
    if (read > 0 || unread) {
      const reading = steps.findLast((step) => step.tool === 'read_chunks');
      if (reading) reading.passages += read;
      if (reading && unread) {
        reading.warning = true;
        reading.description = t('assembly.stepReadFailed');
      }
    }
    if (Array.isArray(frame['tool-calls'])) {
      const turn = steps.slice(turnFrom);
      for (const call of callTimes(frame)) {
        const ran =
          turn.find((step) => step.tool === call.tool && step.ms === undefined) ??
          steps.findLast((step) => step.tool === call.tool);
        if (ran) ran.ms = (ran.ms ?? 0) + call.ms;
      }
      turnFrom = steps.length;
    }
    const warning = warningOf(frame);
    const title = titleOf(frame, t) ?? (warning ? t(warning) : undefined);
    if (!title) continue;
    const id = frame.tool ? `tool:${frame.tool}` : title;
    steps.push({
      id: steps.some((step) => step.id === id) ? `${id}:${steps.length}` : id,
      title,
      ...(frame.tool ? { tool: frame.tool } : {}),
      passages: 0,
      ...(warning ? { warning: true } : {}),
    });
  }
  const last = steps.length - 1;
  const statusOf = (step: (typeof steps)[number], at: number): ApproachStep['status'] =>
    working && at === last
      ? 'active'
      : !working && at === last && approach.ended
        ? approach.ended
        : step.warning
          ? 'warning'
          : 'done';
  return steps.map((step, at) => ({
    id: step.id,
    title: step.title,
    ...(step.description ? { description: step.description } : {}),
    ...(step.passages > 0 ? { excerptsRead: step.passages } : {}),
    ...(timed && step.ms !== undefined ? { duration: step.ms } : {}),
    status: statusOf(step, at),
  }));
};
