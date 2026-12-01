import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allEntries,
  builtInPage,
  elementEntry,
  elementIndexPath,
  elementPage,
  elementPagesDir,
  exampleWidths,
  generateElementDocs,
  languages,
  pagePath,
  readElements,
  type Language,
} from './element-docs.js';
import {
  builtInExamples,
  builtInEntry,
  readBuiltIns,
  readExporter,
  type LookManifest,
} from './element-docs-builtin.js';

const definitions = readElements();
const { entries } = await allEntries(definitions);
const builtIns = await readBuiltIns();
const exporter = await readExporter();
const pageOf = (id: string, language: Language) => join(elementPagesDir, pagePath(id, language));
const sections = [
  'examples',
  'props',
  'variants',
  'tokens',
  'states',
  'slots',
  'responsive',
  'texts',
  'events',
];

describe('the design element docs', () => {
  it('has elements to document', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries.flatMap((entry) => languages.map((language) => [entry.id, language] as const)))(
    'has a generated page for %s in %s',
    (id, language) => {
      expect(existsSync(pageOf(id, language))).toBe(true);
    },
  );

  it.each(languages)('lists every element in the %s index page and the docs index', (language) => {
    const module = readFileSync(elementIndexPath, 'utf8');
    const index = readFileSync(
      join(elementPagesDir, language === 'nb' ? '' : `${language}/`, 'index.html'),
      'utf8',
    );
    const missing = entries
      .map((entry) => entry.id)
      .filter((id) => !module.includes(`id: '${id}'`) || !index.includes(`href="${id}.html"`));
    expect(missing).toEqual([]);
  });

  it('keeps every committed page equal to what the specs generate', async () => {
    const stale = [...(await generateElementDocs())]
      .filter(([path]) => !path.endsWith('.css'))
      .filter(([path, text]) => !existsSync(path) || readFileSync(path, 'utf8') !== text)
      .map(([path]) => path);
    expect(stale).toEqual([]);
  });

  it.each(
    definitions.flatMap((definition) =>
      languages.map((language) => [definition.metadata.id, language, definition] as const),
    ),
  )(
    'draws %s in %s per declared state and width, with every section',
    (_id, language, definition) => {
      const page = elementPage(definition, language);
      expect(page).toContain(`<html lang="${language}">`);
      for (const section of sections) expect(page).toContain(`data-section="${section}"`);
      if (definition.spec.tier !== 'declarative') return;
      const states = definition.spec.states.length ? definition.spec.states : ['filled'];
      for (const width of exampleWidths) expect(page).toContain(`${width.px}px`);
      expect((page.match(/class="example"/g) ?? []).length).toBeGreaterThanOrEqual(
        states.length * exampleWidths.length,
      );
    },
  );

  it.each(definitions.map((definition) => [definition.metadata.id, definition] as const))(
    'draws each declared variant value of %s as its own example',
    (_id, definition) => {
      const variants =
        (
          definition.spec.template as {
            variants?: Record<
              string,
              { values: string[]; default: string; apply?: Record<string, unknown> }
            >;
          }
        )?.variants ?? {};
      const page = elementPage(definition, 'en');
      const frameOf = (pair: string) =>
        new RegExp(
          `<code>${pair}</code>[^<]*</figcaption><div class="frame"[^>]*>(.*?)</div></figure>`,
        ).exec(page)?.[1];
      for (const [name, variant] of Object.entries(variants))
        for (const value of variant.values) {
          const own = frameOf(`${name}=${value}`);
          expect(own).toBeDefined();
          if (value !== variant.default && Object.keys(variant.apply?.[value] ?? {}).length > 0)
            expect(own).not.toBe(frameOf(`${name}=${variant.default}`));
        }
    },
  );

  it.each(
    builtIns.flatMap((element) =>
      languages.map((language) => [element.id, element, language] as const),
    ),
  )('documents every look variable and text of built-in %s in %s', (_id, element, language) => {
    const page = builtInPage(element, language);
    const missing = [
      ...Object.keys(element.manifest.variables),
      ...Object.keys(element.manifest.texts),
    ].filter((name) => !page.includes(`<code>${name}</code>`));
    expect(missing).toEqual([]);
  });

  it.each(
    definitions.flatMap((definition) =>
      languages.map((language) => [definition.metadata.id, language, definition] as const),
    ),
  )(
    'shows the exported React source of %s in %s when the exporter exists',
    (_id, language, definition) => {
      if (!exporter || definition.spec.tier !== 'declarative') return;
      const source = exporter(definition);
      expect(source).toBeDefined();
      const page = elementPage(definition, language, source);
      expect(page).toContain('data-section="source"');
      expect(page).toContain('data-copy=');
      expect(page).toContain(source?.fileName ?? '');
      expect(page).not.toContain('<script>alert');
    },
  );

  it('shows the source section only when there is a source', () => {
    const [first] = definitions;
    if (!first) throw new Error('no elements');
    expect(elementPage(first, 'nb')).not.toContain('data-section="source"');
    const page = elementPage(first, 'nb', { fileName: 'A.tsx', source: '<b>x</b> & y' });
    expect(page).toContain('&lt;b&gt;x&lt;/b&gt; &amp; y');
    expect(page).not.toContain('<b>x</b>');
  });

  it('gives the two languages different headings', () => {
    const [first] = definitions;
    if (!first) throw new Error('no elements');
    const nb = elementPage(first, 'nb');
    const en = elementPage(first, 'en');
    expect(nb).toContain('<h2>Egenskaper</h2>');
    expect(en).toContain('<h2>Props</h2>');
  });

  it('escapes element text in the page', () => {
    const [first] = definitions;
    if (!first) throw new Error('no elements');
    const hostile = structuredClone(first);
    hostile.spec.title = { nb: '<img src=x onerror=alert(1)>' };
    expect(elementPage(hostile, 'nb')).not.toContain('<img src=x');
    expect(elementEntry(hostile).name.nb).toContain('<img');
  });
});

describe('built-in pages and optional modules', () => {
  afterEach(() => vi.useRealTimers());

  const manifest: LookManifest = {
    variables: { accent: { type: 'color', default: '#0a0' } },
    texts: { 'threads.title': ['heading'] },
  };

  it.each(languages)(
    'documents every variable and text of an inline manifest in %s',
    (language) => {
      const page = builtInPage({ id: 'threads', manifest }, language);
      expect(page).toContain('<code>accent</code>');
      expect(page).toContain('<code>threads.title</code>');
    },
  );

  it('names every built-in element in both languages, never by its id', () => {
    for (const element of builtIns) {
      const { name } = builtInEntry(element);
      expect(name.nb, element.id).not.toBe(element.id);
      expect(name.en, element.id).not.toBe(element.id);
    }
  });

  it.each(languages)('renders the threads example the same on any day in %s', (language) => {
    const on = (date: string) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(date));
      return builtInExamples('threads', language);
    };
    const first = on('2026-11-29T10:00:00Z');
    expect(first).toContain('Klarspråk i offentlig sektor');
    expect(on('2027-06-15T10:00:00Z')).toBe(first);
  });

  it.each([
    ['readBuiltIns', () => readBuiltIns(() => Promise.reject(new SyntaxError('boom')))],
    ['readExporter', () => readExporter(() => Promise.reject(new SyntaxError('boom')))],
  ])('%s rethrows a loader error that is not a missing module', async (_name, read) => {
    await expect(read()).rejects.toThrow('boom');
  });

  it('treats a missing module as absent', async () => {
    const missing = (specifier: string) =>
      Promise.reject(
        Object.assign(new Error(`Cannot find package '${specifier}'`), {
          code: 'ERR_MODULE_NOT_FOUND',
        }),
      );
    expect(await readBuiltIns(missing)).toEqual([]);
    expect(await readExporter(missing)).toBeUndefined();
  });

  it('rethrows a missing module that the loaded module itself imports', async () => {
    const inner = () =>
      Promise.reject(
        Object.assign(new Error("Cannot find package 'left-pad'"), {
          code: 'ERR_MODULE_NOT_FOUND',
        }),
      );
    await expect(readExporter(inner)).rejects.toThrow('left-pad');
  });
});
