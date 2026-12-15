import type { SettingsExperiment } from './Choices.js';

/** How many of the trials are on, for the page's count and the menu's badge. */
export const experimentsOn = (experiments: readonly SettingsExperiment[] | undefined) =>
  (experiments ?? []).filter((experiment) => experiment.on).length;
