import { beforeAll, describe, expect, it } from 'vitest';

const sheets = { v3: '', launcher: '', setup: '' };
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
  for (const name of ['v3', 'launcher', 'setup'] as const)
    sheets[name] = fs.readFileSync(new URL(`./${name}.css`, import.meta.url), 'utf8');
});

const block = (css: string, opening: string) => {
  const start = css.indexOf(opening);
  expect(start).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  return css.slice(start);
};

describe('the service page shell', () => {
  it('shades the edge of the tab row when tabs scroll out of view', () => {
    const tabs = block(sheets.v3, '.v3-tabs.link-tabs {');
    expect(tabs).toMatch(/no-repeat local/);
    expect(tabs).toMatch(/no-repeat scroll/);
  });

  it('opens Prøv as a bottom sheet that leaves the page in view on narrow screens', () => {
    const narrow = block(sheets.v3, '@media (max-width: 599px) {');
    expect(narrow).toMatch(
      /\.v3-rail\[data-sheet\] \{[^}]*inline-size: 100%;[^}]*block-size: 85dvh;/,
    );
  });

  it('keeps page content out of the launcher column on wide screens', () => {
    const wide = block(sheets.launcher, '@container page (min-width: 761px) {');
    expect(wide).toMatch(/padding-inline-end: max\(var\(--v3-gutter\), calc\(var\(--ds-size-14\)/);
  });

  it('hides the launcher tip while a Katalog picker is in use, and the launcher too on narrow pages', () => {
    const css = sheets.launcher.replace(/\s+/g, ' ');
    const dock =
      '.v3-page:has(.v3-setup-catalog:focus-within, .v3-setup-catalog input:not(:placeholder-shown)) ~ .v3-launcher-dock';
    expect(block(css, `${dock} .v3-launcher-intro {`)).toContain('display: none;');
    const narrow = block(css, '@container page (max-width: 760px) {');
    expect(narrow).toContain(`${dock} { visibility: hidden; }`);
  });

  it('hyphenates a long name in a Katalog picker instead of breaking it anywhere', () => {
    const name = block(sheets.setup, '.v3-setup-catalog-name {');
    expect(name).toMatch(/hyphens: auto;/);
    expect(name).toMatch(/hyphenate-limit-chars: 15 6 6;/);
  });

  it('wraps the links under Instruksjoner, so Oppsett is no wider than a phone', () => {
    expect(block(sheets.setup, '.v3-setup-instr-actions {')).toMatch(/flex-wrap: wrap;/);
  });
});
