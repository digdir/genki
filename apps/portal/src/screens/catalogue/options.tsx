import { Details, Paragraph, Table } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import type { JsonSchema } from '../../data/step-blocks';
import { useT, type PlainKey, type T } from '../../i18n';

type Localized = { nb: string; en: string };

type Schema = JsonSchema & {
  'x-label'?: Partial<Localized>;
  'x-help'?: Partial<Localized>;
  'x-enumLabels'?: Record<string, Partial<Localized>>;
  'x-advanced'?: boolean;
  'x-widget'?: string;
  minItems?: number;
  maxLength?: number;
};

const bound = (n: number | undefined) => (n === undefined || Math.abs(n) > 1e9 ? undefined : n);

const typeOf = (s: Schema) =>
  typeof s.type === 'string'
    ? s.type
    : Array.isArray(s.type)
      ? s.type.find((x) => x !== 'null')
      : s.anyOf?.map((a) => (typeof a.type === 'string' ? a.type : undefined)).find(Boolean);

const number = (n: number, locale: 'nb' | 'en') =>
  n.toLocaleString(locale === 'nb' ? 'nb-NO' : 'en-GB');

export const allowedText = (t: T, s: Schema, locale: 'nb' | 'en') => {
  if (Array.isArray(s.enum))
    return s.enum.map((v) => s['x-enumLabels']?.[String(v)]?.[locale] ?? String(v)).join(', ');
  const type = typeOf(s);
  if (type === 'boolean') return t('catalogue.allowedYesNo');
  if (type === 'integer' || type === 'number') {
    const min =
      bound(s.minimum) ??
      (bound(s.exclusiveMinimum) === undefined
        ? undefined
        : (s.exclusiveMinimum as number) + (type === 'integer' ? 1 : 0));
    const max = bound(s.maximum);
    if (min !== undefined && max !== undefined)
      return t('catalogue.allowedRange', { min: number(min, locale), max: number(max, locale) });
    if (min !== undefined) return t('catalogue.allowedMin', { min: number(min, locale) });
    return t('catalogue.allowedNumber');
  }
  if (type === 'array')
    return s.minItems
      ? t('catalogue.allowedListMin', { min: s.minItems })
      : t('catalogue.allowedList');
  if (type === 'object')
    return s['x-widget'] === 'map' ? t('catalogue.allowedMap') : t('catalogue.allowedObject');
  return t('catalogue.allowedText');
};

export const defaultText = (t: T, s: Schema, locale: 'nb' | 'en') => {
  const value = s.default;
  if (typeof value === 'boolean') return t(value ? 'catalogue.valueYes' : 'catalogue.valueNo');
  if (typeof value === 'number') return number(value, locale);
  if (typeof value === 'string' && value !== '')
    return s['x-enumLabels']?.[value]?.[locale] ?? value;
  return t('catalogue.notSet');
};

export const helpText = (t: T, key: string, schema: JsonSchema) => {
  const own = (schema as Schema)['x-help']?.[t.locale];
  if (own) return own;
  const fallback = `catalogueOptionHelp.${key}`;
  return t.has(fallback) ? t(fallback as PlainKey) : undefined;
};

export interface OptionRow {
  key: string;
  label: string;
  help: string | undefined;
  fallback: string;
  allowed: string;
  advanced: boolean;
}

export const optionRows = (t: T, schema: JsonSchema | undefined, locale: 'nb' | 'en') =>
  Object.entries(schema?.properties ?? {}).map(([key, raw]): OptionRow => {
    const s = raw as Schema;
    return {
      key,
      label: s['x-label']?.[locale] ?? key,
      help: helpText(t, key, s),
      fallback: defaultText(t, s, locale),
      allowed: allowedText(t, s, locale),
      advanced: s['x-advanced'] === true,
    };
  });

const Rows = ({ rows, caption }: { rows: OptionRow[]; caption: string }) => {
  const t = useT();
  return (
    <Table className="cat-options" data-size="sm">
      <caption className="visually-hidden">{caption}</caption>
      <Table.Head>
        <Table.Row>
          <Table.HeaderCell scope="col">{t('catalogue.colOption')}</Table.HeaderCell>
          <Table.HeaderCell scope="col">{t('catalogue.colWhat')}</Table.HeaderCell>
          <Table.HeaderCell scope="col">{t('catalogue.colDefault')}</Table.HeaderCell>
          <Table.HeaderCell scope="col">{t('catalogue.colAllowed')}</Table.HeaderCell>
        </Table.Row>
      </Table.Head>
      <Table.Body>
        {rows.map((r) => (
          <Table.Row key={r.key}>
            <Table.HeaderCell scope="row">{r.label}</Table.HeaderCell>
            <Table.Cell>{r.help ?? ''}</Table.Cell>
            <Table.Cell>{r.fallback}</Table.Cell>
            <Table.Cell>{r.allowed}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  );
};

export const OptionsTable = ({
  schema,
  caption,
  where,
  empty,
}: {
  schema: JsonSchema | undefined;
  caption: string;
  where: string;
  empty: string;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const rows = optionRows(t, schema, locale);
  if (rows.length === 0) return <Paragraph data-size="sm">{empty}</Paragraph>;
  const plain = rows.filter((r) => !r.advanced);
  const advanced = rows.filter((r) => r.advanced);
  return (
    <>
      <Paragraph data-size="sm" className="cat-meta">
        {where}
      </Paragraph>
      {plain.length ? <Rows rows={plain} caption={caption} /> : null}
      <Details>
        <Details.Summary>{t('catalogue.advanced')}</Details.Summary>
        <Details.Content>
          <div className="stack-sm">
            {advanced.length ? <Rows rows={advanced} caption={caption} /> : null}
            <dl className="cat-option-keys">
              {rows.map((r) => (
                <div key={r.key}>
                  <dt>{r.label}</dt>
                  <dd>
                    <code>{r.key}</code>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </Details.Content>
      </Details>
    </>
  );
};
