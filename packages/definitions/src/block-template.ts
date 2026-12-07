import { blockFieldRoots, fieldOf, type BlockField } from '@genai/contracts/block-fields';
import {
  isHttpsAddress,
  isSitePath,
  isStyleLiteral,
  isTemplateToken,
  templateAliasPattern,
  templateBreakpoints,
  templateDrawn,
  templateElements,
  templateExtensionPattern,
  templateFilterFieldPattern,
  templateIcons,
  templateModePattern,
  templateLimits,
  templateLook,
  templateNamePattern,
  templateNodeIdPattern,
  templatePagePattern,
  templatePathPattern,
  templatePropPathPattern,
  templateSlotElements,
  templateSpecLimits,
  templateTokens,
  type BlockTemplate,
  type TemplateLookProperty,
  type TemplateTokenGroup,
  type TemplateAction,
  type TemplateCondition,
  type TemplateHref,
  type TemplateNode,
  type TemplateText,
  type TextPart,
} from '@genai/contracts/block-template';
import { blockStates } from '@genai/contracts/blocks';
import { z } from 'zod';
import type { ValidationError } from './validate.js';

export type { BlockTemplate, TemplateNode } from '@genai/contracts/block-template';

const L = templateLimits;
const elements = new Set<string>(templateElements);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const encoder = new TextEncoder();
const jsonBytesOf = (text: string) => encoder.encode(JSON.stringify(text)).length;

/** Refuses a template over the size, node or depth limits with an explicit stack, before any schema reads it. */
export const templatePrePass = (template: unknown): string | undefined => {
  let bytes = 0;
  let nodes = 0;
  const stack: { value: unknown; json: number; nodes: number }[] = [
    { value: template, json: 1, nodes: 0 },
  ];
  while (stack.length > 0) {
    const { value, json, nodes: above } = stack.pop() as (typeof stack)[number];
    if (json > L.jsonDepth) return `a template nests at most ${L.jsonDepth} levels of JSON`;
    if (typeof value === 'string') bytes += jsonBytesOf(value);
    else if (Array.isArray(value)) {
      bytes += 2 + Math.max(0, value.length - 1);
      for (const item of value) stack.push({ value: item, json: json + 1, nodes: above });
    } else if (isRecord(value)) {
      const isNode = typeof value.type === 'string' && elements.has(value.type);
      const depth = isNode ? above + 1 : above;
      if (isNode && ++nodes > L.nodes) return `a template has at most ${L.nodes} nodes`;
      if (depth > L.depth) return `a template nests at most ${L.depth} nodes deep`;
      const keys = Object.keys(value);
      bytes += 2 + Math.max(0, keys.length - 1);
      for (const key of keys) {
        bytes += jsonBytesOf(key) + 1;
        stack.push({ value: value[key], json: json + 1, nodes: depth });
      }
    } else bytes += String(value).length;
    if (bytes > L.bytes) return `a template is at most ${L.bytes} bytes as JSON`;
  }
  return undefined;
};

const path = z
  .string()
  .max(160)
  .regex(templatePathPattern, 'must be a field path such as sources.title');
const alias = z.string().regex(templateAliasPattern, 'must be a short name in lower camel case');
const textKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9.-]{0,63}$/, 'must be letters, digits, dots and dashes');
const pageId = z.string().regex(templatePagePattern, 'must be the id of a page of the service');
const propPath = z.string().regex(templatePropPathPattern, 'must be a prop such as props.page');
const literal = z
  .string()
  .regex(
    /^[^\p{L}]{1,8}$/u,
    'a literal text has 1 to 8 characters and no letters; put words in texts',
  );

const textPart = z.union([
  literal,
  z.strictObject({
    t: textKey,
    args: z
      .record(
        z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,31}$/, 'must be letters and digits'),
        z.union([path, z.strictObject({ count: path })]),
      )
      .refine((args) => Object.keys(args).length <= 8, 'at most 8 args')
      .optional(),
  }),
  z.strictObject({ bind: path, format: z.enum(['plain', 'date', 'number']).optional() }),
  z.strictObject({ count: path }),
]);

const text = z.union([textPart, z.array(textPart).min(1).max(L.textParts)]);

const href = z.union([
  z.string().max(2_000).refine(isHttpsAddress, 'must be an https address'),
  z.strictObject({ bind: path }),
  z.strictObject({ page: pageId }),
]);

const action = z.discriminatedUnion('name', [
  z.strictObject({
    name: z.literal('ask'),
    question: text,
    mode: z
      .union([
        z.string().regex(templateModePattern, 'must be the id of a mode of the chat block'),
        propPath,
      ])
      .optional(),
  }),
  z.strictObject({ name: z.literal('open-document'), source: path }),
  z.strictObject({
    name: z.literal('set-filter'),
    field: z.union([
      z.string().regex(templateFilterFieldPattern, 'must be the id of a filter field'),
      propPath,
    ]),
    values: z.union([path, z.array(z.string().max(L.filterValue)).max(L.filterValues)]),
  }),
  z.strictObject({ name: z.literal('open-page'), page: z.union([pageId, propPath]) }),
  z.strictObject({ name: z.literal('notify'), text }),
  z.strictObject({
    name: z.literal('copy'),
    text,
    format: z.enum(['plain', 'markdown']).optional(),
    done: text.optional(),
  }),
]);

const condition: z.ZodType<TemplateCondition> = z.lazy(
  () =>
    z.union([
      z.strictObject({ exists: path }),
      z.strictObject({ empty: path }),
      z.strictObject({
        equals: z.tuple([path, z.union([z.string().max(200), z.number(), z.boolean()])]),
      }),
      z.strictObject({ state: z.enum(blockStates) }),
      z.strictObject({ not: condition }),
    ]) as unknown as z.ZodType<TemplateCondition>,
);

const S = templateSpecLimits;

export const extensible = <Shape extends z.core.$ZodLooseShape>(shape: Shape) =>
  z.looseObject(shape).superRefine((value, ctx) => {
    const unknown = Object.keys(value).filter(
      (key) => !Object.hasOwn(shape, key) && !templateExtensionPattern.test(key),
    );
    if (unknown.length > 0)
      ctx.addIssue({ code: 'unrecognized_keys', keys: unknown, input: value });
  });

const gaps = ['none', 'sm', 'md', 'lg'] as const;
const gap = z.enum(gaps).optional();
const propKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/, 'must be the name of a prop');
const max = z
  .union([z.number().int().min(1).max(L.eachMax), z.strictObject({ prop: propKey })])
  .optional();
const nodeId = z
  .string()
  .regex(
    templateNodeIdPattern,
    'must be lower case letters, digits and dashes, up to 32, not starting with x-',
  );
const name = z
  .string()
  .regex(templateNamePattern, 'must be a short name in lower camel case, up to 32');
const valueName = z
  .string()
  .regex(
    /^(?!x-)[a-z][a-zA-Z0-9-]{0,31}$/,
    'must be letters, digits and dashes, up to 32, not starting with x-',
  );
const tokenRef = z.string().min(1).max(64);
const look = z
  .strictObject(
    Object.fromEntries(
      Object.keys(templateLook).map((key) => [key, tokenRef.optional()]),
    ) as Record<TemplateLookProperty, z.ZodOptional<typeof tokenRef>>,
  )
  .optional();
const base = { id: nodeId.optional(), look };

const attributes = {
  wrap: z.boolean().optional(),
  align: z.enum(['start', 'center', 'end', 'baseline']).optional(),
  cardVariant: z.enum(['default', 'tinted']).optional(),
  open: z.boolean().optional(),
  level: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  headingSize: z.enum(['2xs', 'xs', 'sm', 'md']).optional(),
  paragraphSize: z.enum(['sm', 'md']).optional(),
  paragraphVariant: z.enum(['default', 'subtle']).optional(),
  ordered: z.boolean().optional(),
  buttonVariant: z.enum(['primary', 'secondary', 'tertiary']).optional(),
  tagColor: z.enum(['neutral', 'info', 'success', 'warning', 'danger', 'accent']).optional(),
  alertColor: z.enum(['info', 'success', 'warning', 'danger']),
  skeletonVariant: z.enum(['text', 'rectangle', 'circle']).optional(),
  rows: z.number().int().min(1).max(S.skeletonRows).optional(),
};
const A = attributes;

const variantAttributes: Partial<Record<string, z.ZodType>> = {
  stack: z.strictObject({ gap, look }),
  row: z.strictObject({ gap, wrap: A.wrap, align: A.align, look }),
  card: z.strictObject({ variant: A.cardVariant, look }),
  details: z.strictObject({ open: A.open, look }),
  heading: z.strictObject({ level: A.level.optional(), size: A.headingSize, look }),
  paragraph: z.strictObject({ size: A.paragraphSize, variant: A.paragraphVariant, look }),
  list: z.strictObject({ ordered: A.ordered, look }),
  button: z.strictObject({ variant: A.buttonVariant, look }),
  tag: z.strictObject({ color: A.tagColor, look }),
  alert: z.strictObject({ color: A.alertColor.optional(), look }),
  skeleton: z.strictObject({ variant: A.skeletonVariant, rows: A.rows, look }),
  menu: z.strictObject({ variant: A.buttonVariant, look }),
};

const node: z.ZodType<TemplateNode> = z.lazy(
  () =>
    z.discriminatedUnion('type', [
      extensible({ type: z.literal('stack'), ...base, gap, children: z.array(node) }),
      extensible({
        type: z.literal('row'),
        ...base,
        gap,
        wrap: A.wrap,
        align: A.align,
        children: z.array(node),
      }),
      extensible({
        type: z.literal('card'),
        ...base,
        variant: A.cardVariant,
        children: z.array(node),
      }),
      extensible({
        type: z.literal('details'),
        ...base,
        summary: text,
        open: A.open,
        children: z.array(node),
      }),
      extensible({
        type: z.literal('heading'),
        ...base,
        level: A.level,
        size: A.headingSize,
        text,
      }),
      extensible({
        type: z.literal('paragraph'),
        ...base,
        size: A.paragraphSize,
        variant: A.paragraphVariant,
        text,
      }),
      extensible({ type: z.literal('list'), ...base, ordered: A.ordered, items: z.array(node) }),
      extensible({ type: z.literal('link'), ...base, href, text }),
      extensible({
        type: z.literal('button'),
        ...base,
        variant: A.buttonVariant,
        text,
        event: action,
      }),
      extensible({ type: z.literal('tag'), ...base, color: A.tagColor, text }),
      extensible({ type: z.literal('alert'), ...base, color: A.alertColor, text }),
      extensible({ type: z.literal('divider'), ...base }),
      extensible({
        type: z.literal('icon'),
        ...base,
        name: z.enum(templateIcons),
        label: text.optional(),
      }),
      extensible({
        type: z.literal('table'),
        ...base,
        rows: path,
        as: alias,
        max,
        columns: z
          .array(z.strictObject({ header: text, cell: node }))
          .min(1)
          .max(L.columns),
      }),
      extensible({
        type: z.literal('keyValue'),
        ...base,
        items: z
          .array(z.strictObject({ key: text, value: text }))
          .min(1)
          .max(L.keyValueItems),
      }),
      extensible({
        type: z.literal('each'),
        ...base,
        of: path,
        as: alias,
        max,
        children: z.array(node),
      }),
      extensible({
        type: z.literal('if'),
        ...base,
        when: condition,
        then: z.array(node),
        else: z.array(node).optional(),
      }),
      extensible({
        type: z.literal('skeleton'),
        ...base,
        variant: A.skeletonVariant,
        rows: A.rows,
      }),
      extensible({ type: z.literal('slot'), ...base, name }),
      extensible({
        type: z.literal('menu'),
        ...base,
        label: text,
        variant: A.buttonVariant,
        items: z
          .array(z.strictObject({ text, event: action }))
          .min(1)
          .max(S.menuItems),
      }),
    ]) as unknown as z.ZodType<TemplateNode>,
);

const atMost = (limit: number, what: string) =>
  [(record: object) => Object.keys(record).length <= limit, `at most ${limit} ${what}`] as const;

const variant = extensible({
  values: z
    .array(valueName)
    .min(2)
    .max(S.variantValues)
    .refine((values) => new Set(values).size === values.length, 'values must differ'),
  default: valueName,
  apply: z
    .record(
      valueName,
      z.record(nodeId, z.record(z.string(), z.unknown())).refine(...atMost(S.applyNodes, 'nodes')),
    )
    .optional(),
}).refine((axis) => axis.values.includes(axis.default), {
  message: 'the default must be one of the values',
  path: ['default'],
});

const slot = extensible({
  allow: z.array(z.enum(templateSlotElements)).min(1),
  default: z.array(node).max(S.slotDefault).optional(),
});

const responsiveRule = z.strictObject({
  hide: z.array(nodeId).max(S.responsiveNodes).optional(),
  gap: z
    .record(nodeId, z.enum(gaps))
    .refine(...atMost(S.responsiveNodes, 'nodes'))
    .optional(),
  columns: z
    .record(nodeId, z.number().int().min(1).max(S.columns))
    .refine(...atMost(S.responsiveNodes, 'nodes'))
    .optional(),
});

export const blockTemplateShape = extensible({
  version: z.literal(1),
  root: node,
  states: z.partialRecord(z.enum(blockStates), node).optional(),
  variants: z
    .record(name, variant)
    .refine(...atMost(S.variants, 'variants'))
    .optional(),
  tokens: z
    .record(name, tokenRef)
    .refine(...atMost(S.tokens, 'tokens'))
    .optional(),
  slots: z
    .record(name, slot)
    .refine(...atMost(S.slots, 'slots'))
    .optional(),
  responsive: z.partialRecord(z.enum(templateBreakpoints), responsiveRule).optional(),
});

/** The declarative tier's template: bounded by a pre-pass, then parsed. */
export const blockTemplate = z
  .unknown()
  .superRefine((value, ctx) => {
    const refused = templatePrePass(value);
    if (refused) ctx.addIssue({ code: 'custom', message: refused });
  })
  .pipe(blockTemplateShape) as unknown as z.ZodType<BlockTemplate>;

interface Scope {
  alias: string;
  list: string;
  parent: Scope | undefined;
}

type Resolved =
  | { kind: 'list'; canonical: string; field: BlockField }
  | { kind: 'item'; canonical: string; field: BlockField }
  | { kind: 'value'; canonical: string; type: string; prop?: boolean };

interface TemplateSpec {
  zones?: readonly string[] | undefined;
  events?: readonly string[] | undefined;
  states?: readonly string[] | undefined;
  texts?: Partial<Record<string, Record<string, string>>> | undefined;
  props?: { properties: Record<string, Record<string, unknown>> } | undefined;
}

const roots = new Set<string>([...blockFieldRoots, 'props']);

const nodeName = (n: TemplateNode) => (n.id ? `the ${n.type} ${n.id}` : `a ${n.type}`);

const lookup = (scope: Scope | undefined, name: string) => {
  for (let at = scope; at; at = at.parent) if (at.alias === name) return at;
  return undefined;
};

const analyse = (template: BlockTemplate, spec: TemplateSpec | undefined) => {
  const errors: ValidationError[] = [];
  const reads = new Set<string>();
  const keys = new Set<string>();
  const propsRead = new Set<string>();
  const statesUsed = new Set<string>();
  const literals: string[] = [];
  const fixed: ValidationError[] = [];
  const ids = new Map<string, TemplateNode>();
  let paths = 0;
  const fail = (at: string, message: string) => errors.push({ path: at, message });

  const resolve = (p: string, scope: Scope | undefined, at: string): Resolved | undefined => {
    if (++paths === L.paths + 1) fail(at, `a template reads at most ${L.paths} paths`);
    const segments = p.split('.');
    const head = segments[0] ?? '';
    const item = lookup(scope, head);
    if (!item && head === 'props') {
      const key = segments[1];
      const prop =
        segments.length === 2 && key && spec?.props && Object.hasOwn(spec.props.properties, key)
          ? spec.props.properties[key]
          : undefined;
      if (!prop) return void fail(at, `${p} is not a prop of the block`);
      propsRead.add(key as string);
      const type =
        prop.type === 'string' && prop.format === 'uri' ? 'url' : String(prop.type ?? 'string');
      return { kind: 'value', canonical: p, type, prop: true };
    }
    if (!item && !roots.has(head)) return void fail(at, `${p} is not a field a block may read`);
    const canonical = item ? [item.list, ...segments.slice(1)].join('.') : p;
    const field = fieldOf(canonical);
    if (!field) return void fail(at, `${p} is not a field a block may read`);
    const parts = canonical.split('.');
    const covered = item ? item.list.split('.').length : 0;
    for (let i = 1; i <= parts.length; i += 1) {
      const prefix = parts.slice(0, i).join('.');
      const outer = fieldOf(prefix);
      if (outer?.zones && spec?.zones?.some((zone) => !outer.zones?.includes(zone as never)))
        return void fail(at, `${p} is not given in every zone the block may stand in`);
      if (i < parts.length && i > covered && outer?.type === 'list')
        return void fail(at, `${p} reads an item of ${prefix} outside an each over it`);
    }
    reads.add(canonical);
    if (item && segments.length === 1)
      return field.of === 'string'
        ? { kind: 'value', canonical, type: 'string' }
        : { kind: 'item', canonical, field };
    return field.type === 'list'
      ? { kind: 'list', canonical, field }
      : { kind: 'value', canonical, type: field.type };
  };

  const value = (p: string, scope: Scope | undefined, at: string) => {
    const found = resolve(p, scope, at);
    if (found && found.kind !== 'value')
      fail(at, `${p} is a list, so it cannot stand where one value is needed`);
    return found?.kind === 'value' ? found : undefined;
  };

  const list = (p: string, scope: Scope | undefined, at: string) => {
    const found = resolve(p, scope, at);
    if (found && found.kind !== 'list') fail(at, `${p} is not a list`);
    return found?.kind === 'list' ? found : undefined;
  };

  const textKeyIn = (key: string, at: string) => {
    const nb = spec?.texts?.nb ?? {};
    keys.add(key);
    if (spec && !Object.hasOwn(nb, key)) fail(at, `${key} is not a text in bokmål`);
  };

  const part = (one: TextPart, scope: Scope | undefined, at: string) => {
    if (typeof one === 'string') return void (one.trim() && literals.push(at));
    if ('t' in one) {
      const args = one.args ?? {};
      if (Object.hasOwn(args, 'count') && typeof args.count === 'object') {
        textKeyIn(`${one.t}.one`, `${at}.t`);
        textKeyIn(`${one.t}.other`, `${at}.t`);
      } else textKeyIn(one.t, `${at}.t`);
      for (const [name, arg] of Object.entries(args)) {
        if (typeof arg === 'string') value(arg, scope, `${at}.args.${name}`);
        else list(arg.count, scope, `${at}.args.${name}.count`);
      }
    } else if ('bind' in one) {
      const found = value(one.bind, scope, `${at}.bind`);
      if (found && one.format === 'date' && found.type !== 'date')
        fail(`${at}.format`, `${one.bind} is not a date`);
      if (found && one.format === 'number' && found.type !== 'number')
        fail(`${at}.format`, `${one.bind} is not a number`);
    } else list(one.count, scope, `${at}.count`);
  };

  const textOf = (t: TemplateText, scope: Scope | undefined, at: string) => {
    if (Array.isArray(t)) t.forEach((one, i) => part(one, scope, `${at}[${i}]`));
    else part(t, scope, at);
  };

  const hrefOf = (h: TemplateHref, scope: Scope | undefined, at: string, node: string) => {
    if (typeof h === 'object' && 'bind' in h) {
      const found = value(h.bind, scope, `${at}.bind`);
      if (found && found.type !== 'url') fail(`${at}.bind`, `${h.bind} is not an address`);
      if (found?.prop) addressDefault(found.canonical.slice('props.'.length), `${at}.bind`);
    } else
      fixed.push({
        path: at,
        message: `${node} has a fixed address in href; bind it to an address prop, such as props.link, so a service can change it`,
      });
  };

  const addressDefault = (key: string, at: string) => {
    const given = spec?.props?.properties[key]?.default;
    if (
      given !== undefined &&
      !(typeof given === 'string' && (isHttpsAddress(given) || isSitePath(given)))
    )
      fail(at, `the default of ${key} is not an https address or a path on the site`);
  };

  const propText = (p: string, scope: Scope | undefined, at: string) => {
    const found = value(p, scope, at);
    if (found && found.type !== 'string') fail(at, `${p} is not a text prop`);
  };

  const event = (a: TemplateAction, scope: Scope | undefined, at: string, node: string) => {
    if (spec && !(spec.events ?? []).includes(a.name))
      fail(`${at}.name`, `${a.name} is not one of the events the block declares`);
    if (a.name === 'ask') textOf(a.question, scope, `${at}.question`);
    if (a.name === 'notify' || a.name === 'copy') textOf(a.text, scope, `${at}.text`);
    if (a.name === 'copy' && a.done) textOf(a.done, scope, `${at}.done`);
    if (a.name === 'open-document') {
      const found = value(a.source, scope, `${at}.source`);
      if (found && found.canonical !== 'sources.index')
        fail(`${at}.source`, 'open-document names the index of a source');
    }
    if (a.name === 'set-filter' && typeof a.values === 'string') {
      const found = resolve(a.values, scope, `${at}.values`);
      const isText = found?.kind === 'value' && found.prop === true && found.type === 'string';
      if (found && !isText && !(found.kind === 'list' && found.field.of === 'string'))
        fail(`${at}.values`, `${a.values} is not a list of texts`);
    }
    const fixedIn = (field: string) =>
      fixed.push({
        path: `${at}.${field}`,
        message: `${node} sends a fixed ${field} in ${a.name}; take it from a prop, such as props.${field}, so a service can change it`,
      });
    if (a.name === 'set-filter') {
      if (templatePropPathPattern.test(a.field)) propText(a.field, scope, `${at}.field`);
      else fixedIn('field');
      if (typeof a.values !== 'string' && a.values.length > 0) fixedIn('values');
    }
    if (a.name === 'ask' && a.mode !== undefined) {
      if (templatePropPathPattern.test(a.mode)) propText(a.mode, scope, `${at}.mode`);
      else fixedIn('mode');
    }
    if (a.name === 'open-page') {
      if (templatePropPathPattern.test(a.page)) propText(a.page, scope, `${at}.page`);
      else fixedIn('page');
    }
  };

  const stateIn = (state: string, at: string) => {
    statesUsed.add(state);
    if (spec && !(spec.states ?? []).includes(state))
      fail(at, `${state} is not one of the states the block declares`);
  };

  const conditionOf = (c: TemplateCondition, scope: Scope | undefined, at: string) => {
    let current = c;
    let where = at;
    for (let depth = 1; ; depth += 1) {
      if (depth > L.conditionDepth)
        return fail(where, `a condition nests at most ${L.conditionDepth} deep`);
      if ('not' in current) {
        current = current.not;
        where = `${where}.not`;
        continue;
      }
      if ('exists' in current) resolve(current.exists, scope, `${where}.exists`);
      else if ('empty' in current) resolve(current.empty, scope, `${where}.empty`);
      else if ('equals' in current) value(current.equals[0], scope, `${where}.equals[0]`);
      else stateIn(current.state, `${where}.state`);
      return;
    }
  };

  const bind = (name: string, listPath: string, scope: Scope | undefined, at: string) => {
    if (roots.has(name)) {
      fail(at, `${name} is the name of a field, so it cannot name an item`);
      return scope;
    }
    if (lookup(scope, name)) fail(at, `${name} already names an item here`);
    return { alias: name, list: listPath, parent: scope };
  };

  const tokens = template.tokens ?? {};
  const tokenGroup = (value: string): TemplateTokenGroup | string => {
    if (isStyleLiteral(value))
      return `${value} is a value, not a token; name a Designsystemet token such as size.4`;
    const alias = value.includes('.')
      ? value
      : Object.hasOwn(tokens, value)
        ? tokens[value]
        : undefined;
    if (alias === undefined)
      return `${value} is not a Designsystemet token or one of the template's tokens`;
    if (!isTemplateToken(alias)) return `${alias} is not a Designsystemet token`;
    return alias.slice(0, alias.indexOf('.'));
  };
  const isGroup = (found: string): found is TemplateTokenGroup =>
    Object.hasOwn(templateTokens, found);

  const lookOf = (n: TemplateNode, at: string) => {
    for (const [property, value] of Object.entries(n.look ?? {})) {
      const rule = templateLook[property as TemplateLookProperty];
      const where = `${at}.look.${property}`;
      if (!(rule.on as readonly string[]).includes(n.type)) {
        fail(where, `a ${n.type} takes no ${property}`);
        continue;
      }
      const found = tokenGroup(String(value));
      if (!isGroup(found)) fail(where, found);
      else if (found !== rule.group)
        fail(where, `${property} takes a ${rule.group} token, not ${String(value)}`);
    }
  };

  const maxOf = (m: unknown, at: string) => {
    if (typeof m !== 'object' || m === null || !('prop' in m)) return;
    const key = String(m.prop);
    const prop =
      spec?.props && Object.hasOwn(spec.props.properties, key)
        ? spec.props.properties[key]
        : undefined;
    if (spec && !(prop && (prop.type === 'integer' || prop.type === 'number')))
      fail(`${at}.max.prop`, `${key} is not a number prop of the block`);
    else propsRead.add(key);
  };

  if (templateDrawn(template) > L.drawn)
    fail('spec.template', `a template draws at most ${L.drawn} elements once its lists repeat`);
  type Entry = {
    node: TemplateNode;
    at: string;
    scope: Scope | undefined;
    nested: number;
    depth: number;
    inSlot: boolean;
  };
  const stack: Entry[] = [];
  const push = (
    nodes: TemplateNode[],
    at: string,
    from: Entry,
    scope = from.scope,
    nested = from.nested,
  ) =>
    nodes.forEach((child, i) =>
      stack.push({
        node: child,
        at: `${at}[${i}]`,
        scope,
        nested,
        depth: from.depth + 1,
        inSlot: from.inSlot,
      }),
    );
  const top = (n: TemplateNode, at: string): Entry => ({
    node: n,
    at,
    scope: undefined,
    nested: 0,
    depth: 1,
    inSlot: false,
  });

  stack.push(top(template.root, 'spec.template.root'));
  for (const [state, branch] of Object.entries(template.states ?? {})) {
    stateIn(state, `spec.template.states.${state}`);
    if (branch) stack.push(top(branch, `spec.template.states.${state}`));
  }
  const placed = new Set<string>();
  const slots = template.slots ?? {};

  while (stack.length > 0) {
    const entry = stack.pop() as Entry;
    const { node: n, at, scope, nested } = entry;
    if (entry.depth > L.depth) {
      fail(at, `a template nests at most ${L.depth} nodes deep`);
      continue;
    }
    if (n.id !== undefined) {
      if (ids.has(n.id)) fail(`${at}.id`, `${n.id} names another node too; a node id is used once`);
      else ids.set(n.id, n);
    }
    lookOf(n, at);
    switch (n.type) {
      case 'stack':
      case 'row':
      case 'card':
        push(n.children, `${at}.children`, entry);
        break;
      case 'details':
        textOf(n.summary, scope, `${at}.summary`);
        push(n.children, `${at}.children`, entry);
        break;
      case 'heading':
      case 'paragraph':
      case 'tag':
      case 'alert':
        textOf(n.text, scope, `${at}.text`);
        break;
      case 'list':
        push(n.items, `${at}.items`, entry);
        break;
      case 'link':
        hrefOf(n.href, scope, `${at}.href`, nodeName(n));
        textOf(n.text, scope, `${at}.text`);
        break;
      case 'button':
        textOf(n.text, scope, `${at}.text`);
        event(n.event, scope, `${at}.event`, nodeName(n));
        break;
      case 'icon':
        if (n.label) textOf(n.label, scope, `${at}.label`);
        break;
      case 'keyValue':
        n.items.forEach((item, i) => {
          textOf(item.key, scope, `${at}.items[${i}].key`);
          textOf(item.value, scope, `${at}.items[${i}].value`);
        });
        break;
      case 'each':
      case 'table': {
        const over = n.type === 'each' ? n.of : n.rows;
        const where = `${at}.${n.type === 'each' ? 'of' : 'rows'}`;
        maxOf(n.max, at);
        if (nested + 1 > L.listNesting) {
          fail(at, `each and table nest at most ${L.listNesting} deep`);
          break;
        }
        const found = list(over, scope, where);
        if (!found) break;
        const inner = bind(n.as, found.canonical, scope, `${at}.as`);
        if (n.type === 'each') push(n.children, `${at}.children`, entry, inner, nested + 1);
        else
          n.columns.forEach((column, i) => {
            textOf(column.header, scope, `${at}.columns[${i}].header`);
            stack.push({
              node: column.cell,
              at: `${at}.columns[${i}].cell`,
              scope: inner,
              nested: nested + 1,
              depth: entry.depth + 1,
              inSlot: entry.inSlot,
            });
          });
        break;
      }
      case 'if':
        conditionOf(n.when, scope, `${at}.when`);
        push(n.then, `${at}.then`, entry);
        if (n.else) push(n.else, `${at}.else`, entry);
        break;
      case 'slot': {
        const own = Object.hasOwn(slots, n.name) ? slots[n.name] : undefined;
        if (entry.inSlot) fail(at, 'a slot cannot stand in the default of another slot');
        else if (!own) fail(`${at}.name`, `${n.name} is not one of the template's slots`);
        else if (placed.has(n.name)) fail(`${at}.name`, `the slot ${n.name} is placed once`);
        else {
          placed.add(n.name);
          const where = `spec.template.slots.${n.name}.default`;
          (own.default ?? []).forEach((child, i) => {
            if (!(own.allow as readonly string[]).includes(child.type))
              fail(`${where}[${i}].type`, `the slot ${n.name} does not take a ${child.type}`);
          });
          push(own.default ?? [], where, { ...entry, inSlot: true });
        }
        break;
      }
      case 'menu':
        textOf(n.label, scope, `${at}.label`);
        n.items.forEach((item, i) => {
          textOf(item.text, scope, `${at}.items[${i}].text`);
          event(item.event, scope, `${at}.items[${i}].event`, nodeName(n));
        });
        break;
      case 'divider':
      case 'skeleton':
        break;
    }
  }

  for (const slotName of Object.keys(slots))
    if (!placed.has(slotName))
      fail(`spec.template.slots.${slotName}`, `the slot ${slotName} is not placed in the template`);

  for (const [tokenName, value] of Object.entries(tokens)) {
    const where = `spec.template.tokens.${tokenName}`;
    if (isStyleLiteral(value))
      fail(where, `${value} is a value, not a token; name a Designsystemet token such as size.4`);
    else if (!isTemplateToken(value)) fail(where, `${value} is not a Designsystemet token`);
  }

  for (const [axis, variant] of Object.entries(template.variants ?? {})) {
    const where = `spec.template.variants.${axis}`;
    const prop =
      spec?.props && Object.hasOwn(spec.props.properties, axis)
        ? spec.props.properties[axis]
        : undefined;
    const choices = Array.isArray(prop?.enum) ? (prop.enum as unknown[]) : [];
    if (
      prop &&
      !(
        prop.type === 'string' &&
        choices.length === variant.values.length &&
        variant.values.every((value) => choices.includes(value))
      )
    )
      fail(
        where,
        `${axis} is a prop too, so it must be a text prop whose enum is the variant's values`,
      );
    for (const [value, nodes] of Object.entries(variant.apply ?? {})) {
      if (!variant.values.includes(value)) {
        fail(`${where}.apply.${value}`, `${value} is not one of the values of ${axis}`);
        continue;
      }
      for (const [id, attrs] of Object.entries(nodes)) {
        const at = `${where}.apply.${value}.${id}`;
        const target = ids.get(id);
        if (!target) {
          fail(at, `${id} is not the id of a node in the template`);
          continue;
        }
        const schema = variantAttributes[target.type];
        const checked = schema?.safeParse(attrs);
        if (!checked?.success) {
          fail(
            at,
            `a variant sets only the look of a ${target.type}: ${Object.keys(attrs).join(', ')} is not allowed`,
          );
          continue;
        }
        if (attrs.look) lookOf({ type: target.type, look: attrs.look } as TemplateNode, at);
      }
    }
  }

  for (const breakpoint of templateBreakpoints) {
    const rule = template.responsive?.[breakpoint];
    if (!rule) continue;
    const where = `spec.template.responsive.${breakpoint}`;
    (rule.hide ?? []).forEach((id, i) => {
      const target = ids.get(id);
      if (!target) fail(`${where}.hide[${i}]`, `${id} is not the id of a node in the template`);
      else if (target.type === 'each' || target.type === 'if' || target.type === 'slot')
        fail(`${where}.hide[${i}]`, `a ${target.type} draws no element of its own to hide`);
    });
    for (const verb of ['gap', 'columns'] as const)
      for (const id of Object.keys(rule[verb] ?? {})) {
        const target = ids.get(id);
        if (!target)
          fail(`${where}.${verb}.${id}`, `${id} is not the id of a node in the template`);
        else if (target.type !== 'stack' && target.type !== 'row')
          fail(
            `${where}.${verb}.${id}`,
            `${verb} applies to a stack or a row, not a ${target.type}`,
          );
      }
  }

  return { errors, reads, keys, propsRead, statesUsed, literals, fixed };
};

/** Every rule of the declarative tier: bindings in the field list, declared events, states and texts, the limits. */
export const checkBlockTemplate = (
  spec: TemplateSpec & { template?: BlockTemplate | undefined },
): ValidationError[] =>
  spec.template
    ? analyse(spec.template, spec).errors
    : [{ path: 'spec.template', message: 'a declarative block has a template' }];

export const fixedValueProblems = (
  spec: TemplateSpec & { template?: BlockTemplate | undefined },
): ValidationError[] => (spec.template ? analyse(spec.template, spec).fixed : []);

/** The canonical field paths a template reads, a list left out when a field under it is read. */
export const templateReads = (template: BlockTemplate | undefined): string[] => {
  if (!template) return [];
  const all = [...analyse(template, undefined).reads];
  return all.filter((p) => !all.some((other) => other.startsWith(`${p}.`))).sort();
};

export const blockLintRules = ['no-literals', 'text-keys', 'props-used', 'states-present'] as const;

export type BlockLintRule = (typeof blockLintRules)[number];

export interface BlockLint {
  rule: BlockLintRule;
  path: string;
  message: string;
}

export const lintBlockTemplate = (
  spec: TemplateSpec & { template?: BlockTemplate | undefined },
): BlockLint[] => {
  if (!spec.template) return [];
  const found = analyse(spec.template, spec);
  const lint: BlockLint[] = [];
  const add = (rule: BlockLintRule, path: string, message: string) =>
    lint.push({ rule, path, message });
  for (const at of found.literals)
    add('no-literals', at, 'a literal text cannot be translated; put it in texts');
  const texts = spec.texts ?? {};
  for (const [language, own] of Object.entries(texts)) {
    if (!own) continue;
    if (language !== 'nb')
      for (const key of found.keys)
        if (!Object.hasOwn(own, key))
          add('text-keys', `spec.texts.${language}`, `${key} has no text in ${language}`);
    for (const key of Object.keys(own))
      if (!found.keys.has(key))
        add('text-keys', `spec.texts.${language}.${key}`, `${key} is not used by the template`);
  }
  const axes = new Set(Object.keys(spec.template.variants ?? {}));
  for (const key of Object.keys(spec.props?.properties ?? {}))
    if (!found.propsRead.has(key) && !axes.has(key))
      add('props-used', `spec.props.properties.${key}`, `${key} is not used by the template`);
  for (const state of spec.states ?? [])
    if (state !== 'filled' && !found.statesUsed.has(state))
      add('states-present', 'spec.template.states', `${state} has no node in the template`);
  return lint;
};
