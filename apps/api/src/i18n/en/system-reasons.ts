import type { Translation } from '@genai/i18n';
import type { systemReasons as source } from '../nb/system-reasons.js';

export const systemReasons = {
  draftSaved: 'Draft saved from the builder',
  draftDeleted: 'Draft deleted from the builder',
  draftRebased: 'Draft updated with published changes',
  demoRecorder: 'Recorded by the demo recorder',
  recordingRecorded: 'Recording finished',
  recordingFailed: 'Recording failed',
} satisfies Translation<typeof source>;
