import type { LookTokenType } from './block-look-tokens.js';
import type { BuiltInBlockId } from './blocks.js';

export type LookVariable =
  { type: LookTokenType; default: string } | { type: 'fixed'; default: string };

export interface BuiltInLookManifest {
  variables: Readonly<Record<string, LookVariable>>;
  texts: Readonly<Record<string, readonly string[]>>;
}

export type BlockLook = Record<string, string>;

export const lookLimits = { variables: 200 } as const;

export const lookVariablePattern = /^--genai-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const tokenShape = /^[a-z]+(?:-[a-z]+)*\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export const lookTokenProperty = (token: string): string | undefined => {
  if (!tokenShape.test(token)) return undefined;
  const [group = '', ...rest] = token.split('.');
  const name = rest.join('-');
  if (/^(?:body|heading)-/.test(name)) return `--ds-${name}-${group}`;
  return `--ds-${group === 'radius' ? 'border-radius' : group}-${name}`;
};

export const lookProperties = (
  look: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(look ?? {})) {
    const property = typeof value === 'string' && lookTokenProperty(value);
    if (!property || !lookVariablePattern.test(name)) continue;
    const parts = value.split('.');
    out[name] =
      parts.length > 2 ? `var(${property}, var(--ds-color-${parts[2]}))` : `var(${property})`;
  }
  return out;
};

export const lookStylesheet = (looks: BuiltInLooks): string => {
  const lines = Object.entries(looks)
    .flatMap(([, look]) => Object.entries(lookProperties(look?.variables)))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `  ${name}: ${value};`);
  return lines.length > 0 ? `:root {\n${lines.join('\n')}\n}\n` : '';
};

const slotPattern = /\{(\w+)\}|<\/?([a-zA-Z][\w-]*)\/?>/g;

export const textSlots = (text: string): string[] => [
  ...new Set([...text.matchAll(slotPattern)].map(([, param, tag]) => (param ? param : `<${tag}>`))),
];

export interface BuiltInLook {
  variables?: Record<string, string>;
  texts?: Partial<Record<'nb' | 'en', Record<string, string>>>;
}

export type BuiltInLooks = Partial<Record<BuiltInBlockId, BuiltInLook>>;

export const lookTextLanguages = ['nb', 'en'] as const;

export const textOverrideFits = (manifest: BuiltInLookManifest, key: string, text: unknown) => {
  if (typeof text !== 'string' || !Object.hasOwn(manifest.texts, key)) return false;
  const slots = manifest.texts[key] ?? [];
  return textSlots(text).every((slot) => slots.includes(slot));
};
