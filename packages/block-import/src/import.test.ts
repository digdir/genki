import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newEditionProblems, validateDefinition, type PluginSchemas } from '@genai/definitions';
import { importDesign, ImportRefused, importLimits } from './index.js';

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

const options = { tenant: '991825827', id: 'kildekort', title: 'Kildekort' };

const noPlugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map(),
};

const overDrawn = Array.from(
  { length: 7 },
  () =>
    `<div data-genki-each="sources" data-genki-max="50">${'<p>{{ sources.title }}</p>'.repeat(5)}</div>`,
).join('');

const codes = (result: ReturnType<typeof importDesign>) => result.report.map((n) => n.code);

const json = (value: unknown) => JSON.stringify(value);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('importDesign', () => {
  it('turns headings, paragraphs, lists, links, tables and details into a declarative template', () => {
    const result = importDesign(fixture('sources-card.html'), options);
    const template = json(result.definition.spec.template);

    expect(result.tier).toBe('declarative');
    expect(result.files).toEqual({});
    for (const type of ['card', 'heading', 'paragraph', 'list', 'link', 'keyValue', 'details'])
      expect(template).toContain(`"type":"${type}"`);
    expect(template).toContain('"type":"divider"');
    expect(template).toContain('"type":"alert","color":"warning"');
    expect(template).toContain('"href":{"bind":"props.link"}');
    expect(result.definition.spec.props?.properties.link?.default).toBe(
      'https://www.digdir.no/om-oss',
    );
    expect(result.definition.spec.events).toEqual(['ask']);
  });

  it('keeps every visible text as a bokmål text key', () => {
    const result = importDesign(fixture('sources-card.html'), options);
    const texts = Object.values(result.definition.spec.texts?.nb ?? {});

    for (const text of [
      'Kilder til svaret',
      'Svaret bygger på disse dokumentene.',
      'Om kildene',
      'Les mer om Digdir',
      'Sjekk alltid kildene.',
      'Hva betyr dette?',
    ])
      expect(texts).toContain(text);
    expect(result.definition.spec.texts).not.toHaveProperty('en');
    expect(codes(result)).toContain('englishLeftOut');
  });

  it('binds data-genki-bind and {{path}} to fields in the field list', () => {
    const result = importDesign(fixture('sources-card.html'), options);
    const template = json(result.definition.spec.template);

    expect(template).toContain('"type":"each","of":"sources","as":"item"');
    expect(template).toContain('{"bind":"item.title"}');
    expect(template).toContain('{"bind":"item.publisher"}');
    expect(template).toContain('{"bind":"service.name"}');
  });

  it('keeps a {{path}} outside the field list as text and says so', () => {
    const result = importDesign('<p>Hei {{ person.fodselsnummer }}</p>', options);

    expect(result.tier).toBe('declarative');
    expect(Object.values(result.definition.spec.texts?.nb ?? {})).toContain(
      'Hei {{ person.fodselsnummer }}',
    );
    expect(result.report).toContainEqual(
      expect.objectContaining({ kind: 'data', code: 'bindOutsideFields' }),
    );
  });

  it('keeps a binding to a whole list as text', () => {
    const result = importDesign('<p>Kilder: {{ sources }}</p>', options);

    expect(JSON.stringify(result.definition.spec.texts)).toContain('{{ sources }}');
    expect(result.report).toContainEqual(
      expect.objectContaining({ kind: 'data', code: 'bindOutsideFields' }),
    );
  });

  it('refuses svg, canvas, forms and media as needing code, naming the element', () => {
    const designs = {
      svg: `<p>Graf</p><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`,
      canvas: '<p>Graf</p><canvas></canvas>',
      form: '<form><input name="q"></form>',
      img: '<img src="data:image/png;base64,AA==" alt="Logo">',
      video: '<video></video>',
    };
    for (const [element, html] of Object.entries(designs))
      expect(() => importDesign(html, options), element).toThrow(
        expect.objectContaining({ code: 'codeElement', values: { element } }),
      );
  });

  it('refuses scripts as needing code, also when the script is all the design has', () => {
    for (const html of [
      '<p>Teller</p><script>let n = 0;</script>',
      '<html><head><script>document.body.textContent = "Hei";</script></head><body></body></html>',
      '<script src="app.js"></script><div id="root"></div>',
    ])
      expect(() => importDesign(html, options), html).toThrow(
        expect.objectContaining({ code: 'codeScript' }),
      );
  });

  it('refuses animations in a style sheet or a style attribute as needing code', () => {
    for (const html of [
      '<style>.a { transition: all 1s; }</style><p>Fade</p>',
      '<p style="animation: spin 1s infinite">Snurr</p>',
    ])
      expect(() => importDesign(html, options), html).toThrow(
        expect.objectContaining({ code: 'codeAnimation' }),
      );
  });

  it('refuses a design whose elements draw nothing as empty, not as needing code', () => {
    expect(() => importDesign('<div></div><span></span>', options)).toThrow(
      expect.objectContaining({ code: 'empty' }),
    );
  });

  it('refuses a design with a text over 1000 characters as too much text, not as needing code', () => {
    expect(() => importDesign(`<p>${'Lang tekst. '.repeat(100)}</p>`, options)).toThrow(
      expect.objectContaining({ code: 'tooMuchText' }),
    );
  });

  it('notes that inline styles are dropped', () => {
    const result = importDesign('<p style="font-weight: bold">Hei</p>', options);

    expect(codes(result)).toContain('droppedStyle');
  });

  it('keeps a small icon inside a button or heading in a declarative template', () => {
    const result = importDesign(
      '<h2><svg viewBox="0 0 4 4"><path d="M0 0h4"/></svg>Kilder</h2>',
      options,
    );

    expect(result.tier).toBe('declarative');
    expect(codes(result)).toContain('droppedElement');
  });

  it('removes external scripts, stylesheets, fonts and inline handlers and says so', () => {
    const card = importDesign(fixture('sources-card.html'), options);

    expect(codes(card)).toEqual(
      expect.arrayContaining(['droppedScript', 'droppedStylesheet', 'droppedHandler', 'colours']),
    );
    expect(json(card.definition)).not.toContain('onclick');
  });

  it('drops javascript: and non-https links', () => {
    const declarative = importDesign(
      '<a href="javascript:alert(1)">A</a><a href="http://example.com">B</a><a href="https://example.com">C</a>',
      options,
    );

    expect(json(declarative.definition.spec.template)).not.toContain('javascript');
    expect(json(declarative.definition.spec)).not.toContain('http://');
    expect(declarative.definition.spec.props?.properties).toEqual({
      link: expect.objectContaining({ format: 'uri', default: 'https://example.com' }),
    });
  });

  it('turns links past 32 settings into text and says why', () => {
    const links = Array.from(
      { length: 33 },
      (_, i) => `<a href="https://example.com/${i}">Lenke ${i}</a>`,
    ).join('');
    const result = importDesign(links, options);

    expect(Object.keys(result.definition.spec.props?.properties ?? {})).toHaveLength(32);
    expect(codes(result)).toContain('tooManySettings');
    expect(codes(result)).not.toContain('droppedLink');
  });

  it('makes every link and page a prop with its address as the default, so a service can change it', () => {
    const result = importDesign(
      '<a href="https://example.com/a">A</a><a href="https://example.com/b">B</a><button data-genki-event="open-page" data-genki-page="om">Om</button>',
      options,
    );
    const { props, template } = result.definition.spec;

    expect(json(template)).toContain('"href":{"bind":"props.link"}');
    expect(json(template)).toContain('"href":{"bind":"props.link2"}');
    expect(json(template)).toContain('"page":"props.page"');
    expect(props?.properties).toEqual({
      link: {
        type: 'string',
        format: 'uri',
        default: 'https://example.com/a',
        'x-label': 'https://example.com/a',
      },
      link2: {
        type: 'string',
        format: 'uri',
        default: 'https://example.com/b',
        'x-label': 'https://example.com/b',
      },
      page: { type: 'string', default: 'om', 'x-label': 'om' },
    });
    expect(newEditionProblems(result.definition)).toEqual([]);
  });

  it('never fetches anything the design points to', () => {
    const fetch = vi.fn(() => {
      throw new Error('no network');
    });
    vi.stubGlobal('fetch', fetch);

    importDesign(fixture('sources-card.html'), options);
    expect(() => importDesign(fixture('chart.dc.html'), options)).toThrow(ImportRefused);

    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a design over 512 KiB', () => {
    const html = `<p>${'a'.repeat(importLimits.htmlBytes)}</p>`;

    expect(() => importDesign(html, options)).toThrow(
      expect.objectContaining({ code: 'tooLarge' }),
    );
  });

  it('refuses an empty design', () => {
    expect(() => importDesign('<html><body>  </body></html>', options)).toThrow(
      expect.objectContaining({ code: 'empty' }),
    );
  });

  it('parses a deeply nested design in linear time', () => {
    const nested = (n: number) => `${'<div>'.repeat(n)}x${'</div>'.repeat(n)}`;
    const time = (n: number) => {
      const start = performance.now();
      try {
        importDesign(nested(n), options);
      } catch (error) {
        expect(error).toBeInstanceOf(ImportRefused);
      }
      return performance.now() - start;
    };
    time(2_000);
    const small = time(4_000);
    const large = time(40_000);

    expect(large).toBeLessThan(Math.max(small, 5) * 40);
  });

  it('keeps a table caption as text', () => {
    const result = importDesign(
      '<table><caption>Frister</caption><tr><th>Søknad</th><td>1. mars</td></tr></table>',
      options,
    );

    expect(JSON.stringify(result.definition)).toContain('Frister');
  });

  it('scans nested svg in linear time', () => {
    const nested = (n: number) => `<p>x</p>${'<svg>'.repeat(n)}${'</svg>'.repeat(n)}`;
    const time = (n: number) => {
      const start = performance.now();
      try {
        importDesign(nested(n), options);
      } catch (error) {
        expect(error).toBeInstanceOf(ImportRefused);
      }
      return performance.now() - start;
    };
    time(2_000);
    const small = time(4_000);
    const large = time(40_000);

    expect(large).toBeLessThan(Math.max(small, 5) * 40);
  });

  it('refuses a design with more than 200 elements or nesting deeper than 12, since it needs code', () => {
    const many = () => importDesign('<p>Rad</p>'.repeat(importLimits.nodes + 1), options);
    const deep = () => importDesign(`${'<div>'.repeat(13)}Dypt${'</div>'.repeat(13)}`, options);

    expect(many).toThrow(expect.objectContaining({ code: 'codeLimits' }));
    expect(deep).toThrow(expect.objectContaining({ code: 'codeLimits' }));
  });

  it('refuses a design whose template would draw more than 2000 elements, since it needs code', () => {
    expect(() => importDesign(overDrawn, options)).toThrow(
      expect.objectContaining({ code: 'codeInvalid', values: { path: 'spec.template' } }),
    );
  });

  it('repeats an element over a list at most data-genki-max times, 10 without it', () => {
    const result = importDesign(
      '<p data-genki-each="sources" data-genki-max="3">{{ sources.title }}</p><p data-genki-each="threads">{{ threads.title }}</p>',
      options,
    );
    const template = json(result.definition.spec.template);

    expect(template).toContain('"of":"sources","as":"item","max":3');
    expect(template).toContain('"of":"threads","as":"item","max":10');
  });

  it('repeats nothing inside another repeat, and says so', () => {
    const nested = importDesign(
      `<div data-genki-each="sources"><p>{{ sources.title }}</p><div data-genki-each="sources"><p>x</p></div></div>`,
      options,
    );

    expect(codes(nested)).toContain('eachOutsideFields');
  });

  it('takes the title from the design when none is given', () => {
    const result = importDesign(
      '<html><head><title>Velkommen</title></head><body><p>Hei</p></body></html>',
      {
        tenant: '991825827',
        id: 'velkommen',
      },
    );

    expect(result.definition.spec.title).toEqual({ nb: 'Velkommen' });
    expect(result.definition.metadata).toEqual({
      tenant: '991825827',
      id: 'velkommen',
      name: 'Velkommen',
    });
  });

  it('proposes a block shared only with the organisation', () => {
    for (const name of ['sources-card.html', 'plain.html'])
      expect(importDesign(fixture(name), options).definition.spec.sharing).toBe('organisation');
  });

  it('produces a definition that passes validation', () => {
    for (const name of ['sources-card.html', 'plain.html']) {
      const result = importDesign(fixture(name), options);
      const checked = validateDefinition(result.definition, noPlugins);
      expect(checked.ok ? [] : checked.errors, name).toEqual([]);
      expect(newEditionProblems(result.definition), name).toEqual([]);
    }
  });

  it('turns Designsystemet tags in a flex row into a row of tags', () => {
    const result = importDesign(fixture('plain.html'), options);
    const template = json(result.definition.spec.template);

    expect(template).toContain('"type":"row","children":[{"type":"tag","color":"success"');
    expect(template).toContain('"type":"list","ordered":true');
    expect(template).toContain('"event":{"name":"open-page","page":"props.page"}');
    expect(result.definition.spec.props?.properties.page?.default).toBe('om');
    expect(template).toContain('"type":"heading","level":2');
  });

  it('is deterministic', () => {
    const html = fixture('sources-card.html');

    expect(json(importDesign(html, options))).toBe(json(importDesign(html, options)));
  });

  it('maps spacing, radius, shadow and colour roles in the CSS to Designsystemet tokens and says so', () => {
    const result = importDesign(
      `<style>.box { padding: 16px; border-radius: var(--ds-border-radius-lg); box-shadow: 0 1px 2px black }</style>
       <div class="ds-card box"><h2 style="color: var(--ds-color-accent-text-default)">Kilder</h2><p>Tekst</p></div>
       <div style="display: flex; gap: 0.5rem"><span class="ds-tag">A</span><span class="ds-tag">B</span></div>`,
      options,
    );
    const template = json(result.definition.spec.template);

    expect(template).toContain(
      '"look":{"padding":"size.4","radius":"radius.lg","shadow":"shadow.sm"}',
    );
    expect(template).toContain('"look":{"color":"color.accent"}');
    expect(template).toContain('"look":{"gap":"size.2"}');
    expect(result.report.filter((n) => n.code === 'mappedToken').map((n) => n.values)).toEqual([
      { property: 'color', token: 'color.accent' },
      { property: 'padding', token: 'size.4' },
      { property: 'radius', token: 'radius.lg' },
      { property: 'shadow', token: 'shadow.sm' },
      { property: 'gap', token: 'size.2' },
    ]);
    expect(codes(result)).not.toContain('droppedStyle');
    expect(validateDefinition(result.definition, noPlugins).ok).toBe(true);
  });

  it('never turns a hex colour into a token, and notes the colours follow the theme', () => {
    const result = importDesign(
      '<div class="ds-card" style="background: #ff0000; color: #fff"><p>Hei</p></div>',
      options,
    );

    expect(json(result.definition.spec.template)).not.toContain('look');
    expect(codes(result)).toEqual(expect.arrayContaining(['droppedStyle', 'colours']));
  });

  it('gives every imported node a stable id', () => {
    const template = json(
      importDesign(fixture('sources-card.html'), options).definition.spec.template,
    );
    const nodes = template.match(/"type":"/g)?.length ?? 0;

    expect(template.match(/"id":"[a-z]+-\d+"/g)?.length).toBe(nodes);
  });

  it('reads a long style sheet in linear time', () => {
    const css = `.a { padding: ${'1'.repeat(100_000)}px; ${'gap: 1px;'.repeat(20_000)} }`;
    const started = performance.now();
    importDesign(`<style>${css}</style><div class="a"><p>A</p><p>B</p></div>`, options);
    const repeated = `.a { ${Array.from({ length: 5_000 }, (_, i) => `p${i}: 1;`).join(' ')} }${' .a {}'.repeat(20_000)}`;
    importDesign(`<style>${repeated}</style><div class="a"><p>A</p></div>`, options);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('reports each token it maps once, with the token it chose', () => {
    const result = importDesign(
      '<div class="ds-card" style="padding: 16px"><p>A</p></div><div class="ds-card" style="padding: 32px"><p>B</p></div><div class="ds-card" style="padding: 1rem"><p>C</p></div>',
      options,
    );
    expect(result.report.filter((n) => n.code === 'mappedToken')).toEqual([
      {
        kind: 'converted',
        code: 'mappedToken',
        where: 'padding size.4',
        values: { property: 'padding', token: 'size.4', count: 2 },
      },
      {
        kind: 'converted',
        code: 'mappedToken',
        where: 'padding size.8',
        values: { property: 'padding', token: 'size.8' },
      },
    ]);
  });

  it('turns a bordered box into a card and muted text into variant subtle, and says so', () => {
    const result = importDesign(
      `<style>.box { border: 1px solid #ddd; border-radius: 8px; padding: 16px } .note { color: #6b7280 }</style>
       <div class="box"><h3>Kilder</h3><p>Første kilde</p><p class="note">Sist oppdatert i dag</p></div>
       <div class="border rounded-lg p-4"><p>Andre</p><p class="text-sm text-gray-500">Dempet</p></div>`,
      options,
    );
    const template = json(result.definition.spec.template);

    expect(template.match(/"type":"card"/g)).toHaveLength(2);
    expect(template.match(/"variant":"subtle"/g)).toHaveLength(2);
    expect(result.report.filter((n) => n.code === 'mappedCard').map((n) => n.where)).toEqual([
      'body > div',
      'body > div[2]',
    ]);
    expect(result.report.filter((n) => n.code === 'mappedSubtle').map((n) => n.where)).toEqual([
      'body > div > p[2]',
      'body > div[2] > p[2]',
    ]);
  });

  it('keeps a bordered row as a row inside the card, and draws no card for an empty box', () => {
    const template = json(
      importDesign(
        '<div class="flex border gap-4"><p>A</p><p>B</p></div><div style="border: 1px solid #ddd"></div>',
        options,
      ).definition.spec.template,
    );

    expect(template).toContain('{"type":"card","children":[{"type":"row"');
    expect(template.match(/"type":"card"/g)).toHaveLength(1);
  });

  it('draws no card for a border that is off or on one side only', () => {
    for (const html of [
      '<div style="border: none"><p>A</p><p>B</p></div>',
      '<div style="border: 0"><p>A</p><p>B</p></div>',
      '<div class="border-b border-t-2"><p>A</p><p>B</p></div>',
      '<div style="border-width: 1px 0 0 0"><p>A</p><p>B</p></div>',
      '<div style="border-style: solid none none none"><p>A</p><p>B</p></div>',
    ])
      expect(json(importDesign(html, options).definition.spec.template), html).not.toContain(
        '"card"',
      );
  });

  it('draws a card for a fractional border width', () => {
    expect(
      json(
        importDesign('<div style="border: 0.5px solid #ddd"><p>A</p><p>B</p></div>', options)
          .definition.spec.template,
      ),
    ).toContain('"card"');
  });

  it('names the first list item the same place in the subtle and dropped-class notes', () => {
    const result = importDesign('<ul><li class="text-gray-500 foo">a</li></ul>', options);
    const at = (code: string) => result.report.filter((n) => n.code === code).map((n) => n.where);

    expect(at('mappedSubtle')).toHaveLength(1);
    expect(at('droppedClass')).toEqual(at('mappedSubtle'));
  });

  it('counts faded text as muted, by opacity or its class', () => {
    for (const html of [
      '<p style="opacity: 0.6">Dempet</p>',
      '<p class="opacity-70">Dempet</p>',
      '<p class="text-muted-foreground">Dempet</p>',
    ])
      expect(json(importDesign(html, options).definition.spec.template), html).toContain(
        '"variant":"subtle"',
      );
    expect(
      json(importDesign('<p style="opacity: 1">Klar</p>', options).definition.spec.template),
    ).not.toContain('subtle');
  });

  it('names an element by the same place in every note, also next to bound and inline siblings', () => {
    const result = importDesign(
      '<div><p data-genki-bind="title">x</p><span>løs</span><p class="text-gray-500 foo">B</p><p class="text-gray-500 bar">C</p></div>',
      options,
    );
    const at = (code: string) => result.report.filter((n) => n.code === code).map((n) => n.where);

    expect(at('mappedSubtle')).toEqual(['body > div > p[2]', 'body > div > p[3]']);
    expect(at('droppedClass')).toEqual(['body > div > p[2]', 'body > div > p[3]']);
  });

  it('lists every class and style the template does not carry, with where it was', () => {
    const result = importDesign(
      `<style>.title { font-weight: 700; padding: 8px }</style>
       <div class="border rounded-lg p-4 shadow"><h3 class="title">Kilder</h3><p class="text-sm text-gray-500">Dempet</p><p style="letter-spacing: 1px">Siste</p></div>`,
      options,
    );
    const dropped = result.report
      .filter((n) => n.code === 'droppedClass' || n.code === 'droppedProperty')
      .map((n) => [n.code, n.where, n.values]);

    expect(dropped).toEqual([
      ['droppedClass', 'body > div', { where: 'body > div', classes: 'rounded-lg p-4 shadow' }],
      [
        'droppedProperty',
        'body > div > h3',
        { where: 'body > div > h3', properties: 'font-weight, padding' },
      ],
      ['droppedClass', 'body > div > p', { where: 'body > div > p', classes: 'text-sm' }],
      [
        'droppedProperty',
        'body > div > p[2]',
        { where: 'body > div > p[2]', properties: 'letter-spacing' },
      ],
    ]);
  });

  it('notes a style it could map but has nowhere to put as dropped', () => {
    for (const html of [
      '<div style="padding: 16px"><p>Hei</p></div>',
      '<p style="padding: 16px">Hei</p><p>Hallo</p>',
      '<p>Hei <span style="color: var(--ds-color-accent-text-default)">du</span></p>',
      '<div class="ds-card" style="color: var(--ds-color-danger-text-default); background: var(--ds-color-accent-surface-default)"><p>Hei</p></div>',
      '<style>.unused { padding: 8px }</style><p>Hei</p>',
      '<p style="display:none">Hei</p><p>Hallo</p>',
      '<div style="display: grid"><p>Hei</p></div>',
    ])
      expect(codes(importDesign(html, options)), html).toContain('droppedStyle');
  });
});
