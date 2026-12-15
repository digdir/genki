import { readFileSync } from 'node:fs';
import {
  templateBreakpoints,
  templateSpecLimits,
  templateTokens,
} from '@genai/contracts/block-template';
import { describe, expect, it } from 'vitest';

const css = readFileSync(`${import.meta.dirname}/declarative.css`, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
  .replace(/\( /g, '(')
  .replace(/,? \)/g, ')');

const uses = [...css.matchAll(/var\((--genai-[a-z-]+), ?(var\(--[a-z0-9-]+\)|[^()]+)\)/g)].map(
  ([, name = '', fallback = '']) => ({ name, fallback }),
);

describe('the declarative block styles', () => {
  it('uses only Designsystemet tokens', () => {
    expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
    expect(css.match(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi) ?? []).toEqual([]);
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) {
      expect(use.name).toMatch(/^--genai-declarative-[a-z]+(?:-[a-z]+)*$/);
      expect(use.fallback).toMatch(/^var\(--(?:ds-[a-z0-9-]+|_declarative-[a-z]+)\)$/);
    }
  });

  it('draws subtle text in the neutral muted colour, not the accent colour the page may default to', () => {
    expect(css).toContain(
      '.uib-declarative-subtle { color: var(--genai-declarative-subtle-color, var(--ds-color-neutral-text-subtle)); }',
    );
  });

  it('sits in one layer after Designsystemet’s, so a host’s own CSS wins', () => {
    expect(
      css.trim().startsWith('@layer ds.theme, ds.base, ds.components, genai.components;'),
    ).toBe(true);
    expect(css.match(/@layer\s+[\w.]+\s*\{/g)).toEqual(['@layer genai.components {']);
  });

  it('has a rule for every token a look may name and every responsive verb', () => {
    const missing: string[] = [];
    const has = (rule: string) => css.includes(rule) || missing.push(rule);
    for (const n of templateTokens.size) {
      has(`.uib-declarative [data-space='${n}'] { --_declarative-space: var(--ds-size-${n}); }`);
      has(`.uib-declarative [data-pad='${n}'] { --_declarative-pad: var(--ds-size-${n}); }`);
    }
    for (const n of templateTokens.radius)
      has(
        `.uib-declarative [data-radius='${n}'] { --_declarative-radius: var(--ds-border-radius-${n}); }`,
      );
    for (const n of templateTokens.shadow)
      has(
        `.uib-declarative [data-shadow='${n}'] { --_declarative-shadow: var(--ds-shadow-${n}); }`,
      );
    for (const [attribute, property, look] of [
      ['space', 'gap', 'gap'],
      ['pad', 'padding', 'padding'],
      ['radius', 'border-radius', 'radius'],
      ['shadow', 'box-shadow', 'shadow'],
    ])
      has(
        `.uib-declarative [data-${attribute}] { ${property}: var(--genai-declarative-look-${look}, var(--_declarative-${attribute})); }`,
      );
    for (const breakpoint of templateBreakpoints) {
      has(`.uib-declarative [data-${breakpoint}-hide] { display: none; }`);
      for (const gap of ['none', 'sm', 'md', 'lg'])
        has(`.uib-declarative [data-${breakpoint}-gap='${gap}']`);
      for (let c = 1; c <= templateSpecLimits.columns; c += 1)
        has(
          `[data-${breakpoint}-columns='${c}'] { display: grid; grid-template-columns: repeat(${c}, minmax(0, 1fr)); }`,
        );
    }
    expect(missing).toEqual([]);
  });

  it('gives a colour role a visible colour on the elements without a Designsystemet component', () => {
    expect(css).toContain(
      '.uib-declarative :is(.uib-declarative-stack, .uib-declarative-row, .ds-heading, .ds-paragraph)[data-color] { color: var(--genai-declarative-look-color, var(--ds-color-text-default)); }',
    );
    expect(css).toContain(
      '.uib-declarative :is(.uib-declarative-stack, .uib-declarative-row)[data-color] { background: var(--genai-declarative-look-background, var(--ds-color-surface-tinted)); }',
    );
  });
});
