import { PlanCard, type ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

const lastAnswerId = (a: AssistantState) => a.conversation.findLast((t) => t.kind === 'answer')?.id;

/** The plan card of a turn that answered with a plan; read only once a later turn started. */
export const PlanTurn = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode =>
  turn.plan && turn.status === 'complete' ? (
    <PlanCard
      className="uia-plan"
      disabled={a.working || lastAnswerId(a) !== turn.id}
      onStart={(plan) => a.send(plan.questions.map((q) => `- ${q}`).join('\n'), { plan })}
      plan={turn.plan}
    />
  ) : null;
