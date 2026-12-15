/**
 * Files for this conversation (ADR 0077, #1170): whether a service takes them, and whether it can
 * search one too big for the prompt. Read from a spec of any shape, so a stored definition from
 * before `uploads.conversation` is read the same way (expand, then contract).
 */

/** The strategies that search, and so can search a conversation file too big for the prompt. */
export const conversationSearchStrategies: readonly string[] = [
  'agent-loop',
  'rag-single-shot',
  'step-flow',
];

/** The step-flow blocks that search the service's knowledge, and so a conversation's files. */
export const searchingFlowBlocks: readonly string[] = ['retrieve', 'agent'];

interface StepShape {
  block?: unknown;
  subflow?: unknown;
  repeat?: { steps?: unknown };
  forEach?: { steps?: unknown };
  cases?: unknown;
  else?: unknown;
}

/** A step's own steps: inside repeat, forEach, each case and else. */
const innerSteps = (step: StepShape | null): unknown[] => [
  step?.repeat?.steps,
  step?.forEach?.steps,
  ...(Array.isArray(step?.cases) ? (step.cases as { steps?: unknown }[]).map((c) => c?.steps) : []),
  step?.else,
];

const stepsOf = (steps: unknown): (StepShape | null)[] =>
  Array.isArray(steps) ? (steps as (StepShape | null)[]) : [];

/**
 * True when a step flow's own steps search: one of them, at any depth, is a block that does. A
 * step flow without one reads files only whole, so it cannot search a file too big for the prompt.
 * Its subflows are separate flows: `flowSubflows` names them, for the caller to look up.
 */
export const flowSearchesFiles = (steps: unknown): boolean =>
  stepsOf(steps).some((step) => {
    const block = typeof step?.block === 'string' ? step.block.split('@')[0] : undefined;
    return (
      (block !== undefined && searchingFlowBlocks.includes(block)) ||
      innerSteps(step).some(flowSearchesFiles)
    );
  });

/** The subflows a step flow's steps call, at any depth. */
export const flowSubflows = (steps: unknown): string[] =>
  stepsOf(steps).flatMap((step) => [
    ...(typeof step?.subflow === 'string' ? [step.subflow] : []),
    ...innerSteps(step).flatMap(flowSubflows),
  ]);

interface SpecShape {
  knowledge?: { runtimeDocuments?: unknown };
  uploads?: { conversation?: unknown };
  strategy?: { id?: unknown };
}

/** True when the service takes files sent with a question: `uploads.conversation`, or the old `knowledge.runtimeDocuments`. */
export const takesConversationFiles = (spec: unknown): boolean => {
  const s = (spec ?? {}) as SpecShape;
  return s.uploads?.conversation === true || s.knowledge?.runtimeDocuments === true;
};

/** True when the strategy can search, so the conversation switch is offered (#1170 Q6). */
export const strategySearchesFiles = (strategy: unknown): boolean =>
  typeof strategy === 'string' && conversationSearchStrategies.includes(strategy);

/** True when a file too big for the prompt is searched in its conversation rather than refused. */
export const searchesConversationFiles = (spec: unknown): boolean =>
  takesConversationFiles(spec) &&
  strategySearchesFiles((spec as SpecShape | undefined)?.strategy?.id);

interface KeptShape {
  uploads?: { kept?: unknown; projectDocuments?: unknown };
}

/** True when each person keeps their own documents in this service, «Dine dokumenter» (`uploads.kept`). */
export const keepsOwnDocuments = (spec: unknown): boolean =>
  (spec as KeptShape | undefined)?.uploads?.kept === true;

/**
 * True when a person keeps documents in their projects, «Egne dokumenter» (#1374):
 * `uploads.projectDocuments`, and a definition from before it follows `uploads.kept` (expand, then
 * contract), as #1188 had them.
 */
export const projectDocumentsOn = (spec: unknown): boolean => {
  const uploads = (spec as KeptShape | undefined)?.uploads;
  return typeof uploads?.projectDocuments === 'boolean'
    ? uploads.projectDocuments
    : uploads?.kept === true;
};

/** True when the service searches documents a person kept: their own, or their project's. */
export const searchesKeptDocuments = (spec: unknown): boolean =>
  keepsOwnDocuments(spec) || projectDocumentsOn(spec);
