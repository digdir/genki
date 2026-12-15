import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as designsystemet from '@digdir/designsystemet-react';
import type { BlockTemplate } from '@genai/contracts/block-template';
import * as aksel from '@navikt/aksel-icons';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { parse } from 'yaml';
import type { ExportableBlock } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '../../definitions/src/fixtures/blocks');
export const bundled = ['sporsmal-kort', 'kildeliste-kompakt'].map(
  (name) => parse(readFileSync(join(fixtures, `${name}.yaml`), 'utf8')) as ExportableBlock,
);

export const everyElement: ExportableBlock = {
  metadata: { id: 'alle-elementer', name: 'Alle elementer' },
  spec: {
    tier: 'declarative',
    states: ['filled', 'empty'],
    texts: {
      nb: {
        title: 'Kilder',
        'n.one': '{count} kilde',
        'n.other': '{count} kilder',
        more: 'Mer',
        empty: 'Ingen kilder',
        open: 'Åpne',
        key: 'Spørsmål',
      },
      en: { title: 'Sources', 'n.one': '{count} source', 'n.other': '{count} sources' },
    },
    template: {
      version: 1,
      root: {
        type: 'stack',
        gap: 'sm',
        children: [
          {
            type: 'heading',
            level: 3,
            size: 'sm',
            text: [{ t: 'title' }, ' (', { count: 'sources' }, ')'],
          },
          {
            type: 'row',
            gap: 'lg',
            wrap: true,
            align: 'center',
            children: [
              { type: 'icon', name: 'book', label: { t: 'title' } },
              { type: 'icon', name: 'star' },
              {
                type: 'tag',
                color: 'info',
                text: { t: 'n', args: { count: { count: 'sources' } } },
              },
            ],
          },
          {
            type: 'list',
            ordered: true,
            items: [
              {
                type: 'each',
                of: 'sources',
                as: 'source',
                max: 2,
                children: [
                  { type: 'link', href: { bind: 'source.url' }, text: { bind: 'source.title' } },
                ],
              },
              { type: 'paragraph', variant: 'subtle', text: 'fast punkt' },
            ],
          },
          {
            type: 'table',
            rows: 'sources',
            as: 'row',
            columns: [
              {
                header: 'Nr',
                cell: {
                  type: 'paragraph',
                  size: 'sm',
                  text: { bind: 'row.index', format: 'number' },
                },
              },
              {
                header: { t: 'title' },
                cell: { type: 'link', href: { page: 'kilder' }, text: { bind: 'row.title' } },
              },
            ],
          },
          { type: 'keyValue', items: [{ key: { t: 'key' }, value: { bind: 'question.text' } }] },
          {
            type: 'details',
            open: true,
            summary: { t: 'more' },
            children: [
              { type: 'divider' },
              { type: 'alert', color: 'warning', text: 'Varsel' },
              { type: 'link', href: 'https://www.digdir.no', text: 'Digdir' },
              { type: 'link', href: 'javascript:alert(1)', text: 'Ikke en lenke' },
            ],
          },
          {
            type: 'if',
            when: { not: { empty: 'sources' } },
            then: [
              {
                type: 'card',
                variant: 'tinted',
                children: [
                  {
                    type: 'button',
                    variant: 'primary',
                    text: { t: 'open' },
                    event: { name: 'ask', question: { bind: 'question.text' } },
                  },
                ],
              },
            ],
            else: [{ type: 'paragraph', text: { t: 'empty' } }],
          },
          {
            type: 'each',
            of: 'sources',
            as: 's',
            children: [
              { type: 'tag', text: { bind: 's.title' } },
              {
                type: 'button',
                text: { t: 'open' },
                event: { name: 'open-document', source: 's.index' },
              },
            ],
          },
        ],
      },
      states: { empty: { type: 'paragraph', text: { t: 'empty' } } },
    } as unknown as BlockTemplate,
  },
};

export const everyElementData = {
  question: { text: 'Hva er klarspråk?' },
  sources: [
    { index: 1, title: 'Klarspråk i staten', url: 'https://www.digdir.no/klarsprak' },
    { index: 2, title: 'Språkrådet', url: '/kilder/sprakradet' },
    { index: 3, title: 'Farlig', url: 'javascript:alert(1)' },
  ],
};

export const load = (source: string) => {
  const js = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const modules: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': jsxRuntime,
    '@digdir/designsystemet-react': designsystemet,
    '@navikt/aksel-icons': aksel,
  };
  const exports: Record<string, unknown> = {};
  const requireOf = (name: string) => {
    if (!(name in modules)) throw new Error(`unexpected import ${name}`);
    return modules[name];
  };
  new Function('require', 'exports', js)(requireOf, exports);
  return exports;
};
