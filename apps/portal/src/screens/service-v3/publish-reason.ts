import type { T } from '../../i18n';
import { changeLabel, type ChangeNames } from '../services/setup-change-text';
import type { DraftChange } from '../services/setup-diff';

const listOf = (t: T, items: string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} ${t('v3Publish.and')} ${items.at(-1)}`;

/** A publish reason written from the changes, such as «Bytter til X og endrer Instruksjoner.» */
export const suggestedReason = (t: T, changes: DraftChange[], names: ChangeNames) => {
  const parts: string[] = [];
  const model = changes.find((c) => c.topic === 'model' && c.after);
  if (model?.after) parts.push(t('v3Publish.reasonModel', { model: names.model(model.after) }));
  const areas = [...new Set(changes.filter((c) => c !== model).map((c) => changeLabel(t, c)))];
  if (areas.length) parts.push(t('v3Publish.reasonAreas', { areas: listOf(t, areas) }));
  if (!parts.length) return '';
  const sentence = listOf(t, parts);
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
};
