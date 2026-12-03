import { asServiceDefinition } from '../../data/service-definition';
import type { PlainKey, T } from '../../i18n';
import type { PublishedDefinition } from '../../types';
import { lineDiff } from '../quality/diff';
import { changeLabel, changeText, type ChangeNames } from '../services/setup-change-text';
import { draftChanges, type DraftChange } from '../services/setup-diff';
import { v3Changes } from './design-changes';

export const changeTags = ['model', 'instructions', 'interface', 'sourceRule', 'sources'] as const;

export type ChangeTag = (typeof changeTags)[number];

export const changeFilters = ['all', 'model', 'instructions', 'interface'] as const;

export type ChangeFilter = (typeof changeFilters)[number];

export const changeTagKeys: Record<ChangeTag, PlainKey> = {
  model: 'v3Log.tagModel',
  instructions: 'v3Log.tagInstructions',
  interface: 'v3Log.tagInterface',
  sourceRule: 'v3Log.tagSourceRule',
  sources: 'v3Log.tagSources',
};

export const tagOf = (c: DraftChange): ChangeTag | undefined =>
  c.area === 'model'
    ? 'model'
    : c.topic === 'instructions' || c.topic === 'examples' || c.topic === 'languages'
      ? 'instructions'
      : c.topic === 'design' || (c.topic === 'other' && c.subject === 'interface')
        ? 'interface'
        : c.topic === 'sourceRule' || (c.topic === 'guard' && c.subject === 'require-sources')
          ? 'sourceRule'
          : c.area === 'sources'
            ? 'sources'
            : undefined;

export const tagLabels = (t: T, changes: DraftChange[]) => [
  ...new Set(
    changes.map((c) => {
      const tag = tagOf(c);
      return tag ? t(changeTagKeys[tag]) : changeLabel(t, c);
    }),
  ),
];

export type DiffLine = { op: 'add' | 'remove' | 'note'; text: string };

const swapped = new Set(['model', 'fallback', 'strategy', 'output', 'riskClass', 'name']);

export const diffLines = (t: T, changes: DraftChange[], names: ChangeNames): DiffLine[] =>
  changes.flatMap((c): DiffLine[] => {
    if (c.topic === 'instructions')
      return lineDiff(c.before ?? '', c.after ?? '')
        .filter(([op]) => op !== 'same')
        .map(([op, text]) => ({ op: op === 'add' ? 'add' : 'remove', text }));
    if (swapped.has(c.topic) && c.before !== c.after) {
      const label = changeLabel(t, c);
      const name = (v: string) =>
        c.topic === 'model' || c.topic === 'fallback' ? names.model(v) : v;
      return [
        ...(c.before ? [{ op: 'remove' as const, text: `${label}: ${name(c.before)}` }] : []),
        ...(c.after ? [{ op: 'add' as const, text: `${label}: ${name(c.after)}` }] : []),
      ];
    }
    return [{ op: 'note', text: changeText(t, c, names) }];
  });

export interface Publish {
  version: PublishedDefinition;
  changes: DraftChange[] | undefined;
  tags: Set<ChangeTag>;
}

export const publishesOf = (versions: PublishedDefinition[]): Publish[] => {
  const ordered = [...versions].sort((a, b) => a.version - b.version);
  return ordered
    .map((version, i) => {
      const before = ordered[i - 1];
      const was = before ? asServiceDefinition(before.definition) : undefined;
      const now = asServiceDefinition(version.definition);
      const changes = was ? v3Changes(draftChanges(was, now), was, now) : undefined;
      const tags = new Set(
        (changes ?? []).map(tagOf).filter((tag): tag is ChangeTag => tag !== undefined),
      );
      return { version, changes, tags };
    })
    .reverse();
};

export const filesToRemove = (current: Record<string, string>, restored: Record<string, string>) =>
  Object.keys(current).filter((path) => !(path in restored));
