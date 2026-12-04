import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbMemory = defineNamespace({
  remembered: 'Husket: {text}',
  undo: 'Angre',
  undoLabel: 'Angre: glem «{text}»',
  forgotten: 'Glemt',
});

export const enMemory = {
  remembered: 'Remembered: {text}',
  undo: 'Undo',
  undoLabel: 'Undo: forget «{text}»',
  forgotten: 'Forgotten',
} satisfies Translation<typeof nbMemory>;

export const nb = defineCatalogue({ memory: nbMemory });
export const en = { memory: enMemory } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
