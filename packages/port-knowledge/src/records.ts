import type { IndexDocument } from './writer.js';

/**
 * Document records on the knowledge server (ADR 0042, "What is stored"), as the worker's ingest
 * and index jobs reach them. `packages/ingest` compares and indexes; a provider stores.
 */

/**
 * The owner of the records an engine switch copies into the knowledge database (#366). It is no
 * valid pipeline id, so no pipeline owns them until one takes them over.
 */
export const copyOwner = '_copy';

export interface ListedFile {
  name: string;
  /** The hash the source lists for the file, when it lists one without a download. */
  sha256?: string;
  /** A file a converter reads, so it gets a stored conversion; HTML and plain text do not. */
  converts?: boolean;
}

/**
 * Where a document's own fetch got a file's bytes (issue 631): the URL the verified bytes came from,
 * and whether that was the listed URL itself or a landing page's `citation_pdf_url`.
 */
export interface FetchedFrom {
  url: string;
  via: 'direct' | 'citation_pdf_url';
}

/** Query parameters whose value may be a credential: a signed or token URL is never stored. */
const credentialParam =
  /token|sig|signature|secret|password|passwd|pwd|auth|credential|session|key|code|ticket|jwt/i;

/**
 * The URL as it may be stored with a document's file, or undefined: never with a user or password
 * or a fragment in it, and never when a query parameter looks like it carries a credential
 * (issue 631). A citation adds its own fragment, such as `#page=N`.
 */
export const storableFetchUrl = (raw: string): string | undefined => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  for (const name of url.searchParams.keys()) if (credentialParam.test(name)) return undefined;
  url.username = '';
  url.password = '';
  url.hash = '';
  return url.toString();
};

/** One document as its source lists it, before anything is fetched. */
export interface ListedDocument {
  id: string;
  /** The source record as received; the index job loads the document from it. */
  record: Record<string, unknown>;
  /** What the metadata hash covers: the record without what changes when nothing does. */
  metadata: Record<string, unknown>;
  files: ListedFile[];
  /** Its listing could not read the page, so its index job runs even when nothing else changed. */
  unread?: boolean;
  /** Ids the source gave the document before it renumbered (ADR 0042); a citation resolves through them. */
  earlierIds?: string[];
}

/** A record its pipeline owns, with the change its run's generation has applied. */
export interface OwnedRecord {
  number: string;
  id: string;
  metadataHash: string;
  files: ListedFile[];
  state: 'stored' | 'skipped' | 'failed' | 'deleted' | null;
  missing: number;
  change: number;
  /** The change of this record that the generation holds, if any. */
  applied?: number;
  /** When the generation last wrote it, so a crawled page is downloaded again after a while. */
  appliedAt?: string;
  /** Owned by an engine switch's copy, not by this pipeline: a run that lists it takes it over (#366). */
  copied?: boolean;
  /** Another pipeline owns the record too, so this one's removal only gives up its ownership. */
  shared?: boolean;
}

/**
 * A change to one record. `new`, `changed` and `delete` take the next number in the change sequence.
 * `read` is the record's change when the run read it, 0 when its pipeline owned no such record: a
 * write whose record has changed since, such as by a push (issue 250), is left out.
 */
export type RecordWrite =
  | { kind: 'new' | 'changed'; listed: ListedDocument; metadataHash: string; read?: number }
  /** A listed record with no change; `earlierIds` replaces its earlier ids without a new change. */
  | { kind: 'seen'; id: string; earlierIds?: string[] }
  | { kind: 'missing'; id: string }
  | { kind: 'delete'; id: string; read?: number }
  /** The pipeline gives up a record another pipeline owns too; the document stays as it is. */
  | { kind: 'release'; id: string };

export interface RunCounts {
  new: number;
  changed: number;
  deleted: number;
  unchanged: number;
  /** Changed records a run that may write new records only kept as they are (issue 1656). */
  held?: number;
  /** Seen records their generation lacks, sent to index again, as an earlier delivery's pages. */
  pending?: number;
}

export interface RunPlan {
  writes: RecordWrite[];
  /** Ids of records whose index job the run sends, after the writes. */
  process: string[];
  counts: RunCounts;
  /** Index jobs the whole run has sent with this plan, its `process` included (issue 592). */
  sent: number;
}

/** The transaction a run's record changes commit in, so their index jobs commit with them. */
export interface RecordTransaction {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** A record as an index job reads it. */
export interface IndexRecord {
  number: string;
  dataset: string;
  id: string;
  record: Record<string, unknown>;
  state: OwnedRecord['state'];
  change: number;
  gone: number;
  /** The record's files as its listing named them, when the store reads them. */
  files?: ListedFile[];
}

/**
 * `checked`: a re-checked page that still answered, left as the generation holds it. `waiting`: a
 * file had no stored conversion, so the record waits on its convert job and nothing was written.
 */
export type IndexOutcome = 'stored' | 'skipped' | 'deleted' | 'checked' | 'waiting';

/**
 * A writer that cannot get its generation's lock, because VACUUM holds it or waits for it: the
 * job writes nothing and is sent again later (ADR 0042, "Heavy work", the pgvector 0.8.2 workaround).
 */
export class GenerationBusy extends Error {
  constructor(readonly generation: string) {
    super(`VACUUM holds generation ${generation}; the job is sent again later`);
    this.name = 'GenerationBusy';
  }
}

/** A stored document as a fields-only refresh reads it: its source record and its fields now. */
export interface StoredDocument {
  id: string;
  record: Record<string, unknown>;
  fields: Record<string, unknown>;
}

/** What a fill gives one stored document: its new fields, and its url when the fill knows it. */
export interface FieldFill {
  fields: Record<string, unknown>;
  /** Written to the document's url; left out, the url stays as it is. */
  url?: string;
}

/** What a fields-only refresh did, over every generation that holds the dataset. */
export interface FieldRefresh {
  generations: number;
  /** Documents whose fields or url changed in at least one generation. */
  updated: number;
  unchanged: number;
  /** Records copied from another engine, left to the next pipeline run, which takes them over. */
  copied: number;
}

/** The document records of the knowledge server, as the worker's writer reaches them. */
export interface DocumentRecords {
  /** The records a pipeline owns in a dataset, with the change each holds in the generation. */
  owned(dataset: string, pipeline: string, generation: string): Promise<OwnedRecord[]>;
  /** Writes one plan's changes and their index jobs in one transaction (ADR 0042). */
  apply(
    input: { dataset: string; pipeline: string; generation: string; plan: RunPlan },
    send: (record: string, transaction: RecordTransaction) => Promise<unknown>,
  ): Promise<void>;
  /** The chunking the generation keeps for a pipeline: recorded by its first run, never changed after. */
  chunking<Chunking>(generation: string, pipeline: string, current: Chunking): Promise<Chunking>;
  /** The embedding a generation was built with: its index jobs embed with it, not the catalog's. */
  embedding(generation: string): Promise<{ model: string; dimensions: number } | undefined>;
  find(number: string): Promise<IndexRecord | undefined>;
  /** Whether a writer would get the generation's lock now, checked before a job embeds anything. */
  writable(generation: string): Promise<boolean>;
  /** Whether the generation already holds the record's current change. */
  held(record: IndexRecord, generation: string): Promise<boolean>;
  /**
   * The vectors the generation holds for the record's document, by what was embedded: a chunk's
   * `embeddedText` (its context line and text) and a phrase's text. An index job embeds only the
   * inputs not among them (issues 749 and 636). Empty when the generation holds none.
   */
  heldVectors(record: IndexRecord, generation: string): Promise<Map<string, number[]>>;
  /** Marks a held record as checked now, without writing it, so its next re-check waits again. */
  touch(record: IndexRecord, generation: string): Promise<void>;
  /**
   * Replaces one document in the generation in one transaction, or removes it when it was skipped,
   * records the change it applied and moves the generation's data version. Answers false, and
   * writes nothing, when the record has changed since the job read it. Throws GenerationBusy,
   * writing nothing, when VACUUM holds the generation.
   */
  replace(
    record: IndexRecord,
    generation: string,
    result: { document: IndexDocument } | { skip: string },
  ): Promise<boolean>;
  /** Deletes a document from the generation and leaves its tombstone, in one transaction; GenerationBusy as replace. */
  remove(record: IndexRecord, generation: string): Promise<void>;
  /**
   * Counts a 404 or 410, at most once per run; at the second, the record is marked deleted with
   * the next change number.
   */
  gone(record: IndexRecord, run: string): Promise<IndexRecord>;
  /**
   * Marks a record whose index attempt failed, with a short reason code: never over a stored
   * result, and without applying its change, so the data version stays below it until a later
   * run, send-back or catch-up writes it.
   */
  fail(record: IndexRecord, reason: string): Promise<void>;
  /**
   * Keeps where this document's own fetch got the file with this sha256, on that document's file
   * only, never on the stored conversion other documents share (issue 631). Stored through
   * `storableFetchUrl`: a URL it refuses is not written, and the file keeps any URL an earlier
   * fetch of the same bytes stored. A file the document no longer holds with this sha256 is left
   * as it is.
   */
  fetched(
    record: { dataset: string; id: string },
    sha256: string,
    from: FetchedFrom,
  ): Promise<void>;
  /**
   * The sha256 an HTML page had at the record's first index fetch since its last change, when one
   * was kept (issue 1306): an index job reads the parts of those bytes, so a page that changes
   * between fetches does not wait for ever. A record written again since has none.
   */
  firstFetch?(record: IndexRecord): Promise<string | undefined>;
  /** Keeps a page's sha256 as the record's first fetch at its current change. */
  keepFirstFetch?(record: IndexRecord, sha256: string): Promise<void>;
  /** New fields per document from `fill`, batch by batch, nothing embedded; see ADR 0042. */
  refreshFields(
    dataset: string,
    fill: (document: StoredDocument) => FieldFill,
    options?: { batch?: number },
  ): Promise<FieldRefresh>;
}
