import {
  figureOf,
  maxCellCites,
  type Figure,
  type FigureCell,
  type FigureCites,
  type FigureText,
} from '@genai/contracts';
import { z } from 'zod';
import type { Block } from '../blocks.js';
import type { FlowChunk } from '../services.js';
import { chunkSchema } from './retrieval.js';
import { isTable, type FlowTable } from './table.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const cellOf = (value: unknown): FigureCell => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.trim() === '' ? null : text;
};

const both = (text: string) => ({ nb: text, en: text });

const citation = z.looseObject({ index: z.number(), chunkId: z.string() });

const figureInput = z.looseObject({
  table: z.unknown(),
  text: z.string().nullish(),
  citations: z.array(citation).nullish(),
  chunks: z.array(chunkSchema).nullish(),
});

const figureParams = z.strictObject({
  title: z
    .union([z.string().min(1), z.strictObject({ nb: z.string().min(1), en: z.string().min(1) })])
    .optional(),
  per: z.enum(['documents', 'organisations']).default('documents'),
});

const organisationsCite = (table: FlowTable, skipped: string[]) => {
  const rows = table.rows.length;
  const documents = new Set(
    table.rows.flatMap((row) =>
      Object.values(row.cells).flatMap((cell) =>
        cell.sources.flatMap((s) => (s.document ? [s.document] : [])),
      ),
    ),
  ).size;
  return {
    nb: `Kilde: ${documents} ${documents === 1 ? 'dokument' : 'dokumenter'} fra ${rows} ${rows === 1 ? 'virksomhet' : 'virksomheter'}.${skipped.length ? ` Ikke lest: ${skipped.length}.` : ''}`,
    en: `Source: ${documents} ${documents === 1 ? 'document' : 'documents'} from ${rows} ${rows === 1 ? 'organisation' : 'organisations'}.${skipped.length ? ` Not read: ${skipped.length}.` : ''}`,
  };
};

/** The figure of a checked table: a cell keeps its value only with an excerpt that was read. */
export const figureFromTable = (
  table: FlowTable,
  title: FigureText,
  per: 'documents' | 'organisations' = 'documents',
): { figure: Figure | undefined; cited: string[] } => {
  const cites: FigureCites = {};
  const cited: string[] = [];
  const first = table.columns[0]?.key;
  const rows = table.rows.map((row, r) => {
    const out: Record<string, FigureCell> = {};
    for (const { key } of table.columns) {
      const cell = row.cells[key];
      const ids = [
        ...new Set((cell?.sources ?? []).flatMap((s) => (s.chunkId ? [s.chunkId] : []))),
      ].slice(0, maxCellCites);
      const value = cellOf(cell?.value);
      const fromRecord =
        !!cell?.sources.length && cell.sources.every((s) => !s.chunkId && s.document);
      if (key !== first && ids.length === 0 && !fromRecord) {
        out[key] = null;
        continue;
      }
      out[key] = value;
      if (value !== null && ids.length) {
        (cites[String(r)] ??= {})[key] = ids;
        cited.push(...ids);
      }
    }
    return out;
  });
  const read = table.rows.length;
  const skipped = table.skipped.map((s) => s.document?.title ?? s.document?.document ?? '?');
  const figure = figureOf({
    title,
    origin: 'extracted',
    table: {
      columns: table.columns.map((c) => ({ key: c.key, label: c.text ?? both(c.label) })),
      rows,
      cites,
    },
    source: {
      cite:
        per === 'organisations'
          ? organisationsCite(table, skipped)
          : {
              nb: `Kilde: ${read} ${read === 1 ? 'dokument' : 'dokumenter'}.${skipped.length ? ` Kunne ikke lese: ${skipped.join(', ')}.` : ''}`,
              en: `Source: ${read} ${read === 1 ? 'document' : 'documents'}.${skipped.length ? ` Could not read: ${skipped.join(', ')}.` : ''}`,
            },
    },
  });
  return { figure, cited: [...new Set(cited)] };
};

export const researchFigureBlock: Block<
  z.infer<typeof figureInput>,
  z.infer<typeof figureParams>
> = {
  name: 'research-figure',
  version: '1',
  seconds: () => 0,
  description:
    'Turn an extracted table into a figure that shows the source of each cell, beside the cited summary',
  input: figureInput,
  params: figureParams,
  output: z.looseObject({
    figure: z.looseObject({}).nullable(),
    text: z.string(),
    chunks: z.array(chunkSchema),
    citations: z.array(citation),
  }),
  part: 'figure',
  run: async function* (_ctx, input, params) {
    yield* [];
    if (!isTable(input.table)) throw new Error('research-figure@1 needs the output of table@1');
    const table = input.table;
    const given = params.title ?? table.title;
    const title = given
      ? typeof given === 'string'
        ? both(given)
        : given
      : { nb: 'Funn per dokument', en: 'Findings per document' };
    const { figure, cited } = figureFromTable(table, title, params.per);
    const pool = new Map<string, FlowChunk>();
    for (const c of input.chunks ?? []) pool.set(c.chunkId, c);
    const own =
      isRecord(input.table) && Array.isArray(input.table.chunks) ? input.table.chunks : [];
    for (const c of own)
      if (isRecord(c) && typeof c.chunkId === 'string' && !pool.has(c.chunkId))
        pool.set(c.chunkId, c as unknown as FlowChunk);
    const citations = [...(input.citations ?? [])];
    let next = Math.max(0, ...citations.map((c) => c.index)) + 1;
    const named = new Set(citations.map((c) => c.chunkId));
    for (const id of cited)
      if (!named.has(id) && pool.has(id)) {
        citations.push({ index: next, chunkId: id });
        named.add(id);
        next += 1;
      }
    const chunks = [...pool.values()].filter((c) => named.has(c.chunkId));
    return { figure: figure ?? null, text: input.text ?? '', chunks, citations };
  },
};
