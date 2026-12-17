import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockFixtures } from '@genai/contracts/block-fixtures';
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockTemplate, TemplateIcon } from '@genai/contracts/block-template';
import type { BlockState, BlockTexts } from '@genai/contracts/blocks';
import { Render, templateIconComponents } from '@genai/ui-blocks/declarative';
import * as aksel from '@navikt/aksel-icons';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { bundled, everyElement, everyElementData, load } from './examples.test-utils.js';
import { componentNameOf, exportReact, iconExports, type ExportableBlock } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));

const virtualDir = join(here, '__export__');

const typeErrors = (fileName: string, source: string) => {
  const file = join(virtualDir, fileName).replaceAll('\\', '/');
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    lib: ['lib.es2024.d.ts', 'lib.dom.d.ts'],
    types: [],
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language, ...rest) =>
    name === file
      ? ts.createSourceFile(name, source, language, true)
      : getSourceFile(name, language, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => name === file || fileExists(name);
  const readFile = host.readFile.bind(host);
  host.readFile = (name) => (name === file ? source : readFile(name));
  const program = ts.createProgram([file], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
};

const statesOf = (block: ExportableBlock): BlockState[] => [
  'filled',
  ...(Object.keys(block.spec?.template?.states ?? {}) as BlockState[]),
];

const stage = (block: ExportableBlock, data: BlockData, state: BlockState, locale: 'nb' | 'en') =>
  renderToStaticMarkup(
    React.createElement(Render, {
      template: block.spec?.template as BlockTemplate,
      data,
      texts: block.spec?.texts as BlockTexts,
      locale,
      state,
      onEvent: () => undefined,
    }),
  );

const exported = (component: unknown, data: BlockData, state: BlockState, locale: 'nb' | 'en') =>
  renderToStaticMarkup(
    React.createElement(component as React.ComponentType<Record<string, unknown>>, {
      data,
      state,
      locale,
    }),
  );

const examples: [string, ExportableBlock, (state: BlockState) => BlockData][] = [
  ...bundled.map((block): [string, ExportableBlock, (state: BlockState) => BlockData] => [
    String(block.metadata?.id),
    block,
    (state) => blockFixtures[state],
  ]),
  [
    'alle-elementer',
    everyElement,
    (state) => (state === 'empty' ? {} : everyElementData) as BlockData,
  ],
];

describe('React export', () => {
  it.each(examples)(
    'writes %s as React that type-checks under strict settings',
    (_, block) => {
      const result = exportReact(block);
      if (!result) throw new Error('not exported');
      expect(typeErrors(result.fileName, result.source)).toEqual([]);
    },
    60_000,
  );

  it.each(examples)(
    'draws %s exactly like the stage in every state and language',
    (_, block, data) => {
      const result = exportReact(block);
      if (!result) throw new Error('not exported');
      const component = load(result.source)[result.componentName];
      for (const state of statesOf(block))
        for (const locale of ['nb', 'en'] as const)
          expect(exported(component, data(state), state, locale)).toBe(
            stage(block, data(state), state, locale),
          );
    },
  );

  it('keeps text from the element out of the code: every text and path is a JSON literal', () => {
    const block = structuredClone(everyElement);
    const texts = block.spec?.texts as Record<string, Record<string, string>>;
    texts.nb = { ...texts.nb, title: "'); alert(1); ('</script>{`${x}`}" };
    const result = exportReact(block);
    if (!result) throw new Error('not exported');
    expect(typeErrors(result.fileName, result.source)).toEqual([]);
    const html = exported(
      load(result.source)[result.componentName],
      everyElementData as BlockData,
      'filled',
      'nb',
    );
    expect(html).toContain('&#x27;); alert(1); (&#x27;&lt;/script&gt;{`${x}`}');
  }, 60_000);

  it('keeps attribute values from the template out of the code, even ones a schema would refuse', () => {
    const block = structuredClone(everyElement);
    const template = block.spec?.template as unknown as {
      root: { gap: string; children: Record<string, unknown>[] };
    };
    template.root.gap = '" onClick={() => globalThis.hacked = 1} x="';
    template.root.children.push(
      { type: 'icon', name: 'constructor' },
      { type: 'heading', level: '3} onClick={() => 1', text: 'Tittel' },
    );
    const result = exportReact(block);
    if (!result) throw new Error('not exported');
    const html = exported(
      load(result.source)[result.componentName],
      everyElementData as BlockData,
      'filled',
      'nb',
    );
    expect(html).toContain('data-gap="&quot; onClick={() =&gt; globalThis.hacked = 1} x=&quot;"');
    expect(html).not.toContain('onclick');
    expect((globalThis as { hacked?: number }).hacked).toBeUndefined();
  });

  it('repeats an each as often as its prop says, like the stage', () => {
    const block: ExportableBlock = {
      metadata: { id: 'rader' },
      spec: {
        tier: 'declarative',
        template: {
          root: {
            type: 'each',
            of: 'sources',
            as: 's',
            max: { prop: 'max' },
            children: [{ type: 'paragraph', text: { bind: 's.title' } }],
          },
        } as BlockTemplate,
      },
    };
    const result = exportReact(block);
    if (!result) throw new Error('not exported');
    expect(typeErrors(result.fileName, result.source)).toEqual([]);
    const component = load(result.source)[result.componentName];
    for (const props of [{ max: 2 }, { max: '1' }, { max: 'mange' }, {}]) {
      const drawn = (type: unknown) =>
        renderToStaticMarkup(
          React.createElement(type as React.ComponentType<Record<string, unknown>>, {
            data: everyElementData,
            props,
            ...(type === Render ? { template: block.spec?.template, texts: {} } : {}),
          }),
        );
      expect(drawn(component)).toBe(drawn(Render));
    }
  }, 60_000);

  it('writes every nested element on its own line, two spaces deeper than its parent', () => {
    const result = exportReact({
      metadata: { id: 'kort' },
      spec: {
        tier: 'declarative',
        template: {
          root: {
            type: 'stack',
            children: [{ type: 'card', children: [{ type: 'heading', level: 2, text: 'Tittel' }] }],
          },
        } as BlockTemplate,
      },
    });
    expect(result?.source).toContain(
      [
        '    <div className="uib-declarative">',
        '      <div className="uib-declarative-stack">',
        '        <Card data-variant={"default"}>',
        '          <Heading level={2} data-size={"xs"}>{textOf("Tittel", scope0, locale)}</Heading>',
        '        </Card>',
        '      </div>',
        '    </div>',
      ].join('\n'),
    );
    expect(result?.source).not.toMatch(/\n\n\n/);
  });

  it('writes a text key that is not a plain name as a JSON string, so it cannot become code', () => {
    const key = 'a": alert(1), "b';
    const block: ExportableBlock = {
      metadata: { id: 'nokkel' },
      spec: {
        tier: 'declarative',
        texts: { nb: { [key]: 'Trygg', 'n.one': 'En' } },
        template: { root: { type: 'paragraph', text: { t: key } } } as BlockTemplate,
      },
    };
    const result = exportReact(block);
    if (!result) throw new Error('not exported');
    expect(result.source).toContain(
      '  nb: {\n    "a\\": alert(1), \\"b": "Trygg",\n    "n.one": "En",\n  },',
    );
    expect(typeErrors(result.fileName, result.source)).toEqual([]);
    const html = renderToStaticMarkup(
      React.createElement(
        load(result.source)[result.componentName] as React.ComponentType<Record<string, unknown>>,
        { data: {} },
      ),
    );
    expect(html).toContain('Trygg');
  }, 60_000);

  it('keeps a text named __proto__ as a text, not a prototype', () => {
    const block: ExportableBlock = {
      metadata: { id: 'proto' },
      spec: {
        tier: 'declarative',
        texts: { nb: JSON.parse('{"__proto__": "Tekst"}') as Record<string, string> },
        template: { root: { type: 'paragraph', text: { t: '__proto__' } } } as BlockTemplate,
      },
    };
    const result = exportReact(block);
    if (!result) throw new Error('not exported');
    const html = renderToStaticMarkup(
      React.createElement(
        load(result.source)[result.componentName] as React.ComponentType<Record<string, unknown>>,
        { data: {} },
      ),
    );
    expect(html).toBe(
      renderToStaticMarkup(
        React.createElement(Render, {
          template: block.spec?.template as BlockTemplate,
          data: {},
          texts: block.spec?.texts as BlockTexts,
          locale: 'nb',
          state: 'filled',
          onEvent: () => undefined,
        }),
      ),
    );
    expect(html).toContain('Tekst');
  });

  it('needs no third-party package at run time', () => {
    const manifest = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(
      Object.keys(manifest.dependencies ?? {}).filter((name) => !name.startsWith('@genai/')),
    ).toEqual([]);
  });

  it('names the component from the element id, never from free text', () => {
    expect(componentNameOf('sporsmal-kort')).toBe('SporsmalKort');
    expect(componentNameOf('2-kolonner')).toBe('Block2Kolonner');
    expect(componentNameOf('a"; alert(1); //')).toBe('AAlert1');
  });

  it('exports only declarative elements', () => {
    expect(
      exportReact({ ...everyElement, spec: { ...everyElement.spec, tier: 'code' } }),
    ).toBeUndefined();
  });

  it('imports the same Aksel icon the stage draws for every icon name', () => {
    for (const [name, component] of Object.entries(templateIconComponents))
      expect((aksel as Record<string, unknown>)[iconExports[name as TemplateIcon]]).toBe(component);
  });
});
