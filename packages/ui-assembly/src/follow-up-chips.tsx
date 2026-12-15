import { FollowUpChips as Chips, type ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

export const FollowUpChips = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode => {
  const last = a.turns.at(-1);
  const questions = last?.id === turn.id ? last.answer?.followUps : undefined;
  if (!questions?.length || turn.status !== 'complete' || turn.noAnswer) return null;
  return (
    <Chips
      className="uia-follow-ups"
      questions={questions}
      disabled={a.working}
      onAsk={(question) => a.send(question)}
    />
  );
};
