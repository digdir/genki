/** Conversion units for chunker tests, stored as `doclingParts` stores them. */
import {
  codePointLength,
  type ConversionPart,
  type ConversionUnit,
  type PartKind,
} from '@genai/port-knowledge';

export interface Spec {
  kind?: PartKind;
  text: string;
  level?: number | null;
  /** The pages the part reaches; the first is where it starts. */
  pages?: number[];
  layer?: ConversionPart['layer'];
}

export const heading = (text: string, level: number | null, page = 1): Spec => ({
  kind: 'section_header',
  text,
  level,
  pages: [page],
});
export const para = (text: string, page = 1): Spec => ({ kind: 'text', text, pages: [page] });

/** Units as `doclingParts` stores them: spans joined by a blank line, heading paths from levels. */
export const unitsOf = (specs: Spec[]): ConversionUnit[] => {
  let length = 0;
  const headings: { level: number; text: string }[] = [];
  const parts = specs.map((spec, seq): ConversionPart => {
    const kind = spec.kind ?? 'text';
    const layer = spec.layer ?? 'body';
    const isHeading = kind === 'section_header' || kind === 'title';
    let start: number | null = null;
    let end: number | null = null;
    if (layer === 'body') {
      const size = codePointLength(spec.text);
      start = size > 0 && length > 0 ? length + 2 : length;
      end = start + size;
      if (size > 0) length = end;
    }
    const level = isHeading ? (spec.level ?? null) : null;
    while (isHeading && (headings.at(-1)?.level ?? 0) >= (level ?? 1)) headings.pop();
    const headingPath = headings.map((h) => h.text);
    if (isHeading) headings.push({ level: level ?? 1, text: spec.text });
    return {
      seq,
      kind,
      layer,
      level,
      headingPath,
      text: spec.text,
      start,
      end,
      regions: (spec.pages ?? [1]).map((unit) => ({ unit, start, end })),
      native: `#/texts/${seq}`,
    };
  });
  const pages = [...new Set(parts.map((p) => p.regions[0]?.unit ?? 1))].sort((a, b) => a - b);
  return pages.map((unit) => {
    const held = parts.filter((p) => (p.regions[0]?.unit ?? 1) === unit);
    return {
      unit,
      kind: 'page',
      label: null,
      width: 600,
      height: 800,
      textStart: held[0]?.start ?? null,
      textEnd: held.at(-1)?.end ?? null,
      unitTo: Math.max(unit, ...held.flatMap((p) => p.regions.map((r) => r.unit))),
      seqFrom: held[0]?.seq ?? 0,
      seqTo: held.at(-1)?.seq ?? -1,
      parts: held,
    };
  });
};
