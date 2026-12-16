import {
  isAskSection,
  pathsOutside,
  sectionOfPath,
  type AskSection,
} from '@genai/definitions/setup-sections';
import type { AssistantProposal } from '../../api/assistant';
import type { PlainKey } from '../../i18n';

export type { AskSection };

/** The section a setup section's «Spør» asks about, from its id (`omrade-instructions`). */
export const askSectionOf = (id: string): AskSection | undefined => {
  const section = id.replace(/^omrade-/, '');
  return isAskSection(section) ? section : undefined;
};

export const askSectionTexts: Record<AskSection, { title: PlainKey; question: PlainKey }> = {
  instructions: { title: 'v3Setup.instructionsTitle', question: 'v3Setup.instructionsAsk' },
  sources: { title: 'v3Setup.sourcesTitle', question: 'v3Setup.sourcesAsk' },
  tools: { title: 'v3Setup.toolsTitle', question: 'v3Setup.toolsAsk' },
  how: { title: 'v3Setup.howTitle', question: 'v3Setup.howAsk' },
  depth: { title: 'v3Setup.depthRow', question: 'v3Setup.depthAsk' },
  model: { title: 'v3Setup.modelTitle', question: 'v3Setup.modelAsk' },
};

export interface OffTopic {
  /** The one section the proposal changes instead, when there is one to ask about. */
  elsewhere: AskSection | undefined;
}

/** Whether a proposal made under a section changes anything outside it, and so must not be applied. */
export const offTopic = (
  section: AskSection | undefined,
  draft: Record<string, unknown>,
  proposal: AssistantProposal,
): OffTopic | undefined => {
  if (!section) return undefined;
  if (!proposal.after) return proposal.kind === 'interface' ? { elsewhere: undefined } : undefined;
  const outside = pathsOutside(section, draft, proposal.after);
  if (!outside.length) return undefined;
  const sections = new Set(outside.map(sectionOfPath));
  const [only] = sections;
  return { elsewhere: sections.size === 1 ? only : undefined };
};
