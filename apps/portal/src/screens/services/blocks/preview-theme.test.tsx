// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { scopeThemeCss, ThemedPreview } from './previewTheme';

afterEach(cleanup);

describe('a theme drawn in a preview', () => {
  it('reaches only what is inside the preview, never the portal around it', () => {
    const css = [
      '@layer ds.theme.color-scheme.light {',
      ':root, [data-color-scheme="light"] {',
      '  --ds-color-accent-base-default: #1a6b3f;',
      '}',
      '}',
      ':root /* small */ {',
      '  --ds-size-mode-font-size--sm: 1;',
      '}',
      "h1, [data-size='sm'] {",
      '  --ds-size: 1;',
      '  @supports (width: round(down, .1em, 1px)) {',
      '    --ds-size-step: 1;',
      '  }',
      '}',
    ].join('\n');
    const scoped = scopeThemeCss(css, 'p');
    expect(scoped).toContain('.p, .p[data-color-scheme="light"], .p [data-color-scheme="light"] {');
    expect(scoped).toContain('.p {\n  --ds-size-mode-font-size--sm: 1;');
    expect(scoped).toContain(".p h1, .p[data-size='sm'], .p [data-size='sm'] {");
    expect(scoped).toContain('@layer ds.theme.color-scheme.light {');
    expect(scoped).toContain('@supports (width: round(down, .1em, 1px)) {');
    expect(scoped).not.toMatch(/(^|[\s,]):root/);
    expect(scoped).not.toMatch(/(^|\n)\[data-/);
  });

  it('draws the service’s theme around the preview and only there', () => {
    const { container } = render(
      <>
        <p>Portalen</p>
        <ThemedPreview
          theme={{ css: scopeThemeCss(':root { --ds-color-accent-base-default: #1a6b3f; }') }}
        >
          <p>Forhåndsvisning</p>
        </ThemedPreview>
      </>,
    );
    const scope = container.querySelector('.preview-theme');
    expect(scope?.querySelector('style')?.textContent).toContain(
      '.preview-theme { --ds-color-accent-base-default',
    );
    expect(scope?.contains(screen.getByText('Forhåndsvisning'))).toBe(true);
    expect(scope?.contains(screen.getByText('Portalen'))).toBe(false);
  });
});
