import { createHash } from 'node:crypto';
import type { EmbeddingPort } from '@genai/port-embedding';
import { GenerationBusy, markdownPartsDerivation } from '@genai/port-knowledge';
import type {
  DocumentRecords,
  IndexChunk,
  IndexDocument,
  IndexOutcome,
  IndexRecord,
  ListedDocument,
  ListedFile,
  OwnedRecord,
  RecordTransaction,
  RecordWrite,
  RunCounts,
  RunPlan,
} from '@genai/port-knowledge';
import {
  chunkDocument,
  readsMarkdownParts,
  type Chunk,
  type ChunkDocumentConfig,
} from './chunk-document.js';
import { markdownParts } from './markdown-parts.js';
import { placeChunks, placePartsChunks, type PlacedPartsChunk } from './chunk-places.js';
import { partsSectionChunks } from './parts-section.js';
import { partsUnitChunks } from './parts-unit.js';
import { ConversionPending, type DocumentFile } from './converter.js';
import { copiedDocument, type CopiedSource } from './copy-listing.js';
import { embedIndexDocument, toIndexDocument } from './index-writer.js';
import { IndexFault, inStep } from './failure-step.js';
import { prepareDocument, type SourceDocument } from './pipeline.js';

export type {
  DocumentRecords,
  IndexOutcome,
  ListedDocument,
  ListedFile,
  OwnedRecord,
  RecordTransaction,
  RecordWrite,
  RunCounts,
  RunPlan,
};

/**
 * How a source's documents are deleted (ADR 0042, "Ingestion runs"): a listed source after two
 * complete listings in a row without the document, a crawled one after a 404 or 410 seen twice or
 * three complete crawls without it, an explicit one at once.
 */
export type DeleteRule = 'listed' | 'crawled' | 'explicit';

/** A source as a run lists it, and as an index job loads one of its documents. */
export interface Listing<Loaded = SourceDocument> {
  deletes: DeleteRule;
  documents(): AsyncIterable<ListedDocument>;
  /** After `documents()` is read: every document was listed, `unread` ones too, and any total matched. */
  complete(): boolean;
  /** Once `documents()` gave its first document: write new records only (issue 1656). */
  newOnly?(): boolean;
  /** A source document to convert and chunk, or for a copy, one with its chunks as they are (#366). */
  load(record: Record<string, unknown>): Promise<Loaded>;
  /**
   * One file of a record, fetched as its index job would, for a convert job (ADR 0042). Throws
   * when the source no longer has the file with that sha256.
   */
  file?(record: Record<string, unknown>, sha256: string): Promise<DocumentFile>;
}

/** A record that changed while its index job ran: the job fails, and its retry writes the newer change. */
export class StaleRecord extends Error {
  override readonly name = 'StaleRecord';
}

/** A page that answered 404 or 410 when an index job fetched it. */
export class PageGone extends Error {
  override readonly name = 'PageGone';
}

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
};

export const metadataHash = (metadata: Record<string, unknown>) =>
  createHash('sha256').update(stableJson(metadata)).digest('hex');

/** Files compare by name and hash only, so marking which ones convert changes no record. */
const filesKey = (files: ListedFile[]) =>
  stableJson(
    [...files]
      .sort((x, y) => (x.name < y.name ? -1 : 1))
      .map((f) => ({ name: f.name, sha256: f.sha256 })),
  );

const sameFiles = (a: ListedFile[], b: ListedFile[]) => filesKey(a) === filesKey(b);

/**
 * Days after which a crawled page is downloaded again though its sitemap date has not moved, so a
 * page the site removed but still lists is found by its 404.
 */
export const recheckCrawledAfterDays = 7;

const recheck = (record: OwnedRecord, options: { deletes: DeleteRule; now?: Date }) =>
  options.deletes === 'crawled' &&
  record.appliedAt !== undefined &&
  Date.parse(record.appliedAt) <
    (options.now ?? new Date()).getTime() - recheckCrawledAfterDays * 86_400_000;

/** Listings in a row a document may miss before it is deleted. */
const missesBeforeDelete: Record<DeleteRule, number> = { listed: 2, crawled: 3, explicit: 1 };

interface RunPlanner {
  /** One page's new and changed records, with their index jobs. */
  page(listed: ListedDocument[], newOnly?: boolean): RunPlan;
  /** After the last page: seen, missing and deleted records, by id. */
  finish(complete: boolean): RunPlan;
}

/** Compares a listing with its pipeline's records, a page at a time (ADR 0042). */
const runPlanner = (
  owned: OwnedRecord[],
  options: { deletes: DeleteRule; now?: Date },
): RunPlanner => {
  const byId = new Map(owned.map((r) => [r.id, r]));
  const counts: RunCounts = { new: 0, changed: 0, deleted: 0, unchanged: 0 };
  const listedIds = new Set<string>();
  const seen: Extract<RecordWrite, { kind: 'seen' }>[] = [];
  const seenProcess: string[] = [];
  let sent = 0;
  // A seen record its generation lacks, such as one an earlier delivery wrote, is still to index.
  const lacking = (record: OwnedRecord) => {
    if (record.applied === record.change) return false;
    counts.pending = (counts.pending ?? 0) + 1;
    return true;
  };
  return {
    page: (listed, newOnly = false) => {
      if (newOnly) counts.held ??= 0;
      const writes: RecordWrite[] = [];
      const process: string[] = [];
      for (const doc of listed) {
        if (listedIds.has(doc.id)) continue;
        listedIds.add(doc.id);
        const hash = metadataHash(doc.metadata);
        const record = byId.get(doc.id);
        if (!record || record.state === 'deleted') {
          writes.push({ kind: 'new', listed: doc, metadataHash: hash, read: record?.change ?? 0 });
          process.push(doc.id);
          counts.new++;
        } else if (
          record.copied ||
          record.metadataHash !== hash ||
          !sameFiles(record.files, doc.files)
        ) {
          if (newOnly) {
            // Kept as stored until a listing the source vouches for: this one may lack the change's parts.
            seen.push({ kind: 'seen', id: doc.id });
            if (lacking(record)) seenProcess.push(doc.id);
            counts.held = (counts.held ?? 0) + 1;
            continue;
          }
          // A copied record is taken over as changed, so the pipeline writes it again as its own (#366).
          writes.push({ kind: 'changed', listed: doc, metadataHash: hash, read: record.change });
          process.push(doc.id);
          counts.changed++;
        } else {
          // Earlier ids are not part of the hash: a new map reaches the record without reprocessing it.
          seen.push({
            kind: 'seen',
            id: doc.id,
            ...(doc.earlierIds && doc.earlierIds.length > 0 ? { earlierIds: doc.earlierIds } : {}),
          });
          if (lacking(record) || doc.unread || recheck(record, options)) seenProcess.push(doc.id);
          counts.unchanged++;
        }
      }
      sent += process.length;
      return { writes, process, counts: { ...counts }, sent };
    },
    finish: (complete) => {
      const writes: RecordWrite[] = [...seen];
      const process = [...seenProcess];
      // An empty listing deletes nothing, unless its source is explicit (ADR 0042).
      const empty = listedIds.size === 0 && options.deletes !== 'explicit';
      if (complete && !empty)
        for (const record of owned) {
          // A copied record the pipeline does not list stays as copied: only its owner deletes it.
          if (listedIds.has(record.id) || record.state === 'deleted' || record.copied) continue;
          if (record.missing + 1 >= missesBeforeDelete[options.deletes]) {
            writes.push({ kind: 'delete', id: record.id, read: record.change });
            process.push(record.id);
            counts.deleted++;
          } else writes.push({ kind: 'missing', id: record.id });
        }
      sent += process.length;
      return { writes, process, counts: { ...counts }, sent };
    },
  };
};

/** The whole listing planned at once, as one push's or a test's listing is. */
export const planRun = (
  listed: ListedDocument[],
  owned: OwnedRecord[],
  options: { complete: boolean; deletes: DeleteRule; newOnly?: boolean; now?: Date },
): RunPlan => {
  const planner = runPlanner(owned, options);
  const page = planner.page(listed, options.newOnly);
  const end = planner.finish(options.complete);
  return {
    writes: [...page.writes, ...end.writes],
    process: [...page.process, ...end.process],
    counts: end.counts,
    sent: end.sent,
  };
};

export interface IndexRecordOptions {
  records: DocumentRecords;
  /** The dataset of the run that sent the job; a record of another dataset is refused. */
  dataset: string;
  /** The run that sent the job: a 404 or 410 counts once per run. */
  run: string;
  listing: Pick<Listing<SourceDocument | CopiedSource>, 'deletes' | 'load'>;
  record: string;
  generation: string;
  chunking: ChunkDocumentConfig;
  embedder?: EmbeddingPort;
  /**
   * Called with the chunks a stored document wrote, so the run counts them toward the heavy
   * threshold, the derivations of the parts its files were chunked from (issue 635), and how many
   * of its texts a parts chunking chunked with its fallback (issue 1275).
   */
  onStored?: (chunks: number, partsFrom?: string[], fellBack?: number) => void;
  /**
   * Files with no stored conversion yet: the record waits on their convert jobs and the job writes
   * nothing (ADR 0042). Without it, such a file fails the job.
   */
  pending?: (files: { name: string; sha256: string }[]) => Promise<void>;
  /** Told how long the job's fetch, embedding and store took, each time one ends (issue 1376). */
  onStep?: (step: 'fetch' | 'embed' | 'store', ms: number) => void;
}

/** A step of `writeRecord`, timed for the run's progress line whether it ends or throws. */
const timed = async <T>(
  options: Pick<IndexRecordOptions, 'onStep'>,
  step: 'fetch' | 'embed' | 'store',
  run: () => Promise<T> | T,
): Promise<T> => {
  const start = performance.now();
  try {
    return await inStep(step, run);
  } finally {
    options.onStep?.(step, performance.now() - start);
  }
};

/**
 * `knowledge.index`: replaces one document from its record, or deletes it and keeps its tombstone
 * (ADR 0042). Running it twice leaves the same result: the document is written whole each time.
 */
export const indexRecord = async (
  options: IndexRecordOptions,
): Promise<IndexOutcome | undefined> => {
  const found = await options.records.find(options.record);
  if (!found) return undefined;
  if (found.dataset !== options.dataset)
    throw new IndexFault(
      'record_not_in_dataset',
      `record ${options.record} is not a record of ${options.dataset}`,
    );
  const record = found;
  // Before anything is downloaded or embedded: VACUUM holds the generation, so the job gives way.
  if (!(await options.records.writable(options.generation)))
    throw new GenerationBusy(options.generation);
  if (record.state === 'deleted') {
    await options.records.remove(record, options.generation);
    return 'deleted';
  }
  try {
    return await writeRecord(options, record);
  } catch (error) {
    if (error instanceof ConversionPending && options.pending) {
      await options.pending(error.files);
      return 'waiting';
    }
    if (error instanceof GenerationBusy) throw error;
    // Not applied: the generation keeps what it held, and the data version stays below this change
    // until a later run, send-back or catch-up writes it. The reason is a code, never the source id.
    await options.records.fail(record, error instanceof Error ? error.name : 'Error');
    throw error;
  }
};

/**
 * A document's converted files named as its record lists them, matched by sha256, so a chunk names
 * a file the way withdrawal finds it and never by a local path. A lone file takes the lone name.
 */
const listedNames = (document: SourceDocument, record: IndexRecord): SourceDocument => {
  const listed = record.files ?? [];
  // A page or text file read without a converter is its record's one file, on one page.
  if (!document.files) {
    const [only] = listed;
    return only && listed.length === 1 && document.texts.length === 1
      ? { ...document, files: [{ ...only, pages: document.texts }] }
      : document;
  }
  return {
    ...document,
    files: document.files.map((file) => {
      const match =
        listed.find((l) => l.sha256 && l.sha256 === file.sha256) ??
        (listed.length === 1 ? listed[0] : undefined);
      return match ? { ...file, name: match.name } : file;
    }),
  };
};

const applied = (done: boolean) => {
  if (!done)
    throw new StaleRecord(
      'the record changed while its job ran; the retry writes the newer change',
    );
};

/** Writes a record's result into the generation, as the step store, timed (issues 1486, 1376). */
const stored = (
  options: IndexRecordOptions,
  record: IndexRecord,
  result: Parameters<DocumentRecords['replace']>[2],
) =>
  timed(options, 'store', async () =>
    applied(await options.records.replace(record, options.generation, result)),
  );

/** A copied document: its chunks as its engine holds them, embedded with the generation's model. */
const writeCopied = async (
  options: IndexRecordOptions,
  record: IndexRecord,
  source: IndexDocument,
): Promise<IndexOutcome> => {
  const doc = copiedDocument(record.id, source);
  if (doc.chunks.every((c) => c.text.trim() === '')) {
    await stored(options, record, { skip: 'no_text' });
    return 'skipped';
  }
  const embedder = options.embedder;
  const written = embedder
    ? await timed(options, 'embed', () => embedIndexDocument(doc, embedder))
    : doc;
  await stored(options, record, { document: written });
  options.onStored?.(written.chunks.length);
  return 'stored';
};

const writeRecord = async (
  options: IndexRecordOptions,
  found: IndexRecord,
): Promise<IndexOutcome> => {
  let record = found;
  let document: SourceDocument;
  try {
    // The innermost step names a failure: a converter's error inside the load keeps convert.
    const listed = await timed(options, 'fetch', () => options.listing.load(record.record));
    if ('copied' in listed) return await writeCopied(options, record, listed.copied);
    const prepare = listed.prepare;
    document = prepare ? await timed(options, 'fetch', () => prepare.call(listed)) : listed;
  } catch (error) {
    if (!(error instanceof PageGone) || options.listing.deletes !== 'crawled') throw error;
    record = await options.records.gone(record, options.run);
    if (record.state === 'deleted') {
      await options.records.remove(record, options.generation);
      return 'deleted';
    }
    // One 404 or 410 is not enough: the page keeps its last version until the second.
    return 'skipped';
  }
  // A re-check of a crawled page the generation already holds only looks for a 404 or 410.
  if (
    options.listing.deletes === 'crawled' &&
    (await options.records.held(record, options.generation))
  ) {
    await options.records.touch(record, options.generation);
    return 'checked';
  }
  if (document.skip || document.texts.every((t) => t.trim() === '')) {
    await stored(options, record, { skip: document.skip ?? 'no_text' });
    return 'skipped';
  }
  const strategy = options.chunking.strategy;
  const { parts, prepared } = await inStep('chunk', async () => {
    const parts =
      strategy.kind === 'parts-unit' || strategy.kind === 'parts-section'
        ? partsChunksOf(document, strategy, options.chunking)
        : undefined;
    return {
      parts,
      prepared: parts ?? (await prepareDocument(document, options.chunking, 'pipeline')),
    };
  });
  // Text that chunks to nothing leaves nothing to find, so it is a skip, not a stored document.
  if (prepared.chunks.length === 0) {
    await stored(options, record, { skip: 'no_chunks' });
    return 'skipped';
  }
  // Each chunk names its file and pages, and takes its id from them (ADR 0042, "Identity and chunks").
  const indexed = toIndexDocument(record.id, prepared.doc, prepared.chunks, prepared.phrases);
  // The listed url stands when the stored fields name none, as Kudos's page does (issue 651).
  const withUrl = indexed.url || !document.url ? indexed : { ...indexed, url: document.url };
  const named = listedNames(document, record);
  // A chunk from parts takes its place from its parts, not from matching its lines (issue 635).
  const doc = parts ? placeMixed(withUrl, named, parts.placed) : placeChunks(withUrl, named);
  // Chunks whose text the generation already holds for the document keep their vectors (issue 749).
  const embedder = options.embedder;
  const held = embedder
    ? await timed(options, 'store', () => options.records.heldVectors(record, options.generation))
    : undefined;
  const written = embedder
    ? await timed(options, 'embed', () => embedIndexDocument(doc, embedder, undefined, held))
    : doc;
  await stored(options, record, { document: written });
  options.onStored?.(
    written.chunks.length,
    parts
      ? [
          ...(document.files ?? []).flatMap((file) => file.parts?.derivation ?? []),
          ...Array<string>(parts.fromMarkdown).fill(markdownPartsDerivation.name),
        ]
      : undefined,
    parts && parts.fellBack > 0 ? parts.fellBack : undefined,
  );
  return 'stored';
};

/** A chunk's source: a file's parts, or a text, with its markdown parts' heading path (#1524). */
type MixedPlace = PlacedPartsChunk | { text: number; headingPath?: string[]; contextLine?: true };

/**
 * Places the chunks of a parts chunking: those from parts by their parts, those of its fallback by
 * matching their lines in the one text they were cut from, so a line another file also holds never
 * places them there, and one that matches no line stays in its own text.
 */
const placeMixed = (
  doc: IndexDocument,
  source: SourceDocument,
  placed: readonly MixedPlace[],
): IndexDocument => {
  const fromParts = (at: MixedPlace | undefined): at is PlacedPartsChunk =>
    at !== undefined && 'chunk' in at;
  const partsDoc = placePartsChunks(
    { ...doc, chunks: doc.chunks.filter((_, i) => fromParts(placed[i])) },
    source.files ?? [],
    placed.filter(fromParts),
  );
  const fromPartsQueue = [...partsDoc.chunks];
  const fromText = new Map<number, IndexChunk[]>();
  for (const text of new Set(placed.flatMap((at) => (fromParts(at) ? [] : [at.text])))) {
    const own = placeChunks(
      {
        ...doc,
        chunks: doc.chunks.filter((_, i) => !fromParts(placed[i]) && placed[i]?.text === text),
      },
      { ...source, texts: source.texts.map((t, i) => (i === text ? t : '')) },
      text,
    );
    fromText.set(text, [...own.chunks]);
  }
  return {
    ...doc,
    chunks: doc.chunks.map((chunk, i) => {
      const at = placed[i];
      const next = fromParts(at) ? fromPartsQueue.shift() : at && fromText.get(at.text)?.shift();
      if (!next) throw new Error(`chunk ${chunk.id} was not placed`);
      if (!at || fromParts(at) || !at.headingPath) return next;
      // A chunk of markdown parts is searched and cited by its heading path, as a file's parts are.
      const contextLine = at.contextLine
        ? [doc.title?.trim(), ...at.headingPath]
            .filter((t) => t !== undefined && t !== '')
            .join(' > ')
        : '';
      // Its text carries no heading metadata, so placing it by its lines gave it no heading path.
      return {
        ...next,
        ...(at.headingPath.length > 0 ? { headingPath: at.headingPath } : {}),
        ...(contextLine ? { contextLine } : {}),
      };
    }),
  };
};

/** A document's chunks from its parts, its texts' markdown parts or the heading split (ADR 0055, #1275, #1524). */
const partsChunksOf = (
  document: SourceDocument,
  strategy: { kind: 'parts-unit' | 'parts-section'; splitMaxLength: number },
  config: ChunkDocumentConfig,
) => {
  // One file at a time, so a file's chunker can be chosen for it.
  const chunker = strategy.kind === 'parts-section' ? partsSectionChunks : partsUnitChunks;
  // Split at no more than the length filter keeps, as the page split does, so no section is dropped.
  const cap = Math.min(strategy.splitMaxLength, config.maximumLength);
  const headings: ChunkDocumentConfig = {
    ...config,
    strategy: { kind: 'header-based', splitMaxLength: cap },
  };
  const chunks: Chunk[] = [];
  const placed: MixedPlace[] = [];
  let fellBack = 0;
  let fromMarkdown = 0;
  const markdown = readsMarkdownParts(config);
  const add = (chunk: Omit<Chunk, 'chunk_id' | 'chunk_index'>, at: MixedPlace) => {
    chunks.push({
      ...chunk,
      chunk_id: `${document.docNum}#${chunks.length}`,
      chunk_index: chunks.length,
    });
    placed.push(at);
  };
  const files = document.files ?? [];
  // Without the fallback, as before it: each file read from its parts, and a text without a file is not read.
  // Every file and every text: a file with parts past the texts is still read.
  const texts = Array.from(
    { length: Math.max(files.length, config.fallback ? document.texts.length : 0) },
    (_, index) => (config.fallback ? (document.texts[index] ?? '') : ''),
  );
  texts.forEach((text, index) => {
    const file = files[index];
    if (file?.parts) {
      for (const chunk of chunker(file.parts.units, strategy))
        add(
          {
            content_markdown: chunk.text,
            doc_num: document.docNum,
            content_length: chunk.text.length,
            ...(document.location ? { [document.location.key]: document.location.value } : {}),
          },
          { file: index, chunk },
        );
      return;
    }
    if (!config.fallback)
      throw new IndexFault('no_stored_parts', 'a parts chunking read a file with no stored parts');
    if (text.trim() === '') return;
    // A text without a file, such as a Parquet row, is cut from its markdown parts (#1524).
    if (!file && markdown) {
      fromMarkdown += 1;
      // No part is over the split length, so no chunk is longer than the length filter keeps.
      const units = markdownParts(text, { maxPartLength: cap });
      for (const chunk of chunker(units, { splitMaxLength: cap }))
        add(
          {
            content_markdown: chunk.text,
            doc_num: document.docNum,
            content_length: chunk.text.length,
            ...(document.location ? { [document.location.key]: document.location.value } : {}),
          },
          {
            text: index,
            headingPath: chunk.headingPath,
            ...(chunk.contextLine ? { contextLine: true as const } : {}),
          },
        );
      return;
    }
    fellBack += 1;
    for (const chunk of chunkDocument(document.docNum, [text], headings, document.location))
      add(chunk, { text: index });
  });
  return {
    doc: document.stored(chunks),
    chunks: document.storedChunks(chunks),
    phrases: [],
    placed,
    fellBack,
    fromMarkdown,
  };
};

/** A run that would change more than both of these stops at the change brake (ADR 0042). */
const brakeShare = 0.05;
const brakeDocuments = 50;

/** The change brake of one run (ADR 0042, "Ingestion runs"); an approved run has none. */
export interface ChangeBrake {
  /** The pipeline's first run in the dataset: only the copied records it takes over count. */
  first: boolean;
  /** Called with the run's whole counts instead of writing anything. */
  stop: (counts: RunCounts) => Promise<unknown>;
}

const overBrake = (owned: OwnedRecord[]) => {
  const limit = owned.filter((record) => record.state !== 'deleted').length * brakeShare;
  return (changes: number) => changes > brakeDocuments && changes > limit;
};

/** Documents a run compares and writes in one transaction: memory grows with it, not with the listing. */
const ingestPageSize = 50;

export interface IngestListingOptions {
  records: DocumentRecords;
  listing: Pick<Listing, 'deletes' | 'documents' | 'complete' | 'newOnly'>;
  dataset: string;
  pipeline: string;
  generation: string;
  /** Documents per written page; `ingestPageSize` when left out. */
  pageSize?: number;
  /** Called with the last write, and the whole run's counts, before it is written. */
  onPlan?: (plan: RunPlan) => Promise<unknown>;
  /** Asked before each write: a cancelled run writes no further page and nothing at the end. */
  cancelled?: () => Promise<boolean>;
  /** Stops a run that would change too many documents before it writes any. */
  brake?: ChangeBrake;
  send: (record: string, transaction: RecordTransaction) => Promise<unknown>;
}

/** `knowledge.ingest`: writes the listing's changes page by page (ADR 0042, issue 569). */
export const ingestListing = async (options: IngestListingOptions): Promise<RunCounts> => {
  // The records are read before the listing: a push that writes one after this read changes it, so
  // the run's write of that record is left out, rather than undoing the push (issue 250).
  const owned = await options.records.owned(options.dataset, options.pipeline, options.generation);
  const planner = runPlanner(owned, { deletes: options.listing.deletes });
  const input = {
    dataset: options.dataset,
    pipeline: options.pipeline,
    generation: options.generation,
  };
  const size = options.pageSize ?? ingestPageSize;
  let stopped = false;
  // Asked at every page, so a cancelled run stops listing as well as writing.
  const stop = async () => (stopped ||= (await options.cancelled?.()) ?? false);
  const write = async (plan: RunPlan) => {
    if (plan.writes.length > 0 || plan.process.length > 0)
      await options.records.apply({ ...input, plan }, options.send);
  };
  const brake = options.brake;
  const over = overBrake(owned);
  const copied = new Set(owned.flatMap((record) => (record.copied ? [record.id] : [])));
  // A first run with nothing to take over cannot be stopped, so it writes each page as it lists.
  const braking = brake !== undefined && (!brake.first || copied.size > 0);
  let takenOver = 0;
  const tooMany = (counts: RunCounts) =>
    over(brake?.first ? takenOver : counts.new + counts.changed + counts.deleted);
  // Changes wait for the whole count, and are let go once past the limit; on a first run that
  // takes over records its new documents wait too.
  let held: RunPlan[] = [];
  let page: ListedDocument[] = [];
  const flush = async () => {
    const listed = page;
    // Let go of the page before its write, so the next one is all the run holds.
    page = [];
    if (await stop()) return;
    const plan = planner.page(listed, options.listing.newOnly?.() ?? false);
    if (!braking) return write(plan);
    for (const w of plan.writes) if (w.kind === 'changed' && copied.has(w.listed.id)) takenOver++;
    if (tooMany(plan.counts)) held = [];
    else held.push(plan);
  };
  for await (const doc of options.listing.documents()) {
    page.push(doc);
    if (page.length >= size) await flush();
    if (stopped) break;
  }
  if (page.length > 0) await flush();
  // An empty listing still says whether it was new only, for its counts.
  if (options.listing.newOnly?.()) planner.page([], true);
  const plan = planner.finish(options.listing.complete());
  if (await stop()) return plan.counts;
  if (brake && braking && tooMany(plan.counts)) {
    await brake.stop(plan.counts);
    return plan.counts;
  }
  for (const waiting of held) {
    if (await stop()) return plan.counts;
    await write(waiting);
  }
  await options.onPlan?.(plan);
  await write(plan);
  return plan.counts;
};

/**
 * The removal run of a deleted pipeline (ADR 0042, "Ingestion runs"): lists nothing, deletes the
 * documents only this pipeline owns through the change brake, and gives up those another owns too.
 */
export const removeOwned = async (
  options: Omit<IngestListingOptions, 'listing'>,
): Promise<RunCounts> => {
  const input = {
    dataset: options.dataset,
    pipeline: options.pipeline,
    generation: options.generation,
  };
  const owned = (await options.records.owned(input.dataset, input.pipeline, input.generation))
    // A copied record is the copy's, not the pipeline's, until a run of it takes the record over.
    .filter((record) => !record.copied);
  const live = owned.filter((record) => record.state !== 'deleted' && !record.shared);
  const counts: RunCounts = { new: 0, changed: 0, deleted: live.length, unchanged: 0 };
  if (options.brake && overBrake(owned)(live.length)) {
    await options.brake.stop(counts);
    return counts;
  }
  const process = owned.filter((record) => !record.shared).map((record) => record.id);
  await options.onPlan?.({ writes: [], process, counts, sent: process.length });
  const size = options.pageSize ?? ingestPageSize;
  for (let at = 0; at < owned.length; at += size) {
    if (await options.cancelled?.()) return counts;
    const page = owned.slice(at, at + size);
    const writes = page.flatMap((record): RecordWrite[] =>
      record.shared
        ? [{ kind: 'release', id: record.id }]
        : // Already deleted, its index job still to run: sent again, not deleted again.
          record.state === 'deleted'
          ? []
          : [{ kind: 'delete', id: record.id, read: record.change }],
    );
    const send = page.flatMap((record) => (record.shared ? [] : [record.id]));
    await options.records.apply(
      { ...input, plan: { writes, process: send, counts, sent: send.length } },
      options.send,
    );
  }
  return counts;
};

export interface PushRecordOptions extends Omit<IngestListingOptions, 'listing'> {
  listing: Pick<Listing, 'deletes' | 'documents' | 'complete'>;
  /** The one document the push writes; every other record of the pipeline is left as it is. */
  record: string;
}

/**
 * `knowledge.push-2` (issue 250): compares one document of the listing with its record and writes
 * the change with its index job in one transaction, beside any open run of the pipeline. A listed
 * file is new, changed or seen; a file the listing no longer has is deleted at once from an
 * explicit source. Running it twice leaves the same result, as `ingestListing` does.
 */
export const pushRecord = async (options: PushRecordOptions): Promise<RunCounts> => {
  const listed: ListedDocument[] = [];
  for await (const doc of options.listing.documents())
    if (doc.id === options.record) listed.push(doc);
  const owned = (
    await options.records.owned(options.dataset, options.pipeline, options.generation)
  ).filter((record) => record.id === options.record);
  const planned = planRun(listed, owned, {
    complete: options.listing.complete(),
    deletes: options.listing.deletes,
  });
  // Its listing is the newest read of the file, and its queue runs one job per document at a
  // time, so a push writes whatever a full run wrote since; the full run's own writes give way.
  const plan = {
    ...planned,
    writes: planned.writes.map((write) => {
      const always = { ...write };
      if ('read' in always) delete always.read;
      return always;
    }),
  };
  await options.onPlan?.(plan);
  await options.records.apply(
    {
      dataset: options.dataset,
      pipeline: options.pipeline,
      generation: options.generation,
      plan,
    },
    options.send,
  );
  return plan.counts;
};
