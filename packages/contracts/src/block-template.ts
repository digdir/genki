import type { BlockState } from './blocks.js';

export const templateLimits = {
  bytes: 32 * 1024,
  nodes: 200,
  depth: 12,
  jsonDepth: 64,
  listNesting: 2,
  eachMax: 50,
  eachDefault: 10,
  drawn: 2000,
  columns: 8,
  textParts: 8,
  literal: 8,
  paths: 200,
  conditionDepth: 3,
  keyValueItems: 20,
  filterValues: 50,
  filterValue: 200,
} as const;

export const templateElements = [
  'stack',
  'row',
  'card',
  'details',
  'heading',
  'paragraph',
  'list',
  'link',
  'button',
  'tag',
  'alert',
  'divider',
  'icon',
  'table',
  'keyValue',
  'each',
  'if',
  'skeleton',
  'slot',
  'menu',
] as const;

export type TemplateElement = (typeof templateElements)[number];

/** The Aksel icons a template may name, in kebab case. */
export const templateIcons = [
  'information-square',
  'exclamationmark-triangle',
  'checkmark-circle',
  'x-mark-octagon',
  'questionmark-circle',
  'file-text',
  'file-search',
  'book',
  'link',
  'external-link',
  'chat',
  'robot',
  'calendar',
  'clock',
  'bookmark',
  'star',
  'tag',
  'person',
  'buildings3',
] as const;

export type TemplateIcon = (typeof templateIcons)[number];

export const templatePathPattern = /^[a-z][a-zA-Z0-9]{0,31}(?:\.[a-z][a-zA-Z0-9]{0,31}){0,4}$/;
export const templateAliasPattern = /^[a-z][a-zA-Z0-9]{0,15}$/;
export const templatePagePattern = /^[a-z][a-z0-9-]{0,63}$/;
export const templatePropPathPattern = /^props\.[a-z][a-zA-Z0-9]{0,31}$/;
export const templateFilterFieldPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const templateModePattern = /^[a-z][a-z0-9-]{0,31}$/;

export type TemplatePath = string;

export const templateNodeIdPattern = /^(?!x-)[a-z][a-z0-9-]{0,31}$/;
export const templateNamePattern = /^[a-z][a-zA-Z0-9]{0,31}$/;
export const templateExtensionPattern = /^x-[a-zA-Z0-9-]{1,63}$/;

export const templateSpecLimits = {
  variants: 8,
  variantValues: 8,
  applyNodes: 32,
  tokens: 32,
  slots: 8,
  slotDefault: 20,
  responsiveNodes: 50,
  columns: 4,
  skeletonRows: 10,
  menuItems: 12,
} as const;

export const templateTokens = {
  color: [
    'accent',
    'neutral',
    'brand1',
    'brand2',
    'brand3',
    'info',
    'success',
    'warning',
    'danger',
  ],
  size: [
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    '11',
    '12',
    '13',
    '14',
    '15',
    '18',
    '22',
    '26',
    '30',
  ],
  radius: ['sm', 'md', 'lg', 'xl', 'default', 'full'],
  shadow: ['xs', 'sm', 'md', 'lg', 'xl'],
} as const;

export type TemplateTokenGroup = keyof typeof templateTokens;

export type TemplateToken = {
  [G in TemplateTokenGroup]: `${G}.${(typeof templateTokens)[G][number]}`;
}[TemplateTokenGroup];

export const templateTokenNames: readonly TemplateToken[] = (
  Object.keys(templateTokens) as TemplateTokenGroup[]
).flatMap((group) => templateTokens[group].map((name) => `${group}.${name}` as TemplateToken));

export const isTemplateToken = (value: unknown): value is TemplateToken =>
  typeof value === 'string' && (templateTokenNames as readonly string[]).includes(value);

export const isStyleLiteral = (value: string) =>
  value.length <= 200 &&
  (/^\s*#/.test(value) ||
    /\d(?:px|rem|em|%|vh|vw|pt|ch)\s*$/i.test(value) ||
    /^\s*(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|var|calc)\(/i.test(value));

export const templateLook = {
  gap: { group: 'size', on: ['stack', 'row'] },
  padding: { group: 'size', on: ['stack', 'row', 'card'] },
  radius: { group: 'radius', on: ['stack', 'row', 'card'] },
  shadow: { group: 'shadow', on: ['card'] },
  color: { group: 'color', on: ['stack', 'row', 'card', 'heading', 'paragraph', 'button', 'menu'] },
} as const satisfies Record<string, { group: TemplateTokenGroup; on: readonly TemplateElement[] }>;

export type TemplateLookProperty = keyof typeof templateLook;

export type TemplateLook = Partial<Record<TemplateLookProperty, string>>;

export const templateBreakpoints = ['narrow', 'wide'] as const;

export type TemplateBreakpoint = (typeof templateBreakpoints)[number];

export interface TemplateResponsiveRule {
  hide?: string[];
  gap?: Record<string, Gap>;
  columns?: Record<string, number>;
}

export type TemplateResponsive = Partial<Record<TemplateBreakpoint, TemplateResponsiveRule>>;

export const templateVariantAttributes = [
  'gap',
  'wrap',
  'align',
  'variant',
  'size',
  'color',
  'level',
  'ordered',
  'open',
  'rows',
  'look',
] as const;

export interface TemplateVariant {
  values: string[];
  default: string;
  apply?: Record<string, Record<string, Record<string, unknown>>>;
}

export const templateSlotElements = templateElements.filter(
  (type): type is Exclude<TemplateElement, 'each' | 'if' | 'slot'> =>
    type !== 'each' && type !== 'if' && type !== 'slot',
);

export interface TemplateSlot {
  allow: Exclude<TemplateElement, 'each' | 'if' | 'slot'>[];
  default?: TemplateNode[];
}

export type TemplateMax = number | { prop: string };

export type TemplateExtensions = { [key: `x-${string}`]: unknown };

interface NodeBase extends TemplateExtensions {
  id?: string;
  look?: TemplateLook;
}

export type TextPart =
  | string
  | { t: string; args?: Record<string, TemplatePath | { count: TemplatePath }> }
  | { bind: TemplatePath; format?: 'plain' | 'date' | 'number' }
  | { count: TemplatePath };

export type TemplateText = TextPart | TextPart[];

export type TemplateHref = string | { bind: TemplatePath } | { page: string };

export type TemplateAction =
  | { name: 'ask'; question: TemplateText; mode?: string }
  | { name: 'open-document'; source: TemplatePath }
  | { name: 'set-filter'; field: string; values: TemplatePath | string[] }
  | { name: 'open-page'; page: string }
  | { name: 'notify'; text: TemplateText }
  | { name: 'copy'; text: TemplateText; format?: 'plain' | 'markdown'; done?: TemplateText };

export type TemplateCondition =
  | { exists: TemplatePath }
  | { empty: TemplatePath }
  | { equals: [TemplatePath, string | number | boolean] }
  | { state: BlockState }
  | { not: TemplateCondition };

export type Gap = 'none' | 'sm' | 'md' | 'lg';

export type TemplateNode = NodeBase &
  (
    | { type: 'stack'; gap?: Gap; children: TemplateNode[] }
    | {
        type: 'row';
        gap?: Gap;
        wrap?: boolean;
        align?: 'start' | 'center' | 'end' | 'baseline';
        children: TemplateNode[];
      }
    | { type: 'card'; variant?: 'default' | 'tinted'; children: TemplateNode[] }
    | { type: 'details'; summary: TemplateText; open?: boolean; children: TemplateNode[] }
    | { type: 'heading'; level: 2 | 3 | 4; size?: '2xs' | 'xs' | 'sm' | 'md'; text: TemplateText }
    | { type: 'paragraph'; size?: 'sm' | 'md'; variant?: 'default' | 'subtle'; text: TemplateText }
    | { type: 'list'; ordered?: boolean; items: TemplateNode[] }
    | { type: 'link'; href: TemplateHref; text: TemplateText }
    | {
        type: 'button';
        variant?: 'primary' | 'secondary' | 'tertiary';
        text: TemplateText;
        event: TemplateAction;
      }
    | {
        type: 'tag';
        color?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent';
        text: TemplateText;
      }
    | { type: 'alert'; color: 'info' | 'success' | 'warning' | 'danger'; text: TemplateText }
    | { type: 'divider' }
    | { type: 'icon'; name: TemplateIcon; label?: TemplateText }
    | {
        type: 'table';
        rows: TemplatePath;
        as: string;
        max?: TemplateMax;
        columns: { header: TemplateText; cell: TemplateNode }[];
      }
    | { type: 'keyValue'; items: { key: TemplateText; value: TemplateText }[] }
    | { type: 'each'; of: TemplatePath; as: string; max?: TemplateMax; children: TemplateNode[] }
    | { type: 'if'; when: TemplateCondition; then: TemplateNode[]; else?: TemplateNode[] }
    | { type: 'skeleton'; variant?: 'text' | 'rectangle' | 'circle'; rows?: number }
    | { type: 'slot'; name: string }
    | {
        type: 'menu';
        label: TemplateText;
        variant?: 'primary' | 'secondary' | 'tertiary';
        items: { text: TemplateText; event: TemplateAction }[];
      }
  );

export interface BlockTemplate extends TemplateExtensions {
  version: 1;
  root: TemplateNode;
  states?: Partial<Record<BlockState, TemplateNode>>;
  variants?: Record<string, TemplateVariant>;
  tokens?: Record<string, string>;
  slots?: Record<string, TemplateSlot>;
  responsive?: TemplateResponsive;
}

/** What a declarative block sends its host when the person acts on it. */
export type TemplateEvent =
  | { name: 'ask'; question: string; mode?: string }
  | { name: 'open-document'; index: number }
  | { name: 'set-filter'; field: string; values: string[] }
  | { name: 'open-page'; page: string }
  | { name: 'notify'; text: string }
  | { name: 'copy'; text: string; format: 'plain' | 'markdown'; done?: string };

/** An https address with a host name, no credentials and no spaces or backslashes. */
export const isHttpsAddress = (link: string) => {
  if (link.length > 2_000 || !link.startsWith('https://')) return false;
  const rest = link.slice('https://'.length);
  const hostEnd = rest.search(/[/?#]/);
  const host = hostEnd < 0 ? rest : rest.slice(0, hostEnd);
  return /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*(?::\d{1,5})?$/.test(host) && !/[\s\\]/.test(rest);
};

/** A path on the host's own site: one leading slash, no scheme, no spaces or backslashes. */
export const isSitePath = (link: string) =>
  link.length <= 2_000 && /^\/(?![/\\])[^\\\s]*$/.test(link);

export const templateChildren = (node: TemplateNode): TemplateNode[] => {
  switch (node.type) {
    case 'stack':
    case 'row':
    case 'card':
    case 'details':
    case 'each':
      return node.children;
    case 'list':
      return node.items;
    case 'if':
      return [...node.then, ...(node.else ?? [])];
    case 'table':
      return node.columns.map((column) => column.cell);
    default:
      return [];
  }
};

const rowsOf = (max: TemplateMax | undefined) =>
  Math.min(typeof max === 'number' ? max : templateLimits.eachMax, templateLimits.eachMax);

/** How many elements a template draws at most, each node counted once per row its lists repeat it. */
export const templateDrawn = (template: BlockTemplate): number => {
  const roots = [template.root, ...Object.values(template.states ?? {})];
  const stack = roots.flatMap((node) => (node ? [{ node, times: 1, inSlot: false }] : []));
  let drawn = 0;
  while (stack.length > 0) {
    const { node, times, inSlot } = stack.pop() as (typeof stack)[number];
    drawn += times;
    const inner = (nodes: TemplateNode[], by = times, slot = inSlot) =>
      nodes.forEach((child) => stack.push({ node: child, times: by, inSlot: slot }));
    switch (node.type) {
      case 'each':
        inner(
          node.children,
          times * (node.max === undefined ? templateLimits.eachDefault : rowsOf(node.max)),
        );
        break;
      case 'table':
        drawn += times * node.columns.length;
        inner(
          templateChildren(node),
          times * (node.max === undefined ? templateLimits.eachDefault : rowsOf(node.max)),
        );
        break;
      case 'keyValue':
      case 'menu':
        drawn += times * node.items.length;
        break;
      case 'skeleton':
        drawn += times * Math.max(0, Math.min(node.rows ?? 1, templateSpecLimits.skeletonRows) - 1);
        break;
      case 'slot': {
        const slots = template.slots;
        const own = slots && Object.hasOwn(slots, node.name) ? slots[node.name] : undefined;
        if (!inSlot && own?.default) inner(own.default, times, true);
        break;
      }
      default:
        inner(templateChildren(node));
    }
  }
  return drawn;
};

export type TemplateSlotFills = Readonly<Record<string, readonly TemplateNode[]>>;

export const withSlotFills = (
  template: BlockTemplate,
  fills: TemplateSlotFills | undefined,
): BlockTemplate => {
  if (!fills || !template.slots) return template;
  const slots = { ...template.slots };
  for (const [name, nodes] of Object.entries(fills)) {
    const own = Object.hasOwn(slots, name) ? slots[name] : undefined;
    if (own) slots[name] = { ...own, default: [...nodes] };
  }
  return { ...template, slots };
};

export const withoutExtensions = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map(withoutExtensions) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !templateExtensionPattern.test(key))
      .map(([key, inner]) => [key, withoutExtensions(inner)]),
  ) as T;
};

export const withNodeIds = (template: BlockTemplate): BlockTemplate => {
  const used = new Set<string>();
  const seen: TemplateNode[] = [];
  const collect = (root: TemplateNode) => {
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop() as TemplateNode;
      seen.push(node);
      if (node.id) used.add(node.id);
      stack.push(...[...templateChildren(node)].reverse());
    }
  };
  const slotDefaults = Object.values(template.slots ?? {}).flatMap((slot) => slot.default ?? []);
  [template.root, ...Object.values(template.states ?? {}), ...slotDefaults].forEach(
    (root) => root && collect(root),
  );
  const counts = new Map<string, number>();
  const named = new Map<TemplateNode, string>();
  for (const node of seen) {
    if (node.id) continue;
    const base = node.type.toLowerCase();
    let n = (counts.get(base) ?? 0) + 1;
    while (used.has(`${base}-${n}`)) n += 1;
    const id = `${base}-${n}`;
    counts.set(base, n);
    used.add(id);
    named.set(node, id);
  }
  const copy = (node: TemplateNode): TemplateNode => {
    const id = named.get(node);
    const out = { ...node } as Record<string, unknown>;
    for (const key of ['children', 'items', 'then', 'else'] as const)
      if (Array.isArray(out[key])) out[key] = (out[key] as TemplateNode[]).map(copy);
    if (node.type === 'table')
      out.columns = node.columns.map((column) => ({ ...column, cell: copy(column.cell) }));
    if (id) out.id = id;
    return out as unknown as TemplateNode;
  };
  const states = template.states
    ? Object.fromEntries(
        Object.entries(template.states).map(([state, node]) => [state, node && copy(node)]),
      )
    : undefined;
  const slots = template.slots
    ? Object.fromEntries(
        Object.entries(template.slots).map(([name, slot]) => [
          name,
          slot.default ? { ...slot, default: slot.default.map(copy) } : slot,
        ]),
      )
    : undefined;
  return {
    ...template,
    root: copy(template.root),
    ...(states ? { states } : {}),
    ...(slots ? { slots } : {}),
  };
};
