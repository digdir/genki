import { defineCatalogue, type Translation } from '@genai/i18n';
import * as answerActions from './answer-actions/i18n.js';
import * as answer from './answer/i18n.js';
import * as approach from './approach/i18n.js';
import * as composer from './composer/i18n.js';
import * as conversation from './conversation/i18n.js';
import * as corpus from './corpus/i18n.js';
import * as documentParts from './document-parts/i18n.js';
import * as documentView from './document-view/i18n.js';
import * as documents from './documents/i18n.js';
import * as figure from './figure/i18n.js';
import * as memory from './memory/i18n.js';
import * as filter from './filter/i18n.js';
import * as shared from './i18n.js';
import * as settings from './settings/i18n.js';
import * as shell from './shell/i18n.js';
import * as sources from './sources/i18n.js';
import * as states from './states/i18n.js';
import * as threads from './threads/i18n.js';
import * as plan from './plan/i18n.js';
import * as screened from './screened/i18n.js';
import * as projects from './projects/i18n.js';
import * as variantPicker from './variant-picker/i18n.js';
import * as welcome from './welcome/i18n.js';

/**
 * Every block's words in one catalogue, exported as `uiBlocksNb` and `uiBlocksEn`, for a host that
 * writes its own text with them, as `@genai/ui-assembly` does. No block reads it: a block reads its
 * own catalogue, so a host that imports one block loads only that block's words.
 */
export const nb = defineCatalogue({
  ...shared.nb,
  ...approach.nb,
  ...sources.nb,
  ...answer.nb,
  ...figure.nb,
  ...conversation.nb,
  ...documentView.nb,
  ...documentParts.nb,
  ...states.nb,
  ...variantPicker.nb,
  ...threads.nb,
  ...projects.nb,
  ...composer.nb,
  ...welcome.nb,
  ...filter.nb,
  ...corpus.nb,
  ...documents.nb,
  ...settings.nb,
  ...answerActions.nb,
  ...memory.nb,
  ...plan.nb,
  ...screened.nb,
  ...shell.nb,
});
export const en = {
  ...shared.en,
  ...approach.en,
  ...sources.en,
  ...answer.en,
  ...figure.en,
  ...conversation.en,
  ...documentView.en,
  ...documentParts.en,
  ...states.en,
  ...variantPicker.en,
  ...threads.en,
  ...projects.en,
  ...composer.en,
  ...welcome.en,
  ...filter.en,
  ...corpus.en,
  ...documents.en,
  ...settings.en,
  ...answerActions.en,
  ...memory.en,
  ...plan.en,
  ...screened.en,
  ...shell.en,
} satisfies Translation<typeof nb>;
