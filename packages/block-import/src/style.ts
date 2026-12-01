import {
  templateLook,
  templateTokens,
  type TemplateLook,
  type TemplateLookProperty,
  type TemplateNode,
  type TemplateToken,
} from '@genai/contracts/block-template';

export type Declarations = Map<string, string>;

const maxValue = 64;

const withoutComments = (css: string) => {
  let out = '';
  let at = 0;
  while (at < css.length) {
    const start = css.indexOf('/*', at);
    if (start < 0) return out + css.slice(at);
    out += css.slice(at, start);
    const end = css.indexOf('*/', start + 2);
    if (end < 0) return out;
    at = end + 2;
  }
  return out;
};

export const declarationsOf = (text: string): Declarations => {
  const out: Declarations = new Map();
  for (const part of text.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    const value = part
      .slice(colon + 1)
      .replace(/!important/gi, '')
      .trim()
      .toLowerCase();
    if (property && value) out.set(property, value);
  }
  return out;
};

const classSelector = /^\.[a-zA-Z][\w-]{0,63}$/;

export interface StyleSheet {
  classes: Map<string, Declarations>;
  declarations: Declarations[];
  other: number;
}

export const styleSheetOf = (css: string): StyleSheet => {
  const sheet: StyleSheet = { classes: new Map(), declarations: [], other: 0 };
  for (const rule of withoutComments(css).split('}')) {
    const open = rule.indexOf('{');
    if (open < 0) continue;
    const declarations = declarationsOf(rule.slice(open + 1));
    sheet.declarations.push(declarations);
    for (const selector of rule.slice(0, open).split(',')) {
      const trimmed = selector.trim();
      if (!classSelector.test(trimmed)) {
        sheet.other += 1;
        continue;
      }
      const name = trimmed.slice(1);
      const own = sheet.classes.get(name) ?? new Map<string, string>();
      for (const [property, value] of declarations) own.set(property, value);
      sheet.classes.set(name, own);
    }
  }
  return sheet;
};

const layoutValues: Record<string, ReadonlySet<string>> = {
  display: new Set(['flex', 'inline-flex', 'block']),
  'flex-direction': new Set(['row', 'column']),
};

const lengthPattern = /^(\d{1,4}(?:\.\d{1,4})?)(px|rem)$/;

const sizes = templateTokens.size.map(Number);

const sizeToken = (value: string): TemplateToken | undefined => {
  if (value.length > maxValue) return undefined;
  const named = /^var\(--ds-size-(\d{1,2})\)$/.exec(value);
  if (named) {
    const n = named[1] ?? '';
    return (templateTokens.size as readonly string[]).includes(n)
      ? (`size.${n}` as TemplateToken)
      : undefined;
  }
  if (value === '0') return 'size.0';
  const length = lengthPattern.exec(value);
  if (!length) return undefined;
  const px = Number(length[1]) * (length[2] === 'rem' ? 16 : 1);
  const units = px / 4;
  const nearest = sizes.reduce((best, n) =>
    Math.abs(n - units) < Math.abs(best - units) ? n : best,
  );
  return `size.${nearest}` as TemplateToken;
};

const radiusToken = (value: string): TemplateToken | undefined => {
  if (value.length > maxValue) return undefined;
  const named = /^var\(--ds-border-radius-([a-z]{2,7})\)$/.exec(value);
  if (named)
    return (templateTokens.radius as readonly string[]).includes(named[1] ?? '')
      ? (`radius.${named[1]}` as TemplateToken)
      : undefined;
  if (value === '50%') return 'radius.full';
  const length = lengthPattern.exec(value);
  if (!length) return undefined;
  const px = Number(length[1]) * (length[2] === 'rem' ? 16 : 1);
  if (px === 0) return undefined;
  if (px <= 3) return 'radius.sm';
  if (px <= 6) return 'radius.md';
  if (px <= 10) return 'radius.lg';
  if (px <= 20) return 'radius.xl';
  return 'radius.full';
};

const shadowToken = (value: string): TemplateToken | undefined => {
  if (value.length > maxValue || value === 'none') return undefined;
  const named = /^var\(--ds-shadow-([a-z]{2})\)$/.exec(value);
  if (named)
    return (templateTokens.shadow as readonly string[]).includes(named[1] ?? '')
      ? (`shadow.${named[1]}` as TemplateToken)
      : undefined;
  return 'shadow.sm';
};

const colorToken = (value: string): TemplateToken | undefined => {
  if (value.length > maxValue) return undefined;
  const role = /^var\(--ds-color-([a-z0-9]{3,8})-[a-z-]{1,40}\)$/.exec(value)?.[1];
  return role && (templateTokens.color as readonly string[]).includes(role)
    ? (`color.${role}` as TemplateToken)
    : undefined;
};

const allEqual = (value: string) => {
  const parts = value.split(/\s+/);
  return parts.length <= 4 && parts.every((part) => part === parts[0]) ? parts[0] : undefined;
};

const mapping: Record<
  string,
  { property: TemplateLookProperty; token: (value: string) => TemplateToken | undefined }
> = {
  gap: { property: 'gap', token: (v) => sizeToken(allEqual(v) ?? '') },
  'row-gap': { property: 'gap', token: sizeToken },
  padding: { property: 'padding', token: (v) => sizeToken(allEqual(v) ?? '') },
  'border-radius': { property: 'radius', token: (v) => radiusToken(allEqual(v) ?? '') },
  'box-shadow': { property: 'shadow', token: shadowToken },
  color: { property: 'color', token: colorToken },
  background: { property: 'color', token: colorToken },
  'background-color': { property: 'color', token: colorToken },
};

export const mapsToToken = (property: string, value: string) =>
  layoutValues[property]?.has(value) === true || mapping[property]?.token(value) !== undefined;

export const sheetDrops = (sheet: StyleSheet) =>
  sheet.other > 0 ||
  sheet.declarations.some((declarations) =>
    [...declarations].some(([property, value]) => !mapsToToken(property, value)),
  );

export const inlineDrops = (style: string) =>
  [...declarationsOf(style)].some(([property, value]) => !mapsToToken(property, value));

export const lookOf = (
  declarations: Declarations,
  type: TemplateNode['type'],
): {
  look: TemplateLook;
  mapped: [TemplateLookProperty, TemplateToken][];
  used: string[];
  unused: number;
} => {
  const look: TemplateLook = {};
  const mapped: [TemplateLookProperty, TemplateToken][] = [];
  const used: string[] = [];
  let unused = 0;
  for (const [property, value] of declarations) {
    const rule = mapping[property];
    if (!rule) continue;
    const token = rule.token(value);
    if (!token) continue;
    if (
      !(templateLook[rule.property].on as readonly string[]).includes(type) ||
      look[rule.property]
    ) {
      unused += 1;
      continue;
    }
    look[rule.property] = token;
    mapped.push([rule.property, token]);
    used.push(property);
  }
  return { look, mapped, used, unused };
};

export const classesIn = (className: string | undefined) =>
  (className ?? '').split(/\s+/).filter(Boolean);

export const declarationsFor = (
  className: string | undefined,
  style: string | undefined,
  sheet: StyleSheet | undefined,
): Declarations => {
  const out: Declarations = new Map();
  for (const name of classesIn(className))
    for (const [property, value] of sheet?.classes.get(name) ?? []) out.set(property, value);
  for (const [property, value] of declarationsOf(style ?? '')) out.set(property, value);
  return out;
};

export const hasMappedStyle = (declarations: Declarations) =>
  [...declarations].some(([property, value]) => mapping[property]?.token(value) !== undefined);

export const isLayout = (property: string, value: string) =>
  layoutValues[property]?.has(value) === true;

const channelsOf = (value: string): number[] | undefined => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1];
  if (hex)
    return hex.length === 3
      ? [...hex].map((c) => parseInt(c + c, 16))
      : [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/.exec(value);
  return rgb ? [rgb[1], rgb[2], rgb[3]].map(Number) : undefined;
};

const isGrey = (value: string) => {
  if (value.length > maxValue) return false;
  if (/^var\(--ds-color-(?:[a-z0-9]{3,8}-)?text-subtle\)$/.test(value)) return true;
  const channels = channelsOf(value);
  if (!channels) return false;
  const mean = channels.reduce((a, b) => a + b, 0) / 3;
  return Math.max(...channels) - Math.min(...channels) <= 40 && mean >= 80 && mean <= 200;
};

const mutedClass =
  /^(?:text-(?:gray|grey|slate|zinc|neutral|stone)-[3-7]00|text-muted(?:-foreground)?|muted|subtle|text-subtle|text-secondary|opacity-[4-8]0)$/;

/** The classes and properties that make text muted, when any do. */
export const mutedBy = (classes: string[], declarations: Declarations) => {
  const byClass = classes.filter((name) => mutedClass.test(name));
  const byProperty = [...declarations]
    .filter(
      ([property, value]) =>
        (property === 'color' && isGrey(value)) ||
        (property === 'opacity' && Number(value) >= 0.4 && Number(value) <= 0.85),
    )
    .map(([property]) => property);
  return byClass.length + byProperty.length > 0
    ? { classes: byClass, properties: byProperty }
    : undefined;
};

const borderClass = /^border(?:-(?:[1-8]|solid|dashed|[a-z]+-\d{2,3}|[a-z]+))?$/;
const sideClass = /^border-(?:[xytrblse]|0|none|hidden)(?:-|$)/;
const noBorderValue = /^(?:none|0|0px|hidden)$/;

const drawnOnEverySide = (property: string, value: string) => {
  const parts = value.trim().split(/\s+/);
  const sides = property === 'border' ? parts.slice(0, 1) : parts;
  return sides.every((part) => !noBorderValue.test(part));
};

/** The classes and properties that draw a border round all sides, when any do. */
export const borderBy = (classes: string[], declarations: Declarations) => {
  const drawn =
    classes.some((name) => name === 'border' || /^border-[1-8]$/.test(name)) ||
    [...declarations].some(([property, value]) =>
      property === 'border' || property === 'border-width' || property === 'border-style'
        ? drawnOnEverySide(property, value)
        : false,
    );
  if (!drawn) return undefined;
  return {
    classes: classes.filter((name) => borderClass.test(name) && !sideClass.test(name)),
    properties: [...declarations.keys()].filter(
      (property) => property.startsWith('border') && property !== 'border-radius',
    ),
  };
};
