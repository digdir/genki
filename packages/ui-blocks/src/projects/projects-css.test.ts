// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

// Read from disk: vitest's `?raw` is empty, and jsdom skips the rules inside `@layer`.
const css = readFileSync(`${import.meta.dirname}/projects.css`, 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = '', body = '']) => ({
  selector: selector.trim().replace(/\s+/g, ' '),
  body: body.replace(/\s+/g, ' '),
}));
const ruleFor = (selector: string) => rules.find((rule) => rule.selector === selector)?.body ?? '';
/** The selector of the rule that sets a property, so a test can match it against a page. */
const selectorSetting = (property: string) =>
  rules.find((rule) => rule.body.includes(`${property}:`))?.selector ?? '';

const xl = (name: string) => `var(${name}, var(--ds-border-radius-xl))`;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the projects styles', () => {
  it('give the projects page the column’s width, as its size containment takes none from the cards', () => {
    const page = ruleFor('.uib-project-list');
    expect(page).toContain('container-type: inline-size');
    expect(page).toContain('inline-size: 100%');
  });

  it('give the projects block’s Designsystemet controls the xl corner «Ny tråd» has', () => {
    // Control: a rule inside the layer is read at all.
    expect(ruleFor('.uib-project-list')).toContain('container-type: inline-size');
    expect(ruleFor(selectorSetting('--dsc-button-border-radius'))).toContain(
      `--dsc-button-border-radius: ${xl('--genai-projects-button-radius')}`,
    );
    expect(ruleFor('.uib-project-form .ds-input')).toContain(
      `--dsc-input-border-radius: ${xl('--genai-projects-field-radius')}`,
    );
    // Designsystemet's dialog draws its corner from lg, square where it fills the screen.
    expect(ruleFor(selectorSetting('--ds-border-radius-lg'))).toContain(
      `--ds-border-radius-lg: ${xl('--genai-projects-dialog-radius')}`,
    );

    document.body.innerHTML = `
      <article class="uib-project-page">
        <div class="uib-project-actions"><button id="delete" class="ds-button"></button></div>
        <dialog id="ask" class="ds-dialog"><button id="confirm" class="ds-button"></button></dialog>
      </article>
      <form class="uib-project-form"><input id="name" class="ds-input" /></form>
      <article class="uib-project-list"><button id="new" class="ds-button"></button></article>
      <div class="uib-move-thread"><button id="move" class="ds-button"></button></div>`;
    const matched = (property: string) =>
      [...document.querySelectorAll(selectorSetting(property))].map((element) => element.id);
    expect(matched('--dsc-button-border-radius')).toEqual(['delete', 'confirm', 'new', 'move']);
    expect(matched('--dsc-input-border-radius')).toEqual(['name']);
    expect(matched('--ds-border-radius-lg')).toEqual(['ask']);
  });

  it('leave the corners of the composer and the documents on a project’s page and form to their own blocks', () => {
    document.body.innerHTML = `
      <article class="uib-project-page">
        <section class="uib-documents uib-documents-own">
          <button id="choose" class="ds-button"></button>
          <dialog id="remove" class="ds-dialog"><button id="confirm" class="ds-button"></button></dialog>
        </section>
        <div class="uib-composer uib-project-ask"><button id="send" class="ds-button"></button></div>
      </article>
      <form class="uib-project-form">
        <section class="uib-documents uib-documents-own"><button id="pick" class="ds-button"></button></section>
      </form>`;
    expect(document.querySelectorAll('.ds-button')).toHaveLength(4);
    expect(document.querySelectorAll(selectorSetting('--dsc-button-border-radius'))).toHaveLength(
      0,
    );
    expect(document.querySelectorAll(selectorSetting('--ds-border-radius-lg'))).toHaveLength(0);
  });
});
