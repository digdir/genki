import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbProjects = defineNamespace({
  heading: 'Prosjekter',
  newProject: 'Nytt prosjekt',
  loading: 'Henter prosjekter',
  loadFailed: 'Klarte ikke å hente prosjektene.',
  retry: 'Prøv igjen',
  listLead: 'Et prosjekt samler tråder som hører sammen, med et felles mål.',
  noProjects: 'Du har ingen prosjekter ennå.',
  threadCount: { one: '{count} tråd', other: '{count} tråder' },
  noThreadsCount: 'Ingen tråder',
  changedToday: 'Endret i dag',
  changedOn: 'Endret {date}',
  cardMeta: '{threads} · {changed}',
  formLead:
    'Et prosjekt samler tråder som hører sammen. Det du skriver her, tar assistenten med i alle trådene i prosjektet.',
  editHeading: 'Endre prosjektet',
  name: 'Navn på prosjektet',
  goal: 'Hva er målet med prosjektet?',
  goalHint:
    'Hva skal du finne ut, hvem er det for, og hvordan vil du ha svarene? Du kan endre det senere.',
  nameRequired: 'Prosjektet må ha et navn.',
  nameTooLong: {
    one: 'Navnet kan ha høyst {count} tegn.',
    other: 'Navnet kan ha høyst {count} tegn.',
  },
  goalRequired: 'Skriv hva målet med prosjektet er.',
  goalTooLong: {
    one: 'Målet kan ha høyst {count} tegn.',
    other: 'Målet kan ha høyst {count} tegn.',
  },
  existing: 'Tråder du har fra før',
  optional: 'Valgfritt',
  existingHint:
    'Flytt tråder inn i prosjektet, så får de samme mål. Du kan også flytte tråder senere fra selve tråden.',
  showingLatest: 'Viser de {shown} siste av {count} tråder',
  create: 'Opprett prosjekt',
  save: 'Lagre',
  cancel: 'Avbryt',
  saveFailed: 'Klarte ikke å lagre prosjektet. Prøv igjen.',
  created: 'Prosjektet er opprettet. Nye tråder du starter her, får med seg målet.',
  goalHeading: 'Målet med prosjektet',
  edit: 'Endre',
  threadsHeading: { one: 'Tråder i prosjektet, {count}', other: 'Tråder i prosjektet, {count}' },
  noThreads: 'Ingen tråder ennå.',
  startThread: 'Start en tråd i prosjektet',
  deleteProject: 'Slett prosjektet',
  deleteQuestion: 'Slette prosjektet?',
  deleteWarning: {
    one: '«{name}» blir borte. Tråden i prosjektet går tilbake til «Tråder» og svarer uten målet fra neste spørsmål.',
    other:
      '«{name}» blir borte. De {count} trådene i prosjektet går tilbake til «Tråder» og svarer uten målet fra neste spørsmål.',
  },
  deleteWarningEmpty: '«{name}» blir borte. Det er ingen tråder i prosjektet.',
  deleteConfirm: 'Slett prosjektet',
  deleteFailed: 'Klarte ikke å slette «{name}». Prosjektet er fortsatt her.',
  close: 'Lukk',
  moveTrigger: 'Legg i prosjekt',
  moveHeading: 'Flytt tråden til',
  moveNone: 'Ingen prosjekt',
  moveNote: 'Tråden får målet i prosjektet fra neste spørsmål.',
  moved: 'Tråden ligger nå i «{name}».',
  movedOut: 'Tråden ligger ikke lenger i et prosjekt.',
  moveFailed: 'Klarte ikke å flytte tråden.',
  inProject: 'I prosjektet «{name}»',
});

export const enProjects = {
  heading: 'Projects',
  newProject: 'New project',
  loading: 'Loading projects',
  loadFailed: 'Could not load the projects.',
  retry: 'Try again',
  listLead: 'A project gathers threads that belong together, with a shared goal.',
  noProjects: 'You have no projects yet.',
  threadCount: { one: '{count} thread', other: '{count} threads' },
  noThreadsCount: 'No threads',
  changedToday: 'Changed today',
  changedOn: 'Changed {date}',
  cardMeta: '{threads} · {changed}',
  formLead:
    'A project gathers threads that belong together. What you write here, the assistant takes into every thread in the project.',
  editHeading: 'Edit the project',
  name: 'Name of the project',
  goal: 'What is the goal of the project?',
  goalHint:
    'What do you want to find out, who is it for, and how do you want the answers? You can change it later.',
  nameRequired: 'The project needs a name.',
  nameTooLong: {
    one: 'The name can have at most {count} character.',
    other: 'The name can have at most {count} characters.',
  },
  goalRequired: 'Write what the goal of the project is.',
  goalTooLong: {
    one: 'The goal can have at most {count} character.',
    other: 'The goal can have at most {count} characters.',
  },
  existing: 'Threads you already have',
  optional: 'Optional',
  existingHint:
    'Move threads into the project, and they get the same goal. You can also move threads later from the thread itself.',
  showingLatest: 'Showing the {shown} latest of {count} threads',
  create: 'Create project',
  save: 'Save',
  cancel: 'Cancel',
  saveFailed: 'Could not save the project. Try again.',
  created: 'The project is created. New threads you start here take the goal with them.',
  goalHeading: 'The goal of the project',
  edit: 'Edit',
  threadsHeading: {
    one: 'Threads in the project, {count}',
    other: 'Threads in the project, {count}',
  },
  noThreads: 'No threads yet.',
  startThread: 'Start a thread in the project',
  deleteProject: 'Delete the project',
  deleteQuestion: 'Delete the project?',
  deleteWarning: {
    one: '“{name}” will be gone. The thread in the project goes back to “Threads” and answers without the goal from its next question.',
    other:
      '“{name}” will be gone. The {count} threads in the project go back to “Threads” and answer without the goal from their next question.',
  },
  deleteWarningEmpty: '“{name}” will be gone. There are no threads in the project.',
  deleteConfirm: 'Delete the project',
  deleteFailed: 'Could not delete “{name}”. The project is still here.',
  close: 'Close',
  moveTrigger: 'Add to project',
  moveHeading: 'Move the thread to',
  moveNone: 'No project',
  moveNote: 'The thread gets the project’s goal from its next question.',
  moved: 'The thread is now in “{name}”.',
  movedOut: 'The thread is no longer in a project.',
  moveFailed: 'Could not move the thread.',
  inProject: 'In the project “{name}”',
} satisfies Translation<typeof nbProjects>;

/** The projects' own catalogue, apart from the shared one, so a host loads only its words. */
export const nb = defineCatalogue({ projects: nbProjects });
export const en = { projects: enProjects } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
