import { describe, expect, it } from 'vitest';
import { lintBuiltInLook, validateDefinition, type PluginSchemas } from './index.js';
import { blockLimits } from './schema.js';

const plugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map(),
};

const sourcesLook = (spec: Record<string, unknown> = {}) => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: '974760673', id: 'kilder-ka' },
  spec: {
    tier: 'built-in',
    builtIn: 'sources',
    title: { nb: 'Kilder' },
    zones: ['secondary'],
    sharing: 'organisation',
    ...spec,
  },
});

const errorsOf = (input: unknown) => {
  const result = validateDefinition(input, plugins);
  return result.ok ? [] : result.errors.map((error) => error.path);
};

describe('a look edition of a built-in block', () => {
  it('accepts declared variables set to tokens of their type, and texts in nb and en', () => {
    expect(
      errorsOf(
        sourcesLook({
          look: {
            '--genai-sources-gap': 'size.4',
            '--genai-sources-body-background': 'color.accent.surface-tinted',
          },
          texts: {
            nb: { 'sources.title': 'Kildeliste' },
            en: { 'sources.unaskedQuote': 'Quotes from {corpus}.' },
          },
        }),
      ),
    ).toEqual([]);
  });

  it('refuses a raw value where a token belongs', () => {
    expect(errorsOf(sourcesLook({ look: { '--genai-sources-gap': '12px' } }))).toEqual([
      'spec.look.--genai-sources-gap',
    ]);
    expect(
      errorsOf(sourcesLook({ look: { '--genai-sources-body-background': '#ff0000' } })),
    ).toEqual(['spec.look.--genai-sources-body-background']);
  });

  it('refuses a raw value on validate with the no-literals rule of the lint', () => {
    const result = validateDefinition(
      sourcesLook({ look: { '--genai-sources-gap': '1.5rem' } }),
      plugins,
    );
    expect(result.ok ? [] : result.errors).toEqual([
      {
        path: 'spec.look.--genai-sources-gap',
        message: 'no-literals: a raw value; pick a Designsystemet token',
      },
    ]);
  });

  it('counts a look edition’s words against the texts any block may hold', () => {
    const texts = Object.fromEntries(
      Array.from({ length: blockLimits.texts + 1 }, (_, i) => [`sources.text${i}`, 'Kilde']),
    );
    expect(errorsOf(sourcesLook({ texts: { nb: texts } }))).toContain('spec.texts.nb');
  });

  it('refuses a token of another type than the variable takes', () => {
    expect(
      errorsOf(sourcesLook({ look: { '--genai-sources-body-background': 'size.4' } })),
    ).toEqual(['spec.look.--genai-sources-body-background']);
    expect(
      errorsOf(
        sourcesLook({ look: { '--genai-sources-body-background': 'color.accent.text-default' } }),
      ),
    ).toEqual(['spec.look.--genai-sources-body-background']);
  });

  it('refuses a variable the block does not declare, or one it keeps fixed', () => {
    expect(errorsOf(sourcesLook({ look: { '--genai-sources-made-up': 'size.4' } }))).toEqual([
      'spec.look.--genai-sources-made-up',
    ]);
    expect(errorsOf(sourcesLook({ look: { '--genai-composer-gap': 'size.4' } }))).toEqual([
      'spec.look.--genai-composer-gap',
    ]);
    expect(errorsOf(sourcesLook({ look: { '--genai-sources-font-family': 'size.4' } }))).toEqual([
      'spec.look.--genai-sources-font-family',
    ]);
  });

  it('refuses free CSS in a variable name', () => {
    expect(errorsOf(sourcesLook({ look: { 'color: red; --x': 'size.4' } }))).toHaveLength(1);
  });

  it('refuses a text the block does not have, or with a param the original lacks', () => {
    expect(errorsOf(sourcesLook({ texts: { nb: { 'sources.madeUp': 'Hei' } } }))).toEqual([
      'spec.texts.nb.sources.madeUp',
    ]);
    expect(
      errorsOf(sourcesLook({ texts: { nb: { 'sources.title': 'Kilder for {user}' } } })),
    ).toEqual(['spec.texts.nb.sources.title']);
  });

  it('keeps nynorsk words for a built-in block, checked like the others', () => {
    expect(errorsOf(sourcesLook({ texts: { nn: { 'sources.title': 'Kjelder' } } }))).toEqual([]);
    expect(errorsOf(sourcesLook({ texts: { nn: { 'sources.madeUp': 'Kjelder' } } }))).toEqual([
      'spec.texts.nn.sources.madeUp',
    ]);
  });

  it('refuses a look on a block that is not built-in', () => {
    expect(
      errorsOf({
        ...sourcesLook(),
        spec: {
          tier: 'declarative',
          title: { nb: 'Kort' },
          zones: ['main'],
          template: { version: 1, root: { type: 'divider' } },
          look: { '--genai-sources-gap': 'size.4' },
        },
      }),
    ).toEqual(['spec.look']);
  });

  it('warns no-literals on a raw value in a built-in sidecar, as on a v2 block', () => {
    expect(
      lintBuiltInLook({
        tier: 'built-in',
        builtIn: 'sources',
        look: { '--genai-sources-gap': '12px', '--genai-sources-actions-gap': 'size.1' },
      }),
    ).toEqual([
      expect.objectContaining({ rule: 'no-literals', path: 'spec.look.--genai-sources-gap' }),
    ]);
  });
});
