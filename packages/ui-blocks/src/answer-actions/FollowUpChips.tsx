import { Chip } from '@digdir/designsystemet-react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';

export interface FollowUpChipsProps {
  questions: readonly string[];
  onAsk: (question: string) => void;
  disabled?: boolean | undefined;
  color?: string | undefined;
  className?: string | undefined;
}

export const FollowUpChips = ({
  questions,
  onAsk,
  disabled,
  color = 'neutral',
  className,
}: FollowUpChipsProps) => {
  const t = useT();
  if (questions.length === 0) return null;
  return (
    <ul
      aria-label={t('answerActions.followUps')}
      className={classes('uib-follow-up-chips', className)}
      data-color={color}
      data-size="sm"
    >
      {questions.map((question) => (
        <li key={question}>
          <Chip.Button
            data-wrap="wrap"
            disabled={disabled ?? false}
            onClick={() => onAsk(question)}
          >
            {question}
          </Chip.Button>
        </li>
      ))}
    </ul>
  );
};
