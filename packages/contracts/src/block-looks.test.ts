import { describe, expect, it } from 'vitest';
import { lookStylesheet, lookTokenProperty, textSlots } from './block-looks.js';
import { lookTokens } from './block-look-tokens.js';

describe('look tokens', () => {
  it('name the Designsystemet custom property of each group', () => {
    expect(lookTokenProperty('size.4')).toBe('--ds-size-4');
    expect(lookTokenProperty('radius.xl')).toBe('--ds-border-radius-xl');
    expect(lookTokenProperty('font-size.body-sm')).toBe('--ds-body-sm-font-size');
    expect(lookTokenProperty('font-size.heading-xs')).toBe('--ds-heading-xs-font-size');
    expect(lookTokenProperty('line-height.body-xs')).toBe('--ds-body-xs-line-height');
    expect(lookTokenProperty('color.text-subtle')).toBe('--ds-color-text-subtle');
    expect(lookTokenProperty('color.accent.surface-tinted')).toBe(
      '--ds-color-accent-surface-tinted',
    );
  });

  it('name a property for every token of the allow-list', () => {
    for (const token of Object.values(lookTokens).flat())
      expect(lookTokenProperty(token), token).toMatch(/^--ds-[a-z0-9-]+$/);
  });

  it('name nothing for a value not shaped like a token, so no raw CSS reaches a style', () => {
    for (const value of ['#0062BA', '12px', 'var(--x)', 'size.4;}', 'url(a.b)', 'size', ' size.4'])
      expect(lookTokenProperty(value), value).toBeUndefined();
  });

  it('build a stylesheet of only custom properties, sorted, the same for the same looks', () => {
    const css = lookStylesheet({
      sources: { variables: { '--genai-sources-gap': 'size.4', '--genai-sources-x': '1px' } },
      chat: { variables: { '--genai-composer-gap': 'size.2' } },
    });
    expect(css).toBe(
      ':root {\n  --genai-composer-gap: var(--ds-size-2);\n  --genai-sources-gap: var(--ds-size-4);\n}\n',
    );
    expect(css).not.toMatch(/url\(/);
  });

  it('list the params and tags a text uses', () => {
    expect(textSlots('Les <link>vilkårene</link> om {name} og {name}')).toEqual(['<link>', 'name']);
  });
});
