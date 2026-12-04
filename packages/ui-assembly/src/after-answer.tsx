import type { ConversationAnswer } from '@genai/ui-blocks';
import { MemoryLine } from './memory-line.js';
import { RefineChips } from './refine-chips.js';
import type { AssistantState } from './useAssistant.js';

export const AfterAnswer = ({ a, turn }: { a: AssistantState; turn: ConversationAnswer }) => (
  <>
    <RefineChips a={a} turn={turn} />
    <MemoryLine a={a} turn={turn} />
  </>
);
