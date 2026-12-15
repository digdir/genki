import { readFileSync } from 'node:fs';
import {
  templateBreakpoints,
  templateElements,
  templateLook,
  templateTokens,
  templateVariantAttributes,
} from '@genai/contracts/block-template';
import { describe, expect, it } from 'vitest';
import { propsMissingFromPage } from '../docs-props.test-utils.js';

const read = (path: string) => readFileSync(`${import.meta.dirname}/${path}`, 'utf8');
const page = read('../../../../docs/components/declarative.html');

describe('the Declarative blocks page', () => {
  it('names every prop Render takes', () => {
    expect(propsMissingFromPage(read('Render.tsx'), 'RenderProps', page)).toEqual([]);
  });

  it('names every element the language has', () => {
    expect(templateElements.filter((type) => !page.includes(`<code>${type}</code>`))).toEqual([]);
  });

  it('names every part of block spec v2: looks, token groups, breakpoints and variant attributes', () => {
    const named = [
      'variants',
      'tokens',
      'slots',
      'responsive',
      'apply',
      'hide',
      'columns',
      'x-',
      ...Object.keys(templateLook),
      ...Object.keys(templateTokens),
      ...templateBreakpoints,
      ...templateVariantAttributes,
    ];
    expect(named.filter((part) => !page.includes(`<code>${part}</code>`))).toEqual([]);
  });
});
