export * from '../block-look-tokens.js';
import type { BuiltInLookManifest } from '../block-looks.js';
import type { BuiltInBlockId } from '../blocks.js';
import { approachLook } from './approach.js';
import { chatLook } from './chat.js';
import { documentViewLook } from './document-view.js';
import { filterLook } from './filter.js';
import { notesLook } from './notes.js';
import { settingsLook } from './settings.js';
import { sourcesLook } from './sources.js';
import { projectsLook } from './projects.js';
import { threadsLook } from './threads.js';

export const builtInLooks: Partial<Record<BuiltInBlockId, BuiltInLookManifest>> = {
  projects: projectsLook,
  threads: threadsLook,
  settings: settingsLook,
  chat: chatLook,
  filter: filterLook,
  approach: approachLook,
  sources: sourcesLook,
  'document-view': documentViewLook,
  notes: notesLook,
};

export const builtInLookOf = (block: string): BuiltInLookManifest | undefined =>
  Object.hasOwn(builtInLooks, block) ? builtInLooks[block as BuiltInBlockId] : undefined;
