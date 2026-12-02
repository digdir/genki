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
