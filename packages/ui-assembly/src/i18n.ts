// The assembly's words, with bokmål as the source and English held to it, as the blocks keep
// theirs. The blocks' catalogue is part of it, so a word a block already has is read from there:
// the blocks' names from `builder`, «Ny tråd» from `threads`, «Avgrenset til» from `conversation`,
// «Vis i dokumentet» from `documentView`.
import { defineCatalogue, defineNamespace, intlLocale, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';
import { uiBlocksEn, uiBlocksNb } from '@genai/ui-blocks';

const nbAssembly = defineNamespace({
  finished: 'Svaret i «{title}» er klart.',
  finishedOpen: 'Åpne',
  finishedClose: 'Lukk',
  threadNotFoundTitle: 'Fant ikke tråden',
  threadNotFound: 'Den kan være slettet, eller lenken kan være feil.',
  threadFailed: 'Kunne ikke hente tråden',
  // Why, in the reader's words, never the error's own (kunnskapsassistenten's LiveChatClient).
  unreached: 'Fikk ikke kontakt med tjenesten.',
  answeredWithStatus: 'Tjenesten svarte med feilkode {status}.',
  emptyThreadTitle: 'Tråden har ingen meldinger ennå',
  emptyThread: 'Still et spørsmål for å starte samtalen.',
  serviceFailedTitle: 'Fikk ikke kontakt med tjenesten',
  serviceFailed: 'Spørsmål kan ikke sendes før tjenesten svarer.',
  serviceFailedStatus:
    'Spørsmål kan ikke sendes før tjenesten svarer. Den svarte med feilkode {status}.',
  notesTrial: 'Notater',
  notesTrialDescription:
    'Marker tekst i et svar og legg den i et notat med kildene. Notatet står i verktøypanelet.',
  technicalDetails: 'Tekniske detaljer',
  technicalDetailsDescription:
    'Viser stegene genki sendte under Fremgangsmåte, slik de kom. For dem som utvikler tjenesten.',
  stripChange: 'Endre',
  stripClose: 'Lukk',
  // The next look's filter panel beside the threads, as dev-filter-panel names its region.
  filterForThread: 'Filter for tråden',
  // The next look's secondary panel, as the dev-verktoy boards name it: «Skjul verktøypanelet».
  toolsPanel: 'Verktøypanelet',
  // The next look's question field, on a new thread and in a conversation.
  fieldStart: 'Still et spørsmål',
  fieldStartPlaceholder: 'Skriv her …',
  fieldFollowUp: 'Spør videre',
  fieldFollowUpPlaceholder: 'Spør videre …',
  // Under an answer, a file of the conversation too long to read whole (#1170).
  searchedFile: 'Søkte i {name}: for lang til å leses hel.',
  memoryFromThreads: 'Fra tråder',
  readingFile: '{name} leses fortsatt',
  approachEmpty: 'Fremgangsmåten vises her når du stiller et spørsmål.',
  approachNotKept:
    'Fremgangsmåten lagres ikke med svarene i tråden. Den vises her når du stiller et nytt spørsmål.',
  approachWaiting: 'Venter på det første steget …',
  noChatTitle: 'Legg Samtale i midten for å prøve assistenten.',
  noChat: 'Uten Samtale kan du ikke prøve assistenten.',
  emptyMain: 'Ingen designelementer i midten.',
  unavailableBlock: 'Blokken kan ikke vises',
  unavailableBlockHelp: 'Denne verten har ingen innebygd blokk for {ref}.',
  codeBlockSilent: 'Designelementet svarer ikke.',
  codeBlockStopped: 'Designelementet ble stoppet.',
  codeBlockFrom: 'Fra {publisher}',
  skipToField: 'Hopp til skrivefeltet ({modifier} + /)',
  corpusChanged: 'Byttet til {corpus}. Du har fått en ny tråd, og filteret er tømt.',
  tabTitle: '{page} – {assistant}',
  aboutDocument: 'Om «{title}»: {question}',
  aboutQuote: 'Om dette utdraget fra svaret:\n\n> {quote}\n\n{question}',
  planStarted: 'Start planen',
  filterTooLarge: '{field}: for mange er valgt. Velg høyst {max}, eller alle unntatt høyst {max}.',
  documentsNoSearch: 'Denne samlingen kan ikke søkes i. Tøm søket for å se dokumentene.',
  documentsForbidden:
    'Du har ikke tilgang til å se dokumentene. Filteret gjelder likevel når du spør.',
  documentsTooLarge:
    'Filteret er for stort til å vise dokumentene. Velg færre verdier for å se dem.',
  // What a host that only tries the assistant says in place of sending (`useLogOnly`).
  logOnlyFeedback: 'Ville sendt tilbakemelding: {rating}. Ikke sendt i forhåndsvisningen.',
  logOnlyFeedbackReasons:
    'Ville sendt tilbakemelding: {rating} ({reasons}). Ikke sendt i forhåndsvisningen.',
  ratingUp: 'tommel opp',
  ratingDown: 'tommel ned',
  logOnlyRename:
    'Ville gitt tråden nytt navn: «{title}». Ikke endret i genki: det gamle navnet er tilbake når du laster siden på nytt.',
  logOnlyDelete:
    'Ville slettet tråden «{title}». Ikke slettet i genki: den er tilbake når du laster siden på nytt.',
  stepPlanQueries: 'Forsto spørsmålet',
  stepInspectFilters: 'Så på hvilke kilder tråden leser fra',
  stepSourceFacts: 'Så på hva kilden inneholder',
  stepServiceFacts: 'Så på fakta om tjenesten',
  stepSearch: 'Lette etter steder som handler om spørsmålet',
  stepReadChunks: 'Leste de relevante delene nøye',
  stepRerankResults: 'Valgte ut det som svarer på spørsmålet',
  stepReportGaps: 'Det jeg ikke fant',
  stepGenerateResponse: 'Skrev svaret',
  stepOutOfTime: 'Tiden gikk ut',
  stepCheckSkipped: 'Hoppet over kontrollen, tiden var ute',
  stepClaimsRemoved: 'Fjernet påstander kildene ikke støtter',
  stepDraftDiscarded: 'Forkastet et utkast',
  stepAnswerCut: 'Svaret ble kuttet',
  stepReadFailed: 'Noe kunne ikke leses',
  memorySaveFailed: 'Endringen ble ikke lagret. Prøv igjen.',
  memoryLoadFailed: 'Fikk ikke hentet det nyeste. Viser det vi hadde.',
});

const enAssembly = {
  finished: 'The answer in “{title}” is ready.',
  finishedOpen: 'Open',
  finishedClose: 'Close',
  threadNotFoundTitle: 'Thread not found',
  threadNotFound: 'It may have been deleted, or the link may be wrong.',
  threadFailed: 'Could not load the thread',
  unreached: 'Could not reach the service.',
  answeredWithStatus: 'The service answered with error code {status}.',
  emptyThreadTitle: 'The thread has no messages yet',
  emptyThread: 'Ask a question to start the conversation.',
  serviceFailedTitle: 'Could not reach the service',
  serviceFailed: 'Questions cannot be sent until the service answers.',
  serviceFailedStatus:
    'Questions cannot be sent until the service answers. It answered with error code {status}.',
  notesTrial: 'Notes',
  notesTrialDescription:
    'Select text in an answer and add it to a note with its sources. The note is in the tools panel.',
  technicalDetails: 'Technical details',
  technicalDetailsDescription:
    'Shows the steps genki sent under Approach, as they came. For those who develop the service.',
  stripChange: 'Change',
  stripClose: 'Close',
  filterForThread: 'The thread’s filter',
  toolsPanel: 'Tool panel',
  fieldStart: 'Ask a question',
  fieldStartPlaceholder: 'Write here …',
  fieldFollowUp: 'Ask a follow-up',
  fieldFollowUpPlaceholder: 'Ask a follow-up …',
  searchedFile: 'Searched {name}: too long to read whole.',
  memoryFromThreads: 'From threads',
  readingFile: '{name} is still being read',
  approachEmpty: 'The approach shows here when you ask a question.',
  approachNotKept:
    'The approach is not kept with the answers in the thread. It shows here when you ask a new question.',
  approachWaiting: 'Waiting for the first step …',
  noChatTitle: 'Put Chat in the middle to try the assistant.',
  noChat: 'Without Chat there is no conversation to try.',
  emptyMain: 'No design elements in the middle.',
  unavailableBlock: 'The block cannot be shown',
  unavailableBlockHelp: 'This host has no built-in block for {ref}.',
  codeBlockSilent: 'The design element does not respond.',
  codeBlockStopped: 'The design element was stopped.',
  codeBlockFrom: 'From {publisher}',
  skipToField: 'Skip to the question field ({modifier} + /)',
  corpusChanged: 'Switched to {corpus}. You have a new thread, and the filter is cleared.',
  tabTitle: '{page} – {assistant}',
  aboutDocument: 'About “{title}”: {question}',
  aboutQuote: 'About this excerpt from the answer:\n\n> {quote}\n\n{question}',
  planStarted: 'Start the plan',
  filterTooLarge: '{field}: too many are selected. Select at most {max}, or all but at most {max}.',
  documentsNoSearch: 'This collection cannot be searched. Clear the search to see the documents.',
  documentsForbidden: 'You may not see the documents. The filter still applies when you ask.',
  documentsTooLarge:
    'The filter is too large to list the documents. Select fewer values to see them.',
  logOnlyFeedback: 'Would have sent feedback: {rating}. Not sent in the preview.',
  logOnlyFeedbackReasons:
    'Would have sent feedback: {rating} ({reasons}). Not sent in the preview.',
  ratingUp: 'thumbs up',
  ratingDown: 'thumbs down',
  logOnlyRename:
    'Would have renamed the thread “{title}”. Not changed in genki: the old name is back when you reload the page.',
  logOnlyDelete:
    'Would have deleted the thread “{title}”. Not deleted in genki: it is back when you reload the page.',
  stepPlanQueries: 'Understood the question',
  stepInspectFilters: 'Looked at which sources the thread reads from',
  stepSourceFacts: 'Looked at what the source holds',
  stepServiceFacts: 'Looked at facts about the service',
  stepSearch: 'Looked for passages about the question',
  stepReadChunks: 'Read the relevant parts closely',
  stepRerankResults: 'Picked what answers the question',
  stepReportGaps: 'What I did not find',
  stepGenerateResponse: 'Wrote the answer',
  stepOutOfTime: 'Ran out of time',
  stepCheckSkipped: 'Skipped the check, out of time',
  stepClaimsRemoved: 'Removed claims the sources do not support',
  stepDraftDiscarded: 'Discarded a draft',
  stepAnswerCut: 'The answer was cut short',
  stepReadFailed: 'Some of it could not be read',
  memorySaveFailed: 'The change was not saved. Try again.',
  memoryLoadFailed: 'Could not get the latest. Showing what we had.',
} satisfies Translation<typeof nbAssembly>;

export const nb = defineCatalogue({ ...uiBlocksNb, assembly: nbAssembly });
export const en = { ...uiBlocksEn, assembly: enAssembly } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });

export type AssemblyTranslator = ReturnType<typeof translator>;

/**
 * A panel named after what is in it, as one phrase in the reader's language: «Tråder og filter»,
 * «Fremgangsmåte, kilder og dokumentvisning».
 */
export const phrase = (t: AssemblyTranslator, parts: readonly string[]) => {
  const tag = intlLocale(t.locale);
  return new Intl.ListFormat(tag, { type: 'conjunction' }).format(
    parts.map((part, at) => (at === 0 ? part : part.toLocaleLowerCase(tag))),
  );
};
