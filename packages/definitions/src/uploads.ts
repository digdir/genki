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
