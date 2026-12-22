import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Designsystemet's xl, the corner «Ny tråd» has, on every corner the blocks set (kunnskapsassistenten#266).
const sheets = readdirSync(import.meta.dirname, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((dir) =>
    readdirSync(`${import.meta.dirname}/${dir.name}`)
      .filter((file) => file.endsWith('.css'))
      .map((file) => {
        const css = readFileSync(`${import.meta.dirname}/${dir.name}/${file}`, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\s+/g, ' ')
          .replace(/\( /g, '(')
          .replace(/,? \)/g, ')');
        return { name: `${dir.name}/${file}`, css };
      }),
  );

/** Every corner a sheet sets: the property and the token it falls back to, or its plain value. */
const corners = sheets.flatMap(({ name, css }) =>
  [
    ...css.matchAll(
      /(--dsc-[a-z-]*border-radius(?:--[a-z]+)?|--ds-border-radius-[a-z]+|border(?:-[a-z]+)*-radius)\s*:\s*(var\(--genai-[a-z-]+, var\(--ds-border-radius-([a-z]+)\)\)|[^;]+)/g,
    ),
  ].map((found) => ({
    sheet: name,
    property: found[1],
    value: found[2] ?? '',
    token: found[3] ?? found[2]?.trim(),
  })),
);

/** A selector list's selectors, split only at the commas outside parentheses. */
const selectorsOf = (list: string) => {
  const found: string[] = [];
  let depth = 0;
  let start = 0;
  [...list].forEach((char, at) => {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      found.push(list.slice(start, at).trim());
      start = at + 1;
    }
  });
  return [...found, list.slice(start).trim()];
};

/** Each rule apart, inside a layer or a query too: its selectors and its declarations. */
const rules = sheets.flatMap(({ css }) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = '', body = '']) => ({
    selectors: selectorsOf(selector),
    body,
  })),
);
const declaredFor = (selector: string) =>
  rules
    .filter((rule) => rule.selectors.includes(selector))
    .map((rule) => rule.body)
    .join(' ');

const authorChosenRadius = '--genai-declarative-look-radius';

// Designsystemet's sm, for what sits in a line of text or draws a value: marks, frames and a chart's bars.
const small = [
  '--genai-sources-mark-border-radius',
  '--genai-sources-cited-border-radius',
  '--genai-document-view-cited-border-radius',
  '--genai-document-view-box-border-radius',
  '--genai-document-parts-frame-border-radius',
  '--genai-document-parts-label-border-radius',
  '--genai-document-parts-piece-border-radius',
  '--genai-conversation-mark-border-radius',
  '--genai-figure-bar-border-radius',
].map((name) => `var(${name}, var(--ds-border-radius-sm))`);

const xl = (name: string) => `var(${name}, var(--ds-border-radius-xl))`;

describe('the corners of the blocks', () => {
  it('are xl wherever the blocks set one, round only where round is meant, and sm only for marks and bars', () => {
    expect(corners.length).toBeGreaterThan(0);
    const others = corners
      .filter(({ token }) => !['xl', 'full', 'inherit'].includes(token ?? ''))
      .filter(({ value }) => value !== `var(${authorChosenRadius}, var(--_declarative-radius))`);
    expect(others.filter(({ value }) => !small.includes(value))).toEqual([]);
    expect([...new Set(others.map(({ value }) => value))].sort()).toEqual([...small].sort());
  });

  it('give Designsystemet’s cards, buttons, fields, menus, chips and toggle groups in the blocks their corner', () => {
    for (const [selector, declaration] of [
      [
        ".uib-shell[data-frame='cards'] .uib-shell-toggle",
        `--dsc-button-border-radius: ${xl('--genai-shell-toggle-radius')}`,
      ],
      [
        ".uib-shell[data-frame='cards'] .uib-shell-rail :is(a, button)",
        `--dsc-button-border-radius: ${xl('--genai-shell-rail-button-radius')}`,
      ],
      [
        '.uib-shell-profile-rail',
        `--dsc-button-border-radius: ${xl('--genai-shell-rail-button-radius')}`,
      ],
      ...[
        ".uib-shell[data-frame='cards'] .uib-shell-profile",
        ".uib-shell[data-frame='cards'] .uib-shell-close",
        ".uib-shell[data-frame='cards'] .uib-shell-profile-menu .ds-button",
        ".uib-shell[data-frame='cards'] .uib-shell-tools-menu .ds-button",
      ].map((one) => [one, `--dsc-button-border-radius: ${xl('--genai-shell-button-radius')}`]),
      ...[
        ".uib-shell[data-frame='cards'] .uib-shell-profile-menu",
        ".uib-shell[data-frame='cards'] .uib-shell-tools-menu",
      ].map((one) => [one, `border-radius: ${xl('--genai-shell-menu-radius')}`]),
      [
        '.uib-threads .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-threads-button-radius')}`,
      ],
      [
        '.uib-threads .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-threads-field-radius')}`,
      ],
      ['.uib-threads .ds-field-affixes', `border-radius: ${xl('--genai-threads-field-radius')}`],
      ['.uib-threads .ds-dropdown', `border-radius: ${xl('--genai-threads-menu-radius')}`],
      [
        '.uib-conversation-question',
        `--dsc-card-border-radius: ${xl('--genai-conversation-question-border-radius')}`,
      ],
      ['.uib-approach-card', `--dsc-card-border-radius: ${xl('--genai-approach-card-radius')}`],
      ['.uib-answer', `--dsc-card-border-radius: ${xl('--genai-answer-border-radius')}`],
      [
        '.uib-answer-sources-used-card',
        `--dsc-card-border-radius: ${xl('--genai-answer-sources-used-radius')}`,
      ],
      [
        '.uib-answer-references-card',
        `--dsc-card-border-radius: ${xl('--genai-answer-references-radius')}`,
      ],
      [
        '.uib-answer-references-copy',
        `--dsc-button-border-radius: ${xl('--genai-answer-references-copy-radius')}`,
      ],
      [
        '.uib-answer-actions .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-answer-actions-button-radius')}`,
      ],
      [
        '.uib-answer-actions .ds-dropdown',
        `border-radius: ${xl('--genai-answer-actions-menu-radius')}`,
      ],
      [
        '.uib-answer-actions-reasons .ds-chip',
        `--dsc-chip-border-radius--checkbox: ${xl('--genai-answer-actions-reason-radius')}`,
      ],
      [
        '.uib-answer-actions-comment',
        `--dsc-input-border-radius: ${xl('--genai-answer-actions-comment-radius')}`,
      ],
      ['.uib-figure', `--dsc-card-border-radius: ${xl('--genai-figure-border-radius')}`],
      [
        '.uib-figure-views',
        `--dsc-togglegroup-border-radius: ${xl('--genai-figure-views-radius')}`,
      ],
      [
        '.uib-figure .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-figure-button-radius')}`,
      ],
      [
        '.uib-figure-dialog .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-figure-button-radius')}`,
      ],
      ['.uib-sources-document', `--dsc-card-border-radius: ${xl('--genai-sources-border-radius')}`],
      [
        '.uib-sources-excerpt-toggle',
        `--dsc-button-border-radius: ${xl('--genai-sources-toggle-radius')}`,
      ],
      ['.uib-sources-ex-card', `--dsc-card-border-radius: ${xl('--genai-sources-ex-card-radius')}`],
      [
        '.uib-sources-ex-detail .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-sources-ex-button-radius')}`,
      ],
      [
        '.uib-sources-search .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-sources-search-radius')}`,
      ],
      [
        '.uib-document-view-document',
        `--dsc-card-border-radius: ${xl('--genai-document-view-border-radius')}`,
      ],
      [
        '.uib-document-view .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-document-view-button-radius')}`,
      ],
      [
        '.uib-document-view .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-document-view-field-radius')}`,
      ],
      [
        '.uib-document-view .ds-field-affixes',
        `border-radius: ${xl('--genai-document-view-field-radius')}`,
      ],
      [
        '.uib-welcome-suggestion',
        `--dsc-button-border-radius: ${xl('--genai-welcome-suggestion-radius')}`,
      ],
      ...['.uib-settings-color-scheme', '.uib-settings-choice'].map((one) => [
        one,
        `--dsc-togglegroup-border-radius: ${xl('--genai-settings-toggle-radius')}`,
      ]),
      [
        '.uib-settings-page-notice',
        `--dsc-alert-border-radius: ${xl('--genai-settings-notice-radius')}`,
      ],
      [
        '.uib-settings-page .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-settings-button-radius')}`,
      ],
      [
        '.uib-settings-page .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-settings-field-radius')}`,
      ],
      [
        '.uib-settings-page .ds-field-affixes',
        `border-radius: ${xl('--genai-settings-field-radius')}`,
      ],
      ['.uib-plan', `--dsc-card-border-radius: ${xl('--genai-plan-border-radius')}`],
      ['.uib-plan .ds-button', `--dsc-button-border-radius: ${xl('--genai-plan-button-radius')}`],
      ['.uib-plan .ds-input', `--dsc-input-border-radius: ${xl('--genai-plan-field-radius')}`],
      [
        '.uib-plan .ds-toggle-group',
        `--dsc-togglegroup-border-radius: ${xl('--genai-plan-toggle-radius')}`,
      ],
      [
        '.uib-variant-picker-toggle',
        `--dsc-togglegroup-border-radius: ${xl('--genai-variant-picker-toggle-radius')}`,
      ],
      ...['.uib-variant-picker-trigger', '.uib-variant-picker-option'].map((one) => [
        one,
        `--dsc-button-border-radius: ${xl('--genai-variant-picker-button-radius')}`,
      ]),
      ['.uib-variant-picker-list', `border-radius: ${xl('--genai-variant-picker-menu-radius')}`],
      ...['.uib-composer-attach', '.uib-composer-attachments .ds-button'].map((one) => [
        one,
        `--dsc-button-border-radius: ${xl('--genai-composer-button-radius')}`,
      ]),
      [
        '.uib-composer-modes .ds-chip',
        `--dsc-chip-border-radius--checkbox: ${xl('--genai-composer-mode-radius')}`,
      ],
      [
        '.uib-conversation-search .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-conversation-search-button-radius')}`,
      ],
      [
        '.uib-conversation-search .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-conversation-search-field-radius')}`,
      ],
      [
        '.uib-conversation-search .ds-search',
        `--dsc-suggestion-clear-border-radius: ${xl('--genai-conversation-search-button-radius')}`,
      ],
      ...['.uib-filter-field .ds-button', '.uib-filter-error .ds-button'].map((one) => [
        one,
        `--dsc-button-border-radius: ${xl('--genai-filter-button-radius')}`,
      ]),
      [
        '.uib-filter-field .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-filter-field-radius')}`,
      ],
      ...[
        `--dsc-suggestion-list-border-radius: ${xl('--genai-filter-menu-radius')}`,
        `--dsc-suggestion-option-border-radius: ${xl('--genai-filter-menu-radius')}`,
        `--dsc-suggestion-clear-border-radius: ${xl('--genai-filter-button-radius')}`,
      ].map((one) => ['.uib-filter-field .ds-suggestion', one]),
      ...['.uib-filter-error .ds-alert', '.uib-filter-changed'].map((one) => [
        one,
        `--dsc-alert-border-radius: ${xl('--genai-filter-notice-radius')}`,
      ]),
      [
        '.uib-corpus-choice .ds-input',
        `--dsc-input-border-radius: ${xl('--genai-corpus-field-radius')}`,
      ],
      [
        '.uib-memory-line .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-memory-button-radius')}`,
      ],
      [
        '.uib-screened .ds-button',
        `--dsc-button-border-radius: ${xl('--genai-screened-button-radius')}`,
      ],
      [
        '.uib-states-error .ds-alert',
        `--dsc-alert-border-radius: ${xl('--genai-states-alert-radius')}`,
      ],
      ...['.uib-states-error .ds-button', '.uib-states-crash .ds-button'].map((one) => [
        one,
        `--dsc-button-border-radius: ${xl('--genai-states-button-radius')}`,
      ]),
    ] as const)
      expect(declaredFor(selector), selector).toContain(declaration);
  });

  it('give a dialog its corner through Designsystemet’s lg, which the dialog draws square where it fills the screen', () => {
    const dialog = readFileSync(
      `${import.meta.dirname}/../../../node_modules/@digdir/designsystemet-css/dist/src/dialog.css`,
      'utf8',
    );
    expect(dialog).toMatch(
      /\.ds-dialog\{[^}]*border-radius:clamp\(0px,[^;]*var\(--ds-border-radius-lg\)\)/,
    );
    expect(declaredFor('.uib-threads .ds-dialog')).toContain(
      `--ds-border-radius-lg: ${xl('--genai-threads-dialog-radius')}`,
    );
    expect(declaredFor('.uib-figure-dialog')).toContain(
      `--ds-border-radius-lg: ${xl('--genai-figure-dialog-radius')}`,
    );
  });
});
