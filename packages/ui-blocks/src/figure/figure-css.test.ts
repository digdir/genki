import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(`${import.meta.dirname}/${path}`, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');

const rules = (css: string) =>
  [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector?.trim() ?? '',
    body: body ?? '',
  }));

const specificity = (selector: string) =>
  (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;

describe('the figure styles', () => {
  it('centre the large format over the margins an answer’s text gives its last child', () => {
    const centring = rules(read('figure.css')).filter(
      (rule) => rule.selector.includes('.uib-figure-dialog') && /margin: auto/.test(rule.body),
    );
    const zeroing = [
      ...rules(read('../markdown/markdown.css')),
      ...rules(read('../answer/answer.css')),
    ].filter(
      (rule) =>
        /^\.uib-(markdown|answer-text) > (\*|:[\w-]+)$/.test(rule.selector) &&
        /margin/.test(rule.body),
    );
    expect(centring).toHaveLength(1);
    expect(zeroing.length).toBeGreaterThan(0);
    const strongest = Math.max(...zeroing.map((rule) => specificity(rule.selector)));
    expect(specificity(centring[0]?.selector ?? '')).toBeGreaterThan(strongest);
  });
});
