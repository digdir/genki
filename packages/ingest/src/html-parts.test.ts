import { describe, expect, it } from 'vitest';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import {
  codePointSlice,
  conversionText,
  type ConversionPart,
  type ConversionUnit,
} from '@genai/port-knowledge';
import { HtmlTooDeep, htmlParts } from './html-parts.js';
import { htmlToPage } from './html.js';
import { partsSectionChunks } from './parts-section.js';
import { textLayerParts } from './text-layer-parts.js';

type Node = DefaultTreeAdapterMap['childNode'] | DefaultTreeAdapterMap['document'];
type Element = DefaultTreeAdapterMap['element'];

const partsOf = (units: ConversionUnit[]) => units.flatMap((unit) => unit.parts);
const bodyOf = (units: ConversionUnit[]) => partsOf(units).filter((p) => p.layer === 'body');
const byText = (units: ConversionUnit[], text: string) => {
  const found = partsOf(units).find((p) => p.text === text);
  if (!found) throw new Error(`no part with the text ${text}`);
  return found;
};

const isElement = (node: Node): node is Element => 'tagName' in node;
const childElements = (node: Node) =>
  ('childNodes' in node ? node.childNodes : []).filter(isElement);
const elements = function* (node: Node): Generator<Element> {
  for (const child of childElements(node)) {
    yield child;
    yield* elements(child);
  }
};
const textOf = (node: Node): string =>
  'value' in node && node.nodeName === '#text'
    ? node.value
    : ('childNodes' in node ? node.childNodes : []).map((c) => textOf(c as Node)).join('');

/** One CSS identifier, unescaped as CSS reads it: `\` and a character, or `\` and hex digits. */
const unescape = (text: string) =>
  text.replace(/\\([0-9a-fA-F]{1,6} ?|[^0-9a-fA-F])/g, (_, escaped: string) =>
    /^[0-9a-fA-F]/.test(escaped)
      ? String.fromCodePoint(Number.parseInt(escaped.trim(), 16))
      : escaped,
  );

/** Splits a selector at its unescaped ` > `. */
const steps = (selector: string) => {
  const out: string[] = [];
  let step = '';
  for (let i = 0; i < selector.length; i++) {
    if (selector[i] === '\\') {
      step += selector.slice(i, i + 2);
      i += 1;
    } else if (selector.startsWith(' > ', i)) {
      out.push(step);
      step = '';
      i += 2;
    } else step += selector[i];
  }
  return [...out, step];
};

/**
 * `document.querySelectorAll` for the selectors html-parts writes: an `#id` or a tag first, then
 * `tag:nth-of-type(n)` children, joined by ` > `.
 */
const selectAll = (document: Node, selector: string): Element[] => {
  const [first = '', ...rest] = steps(selector);
  let found: Element[] = first.startsWith('#')
    ? [...elements(document)].filter(
        (e) => e.attrs.find((a) => a.name === 'id')?.value === unescape(first.slice(1)),
      )
    : [...elements(document)].filter((e) => e.tagName === first);
  for (const step of rest) {
    const m = /^([a-z][a-z0-9]*)(?::nth-of-type\((\d+)\))?$/.exec(step);
    if (!m) throw new Error(`a step html-parts does not write: ${step}`);
    const [, tag, nth] = m;
    found = found.flatMap((parent) => {
      const same = childElements(parent).filter((c) => c.tagName === tag);
      const chosen = nth ? same[Number(nth) - 1] : same.length === 1 ? same[0] : undefined;
      return chosen ? [chosen] : [];
    });
  }
  return found;
};

const words = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).sort();

describe('html-parts', () => {
  it("an HTML heading's level comes from its tag, or from role=heading and aria-level", () => {
    const units = htmlParts(`<main>
      <h2>Tag heading</h2><p>One.</p>
      <div role="heading" aria-level="4">Aria heading</div><p>Two.</p>
      <span role="heading">Aria with no level</span><p>Three.</p>
    </main>`);
    const headings = bodyOf(units).filter((p) => p.kind === 'section_header');
    expect(headings.map((h) => [h.text, h.level])).toEqual([
      ['Tag heading', 2],
      ['Aria heading', 4],
      // ARIA's default level for role=heading.
      ['Aria with no level', 2],
    ]);
    expect(byText(units, 'Two.').headingPath).toEqual(['Tag heading', 'Aria heading']);
  });

  it('a class-only heading such as p.oj-ti-art is a text part, not a heading', () => {
    const units = htmlParts(`<body><div class="eli-subdivision" id="art_26">
      <p class="oj-ti-art">Article 26</p><p class="oj-normal">Obligations of deployers.</p>
    </div></body>`);
    const article = byText(units, 'Article 26');
    expect([article.kind, article.level]).toEqual(['text', null]);
    expect(bodyOf(units).some((p) => p.kind === 'section_header')).toBe(false);
  });

  it('what the extractor drops is furniture and never chunked', () => {
    const units = htmlParts(`<body>
      <header><a href="/">Site name</a></header>
      <nav><ul><li>Menu item</li></ul></nav>
      <main>
        <nav aria-label="breadcrumb"><a href="/">Home</a></nav>
        <h1>The page</h1><p>Body text.</p>
        <div class="cookie-notice"><p>We use cookies.</p></div>
        <div class="share">Share this</div>
      </main>
      <footer><p>Footer text</p></footer>
    </body>`);
    const furniture = partsOf(units).filter((p) => p.layer === 'furniture');
    expect(furniture.map((p) => p.text)).toEqual([
      'Site name',
      'Menu item',
      'Home',
      'We use cookies.',
      'Share this',
      'Footer text',
    ]);
    for (const part of furniture) {
      expect([part.start, part.end]).toEqual([null, null]);
      expect(part.regions.every((r) => r.start === null && r.end === null)).toBe(true);
    }
    expect(conversionText(partsOf(units))).toBe('The page\n\nBody text.');
    const chunked = partsSectionChunks(units, { splitMaxLength: 4000 })
      .map((c) => c.text)
      .join('\n');
    for (const part of furniture) expect(chunked).not.toContain(part.text);
  });

  it('an HTML table is one table part, with html built from its cells with colspan and rowspan', () => {
    const units = htmlParts(`<main><table>
      <thead><tr><th>Name</th><th colspan="2">Period</th></tr></thead>
      <tbody>
        <tr><td rowspan="2">Lånekassen</td><td>2024</td><td>2025</td></tr>
        <tr><td>12</td><td>14</td></tr>
      </tbody>
    </table></main>`);
    const tables = partsOf(units).filter((p) => p.kind === 'table');
    expect(tables).toHaveLength(1);
    expect(tables[0]?.html).toBe(
      '<table><tr><th>Name</th><th colspan="2">Period</th></tr>' +
        '<tr><td rowspan="2">Lånekassen</td><td>2024</td><td>2025</td></tr>' +
        '<tr><td>12</td><td>14</td></tr></table>',
    );
    expect(tables[0]?.text).toBe(
      [
        '| Name | Period |  |',
        '| --- | --- | --- |',
        '| Lånekassen | 2024 | 2025 |',
        '|  | 12 | 14 |',
      ].join('\n'),
    );
  });

  it("a table's html holds only table, tr, th and td, with every cell's text escaped", () => {
    const units = htmlParts(`<main><table class="x" style="color:red">
      <tr><th scope="col" onclick="go()">A &lt;b&gt; &amp; "c"</th><th>B</th></tr>
      <tr><td><a href="https://example.org" class="link">link</a><img src="x.png"></td>
          <td><strong>bold</strong><script>alert(1)</script></td></tr>
    </table></main>`);
    const table = partsOf(units).find((p) => p.kind === 'table');
    expect(table?.html).toBe(
      '<table><tr><th>A &lt;b&gt; &amp; &quot;c&quot;</th><th>B</th></tr>' +
        '<tr><td>link</td><td>bold</td></tr></table>',
    );
    const tags = [...(table?.html ?? '').matchAll(/<\/?([a-z]+)/g)].map((m) => m[1]);
    expect(new Set(tags)).toEqual(new Set(['table', 'tr', 'th', 'td']));
  });

  it('html-parts reads a malformed table the way a browser does', () => {
    // A browser closes the open cells and rows, puts the rows in an implied tbody, and moves the
    // paragraph inside the table out before it.
    const html = '<main><table><p>Before the table</p><tr><td>a<td>b<tr><td>c<td>d</table></main>';
    const units = htmlParts(html);
    const parts = bodyOf(units);
    expect(parts.map((p) => p.kind)).toEqual(['text', 'table']);
    expect(parts[0]?.text).toBe('Before the table');
    expect(parts[1]?.html).toBe(
      '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>',
    );
    const document = parse(html);
    for (const part of parts) {
      const selector = part.regions[0]?.locator?.value ?? '';
      const found = selectAll(document, selector);
      expect(found).toHaveLength(1);
      expect(textOf(found[0] as Element).replace(/\s+/g, '')).toContain(
        part.kind === 'table' ? 'abcd' : 'Beforethetable',
      );
    }
  });

  it("an HTML file's unit is a section, split past 4000 characters", () => {
    const long = (n: number) => `Long ${'x'.repeat(1490)} ${n}.`;
    const units = htmlParts(`<main>
      <h1>Title</h1><p>Intro.</p>
      <h2>First</h2><p>One.</p><h3>Deeper</h3><p>Still first.</p>
      <h2>Second</h2><p>${long(1)}</p><p>${long(2)}</p><p>${long(3)}</p>
    </main>`);
    expect(units.map((u) => [u.kind, u.label, u.parts.map((p) => p.text.slice(0, 12))])).toEqual([
      ['section', 'Title', ['Title', 'Intro.']],
      ['section', 'First', ['First', 'One.', 'Deeper', 'Still first.']],
      ['section', 'Second', ['Second', long(1).slice(0, 12), long(2).slice(0, 12)]],
      ['section', 'Second', [long(3).slice(0, 12)]],
    ]);
    expect(units.map((u) => u.unit)).toEqual([1, 2, 3, 4]);
    // Every unit's span covers its parts' text, and offsets count code points over NFC text.
    const text = conversionText(partsOf(units));
    for (const unit of units) {
      expect(unit.unitTo).toBe(unit.unit);
      for (const part of unit.parts) {
        expect(codePointSlice(text, part.start ?? -1, part.end ?? -1)).toBe(part.text);
        expect(part.regions).toHaveLength(1);
        expect(part.regions[0]?.unit).toBe(unit.unit);
      }
    }
  });

  it("a part's locator is a CssSelector from the nearest id, and it selects the part's element", () => {
    const html = `<html><body><main id="main-content">
      <div class="eli-subdivision" id="art_26">
        <p class="oj-ti-art">Article 26</p>
        <p>Deployers shall take measures.</p>
        <ul><li>First point</li><li>Second point</li></ul>
      </div>
      <section><h2>No id here</h2><p>Plain paragraph.</p></section>
    </main></body></html>`;
    const units = htmlParts(html);
    const locator = (text: string) => byText(units, text).regions[0]?.locator;
    expect(locator('Deployers shall take measures.')).toEqual({
      type: 'CssSelector',
      value: '#art_26 > p:nth-of-type(2)',
    });
    expect(locator('Second point')?.value).toBe('#art_26 > ul:nth-of-type(1) > li:nth-of-type(2)');
    expect(locator('Plain paragraph.')?.value).toBe(
      '#main-content > section:nth-of-type(1) > p:nth-of-type(1)',
    );
    const document = parse(html);
    for (const part of partsOf(units)) {
      const found = selectAll(document, part.regions[0]?.locator?.value ?? '');
      expect(found).toHaveLength(1);
      expect(textOf(found[0] as Element).replace(/\s+/g, ' ')).toContain(part.text);
    }
  });

  it('an id in a CssSelector is escaped, so a hostile id selects only its element', () => {
    const hostile = 'x"] , * #y > p';
    const html = `<body><main>
      <div id='${hostile}'><p>Inside the hostile id.</p></div>
      <div id="y"><p>Another.</p></div>
      <div id="2col"><p>Starts with a digit.</p></div>
      <div id="twice"><p>First of two.</p></div><div id="twice"><p>Second of two.</p></div>
    </main></body>`;
    const units = htmlParts(html);
    const value = (text: string) => byText(units, text).regions[0]?.locator?.value ?? '';
    expect(value('Inside the hostile id.')).toBe(
      '#x\\"\\]\\ \\,\\ \\*\\ \\#y\\ \\>\\ p > p:nth-of-type(1)',
    );
    expect(value('Starts with a digit.')).toBe('#\\32 col > p:nth-of-type(1)');
    // An id the page uses twice names neither element: the selector starts higher up.
    expect(value('Second of two.')).toBe(
      'body > main:nth-of-type(1) > div:nth-of-type(5) > p:nth-of-type(1)',
    );
    const document = parse(html);
    for (const part of bodyOf(units)) {
      const found = selectAll(document, part.regions[0]?.locator?.value ?? '');
      expect(found).toHaveLength(1);
      expect(textOf(found[0] as Element)).toContain(part.text);
    }
  });

  it('html-parts and htmlToPage agree on what is body', () => {
    const pages = [
      `<!doctype html><html><head><title>T</title><style>.a{}</style></head><body>
        <a class="skip-link" href="#main">Hopp til hovedinnhold</a>
        <header><nav><a href="/">Forside</a></nav></header>
        <main id="main"><h1>Overskrift</h1><p>Første <em>avsnitt</em> med&nbsp;tekst.</p>
        <ul><li>Punkt én</li><li>Punkt to <ul><li>Underpunkt</li></ul></li></ul>
        <figure><img src="a.png" alt="Bilde"><figcaption>Figurtekst her</figcaption></figure>
        <pre>kode  linje 1
kode linje 2</pre>
        <table><tr><th>Kolonne</th><th>Verdi</th></tr><tr><td>A</td><td>1</td></tr></table>
        <blockquote>Sitat fra noen</blockquote><dl><dt>Term</dt><dd>Forklaring</dd></dl>
        <div>Løs tekst i en div <p>og et avsnitt</p> etter avsnittet</div>
        <script>var hidden = 'skript';</script><noscript>Ingen skript</noscript>
        <div hidden>Skjult tekst</div><aside>Relatert</aside>
        </main><footer>Bunntekst</footer></body></html>`,
      `<body><article><h2>Uten main</h2><p>Artikkeltekst.</p><form><label>Søk</label></form></article></body>`,
      `<body><div role="main"><p>Rolle main.</p><div role="navigation">Navigasjon</div></div></body>`,
      `<body><p>Bare body.</p><header>Toppen</header><p>Mer tekst</p></body>`,
    ];
    for (const html of pages)
      expect(words(conversionText(partsOf(htmlParts(html))))).toEqual(
        words(htmlToPage(html).markdown),
      );
  });

  it("HTML parts have the same fields as a PDF's", () => {
    const pdf = textLayerParts(['A page of text.']);
    const units = htmlParts(
      '<main><h2>H</h2><p>P</p><table><tr><td>a</td><td>b</td></tr></table></main>',
    );
    const pdfPart = pdf[0]?.parts[0] as ConversionPart;
    const unitKeys = Object.keys(pdf[0] as ConversionUnit).sort();
    for (const unit of units) {
      expect(Object.keys(unit).sort()).toEqual(unitKeys);
      for (const part of unit.parts) {
        const keys = Object.keys(part).filter((k) => !(k === 'html' && part.kind === 'table'));
        expect(keys.sort()).toEqual(Object.keys(pdfPart).sort());
        for (const region of part.regions)
          expect(Object.keys(region).sort()).toEqual(['end', 'locator', 'start', 'unit']);
      }
    }
  });

  it('hidden rows and cells are left out of a body table part, as htmlToPage leaves them out', () => {
    const html = `<main><table>
      <tr><th>Navn</th><th>Verdi</th></tr>
      <tr hidden><td>Skjult rad</td><td>1</td></tr>
      <tr><td aria-hidden="true">Skjult celle</td><td>Synlig</td></tr>
      <tbody hidden><tr><td>Skjult del</td><td>2</td></tr></tbody>
    </table></main>`;
    const table = bodyOf(htmlParts(html)).find((p) => p.kind === 'table');
    expect(table?.text).toContain('Synlig');
    expect(`${table?.text} ${table?.html}`).not.toMatch(/Skjult/);
    expect(htmlToPage(html).markdown).not.toMatch(/Skjult/);
  });

  it("a tag name in a part's selector is escaped, so Word's o:p gives a valid selector", () => {
    const units = htmlParts('<main><o:p><p>Inside an Office element.</p></o:p></main>');
    expect(byText(units, 'Inside an Office element.').regions[0]?.locator?.value).toBe(
      'body > main:nth-of-type(1) > o\\:p:nth-of-type(1) > p:nth-of-type(1)',
    );
  });

  it('list items, captions and preformatted text are list_item, caption and code parts', () => {
    const units = htmlParts(`<main><ul><li>Et punkt</li></ul>
      <figure><img src="a.png" alt=""><figcaption>En figurtekst</figcaption></figure>
      <table><caption>En tabelltekst</caption><tr><td>a</td><td>b</td></tr></table>
      <pre>  const x = 1;
  return x;</pre></main>`);
    expect(
      bodyOf(units)
        .filter((p) => p.kind !== 'table')
        .map((p) => [p.kind, p.text]),
    ).toEqual([
      ['list_item', 'Et punkt'],
      ['caption', 'En figurtekst'],
      ['caption', 'En tabelltekst'],
      ['code', '  const x = 1;\n  return x;'],
    ]);
  });

  it('offsets count code points over NFC text, astral characters too', () => {
    // "e" and a combining acute accent is one character in NFC; the emoji is one code point.
    const units = htmlParts('<main><p>Kafe\u0301 \u{1F600}</p><p>Neste</p></main>');
    const [first, second] = bodyOf(units);
    expect(first?.text).toBe('Kafé \u{1F600}');
    expect([first?.start, first?.end]).toEqual([0, 6]);
    expect([second?.start, second?.end]).toEqual([8, 13]);
    expect(first?.regions[0]).toMatchObject({ start: 0, end: 6 });
  });

  it('a page nested deeper than a browser builds is refused, not walked', () => {
    const deep = (n: number) =>
      `<main>${'<div>'.repeat(n)}<p>Dyp tekst.</p>${'</div>'.repeat(n)}</main>`;
    expect(() => htmlParts(deep(5000))).toThrow(HtmlTooDeep);
    expect(bodyOf(htmlParts(deep(400))).map((p) => p.text)).toEqual(['Dyp tekst.']);
  });

  it('reads an XHTML file with self-closed elements as an XML parser does', () => {
    const units = htmlParts(`<?xml version="1.0" encoding="UTF-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><body>
      <div id="rct_1"><a id="anchor"/><p>Recital one.</p></div><p>After the recital.</p>
      </body></html>`);
    expect(byText(units, 'Recital one.').regions[0]?.locator?.value).toBe(
      '#rct_1 > p:nth-of-type(1)',
    );
    expect(byText(units, 'After the recital.').regions[0]?.locator?.value).toBe(
      'body > p:nth-of-type(1)',
    );
  });
});
