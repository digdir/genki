import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbAnswerActions = defineNamespace({
  copy: 'Kopier',
  copyAnswer: 'Kun svaret',
  copyWithSources: 'Svaret med kildeliste',
  copyLink: 'Lenke til tråden',
  copied: 'Svaret er kopiert.',
  copiedWithSources: {
    one: 'Svaret og {count} kilde er kopiert.',
    other: 'Svaret og {count} kilder er kopiert.',
  },
  linkCopied: 'Lenken til tråden er kopiert.',
  copyFailed: 'Kunne ikke kopiere. Nettleseren tillot det ikke.',
  save: 'Lagre',
  saveInProject: 'Lagre i prosjekt',
  download: 'Last ned',
  downloadWord: 'Word',
  downloadPdf: 'PDF',
  saved: 'Svaret er lagret i {project}.',
  saveFailed: 'Kunne ikke lagre svaret. Prøv igjen om litt.',
  feedback: 'Tilbakemelding på svaret',
  useful: 'Var svaret nyttig?',
  rateUp: 'Svaret var nyttig',
  rateDown: 'Svaret var ikke nyttig',
  whatWrong: 'Hva var galt? (valgfritt)',
  reasonWrong: 'Feil',
  reasonNoSource: 'Mangler kilde',
  reasonOutdated: 'Utdatert',
  reasonHard: 'Vanskelig å forstå',
  comment: 'Kommentar (valgfritt)',
  counter: '{length} av {max} tegn. Ikke skriv personopplysninger.',
  send: 'Send',
  skip: 'Hopp over',
  // No longer drawn: kept for one release so a stored override of it still validates.
  thanksDetails: 'Takk! Tilbakemeldingen lagres for tjenesten, ikke for deg som person.',
  thanks: 'Takk! Tilbakemeldingen din gjør {service} bedre.',
  // The service the thanks names when the host gives no name.
  theService: 'tjenesten',
  // The dialog's thanks, beside the thumbs once «Tilbakemelding» is closed.
  thanksFeedback: 'Takk for tilbakemeldingen!',
  notSent: 'Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.',
  feedbackTitle: 'Tilbakemelding',
  // The reasons' heading in «Tilbakemelding», where a «Valgfritt» tag says they are optional.
  whatWrongLegend: 'Hva var galt?',
  tellMore: 'Fortell oss mer',
  optional: 'Valgfritt',
  cancel: 'Avbryt',
  close: 'Lukk dialogvindu',
  refine: 'Endre svaret',
  refineShorter: 'Kortere',
  refineLonger: 'Mer utfyllende',
  refineBullets: 'Som punktliste',
  refineTable: 'Som tabell',
  refineScope: 'Bare {type}',
  followUps: 'Forslag til oppfølgingsspørsmål',
});

export const enAnswerActions = {
  copy: 'Copy',
  copyAnswer: 'Only the answer',
  copyWithSources: 'The answer with the source list',
  copyLink: 'Link to the thread',
  copied: 'The answer is copied.',
  copiedWithSources: {
    one: 'The answer and {count} source are copied.',
    other: 'The answer and {count} sources are copied.',
  },
  linkCopied: 'The link to the thread is copied.',
  copyFailed: 'Could not copy. The browser did not allow it.',
  save: 'Save',
  saveInProject: 'Save in project',
  download: 'Download',
  downloadWord: 'Word',
  downloadPdf: 'PDF',
  saved: 'The answer is saved in {project}.',
  saveFailed: 'Could not save the answer. Please try again in a moment.',
  feedback: 'Feedback on the answer',
  useful: 'Was the answer useful?',
  rateUp: 'The answer was useful',
  rateDown: 'The answer was not useful',
  whatWrong: 'What was wrong? (optional)',
  reasonWrong: 'Wrong',
  reasonNoSource: 'Missing source',
  reasonOutdated: 'Out of date',
  reasonHard: 'Hard to understand',
  comment: 'Comment (optional)',
  counter: '{length} of {max} characters. Do not write personal data.',
  send: 'Send',
  skip: 'Skip',
  thanksDetails: 'Thank you! The feedback is stored for the service, not for you as a person.',
  thanks: 'Thank you! Your feedback makes {service} better.',
  theService: 'the service',
  thanksFeedback: 'Thank you for the feedback!',
  notSent: 'The feedback was not sent. Please try sending it again.',
  feedbackTitle: 'Feedback',
  whatWrongLegend: 'What was wrong?',
  tellMore: 'Tell us more',
  optional: 'Optional',
  cancel: 'Cancel',
  close: 'Close dialog',
  refine: 'Change the answer',
  refineShorter: 'Shorter',
  refineLonger: 'More detail',
  refineBullets: 'As a list',
  refineTable: 'As a table',
  refineScope: 'Only {type}',
  followUps: 'Suggested follow-up questions',
} satisfies Translation<typeof nbAnswerActions>;

/**
 * The answer actions' own catalogue. It stays out of the package's shared one, so a host that
 * imports another block, such as Approach, does not load these words. A block that borrows them
 * puts this namespace in its own catalogue.
 */
export const nb = defineCatalogue({ answerActions: nbAnswerActions });
export const en = { answerActions: enAnswerActions } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
