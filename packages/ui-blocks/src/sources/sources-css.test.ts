import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const flat = readFileSync(`${import.meta.dirname}/sources.css`, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const rule = (selector: string) => {
  const at = flat.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return flat.slice(at, flat.indexOf('}', at));
};

describe('the excerpt cards in Kilder', () => {
  it('put «Fotnote» and its numbers side by side on a line of their own above the heading', () => {
    expect(rule('.uib-sources-ex-top')).toContain('flex-direction: row;');
    expect(rule('.uib-sources-ex-row')).toContain('flex-direction: column;');
  });

  it('wrap many footnote numbers onto more lines instead of squeezing the card', () => {
    expect(rule('.uib-sources-ex-numbers')).toContain('flex-wrap: wrap;');
  });
});

describe('the bar over one excerpt («Alle utdrag», «1 av 35»)', () => {
  it('stands on the panel’s own ground, not a band of another colour under «Kilder»', () => {
    expect(rule('.uib-sources-ex-nav')).toContain(
      'background: var(--genai-sources-ex-nav-background, var(--ds-color-neutral-surface-default));',
    );
  });
});

describe('a table in an excerpt', () => {
  const markdown = readFileSync(`${import.meta.dirname}/../markdown/markdown.css`, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');

  it('hides the empty header row a table cut from its header is given', () => {
    const at = markdown.indexOf('.uib-markdown-table thead:not(:has(th)) {');
    expect(at).toBeGreaterThan(-1);
    expect(markdown.slice(at, markdown.indexOf('}', at))).toContain('display: none;');
  });
});

describe('a closed excerpt', () => {
  const sources = readFileSync(`${import.meta.dirname}/sources.css`, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');

  it('is no taller than its preview lines, even when it starts with a table a line count cannot cut', () => {
    const at = sources.indexOf('.uib-sources-preview {');
    expect(sources.slice(at, sources.indexOf('}', at))).toContain(
      'max-block-size: var(--genai-sources-preview-block-size, 2lh);',
    );
  });
});
