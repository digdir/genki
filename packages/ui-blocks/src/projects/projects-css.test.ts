import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Read from disk: vitest's `?raw` is empty, and jsdom skips the rules inside `@layer`.
const css = readFileSync(`${import.meta.dirname}/projects.css`, 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const ruleFor = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .find(([, s = '']) => s.trim().replace(/\s+/g, ' ') === selector)?.[2]
    ?.replace(/\s+/g, ' ') ?? '';

const xl = (name: string) => `var(${name}, var(--ds-border-radius-xl))`;

describe('the projects styles', () => {
  it('give the projects page the column’s width, as its size containment takes none from the cards', () => {
    const page = ruleFor('.uib-project-list');
    expect(page).toContain('container-type: inline-size');
    expect(page).toContain('inline-size: 100%');
  });

  it('give the projects block’s Designsystemet controls the xl corner «Ny tråd» has', () => {
    // Control: a rule inside the layer is read at all.
    expect(ruleFor('.uib-project-list')).toContain('container-type: inline-size');
    // The composer on a project's page keeps the corners its own block sets.
    expect(
      ruleFor(
        ':is(.uib-project-list, .uib-project-page, .uib-project-form, .uib-move-thread) .ds-button:not(.uib-composer *)',
      ),
    ).toContain(`--dsc-button-border-radius: ${xl('--genai-projects-button-radius')}`);
    expect(ruleFor('.uib-project-form .ds-input')).toContain(
      `--dsc-input-border-radius: ${xl('--genai-projects-field-radius')}`,
    );
    // Designsystemet's dialog draws its corner from lg, square where it fills the screen.
    expect(ruleFor('.uib-project-page .ds-dialog')).toContain(
      `--ds-border-radius-lg: ${xl('--genai-projects-dialog-radius')}`,
    );
  });
});
