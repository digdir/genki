import type { Translation } from '@genai/i18n';
import type { systemReasons as source } from '../nb/system-reasons.js';

export const systemReasons = {
  draftSaved: 'Draft saved from the builder',
  draftDeleted: 'Draft deleted from the builder',
  draftRebased: 'Draft updated with published changes',
} satisfies Translation<typeof source>;
