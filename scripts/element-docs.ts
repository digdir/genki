import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { format, resolveConfig } from 'prettier';
import { parse } from 'yaml';
import { blockFixtures } from '@genai/contracts/block-fixtures';
import type { BlockTemplate, TemplateNode } from '@genai/contracts/block-template';
import { templateElements } from '@genai/contracts/block-template';
import type { BlockState } from '@genai/contracts/blocks';
import { blockDefinition, type BlockDefinition } from '@genai/definitions';
import { Render } from '@genai/ui-blocks/declarative';
import {
  builtInEntry,
  builtInExamples,
  builtInTexts,
  builtInVariables,
  readBuiltIns,
  readExporter,
  type ReactSource,
  type BuiltInElement,
} from './element-docs-builtin.js';
import {
  exampleWidths,
  languages,
  pageDir,
  pageName,
  pagePath,
  t,
  type ElementEntry,
  type Language,
} from './element-docs-shared.js';

export { exampleWidths, languages, pageName, pagePath, type ElementEntry, type Language };

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const elementSourceDir = join(repoRoot, 'packages/definitions/src/fixtures/blocks');
export const elementPagesDir = join(repoRoot, 'apps/docs/public/elements');
export const elementIndexPath = join(repoRoot, 'packages/docs-content/src/elements.generated.ts');
const handwrittenPages = 'https://github.com/digdir/genki/tree/main/docs/components';

type Loose = Record<string, unknown>;
const record = (value: unknown): Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Loose) : {};
const entries = (value: unknown): [string, Loose][] =>
  Object.entries(record(value)).map(([key, inner]) => [key, record(inner)]);

export const readElements = (dir = elementSourceDir): BlockDefinition[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .map((file) => blockDefinition.parse(parse(readFileSync(join(dir, file), 'utf8'))));

const escape = (value: unknown) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const code = (value: unknown) => `<code>${escape(value)}</code>`;

const list = (items: unknown[], language: Language) =>
  items.length ? items.map(code).join(' ') : `<span class="none">${t('none', language)}</span>`;

const table = (head: string[], rows: string[][], language: Language) =>
  rows.length
    ? `<table><thead><tr>${head.map((h) => `<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows
        .map((row) => `<tr>${row.join('')}</tr>`)
        .join('')}</tbody></table>`
    : `<p class="none">${t('none', language)}</p>`;

const cell = (value: unknown) =>
  `<td>${value === undefined ? '' : code(typeof value === 'string' ? value : JSON.stringify(value))}</td>`;

const section = (id: string, language: Language, body: string) =>
  `<section data-section="${id}"><h2>${escape(t(id, language))}</h2>${body}</section>`;

const nodesOf = (template: BlockTemplate): TemplateNode[] => {
  const found: TemplateNode[] = [];
  const stack: unknown[] = [template];
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) stack.push(...value);
    else if (typeof value === 'object' && value !== null) {
      if (typeof (value as Loose).type === 'string') found.push(value as TemplateNode);
      stack.push(...Object.values(value));
    }
  }
  return found;
};

const propDefaults = (props: Loose): Record<string, boolean | string | number> => {
  const out: Record<string, boolean | string | number> = {};
  for (const [name, schema] of entries(record(props).properties)) {
    const value = schema.default;
    if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number')
      out[name] = value;
  }
  return out;
};

const drawn = (
  definition: BlockDefinition,
  state: BlockState,
  language: Language,
  variants: Record<string, string>,
) => {
  const spec = definition.spec as unknown as Loose;
  return renderToStaticMarkup(
    createElement(Render, {
      template: spec.template as BlockTemplate,
      data: { ...blockFixtures[state], locale: language },
      texts: spec.texts as never,
      locale: language,
      props: propDefaults(record(spec.props)),
      state,
      onEvent: () => undefined,
      ...{ variants },
    }),
  );
};

const figure = (caption: string, px: number, html: string) =>
  `<figure class="example"><figcaption>${caption}</figcaption><div class="frame" style="width:${px}px">${html}</div></figure>`;

const examplesOf = (definition: BlockDefinition, language: Language) => {
  const spec = definition.spec;
  if (spec.tier !== 'declarative' || !spec.template)
    return `<p class="none">${t('noTemplate', language)}</p>`;
  const states = (spec.states.length ? spec.states : ['filled']) as BlockState[];
  return states
    .map(
      (state) =>
        `<div class="state"><h3>${escape(state)}</h3><div class="widths">${exampleWidths
          .map((width) =>
            figure(
              `${code(state)} ${t('at', language)} ${width.px}px`,
              width.px,
              drawn(definition, state, language, {}),
            ),
          )
          .join('')}</div></div>`,
    )
    .join('');
};

const variantExamplesOf = (definition: BlockDefinition, language: Language) => {
  const template = record(definition.spec.template);
  const declared = entries(template.variants);
  if (definition.spec.tier !== 'declarative' || declared.length === 0) return '';
  const state = (
    definition.spec.states.includes('filled' as never)
      ? 'filled'
      : (definition.spec.states[0] ?? 'filled')
  ) as BlockState;
  const wide = exampleWidths[1];
  const body = declared
    .flatMap(([name, variant]) =>
      ((variant.values as string[] | undefined) ?? []).map(
        (value) =>
          `<div class="state"><h3>${escape(name)}: ${escape(value)}</h3>${figure(
            `${code(`${name}=${value}`)} ${t('at', language)} ${wide.px}px`,
            wide.px,
            drawn(definition, state, language, { [name]: value }),
          )}</div>`,
      ),
    )
    .join('');
  return section('variantExamples', language, body);
};

const propsOf = (spec: Loose, language: Language) => {
  const required = new Set((record(spec.props).required as string[] | undefined) ?? []);
  return table(
    ['prop', 'type', 'default', 'allowed', 'label', 'required'].map((key) => t(key, language)),
    entries(record(spec.props).properties).map(([name, schema]) => [
      `<td>${code(name)}</td>`,
      cell(schema.type),
      cell(schema.default),
      cell(
        schema.enum ??
          (schema.minimum !== undefined || schema.maximum !== undefined
            ? `${schema.minimum ?? ''}..${schema.maximum ?? ''}`
            : undefined),
      ),
      `<td>${escape(schema['x-label'] ?? '')}</td>`,
      `<td>${t(required.has(name) ? 'yes' : 'no', language)}</td>`,
    ]),
    language,
  );
};

const variantsOf = (template: Loose, language: Language) =>
  table(
    ['variant', 'values', 'default', 'changes'].map((key) => t(key, language)),
    entries(template.variants).map(([name, variant]) => [
      `<td>${code(name)}</td>`,
      `<td>${list((variant.values as unknown[]) ?? [], language)}</td>`,
      cell(variant.default),
      cell(variant.apply),
    ]),
    language,
  );

const tokensOf = (template: Loose, language: Language) =>
  table(
    [t('token', language), t('value', language)],
    Object.entries(record(template.tokens)).map(([name, value]) => [
      `<td>${code(name)}</td>`,
      cell(value),
    ]),
    language,
  );

const slotsOf = (template: Loose, language: Language) =>
  table(
    ['slot', 'allows', 'default'].map((key) => t(key, language)),
    entries(template.slots).map(([name, slot]) => [
      `<td>${code(name)}</td>`,
      `<td>${list((slot.allow as unknown[]) ?? [], language)}</td>`,
      cell(slot.default),
    ]),
    language,
  );

const responsiveOf = (template: Loose, language: Language) =>
  table(
    [t('breakpoint', language), t('rule', language)],
    entries(template.responsive).map(([name, rule]) => [`<td>${code(name)}</td>`, cell(rule)]),
    language,
  );

const statesOf = (spec: Loose, template: Loose, language: Language) => {
  const own = record(template.states);
  return table(
    [t('state', language), t('drawnAs', language)],
    ((spec.states as string[] | undefined) ?? []).map((state) => [
      `<td>${code(state)}</td>`,
      `<td>${t(Object.hasOwn(own, state) ? 'ownTemplate' : 'rootTemplate', language)}</td>`,
    ]),
    language,
  );
};

const textsOf = (spec: Loose, language: Language) => {
  const texts = record(spec.texts);
  const keys = [
    ...new Set(Object.values(texts).flatMap((byLanguage) => Object.keys(record(byLanguage)))),
  ].sort();
  const columns = Object.keys(texts).sort();
  return table(
    [t('key', language), ...columns],
    keys.map((key) => [
      `<td>${code(key)}</td>`,
      ...columns.map((column) => `<td>${escape(record(texts[column])[key] ?? '')}</td>`),
    ]),
    language,
  );
};

const pathsRead = (value: unknown): string[] => {
  if (typeof value === 'string') return [];
  if (Array.isArray(value)) return value.flatMap(pathsRead);
  return Object.entries(record(value)).flatMap(([key, inner]) =>
    (key === 'bind' || key === 'source') && typeof inner === 'string' ? [inner] : pathsRead(inner),
  );
};

const eventsOf = (spec: Loose, template: BlockTemplate | undefined, language: Language) => {
  const raised = new Map<string, string[]>();
  for (const node of template ? nodesOf(template) : []) {
    const event = record((node as unknown as Loose).event);
    if (typeof event.name === 'string')
      raised.set(event.name, [...(raised.get(event.name) ?? []), ...pathsRead(event)]);
  }
  const declared = (spec.events as string[] | undefined) ?? [];
  return table(
    ['event', 'declared', 'raisedBy', 'reads'].map((key) => t(key, language)),
    [...new Set([...declared, ...raised.keys()])]
      .sort()
      .map((name) => [
        `<td>${code(name)}</td>`,
        `<td>${t(declared.includes(name) ? 'yes' : 'no', language)}</td>`,
        `<td>${raised.has(name) ? t('button', language) : ''}</td>`,
        `<td>${list([...new Set(raised.get(name) ?? [])], language)}</td>`,
      ]),
    language,
  );
};

const sourceSection = (source: ReactSource | undefined, language: Language) =>
  source
    ? section(
        'source',
        language,
        `<p>${code(source.fileName)} <button type="button" data-copy="${t('copied', language)}">${t('copy', language)}</button></p><pre><code>${escape(source.source)}</code></pre>`,
      )
    : '';

const copyScript = `<script>document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',function(){var c=b.closest('section').querySelector('pre code');navigator.clipboard.writeText(c.textContent).then(function(){var l=b.textContent;b.textContent=b.dataset.copy;setTimeout(function(){b.textContent=l},1500)})})})</script>`;

const kindKey = { declarative: 'kindDeclarative', code: 'kindCode', 'built-in': 'kindBuiltIn' };

export const elementEntry = (definition: BlockDefinition): ElementEntry => {
  const spec = definition.spec;
  const name = definition.metadata.name;
  return {
    id: definition.metadata.id,
    kind: spec.tier === 'code' ? 'code' : 'declarative',
    name: { nb: spec.title.nb ?? name, en: spec.title.en ?? spec.title.nb ?? name },
    summary: {
      nb: spec.summary?.nb ?? '',
      en: spec.summary?.en ?? '',
    },
  };
};

const shell = (
  language: Language,
  title: string,
  otherHref: string,
  body: string,
) => `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="stylesheet" href="${language === 'nb' ? '' : '../'}elements.css">
</head>
<body data-color-scheme="light">
<main class="element-doc">
<p><a href="${otherHref}" hreflang="${language === 'nb' ? 'en' : 'nb'}">${t('otherLanguage', language)}</a></p>
${body}
</main>
</body>
</html>
`;

const summaryLine = (entry: ElementEntry, language: Language) =>
  entry.summary[language] ? `<p>${escape(entry.summary[language])}</p>` : '';

const head = (
  entry: ElementEntry,
  language: Language,
  extra: [string, string][],
) => `<p><a href="index.html">${t('all', language)}</a></p>
<h1>${escape(entry.name[language])}</h1>
${summaryLine(entry, language)}
<dl><dt>${t('id', language)}</dt><dd>${code(entry.id)}</dd><dt>${t('tier', language)}</dt><dd>${t(kindKey[entry.kind], language)}</dd>${extra
  .map(([key, value]) => `<dt>${t(key, language)}</dt><dd>${value}</dd>`)
  .join('')}</dl>`;

export const elementPage = (
  definition: BlockDefinition,
  language: Language,
  source?: ReactSource,
): string => {
  const spec = definition.spec as unknown as Loose;
  const template = definition.spec.template as BlockTemplate | undefined;
  const loose = record(template);
  const entry = elementEntry(definition);
  const body = [
    head(entry, language, [['zones', list(definition.spec.zones, language)]]),
    section('examples', language, examplesOf(definition, language)),
    variantExamplesOf(definition, language),
    section('props', language, propsOf(spec, language)),
    section('variants', language, variantsOf(loose, language)),
    section('tokens', language, tokensOf(loose, language)),
    section('states', language, statesOf(spec, loose, language)),
    section('slots', language, slotsOf(loose, language)),
    section('responsive', language, responsiveOf(loose, language)),
    section('texts', language, textsOf(spec, language)),
    section('events', language, eventsOf(spec, template, language)),
    sourceSection(source, language),
    source ? copyScript : '',
  ].join('');
  const other = language === 'nb' ? `en/${pageName(entry.id)}` : `../${pageName(entry.id)}`;
  return shell(language, entry.name[language], other, body);
};

export const builtInPage = (element: BuiltInElement, language: Language): string => {
  const entry = builtInEntry(element);
  const example = builtInExamples(element.id, language);
  const variables = builtInVariables(element.manifest);
  const texts = builtInTexts(element.manifest);
  const body = [
    head(entry, language, []),
    section(
      'examples',
      language,
      example
        ? `<div class="widths">${example}</div>`
        : `<p class="none">${t('noExample', language)}</p>`,
    ),
    section(
      'lookVariables',
      language,
      table(
        ['lookVariable', 'type', 'default'].map((key) => t(key, language)),
        variables.map((variable) => [
          `<td>${code(variable.name)}</td>`,
          cell(variable.type),
          cell(variable.value),
        ]),
        language,
      ),
    ),
    section(
      'texts',
      language,
      table(
        [t('key', language), 'nb', 'en', t('slotsInText', language)],
        texts.map((text) => [
          `<td>${code(text.key)}</td>`,
          `<td>${escape(text.nb)}</td>`,
          `<td>${escape(text.en)}</td>`,
          `<td>${list([...text.slots], language)}</td>`,
        ]),
        language,
      ),
    ),
  ].join('');
  const other = language === 'nb' ? `en/${pageName(entry.id)}` : `../${pageName(entry.id)}`;
  return shell(language, entry.name[language], other, body);
};

export const elementIndexPage = (entries: ElementEntry[], language: Language): string => {
  const body = `<h1>${t('all', language)}</h1>
<p>${entries.length} ${t('counts', language).replace('{count}', String(templateElements.length))}</p>
<ul>${entries
    .map(
      (entry) =>
        `<li><a href="${escape(pageName(entry.id))}">${escape(entry.name[language])}</a> <span class="none">${t(kindKey[entry.kind], language)}${entry.summary[language] ? `, ${escape(entry.summary[language])}` : ''}</span></li>`,
    )
    .join('')}</ul>
<p><a href="${handwrittenPages}">${t('handwritten', language)}</a></p>`;
  return shell(
    language,
    t('all', language),
    language === 'nb' ? 'en/index.html' : '../index.html',
    body,
  );
};

export const elementIndexModule = (entries: ElementEntry[]): string =>
  `export interface ElementDoc {\n  id: string;\n  kind: 'declarative' | 'code' | 'built-in';\n  name: { nb: string; en: string };\n  summary: { nb: string; en: string };\n}\n\nexport const elementDocs: ElementDoc[] = ${JSON.stringify(entries, null, 2)};\n`;

const require = createRequire(import.meta.url);

const inlineImports = (path: string): string =>
  readFileSync(path, 'utf8').replace(/@import\s+['"](\.[^'"]+)['"];?/g, (_, rel: string) =>
    inlineImports(join(dirname(path), rel)),
  );

const pageCss = `
body{margin:0;font-family:var(--ds-font-family,system-ui,sans-serif);background:var(--ds-color-neutral-background-default,#fff);color:var(--ds-color-neutral-text-default,#111)}
.element-doc{max-width:960px;margin:0 auto;padding:24px 16px}
.element-doc table{border-collapse:collapse;width:100%;margin:8px 0}
.element-doc th,.element-doc td{border:1px solid #c9c9cc;padding:4px 8px;text-align:left;vertical-align:top;font-size:.875rem}
.element-doc code{font-size:.8125rem}
.element-doc .none{color:#5b5b60}
.element-doc .widths{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start}
.element-doc .example{margin:0}
.element-doc .example figcaption{font-size:.8125rem;margin-bottom:4px}
.element-doc .frame{max-width:100%;border:1px dashed #8a8a90;padding:8px;box-sizing:border-box;overflow:auto}
`;

export const elementCss = (): string =>
  [
    inlineImports(require.resolve('@digdir/designsystemet-css')),
    inlineImports(join(repoRoot, 'node_modules/@digdir/designsystemet-theme/brand/digdir.css')),
    inlineImports(join(repoRoot, 'packages/ui-blocks/src/ui-blocks.css')),
    pageCss,
  ].join('\n');

export const allEntries = async (
  definitions = readElements(),
): Promise<{ entries: ElementEntry[]; builtIns: BuiltInElement[] }> => {
  const builtIns = await readBuiltIns();
  return {
    entries: [...definitions.map(elementEntry), ...builtIns.map(builtInEntry)],
    builtIns,
  };
};

export const generateElementDocs = async (
  definitions = readElements(),
): Promise<Map<string, string>> => {
  const { entries: all, builtIns } = await allEntries(definitions);
  const exporter = await readExporter();
  const sources = new Map<string, ReactSource | undefined>();
  for (const definition of definitions)
    sources.set(definition.metadata.id, await exporter?.(definition));
  const files = new Map<string, string>();
  files.set(join(elementPagesDir, 'elements.css'), elementCss());
  for (const language of languages) {
    const dir = join(elementPagesDir, pageDir(language));
    files.set(join(dir, 'index.html'), elementIndexPage(all, language));
    for (const definition of definitions)
      files.set(
        join(dir, pageName(definition.metadata.id)),
        elementPage(definition, language, sources.get(definition.metadata.id)),
      );
    for (const element of builtIns)
      files.set(join(dir, pageName(element.id)), builtInPage(element, language));
  }
  files.set(
    elementIndexPath,
    await format(elementIndexModule(all), {
      ...(await resolveConfig(elementIndexPath)),
      filepath: elementIndexPath,
    }),
  );
  return files;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.TZ = 'Europe/Oslo';
  const files = await generateElementDocs();
  rmSync(elementPagesDir, { recursive: true, force: true });
  for (const [path, text] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  console.log(`${files.size} files`);
}
