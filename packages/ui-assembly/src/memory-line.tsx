import type { ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

/** The «Husket» line under an answer that saved a memory; draws nothing yet. */
export const MemoryLine: (props: {
  a: AssistantState;
  turn: ConversationAnswer;
}) => ReactNode = () => null;
