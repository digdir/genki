import type { ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

/** One-tap refinements under an answer; draws nothing yet. */
export const RefineChips: (props: {
  a: AssistantState;
  turn: ConversationAnswer;
}) => ReactNode = () => null;
