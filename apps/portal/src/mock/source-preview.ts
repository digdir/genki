import type { ParquetMapping, SourcePreview } from '../api/datasets';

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

/** The mock's answer to a source preview: the same columns for any source, as the API would read them. */
export const mockSourcePreview = (body: { mapping?: ParquetMapping }): SourcePreview => {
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
