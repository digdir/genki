export const runtimeSource = `type Locale = 'nb' | 'nn' | 'en';
type Texts = Partial<Record<Locale, Record<string, string>>>;
type Path = string;
type TextPart =
  | string
  | { t: string; args?: Record<string, Path | { count: Path }> }
  | { bind: Path; format?: 'plain' | 'date' | 'number' }
  | { count: Path };
type Text = TextPart | TextPart[];
type Href = string | { bind: Path } | { page: string };
type Condition =
  | { exists: Path }
  | { empty: Path }
  | { equals: [Path, string | number | boolean] }
  | { state: string }
  | { not: Condition };
type Action =
  | { name: 'ask'; question: Text }
  | { name: 'open-document'; source: Path }
  | { name: 'set-filter'; field: string; values: Path | string[] }
  | { name: 'open-page'; page: string }
  | { name: 'notify'; text: Text };

export type BlockEvent =
  | { name: 'ask'; question: string }
  | { name: 'notify'; text: string }
  | { name: 'open-page'; page: string }
  | { name: 'open-document'; index: number }
  | { name: 'set-filter'; field: string; values: string[] };

interface Scope {
  data: Readonly<Record<string, unknown>>;
  props: Readonly<Record<string, unknown>>;
  items: ReadonlyMap<string, unknown>;
}

const pagePattern = /^[a-z][a-z0-9-]{0,63}$/;
const propPathPattern = /^props\\.[a-z][a-zA-Z0-9]{0,31}$/;
const filterFieldPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

const intlLocale = (locale: Locale) =>
  locale === 'en' ? 'en-GB' : locale === 'nn' ? 'nn-NO' : 'nb-NO';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const valueAt = (path: Path, scope: Scope): unknown => {
  const [head = '', ...rest] = path.split('.');
  let value: unknown = scope.items.has(head)
    ? scope.items.get(head)
    : head === 'props'
      ? scope.props
      : Object.hasOwn(scope.data, head)
        ? scope.data[head]
        : undefined;
  for (const key of rest) {
    if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
};

const listAt = (path: Path, scope: Scope): unknown[] => {
  const value = valueAt(path, scope);
  return Array.isArray(value) ? value : [];
};

const withItem = (scope: Scope, alias: string, item: unknown): Scope => ({
  ...scope,
  items: new Map(scope.items).set(alias, item),
});

const formatValue = (
  value: unknown,
  locale: Locale,
  format: 'plain' | 'date' | 'number' = 'plain',
): string => {
  if (format === 'date' && typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' }).format(date);
  }
  if (typeof value === 'number')
    return format === 'number'
      ? new Intl.NumberFormat(intlLocale(locale)).format(value)
      : String(value);
  if (typeof value === 'string' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join(', ');
  return '';
};

const textIn = (locale: Locale, key: string) => {
  const own = texts[locale];
  if (own && Object.hasOwn(own, key)) return own[key];
  const nb = texts.nb;
  return nb && Object.hasOwn(nb, key) ? nb[key] : undefined;
};

const partOf = (part: TextPart, scope: Scope, locale: Locale): string => {
  if (typeof part === 'string') return part;
  if ('bind' in part) return formatValue(valueAt(part.bind, scope), locale, part.format);
  if (!('t' in part)) return formatValue(listAt(part.count, scope).length, locale, 'number');
  const args = new Map<string, string>();
  let count: number | undefined;
  for (const [name, arg] of Object.entries(part.args ?? {})) {
    if (typeof arg === 'string') args.set(name, formatValue(valueAt(arg, scope), locale));
    else {
      const n = listAt(arg.count, scope).length;
      if (name === 'count') count = n;
      args.set(name, formatValue(n, locale, 'number'));
    }
  }
  const key =
    count === undefined ? part.t : \`\${part.t}.\${new Intl.PluralRules(intlLocale(locale)).select(count)}\`;
  const template = textIn(locale, key) ?? textIn(locale, \`\${part.t}.other\`) ?? '';
  return template.replace(
    /\\{([a-zA-Z][a-zA-Z0-9]{0,31})\\}/g,
    (whole, name: string) => args.get(name) ?? whole,
  );
};

const textOf = (text: Text, scope: Scope, locale: Locale) =>
  (Array.isArray(text) ? text : [text]).map((part) => partOf(part, scope, locale)).join('');

const isHttpsAddress = (link: string) => {
  if (link.length > 2_000 || !link.startsWith('https://')) return false;
  const rest = link.slice('https://'.length);
  const hostEnd = rest.search(/[/?#]/);
  const host = hostEnd < 0 ? rest : rest.slice(0, hostEnd);
  return /^[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*(?::\\d{1,5})?$/.test(host) && !/[\\s\\\\]/.test(rest);
};

const isSitePath = (link: string) => link.length <= 2_000 && /^\\/(?![/\\\\])[^\\\\\\s]*$/.test(link);

const hrefOf = (href: Href, scope: Scope): string | undefined => {
  if (typeof href === 'string') return isHttpsAddress(href) ? href : undefined;
  if ('page' in href) return pagePattern.test(href.page) ? \`/\${href.page}\` : undefined;
  const value = valueAt(href.bind, scope);
  return typeof value === 'string' && (isHttpsAddress(value) || isSitePath(value))
    ? value
    : undefined;
};

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

const holds = (condition: Condition, scope: Scope, state: string, depth = 0): boolean => {
  if (depth > 3) return false;
  if ('not' in condition) return !holds(condition.not, scope, state, depth + 1);
  if ('exists' in condition) return !isEmpty(valueAt(condition.exists, scope));
  if ('empty' in condition) return isEmpty(valueAt(condition.empty, scope));
  if ('equals' in condition) return valueAt(condition.equals[0], scope) === condition.equals[1];
  return condition.state === state;
};

const fromProp = (value: string, scope: Scope): unknown =>
  propPathPattern.test(value) ? valueAt(value, scope) : value;

const eventOf = (action: Action, scope: Scope, locale: Locale): BlockEvent | undefined => {
  switch (action.name) {
    case 'ask': {
      const question = textOf(action.question, scope, locale).trim();
      return question ? { name: 'ask', question } : undefined;
    }
    case 'notify':
      return { name: 'notify', text: textOf(action.text, scope, locale) };
    case 'open-page': {
      const page = fromProp(action.page, scope);
      return typeof page === 'string' && pagePattern.test(page)
        ? { name: 'open-page', page }
        : undefined;
    }
    case 'open-document': {
      const index = valueAt(action.source, scope);
      return typeof index === 'number' ? { name: 'open-document', index } : undefined;
    }
    case 'set-filter': {
      const field = fromProp(action.field, scope);
      const found = typeof action.values === 'string' ? valueAt(action.values, scope) : action.values;
      const values = Array.isArray(found) ? found : typeof found === 'string' && found ? [found] : [];
      return typeof field === 'string' && filterFieldPattern.test(field)
        ? {
            name: 'set-filter',
            field,
            values: values.filter((v): v is string => typeof v === 'string'),
          }
        : undefined;
    }
  }
};
`;
