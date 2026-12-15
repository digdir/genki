import {
  Alert,
  Button,
  Card,
  Details,
  Divider,
  Dropdown,
  Heading,
  Link,
  List,
  Paragraph,
  Skeleton,
  Table,
  Tag,
} from '@digdir/designsystemet-react';
import {
  isTemplateToken,
  templateBreakpoints,
  templateLimits,
  templateLook,
  templateFilterFieldPattern,
  templateModePattern,
  templatePagePattern,
  templatePropPathPattern,
  templateSpecLimits,
  templateVariantAttributes,
  type BlockTemplate,
  type TemplateAction,
  type TemplateLookProperty,
  type TemplateMax,
  type TemplateCondition,
  type TemplateEvent,
  type TemplateNode,
  type TemplateText,
} from '@genai/contracts/block-template';
import type { BlockState, BlockTexts } from '@genai/contracts/blocks';
import { useState, type ReactNode } from 'react';
import { templateIconComponents } from './icons.js';
import {
  hrefOf,
  listAt,
  plainFromMarkdown,
  textOf,
  valueAt,
  type BlockLocale,
  type Scope,
} from './text.js';

export interface DrawContext {
  texts: BlockTexts | undefined;
  locale: BlockLocale;
  state: BlockState;
  onEvent: (event: TemplateEvent) => void;
  template: BlockTemplate;
  applied: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  inSlot?: boolean;
}

const variantKeys = new Set<string>(templateVariantAttributes);

export const appliedVariants = (
  template: BlockTemplate,
  chosen: Readonly<Record<string, unknown>>,
): Map<string, Record<string, unknown>> => {
  const applied = new Map<string, Record<string, unknown>>();
  for (const [axis, variant] of Object.entries(template.variants ?? {})) {
    const wanted = Object.hasOwn(chosen, axis) ? chosen[axis] : undefined;
    const value =
      typeof wanted === 'string' && variant.values.includes(wanted) ? wanted : variant.default;
    const nodes = variant.apply && Object.hasOwn(variant.apply, value) ? variant.apply[value] : {};
    for (const [id, attrs] of Object.entries(nodes ?? {})) {
      const own = Object.fromEntries(Object.entries(attrs).filter(([key]) => variantKeys.has(key)));
      const before = applied.get(id) ?? {};
      const look = { ...(before.look as object), ...(own.look as object) };
      applied.set(id, { ...before, ...own, ...(Object.keys(look).length > 0 ? { look } : {}) });
    }
  }
  return applied;
};

const withVariant = (node: TemplateNode, ctx: DrawContext): TemplateNode => {
  const found = node.id === undefined ? undefined : ctx.applied.get(node.id);
  if (!found) return node;
  const { rows, ...attrs } = found;
  const look = { ...node.look, ...(attrs.look as object) };
  return {
    ...node,
    ...attrs,
    ...(node.type === 'skeleton' && rows !== undefined ? { rows } : {}),
    look,
  } as TemplateNode;
};

const lookAttribute = {
  gap: 'data-space',
  padding: 'data-pad',
  radius: 'data-radius',
  shadow: 'data-shadow',
  color: 'data-color',
} as const;

const marksOf = (node: TemplateNode, ctx: DrawContext): Record<string, string> => {
  const marks: Record<string, string> = {};
  if (node.id !== undefined) marks['data-node'] = node.id;
  const tokens = ctx.template.tokens ?? {};
  for (const [property, value] of Object.entries(node.look ?? {})) {
    const rule = templateLook[property as TemplateLookProperty] as
      (typeof templateLook)[TemplateLookProperty] | undefined;
    if (!rule || !(rule.on as readonly string[]).includes(node.type)) continue;
    const alias = value.includes('.') ? value : Object.hasOwn(tokens, value) ? tokens[value] : '';
    if (!isTemplateToken(alias) || !alias.startsWith(`${rule.group}.`)) continue;
    marks[lookAttribute[property as TemplateLookProperty]] = alias.slice(rule.group.length + 1);
  }
  if (node.id === undefined) return marks;
  for (const breakpoint of templateBreakpoints) {
    const rule = ctx.template.responsive?.[breakpoint];
    if (!rule) continue;
    if (rule.hide?.includes(node.id)) marks[`data-${breakpoint}-hide`] = 'true';
    const gap = rule.gap && Object.hasOwn(rule.gap, node.id) ? rule.gap[node.id] : undefined;
    if (gap) marks[`data-${breakpoint}-gap`] = gap;
    const columns =
      rule.columns && Object.hasOwn(rule.columns, node.id) ? rule.columns[node.id] : undefined;
    if (typeof columns === 'number') marks[`data-${breakpoint}-columns`] = String(columns);
  }
  return marks;
};

const withItem = (scope: Scope, alias: string, item: unknown): Scope => ({
  ...scope,
  items: new Map(scope.items).set(alias, item),
});

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

const holds = (
  condition: TemplateCondition,
  scope: Scope,
  state: BlockState,
  depth = 0,
): boolean => {
  if (depth > templateLimits.conditionDepth) return false;
  if ('not' in condition) return !holds(condition.not, scope, state, depth + 1);
  if ('exists' in condition) return !isEmpty(valueAt(condition.exists, scope));
  if ('empty' in condition) return isEmpty(valueAt(condition.empty, scope));
  if ('equals' in condition) return valueAt(condition.equals[0], scope) === condition.equals[1];
  return condition.state === state;
};

const rowsOf = (max: TemplateMax | undefined, scope: Scope) => {
  if (typeof max === 'number') return max;
  const set = max && Object.hasOwn(scope.props, max.prop) ? Number(scope.props[max.prop]) : NaN;
  return Number.isInteger(set) && set >= 1 ? set : templateLimits.eachDefault;
};

const itemsOf = (path: string, max: TemplateMax | undefined, scope: Scope) =>
  listAt(path, scope).slice(0, Math.min(rowsOf(max, scope), templateLimits.eachMax));

const fromProp = (value: string, scope: Scope): unknown =>
  templatePropPathPattern.test(value) ? valueAt(value, scope) : value;

const eventOf = (
  action: TemplateAction,
  scope: Scope,
  ctx: DrawContext,
): TemplateEvent | undefined => {
  const text = (t: TemplateText) => textOf(t, scope, ctx.texts, ctx.locale);
  switch (action.name) {
    case 'ask': {
      const question = text(action.question).trim();
      const mode = action.mode === undefined ? undefined : fromProp(action.mode, scope);
      return question
        ? {
            name: 'ask',
            question,
            ...(typeof mode === 'string' && templateModePattern.test(mode) ? { mode } : {}),
          }
        : undefined;
    }
    case 'notify':
      return { name: 'notify', text: text(action.text) };
    case 'copy': {
      const format = action.format ?? 'plain';
      const raw = text(action.text);
      const done = action.done ? text(action.done) : '';
      return {
        name: 'copy',
        text: format === 'plain' ? plainFromMarkdown(raw) : raw,
        format,
        ...(done ? { done } : {}),
      };
    }
    case 'open-page': {
      const page = fromProp(action.page, scope);
      return typeof page === 'string' && templatePagePattern.test(page)
        ? { name: 'open-page', page }
        : undefined;
    }
    case 'open-document': {
      const index = valueAt(action.source, scope);
      return typeof index === 'number' ? { name: 'open-document', index } : undefined;
    }
    case 'set-filter': {
      const field = fromProp(action.field, scope);
      const found =
        typeof action.values === 'string' ? valueAt(action.values, scope) : action.values;
      const values = Array.isArray(found)
        ? found
        : typeof found === 'string' && found
          ? [found]
          : [];
      return typeof field === 'string' && templateFilterFieldPattern.test(field)
        ? {
            name: 'set-filter',
            field,
            values: values.filter((v): v is string => typeof v === 'string'),
          }
        : undefined;
    }
  }
};

const gapOf = (gap: string | undefined) => (gap && gap !== 'md' ? { 'data-gap': gap } : {});

const Menu = ({
  label,
  variant,
  items,
  marks,
}: {
  label: string;
  variant: 'primary' | 'secondary' | 'tertiary';
  items: { text: string; choose: () => void }[];
  marks: Record<string, string>;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <Dropdown.TriggerContext>
      <Dropdown.Trigger variant={variant} data-size="sm" {...marks}>
        {label}
      </Dropdown.Trigger>
      <Dropdown
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        data-size="sm"
      >
        <Dropdown.List>
          {items.map((item, i) => (
            <Dropdown.Item key={i}>
              <Dropdown.Button
                onClick={() => {
                  setOpen(false);
                  item.choose();
                }}
              >
                {item.text}
              </Dropdown.Button>
            </Dropdown.Item>
          ))}
        </Dropdown.List>
      </Dropdown>
    </Dropdown.TriggerContext>
  );
};

/** One node of a template, drawn with its Designsystemet component. */
export const Node = ({
  node: raw,
  scope,
  ctx,
  depth,
}: {
  node: TemplateNode;
  scope: Scope;
  ctx: DrawContext;
  depth: number;
}): ReactNode => {
  if (depth > templateLimits.depth) return null;
  const node = withVariant(raw, ctx);
  const marks = marksOf(node, ctx);
  const text = (t: TemplateText) => textOf(t, scope, ctx.texts, ctx.locale);
  const children = (nodes: TemplateNode[], inner: Scope = scope) =>
    nodes.map((child, i) => (
      <Node key={i} node={child} scope={inner} ctx={ctx} depth={depth + 1} />
    ));
  switch (node.type) {
    case 'stack':
      return (
        <div className="uib-declarative-stack" {...gapOf(node.gap)} {...marks}>
          {children(node.children)}
        </div>
      );
    case 'row':
      return (
        <div
          className="uib-declarative-row"
          {...gapOf(node.gap)}
          {...(node.wrap ? { 'data-wrap': 'true' } : {})}
          {...(node.align ? { 'data-align': node.align } : {})}
          {...marks}
        >
          {children(node.children)}
        </div>
      );
    case 'card':
      return (
        <Card data-variant={node.variant ?? 'default'} {...marks}>
          {children(node.children)}
        </Card>
      );
    case 'details':
      return (
        <Details {...(node.open ? { defaultOpen: true } : {})} {...marks}>
          <Details.Summary>{text(node.summary)}</Details.Summary>
          <Details.Content>{children(node.children)}</Details.Content>
        </Details>
      );
    case 'heading':
      return (
        <Heading level={node.level} data-size={node.size ?? 'xs'} {...marks}>
          {text(node.text)}
        </Heading>
      );
    case 'paragraph':
      return (
        <Paragraph
          data-size={node.size ?? 'md'}
          {...(node.variant === 'subtle' ? { className: 'uib-declarative-subtle' } : {})}
          {...marks}
        >
          {text(node.text)}
        </Paragraph>
      );
    case 'list': {
      const Of = node.ordered ? List.Ordered : List.Unordered;
      return (
        <Of {...marks}>
          {node.items.flatMap((item, i) =>
            item.type === 'each'
              ? itemsOf(item.of, item.max, scope).map((one, j) => (
                  <List.Item key={`${i}-${j}`}>
                    {children(item.children, withItem(scope, item.as, one))}
                  </List.Item>
                ))
              : [<List.Item key={i}>{children([item])}</List.Item>],
          )}
        </Of>
      );
    }
    case 'link': {
      const href = hrefOf(node.href, scope);
      const label = text(node.text);
      if (!href) return <span {...marks}>{label}</span>;
      return href.startsWith('https://') ? (
        <Link href={href} rel="noopener noreferrer" target="_blank" {...marks}>
          {label}
        </Link>
      ) : (
        <Link href={href} {...marks}>
          {label}
        </Link>
      );
    }
    case 'button':
      return (
        <Button
          type="button"
          variant={node.variant ?? 'secondary'}
          data-size="sm"
          {...marks}
          onClick={() => {
            const event = eventOf(node.event, scope, ctx);
            if (event) ctx.onEvent(event);
          }}
        >
          {text(node.text)}
        </Button>
      );
    case 'tag':
      return (
        <Tag {...marks} data-color={node.color ?? 'neutral'}>
          {text(node.text)}
        </Tag>
      );
    case 'alert':
      return (
        <Alert {...marks} data-color={node.color}>
          {text(node.text)}
        </Alert>
      );
    case 'divider':
      return <Divider {...marks} />;
    case 'icon': {
      const Icon = templateIconComponents[node.name];
      if (!Icon) return null;
      const label = node.label ? text(node.label) : '';
      return label ? (
        <Icon className="uib-declarative-icon" title={label} role="img" aria-label={label} />
      ) : (
        <Icon className="uib-declarative-icon" aria-hidden />
      );
    }
    case 'table':
      return (
        <Table data-size="sm" {...marks}>
          <Table.Head>
            <Table.Row>
              {node.columns.map((column, i) => (
                <Table.HeaderCell key={i}>{text(column.header)}</Table.HeaderCell>
              ))}
            </Table.Row>
          </Table.Head>
          <Table.Body>
            {itemsOf(node.rows, node.max, scope).map((row, i) => (
              <Table.Row key={i}>
                {node.columns.map((column, j) => (
                  <Table.Cell key={j}>
                    {children([column.cell], withItem(scope, node.as, row))}
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      );
    case 'keyValue':
      return (
        <dl className="uib-declarative-key-value" {...marks}>
          {node.items.map((item, i) => (
            <div key={i}>
              <dt>{text(item.key)}</dt>
              <dd>{text(item.value)}</dd>
            </div>
          ))}
        </dl>
      );
    case 'each':
      return (
        <>
          {itemsOf(node.of, node.max, scope).flatMap((one, i) =>
            node.children.map((child, j) => (
              <Node
                key={`${i}-${j}`}
                node={child}
                scope={withItem(scope, node.as, one)}
                ctx={ctx}
                depth={depth + 1}
              />
            )),
          )}
        </>
      );
    case 'if':
      return <>{children(holds(node.when, scope, ctx.state) ? node.then : (node.else ?? []))}</>;
    case 'menu':
      return (
        <Menu
          label={text(node.label)}
          variant={node.variant ?? 'secondary'}
          marks={marks}
          items={node.items.map((item) => ({
            text: text(item.text),
            choose: () => {
              const event = eventOf(item.event, scope, ctx);
              if (event) ctx.onEvent(event);
            },
          }))}
        />
      );
    case 'skeleton': {
      const rows = Math.min(Math.max(node.rows ?? 1, 1), templateSpecLimits.skeletonRows);
      const variant = node.variant ?? 'text';
      return (
        <div className="uib-declarative-skeleton" {...marks}>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i}>
              <Skeleton variant={variant} {...(variant === 'text' ? { width: 40 } : {})} />
            </div>
          ))}
        </div>
      );
    }
    case 'slot': {
      const slots = ctx.template.slots;
      const own = slots && Object.hasOwn(slots, node.name) ? slots[node.name] : undefined;
      if (ctx.inSlot || !own?.default) return null;
      const inner = { ...ctx, inSlot: true };
      return (
        <>
          {own.default.map((child, i) => (
            <Node key={i} node={child} scope={scope} ctx={inner} depth={depth + 1} />
          ))}
        </>
      );
    }
    default:
      return null;
  }
};
