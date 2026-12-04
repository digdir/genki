import { RefineChips as Chips, refineScope, type ConversationAnswer } from '@genai/ui-blocks';
import type { ReactNode } from 'react';
import { useT } from './i18n.js';
import type { AssistantState } from './useAssistant.js';

const words = {
  shorter: 'answerActions.refineShorter',
  longer: 'answerActions.refineLonger',
  bullets: 'answerActions.refineBullets',
  table: 'answerActions.refineTable',
} as const;

/** One-tap rewrites under a finished answer with sources, where the layout turns them on. */
export const RefineChips = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode => {
  const t = useT();
  const runId = a.turns.find((one) => one.id === turn.id)?.answer?.runId;
  if (
    !a.option('chat', 'refine') ||
    !runId ||
    turn.status !== 'complete' ||
    turn.noAnswer ||
    turn.plan ||
    !turn.sources?.length
  )
    return null;
  return (
    <Chips
      className="uia-refine"
      disabled={a.working}
      onRefine={(ask, scope) =>
        a.send(
          ask === 'scope'
            ? t('answerActions.refineScope', { type: (scope ?? '').toLocaleLowerCase('nb') })
            : t(words[ask]),
          { refine: { of: runId, ask, ...(scope ? { scope } : {}) } },
        )
      }
      scope={refineScope(turn.sources)}
    />
  );
};
