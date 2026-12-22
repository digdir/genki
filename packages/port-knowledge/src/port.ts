import type { ConversionState, ConverterKey } from './conversions.js';
import type { DocumentPartsRead, DocumentPartsRequest } from './document-parts.js';
import type { PartKind, PartRegion, UnitKind } from './parts.js';
import type { IndexDocument } from './writer.js';
export const residencies = ['norway', 'eu', 'global'] as const;
export type Residency = (typeof residencies)[number];

export const filterKinds = ['select', 'multiselect', 'text', 'range', 'boolean'] as const;
export type FilterKind = (typeof filterKinds)[number];
export type FieldFilter = FilterKind | FilterKind[];

export const filterValueTypes = ['string', 'integer'] as const;
export type FilterValueType = (typeof filterValueTypes)[number];

export const kindsOf = (field: FieldFilter): FilterKind[] =>
  Array.isArray(field) ? field : [field];

export type KnowledgeCapability =
  | 'search.text'
  | 'search.vector'
  | 'search.hybrid'
  | 'fetch'
  | 'range'
  | 'parts'
  | 'facets'
  | `filter.${FilterKind}`;

export const searchCapabilities = ['search.text', 'search.vector', 'search.hybrid'] as const;

export const knowledgeCapabilities: readonly KnowledgeCapability[] = [
  ...searchCapabilities,
  'fetch',
  'range',
  'parts',
  'facets',
  ...filterKinds.map((k) => `filter.${k}` as const),
];

export const legacyCapabilities: readonly KnowledgeCapability[] = knowledgeCapabilities.filter(
  (c) => c !== 'search.vector' && c !== 'search.hybrid' && c !== 'parts',
);

export const knowledgeProfiles = {
  content: 'content',
  metadata: 'metadata',
  phrase: 'phrase',
  docTitle: 'doc-title',
} as const;
export type KnowledgeProfile = (typeof knowledgeProfiles)[keyof typeof knowledgeProfiles];

export type FilterClause =
  | string
  | number
  | boolean
  | (string | number)[]
  | { not: (string | number)[] }
  | { contains: string[] }
  | { gte?: number | string; lte?: number | string };

export type FilterValue = FilterClause | { all: FilterClause[] };

export const matchAllQuery = '*';

export interface SearchRequest {
  query: string;
  profile?: string;
  filters?: Record<string, FilterValue>;
  limit?: number;
}

export interface Hit {
  id: string;
  score: number;
  text: string;
  title?: string;
  url?: string;
  document?: string;
  position?: number;
  fields: Record<string, unknown>;
}

export interface SearchResult {
  hits: Hit[];
  found?: number;
  warning?: string;
}

export const documentSortKeys = ['title', 'year', 'updated'] as const;
export type DocumentSortKey = (typeof documentSortKeys)[number];
export type SortDirection = 'asc' | 'desc';

export interface DocumentSort {
  key: DocumentSortKey;
  direction: SortDirection;
}

export interface DocumentListing {
  query: boolean;
  sort: DocumentSortKey[];
}

export { maxDocumentQueryLength } from '@genai/contracts';

export interface DocumentsRequest {
  ids?: string[];
  filters?: Record<string, FilterValue>;
  limit?: number;
  offset?: number;
  /** Keeps the documents whose title, or a value of a declared filter field but `doc_num`, holds it, ignoring case. */
  query?: string;
  sort?: DocumentSort;
}

export interface DocumentSummary {
  id: string;
  title?: string;
  url?: string;
  fields: Record<string, unknown>;
}

export interface DocumentPage {
  documents: DocumentSummary[];
  found?: number;
}

export type CitationStatus = 'found' | 'earlier' | 'withdrawn' | 'unknown';

/** What a cited document id is now: in the generation, an earlier id of a document in it, withdrawn on a date, or unknown. */
export interface CitationResolution {
  cited: string;
  status: CitationStatus;
  document?: string;
  title?: string;
  url?: string;
  /** The day the document was deleted or withdrawn, as YYYY-MM-DD. */
  withdrawnOn?: string;
}

/**
 * How a read around a hit follows its file (ADR 0055, "Chunks and reads"): the n body parts before
 * and after the hit, the hit's section, or the units holding the hit and n units on each side.
 */
export const partReads = ['neighbours', 'section', 'units'] as const;
export type PartRead = (typeof partReads)[number];

/** The most parts or units on each side, and the most characters, a read around a hit returns. */
export const maxPartsAround = 5;
export const maxPartsBudget = 20_000;

/** A body part as a read around a hit returns it, with its regions so it can be cited exactly. */
export interface ReadPart {
  seq: number;
  kind: PartKind;
  level: number | null;
  headingPath: string[];
  text: string;
  start: number | null;
  end: number | null;
  regions: PartRegion[];
}

export interface PartsRead {
  /** In reading order, cut on a part boundary at the budget. */
  parts: ReadPart[];
  /**
   * The units the parts cover, in order, with the label a reader cites each by and their kind: only a
   * `page` unit names a page (issue 1277). An engine that does not give the kind reads as pages.
   */
  units: { unit: number; label: string | null; kind?: UnitKind }[];
  /** True when parts were left out to keep the text within the budget. */
  cut: boolean;
}

export interface FacetValue {
  value: string;
  count: number;
}

export interface DatasetInfo {
  id: string;
  residency: Residency;
  filters: Record<string, FieldFilter>;
  profiles: string[];
  engine?: string;
  capabilities?: KnowledgeCapability[];
  documentListing?: DocumentListing;
}

/** A port that declares no capabilities keeps everything it offered before capabilities existed. */
export const capabilitiesOf = (info: DatasetInfo): readonly KnowledgeCapability[] =>
  info.capabilities ?? legacyCapabilities;

export interface KnowledgePort {
  info(): DatasetInfo;
  search(request: SearchRequest): Promise<SearchResult>;
  searchMany(requests: SearchRequest[]): Promise<SearchResult[]>;
  fetch(ids: string[]): Promise<Hit[]>;
  range(document: string, from: number, to: number): Promise<Hit[]>;
  /** The parts around a chunk made from parts; none for a chunk made from pages. */
  parts?(chunkId: string, read: PartRead, n: number, budget: number): Promise<PartsRead>;
  /** One page or section of a document's parts, from what the index stored (issue 1777). */
  documentParts?(request: DocumentPartsRequest): Promise<DocumentPartsRead>;
  facets(
    fields: string[],
    filters?: Record<string, FilterValue>,
  ): Promise<Record<string, FacetValue[]>>;
  documents?(request: DocumentsRequest): Promise<DocumentPage>;
  resolveCitations?(ids: string[]): Promise<CitationResolution[]>;
  /** The dataset's conversion state, with `current` as the worker's own Docling (issue 921). */
  conversionState?(current: ConverterKey): Promise<ConversionState>;
  export?: DatasetExport;
}

export interface DatasetExport {
  vectors: boolean;
  documents(): AsyncIterable<IndexDocument>;
  count(cap: number): Promise<number>;
  /** The documents without their chunks, for a copy that reads each one later (#366). */
  list?(): AsyncIterable<ExportedDocument>;
  /** One document with its chunks, or undefined when the engine no longer has it. */
  document?(id: string): Promise<IndexDocument | undefined>;
}

/** A document as an export lists it: what an engine keeps of it, without its chunks. */
export type ExportedDocument = Omit<IndexDocument, 'chunks' | 'phrases'>;

export type KnowledgeErrorCode =
  | 'rate_limited'
  | 'unavailable'
  | 'bad_request'
  | 'unauthorized'
  | 'cancelled'
  /** The engine stopped the search at the endpoint's time limit. */
  | 'timeout'
  | 'residency'
  | 'forbidden'
  | 'unsupported';

export class KnowledgeError extends Error {
  constructor(
    readonly code: KnowledgeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'KnowledgeError';
  }
}
