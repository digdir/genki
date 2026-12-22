/** A document's parts as the API answers them, one page or section at a time (ADR 0055). */

export interface PartRegionView {
  unit: number;
  /** `[x0, y0, x1, y1]` as fractions of the page from its top left. */
  box?: [number, number, number, number];
  locator?: { type: string; value: string };
  start: number | null;
  end: number | null;
}

/** The chunk a part is in, with the span of the part's text the chunk holds. */
export interface PartChunkLink {
  id: string;
  position: number;
  start?: number;
  end?: number;
}

export interface DocumentPartItem {
  key: string;
  seq?: number;
  kind: string;
  level: number | null;
  layer: string;
  headingPath: string[];
  text: string;
  html?: string;
  start: number | null;
  end: number | null;
  regions: PartRegionView[];
  /** Whether search reads the part; absent when the chunks were not cut from the parts. */
  searched?: boolean;
  chunks: PartChunkLink[];
}

export interface DocumentPartsChunkItem {
  id: string;
  position: number;
  text: string;
  /** The line search puts in front of the text. */
  contextLine: string | null;
  headingPath: string[];
  pageFrom: number | null;
  pageTo: number | null;
  metadata: Record<string, unknown>;
  textStart: number | null;
  textEnd: number | null;
  parts: { key: string; kind: string; level: number | null; unit: number; text: string }[];
}

export interface DocumentPartsFileItem {
  number: number;
  name?: string;
  sha256: string | null;
  /** `index`: the parts the chunks were cut from. `newest`, `pages`: parts of the same file. `chunks`: made now. */
  source: 'index' | 'newest' | 'pages' | 'chunks';
  conversion?: {
    converter: string;
    version: string;
    derivation: string;
    derivationVersion: number;
  };
  units?: number;
  unitKind?: 'page' | 'section';
  parts?: number;
  chunks: number;
  positions: [number, number];
  pdf?: { available: true } | { available: false; reason: string };
}

export interface DocumentPartsUnitItem {
  unit: number;
  kind: 'page' | 'section';
  label: string | null;
  width: number | null;
  height: number | null;
  parts: DocumentPartItem[];
  chunks: DocumentPartsChunkItem[];
  chunksCut?: boolean;
  /** Where the next read of the same page goes on, when it holds more. */
  next?: number;
}

export interface DocumentPartsData {
  files: DocumentPartsFileItem[];
  file: number;
  chunking?: Record<string, unknown>;
  unit?: DocumentPartsUnitItem;
}

/** The page or section to read, from 1; `from` goes on in one that was cut. */
export interface PartsPlace {
  file: number;
  unit: number;
  from: number;
}
