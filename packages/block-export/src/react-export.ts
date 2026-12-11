import {
  templateLimits,
  type BlockTemplate,
  type TemplateIcon,
  type TemplateMax,
  type TemplateNode,
} from '@genai/contracts/block-template';
import { propDefaults, type BlockProps, type BlockTexts } from '@genai/contracts/blocks';
import { runtimeSource } from './runtime.js';

export const iconExports: Record<TemplateIcon, string> = {
  'information-square': 'InformationSquareIcon',
  'exclamationmark-triangle': 'ExclamationmarkTriangleIcon',
  'checkmark-circle': 'CheckmarkCircleIcon',
  'x-mark-octagon': 'XMarkOctagonIcon',
  'questionmark-circle': 'QuestionmarkCircleIcon',
  'file-text': 'FileTextIcon',
  'file-search': 'FileSearchIcon',
  book: 'BookIcon',
  link: 'LinkIcon',
  'external-link': 'ExternalLinkIcon',
  chat: 'ChatIcon',
  robot: 'RobotIcon',
  calendar: 'CalendarIcon',
  clock: 'ClockIcon',
  bookmark: 'BookmarkIcon',
  star: 'StarIcon',
  tag: 'TagIcon',
  person: 'PersonIcon',
  buildings3: 'Buildings3Icon',
};

export interface ExportableBlock {
  metadata?: { id?: unknown; name?: unknown };
  spec?: {
    tier?: unknown;
    states?: unknown;
    texts?: BlockTexts;
    props?: BlockProps;
    template?: BlockTemplate;
  };
}

export interface ReactExport {
  fileName: string;
  componentName: string;
  source: string;
}

const propertyKey = (key: string) =>
  key === '__proto__'
    ? '["__proto__"]'
    : /^[A-Za-z_$][\w$]*$/.test(key)
      ? key
      : JSON.stringify(key);

const literal = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter((entry) => entry[1] !== undefined);
    return entries.length === 0
      ? '{}'
      : `{ ${entries.map(([key, inner]) => `${propertyKey(key)}: ${literal(inner)}`).join(', ')} }`;
  }
  return String(JSON.stringify(value));
};

export const componentNameOf = (id: string) => {
  const name = id
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return /^[A-Z]/.test(name) ? name : `Block${name}`;
};

const capped = (max: TemplateMax | undefined, scope: string) =>
  typeof max === 'object'
    ? `Math.min(rowsOf(${literal(max.prop)}, ${scope}) ?? ${templateLimits.eachDefault}, ${templateLimits.eachMax})`
    : String(Math.min(max ?? templateLimits.eachDefault, templateLimits.eachMax));

const textsLiteral = (texts: BlockTexts | undefined) => {
  const languages = Object.entries(texts ?? {}).filter(
    (entry): entry is [string, Record<string, string>] =>
      typeof entry[1] === 'object' && entry[1] !== null,
  );
  if (languages.length === 0) return '{}';
  const lines = languages.flatMap(([language, entries]) => [
    `  ${propertyKey(language)}: {`,
    ...Object.entries(entries).map(([key, text]) => `    ${propertyKey(key)}: ${literal(text)},`),
    '  },',
  ]);
  return ['{', ...lines, '}'].join('\n');
};

const gapAttr = (gap: string | undefined) =>
  gap && gap !== 'md' ? ` data-gap={${literal(gap)}}` : '';

const indent = (lines: string[], by = 2) =>
  lines.map((line) => (line === '' ? line : `${' '.repeat(by)}${line}`));

const wrap = (open: string, children: string[], close: string) =>
  children.length === 0 ? [`${open}${close}`] : [open, ...indent(children), close];

const fragment = (children: string[]) => wrap('<>', children, '</>');

class Writer {
  readonly components = new Set<string>();
  readonly icons = new Set<string>();
  #scopes = 0;

  newScope() {
    this.#scopes += 1;
    return `scope${this.#scopes}`;
  }

  text(text: unknown, scope: string) {
    return `{textOf(${literal(text)}, ${scope}, locale)}`;
  }

  use(component: string) {
    this.components.add(component);
    return component;
  }

  nodes(nodes: TemplateNode[], scope: string): string[] {
    return nodes.flatMap((node) => this.node(node, scope));
  }

  each(
    of: string,
    as: string,
    max: TemplateMax | undefined,
    scope: string,
    body: (inner: string) => string[],
  ) {
    const inner = this.newScope();
    return [
      `{listAt(${literal(of)}, ${scope}).slice(0, ${capped(max, scope)}).map((item, i) => {`,
      `  const ${inner} = withItem(${scope}, ${literal(as)}, item);`,
      '  return (',
      ...indent(body(inner), 4),
      '  );',
      '})}',
    ];
  }

  node(node: TemplateNode, scope: string): string[] {
    switch (node.type) {
      case 'stack':
        return wrap(
          `<div className="uib-declarative-stack"${gapAttr(node.gap)}>`,
          this.nodes(node.children, scope),
          '</div>',
        );
      case 'row':
        return wrap(
          `<div className="uib-declarative-row"${gapAttr(node.gap)}${node.wrap ? ' data-wrap="true"' : ''}${node.align ? ` data-align={${literal(node.align)}}` : ''}>`,
          this.nodes(node.children, scope),
          '</div>',
        );
      case 'card':
        return wrap(
          `<${this.use('Card')} data-variant={${literal(node.variant ?? 'default')}}>`,
          this.nodes(node.children, scope),
          '</Card>',
        );
      case 'details':
        return wrap(
          `<${this.use('Details')}${node.open ? ' defaultOpen' : ''}>`,
          [
            `<Details.Summary>${this.text(node.summary, scope)}</Details.Summary>`,
            ...wrap('<Details.Content>', this.nodes(node.children, scope), '</Details.Content>'),
          ],
          '</Details>',
        );
      case 'heading':
        return [
          `<${this.use('Heading')} level={${literal(Number(node.level))}} data-size={${literal(node.size ?? 'xs')}}>${this.text(node.text, scope)}</Heading>`,
        ];
      case 'paragraph':
        return [
          `<${this.use('Paragraph')} data-size={${literal(node.size ?? 'md')}}${node.variant === 'subtle' ? ' className="uib-declarative-subtle"' : ''}>${this.text(node.text, scope)}</Paragraph>`,
        ];
      case 'list': {
        this.use('List');
        const tag = node.ordered ? 'List.Ordered' : 'List.Unordered';
        const items = node.items.flatMap((item) =>
          item.type === 'each'
            ? this.each(item.of, item.as, item.max, scope, (inner) =>
                wrap('<List.Item key={i}>', this.nodes(item.children, inner), '</List.Item>'),
              )
            : wrap('<List.Item>', this.node(item, scope), '</List.Item>'),
        );
        return wrap(`<${tag}>`, items, `</${tag}>`);
      }
      case 'link':
        this.use('Link');
        return [
          `<LinkTo href={hrefOf(${literal(node.href)}, ${scope})} label={textOf(${literal(node.text)}, ${scope}, locale)} />`,
        ];
      case 'button':
        return [
          `<${this.use('Button')}`,
          '  type="button"',
          `  variant={${literal(node.variant ?? 'secondary')}}`,
          '  data-size="sm"',
          '  onClick={() => {',
          `    const event = eventOf(${literal(node.event)}, ${scope}, locale);`,
          '    if (event) onEvent(event);',
          '  }}',
          '>',
          `  ${this.text(node.text, scope)}`,
          '</Button>',
        ];
      case 'tag':
        return [
          `<${this.use('Tag')} data-color={${literal(node.color ?? 'neutral')}}>${this.text(node.text, scope)}</Tag>`,
        ];
      case 'alert':
        return [
          `<${this.use('Alert')} data-color={${literal(node.color)}}>${this.text(node.text, scope)}</Alert>`,
        ];
      case 'divider':
        return [`<${this.use('Divider')} />`];
      case 'icon': {
        const icon = Object.hasOwn(iconExports, node.name) ? iconExports[node.name] : undefined;
        if (!icon) return [];
        this.icons.add(icon);
        return [
          node.label
            ? `<IconOf Icon={${icon}} label={textOf(${literal(node.label)}, ${scope}, locale)} />`
            : `<${icon} className="uib-declarative-icon" aria-hidden />`,
        ];
      }
      case 'table': {
        this.use('Table');
        const headers = node.columns.map(
          (column, i) =>
            `<Table.HeaderCell key={${i}}>${this.text(column.header, scope)}</Table.HeaderCell>`,
        );
        const rows = this.each(node.rows, node.as, node.max, scope, (inner) =>
          wrap(
            '<Table.Row key={i}>',
            node.columns.flatMap((column, j) =>
              wrap(`<Table.Cell key={${j}}>`, this.node(column.cell, inner), '</Table.Cell>'),
            ),
            '</Table.Row>',
          ),
        );
        return wrap(
          '<Table data-size="sm">',
          [
            ...wrap('<Table.Head>', wrap('<Table.Row>', headers, '</Table.Row>'), '</Table.Head>'),
            ...wrap('<Table.Body>', rows, '</Table.Body>'),
          ],
          '</Table>',
        );
      }
      case 'keyValue':
        return wrap(
          '<dl className="uib-declarative-key-value">',
          node.items.flatMap((item, i) => [
            `<div key={${i}}>`,
            `  <dt>${this.text(item.key, scope)}</dt>`,
            `  <dd>${this.text(item.value, scope)}</dd>`,
            '</div>',
          ]),
          '</dl>',
        );
      case 'each':
        return this.each(node.of, node.as, node.max, scope, (inner) =>
          wrap('<Fragment key={i}>', this.nodes(node.children, inner), '</Fragment>'),
        );
      case 'if':
        return [
          `{holds(${literal(node.when)}, ${scope}, state) ? (`,
          ...indent(fragment(this.nodes(node.then, scope))),
          ') : (',
          ...indent(fragment(this.nodes(node.else ?? [], scope))),
          ')}',
        ];
      default:
        return [];
    }
  }
}

export const exportReact = (block: ExportableBlock): ReactExport | undefined => {
  const spec = block.spec;
  const template = spec?.template;
  const id = typeof block.metadata?.id === 'string' ? block.metadata.id : undefined;
  if (!spec || spec.tier !== 'declarative' || !template?.root || !id) return undefined;
  const componentName = componentNameOf(id);
  const writer = new Writer();
  const states = Object.entries(template.states ?? {}).filter(
    (entry): entry is [string, TemplateNode] => entry[1] !== undefined,
  );
  const declared = Array.isArray(spec.states)
    ? spec.states.filter((s): s is string => typeof s === 'string')
    : [];
  const stateNames = [...new Set(['filled', ...declared, ...states.map(([name]) => name)])];
  const chosenLines =
    states.length === 0
      ? writer.node(template.root, 'scope0')
      : [
          ...states.flatMap(([name, node], i) => [
            `${i === 0 ? '{' : ') : '}state === ${literal(name)} ? (`,
            ...indent(fragment(writer.node(node, 'scope0'))),
          ]),
          ') : (',
          ...indent(fragment(writer.node(template.root, 'scope0'))),
          ')}',
        ];
  const chosen = chosenLines.join('\n');
  const components = [...writer.components].sort();
  const icons = [...writer.icons].sort();
  const needsIcon = chosen.includes('<IconOf');
  const needsLink = chosen.includes('<LinkTo');
  const needsRows = chosen.includes('rowsOf(');
  const reactImports = [
    ...(chosen.includes('<Fragment') ? ['Fragment'] : []),
    ...(needsIcon ? ['type ComponentType', 'type SVGProps'] : []),
  ];
  const source = [
    components.length > 0
      ? `import { ${components.join(', ')} } from '@digdir/designsystemet-react';`
      : '',
    icons.length > 0 ? `import { ${icons.join(', ')} } from '@navikt/aksel-icons';` : '',
    reactImports.length > 0 ? `import { ${reactImports.join(', ')} } from 'react';` : '',
    '',
    `const texts: Texts = ${textsLiteral(spec.texts)};`,
    '',
    runtimeSource,
    needsRows
      ? `const rowsOf = (prop: string, scope: Scope): number | undefined => {
  const set = Object.hasOwn(scope.props, prop) ? Number(scope.props[prop]) : NaN;
  return Number.isInteger(set) && set >= 1 ? set : undefined;
};
`
      : '',
    needsLink
      ? `const LinkTo = ({ href, label }: { href: string | undefined; label: string }) => {
  if (!href) return <span>{label}</span>;
  return href.startsWith('https://') ? (
    <Link href={href} rel="noopener noreferrer" target="_blank">
      {label}
    </Link>
  ) : (
    <Link href={href}>{label}</Link>
  );
};
`
      : '',
    needsIcon
      ? `const IconOf = ({
  Icon,
  label,
}: {
  Icon: ComponentType<SVGProps<SVGSVGElement> & { title?: string }>;
  label: string;
}) =>
  label ? (
    <Icon className="uib-declarative-icon" title={label} role="img" aria-label={label} />
  ) : (
    <Icon className="uib-declarative-icon" aria-hidden />
  );
`
      : '',
    `export type ${componentName}State = ${stateNames.map(literal).join(' | ')};`,
    '',
    `export interface ${componentName}Props {`,
    '  data: Readonly<Record<string, unknown>>;',
    '  locale?: Locale;',
    `  state?: ${componentName}State;`,
    '  props?: Readonly<Record<string, boolean | string | number>>;',
    '  onEvent?: (event: BlockEvent) => void;',
    '}',
    '',
    `export const ${componentName} = ({`,
    '  data,',
    "  locale = 'nb',",
    `  state = 'filled',`,
    '  props = {},',
    '  onEvent = () => undefined,',
    `}: ${componentName}Props) => {`,
    `  const scope0: Scope = { data, props: { ...${literal(propDefaults(spec.props))}, ...props }, items: new Map() };`,
    '  return (',
    '    <div className="uib-declarative">',
    ...indent(chosenLines, 6),
    '    </div>',
    '  );',
    '};',
    '',
  ]
    .filter((line, i) => line !== '' || i > 2)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { fileName: `${componentName}.tsx`, componentName, source };
};
