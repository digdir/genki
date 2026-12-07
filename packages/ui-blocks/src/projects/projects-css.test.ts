import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(`${import.meta.dirname}/projects.css`, 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const ruleFor = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, s = '']) => s.trim() === selector)?.[2] ?? '';

describe('the projects styles', () => {
  it('give the projects page the column’s width, as its size containment takes none from the cards', () => {
    const page = ruleFor('.uib-project-list');
    expect(page).toContain('container-type: inline-size');
    expect(page).toContain('inline-size: 100%');
  });
});
