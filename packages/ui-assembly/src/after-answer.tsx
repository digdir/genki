import type { ConversationAnswer } from '@genai/ui-blocks';
import { DroppedList } from './dropped-list.js';
import { FollowUpChips } from './follow-up-chips.js';
import { MemoryLine } from './memory-line.js';
import { RefineChips } from './refine-chips.js';
import type { AssistantState } from './useAssistant.js';

export const AfterAnswer = ({ a, turn }: { a: AssistantState; turn: ConversationAnswer }) => (
  <>
    <DroppedList a={a} turn={turn} />
    <RefineChips a={a} turn={turn} />
    <MemoryLine a={a} turn={turn} />
    <FollowUpChips a={a} turn={turn} />
  </>
);
