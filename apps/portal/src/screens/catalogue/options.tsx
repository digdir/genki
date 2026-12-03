import { Details, Paragraph, Table } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import type { JsonSchema } from '../../data/step-blocks';
import { useT, type T } from '../../i18n';

type Localized = { nb: string; en: string };

const fallbackHelp: Record<string, Localized> = {
  agent: {
    nb: 'Hvordan agenten søker, leser og svarer.',
    en: 'How the agent searches, reads and answers.',
  },
  retrieval: {
    nb: 'Overstyrer søkeinnstillingene for dette steget.',
    en: 'Overrides the search settings for this step.',
  },
  reason: { nb: 'Hvorfor saken må godkjennes.', en: 'Why the case needs approval.' },
  prompt: { nb: 'Teksten den som godkjenner, ser.', en: 'The text the approver sees.' },
  stream: { nb: 'Viser svaret mens det skrives.', en: 'Shows the answer while it is written.' },
  system: {
    nb: 'Instruksjonen modellen får før alt annet.',
    en: 'The instruction the model gets before anything else.',
  },
  systemPrompt: {
    nb: 'Instruksjonen modellen får før alt annet.',
    en: 'The instruction the model gets before anything else.',
  },
  temperature: {
    nb: 'Lavt gir like svar hver gang, høyt gir mer variasjon.',
    en: 'Low gives the same answer each time, high gives more variety.',
  },
  maxTokens: {
    nb: 'Hvor langt svaret fra modellen kan bli.',
    en: "How long the model's answer can be.",
  },
  labels: {
    nb: 'Kategoriene teksten kan sorteres i.',
    en: 'The categories the text can be sorted into.',
  },
  filters: {
    nb: 'Tar bare med dokumenter med disse feltverdiene.',
    en: 'Only includes documents with these field values.',
  },
  limit: { nb: 'Hvor mange dokumenter steget henter.', en: 'How many documents the step fetches.' },
  minContextDocs: {
    nb: 'Svarer ikke hvis færre dokumenter er funnet.',
    en: 'Does not answer if fewer documents are found.',
  },
  minSupportingChunks: {
    nb: 'Svarer ikke hvis færre tekstbiter støtter svaret.',
    en: 'Does not answer if fewer text chunks support the answer.',
  },
  supportScoreRatio: {
    nb: 'Hvor nær beste treff en tekstbit må være for å telle som støtte.',
    en: 'How close to the best hit a chunk must be to count as support.',
  },
  minDistinctDocuments: {
    nb: 'Svarer ikke hvis grunnlaget kommer fra færre dokumenter.',
    en: 'Does not answer if the basis comes from fewer documents.',
  },
  minTopScore: {
    nb: 'Svarer ikke hvis beste treff scorer lavere.',
    en: 'Does not answer if the best hit scores lower.',
  },
  name: { nb: 'Navnet på det som hentes ut.', en: 'The name of what is extracted.' },
  schema: { nb: 'Feltene som hentes ut av teksten.', en: 'The fields extracted from the text.' },
  maxContextLength: {
    nb: 'Hvor mye tekst modellen får lese.',
    en: 'How much text the model gets to read.',
  },
  maxWindows: {
    nb: 'Hvor mange deler lange dokumenter deles i.',
    en: 'How many parts long documents are split into.',
  },
  reasoning: {
    nb: 'Mer resonnering gir grundigere svar, men tar lengre tid.',
    en: 'More reasoning gives more thorough answers but takes longer.',
  },
  maxChunks: {
    nb: 'Hvor mange tekstbiter som leses fra dokumentet.',
    en: 'How many chunks are read from the document.',
  },
  topK: { nb: 'Hvor mange treff som hentes.', en: 'How many hits are fetched.' },
  contextTopK: {
    nb: 'Hvor mange av de beste treffene modellen får.',
    en: 'How many of the best hits the model gets.',
  },
  keepOrder: {
    nb: 'Beholder rekkefølgen fra søket i stedet for å rangere på nytt.',
    en: 'Keeps the search order instead of ranking again.',
  },
  plan: {
    nb: 'Lar modellen lage søkeord før søket.',
    en: 'Lets the model write search queries before searching.',
  },
  inOrder: {
    nb: 'Søker én verdi om gangen, i den rekkefølgen du gir.',
    en: 'Searches one value at a time, in the order you give.',
  },
  queue: { nb: 'Køen saken sendes til.', en: 'The queue the case is sent to.' },
  generationPrompt: {
    nb: 'Instruksjonen for hvordan svaret skrives.',
    en: 'The instruction for how the answer is written.',
  },
  maxDocs: {
    nb: 'Hvor mange dokumenter svaret kan bygge på.',
    en: 'How many documents the answer can draw on.',
  },
  answerLength: { nb: 'Hvor langt svaret blir.', en: 'How long the answer is.' },
  title: { nb: 'Overskriften på tabellen.', en: "The table's heading." },
  rows: { nb: 'Radene i tabellen.', en: "The table's rows." },
  pair: { nb: 'Kobler rader fra to kilder.', en: 'Matches rows from two sources.' },
  columns: {
    nb: 'Kolonnene i tabellen og hvor de hentes fra.',
    en: "The table's columns and where they come from.",
  },
  source: { nb: 'Koblingen verktøyet kommer fra.', en: 'The connection the tool comes from.' },
  tool: { nb: 'Verktøyet steget kaller.', en: 'The tool the step calls.' },
  arguments: { nb: 'Verdiene verktøyet får.', en: 'The values passed to the tool.' },
  timeoutMs: {
    nb: 'Hvor lenge steget venter på verktøyet.',
    en: 'How long the step waits for the tool.',
  },
};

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

export const helpText = (key: string, schema: JsonSchema, locale: 'nb' | 'en') =>
  (schema as Schema)['x-help']?.[locale] ?? fallbackHelp[key]?.[locale];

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
      help: helpText(key, s, locale),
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
