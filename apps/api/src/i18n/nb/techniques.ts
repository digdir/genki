import { defineNamespace } from '@genai/i18n';

export const techniques = defineNamespace({
  notFound: 'Fant ingen teknikk {id}.',
  versionNotFound: 'Teknikken har ingen versjon {version}.',
  presetModelNotGranted:
    'Forhåndsvalget {preset} bruker modellen {model}, som tjenesten ikke har tilgang til. Legg den til i modellene til tjenesten først.',
  presetModelOutsideResidency:
    'Forhåndsvalget {preset} bruker modellen {model}, som behandler data i {residency}, utenfor {allowed} som tjenesten krever.',
  bindingModelNotGranted:
    'Rollen {role} bruker modellen {model}, som tjenesten ikke har tilgang til. Legg den til i modellene til tjenesten først.',
  bindingModelOutsideResidency:
    'Modellen {model} behandler data i {residency}, utenfor {allowed} som tjenesten krever.',
  notTechniqueBinding:
    '{flow} er ikke en teknikk, så den tar ikke forhåndsvalg, fyll, instruksjoner, svarinnstillinger eller modellroller.',
  nothingToCopy: 'Fant ingen teknikk {from} å kopiere.',
  digdirReadOnlyTitle: 'Teknikken er Digdirs',
  digdirReadOnly: 'Kopier {id} til organisasjonen for å endre den.',
  idTakenTitle: 'Id-en er i bruk',
  idTaken: 'Organisasjonen har allerede en stegflyt med id-en {id}.',
  reservedId: '{id} kan ikke brukes som id.',
  inUseTitle: 'Teknikken er i bruk',
  usedBy: 'Tjenesten {service} bruker teknikken.',
  usedByOthers: '{count} tjenester i andre organisasjoner bruker teknikken.',
  usedByInternal: '{count} interne tjenester bruker teknikken.',
  staleTitle: 'Teknikken er endret',
  stale: 'Versjon {latest} er lagret etter versjon {expected}. Last den inn på nytt.',
  ifMatchMissing: 'Send versjonen du endret i if-match, for eksempel "3".',
  noOriginTitle: 'Ingenting å oppdatere fra',
  noOrigin: 'Teknikken er ikke kopiert fra en teknikk fra Digdir.',
  originCurrent: 'Teknikken har allerede den nyeste versjonen av {origin}.',
  notTechnique: 'Definisjonen må være en stegflyt med spec.technique.',
  alreadyCurrent: 'Versjon {version} er allerede den nyeste.',
  invalidTitle: 'Teknikken er ugyldig',
  badBody: 'Forespørselen kunne ikke leses.',
});
