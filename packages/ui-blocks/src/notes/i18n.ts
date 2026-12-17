import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbNotes = defineNamespace({
  addToNote: 'Legg til i notat',
  editorLabel: 'Notatet ditt',
  empty:
    'Marker tekst i et svar og velg «Legg til i notat». Teksten kommer hit med kildene sine, og du kan skrive videre i den.',
  sourcesHeading: 'Kilder',
  sourcePages: { one: 's. {pages}', other: 's. {pages}' },
  untitled: 'Uten tittel',
  copy: 'Kopier notatet',
  copied: 'Kopiert',
  download: 'Last ned notatet',
  showInAnswer: 'Vis i svaret',
  showInAnswerHelp: 'Sett markøren i tekst du har hentet inn, for å finne den i svaret.',
  fileName: 'notat',
});

export const enNotes = {
  addToNote: 'Add to note',
  editorLabel: 'Your note',
  empty:
    'Select text in an answer and choose «Add to note». The text comes here with its sources, and you can keep writing in it.',
  sourcesHeading: 'Sources',
  sourcePages: { one: 'p. {pages}', other: 'pp. {pages}' },
  untitled: 'Untitled',
  copy: 'Copy the note',
  copied: 'Copied',
  download: 'Download the note',
  showInAnswer: 'Show in the answer',
  showInAnswerHelp: 'Put the cursor in text you brought in, to find it in the answer.',
  fileName: 'note',
} satisfies Translation<typeof nbNotes>;

export const nb = defineCatalogue({ notes: nbNotes });
export const en = { notes: enNotes } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
