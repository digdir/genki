import { defineNamespace } from '@genai/i18n';

export const systemReasons = defineNamespace({
  draftSaved: 'Utkast lagret fra byggeren',
  draftDeleted: 'Utkast slettet fra byggeren',
  draftRebased: 'Utkast oppdatert med publiserte endringer',
  demoRecorder: 'Gjort av demoopptakeren',
  recordingRecorded: 'Opptaket er ferdig',
  recordingFailed: 'Opptaket feilet',
});
