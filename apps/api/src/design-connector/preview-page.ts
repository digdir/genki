import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BlockData } from '@genai/contracts/block-fields';
import { blockFixtures } from '@genai/contracts/block-fixtures';
import type { BlockTemplate } from '@genai/contracts/block-template';
import type { BlockState, BlockTexts } from '@genai/contracts/blocks';
import { Render } from '@genai/ui-blocks/declarative';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

export interface PagePayload {
  template?: unknown;
  texts?: Record<string, Record<string, string>> | undefined;
}

export const pageCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

let styles: string | undefined;
const stylesheet = () => {
  if (styles === undefined) {
    const require = createRequire(import.meta.url);
    styles = [
      readFileSync(require.resolve('@digdir/designsystemet-css'), 'utf8'),
      readFileSync(require.resolve('@digdir/designsystemet-theme/digdir.css'), 'utf8'),
      readFileSync(
        new URL('../../../../packages/ui-blocks/src/declarative/declarative.css', import.meta.url),
        'utf8',
      ),
      'body{margin:0;padding:16px;background:var(--ds-color-neutral-background-default)}',
    ]
      .join('\n')
      .replaceAll('</style', '<\\/style');
  }
  return styles;
};

export const elementMarkup = (payload: PagePayload, state: BlockState) =>
  renderToStaticMarkup(
    createElement(Render, {
      template: payload.template as BlockTemplate,
      data: (blockFixtures[state] ?? {}) as BlockData,
      texts: payload.texts as BlockTexts | undefined,
      locale: 'nb',
      state,
      onEvent: () => undefined,
    }),
  );

export const pageShell = () =>
  [
    `<!doctype html><html lang="nb" data-color-scheme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${pageCsp}"><meta name="viewport" content="width=device-width"><style>${stylesheet()}</style></head><body>`,
    '</body></html>',
  ] as const;

const document = (body: string) => {
  const [head, tail] = pageShell();
  return `${head}${body}${tail}`;
};

export const statePage = (payload: PagePayload, state: BlockState) =>
  document(`<main>${elementMarkup(payload, state)}</main>`);

export const statesBody = (payload: PagePayload, states: readonly BlockState[]) =>
  states
    .map(
      (state) =>
        `<section aria-label="${state}"><p class="ds-paragraph" data-size="sm">${state}</p>${elementMarkup(payload, state)}</section><hr>`,
    )
    .join('');
