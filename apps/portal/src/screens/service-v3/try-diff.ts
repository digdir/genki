import type { T } from '../../i18n';
import type { DraftChange } from '../services/setup-diff';
import { citedSources } from './run-answer';
import { modelOfSteps } from './run-explain';
import type { TrySide } from './try-store';

const groupKeys = {
  model: 'v3Try.diffModel',
  instructions: 'v3Try.diffInstructions',
  sources: 'v3Try.diffSources',
  sourceRule: 'v3Try.diffSourceRule',
  how: 'v3Try.diffHow',
  design: 'v3Try.diffDesign',
  other: 'v3Try.diffOther',
} as const;

type Group = keyof typeof groupKeys | 'gate';

const groupOf = (c: DraftChange): Group =>
  c.topic === 'model' || c.topic === 'fallback'
    ? 'model'
    : c.topic === 'instructions' || c.topic === 'examples' || c.topic === 'languages'
      ? 'instructions'
      : c.topic === 'dataset' || c.topic === 'knowledge' || c.topic === 'tool'
        ? 'sources'
        : c.topic === 'sourceRule' || (c.topic === 'guard' && c.subject === 'require-sources')
          ? 'sourceRule'
          : c.topic === 'gate' || c.topic === 'quality'
            ? 'gate'
            : c.topic === 'strategy' || c.topic === 'settings'
              ? 'how'
              : c.topic === 'design'
                ? 'design'
                : 'other';

export const changeSummary = (changes: DraftChange[], t: T) => {
  const counts = new Map<Group, number>();
  for (const c of changes) counts.set(groupOf(c), (counts.get(groupOf(c)) ?? 0) + 1);
  const names = [...counts].map(([group, count]) =>
    group === 'gate' ? t('v3Try.diffGates', { count }) : t(groupKeys[group]),
  );
  return t('v3Try.compareChanges', { count: changes.length, list: names.join(', ') });
};

const whatKeys = {
  model: 'v3Try.diffWhatModel',
  instructions: 'v3Try.diffWhatInstructions',
  sources: 'v3Try.diffWhatSources',
  sourceRule: 'v3Try.diffWhatSourceRule',
  how: 'v3Try.diffWhatHow',
  other: 'v3Try.diffWhatOther',
} as const;

const changedLine = (changes: DraftChange[], t: T, modelShown: boolean, also: boolean) => {
  const groups = [...new Set(changes.map(groupOf))].filter(
    (g): g is keyof typeof whatKeys => g in whatKeys && !(g === 'model' && modelShown),
  );
  if (!groups.length) return [];
  const what = groups.map((g) => t(whatKeys[g])).join(', ');
  return [t(also ? 'v3Try.diffAlso' : 'v3Try.diffChanged', { what })];
};

const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;

const close = (a: number | null | undefined, b: number | null | undefined, share: number) =>
  a === b ||
  (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= share * Math.max(a, b));

export const differences = (
  inUse: TrySide,
  test: TrySide,
  t: T,
  modelName: (id: string) => string,
  format: { kr: (n: number) => string; seconds: (ms: number) => string },
  changes: DraftChange[] = [],
): string[] => {
  const sameText = inUse.text.trim() === test.text.trim();
  const costA = inUse.result?.costNok;
  const costB = test.result?.costNok;
  const timeA = inUse.result?.timeMs;
  const timeB = test.result?.timeMs;
  const sameCost =
    close(costA, costB, 0.1) ||
    (typeof costA === 'number' &&
      typeof costB === 'number' &&
      format.kr(costA) === format.kr(costB));
  const sameTime = close(timeA, timeB, 0.15);
  if (sameText && sameCost && sameTime)
    return [t('v3Try.sameAnswer'), ...changedLine(changes, t, false, false)];
  const lines: string[] = sameText ? [t('v3Try.sameText')] : [];
  const modelA = modelName(modelOfSteps(inUse.steps) ?? inUse.model);
  const modelB = modelName(modelOfSteps(test.steps) ?? test.model);
  if (modelA !== modelB) lines.push(t('v3Try.diffModelLine', { inUse: modelA, test: modelB }));
  lines.push(...changedLine(changes, t, modelA !== modelB, modelA !== modelB));
  if (!sameCost && typeof costA === 'number' && typeof costB === 'number')
    lines.push(t('v3Try.diffCost', { test: format.kr(costB), inUse: format.kr(costA) }));
  if (!sameTime && timeA !== undefined && timeB !== undefined)
    lines.push(t('v3Try.diffTime', { test: format.seconds(timeB), inUse: format.seconds(timeA) }));
  if (sameText) return lines;
  const readA = inUse.result?.stats?.chunksRead;
  const readB = test.result?.stats?.chunksRead;
  if (readA !== undefined && readB !== undefined && readA !== readB)
    lines.push(t('v3Try.diffRead', { inUse: readA, test: readB }));
  const sourcesA = citedSources(inUse.result).length;
  const sourcesB = citedSources(test.result).length;
  if (sourcesA !== sourcesB)
    lines.push(t('v3Try.diffSourcesLine', { inUse: sourcesA, test: sourcesB }));
  const lengthA = words(inUse.text);
  const lengthB = words(test.text);
  if (lengthA !== lengthB)
    lines.push(
      t(lengthB < lengthA ? 'v3Try.diffShorter' : 'v3Try.diffLonger', {
        inUse: lengthA,
        test: lengthB,
      }),
    );
  return lines.length ? lines : [t('v3Try.diffWording')];
};
