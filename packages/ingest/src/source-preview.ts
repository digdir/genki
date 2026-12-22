import { parquetSource, plainParquetValue, type ParquetMapping } from './parquet.js';
import type { PreviewDocument } from './pipeline-sources.js';

const previewTextMax = 500;
const previewMarkdownMax = 2000;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** A cell for a preview: plain JSON, with long text cut so a wide row stays small. */
export const previewCell = (value: unknown): unknown => {
  const v = plainParquetValue(value);
  if (typeof v === 'string') return cut(v, previewTextMax);
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.slice(0, 20).map(previewCell);
  if (v && typeof v === 'object')
    return cut(
      JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? x.toString() : x)),
      previewTextMax,
    );
  return v ?? null;
};

/** The first rows of a table as the documents a run makes of them, cut short; lookups are not read. */
export const previewDocuments = async (
  mapping: ParquetMapping,
  rows: Record<string, unknown>[],
  origin: string,
): Promise<PreviewDocument[]> => {
  const documents: PreviewDocument[] = [];
  const mapped = parquetSource({ rows, mapping: { ...mapping, lookups: [] }, origin });
  for await (const record of mapped.records())
    documents.push({
      sourceId: record.sourceId,
      title: cut(record.title, previewTextMax),
      markdown: cut(record.markdown, previewMarkdownMax),
      ...(record.url ? { url: record.url } : {}),
      fields: Object.fromEntries(
        Object.entries(record.fields).map(([k, v]) => [k, previewCell(v)]),
      ),
      ...(record.skip ? { skip: record.skip } : {}),
    });
  return documents;
};
