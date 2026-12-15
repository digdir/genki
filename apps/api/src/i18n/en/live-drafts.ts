import type { Translation } from '@genai/i18n';
import type { liveDrafts as nb } from '../nb/live-drafts.js';

export const liveDrafts = {
  badQuery: 'Give the draft, the revision and the tab.',
  badPresence: 'Give the tab and at most 20 selected parts.',
  badProposal: 'A proposal needs the revision it builds on and between 1 and 200 changes.',
  badClose: 'Say whether the proposal was taken or dismissed.',
  fullTitle: 'Too many open sessions',
  full: 'Too many have this design element open live right now. Close a tab you do not need, or try again in a little while.',
  limitedTitle: 'Too many updates',
  limited: 'Wait a moment before sending where you are again.',
  proposalsFullTitle: 'Too many open proposals',
  proposalsFull: 'Take or dismiss some of the proposals first.',
  proposalTaken: 'A proposal with this id already exists.',
  noProposal: 'No open proposal with this id.',
  tooLarge: 'The request is too large.',
} satisfies Translation<typeof nb>;
