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

  it('tint the folded panel’s «Prosjekter» where the reader is, as the link in the open panel', () => {
    const rail = ruleFor(
      ".uib-projects-rail:is([aria-current='page'], [aria-current='true'])",
    ).replace(/\s+/g, ' ');
    expect(rail).toContain(
      'background: var(--genai-projects-current-background, var(--ds-color-background-tinted))',
    );
    expect(rail).toContain(
      'color: var(--genai-projects-current-color, var(--ds-color-text-default))',
    );
  });
});
