import { uiBlocksEn, uiBlocksNb } from '@genai/ui-blocks';
import { getIn, lineWith, templateNodes, type Doc, type SourceProblem } from './studio-model';

export type LookType =
  | 'size'
  | 'radius'
  | 'shadow'
  | 'fontSize'
  | 'lineHeight'
  | 'fontWeight'
  | 'borderWidth'
  | 'textColor'
  | 'surfaceColor'
  | 'borderColor'
  | 'baseColor'
  | 'fixed';

export interface LookManifest {
  variables: Record<string, { type: LookType; default: string }>;
  texts: Record<string, readonly string[]>;
}

const roles = [
  'accent',
  'neutral',
  'brand1',
  'brand2',
  'brand3',
  'info',
  'success',
  'warning',
  'danger',
];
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
const colors = (semantics: string[]) => [
  ...semantics.map((s) => `color.${s}`),
  ...roles.flatMap((r) => semantics.map((s) => `color.${r}.${s}`)),
];

export const lookTokens: Record<Exclude<LookType, 'fixed'>, string[]> = {
  size: sizes.map((n) => `size.${n}`),
  radius: ['sm', 'md', 'lg', 'xl', 'default', 'full'].map((r) => `radius.${r}`),
  shadow: textSizes.map((s) => `shadow.${s}`),
  fontSize: [
    ...['minus-1', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map((n) => `font-size.${n}`),
    ...textSizes.map((s) => `font-size.body-${s}`),
    ...['2xs', ...textSizes, '2xl'].map((s) => `font-size.heading-${s}`),
  ],
  lineHeight: [
    ...['sm', 'md', 'lg'].map((s) => `line-height.${s}`),
    ...textSizes.map((s) => `line-height.body-${s}`),
  ],
  fontWeight: ['regular', 'medium', 'semibold'].map((w) => `font-weight.${w}`),
  borderWidth: ['default', 'focus'].map((w) => `border-width.${w}`),
  textColor: colors([
    'text-default',
    'text-subtle',
    'base-contrast-default',
    'base-contrast-subtle',
  ]),
  surfaceColor: colors([
    'background-default',
    'background-tinted',
    'surface-default',
    'surface-tinted',
    'surface-hover',
    'surface-active',
  ]),
  borderColor: colors(['border-subtle', 'border-default', 'border-strong']),
  baseColor: colors(['base-default', 'base-hover', 'base-active']),
};

const allTokens = new Set(Object.values(lookTokens).flat());

export const isToken = (value: unknown) => typeof value === 'string' && allTokens.has(value);

export const tokenProperty = (token: string): string | undefined => {
  if (!allTokens.has(token)) return undefined;
  const dot = token.indexOf('.');
  const group = token.slice(0, dot);
  const name = token.slice(dot + 1);
  if (group === 'color') return `--ds-color-${name.replace('.', '-')}`;
  if (group === 'radius') return `--ds-border-radius-${name}`;
  const heading = /^font-size\.heading-(.+)$/.exec(token);
  if (heading) return `--ds-heading-${heading[1]}-font-size`;
  const body = /^(font-size|line-height)\.body-(.+)$/.exec(token);
  if (body) return `--ds-body-${body[2]}-${body[1]}`;
  return `--ds-${group}-${name}`;
};

export const lookStyle = (look: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (typeof look !== 'object' || look === null) return out;
  for (const [name, value] of Object.entries(look)) {
    if (!/^--genai-[a-z0-9-]+$/.test(name) || typeof value !== 'string') continue;
    const property = tokenProperty(value);
    if (property) out[name] = `var(${property})`;
  }
  return out;
};

export const lookOf = (definition: Doc) =>
  (getIn(definition, ['spec', 'look']) as Record<string, string> | undefined) ?? {};

export const lookValue = (definition: Doc, manifest: LookManifest, name: string) =>
  lookOf(definition)[name] ?? manifest.variables[name]?.default ?? '';

type Words = Record<string, unknown>;

const defaultText = (lang: 'nb' | 'en', key: string) => {
  const [ns, ...rest] = key.split('.');
  const catalogue = (lang === 'en' ? uiBlocksEn : uiBlocksNb) as unknown as Record<string, Words>;
  const value = ns ? catalogue[ns]?.[rest.join('.')] : undefined;
  return typeof value === 'string' ? value : '';
};

export const textOf = (definition: Doc, lang: 'nb' | 'en', key: string) => {
  const own = getIn(definition, ['spec', 'texts', lang, key]);
  return typeof own === 'string' ? own : defaultText(lang, key);
};

export const defaultTextOf = defaultText;

export const partVariables = (manifest: LookManifest, block: string, part: string) => {
  const named = (prefix: string) =>
    Object.keys(manifest.variables).filter(
      (n) => n.startsWith(prefix) && manifest.variables[n]?.type !== 'fixed',
    );
  const own = named(`--genai-${block}-${part}-`);
  return own.length ? own : named(`--genai-${part}-`);
};

/** The part a `uib-` class names; a built-in may draw parts of other blocks, as chat draws `answer`. */
export const partOfClass = (className: string, block: string) => {
  const name = /^uib-(.+)$/.exec(className)?.[1];
  if (!name || name === block) return undefined;
  return name.startsWith(`${block}-`) ? name.slice(block.length + 1) : name;
};

export const partSelector = (block: string, part: string) =>
  `.uib-${CSS.escape(`${block}-${part}`)}, .uib-${CSS.escape(part)}`;

/** The class families a built-in's look reaches: its own and those of the blocks it draws. */
export const familiesOf = (manifest: LookManifest, block: string) =>
  new Set([
    block,
    ...Object.keys(manifest.variables).map((n) =>
      n.startsWith(`--genai-${block}-`) ? block : (/^--genai-([a-z0-9]+)-/.exec(n)?.[1] ?? block),
    ),
  ]);

export const partTexts = (manifest: LookManifest, content: string) =>
  Object.keys(manifest.texts).filter((key) => {
    const words = defaultText('nb', key)
      .replace(/\{[^}]*\}/g, '')
      .trim();
    return words.length > 2 && content.includes(words.slice(0, 24));
  });

export const varLabel = (name: string, block: string) =>
  name.replace(`--genai-${block}-`, '').replace(/-/g, ' ');

export const strongerText = (token: string) =>
  token.includes('text-subtle')
    ? token.replace('text-subtle', 'text-default')
    : token.includes('base-contrast-subtle')
      ? token.replace('base-contrast-subtle', 'base-contrast-default')
      : 'color.text-default';

export interface CheckMessages {
  notToken: (value: string, example: string) => string;
  noVariable: (name: string) => string;
  fixed: (name: string) => string;
  noText: (key: string) => string;
  noNode: (id: string) => string;
  identity: (field: string) => string;
}

const identity = (base: Doc, next: Doc, say: CheckMessages, text: string): SourceProblem[] =>
  (
    [
      ['apiVersion'],
      ['kind'],
      ['metadata', 'tenant'],
      ['metadata', 'id'],
      ['spec', 'tier'],
      ['spec', 'builtIn'],
    ] as string[][]
  )
    .filter((path) => JSON.stringify(getIn(base, path)) !== JSON.stringify(getIn(next, path)))
    .map((path) => ({
      line: lineWith(text, path.at(-1) ?? ''),
      message: say.identity(path.join('.')),
    }));

export const checkLook = (
  base: Doc,
  next: Doc,
  manifest: LookManifest,
  text: string,
  say: CheckMessages,
): SourceProblem[] => {
  const problems = identity(base, next, say, text);
  for (const [name, value] of Object.entries(lookOf(next))) {
    const declared = manifest.variables[name];
    if (!declared) problems.push({ line: lineWith(text, name), message: say.noVariable(name) });
    else if (declared.type === 'fixed')
      problems.push({ line: lineWith(text, name), message: say.fixed(name) });
    else if (!lookTokens[declared.type].includes(String(value)))
      problems.push({
        line: lineWith(text, name),
        message: say.notToken(String(value), declared.default),
      });
  }
  for (const lang of ['nb', 'en'] as const) {
    const texts = getIn(next, ['spec', 'texts', lang]);
    for (const key of Object.keys((texts as Doc | undefined) ?? {}))
      if (!manifest.texts[key])
        problems.push({ line: lineWith(text, key), message: say.noText(key) });
  }
  return problems;
};

const lookKeys = new Set(['gap', 'padding', 'radius', 'shadow', 'color', 'background', 'border']);

export const checkTemplate = (
  base: Doc,
  next: Doc,
  text: string,
  say: CheckMessages,
): SourceProblem[] => {
  const problems = identity(base, next, say, text);
  const aliases = new Set(Object.keys((getIn(next, ['spec', 'template', 'tokens']) as Doc) ?? {}));
  const checkLookBlock = (look: unknown) => {
    if (typeof look !== 'object' || look === null) return;
    for (const [key, value] of Object.entries(look))
      if (lookKeys.has(key) && typeof value === 'string' && !isToken(value) && !aliases.has(value))
        problems.push({
          line: lineWith(text, `${key}: ${value}`),
          message: say.notToken(value, key === 'radius' ? 'radius.md' : 'size.3'),
        });
  };
  const nodes = templateNodes(next);
  for (const node of nodes) checkLookBlock(getIn(next, [...node.path, 'look']));
  const ids = new Set(nodes.map((n) => n.id));
  const variants = (getIn(next, ['spec', 'template', 'variants']) as Doc | undefined) ?? {};
  for (const axis of Object.values(variants)) {
    const apply = (axis as { apply?: Doc } | undefined)?.apply ?? {};
    for (const targets of Object.values(apply))
      for (const [id, change] of Object.entries((targets as Doc | undefined) ?? {})) {
        if (!ids.has(id))
          problems.push({ line: lineWith(text, `${id}:`), message: say.noNode(id) });
        checkLookBlock((change as { look?: unknown } | undefined)?.look);
      }
  }
  return problems;
};

export interface Axis {
  name: string;
  values: string[];
  value: string;
  styled: boolean;
}

export const axesOf = (definition: Doc): Axis[] =>
  Object.entries(
    (getIn(definition, ['spec', 'template', 'variants']) as Doc | undefined) ?? {},
  ).map(([name, raw]) => {
    const axis = (raw ?? {}) as { values?: unknown; default?: unknown; apply?: Doc };
    const values = Array.isArray(axis.values) ? axis.values.map(String) : [];
    return {
      name,
      values,
      value: typeof axis.default === 'string' ? axis.default : (values[0] ?? ''),
      styled: Object.keys(axis.apply ?? {}).length > 0,
    };
  });

export interface PropSetting {
  name: string;
  type: string;
  value: unknown;
  minimum?: number | undefined;
  maximum?: number | undefined;
  choices?: string[] | undefined;
  label?: string | undefined;
}

export const propSettings = (definition: Doc): PropSetting[] =>
  Object.entries(
    (getIn(definition, ['spec', 'props', 'properties']) as Record<string, Doc> | undefined) ?? {},
  ).map(([name, schema]) => ({
    name,
    type: typeof schema.type === 'string' ? schema.type : 'string',
    value: schema.default,
    minimum: typeof schema.minimum === 'number' ? schema.minimum : undefined,
    maximum: typeof schema.maximum === 'number' ? schema.maximum : undefined,
    choices: Array.isArray(schema.enum) ? schema.enum.map(String) : undefined,
    label: typeof schema['x-label'] === 'string' ? schema['x-label'] : undefined,
  }));
