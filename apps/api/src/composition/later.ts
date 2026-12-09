import type { AddressesParts } from './hosting.js';
import type { CallersParts } from './callers.js';
import type { IngestionParts } from './ingestion.js';
import type { DefinitionStore } from '@genai/definitions';
import type { ModuleDeps, PlatformModule } from '../platform-modules.js';

/**
 * Values an area reads in a closure, built by an area that runs after it. createPlatform
 * writes each getter; calling one before its area has run throws, as reading the const did.
 */
export interface Later {
  addressOnPublish: () => AddressesParts['addressOnPublish'];
  caseSlots: () => CallersParts['caseSlots'];
  config: () => IngestionParts['config'];
  definitions: () => DefinitionStore;
  directory: () => CallersParts['directory'];
  moduleDeps: () => ModuleDeps;
  modules: () => PlatformModule[];
}
