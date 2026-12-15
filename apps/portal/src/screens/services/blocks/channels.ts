import type { Channel } from '@genai/ui-blocks/builder';

/** A draft keeps this visit's threads and reads facets; its feedback is shown, never sent. */
export const draftChannels: readonly Channel[] = ['conversations', 'facets', 'feedback'];
