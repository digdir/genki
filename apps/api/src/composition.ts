// createPlatform and its parts live in ./composition/, one file per area (#1498).
export { createPlatform } from './composition/index.js';
export { platformModules } from './composition/modules.js';
export { serviceRequirement, defaultGates, type EarlierPass } from './composition/gates.js';
export {
  type Caller,
  callerFrom,
  platformCaller,
  tenantCallsPerMinuteSetting,
} from './composition/callers.js';
export type { PlatformInput } from './composition/input.js';
export {
  strategyInputSchemas,
  type ResolverHooks,
  variantDisplayName,
  capabilityResolver,
  resolvesTo,
  type OptionCache,
  facetOptions,
  serviceDatasets,
  askFilterIssues,
} from './composition/resolver.js';
export { defaultServiceLimits, type QuarantinedDefinition } from '@genai/composition';
export type { Catalogs } from '@genai/composition';
export { definitionSubject } from './definition-subject.js';
