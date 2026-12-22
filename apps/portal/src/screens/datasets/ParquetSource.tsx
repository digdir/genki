import {
  Alert,
  Button,
  Card,
  Chip,
  Field,
  Fieldset,
  Heading,
  Label,
  List,
  Paragraph,
  Radio,
  Select,
  Tag,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useFormat, useLocale } from '@genai/i18n/react';
import { resolveText, useSchema, type UiSchema } from '@genai/schema-forms';
import type { ApiClient } from '../../api';
import type { SourcePreview } from '../../api/datasets';
import { useT, type PlainKey, type T } from '../../i18n';
import { Loading } from '../../states';
import {
  waysOf,
  type ColumnLimits,
  type ColumnProblems,
  type ParquetPlace,
  type ParquetWay,
  type ShownFields,
  type TableFormat,
} from './parquet-model';

const wayLabels: Record<ParquetWay, PlainKey> = {
  huggingface: 'datasets.parquetWayHuggingface',
  url: 'datasets.parquetWayUrl',
  upload: 'datasets.parquetWayUpload',
};

type FieldHelp = Partial<Record<string, string>>;
const noHelp: FieldHelp = {};
// ParquetMapping@v1's help names columns and rows; a JSONL file has keys and lines.
const jsonlHelp = (t: T): FieldHelp => ({
  id: t('datasets.jsonlIdHelp'),
  text: t('datasets.jsonlTextHelp'),
  url: t('datasets.jsonlUrlHelp'),
  year: t('datasets.jsonlYearHelp'),
  metadata: t('datasets.jsonlMetadataHelp'),
});

/** The words that name a Parquet file's columns, or a JSONL file's keys; sampled: only its first lines were read. */
export const tableWords = (t: T, format: TableFormat, sampled = false) =>
  format === 'jsonl'
    ? {
        urlProblem: t('datasets.jsonlUrlProblem'),
        uploadProblem: t('datasets.jsonlUploadProblem'),
        dropHelp: t('datasets.jsonlDropHelp'),
        readColumns: t('datasets.jsonlReadKeys'),
        readingColumns: t('datasets.jsonlReadingKeys'),
        readFirst: t('datasets.jsonlReadFirst'),
        createsNow: t('datasets.jsonlCreatesNow'),
        choose: t('datasets.jsonlChoose'),
        required: t('datasets.jsonlRequired'),
        tooMany: (max: number) => t('datasets.jsonlTooMany', { max }),
        missingColumn: (column: string) =>
          t(sampled ? 'datasets.jsonlMissingKeySampled' : 'datasets.jsonlMissingKey', { column }),
        missingColumns: (columns: string[]) =>
          t(sampled ? 'datasets.jsonlMissingKeysSampled' : 'datasets.jsonlMissingKeys', {
            columns: columns.join(', '),
          }),
        showDocuments: t('datasets.jsonlShowDocuments'),
        documents: t('datasets.jsonlDocuments'),
        noDocuments: t('datasets.jsonlNoDocuments'),
        kept: t('datasets.jsonlKept'),
        help: jsonlHelp(t),
      }
    : {
        urlProblem: t('datasets.parquetUrlProblem'),
        uploadProblem: t('datasets.parquetUploadProblem'),
        dropHelp: t('datasets.parquetDropHelp'),
        readColumns: t('datasets.parquetReadColumns'),
        readingColumns: t('datasets.parquetReadingColumns'),
        readFirst: t('datasets.parquetReadFirst'),
        createsNow: t('datasets.parquetCreatesNow'),
        choose: t('datasets.parquetChoose'),
        required: t('datasets.parquetRequired'),
        tooMany: (max: number) => t('datasets.parquetTooMany', { max }),
        missingColumn: (column: string) => t('datasets.parquetMissingColumn', { column }),
        missingColumns: (columns: string[]) =>
          t('datasets.parquetMissingColumns', { columns: columns.join(', ') }),
        showDocuments: t('datasets.parquetShowDocuments'),
        documents: t('datasets.parquetDocuments'),
        noDocuments: t('datasets.parquetNoDocuments'),
        kept: t('datasets.parquetKept'),
        // The schema's own help names columns, which a Parquet file has.
        help: noHelp,
      };

/** The file kind a file name says, by its extension. */
export const fileFormatOf = (name: string): TableFormat | undefined =>
  /\.jsonl$/i.test(name) ? 'jsonl' : /\.parquet$/i.test(name) ? 'parquet' : undefined;

const refusedReasons: Partial<Record<string, PlainKey>> = {
  'not valid JSON': 'datasets.jsonlNotJson',
  'not a JSON object': 'datasets.jsonlNotObject',
  'not valid UTF-8': 'datasets.jsonlNotUtf8',
};
const reasonOf = (t: T, reason: string) => {
  const key = refusedReasons[reason];
  return key ? t(key) : reason;
};

export type PlaceField = 'hfDataset' | 'hfFile' | 'url' | 'upload';

/** Where the Parquet file is: a way, then the fields of that way; an upload's picker comes from the caller. */
export const ParquetPlaceFields = ({
  place,
  onChange,
  problem,
  upload,
}: {
  place: ParquetPlace;
  onChange: (place: ParquetPlace) => void;
  problem?: PlaceField | undefined;
  upload: React.ReactNode;
}) => {
  const t = useT();
  const words = tableWords(t, place.format);
  const set = (patch: Partial<ParquetPlace>) => onChange({ ...place, ...patch });
  return (
    <div className="stack">
      <Fieldset>
        <Fieldset.Legend>{t('datasets.parquetWay')}</Fieldset.Legend>
        {waysOf(place.format).map((way) => (
          <Radio
            key={way}
            name="parquet-way"
            value={way}
            label={t(wayLabels[way])}
            checked={place.way === way}
            onChange={() => set({ way })}
          />
        ))}
      </Fieldset>
      {place.way === 'huggingface' ? (
        <>
          <Textfield
            id="felt-hf-datasett"
            className="narrow-field"
            label={t('datasets.parquetHfDataset')}
            description={t('datasets.parquetHfDatasetHelp')}
            value={place.hfDataset}
            error={problem === 'hfDataset' ? t('datasets.parquetHfDatasetProblem') : undefined}
            onChange={(e) => set({ hfDataset: e.target.value })}
          />
          <Textfield
            id="felt-hf-fil"
            className="narrow-field"
            label={t('datasets.parquetHfFile')}
            description={t('datasets.parquetHfFileHelp')}
            value={place.hfFile}
            error={problem === 'hfFile' ? t('datasets.parquetHfFileProblem') : undefined}
            onChange={(e) => set({ hfFile: e.target.value })}
          />
        </>
      ) : null}
      {place.way === 'url' ? (
        <Textfield
          id="felt-parquet-url"
          className="narrow-field"
          type="url"
          placeholder="https://"
          label={t('datasets.parquetUrl')}
          value={place.url}
          error={problem === 'url' ? words.urlProblem : undefined}
          onChange={(e) => set({ url: e.target.value })}
        />
      ) : null}
      {place.way === 'upload' ? (
        <div className="stack-sm">
          {upload}
          {problem === 'upload' ? (
            <ValidationMessage>{words.uploadProblem}</ValidationMessage>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

// The embedded text starts with the title in bold, which the card already shows as its heading.
const bodyOf = (d: SourcePreview['documents'][number]) =>
  d.markdown.startsWith(`**${d.title}**`)
    ? d.markdown.slice(d.title.length + 4).trimStart()
    : d.markdown;

type Single = 'id' | 'title' | 'url' | 'date' | 'year';
type Many = 'text' | 'metadata';

const fieldSchema = (schema: UiSchema, name: string): UiSchema => {
  const fields = schema.properties?.fields;
  return (fields?.properties?.[name] ?? {}) as UiSchema;
};

const maxItemsOf = (schema: UiSchema, name: string) => {
  const max = fieldSchema(schema, name).maxItems;
  return typeof max === 'number' ? max : undefined;
};

/** The most text and metadata columns ParquetMapping@v1 takes, once the schema has loaded. */
export const useColumnLimits = (api: ApiClient): ColumnLimits => {
  const loaded = useSchema(api.getJson, 'ParquetMapping');
  if (loaded.status !== 'ready') return {};
  return { text: maxItemsOf(loaded.data, 'text'), metadata: maxItemsOf(loaded.data, 'metadata') };
};

/** Offers only the footer's columns, labelled from ParquetMapping@v1 (ADR 0030). */
export const ParquetColumns = ({
  api,
  preview,
  shown,
  onChange,
  problems,
  onShowDocuments,
  busy,
  asked = false,
  format = 'parquet',
}: {
  api: ApiClient;
  preview: SourcePreview;
  /** A JSONL file's columns are its keys, named so. */
  format?: TableFormat;
  shown: ShownFields;
  onChange: (shown: ShownFields) => void;
  problems?: ColumnProblems | undefined;
  onShowDocuments: () => void;
  busy: boolean;
  /** The documents were asked for with the current choices. */
  asked?: boolean;
}) => {
  const t = useT();
  const words = tableWords(t, format, preview.sampled === true);
  const fmt = useFormat();
  const { locale } = useLocale();
  const loaded = useSchema(api.getJson, 'ParquetMapping');
  if (loaded.status !== 'ready')
    return (
      <Loading label={t('datasets.parquetColumnsLoading')} shape="list" rows={2} headingLevel={3} />
    );
  const schema = loaded.data;
  const labelOf = (name: string) =>
    resolveText(fieldSchema(schema, name)['x-label'], locale) ?? name;
  const helpOf = (name: string) =>
    words.help[name] ?? resolveText(fieldSchema(schema, name)['x-help'], locale);
  const columns = preview.columns;
  const set = (patch: Partial<ShownFields>) => onChange({ ...shown, ...patch });
  const missingText = (column: string | undefined) =>
    column ? words.missingColumn(column) : undefined;
  // A key the first lines of a longer file lack may be on a later line: a warning, not an error.
  const warns = preview.sampled === true;
  const message = (text: string, warning: boolean) =>
    warning ? (
      <ValidationMessage data-color="warning">{text}</ValidationMessage>
    ) : (
      <ValidationMessage>{text}</ValidationMessage>
    );

  const single = (name: Single, required: boolean) => {
    const id = `felt-parquet-${name}`;
    const missing = problems?.[name];
    const isRequired = required && problems?.required.includes(name as 'id' | 'title');
    const error = isRequired ? words.required : missingText(missing);
    const warning = !isRequired && warns;
    const value = shown[name];
    return (
      <Field className="narrow-field" key={name}>
        <Label htmlFor={id}>{labelOf(name)}</Label>
        {helpOf(name) ? <Field.Description>{helpOf(name)}</Field.Description> : null}
        <Select
          id={id}
          value={value}
          aria-invalid={error && !warning ? true : undefined}
          onChange={(e) => set({ [name]: e.target.value })}
        >
          <Select.Option value="">
            {required ? words.choose : t('datasets.parquetNone')}
          </Select.Option>
          {missing ? <Select.Option value={missing}>{missing}</Select.Option> : null}
          {columns.map((c) => (
            <Select.Option key={c.name} value={c.name}>
              {t('datasets.parquetColumnOption', { name: c.name, type: c.type })}
            </Select.Option>
          ))}
        </Select>
        {error ? message(error, warning) : null}
      </Field>
    );
  };

  const many = (name: Many) => {
    const node = fieldSchema(schema, name);
    const max = maxItemsOf(schema, name);
    const min = typeof node.minItems === 'number' ? node.minItems : 0;
    const tooMany = name === 'text' ? problems?.tooManyText : problems?.tooManyMetadata;
    const chosen = shown[name];
    const gone = problems?.[name] ?? [];
    const toggle = (column: string) =>
      set({
        [name]: chosen.includes(column) ? chosen.filter((c) => c !== column) : [...chosen, column],
      });
    const error =
      name === 'text' && problems?.required.includes('text')
        ? words.required
        : tooMany && max !== undefined
          ? words.tooMany(max)
          : gone.length
            ? words.missingColumns(gone)
            : undefined;
    const warning = warns && !(name === 'text' && problems?.required.includes('text')) && !tooMany;
    return (
      <Fieldset key={name} id={`felt-parquet-${name}`}>
        <Fieldset.Legend>{labelOf(name)}</Fieldset.Legend>
        <Fieldset.Description>
          {[helpOf(name), max !== undefined ? t('datasets.parquetLimit', { min, max }) : '']
            .filter(Boolean)
            .join(' ')}
        </Fieldset.Description>
        <div className="tag-row">
          {[...gone.map((name) => ({ name, type: '' })), ...columns].map((c) => (
            <Chip.Checkbox
              key={c.name}
              checked={chosen.includes(c.name)}
              onChange={() => toggle(c.name)}
            >
              {c.name}
            </Chip.Checkbox>
          ))}
        </div>
        {error ? message(error, warning) : null}
      </Fieldset>
    );
  };

  return (
    <section aria-labelledby="parquet-kolonner-h" className="stack">
      <div className="stack-xs">
        <Heading level={3} data-size="2xs" id="parquet-kolonner-h">
          {format === 'jsonl'
            ? t('datasets.jsonlKeysTitle')
            : (resolveText(schema['x-label'], locale) ?? t('datasets.parquetColumnsTitle'))}
        </Heading>
        <Paragraph data-size="sm">
          {format === 'jsonl'
            ? t('datasets.jsonlFacts', { columns: fmt.number(columns.length) })
            : preview.rowCount !== undefined
              ? t('datasets.parquetFacts', {
                  rows: fmt.number(preview.rowCount),
                  columns: fmt.number(columns.length),
                })
              : t('datasets.parquetFactsColumns', { columns: fmt.number(columns.length) })}
          {preview.files > 1
            ? ` ${t('datasets.parquetFactsShards', { files: fmt.number(preview.files) })}`
            : ''}
        </Paragraph>
      </div>
      {preview.refused?.length ? (
        <Alert data-color="warning" data-size="sm">
          <Heading level={4} data-size="2xs">
            {t('datasets.jsonlRefusedTitle')}
          </Heading>
          <Paragraph data-size="sm">{t('datasets.jsonlRefusedHelp')}</Paragraph>
          <List.Unordered data-size="sm">
            {preview.refused.map((r) => (
              <List.Item key={r.line}>
                {t('datasets.jsonlRefusedLine', {
                  line: fmt.number(r.line),
                  reason: reasonOf(t, r.reason),
                })}
              </List.Item>
            ))}
          </List.Unordered>
        </Alert>
      ) : null}
      {single('id', true)}
      {single('title', true)}
      {many('text')}
      {single('url', false)}
      {single('date', false)}
      {single('year', false)}
      {many('metadata')}
      <Paragraph data-size="sm" className="meta">
        {words.kept}
      </Paragraph>
      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={onShowDocuments}
          aria-disabled={busy || undefined}
        >
          {words.showDocuments}
        </Button>
      </div>
      {asked && preview.documents.length === 0 && preview.missing.length === 0 ? (
        <Paragraph data-size="sm">{words.noDocuments}</Paragraph>
      ) : null}
      {preview.documents.length > 0 ? (
        <section aria-labelledby="parquet-dokumenter-h" className="stack-sm">
          <Heading level={3} data-size="2xs" id="parquet-dokumenter-h">
            {words.documents}
          </Heading>
          <div className="stack-sm">
            {preview.documents.map((d) => (
              <Card key={d.sourceId} data-color="neutral" className="stack-xs">
                <strong>{d.title}</strong>
                {d.skip === 'no_text' ? (
                  <Tag data-size="sm" data-color="warning">
                    {t('datasets.parquetSkipNoText')}
                  </Tag>
                ) : null}
                <Paragraph data-size="sm" className="wrap">
                  {bodyOf(d)}
                </Paragraph>
                {Object.keys(d.fields).length > 0 ? (
                  <dl className="facts">
                    {Object.entries(d.fields).map(([key, value]) => (
                      <div key={key}>
                        <dt>{key}</dt>
                        <dd>{Array.isArray(value) ? value.join(', ') : String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </Card>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
};
