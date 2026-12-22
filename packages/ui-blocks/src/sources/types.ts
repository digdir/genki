import type { ExcerptRegion } from '@genai/contracts';

/** An excerpt as the frontend contract sends it, and what a host knows beyond it. */
export interface SourceExcerpt {
  chunkId: string;
  text: string;
  position?: number | undefined;
  /** Its section path, «Kapittel 3 › 3.4 Digitalisering». */
  heading?: string | undefined;
  page?: number | undefined;
  /** The page the excerpt ends on, when it runs on past `page`: «side 12–13». */
  pageEnd?: number | undefined;
  /** A «Les side N» link is drawn only when this opens that page, `#page=N`. */
  url?: string | undefined;
  /** Where its text is on its PDF's pages; Dokumentvisning draws the cited part's box (ADR 0095). */
  regions?: readonly ExcerptRegion[] | undefined;
  textUnavailable?: boolean | undefined;
  textLoading?: boolean | undefined;
}

/** A source document as the frontend contract sends it (`sources[]`). */
export interface SourceDocument {
  index?: number | undefined;
  title: string;
  url?: string | undefined;
  documentId?: string | undefined;
  excerpts: readonly SourceExcerpt[];
  excerpt?: string | undefined;
  version?: string | undefined;
  publishedAt?: string | undefined;
  documentType?: string | undefined;
  publisher?: string | undefined;
  concernedYear?: number | undefined;
  /** A host's own line under the title, instead of the block's. */
  meta?: readonly string[] | undefined;
  /**
   * A source from a tool's own data, not a document: its excerpt is «Oppslag N», its text Markdown
   * that ends with the data's cite line and credit (#758).
   */
  kind?: 'lookup' | undefined;
  credit?: { text: string; licence?: string | undefined; url?: string | undefined } | undefined;
  /** The person's own file: «conversation» for one sent in this chat, «kept» for a kept one (#1377). */
  own?: 'conversation' | 'kept' | undefined;
}

export interface SourceSelection {
  source: SourceDocument;
  excerpt?: SourceExcerpt;
}

/** The words a footnote rests on, in its excerpt's text (W3C TextQuoteSelector, ADR 0052). */
export interface TextQuote {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

/** Where a footnote sends the reader. */
export interface SourceTarget {
  chunkId?: string | undefined;
  documentId?: string | undefined;
  index?: number | undefined;
  /** The words the footnote rests on, marked in its excerpt; null when only another one's has any. */
  quote?: TextQuote | null | undefined;
}
