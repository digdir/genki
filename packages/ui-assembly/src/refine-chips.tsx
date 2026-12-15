import type { ConversationAnswer } from '@genai/ui-blocks';
import { lazy, Suspense, type ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

const RefineChipRow = lazy(() => import('./refine-chip-row.js'));

/** One-tap rewrites under a finished answer with sources, where the layout turns them on. */
export const RefineChips = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode =>
  a.option('chat', 'refine') && turn.status === 'complete' && turn.sources?.length ? (
    <Suspense fallback={null}>
      <RefineChipRow a={a} turn={turn} />
    </Suspense>
  ) : null;
