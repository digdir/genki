import { PlanCard, type ConversationAnswer } from '@genai/ui-blocks';
import type { ResearchPlan } from '@genai/contracts';
import type { AssistantState } from './useAssistant.js';

const lastAnswerId = (a: AssistantState) => a.conversation.findLast((t) => t.kind === 'answer')?.id;

/** The plan the turn after this one started, as edited: after a reload the card shows what ran. */
const startedPlan = (a: AssistantState, id: string) => {
  const at = a.turns.findIndex((t) => t.id === id);
  return at < 0 ? undefined : a.turns[at + 1]?.steering?.plan;
};

const PlanTurnCard = ({
  a,
  turn,
  plan,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
  plan: ResearchPlan;
}) => (
  <PlanCard
    className="uia-plan"
    disabled={a.working || lastAnswerId(a) !== turn.id}
    onStart={(edited) => {
      const mode = a.modeOfTurn(turn.id);
      a.send(edited.questions.map((q) => `- ${q}`).join('\n'), {
        plan: edited,
        ...(mode ? { mode } : {}),
      });
    }}
    plan={startedPlan(a, turn.id) ?? plan}
  />
);

export default PlanTurnCard;
