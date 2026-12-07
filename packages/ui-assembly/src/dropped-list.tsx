import { DroppedDocuments, type ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

export const DroppedList = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode => {
  const dropped = a.turns.find((t) => t.id === turn.id)?.answer?.dropped;
  if (!dropped?.length) return null;
  return (
    <DroppedDocuments
      className="uia-screened"
      documents={dropped}
      addedBack={a.addedBack}
      onAddBack={a.addBack}
      disabled={a.working}
    />
  );
};
