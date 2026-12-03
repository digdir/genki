import type { AssistantProposal } from '../../api/assistant';
import { sharedInstructionsOf } from '../../data/service-languages';
import { asServiceDefinition } from '../../data/service-definition';
import type { T } from '../../i18n';
import { lineDiff } from '../quality/diff';
import { changeLabel, changeText, type ChangeNames } from '../services/setup-change-text';
import { draftChanges, type DraftChange } from '../services/setup-diff';

export type ProposalRow =
  { kind: 'line'; op: 'add' | 'remove'; text: string } | { kind: 'change'; text: string };

export interface ProposalDiff {
  labels: string[];
  rows: ProposalRow[];
  field: string;
}

const instructionTopics = new Set<DraftChange['topic']>(['instructions', 'examples', 'languages']);

export const instructionRows = (before: string, after: string): ProposalRow[] =>
  lineDiff(before, after).flatMap(([op, text]) =>
    op === 'same' || !text.trim() ? [] : [{ kind: 'line' as const, op, text }],
  );

export const fieldOf = (change: DraftChange | undefined) =>
  !change ? 'instructions' : instructionTopics.has(change.topic) ? 'instructions' : change.area;

export const proposalDiff = (
  draft: Record<string, unknown>,
  proposal: AssistantProposal,
  t: T,
  names: ChangeNames,
): ProposalDiff | undefined => {
  if (!proposal.after) return undefined;
  const before = asServiceDefinition(draft);
  const after = asServiceDefinition(proposal.after);
  const changes = draftChanges(before, after);
  const rows: ProposalRow[] = [];
  let instructionsDone = false;
  for (const change of changes) {
    if (change.topic === 'instructions') {
      if (instructionsDone) continue;
      instructionsDone = true;
      rows.push(
        ...instructionRows(sharedInstructionsOf(before.spec), sharedInstructionsOf(after.spec)),
      );
    } else rows.push({ kind: 'change', text: changeText(t, change, names) });
  }
  return {
    labels: [...new Set(changes.map((c) => changeLabel(t, c)))],
    rows,
    field: fieldOf(changes[0]),
  };
};
