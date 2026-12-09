import type { AddressesParts } from './hosting.js';
import type { CallersParts } from './callers.js';
import type { IngestionParts } from './ingestion.js';
import type { DefinitionStore } from '@genai/definitions';
import type { ModuleDeps, PlatformModule } from '../platform-modules.js';

/** Values a closure reads from an area that runs later; createPlatform writes the getters. */
export interface Later {
  addressOnPublish: () => AddressesParts['addressOnPublish'];
  caseSlots: () => CallersParts['caseSlots'];
  config: () => IngestionParts['config'];
  definitions: () => DefinitionStore;
  directory: () => CallersParts['directory'];
  moduleDeps: () => ModuleDeps;
  modules: () => PlatformModule[];
}
