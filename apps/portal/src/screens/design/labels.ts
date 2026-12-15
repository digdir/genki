import type { BlockState } from '@genai/contracts/blocks';
import type { PlainKey, T } from '../../i18n';

const partKeys: Record<string, PlainKey> = {
  title: 'studio.partTitle',
  head: 'studio.partHead',
  body: 'studio.partBody',
  caption: 'studio.partCaption',
  empty: 'studio.partEmpty',
  disclaimer: 'studio.partDisclaimer',
  documents: 'studio.partDocuments',
  document: 'studio.partDocument',
  subtitle: 'studio.partSubtitle',
  excerpt: 'studio.partExcerpt',
  cited: 'studio.partCited',
};

const nodeKeys: Record<string, PlainKey> = {
  heading: 'studio.nodeHeading',
  paragraph: 'studio.nodeParagraph',
  text: 'studio.nodeParagraph',
  card: 'studio.nodeCard',
  stack: 'studio.nodeGroup',
  row: 'studio.nodeGroup',
  list: 'studio.nodeList',
  link: 'studio.nodeLink',
  badge: 'studio.nodeBadge',
  image: 'studio.nodeImage',
  button: 'studio.nodeButton',
};

const propertyKeys: [string, PlainKey][] = [
  ['border-color', 'studio.propBorderColor'],
  ['border-width', 'studio.propBorderWidth'],
  ['border-radius', 'studio.propRadius'],
  ['font-size', 'studio.propFontSize'],
  ['line-height', 'studio.propLineHeight'],
  ['background', 'studio.propBackground'],
  ['padding', 'studio.propPadding'],
  ['radius', 'studio.propRadius'],
  ['color', 'studio.propColor'],
  ['gap', 'studio.propGap'],
];

export const partLabel = (t: T, part: string) => {
  const key = partKeys[part] ?? partKeys[part.slice(part.lastIndexOf('-') + 1)];
  return key ? t(key) : t('studio.partNamed', { part });
};

export const nodeLabel = (t: T, type: string, id: string) =>
  t('studio.nodeNamed', { kind: t(nodeKeys[type] ?? 'studio.nodePart'), id });

export const variableLabel = (t: T, name: string, block: string, part?: string) => {
  const rest = name.replace(`--genai-${block}-`, '');
  const own = part && rest.startsWith(`${part}-`) ? rest.slice(part.length + 1) : rest;
  const found = propertyKeys.find(([suffix]) => own === suffix || own.endsWith(`-${suffix}`));
  if (!found) return partLabel(t, own);
  const [suffix, key] = found;
  const lead = own.slice(0, own.length - suffix.length).replace(/-$/, '');
  return lead ? `${partLabel(t, lead)}: ${t(key).toLowerCase()}` : t(key);
};

export const stateKey: Record<BlockState, PlainKey> = {
  filled: 'design.stateFilled',
  empty: 'design.stateEmpty',
  loading: 'design.stateLoading',
  error: 'design.stateError',
  partial: 'design.statePartial',
  disabled: 'design.stateDisabled',
};

export const nameOf = (raw: string) =>
  raw.charAt(0).toUpperCase() + raw.slice(1).replace(/-/g, ' ');
