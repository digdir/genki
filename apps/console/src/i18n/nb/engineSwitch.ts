import { defineNamespace } from '@genai/i18n';

export const engineSwitch = defineNamespace({
  title: 'Søkemotor',
  loading: 'Henter søkemotoren',
  current: 'Søkemotor nå: {endpoint}',
  move: 'Flytt til kunnskapsdatabasen',
  target: 'Til søkemotor',
  reingestNote:
    'Dokumentsamlingen leses inn på nytt fra kilden. Tjenestene søker i den gamle søkemotoren til du tar den nye i bruk.',
  start: 'Start flyttingen',
  close: 'Lukk',
  onKnowledge: 'Dokumentsamlingen ligger i kunnskapsdatabasen.',
  noTargets:
    'Det finnes ingen søkemotor i kunnskapsdatabasen ennå. Lag en under Søkemotorer, med tilkoblingen Kunnskapsserveren.',
  route: 'Fra {from} til {to}',
  stateRunning: 'Leser inn',
  stateFailed: 'Innlesingen feilet',
  stateComparing: 'Sammenligner søkene',
  stateReady: 'Klar til å tas i bruk',
  stateActivating: 'Tas i bruk',
  stateActive: 'I bruk',
  stateRolledBack: 'Rullet tilbake',
  stateCancelled: 'Avbrutt',
  progress: '{percent} % ({documents} dokumenter)',
  progressAlready: '{percent} % ({documents} av {total} dokumenter, {already} var allerede med)',
  generation: 'Generasjon {generation}',
  failedDocuments: {
    one: '{count} dokument kunne ikke leses inn',
    other: '{count} dokumenter kunne ikke leses inn',
  },
  estimate:
    'Innlesing på nytt: {costMin}–{costMax} kr, {minutesMin}–{minutesMax} min ({documents} dokumenter)',
  copyEstimate:
    'Kopi: {costMin}–{costMax} kr, {minutesMin}–{minutesMax} min ({documents} dokumenter, {chunks} biter)',
  copyNote:
    'Dokumentsamlingen kopieres fra søkemotoren det ligger i nå, med teksten slik den er der, og får nye vektorer. Tjenestene søker i den gamle søkemotoren til du tar den nye i bruk.',
  model: 'Embeddingmodell',
  chooseModel: 'Velg en modell',
  documents: 'Bare disse dokumentene (valgfritt)',
  documentsHint:
    'Id-ene i søkemotoren nå, skilt med komma eller mellomrom. Et utvalg kan sammenlignes, men ikke tas i bruk.',
  chooseModelFirst: 'Velg en modell for å se hva kopien koster.',
  copyCounts: 'Kopiert: {copied} · hoppet over: {skipped}{reasons} · feilet: {failed}',
  skipNoUuid: '{count} uten UUID',
  skipSameUuid: '{count} med samme UUID',
  skipNoText: '{count} uten tekst',
  subset: 'Et utvalg på {count} dokumenter: det kan sammenlignes, men ikke tas i bruk.',
  notAvailable: 'Flyttingen kan ikke startes.',
  loadingEstimate: 'Regner ut kostnad og tid',
  noEstimate: 'Fikk ikke regnet ut hva flyttingen koster. Prøv igjen.',
  comparison: 'Treff blant de fem første: {from} {before} %, {to} {after} % ({cases} spørsmål)',
  worse: 'Den nye søkemotoren treffer dårligere. Begrunnelsen må ha minst {min} tegn.',
  errorLead: 'Innlesingen stoppet. Feilmeldingen fra plattformen:',
  admission:
    'Innlesingen er sluppet inn til {time}. Da stopper jobbene, om den ikke slippes inn igjen.',
  admissionSoon:
    'Innlesingen er sluppet inn bare til {time}. Slipp den inn igjen før det, ellers stopper den og må startes på nytt.',
  readmit: 'Slipp inn igjen',
  activate: 'Ta i bruk',
  retry: 'Prøv igjen',
  cancel: 'Avbryt flyttingen',
  keptUntil: '{endpoint} beholdes til {date}, så flyttingen kan rulles tilbake.',
  rollback: 'Rull tilbake til {endpoint}',
  failed: 'Plattformen avviste endringen. Prøv igjen.',
});
