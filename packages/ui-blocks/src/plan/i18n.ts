import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbPlan = defineNamespace({
  title: 'Forslag til plan',
  question: 'Delspørsmål {n}',
  remove: 'Fjern delspørsmål {n}',
  add: 'Legg til spørsmål',
  scope: 'Avgrensning',
  removeScope: 'Fjern {value}',
  format: 'Svar som',
  answer: 'Tekst',
  bullets: 'Punkter',
  table: 'Tabell',
  estimate: 'ca. {minutes} min',
  start: 'Start',
});

export const enPlan = {
  title: 'Suggested plan',
  question: 'Sub-question {n}',
  remove: 'Remove sub-question {n}',
  add: 'Add a question',
  scope: 'Scope',
  removeScope: 'Remove {value}',
  format: 'Answer as',
  answer: 'Text',
  bullets: 'Points',
  table: 'Table',
  estimate: 'about {minutes} min',
  start: 'Start',
} satisfies Translation<typeof nbPlan>;

/** The plan card's own catalogue, out of the package's shared one. */
export const nb = defineCatalogue({ plan: nbPlan });
export const en = { plan: enPlan } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
