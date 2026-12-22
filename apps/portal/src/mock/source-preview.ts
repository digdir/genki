import type { PagePreviewSource, ParquetMapping, SourcePreview } from '../api/datasets';

// A table like Every AI Policy Ever, for the portal's mock API and its tests.
const columns = [
  { name: 'record_id', type: 'STRING' },
  { name: 'name', type: 'STRING' },
  { name: 'summary', type: 'STRING' },
  { name: 'country', type: 'STRING' },
  { name: 'source_url', type: 'STRING' },
  { name: 'published', type: 'DATE' },
];

const rows = Array.from({ length: 5 }, (_, i) => ({
  record_id: `rec${i + 1}`,
  name: `AI policy ${i + 1}`,
  summary: `What policy ${i + 1} says about AI.`,
  country: i % 2 ? 'Norway' : 'Sweden',
  source_url: `https://policies.example/${i + 1}`,
  published: `202${i}-01-15`,
}));

const columnOf = (field: string | { column: string }) =>
  typeof field === 'string' ? field : field.column;

const mapped = (m: ParquetMapping) => [
  m.fields.id,
  m.fields.title,
  ...m.fields.text,
  ...[m.fields.url, m.fields.date, m.fields.year].filter((c): c is string => !!c),
  ...(m.fields.metadata ?? []).map(columnOf),
];

// A JSONL file like ki-tiltak.jsonl; one named with "feil" has a fourth line a run stops on.
const lines = [
  {
    id: 't1',
    navn: 'Chatbot for byggesøknader',
    beskrivelse: 'Svarer på spørsmål om byggesøknader.',
    fase: 'I drift',
    virksomhet: ['Oslo kommune'],
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t1',
  },
  {
    id: 't2',
    navn: 'Sortering av post',
    beskrivelse: 'Fordeler innkommende post.',
    fase: 'Pilot',
    virksomhet: ['Skatteetaten'],
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t2',
  },
  {
    id: 't3',
    navn: 'Oppsummering av høringssvar',
    beskrivelse: 'Lager utkast til oppsummeringer.',
    fase: 'Idé',
    virksomhet: ['Digdir'],
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t3',
  },
];
const keys = Object.keys(lines[0] ?? {}).map((name) => ({
  name,
  type: name === 'virksomhet' ? 'array' : 'string',
}));

/** The mock's answer to a JSONL preview: the same keys for any file. */
const mockJsonlPreview = (body: {
  url?: string;
  upload?: { name: string };
  mapping?: ParquetMapping;
}): SourcePreview => {
  const known = new Set(keys.map((c) => c.name));
  const mapping = body.mapping;
  const missing = mapping ? [...new Set(mapped(mapping))].filter((c) => !known.has(c)) : [];
  return {
    file: body.url ?? 'upload://999888777/ki-tiltak/ki-tiltak.jsonl',
    files: 1,
    columns: keys,
    rows: lines,
    missing,
    refused: /feil/.test(body.url ?? body.upload?.name ?? '')
      ? [{ line: 4, reason: 'not valid JSON' }]
      : [],
    sampled: false,
    documents:
      mapping && missing.length === 0
        ? lines.map((row) => ({
            sourceId: String(row[mapping.fields.id as keyof typeof row]),
            title: String(row[mapping.fields.title as keyof typeof row]),
            markdown: mapping.fields.text
              .map((c) => String(row[c as keyof typeof row]))
              .join('\n\n'),
            fields: Object.fromEntries(
              (mapping.fields.metadata ?? []).map((f) => [
                typeof f === 'string' ? f : f.as,
                row[columnOf(f) as keyof typeof row],
              ]),
            ),
          }))
        : [],
  };
};

// A note like regjeringen.no's EØS notes, for trying page fields on.
const noteValues: Record<string, string> = {
  'dc.date': '2026-10-30',
  'Celexnr.': '32024R1689',
  '.eos-sakstrinn li.selected': 'Til vurdering i EFTA',
};

/** The mock's answer to trying a website or upload source's fields on one page. */
export const mockPagePreview = (source: PagePreviewSource): SourcePreview => {
  const page = source.page ?? 'https://testetaten.example.no/eos/ki-forordningen/';
  const wanted: [string, string][] = [
    ...(source.meta ?? []).map((name): [string, string] => [name, name]),
    ...Object.entries(source.labels ?? {}),
    ...Object.entries(source.select ?? {}),
  ];
  const fields = Object.fromEntries(
    wanted.flatMap(([name, from]) => (noteValues[from] ? [[name, noteValues[from]]] : [])),
  );
  return {
    file: page,
    files: 1,
    columns: [],
    rows: [],
    missing: wanted.map(([name]) => name).filter((name) => !(name in fields)),
    documents: [
      {
        sourceId: page,
        title: 'KI-forordningen',
        markdown: 'Notatet om KI-forordningen.',
        ...(source.kind === 'website' ? { url: page } : {}),
        fields,
      },
    ],
    pages: source.page ? [page] : [page, 'https://testetaten.example.no/eos/dataforordningen/'],
  };
};

/** The mock's answer to a source preview: the same columns for any source, as the API would read them. */
export const mockSourcePreview = (body: {
  kind?: string;
  url?: string;
  upload?: { name: string };
  mapping?: ParquetMapping;
}): SourcePreview => {
  if (body.kind === 'jsonl') return mockJsonlPreview(body);
  const known = new Set(columns.map((c) => c.name));
  const missing = body.mapping
    ? [...new Set(mapped(body.mapping))].filter((c) => !known.has(c))
    : [];
  const mapping = body.mapping;
  return {
    file: 'hf://datasets/kelkalot/every-ai-policy-ever/data/records.parquet',
    files: 1,
    columns,
    rowCount: 391,
    rows,
    missing,
    documents:
      mapping && missing.length === 0
        ? rows.map((row) => ({
            sourceId: String(row[mapping.fields.id as keyof typeof row]),
            title: String(row[mapping.fields.title as keyof typeof row]),
            markdown: mapping.fields.text
              .map((c) => String(row[c as keyof typeof row]))
              .join('\n\n'),
            fields: Object.fromEntries(
              (mapping.fields.metadata ?? []).map((f) => [
                typeof f === 'string' ? f : f.as,
                row[columnOf(f) as keyof typeof row],
              ]),
            ),
          }))
        : [],
  };
};
