import type {
  ParquetMapping,
  ParquetMetadataField,
  SourcePreview,
  TableLocation,
} from '../../api/datasets';

/** How a Parquet table is reached: a Hugging Face file or shard pattern, an https URL or an upload. */
export type ParquetWay = 'huggingface' | 'url' | 'upload';

/** The file kinds the column form reads: a Parquet table, or JSON Lines with one object a line. */
export type TableFormat = 'parquet' | 'jsonl';

/** The ways a format is read from: a JSONL file only from an https URL or an upload. */
export const waysOf = (format: TableFormat): ParquetWay[] =>
  format === 'jsonl' ? ['url', 'upload'] : ['huggingface', 'url', 'upload'];

export interface ParquetPlace {
  format: TableFormat;
  way: ParquetWay;
  hfDataset: string;
  /** A .parquet path in the dataset, or a pattern with * or ? for a set of shards. */
  hfFile: string;
  url: string;
  /** The name of the .parquet or .jsonl file uploaded to the dataset. */
  upload: string;
}

export const blankPlace: ParquetPlace = {
  format: 'parquet',
  way: 'huggingface',
  hfDataset: '',
  hfFile: '',
  url: '',
  upload: '',
};

const isPattern = (path: string) => /[*?]/.test(path);

// A shard set needs a stable table name; the dataset's own name is one the API takes.
const tableOf = (dataset: string) =>
  (dataset.split('/').pop() ?? '').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '') ||
  'table';

/** The place in another format: its way kept when that format can be read so, and no upload. */
export const placeForFormat = (place: ParquetPlace, format: TableFormat): ParquetPlace =>
  place.format === format
    ? place
    : {
        ...place,
        format,
        upload: '',
        way: waysOf(format).includes(place.way) ? place.way : 'url',
      };

export const locationOf = (place: ParquetPlace): TableLocation => {
  if (place.format === 'jsonl')
    return place.way === 'upload'
      ? { kind: 'jsonl', upload: { name: place.upload } }
      : { kind: 'jsonl', url: place.url.trim() };
  if (place.way === 'url') return { kind: 'parquet', url: place.url.trim() };
  if (place.way === 'upload') return { kind: 'parquet', upload: { name: place.upload } };
  const dataset = place.hfDataset.trim();
  const file = place.hfFile.trim();
  return {
    kind: 'parquet',
    huggingface: isPattern(file)
      ? { dataset, table: tableOf(dataset), files: file }
      : { dataset, file },
  };
};

export const placeOf = (source: TableLocation): ParquetPlace => {
  if (source.kind === 'jsonl')
    return source.upload
      ? { ...blankPlace, format: 'jsonl', way: 'upload', upload: source.upload.name }
      : { ...blankPlace, format: 'jsonl', way: 'url', url: source.url ?? '' };
  if (source.upload) return { ...blankPlace, way: 'upload', upload: source.upload.name };
  const hf = source.huggingface;
  if (hf)
    return {
      ...blankPlace,
      hfDataset: hf.dataset,
      hfFile: 'file' in hf ? hf.file : Array.isArray(hf.files) ? hf.files.join(', ') : hf.files,
    };
  return { ...blankPlace, way: 'url', url: source.url ?? source.urls?.join(', ') ?? '' };
};

/** The place the form names, or the field that is still empty. */
export const placeProblem = (
  place: ParquetPlace,
): 'hfDataset' | 'hfFile' | 'url' | 'upload' | undefined => {
  if (place.way === 'url')
    return /^https:\/\/[^\s/]+\.[^\s]+$/.test(place.url.trim()) ? undefined : 'url';
  if (place.way === 'upload') return place.upload ? undefined : 'upload';
  if (place.format === 'jsonl') return 'url';
  if (!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(place.hfDataset.trim())) return 'hfDataset';
  return /\.parquet$/.test(place.hfFile.trim()) ? undefined : 'hfFile';
};

/** The fields the form shows, each a column name; an empty string is "none". */
export interface ShownFields {
  id: string;
  title: string;
  text: string[];
  url: string;
  date: string;
  year: string;
  metadata: string[];
}

const columnOf = (field: ParquetMetadataField) =>
  typeof field === 'string' ? field : field.column;

export const shownFields = (mapping: ParquetMapping | undefined): ShownFields => ({
  id: mapping?.fields.id ?? '',
  title: mapping?.fields.title ?? '',
  text: mapping?.fields.text ?? [],
  url: mapping?.fields.url ?? '',
  date: mapping?.fields.date ?? '',
  year: mapping?.fields.year ?? '',
  metadata: (mapping?.fields.metadata ?? []).map(columnOf),
});

/** First guesses from the file's own column names, for a mapping not chosen yet. */
export const guessedFields = (columns: string[]): ShownFields => {
  const pick = (...names: string[]) => names.find((n) => columns.includes(n)) ?? '';
  const text = pick('text', 'body', 'content', 'summary');
  return {
    ...shownFields(undefined),
    id: pick('id', 'record_id', 'uuid'),
    title: pick('title', 'name', 'tittel'),
    text: text ? [text] : [],
    url: pick('url', 'source_url', 'link'),
  };
};

/** The stored mapping with the shown fields put in; everything the form does not show is kept. */
export const withShownFields = (
  stored: ParquetMapping | undefined,
  shown: ShownFields,
): ParquetMapping => {
  // Matched by position, then by column, so a column stored twice under two names stays as stored.
  const left: (ParquetMetadataField | undefined)[] = [...(stored?.fields.metadata ?? [])];
  const holds = (at: number, column: string) => {
    const field = left[at];
    return field !== undefined && columnOf(field) === column;
  };
  const keep = (column: string, at: number): ParquetMetadataField => {
    const found = holds(at, column) ? at : left.findIndex((_, i) => holds(i, column));
    const field = left[found];
    if (found < 0 || field === undefined) return column;
    left[found] = undefined;
    return field;
  };
  const optional = { url: shown.url, date: shown.date, year: shown.year };
  const rest = { ...(stored?.fields ?? {}) };
  delete rest.url;
  delete rest.date;
  delete rest.year;
  return {
    ...(stored ?? {}),
    fields: {
      ...rest,
      id: shown.id,
      title: shown.title,
      text: shown.text,
      ...Object.fromEntries(Object.entries(optional).filter(([, column]) => column)),
      metadata: shown.metadata.map(keep),
    },
  };
};

export interface ColumnProblems {
  /** The required fields that have no column. */
  required: ('id' | 'title' | 'text')[];
  tooManyText: boolean;
  tooManyMetadata: boolean;
  /** Each chosen column the file does not have, by the field that names it. */
  id?: string;
  title?: string;
  text?: string[];
  url?: string;
  date?: string;
  year?: string;
  metadata?: string[];
}

/** The most columns the mapping takes, from ParquetMapping@v1; none when the schema has not loaded. */
export interface ColumnLimits {
  text?: number | undefined;
  metadata?: number | undefined;
}

/** What stops a save: a missing required field, too many columns, or a column the file lacks. */
export const columnProblems = (
  shown: ShownFields,
  columns: string[],
  limits: ColumnLimits,
): ColumnProblems => {
  const known = new Set(columns);
  const absent = (c: string) => c !== '' && !known.has(c);
  const problems: ColumnProblems = {
    required: [
      ...(shown.id ? [] : (['id'] as const)),
      ...(shown.title ? [] : (['title'] as const)),
      ...(shown.text.length ? [] : (['text'] as const)),
    ],
    tooManyText: limits.text !== undefined && shown.text.length > limits.text,
    tooManyMetadata: limits.metadata !== undefined && shown.metadata.length > limits.metadata,
  };
  for (const key of ['id', 'title', 'url', 'date', 'year'] as const)
    if (absent(shown[key])) problems[key] = shown[key];
  for (const key of ['text', 'metadata'] as const) {
    const gone = shown[key].filter(absent);
    if (gone.length) problems[key] = gone;
  }
  return problems;
};

/** Every column a save would name that the file lacks, in the form's order. */
export const missingOf = (problems: ColumnProblems) => [
  ...new Set(
    [
      problems.id,
      problems.title,
      ...(problems.text ?? []),
      problems.url,
      problems.date,
      problems.year,
      ...(problems.metadata ?? []),
    ].filter((c): c is string => !!c),
  ),
];

export const hasProblems = (p: ColumnProblems) =>
  p.required.length > 0 || p.tooManyText || p.tooManyMetadata || missingOf(p).length > 0;

/** A preview of a JSONL file's first lines only cannot say a key is absent: a run checks every line. */
export const refusesMissing = (preview: SourcePreview | undefined) => preview?.sampled !== true;

/** The problems that stop a save: a key a sampled preview lacks is left to the run. */
export const savingProblems = (
  p: ColumnProblems,
  preview: SourcePreview | undefined,
): ColumnProblems =>
  refusesMissing(preview)
    ? p
    : { required: p.required, tooManyText: p.tooManyText, tooManyMetadata: p.tooManyMetadata };
