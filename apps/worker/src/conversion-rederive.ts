import {
  doclingParts,
  KudosFileMismatch,
  NotDoclingDocument,
  readDoclingOutput,
  textLayerParts,
  type KudosDocument,
  type KudosFile,
  type PdfLayout,
} from '@genai/ingest';
import {
  inNightWindow,
  knowledgeRederiveQueue,
  nextNightWindowStart,
  nightWindowEnd,
  queueWork,
  convertPriority,
  knowledgeKeys,
  type JobQueue,
  type QueueWork,
} from '@genai/jobs';
import { nativeOutputEntry, type NativeOutputStore } from '@genai/port-blob';
import {
  doclingPagesDerivation,
  doclingPartsHeadersDerivation,
  textLayerDerivation,
  textLayerPartsDerivation,
  type AcceptedConverter,
  type ConversionWaiter,
  type RecordTransaction,
  type StoredConversions,
} from '@genai/port-knowledge';

const only = (converter: string, derivation: AcceptedConverter['derivation']) => [
  { converter, derivation, kept: true },
];
const headersOnly = only('docling', doclingPartsHeadersDerivation);
const doclingPagesOnly = only('docling', doclingPagesDerivation);
const textLayerOnly = only('text-layer', textLayerDerivation);
const textLayerPartsOnly = only('text-layer', textLayerPartsDerivation);

/** Why a file keeps the parts it has: counted by reason, and logged by its sha256 only (issue 1184). */
export type RederiveFailure =
  | 'unreachable'
  | 'sha256'
  | 'layout'
  | 'no-output'
  | 'derive'
  | 'no-text-layer'
  | 'no-docling'
  | 'not-listed';

export interface RederiveDeps {
  conversions: Pick<StoredConversions, 'find' | 'store'>;
  /** Docling's output in the Blob container. */
  outputs: Pick<NativeOutputStore, 'read'>;
  /** The files a dataset's documents list under a sha256 prefix, each with one listing record. */
  files(dataset: string, prefix: string): Promise<{ sha256: string; record: unknown }[]>;
  /**
   * A KUDOS file's bytes, fetched at the Kudos source's pace and checked against the size and sha256
   * its record lists (`fetchKudosFile`): a PDF's bytes only, since anything else is taken for a
   * landing page and throws; a mismatch throws `KudosFileMismatch`.
   */
  fetch(file: KudosFile, signal: AbortSignal): Promise<Uint8Array>;
  /** Reads a PDF's outline and text sizes; Docling need not be configured (issue 1184). */
  pdfLayout(bytes: Uint8Array): Promise<PdfLayout>;
  /** Sends the index job of a record that waited on the stored parts. */
  sendIndex(waiter: ConversionWaiter, transaction: RecordTransaction): Promise<unknown>;
  queue: Pick<JobQueue, 'sendAgain'>;
  /** `knowledge.nightWindow`, read again for every job, and the worker's clock. */
  heavy: { window(): string; now?: () => Date };
  log?: (msg: string, fields: Record<string, unknown>) => void;
  /** Throws while the knowledge server is bound to another platform server (ADR 0042). */
  bound?: () => void;
}

/** Media types that say nothing about what a file is: read as if the record named none. */
const unnamedTypes = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

/**
 * What a file's KUDOS record says it is: its media type when that names one, otherwise a `.pdf`
 * path. ADR 0066's rule, except that `application/octet-stream` counts as no media type and any
 * type naming `pdf` counts as a PDF. Unknown when neither says; only a fetch can tell then, and
 * `fetchKudosFile` refuses anything that is not a PDF as unreachable.
 */
export const recordedKind = (file: KudosFile): 'pdf' | 'other' | 'unknown' => {
  const type = (file.mimetype ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!unnamedTypes.has(type)) return /pdf/.test(type) ? 'pdf' : 'other';
  try {
    if (file.url && new URL(file.url).pathname.toLowerCase().endsWith('.pdf')) return 'pdf';
  } catch {
    // Not a URL: nothing it says.
  }
  return 'unknown';
};

type Outcome =
  'doclingParts3' | 'already' | 'textLayerParts' | 'notPdf' | { failed: RederiveFailure };

const reasonOf = (error: unknown): RederiveFailure =>
  error instanceof KudosFileMismatch ? 'sha256' : 'unreachable';

/**
 * A re-derive batch (issue 1184, ADR 0055 "Derivations"): every file the dataset's documents list
 * under the prefix that has no `docling-parts` 3 gets it from Docling's output in Blob and the
 * layout of its PDF fetched again, under the Docling conversion's own converter, version and
 * settings, with no Docling call and no version 2 beside it. A file Docling refused gets the text
 * layer's parts from its stored pages, with no fetch; a file Docling has not read is left for it and
 * counted; a file whose record names a media type that
 * is not a PDF is counted and not fetched, and one whose record says nothing is fetched only when it
 * needs the bytes or Docling refused it. A file that fails keeps the parts it has, and is logged by
 * its sha256 and reason; nothing is stored for it, so a later run tries it again. Heavy work (ADR
 * 0042): taken outside the night window, or at its end, the batch sends itself again for the next.
 */
export const rederiveWork = (deps: RederiveDeps): QueueWork =>
  queueWork(knowledgeRederiveQueue, async (job) => {
    deps.bound?.();
    const { dataset, prefix } = job.data;
    const clock = () => deps.heavy.now?.() ?? new Date();
    const window = deps.heavy.window();
    const later = async () => {
      const startAfter = nextNightWindowStart(window, clock());
      await deps.queue.sendAgain(knowledgeRederiveQueue, job, {
        key: knowledgeKeys.rederive({ dataset, prefix }),
        startAfter,
        priority: convertPriority.replacement,
      });
      return startAfter;
    };
    if (!inNightWindow(window, clock())) {
      await later();
      return;
    }
    const end = nightWindowEnd(window, clock());
    const counts: Record<string, number> = {};
    const count = (key: string) => {
      counts[key] = (counts[key] ?? 0) + 1;
    };
    let resent = false;
    for (const { sha256, record } of await deps.files(dataset, prefix)) {
      job.signal.throwIfAborted();
      if (end && clock().getTime() >= end.getTime()) {
        await later();
        resent = true;
        break;
      }
      const outcome = await rederiveFile(deps, sha256, record, job.signal);
      if (typeof outcome === 'string') count(outcome);
      else {
        count(`failed:${outcome.failed}`);
        deps.log?.('a re-derive kept a file as it was', {
          prefix,
          sha256,
          reason: outcome.failed,
        });
      }
    }
    deps.log?.('a re-derive batch ended', { dataset, prefix, ...counts, resent });
  }) as QueueWork;

async function rederiveFile(
  deps: RederiveDeps,
  sha256: string,
  record: unknown,
  signal: AbortSignal,
): Promise<Outcome> {
  const { conversions } = deps;
  const done = await conversions.find(sha256, headersOnly);
  // A refusal of version 3 is not done: the report counts it as left or failed, and so does the batch.
  if (done) return done.failure ? { failed: 'derive' } : 'already';
  const file = ((record as KudosDocument).files ?? []).find((f) => f.sha256 === sha256);
  if (!file) return { failed: 'not-listed' };
  const kind = recordedKind(file);
  if (kind === 'other') return 'notPdf';
  const pages = await conversions.find(sha256, doclingPagesOnly);
  // Docling has not read it: left for Docling, whose replacement run gives it parts.
  if (!pages) return { failed: 'no-docling' };
  if (pages.failure) {
    // Docling refused it: the text layer's parts from its stored pages.
    if (await conversions.find(sha256, textLayerPartsOnly)) return 'textLayerParts';
    // A record that does not say it is a PDF: only a fetch tells. One that gets a PDF gives the
    // parts; anything else, a Word file too, `fetchKudosFile` refuses as unreachable, counted so.
    if (kind === 'unknown') {
      try {
        await deps.fetch(file, signal);
      } catch (error) {
        return { failed: reasonOf(error) };
      }
    }
    const text = await conversions.find(sha256, textLayerOnly);
    if (!text || text.failure) return { failed: 'no-text-layer' };
    await conversions.store(
      {
        sha256,
        converter: text.converter,
        version: text.version,
        settings: text.settings,
        derivation: textLayerPartsDerivation,
        pages: [],
        units: textLayerParts(text.pages),
      },
      deps.sendIndex,
    );
    return 'textLayerParts';
  }
  const outputPath = pages.outputPath;
  if (!outputPath) return { failed: 'no-output' };
  let bytes: Uint8Array;
  try {
    bytes = await deps.fetch(file, signal);
  } catch (error) {
    return { failed: reasonOf(error) };
  }
  let layout: PdfLayout;
  try {
    layout = await deps.pdfLayout(bytes);
  } catch {
    return { failed: 'layout' };
  }
  const key = {
    sha256,
    converter: pages.converter,
    version: pages.version,
    settings: pages.settings,
  };
  // An error of the Blob service is not the file's: it fails the batch, whose retry skips what is done.
  const found = await deps.outputs.read(nativeOutputEntry(key));
  if (!found) return { failed: 'no-output' };
  let units;
  try {
    units = doclingParts(readDoclingOutput(found.output), { layout, runningHeaders: true }).units;
  } catch (error) {
    // Never stored as a refusal: a version 3 row is read before the file's version 1.
    if (!(error instanceof NotDoclingDocument))
      deps.log?.('parts could not be derived', { sha256, error: (error as Error).name });
    return { failed: 'derive' };
  }
  await conversions.store(
    {
      ...key,
      derivation: doclingPartsHeadersDerivation,
      pages: [],
      units,
      outputPath,
    },
    deps.sendIndex,
  );
  return 'doclingParts3';
}
