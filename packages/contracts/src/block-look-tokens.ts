export const lookColorRoles = [
  'accent',
  'neutral',
  'brand1',
  'brand2',
  'brand3',
  'info',
  'success',
  'warning',
  'danger',
] as const;

const sizes = [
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
];
const textSizes = ['xs', 'sm', 'md', 'lg', 'xl'];
const headingSizes = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'];

const colorSemantics = {
  textColor: ['text-default', 'text-subtle', 'base-contrast-default', 'base-contrast-subtle'],
  surfaceColor: [
    'background-default',
    'background-tinted',
    'surface-default',
    'surface-tinted',
    'surface-hover',
    'surface-active',
  ],
  borderColor: ['border-subtle', 'border-default', 'border-strong'],
  baseColor: ['base-default', 'base-hover', 'base-active'],
} as const;

const colors = (semantics: readonly string[]) => [
  ...semantics.map((semantic) => `color.${semantic}`),
  ...lookColorRoles.flatMap((role) => semantics.map((semantic) => `color.${role}.${semantic}`)),
];

export const lookTokens = {
  size: sizes.map((n) => `size.${n}`),
  radius: ['sm', 'md', 'lg', 'xl', 'default', 'full'].map((r) => `radius.${r}`),
  shadow: ['xs', 'sm', 'md', 'lg', 'xl'].map((s) => `shadow.${s}`),
  fontSize: [
    ...['minus-1', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map((n) => `font-size.${n}`),
    ...textSizes.map((s) => `font-size.body-${s}`),
    ...headingSizes.map((s) => `font-size.heading-${s}`),
  ],
  lineHeight: [
    ...['sm', 'md', 'lg'].map((s) => `line-height.${s}`),
    ...textSizes.map((s) => `line-height.body-${s}`),
  ],
  fontWeight: ['regular', 'medium', 'semibold'].map((w) => `font-weight.${w}`),
  borderWidth: ['default', 'focus'].map((w) => `border-width.${w}`),
  textColor: colors(colorSemantics.textColor),
  surfaceColor: colors(colorSemantics.surfaceColor),
  borderColor: colors(colorSemantics.borderColor),
  baseColor: colors(colorSemantics.baseColor),
} as const satisfies Record<string, readonly string[]>;

export type LookTokenType = keyof typeof lookTokens;
export type LookVariableType = LookTokenType | 'fixed';

export const lookVariableTypes = [...Object.keys(lookTokens), 'fixed'] as LookVariableType[];

export const isLookToken = (type: LookVariableType, value: unknown): value is string =>
  type !== 'fixed' &&
  typeof value === 'string' &&
  (lookTokens[type] as readonly string[]).includes(value);
