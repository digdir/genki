import type { Translation } from '@genai/i18n';
import type { techniques as nb } from '../nb/techniques.js';

export const techniques = {
  notFound: 'No technique {id}.',
  versionNotFound: 'The technique has no version {version}.',
  presetModelNotGranted:
    'The preset {preset} uses the model {model}, which the service is not granted. Add it to the service models first.',
  presetModelOutsideResidency:
    'The preset {preset} uses the model {model}, which processes data in {residency}, outside the {allowed} the service requires.',
  bindingModelNotGranted:
    'The role {role} uses the model {model}, which the service is not granted. Add it to the service models first.',
  bindingModelOutsideResidency:
    'The model {model} processes data in {residency}, outside the {allowed} the service requires.',
  notTechniqueBinding:
    '{flow} is not a technique, so it takes no preset, fills, instructions, answer settings or model roles.',
  nothingToCopy: 'No technique {from} to copy.',
  digdirReadOnlyTitle: "The technique is Digdir's",
  digdirReadOnly: 'Copy {id} into the organisation to change it.',
  idTakenTitle: 'The id is taken',
  idTaken: 'The organisation already has a step flow with the id {id}.',
  reservedId: '{id} cannot be used as an id.',
  inUseTitle: 'The technique is in use',
  usedBy: 'The service {service} uses the technique.',
  usedByOthers: '{count} services in other organisations use the technique.',
  usedByInternal: '{count} internal services use the technique.',
  staleTitle: 'The technique has changed',
  stale: 'Version {latest} was saved after version {expected}. Load it again.',
  ifMatchMissing: 'Send the version you changed in if-match, like "3".',
  noOriginTitle: 'Nothing to update from',
  noOrigin: 'The technique is not a copy of a Digdir technique.',
  originCurrent: 'The technique already has the newest version of {origin}.',
  notTechnique: 'The definition must be a step flow with spec.technique.',
  alreadyCurrent: 'Version {version} is already the newest.',
  invalidTitle: 'The technique is invalid',
  badBody: 'The request could not be read.',
} satisfies Translation<typeof nb>;
