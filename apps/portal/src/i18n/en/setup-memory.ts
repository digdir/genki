import type { Translation } from '@genai/i18n';
import type { memorySetup as source } from '../nb/setup-memory';

export const memorySetup = {
  remember: 'Remember the user',
  rememberHelp:
    'Users can tell the assistant about themselves and let it remember things from earlier conversations. Off until the user turns it on.',
  aboutYouLink: 'See «About you» in the app',
  advanced: 'Advanced',
  retentionDays: 'Retention (days)',
  clearAll: 'Delete all memories',
  clearConfirm: 'Delete',
  cleared: 'Memories deleted: {count}.',
  clearFailed: 'Could not delete the memories.',
  changeOn: 'The service remembers the user',
  changeOff: 'The service no longer remembers the user',
  changeRetention: 'Memory retention changed',
} satisfies Translation<typeof source>;
