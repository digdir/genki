/** Reading a document's parts one page or section at a time, as the index was built from them (issue 1777). */
import type { ConversionPart, PartKind, UnitKind } from './parts.js';

/** The most parts and characters one read of a page or section returns; `next` names where to go on. */
export const maxDocumentParts = 300;
export const maxDocumentPartsCharacters = 200_000;

/** The index's own conversion, the newest parts of the same bytes, stored page text, or only chunks. */
export const partsSources = ['index', 'newest', 'pages', 'chunks'] as const;
export type PartsSource = (typeof partsSources)[number];

export interface DocumentPartsFile {
  /** From 1, in the order the index holds the document's files. */
  number: number;
  sha256: string | null;
  source: PartsSource;
  /** The stored conversion the parts are read from; absent for `chunks`. */
  conversion?: {
    converter: string;
    version: string;
    derivation: string;
    derivationVersion: number;
  };
  /** Pages or sections; absent for `chunks`. */
  units?: number;
  unitKind?: UnitKind;
  /** Stored parts, page headers and footers with them; absent for `pages` and `chunks`. */
  parts?: number;
  chunks: number;
  /** The first and last position of the file's chunks in the document. */
  positions: [from: number, to: number];
}

/** A part of a chunk as a list shows it: enough to name it and to go to it on another page. */
export interface ChunkPart {
  seq: number;
  kind: PartKind;
  level: number | null;
  /** The first page or section it is on. */
  unit: number;
  /** The start of its text. */
  text: string;
}

export interface DocumentPartsChunk {
  id: string;
  position: number;
  text: string;
  /** The line search puts in front of the text. */
  contextLine: string | null;
  headingPath: string[];
  pageFrom: number | null;
  pageTo: number | null;
  metadata: Record<string, unknown>;
  /** The chunk's span of the parts and of the conversion's text; null when it was not cut from them. */
  seqFrom: number | null;
  seqTo: number | null;
  textStart: number | null;
  textEnd: number | null;
  /** The body parts it was cut from, in order; empty when it was not cut from parts. */
  parts: ChunkPart[];
}

export interface DocumentPartsRead {
  files: DocumentPartsFile[];
  /** How the index cut its chunks, when the index recorded it. */
  chunking?: Record<string, unknown>;
  /** The page or section asked for; absent when the file holds none with that number. */
  unit?: {
    unit: number;
    kind: UnitKind;
    label: string | null;
    width: number | null;
    height: number | null;
    parts: ConversionPart[];
    chunks: DocumentPartsChunk[];
    /** The page's chunks were more than one read gives, and the last are left out. */
    chunksCut?: boolean;
    /** Where the next read of the same page goes on, when this one was cut. */
    next?: number;
  };
}

export interface DocumentPartsRequest {
  document: string;
  /** From 1. */
  file: number;
  /** From 1. */
  unit: number;
  /** The first part to return, by its number in the reading order; 0 for the whole page. */
  from: number;
}
