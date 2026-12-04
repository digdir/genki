import type { ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

/** The plan card of a turn that answered with a plan; draws nothing yet. */
export const PlanTurn: (props: { a: AssistantState; turn: ConversationAnswer }) => ReactNode = () =>
  null;
