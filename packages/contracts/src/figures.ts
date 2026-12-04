import type { Part } from './index.js';

/** A figure under an answer, drawn from a tool's own data, never from the model's words (ADR 0085). */

export const FIGURES_MIME = 'application/vnd.genai.figures+json';

export interface FigureText {
  nb: string;
  en: string;
}

export interface FigureColumn {
  key: string;
  label: FigureText;
  numeric?: boolean;
}

export type FigureCell = string | number | null;

export interface Figure {
  title: FigureText;
  table: { columns: FigureColumn[]; rows: Record<string, FigureCell>[] };
  tree?: { root: string; items: string[] };
  chart?: { bars: { label: string; value: number }[]; note?: FigureText };
  source: { cite: FigureText; credit?: FigureText; url?: string };
}

export const maxFigureRows = 500;
export const maxFiguresPerAnswer = 5;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const textOf = (v: unknown): FigureText | undefined =>
  isObject(v) && typeof v.nb === 'string' && typeof v.en === 'string' && (v.nb || v.en)
    ? { nb: v.nb, en: v.en }
    : undefined;

const cellOf = (v: unknown): FigureCell | undefined =>
  v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))
    ? v
    : undefined;

const httpUrl = (v: unknown) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v : undefined);

/** A figure from the wire, or undefined when it is not one; unknown fields are dropped. */
export const figureOf = (raw: unknown): Figure | undefined => {
  if (!isObject(raw) || !isObject(raw.table) || !isObject(raw.source)) return undefined;
  const title = textOf(raw.title);
  const cite = textOf(raw.source.cite);
  if (!title || !cite || !Array.isArray(raw.table.columns) || !Array.isArray(raw.table.rows))
    return undefined;
  const columns: FigureColumn[] = [];
  for (const c of raw.table.columns) {
    const label = isObject(c) ? textOf(c.label) : undefined;
    if (!isObject(c) || typeof c.key !== 'string' || !c.key || !label) return undefined;
    columns.push({ key: c.key, label, ...(c.numeric === true ? { numeric: true } : {}) });
  }
  if (columns.length === 0) return undefined;
  const rows = raw.table.rows.slice(0, maxFigureRows).flatMap((r) => {
    if (!isObject(r)) return [];
    const row: Record<string, FigureCell> = {};
    for (const { key } of columns) row[key] = cellOf(r[key]) ?? null;
    return [row];
  });
  const tree =
    isObject(raw.tree) &&
    typeof raw.tree.root === 'string' &&
    Array.isArray(raw.tree.items) &&
    raw.tree.items.every((i) => typeof i === 'string')
      ? { root: raw.tree.root, items: (raw.tree.items as string[]).slice(0, maxFigureRows) }
      : undefined;
  const bars =
    isObject(raw.chart) && Array.isArray(raw.chart.bars)
      ? raw.chart.bars.flatMap((b) =>
          isObject(b) &&
          typeof b.label === 'string' &&
          typeof b.value === 'number' &&
          Number.isFinite(b.value)
            ? [{ label: b.label, value: b.value }]
            : [],
        )
      : [];
  const note = isObject(raw.chart) ? textOf(raw.chart.note) : undefined;
  const credit = textOf(raw.source.credit);
  const url = httpUrl(raw.source.url);
  return {
    title,
    table: { columns, rows },
    ...(tree ? { tree } : {}),
    ...(bars.length
      ? { chart: { bars: bars.slice(0, maxFigureRows), ...(note ? { note } : {}) } }
      : {}),
    source: { cite, ...(credit ? { credit } : {}), ...(url ? { url } : {}) },
  };
};

export const figuresFrom = (raw: unknown): Figure[] =>
  Array.isArray(raw)
    ? raw
        .flatMap((f) => {
          const figure = figureOf(f);
          return figure ? [figure] : [];
        })
        .slice(0, maxFiguresPerAnswer)
    : [];

export const figuresPart = (figures: readonly Figure[]): Part => ({
  mime: FIGURES_MIME,
  body: { kind: 'json', json: { figures } },
});

export const figuresOf = (parts: readonly Part[]): Figure[] =>
  parts
    .flatMap((p) =>
      p.mime === FIGURES_MIME && p.body.kind === 'json' && isObject(p.body.json)
        ? figuresFrom(p.body.json.figures)
        : [],
    )
    .slice(0, maxFiguresPerAnswer);
