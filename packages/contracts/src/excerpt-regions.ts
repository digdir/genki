/** `[x0, y0, x1, y1]` as fractions of the page from its top left, as the reader sees it. */
export type RegionBox = [number, number, number, number];

/** Where a part of an excerpt is on a page of its PDF (ADR 0095). */
export interface ExcerptRegion {
  page: number;
  box: RegionBox;
  /** The part's span of the excerpt's text on that page, in code points, end exclusive. */
  start: number;
  end: number;
}

/** A conversion part as a read around a hit gives it (ADR 0055), as far as placing it needs. */
export interface PlacedPart {
  kind?: string;
  text: string;
  start?: number | null;
  regions: {
    unit: number;
    box?: RegionBox;
    start?: number | null;
    end?: number | null;
  }[];
}

export interface PlacedParts {
  parts: PlacedPart[];
  units: { unit: number; kind?: string }[];
}

/** How much of a cut part's start must match for the text to be that part. */
const cutPrefix = 24;

const pointsIn = (text: string) => [...text].length;

const round = (n: number) => Math.round(n * 1e4) / 1e4;

const fraction = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;

/** A box that can be drawn: in the page, the right way round, and less than the whole page. */
const drawable = (box: unknown): box is RegionBox => {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(fraction)) return false;
  const [x0, y0, x1, y1] = box as RegionBox;
  return x1 > x0 && y1 > y0 && !(x0 <= 0.01 && y0 <= 0.01 && x1 >= 0.99 && y1 >= 0.99);
};

const isTable = (part: PlacedPart) => part.kind === 'table' || part.kind === 'document_index';

/** Where a part stands in the text on lines of its own, so never inside another part's text. */
const placeOf = (text: string, part: PlacedPart, from: number) => {
  if (!part.text) return -1;
  let at = text.indexOf(part.text, from);
  while (at >= 0) {
    const end = at + part.text.length;
    if ((at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n'))
      return at;
    at = text.indexOf(part.text, at + 1);
  }
  return -1;
};

/** Each part's span of the excerpt's text; none for a part the text does not hold. */
const spansIn = (text: string, parts: PlacedPart[]) => {
  let cursor = 0;
  return parts.map((part, i) => {
    if (!part.text) return undefined;
    const at = placeOf(text, part, cursor);
    if (at >= 0) {
      cursor = at + part.text.length;
      return { from: at, to: cursor, whole: true };
    }
    // A run of a table's rows, or a part cut at a limit: the text up to the next part it holds.
    const next = parts
      .slice(i + 1)
      .map((p) => placeOf(text, p, cursor))
      .find((n) => n >= 0);
    const gap = text.slice(cursor, next);
    const from = cursor + gap.length - gap.trimStart().length;
    const to = cursor + gap.trimEnd().length;
    const head = text.slice(from, Math.min(to, from + cutPrefix)).split('\n', 1)[0] ?? '';
    if (to <= from || !(isTable(part) || part.text.startsWith(head))) return undefined;
    cursor = to;
    return { from, to, whole: false };
  });
};

/** The places of an excerpt's text on its pages, from the parts it was read from (ADR 0095). */
export const excerptRegions = (
  text: string,
  read: PlacedParts,
  pages: { page?: number | undefined; pageEnd?: number | undefined },
): ExcerptRegion[] => {
  if (pages.page === undefined) return [];
  const first = pages.page;
  const last = pages.pageEnd ?? first;
  const kinds = new Map(read.units.map((u) => [u.unit, u.kind ?? 'page']));
  const spans = spansIn(text, read.parts);
  return read.parts.flatMap((part, i) => {
    const span = spans[i];
    if (!span) return [];
    const start = pointsIn(text.slice(0, span.from));
    const end = start + pointsIn(text.slice(span.from, span.to));
    return part.regions.flatMap((r): ExcerptRegion[] => {
      if (r.unit < first || r.unit > last || kinds.get(r.unit) !== 'page') return [];
      if (!drawable(r.box)) return [];
      const placed = { page: r.unit, box: r.box.map(round) as RegionBox };
      const known = span.whole && part.start != null && r.start != null && r.end != null;
      if (!known) return [{ ...placed, start, end }];
      const offset = start - (part.start as number);
      return [
        {
          ...placed,
          start: Math.max(start, offset + (r.start as number)),
          end: Math.min(end, offset + (r.end as number)),
        },
      ];
    });
  });
};

const wholeNumber = (n: unknown, least: number): n is number =>
  Number.isInteger(n) && Number(n) >= least;

/** An excerpt's `regions` as another program sent or stored them: only the well-formed ones. */
export const regionsFrom = (raw: unknown): { regions?: ExcerptRegion[] } => {
  if (!Array.isArray(raw)) return {};
  const regions = raw.flatMap((r: unknown): ExcerptRegion[] => {
    if (typeof r !== 'object' || r === null) return [];
    const { page, box, start, end } = r as Record<string, unknown>;
    return wholeNumber(page, 1) && drawable(box) && wholeNumber(start, 0) && wholeNumber(end, start)
      ? [{ page, box, start, end }]
      : [];
  });
  return regions.length ? { regions } : {};
};
