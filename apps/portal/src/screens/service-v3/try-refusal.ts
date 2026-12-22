import type { T } from '../../i18n';
import { describeSetupProblem, type PublishProblem } from '../service/publish';

const asSentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The settings a refused run names, in the reader's language. */
export const setupErrorText = (errors: readonly PublishProblem[], t: T) =>
  [
    ...new Set(
      errors.map((e) => {
        const { section, message, known } = describeSetupProblem(e, t);
        return known ? `${section}: ${message}` : asSentence(message);
      }),
    ),
  ].join(' ');
