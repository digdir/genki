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

it('frosts «Ny tråd» and the send button, and takes the frost off a focused one', () => {
  expect(css).toContain('.uib-christmas :is(.uib-threads-new, .uib-composer-send)::after');
  expect(css).toContain(
    '.uib-christmas :is(.uib-threads-new, .uib-composer-send):focus-visible::after',
  );
});

it('hangs the lights at the top of the main column, every panel and a panel that fills the window', () => {
  for (const at of [
    '.uib-christmas > .uib-shell-main > .christmas-lights',
    '.uib-christmas > .uib-shell-side > .uib-shell-box > .christmas-lights',
    '.uib-christmas > .uib-shell-side > .uib-shell-fill > .uib-shell-box > .christmas-lights',
  ])
    expect(selectors.flatMap((s) => s.split(/,\s*/))).toContain(at);
});
