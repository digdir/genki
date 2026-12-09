import { createHash } from 'node:crypto';
import type { ConversionUnit } from './parts.js';
import type { RecordTransaction } from './records.js';

/**
 * Stored conversions on the knowledge server (ADR 0042, "What is stored", "Conversion"): a file's
 * markdown per page, keyed by its sha256, converter, version, settings and derivation, shared by
 * every dataset that holds the file.
 */

/** A converter as part of a stored conversion's key. */
export interface ConverterKey {
  converter: string;
  version: string;
  settings: Readonly<Record<string, unknown>>;
}

/** How the pages were derived from the converter's output, and that derivation's version. */
export interface Derivation {
  name: string;
  version: number;
}

/**
 * A converter a pipeline accepts, with the derivation its documents read, and whether its
 * conversions are kept or replaced by a later run (ADR 0042, "Conversion").
 */
export interface AcceptedConverter {
  converter: string;
  derivation: Derivation;
  kept: boolean;
  /**
   * A refusal with this reason is not read and counts as missing (issue 1277): the `unsupported_type`
   * a Word file got from a parts job before it had parts of its own, which a generation that reads
   * `docx-parts` gives parts instead.
   */
  missingIf?: string;
  /**
   * A parts conversion with no units is not read and counts as missing (issue 1277): Docling's
   * parts of a Word file, which has no pages, so that the file gets its own parts.
   */
  emptyMissing?: true;
}

/**
 * What a page with no text holds at most: the characters JavaScript's `\s` matches, written out so
 * a PostgreSQL regular expression matches the same ones whatever the server's locale (issue 749).
 */
export const blankPageClass =
  '[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]';

/** A page with no text: empty, or only the characters `blankPageClass` names. */
export const blankPage = new RegExp(`^${blankPageClass}*$`);

/** A conversion cut short: its blank pages after its last page with text are more than 5 % of its pages. */
export const shortEnd = 0.05;

/** How many pages at a conversion's end are blank: all of them when none has text. */
export const blankEndOf = (pages: readonly string[]) =>
  pages.length - (pages.findLastIndex((page) => !blankPage.test(page)) + 1);

export const textLayerDerivation: Derivation = { name: 'text-layer', version: 1 };
export const doclingPagesDerivation: Derivation = { name: 'docling-pages', version: 1 };
export const doclingPartsDerivation: Derivation = { name: 'docling-parts', version: 1 };
/**
 * `docling-parts` 2: version 1's parts with heading levels from the PDF's outline, section numbers
 * and text sizes (issue 516). Made where the PDF's bytes are at hand; version 1 stays for the rest.
 */
export const doclingPartsLevelledDerivation: Derivation = { name: 'docling-parts', version: 2 };
/** `docling-parts` 3: version 2's parts with running headers Docling put in the body made furniture (issue 635). */
export const doclingPartsHeadersDerivation: Derivation = { name: 'docling-parts', version: 3 };
export const textLayerPartsDerivation: Derivation = { name: 'text-layer-parts', version: 1 };
/**
 * `html-parts` 1: an HTML or XHTML file's parts, a section a unit, from the bytes the index job
 * fetched and kept in Blob storage (ADR 0055, "Formats", issue 1306).
 */
export const htmlPartsDerivation: Derivation = { name: 'html-parts', version: 1 };

/** The converter an HTML file's parts are stored under: the derivation reads the page's own bytes. */
export const htmlConverter = { converter: 'html', version: '1', settings: {} } as const;

/**
 * `docx-parts` 1: a Word file's parts, a section a unit, from Word's own XML and styles, derived by
 * the convert job that reads the file (ADR 0055, "Formats", issue 1277).
 */
export const docxPartsDerivation: Derivation = { name: 'docx-parts', version: 1 };

/** The converter a Word file's parts are stored under: the derivation reads the file's own bytes. */
export const docxConverter = { converter: 'docx', version: '1', settings: {} } as const;

/**
 * `markdown-parts` 1: markdown text's parts, one unit for the whole text, its ATX and setext
 * headings the heading path, made in memory where the text is read and never stored (issue 1524).
 */
export const markdownPartsDerivation: Derivation = { name: 'markdown-parts', version: 1 };

/**
 * The derivations stored as parts, a unit a row, beside the pages derivations (ADR 0055). Storing
 * one ends only the waits on parts, which a pipeline with a parts chunking makes (issue 635).
 */
export const partsDerivations: readonly Derivation[] = [
  doclingPartsHeadersDerivation,
  doclingPartsLevelledDerivation,
  doclingPartsDerivation,
  textLayerPartsDerivation,
  htmlPartsDerivation,
  docxPartsDerivation,
];

export const isPartsDerivation = (derivation: Derivation) =>
  partsDerivations.some((d) => d.name === derivation.name);

/**
 * The converters every pipeline accepts, in order: Docling, any version and settings, kept (the
 * seeded KUDOS export, issue 474), then the text layer, to be replaced.
 */
export const acceptedConverters: AcceptedConverter[] = [
  { converter: 'docling', derivation: doclingPagesDerivation, kept: true },
  { converter: 'text-layer', derivation: textLayerDerivation, kept: false },
];

/**
 * The converters a pipeline with a parts chunking accepted before Word files had parts, in order
 * (issue 635): Docling's parts, version 3, 2 (issue 516) and 1, kept, then a PDF's text layer's,
 * replaced, and an HTML file's (issue 1306). A generation whose recipe was kept with these reads a
 * Word file as before: its parts refusal, and the heading split from its pages (issue 1275).
 */
export const acceptedPartsConvertersBeforeDocx: AcceptedConverter[] = [
  { converter: 'docling', derivation: doclingPartsHeadersDerivation, kept: true },
  { converter: 'docling', derivation: doclingPartsLevelledDerivation, kept: true },
  { converter: 'docling', derivation: doclingPartsDerivation, kept: true },
  { converter: 'text-layer', derivation: textLayerPartsDerivation, kept: false },
  { converter: htmlConverter.converter, derivation: htmlPartsDerivation, kept: true },
];

/**
 * The converters a pipeline with a parts chunking accepts, in order: a Word file's own parts first
 * (issue 1277), then those of before. A seeded Docling conversion of a Word file has no pages and so
 * parts with no units, which count as missing, as does the `unsupported_type` a Word file got from a
 * parts job before it had parts: a Word file stored before gets its own. A file with none of them
 * waits on a parts convert job.
 */
export const acceptedPartsConverters: AcceptedConverter[] = [
  { converter: docxConverter.converter, derivation: docxPartsDerivation, kept: true },
  ...acceptedPartsConvertersBeforeDocx.map((a) =>
    a.converter === 'docling'
      ? { ...a, missingIf: 'unsupported_type', emptyMissing: true as const }
      : a.converter === 'text-layer'
        ? { ...a, missingIf: 'unsupported_type' }
        : a,
  ),
];

/** An HTML file's parts, as a generation whose recipe names `html-parts` reads them (issue 1306). */
export const acceptedHtmlParts: AcceptedConverter[] = [
  { converter: htmlConverter.converter, derivation: htmlPartsDerivation, kept: true },
];

export interface StoredConversion extends ConverterKey {
  sha256: string;
  /** The conversion's number, which its units and chunks name; absent before it is stored. */
  id?: string;
  derivation: Derivation;
  /** Empty for a parts derivation, whose text is in its units. */
  pages: string[];
  /**
   * A parts derivation's units in unit order, each with the parts that start in it (ADR 0055,
   * "Units and storage"); absent for a pages derivation and for a refusal.
   */
  units?: ConversionUnit[];
  /** Where the converter's native output lies in the Blob container, when it has one. */
  outputPath?: string;
  /**
   * Why the converter refused the file, only for an error about the file itself: `too_large`,
   * `unsupported_type`, or `conversion_failed` for a PDF that cannot be opened or needs a
   * password (rows stored before issue 517 also hold it for other errors). Stored with no pages,
   * so documents skip the file with that reason and it is not converted again until a converter
   * replaces it. `unreachable` is a file its convert job could not fetch (issue 597): documents skip
   * it too, but it counts as missing, so a record that lists it and is written again fetches it
   * again.
   */
  failure?: string;
}

/** A record waiting on a file's conversion, with what its index job needs. */
export interface ConversionWaiter {
  dataset: string;
  record: string;
  generation: string;
  run: string;
  tenant: string;
}

/**
 * A file to convert, as the convert job's key names it, and whether its records wait on its parts
 * instead of its pages (issue 635).
 */
export type ConversionTarget = ConverterKey & { sha256: string; parts?: boolean };

/** What a parts convert key adds to the pages key, which stays as it was before parts. */
export const partsKeySuffix = ':parts';

/** Whether a convert key is one records wait on a file's parts under. */
export const isPartsKey = (key: string) => key.endsWith(partsKeySuffix);

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  return value;
};

/** The sha256 of the settings as canonical JSON, as the Blob container names native output. */
export const settingsHash = (settings: Readonly<Record<string, unknown>>) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(settings)))
    .digest('hex');

/**
 * A convert job's key, and the lock its waits and its conversion take: file, converter, version,
 * settings, and `:parts` when its records wait on the file's parts (issue 635). A pages key is the
 * same as before parts, so jobs, waits and dead letters from before keep their keys.
 */
export const conversionKey = (target: ConversionTarget) =>
  `${target.sha256}:${target.converter}:${target.version}:${settingsHash(target.settings)}${
    target.parts ? partsKeySuffix : ''
  }`;

export interface StoredConversions {
  /**
   * The conversion a document reads: of the first accepted converter the file has one from, the
   * newest with that converter's derivation (ADR 0042, "Which conversion a document reads"). A
   * conversion with pages comes before any refusal, so a Docling refusal never hides a text layer.
   * A parts derivation comes with its units.
   */
  find(
    sha256: string,
    accepted: readonly AcceptedConverter[],
  ): Promise<StoredConversion | undefined>;
  /**
   * The files of a record that a converter reads and that have no stored conversion from an
   * accepted converter, inside the transaction that wrote the record.
   */
  missing(
    transaction: RecordTransaction,
    record: string,
    accepted: readonly AcceptedConverter[],
  ): Promise<{ name: string; sha256: string }[]>;
  /**
   * Makes a record wait on a file's conversion, under the transaction lock its conversion takes
   * when it finishes. False when the conversion is already stored: then nothing waits. A wait on
   * parts (`target.parts`) is over once any parts conversion of the file is stored. When the
   * record waits, `send` sends the convert job in the same transaction. Without a transaction,
   * one is opened.
   */
  wait(
    target: ConversionTarget,
    waiter: ConversionWaiter,
    send: (transaction: RecordTransaction) => Promise<unknown>,
    transaction?: RecordTransaction,
  ): Promise<boolean>;
  /**
   * Stores a conversion under the same lock, with its units in the same transaction, replacing any
   * stored before under the same key. A pages conversion ends the waits under its own key and under
   * `jobKey`, the key its convert job was sent with, which names an earlier version or settings of
   * the same converter when they changed while the job was queued (issue 945); a `jobKey` of another
   * file or converter is refused. A parts conversion does the same with the parts keys, so storing
   * parts ends only the waits on parts and storing pages only the waits on pages (issue 635); a
   * `jobKey` of the other kind is refused. A parts `jobKey` may name another converter of the same
   * file, as a text-layer job whose parts come from Docling's output in Blob. It calls `send` in that transaction for each waiting record that
   * waits on nothing else. A record whose
   * index job could not be sent, since one is still queued or running (`send` answered null), keeps
   * its wait, under the key it had, and is answered as `busy`: the convert job is tried again. A record that still waits on
   * another file is answered as `held`: its wait on this file has ended, and that file's conversion
   * sends its index job. The conversion keeps its page count and its blank end (`blankEndOf`).
   */
  store(
    conversion: StoredConversion,
    send: (waiter: ConversionWaiter, transaction: RecordTransaction) => Promise<unknown>,
    jobKey?: string,
  ): Promise<{ sent: ConversionWaiter[]; busy: ConversionWaiter[]; held: ConversionWaiter[] }>;
  /**
   * Ends a record's waits, inside the transaction that writes it, so a wait on a file the record no
   * longer holds, or on a conversion that ended as a dead letter, does not hold its index job back.
   */
  clear(transaction: RecordTransaction, dataset: string, record: string): Promise<void>;
  /** The records waiting under a convert key, with their runs and organisations. */
  waiting(key: string): Promise<{ run: string; tenant: string; dataset: string; record: string }[]>;
  /** The convert keys a run's records wait on. */
  waitKeys(run: string): Promise<string[]>;
  /** The files a run's records wait on, each with when its first record began waiting. */
  waitsSince(run: string): Promise<{ sha256: string; since: Date }[]>;
  /**
   * Ends a cancelled run's waits under each key's lock, and in that transaction calls `act` with
   * the convert keys no record waits on any more and, for each key another run still waits on, one
   * of those runs, so the conversion can be cancelled or handed over before anyone waits again.
   */
  release(
    run: string,
    act: (
      transaction: RecordTransaction,
      freed: string[],
      kept: ({ key: string } & ConversionWaiter)[],
    ) => Promise<unknown>,
  ): Promise<void>;
  /**
   * Which of these files already have a stored conversion with this converter, version, settings
   * hash and derivation.
   */
  storedAmong(
    key: { converter: string; version: string; settingsHash: string; derivation: Derivation },
    sha256s: readonly string[],
  ): Promise<Set<string>>;
  /** Every convert key some record waits on. */
  waitedKeys(): Promise<string[]>;
  /**
   * A pipeline's records in a dataset after record number `after`, at most `limit`, whose files have a
   * conversion with pages only from accepted converters that are replaced, and no conversion from
   * a kept one, refusals included: what a replacement run converts again (ADR 0042, "Conversion").
   * Only stored records and those skipped as `no_text` or `no_chunks`, in record order.
   */
  replaceable(
    dataset: string,
    pipeline: string,
    accepted: readonly AcceptedConverter[],
    after: string,
    limit: number,
  ): Promise<{ record: string; files: { name: string; sha256: string }[] }[]>;
  /**
   * A pipeline's records in a dataset after record number `after`, at most `limit`, with files whose
   * one conversion by a kept converter is cut short: its blank pages after its last page with text
   * are more than `shortEnd` of its pages. The KUDOS export stopped Docling at 900 s, and the seed
   * stored the pages after that empty. A replacement run fills them from the text layer and converts
   * them again with `current`, the worker's own kept converter, so a file is no longer short once it
   * has a second kept conversion, refusals included, or its one is `current`'s (issue 749). Reads only
   * the page counts and blank ends kept with each conversion, never its pages, so a conversion not yet
   * measured (`measure`) is not short. Only stored records and those skipped as `no_text` or `no_chunks`,
   * in record order.
   */
  short(
    dataset: string,
    pipeline: string,
    accepted: readonly AcceptedConverter[],
    after: string,
    limit: number,
    current: ConverterKey,
  ): Promise<{ record: string; files: { name: string; sha256: string }[] }[]>;
  /** Whether a conversion stored before page counts and blank ends were kept still lacks them. */
  unmeasured(): Promise<boolean>;
  /**
   * Fills in the page count and blank end of every conversion stored before they were kept, 200 at a
   * time, reading its pages once, and answers how many it measured (issue 749).
   */
  measure(): Promise<number>;
  /**
   * The records of a pipeline in a dataset, stored or skipped as `no_text` or `no_chunks`, that hold
   * a file and wait on no conversion: the documents a replacement's new conversion is indexed for,
   * beside those whose wait it ended.
   */
  holding(dataset: string, pipeline: string, sha256: string): Promise<string[]>;
}

/** One kind of stored conversion among a dataset's files: its key, and how many files it holds (issue 921). */
export interface ConversionKind extends ConverterKey {
  settingsHash: string;
  derivation: Derivation;
  /** The dataset's files with a conversion of this kind, refusals included. */
  files: number;
  /** Of those, the files this converter refused. */
  refused: number;
}

/** A dataset's conversion counts per file (sha256), over every pipeline's records; counts only (#921). */
export interface ConversionState {
  conversions: ConversionKind[];
  /** Files with only a text-layer conversion, which a replacement run sends to Docling: `replaceable`'s files. */
  textLayerOnly: number;
  /** Files whose one kept Docling conversion is cut short: `short`'s files with the worker's own Docling. */
  short: number;
  /** Files with a conversion whose page count and blank end are not measured yet. */
  unmeasured: number;
  /** Files with an open convert dead letter, each once, shared files in each dataset; null with no job queue. */
  failed: number | null;
}
