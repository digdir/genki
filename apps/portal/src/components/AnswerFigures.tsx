import type { Figure } from '@genai/contracts/figures';
import { AnswerFigure } from '@genai/ui-blocks/figure';
import '@genai/ui-blocks/figure.css';

/** The figures a run's tools gave, all under the answer, with the hosted assistant's AnswerFigure (ADR 0085). */
export const AnswerFigures = ({
  figures,
  headingLevel,
}: {
  figures: readonly Figure[] | undefined;
  headingLevel?: 2 | 3 | 4 | 5;
}) =>
  figures?.length ? (
    <div className="answer-figures">
      {figures.map((figure, i) => (
        <AnswerFigure key={i} figure={figure} number={i + 1} headingLevel={headingLevel} />
      ))}
    </div>
  ) : null;
