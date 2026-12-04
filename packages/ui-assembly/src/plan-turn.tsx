import type { ConversationAnswer } from '@genai/ui-blocks';
import { lazy, Suspense, type ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

const PlanTurnCard = lazy(() => import('./plan-card.js'));

/** The plan card of a turn that answered with a plan; read only once a later turn started. */
export const PlanTurn = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode =>
  turn.plan && turn.status === 'complete' ? (
    <Suspense fallback={null}>
      <PlanTurnCard a={a} plan={turn.plan} turn={turn} />
    </Suspense>
  ) : null;
