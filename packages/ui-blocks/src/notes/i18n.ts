import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbNotes = defineNamespace({
  addToNote: 'Legg til i notat',
  askAbout: 'Spør om dette',
  editorLabel: 'Notatet ditt',
  empty:
    'Marker tekst i et svar og velg «Legg til i notat». Teksten kommer hit med kildene sine, og du kan skrive videre i den.',
  sourcesHeading: 'Kilder',
  copy: 'Kopier notatet',
  copied: 'Kopiert',
  download: 'Last ned notatet',
  fileName: 'notat',
});

export const enNotes = {
  addToNote: 'Add to note',
  askAbout: 'Ask about this',
  editorLabel: 'Your note',
  empty:
    'Select text in an answer and choose «Add to note». The text comes here with its sources, and you can keep writing in it.',
  sourcesHeading: 'Sources',
  copy: 'Copy the note',
  copied: 'Copied',
  download: 'Download the note',
  fileName: 'note',
} satisfies Translation<typeof nbNotes>;

export const nb = defineCatalogue({ notes: nbNotes });
export const en = { notes: enNotes } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
