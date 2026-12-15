import { themeTokens } from '@genai/contracts/block-bridge';
import { describe, expect, it } from 'vitest';
import { tokensText } from './context.js';

describe('the tokens part of the context', () => {
  it('lists the look tokens of block spec v2 when the contracts have them', () => {
    const text = tokensText(['color.accent', 'size.4'], undefined);

    expect(text).toContain('- color.accent\n- size.4');
    expect(text).toContain('template.tokens');
    expect(text).not.toContain(themeTokens[0]);
  });

  it('falls back to the theme tokens when the contracts have no look tokens', () => {
    const text = tokensText(undefined, undefined);

    expect(text).toContain(`- ${themeTokens[0]}`);
    expect(text).not.toContain('template.tokens');
  });

  it('adds the tokens of each look variable type of the built-in elements when the contracts have them', () => {
    const text = tokensText(undefined, {
      size: ['size.1', 'size.2'],
      textColor: ['color.neutral.text-subtle'],
    });

    expect(text).toContain('- size: size.1, size.2\n- textColor: color.neutral.text-subtle');
    expect(text).toContain('on spec.builtIn, never on its id');
    expect(tokensText(undefined, undefined)).not.toContain('lookManifest');
  });
});
