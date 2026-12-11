import { createTranslator, defineCatalogue, type Locale, type Translation } from '@genai/i18n';

const nb = defineCatalogue({
  verifier: {
    partialLead: 'Kildene dekker ikke alt du spør om. Dette mangler:',
    removedClaims: {
      one: 'Én påstand uten støtte i kildene er tatt ut av svaret.',
      other: '{count} påstander uten støtte i kildene er tatt ut av svaret.',
    },
    unchecked: 'Svaret kunne ikke kontrolleres mot kildene. Les kildene selv før du bruker det.',
    partlyChecked:
      '{checked} av {claims} påstander ble kontrollert mot kildene. Les kildene selv for resten.',
    notCovered: 'Kildene dekker ikke dette spørsmålet, så jeg kan ikke svare på det med kilder.',
    fromThread: 'Svaret bygger på det som står tidligere i samtalen, ikke på nye kilder.',
  },
});

const en = {
  verifier: {
    partialLead: 'The sources do not cover everything you ask about. This is missing:',
    removedClaims: {
      one: 'One claim without support in the sources was removed from the answer.',
      other: '{count} claims without support in the sources were removed from the answer.',
    },
    unchecked:
      'The answer could not be checked against the sources. Read the sources before you use it.',
    partlyChecked:
      '{checked} of {claims} claims were checked against the sources. Read the sources for the rest.',
    notCovered: 'The sources do not cover this question, so I cannot answer it with sources.',
    fromThread:
      'The answer builds on what was said earlier in the conversation, not on new sources.',
  },
} satisfies Translation<typeof nb>;

export const verifierCatalogues = { nb, en };

export const verifierText = (locale: Locale) => createTranslator({ nb, en }, locale);
