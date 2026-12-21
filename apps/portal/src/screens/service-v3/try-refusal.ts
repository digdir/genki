import type { T } from '../../i18n';
import { describeProblem, type PublishProblem } from '../service/publish';

const setupPrefix = /^(?:setup|compareWith)\.(?:service\.definition\.)?/;

/** The settings a refused run names, in the reader's language. */
export const setupErrorText = (errors: readonly PublishProblem[], t: T) =>
  [
    ...new Set(
      errors.map((e) => {
        const problem = describeProblem({ ...e, path: e.path.replace(setupPrefix, '') }, t);
        return `${problem.section}: ${problem.message}`;
      }),
    ),
  ].join(' ');
