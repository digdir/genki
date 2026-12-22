import type { DocumentFile } from './converter.js';
import { isHtmlFile, pageMeta } from './documents.js';
import { htmlToPage } from './html.js';
import { parquetSource, plainParquetValue, type ParquetMapping } from './parquet.js';
import type { PreviewDocument, SourcePreview } from './pipeline-sources.js';
import { SourceRefused } from './source-refused.js';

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

interface PageRules {
  meta?: string[] | undefined;
  labels?: Record<string, string> | undefined;
  select?: Record<string, string> | undefined;
}

/** One page as a preview: each named field's value as a run keeps it, and the fields it lacks. */
export const previewOfPage = (
  file: DocumentFile,
  rules: PageRules,
  page: { origin: string; url?: string; fallback?: string; pages: string[] },
): SourcePreview => {
  if (!isHtmlFile(file, page.fallback))
    throw new SourceRefused('the page is not HTML, so no fields are read from it');
  const { meta = [], labels = {}, select = {} } = rules;
  const html = new TextDecoder().decode(file.bytes);
  const read = htmlToPage(html);
  const fields = pageMeta(html, { meta, labels, select })?.fields ?? {};
  const names = [...new Set([...meta, ...Object.keys(labels), ...Object.keys(select)])];
  return {
    file: page.origin,
    files: page.pages.length,
    columns: [],
    rows: [],
    missing: names.filter((name) => !Object.hasOwn(fields, name)),
    documents: [
      {
        sourceId: page.origin,
        title: cut(read.title ?? page.origin, previewTextMax),
        markdown: cut(read.markdown, previewMarkdownMax),
        ...(page.url ? { url: page.url } : {}),
        fields,
      },
    ],
    pages: page.pages,
  };
};
