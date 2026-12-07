import { defineNamespace } from '@genai/i18n';

export const memorySetup = defineNamespace({
  remember: 'Husk brukeren',
  rememberHelp:
    'Brukeren kan fortelle om seg selv og la assistenten huske ting fra tidligere samtaler. Av til brukeren slår det på.',
  aboutYouLink: 'Se «Om deg» i appen',
  advanced: 'Avansert',
  retentionDays: 'Oppbevaring (dager)',
  clearAll: 'Slett alle minner',
  clearConfirm: 'Slett',
  cleared: 'Minner slettet: {count}.',
  clearFailed: 'Kunne ikke slette minnene.',
  changeOn: 'Tjenesten husker brukeren',
  changeOff: 'Tjenesten husker ikke lenger brukeren',
  changeRetention: 'Oppbevaring av minner endret',
});
