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

const RefineChipRow = ({ a, turn }: { a: AssistantState; turn: ConversationAnswer }): ReactNode => {
  const t = useT();
  const runId = a.turns.find((one) => one.id === turn.id)?.answer?.runId;
  if (!runId || turn.noAnswer || turn.plan || turn.figures?.length) return null;
  const scope = refineScope(turn.sources);
  const plurals = a.corpusKey ? a.profile?.corpora?.[a.corpusKey]?.typePlurals : undefined;
  const shown = scope === undefined ? undefined : (plurals?.[scope] ?? scope);
  return (
    <Chips
      className="uia-refine"
      disabled={a.working}
      onRefine={(ask) =>
        a.send(
          ask === 'scope'
            ? t('answerActions.refineScope', { type: (shown ?? '').toLocaleLowerCase('nb') })
            : t(words[ask]),
          { refine: { of: runId, ask, ...(ask === 'scope' && scope ? { scope } : {}) } },
        )
      }
      scope={shown}
    />
  );
};

export default RefineChipRow;
