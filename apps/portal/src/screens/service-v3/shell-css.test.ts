import { beforeAll, describe, expect, it } from 'vitest';

const sheets = { v3: '', launcher: '' };
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
  for (const name of ['v3', 'launcher'] as const)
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
});
