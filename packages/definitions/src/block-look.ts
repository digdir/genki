import { builtInLookOf, isLookToken } from '@genai/contracts/block-look-manifests';
import { lookLimits, lookVariablePattern, textOverrideFits } from '@genai/contracts/block-looks';
import { z } from 'zod';
import type { ValidationError } from './validate.js';

export const blockLook = z
  .record(z.string().regex(lookVariablePattern, 'must be a --genai- variable'), z.string().max(64))
  .refine(
    (look) => Object.keys(look).length <= lookLimits.variables,
    `at most ${lookLimits.variables} variables`,
  );

interface LookSpec {
  tier: string;
  builtIn?: string | undefined;
  look?: Record<string, string> | undefined;
  texts?: Partial<Record<string, Record<string, string>>> | undefined;
}

export const checkBuiltInLook = (spec: LookSpec): ValidationError[] => {
  const errors: ValidationError[] = [];
  if (spec.tier !== 'built-in') {
    return spec.look === undefined
      ? []
      : [{ path: 'spec.look', message: 'a look is for a built-in block only' }];
  }
  if (spec.look === undefined && spec.texts === undefined) return [];
  const manifest = builtInLookOf(spec.builtIn ?? '');
  if (!manifest)
    return [{ path: 'spec.builtIn', message: `${spec.builtIn} declares no look to edit` }];
  const raw = lintBuiltInLook(spec);
  errors.push(...raw.map(({ rule, path, message }) => ({ path, message: `${rule}: ${message}` })));
  for (const [name, value] of Object.entries(spec.look ?? {})) {
    if (raw.some((lint) => lint.path === `spec.look.${name}`)) continue;
    const declared = Object.hasOwn(manifest.variables, name) ? manifest.variables[name] : undefined;
    if (!declared)
      errors.push({ path: `spec.look.${name}`, message: `${spec.builtIn} does not read ${name}` });
    else if (declared.type === 'fixed')
      errors.push({ path: `spec.look.${name}`, message: `${name} cannot be changed` });
    else if (!isLookToken(declared.type, value))
      errors.push({
        path: `spec.look.${name}`,
        message: `must be a Designsystemet token of type ${declared.type}`,
      });
  }
  for (const [language, texts] of Object.entries(spec.texts ?? {})) {
    for (const [key, text] of Object.entries(texts ?? {}))
      if (!textOverrideFits(manifest, key, text))
        errors.push({
          path: `spec.texts.${language}.${key}`,
          message: Object.hasOwn(manifest.texts, key)
            ? `may use only ${(manifest.texts[key] ?? []).join(', ') || 'no'} params and tags`
            : `${spec.builtIn} has no text ${key}`,
        });
  }
  return errors;
};

const literal = (value: string) =>
  /^\s*#/.test(value) ||
  /\d(?:px|rem|em|%|vh|vw|pt|ch|lh)\s*$/i.test(value) ||
  /^\s*(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|var|calc)\(/i.test(value);

export interface BuiltInLookLint {
  rule: 'no-literals';
  path: string;
  message: string;
}

export const lintBuiltInLook = (spec: LookSpec): BuiltInLookLint[] =>
  spec.tier !== 'built-in'
    ? []
    : Object.entries(spec.look ?? {}).flatMap(([name, value]) =>
        literal(value)
          ? [
              {
                rule: 'no-literals' as const,
                path: `spec.look.${name}`,
                message: 'a raw value; pick a Designsystemet token',
              },
            ]
          : [],
      );
