import { readdirSync, readFileSync } from 'node:fs';
import { templateElements, templateExtensionPattern } from '@genai/contracts/block-template';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  blockJsonSchema,
  blockLintRules,
  blockTemplateJsonSchema,
  newEditionProblems,
  slotFillProblems,
  validateBlock,
  validateDefinition,
  type BlockCheck,
  type BlockDefinition,
  type PluginSchemas,
} from './index.js';

type Json = Record<string, unknown>;

const read = (path: string) => parse(readFileSync(path, 'utf8')) as Json;
const fixtures = `${import.meta.dirname}/fixtures/blocks`;
const v2 = () => read(`${fixtures}/kildeliste-v2.yaml`) as { spec: Json & { template: Json } };

const block = (template: Json, spec: Json = {}) => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: '991825827', id: 'kort' },
  spec: {
    tier: 'declarative',
    title: { nb: 'Kort' },
    zones: ['main'],
    states: ['filled'],
    texts: { nb: { title: 'Tittel' } },
    template: { version: 1, ...template },
    ...spec,
  },
});

const heading = { type: 'heading', id: 'title', level: 3, text: { t: 'title' } };
const card = (extra: Json = {}) => ({ type: 'card', id: 'box', children: [heading], ...extra });

const errorsOf = (check: BlockCheck) => (check.ok ? [] : check.errors);
const errors = (input: unknown) => errorsOf(validateBlock(input));
const warnings = (input: unknown) => validateBlock(input).warnings;

describe('block spec v2', () => {
  it('accepts the worked example with variants, tokens, slots, responsive rules and states', () => {
    expect(errors(v2())).toEqual([]);
  });

  it('keeps every bundled block and fixture valid and unchanged', () => {
    const files = [
      ...readdirSync(fixtures).map((name) => `${fixtures}/${name}`),
      ...readdirSync(`${import.meta.dirname}/../../../apps/api/config/local/blocks`).map(
        (name) => `${import.meta.dirname}/../../../apps/api/config/local/blocks/${name}`,
      ),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const input = read(file) as { spec: Json };
      const checked = validateBlock(input);
      expect(errorsOf(checked), file).toEqual([]);
      if (checked.ok && input.spec.template)
        expect(checked.definition.spec.template, file).toEqual(input.spec.template);
    }
  });

  it('keeps x- keys on the spec, the template and its nodes', () => {
    const input = v2();
    input.spec.template['x-studio'] = { zoom: 2 };
    const checked = validateBlock(input);

    expect(errorsOf(checked)).toEqual([]);
    expect(checked.ok && checked.definition.spec['x-claude']).toEqual({ designedIn: 'claude.ai' });
    expect(checked.ok && checked.definition.spec.template).toEqual(input.spec.template);
    expect(JSON.stringify(checked.ok && checked.definition.spec.template)).toContain('"x-figma"');
  });

  it('refuses x- keys on the spec over 16 KiB', () => {
    const input = block({ root: heading }, { 'x-notes': 'n'.repeat(16 * 1024) });
    expect(errors(input).map((e) => e.message)).toEqual([
      'x- keys hold at most 16384 bytes as JSON',
    ]);
    expect(errors(block({ root: heading }, { 'x-notes': 'n'.repeat(1024) }))).toEqual([]);
  });

  it('counts the depth of a slot default from where the slot stands', () => {
    let root: Json = { type: 'slot', name: 'deep' };
    for (let i = 0; i < 10; i += 1) root = { type: 'stack', children: [root] };
    const slots = (inner: Json[]) => ({
      deep: { allow: ['card'], default: [{ type: 'card', children: inner }] },
    });
    expect(errors(block({ root, slots: slots([]) }))).toEqual([]);
    expect(errors(block({ root, slots: slots([heading]) })).map((e) => e.message)).toContain(
      'a template nests at most 12 nodes deep',
    );
  });

  it('refuses a node id or a variant value that starts with x-, since x- keys are stripped for hosts', () => {
    expect(errors(block({ root: card({ id: 'x-top' }) })).map((e) => e.path)).toEqual([
      'spec.template.root.id',
    ]);
    expect(
      errors(
        block({
          root: card(),
          variants: { size: { values: ['x-small', 'large'], default: 'large' } },
        }),
      ).map((e) => e.path),
    ).toEqual(['spec.template.variants.size.values[0]']);
  });

  it('refuses an unknown key that is not an x- key', () => {
    expect(errors(block({ root: card({ style: 'color: red' }) })).map((e) => e.path)).toEqual([
      'spec.template.root',
    ]);
    expect(errors(block({ root: heading, styles: {} })).map((e) => e.path)).toEqual([
      'spec.template',
    ]);
  });

  it('refuses a raw hex or px value where a token belongs', () => {
    expect(errors(block({ root: card({ look: { padding: '12px' } }) }))).toEqual([
      {
        path: 'spec.template.root.look.padding',
        message: '12px is a value, not a token; name a Designsystemet token such as size.4',
      },
    ]);
    expect(errors(block({ root: heading, tokens: { brand: '#0062ba' } }))).toEqual([
      {
        path: 'spec.template.tokens.brand',
        message: '#0062ba is a value, not a token; name a Designsystemet token such as size.4',
      },
    ]);
  });

  it('takes only tokens from the Designsystemet allow-list, of the group the look needs', () => {
    expect(errors(block({ root: card({ look: { padding: 'size.16' } }) }))[0]?.message).toBe(
      'size.16 is not a Designsystemet token',
    );
    expect(errors(block({ root: card({ look: { padding: 'radius.md' } }) }))[0]?.message).toBe(
      'padding takes a size token, not radius.md',
    );
    expect(errors(block({ root: card({ look: { padding: 'roomy' } }) }))[0]?.message).toBe(
      "roomy is not a Designsystemet token or one of the template's tokens",
    );
    expect(
      errors(block({ root: card({ look: { padding: 'roomy' } }), tokens: { roomy: 'size.6' } })),
    ).toEqual([]);
  });

  it('refuses a look the element does not take', () => {
    expect(errors(block({ root: { ...heading, look: { shadow: 'shadow.sm' } } }))).toEqual([
      { path: 'spec.template.root.look.shadow', message: 'a heading takes no shadow' },
    ]);
  });

  it('refuses a node id used twice', () => {
    expect(errors(block({ root: { type: 'stack', children: [heading, { ...heading }] } }))).toEqual(
      [
        {
          path: 'spec.template.root.children[0].id',
          message: 'title names another node too; a node id is used once',
        },
      ],
    );
  });

  it('refuses a variant whose default is not one of its values', () => {
    const variants = { tone: { values: ['plain', 'tinted'], default: 'loud' } };
    expect(errors(block({ root: card(), variants })).map((e) => e.path)).toEqual([
      'spec.template.variants.tone.default',
    ]);
  });

  it('lets a variant set only the look of a node, never its texts or children', () => {
    const apply = (attrs: Json) =>
      errors(
        block({
          root: card(),
          variants: {
            tone: { values: ['plain', 'tinted'], default: 'plain', apply: { tinted: attrs } },
          },
        }),
      );
    expect(apply({ box: { variant: 'tinted', look: { radius: 'radius.lg' } } })).toEqual([]);
    expect(apply({ box: { children: [] } })[0]?.message).toBe(
      'a variant sets only the look of a card: children is not allowed',
    );
    expect(apply({ title: { text: { t: 'title' } } })[0]?.message).toBe(
      'a variant sets only the look of a heading: text is not allowed',
    );
    expect(apply({ gone: { variant: 'tinted' } })[0]?.message).toBe(
      'gone is not the id of a node in the template',
    );
    expect(apply({ box: { look: { radius: '8px' } } })[0]?.message).toBe(
      '8px is a value, not a token; name a Designsystemet token such as size.4',
    );
  });

  it('refuses a prop named like a variant unless its enum is the variant values', () => {
    const variants = { tone: { values: ['plain', 'tinted'], default: 'plain' } };
    const props = (tone: Json) => ({ props: { type: 'object', properties: { tone } } });
    expect(
      errors(
        block({ root: card(), variants }, props({ type: 'string', enum: ['plain', 'tinted'] })),
      ),
    ).toEqual([]);
    expect(
      errors(block({ root: card(), variants }, props({ type: 'string', enum: ['plain'] }))),
    ).toEqual([
      {
        path: 'spec.template.variants.tone',
        message: "tone is a prop too, so it must be a text prop whose enum is the variant's values",
      },
    ]);
  });

  it('places every slot once, with a default of the elements it allows', () => {
    const slot = { type: 'slot', name: 'footer' };
    const slots = (fill: Json[]) => ({ footer: { allow: ['tag'], default: fill } });
    const tag = { type: 'tag', text: { t: 'title' } };
    expect(
      errors(block({ root: { type: 'stack', children: [slot] }, slots: slots([tag]) })),
    ).toEqual([]);
    expect(errors(block({ root: heading, slots: slots([]) }))[0]?.message).toBe(
      'the slot footer is not placed in the template',
    );
    expect(
      errors(block({ root: { type: 'stack', children: [slot, slot] }, slots: slots([]) }))[0]
        ?.message,
    ).toBe('the slot footer is placed once');
    expect(
      errors(block({ root: { type: 'stack', children: [slot] }, slots: slots([heading]) })),
    ).toEqual([
      {
        path: 'spec.template.slots.footer.default[0].type',
        message: 'the slot footer does not take a heading',
      },
    ]);
    expect(errors(block({ root: slot }))[0]?.message).toBe(
      "footer is not one of the template's slots",
    );
  });

  it('never lets a slot stand in the default of another slot', () => {
    const errorsFound = errors(
      block({
        root: { type: 'stack', children: [{ type: 'slot', name: 'a' }] },
        slots: {
          a: {
            allow: ['card'],
            default: [{ type: 'card', children: [{ type: 'slot', name: 'a' }] }],
          },
        },
      }),
    );
    expect(errorsFound.map((e) => e.message)).toContain(
      'a slot cannot stand in the default of another slot',
    );
  });

  it('applies the three responsive verbs only to nodes that can take them', () => {
    const root = { type: 'stack', id: 'list', children: [heading] };
    expect(
      errors(
        block({
          root,
          responsive: {
            narrow: { hide: ['title'], gap: { list: 'sm' } },
            wide: { columns: { list: 3 } },
          },
        }),
      ),
    ).toEqual([]);
    expect(errors(block({ root, responsive: { narrow: { hide: ['gone'] } } }))[0]?.message).toBe(
      'gone is not the id of a node in the template',
    );
    expect(
      errors(block({ root, responsive: { wide: { columns: { title: 2 } } } }))[0]?.message,
    ).toBe('columns applies to a stack or a row, not a heading');
    expect(errors(block({ root, responsive: { wide: { columns: { list: 5 } } } })).length).toBe(1);
    expect(
      errors(
        block({
          root: { type: 'if', id: 'maybe', when: { state: 'filled' }, then: [heading] },
          responsive: { narrow: { hide: ['maybe'] } },
        }),
      )[0]?.message,
    ).toBe('a if draws no element of its own to hide');
  });

  it('takes a prop-valued max on each only from a number prop', () => {
    const root = (prop: string) => ({
      type: 'each',
      of: 'sources',
      as: 's',
      max: { prop },
      children: [{ type: 'paragraph', text: { bind: 's.title' } }],
    });
    const props = {
      props: {
        type: 'object',
        properties: { max: { type: 'integer' }, label: { type: 'string' } },
      },
    };
    expect(errors(block({ root: root('max') }, props))).toEqual([]);
    expect(errors(block({ root: root('label') }, props))).toEqual([
      { path: 'spec.template.root.max.prop', message: 'label is not a number prop of the block' },
    ]);
  });

  it('draws a loading state as a skeleton node', () => {
    expect(
      errors(
        block(
          { root: heading, states: { loading: { type: 'skeleton', rows: 3 } } },
          { states: ['loading', 'filled'] },
        ),
      ),
    ).toEqual([]);
    expect(errors(block({ root: { type: 'skeleton', rows: 11 } })).length).toBe(1);
  });

  it('takes a menu of 1 to 12 items, each sending a declared event such as copy', () => {
    const item = {
      text: { t: 'title' },
      event: {
        name: 'copy',
        text: { bind: 'answer.text' },
        format: 'markdown',
        done: { t: 'title' },
      },
    };
    const menu = (items: Json[]) => ({ type: 'menu', id: 'actions', label: { t: 'title' }, items });
    expect(errors(block({ root: menu([item]) }, { events: ['copy'] }))).toEqual([]);
    expect(errors(block({ root: menu([item]) }))).toEqual([
      {
        path: 'spec.template.root.items[0].event.name',
        message: 'copy is not one of the events the block declares',
      },
    ]);
    expect(errors(block({ root: menu([]) }, { events: ['copy'] })).length).toBe(1);
    expect(
      errors(block({ root: menu(Array.from({ length: 13 }, () => item)) }, { events: ['copy'] }))
        .length,
    ).toBe(1);
  });

  it('refuses anything other than a Block', () => {
    expect(errors({ kind: 'Service' })).toEqual([{ path: 'kind', message: 'must be Block' }]);
  });
});

describe('settings, not fixed values, in a new edition', () => {
  const link = (href: unknown) => ({ type: 'link', id: 'more', href, text: { t: 'title' } });
  const button = (event: Json) => ({ type: 'button', id: 'go', text: { t: 'title' }, event });
  const props = (properties: Json) => ({ props: { type: 'object', properties } });
  const address = (given?: string) => ({
    type: 'string',
    format: 'uri',
    ...(given === undefined ? {} : { default: given }),
  });

  it('refuses a link with a fixed address, naming the node and href', () => {
    expect(errors(block({ root: link('https://www.digdir.no') }))).toEqual([
      {
        path: 'spec.template.root.href',
        message:
          'the link more has a fixed address in href; bind it to an address prop, such as props.link, so a service can change it',
      },
    ]);
    expect(errors(block({ root: link({ page: 'om' }) }))).toHaveLength(1);
  });

  it('takes a link bound to an address prop whose default is an https address or a path on the site', () => {
    const bound = link({ bind: 'props.link' });
    expect(
      errors(block({ root: bound }, props({ link: address('https://www.digdir.no') }))),
    ).toEqual([]);
    expect(errors(block({ root: bound }, props({ link: address('/om') })))).toEqual([]);
    expect(
      errors(block({ root: bound }, props({ link: address('http://www.digdir.no') }))),
    ).toEqual([
      {
        path: 'spec.template.root.href.bind',
        message: 'the default of link is not an https address or a path on the site',
      },
    ]);
    expect(errors(block({ root: bound }, props({ link: { type: 'string' } })))).toEqual([
      { path: 'spec.template.root.href.bind', message: 'props.link is not an address' },
    ]);
  });

  it('refuses a fixed page in open-page and takes it from a text prop', () => {
    const events = { events: ['open-page'] };
    expect(errors(block({ root: button({ name: 'open-page', page: 'om' }) }, events))).toEqual([
      {
        path: 'spec.template.root.event.page',
        message:
          'the button go sends a fixed page in open-page; take it from a prop, such as props.page, so a service can change it',
      },
    ]);
    const fromProp = button({ name: 'open-page', page: 'props.page' });
    expect(
      errors(
        block(
          { root: fromProp },
          { ...events, ...props({ page: { type: 'string', default: 'om' } }) },
        ),
      ),
    ).toEqual([]);
    expect(
      errors(block({ root: fromProp }, { ...events, ...props({ page: { type: 'boolean' } }) })),
    ).toEqual([
      { path: 'spec.template.root.event.page', message: 'props.page is not a text prop' },
    ]);
  });

  it('refuses a fixed mode on an ask and takes it from a text prop', () => {
    const events = { events: ['ask'] };
    const ask = (mode: string) => button({ name: 'ask', question: { t: 'title' }, mode });
    expect(errors(block({ root: ask('research') }, events))).toEqual([
      {
        path: 'spec.template.root.event.mode',
        message:
          'the button go sends a fixed mode in ask; take it from a prop, such as props.mode, so a service can change it',
      },
    ]);
    expect(
      errors(
        block(
          { root: ask('props.mode') },
          { ...events, ...props({ mode: { type: 'string', default: 'research' } }) },
        ),
      ),
    ).toEqual([]);
    expect(
      errors(block({ root: button({ name: 'ask', question: { t: 'title' } }) }, events)),
    ).toEqual([]);
  });

  it('refuses a fixed field or fixed values in set-filter and takes both from props', () => {
    const events = { events: ['set-filter'] };
    const fixed = button({ name: 'set-filter', field: 'tema', values: ['skatt'] });
    expect(errors(block({ root: fixed }, events)).map((e) => e.path)).toEqual([
      'spec.template.root.event.field',
      'spec.template.root.event.values',
    ]);
    const fromProps = button({ name: 'set-filter', field: 'props.field', values: 'props.values' });
    const text = { type: 'string', default: 'tema' };
    expect(
      errors(block({ root: fromProps }, { ...events, ...props({ field: text, values: text }) })),
    ).toEqual([]);
  });

  it('takes an empty list of values in set-filter, so a button can clear a filter', () => {
    const clear = button({ name: 'set-filter', field: 'props.field', values: [] });
    expect(
      errors(
        block(
          { root: clear },
          { events: ['set-filter'], ...props({ field: { type: 'string', default: 'tema' } }) },
        ),
      ),
    ).toEqual([]);
  });

  it('lets a new edition keep a fixed address when its template and props are as in the latest edition, so sharing can still change', () => {
    const stored = block({ root: link('https://www.digdir.no') });
    expect(newEditionProblems(stored, stored)).toEqual([]);
    expect(
      newEditionProblems({ ...stored, spec: { ...stored.spec, sharing: 'private' } }, stored),
    ).toEqual([]);
    const changed = block({ root: link('https://www.digdir.no/ny') });
    expect(newEditionProblems(changed, stored)).toHaveLength(1);
  });

  it('takes every word from the texts table, so an ask question is a text a placement can change', () => {
    const ask = button({ name: 'ask', question: { t: 'title' } });
    expect(errors(block({ root: ask }, { events: ['ask'] }))).toEqual([]);
  });

  it('keeps a stored edition with a fixed address valid, so a service that pins it still draws', () => {
    const stored = block({
      root: card({ children: [link('https://www.digdir.no'), { type: 'slot', name: 'extra' }] }),
      slots: { extra: { allow: ['paragraph'] } },
    });
    const noPlugins: PluginSchemas = {
      strategies: new Map(),
      tools: new Map(),
      guardrails: new Map(),
      blocks: new Set(),
      models: new Map(),
    };
    const checked = validateDefinition(stored, noPlugins);
    expect(checked.ok).toBe(true);
    expect(newEditionProblems(stored)).toHaveLength(1);
    const fill = { extra: [{ type: 'paragraph', text: { t: 'title' } }] };
    expect(
      checked.ok ? slotFillProblems(checked.definition as BlockDefinition, fill) : undefined,
    ).toEqual([]);
  });
});

describe('the block lint', () => {
  it('is named rule by rule on the Declarative blocks page', () => {
    const page = readFileSync(
      `${import.meta.dirname}/../../../docs/components/declarative.html`,
      'utf8',
    );
    expect(blockLintRules.filter((rule) => !page.includes(`<code>${rule}</code>`))).toEqual([]);
  });

  it('gives the worked example no warnings', () => {
    expect(warnings(v2())).toEqual([]);
  });

  it('warns about a literal text, since it cannot be translated', () => {
    expect(warnings(block({ root: { type: 'paragraph', text: [{ t: 'title' }, ':'] } }))).toEqual([
      {
        rule: 'no-literals',
        path: 'spec.template.root.text[1]',
        message: 'a literal text cannot be translated; put it in texts',
      },
    ]);
  });

  it('gives no warning for a literal of spaces only', () => {
    expect(
      warnings(block({ root: { type: 'paragraph', text: [{ t: 'title' }, ' ', { t: 'title' }] } })),
    ).toEqual([]);
  });

  it('warns about a text key missing in a language or not used', () => {
    expect(
      warnings(
        block({ root: heading }, { texts: { nb: { title: 'Tittel', spare: 'Ekstra' }, en: {} } }),
      ),
    ).toEqual([
      {
        rule: 'text-keys',
        path: 'spec.texts.nb.spare',
        message: 'spare is not used by the template',
      },
      { rule: 'text-keys', path: 'spec.texts.en', message: 'title has no text in en' },
    ]);
  });

  it('warns about a prop the template never uses', () => {
    const props = { props: { type: 'object', properties: { idle: { type: 'boolean' } } } };
    expect(warnings(block({ root: heading }, props))).toEqual([
      {
        rule: 'props-used',
        path: 'spec.props.properties.idle',
        message: 'idle is not used by the template',
      },
    ]);
  });

  it('warns about a declared state with no node', () => {
    expect(warnings(block({ root: heading }, { states: ['empty', 'filled'] }))).toEqual([
      {
        rule: 'states-present',
        path: 'spec.template.states',
        message: 'empty has no node in the template',
      },
    ]);
  });
});

describe('the block JSON Schema', () => {
  const walk = (value: unknown, visit: (node: Json) => void) => {
    if (Array.isArray(value)) value.forEach((inner) => walk(inner, visit));
    else if (typeof value === 'object' && value !== null) {
      visit(value as Json);
      Object.values(value).forEach((inner) => walk(inner, visit));
    }
  };

  it('names every element of the template language', () => {
    const text = JSON.stringify(blockTemplateJsonSchema());
    for (const type of templateElements) expect(text).toContain(`"const":"${type}"`);
  });

  it('allows only x- keys beside the known ones', () => {
    let open = 0;
    walk(blockJsonSchema(), (node) => {
      if (!('properties' in node)) return;
      if (node.additionalProperties === false && node.patternProperties) open += 1;
      expect(
        node.additionalProperties,
        JSON.stringify(Object.keys(node.properties as Json)),
      ).not.toEqual({});
    });
    expect(open).toBeGreaterThan(templateElements.length);
    expect(JSON.stringify(blockJsonSchema())).toContain(
      JSON.stringify(templateExtensionPattern.source),
    );
  });

  it('describes the template inside the block, with its definitions at the root', () => {
    const schema = blockJsonSchema() as {
      $defs?: Json;
      properties: { spec: { properties: Json } };
    };
    expect(schema.$defs).toBeDefined();
    expect(schema.properties.spec.properties.template).toMatchObject({ type: 'object' });
  });
});
