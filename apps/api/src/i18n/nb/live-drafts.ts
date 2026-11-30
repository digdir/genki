import { defineNamespace } from '@genai/i18n';

export const liveDrafts = defineNamespace({
  badQuery: 'Oppgi utkastet, revisjonen og fanen.',
  badPresence: 'Oppgi fanen og høyst 20 valgte deler.',
  badProposal: 'Forslaget må ha revisjonen det bygger på og mellom 1 og 200 endringer.',
  badClose: 'Oppgi om forslaget ble tatt i bruk eller avvist.',
  fullTitle: 'For mange åpne økter',
  full: 'For mange har dette designelementet åpent nå. Lukk en fane du ikke trenger, eller prøv igjen om litt.',
  limitedTitle: 'For mange oppdateringer',
  limited: 'Vent litt før du sender hvor du er igjen.',
  proposalsFullTitle: 'For mange åpne forslag',
  proposalsFull: 'Ta i bruk eller avvis noen av forslagene først.',
  proposalTaken: 'Det finnes allerede et forslag med denne id-en.',
  noProposal: 'Fant ikke noe åpent forslag med denne id-en.',
  tooLarge: 'Forespørselen er for stor.',
});
