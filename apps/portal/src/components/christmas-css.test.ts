import { beforeAll, expect, it } from 'vitest';

let css = '';
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
  css = fs.readFileSync(new URL('./christmas.css', import.meta.url), 'utf8');
});

it('keeps buttons, links and selected states in the normal accent', () => {
  expect(css).not.toMatch(/--ds-color-accent-/);
});

it('dresses the v3 service page, the Prøv og spør rail and Katalog cards', () => {
  for (const rule of [
    ':root[data-christmas] .v3-page {',
    ":root[data-christmas][data-color-scheme='dark'] .v3-head {",
    ':root[data-christmas] .v3-rail::before {',
    ':root[data-christmas] .cat-card::before {',
  ])
    expect(css).toContain(rule);
});
