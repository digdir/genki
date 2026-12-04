import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(`${import.meta.dirname}/seasonal.css`, 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const selectors = [...css.matchAll(/([^{};]+)\{/g)]
  .map((m) => (m[1] ?? '').trim())
  .filter((s) => !s.startsWith('@'));

it('dresses the assistant’s built-in blocks only inside a shell the service turned it on for', () => {
  const outside = selectors
    .flatMap((s) => s.split(/,(?![^(]*\))/))
    .map((s) => s.trim())
    .filter(
      (s) =>
        /[~+]/.test(s.replace(/\([^)]*\)/g, '')) ||
        !(
          /^\.uib-christmas(?![\w-])/.test(s) ||
          s === ':root[data-christmas]' ||
          /^(\[data-color-scheme='[a-z]+'\] )?\.christmas-[a-z]+(\[[^\]]+\])?( i(:nth-child\([^)]+\))?)?$/.test(
            s,
          )
        ),
    );
  expect(outside).toEqual([]);
});

it('keeps buttons, links and focus in the normal accent, and the cap off a focused field', () => {
  expect(css).not.toMatch(/--ds-color-accent-|outline/);
  expect(css).toContain('.uib-christmas .uib-composer-frame:focus-within::after');
});
