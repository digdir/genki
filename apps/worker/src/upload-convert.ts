import { SettingError } from '@genai/composition';
import {
  ConversionRefused,
  filePartsOf,
  partsFailureOf,
  readDoclingOutput,
  type FileParts,
  type FilePartsLimits,
  type DoclingOptions,
  type DocumentConverter,
} from '@genai/ingest';
import type { ConversionUnit } from '@genai/port-knowledge';
import {
  queueWork,
  uploadConvertQueue,
  uploadFolder,
  uploadPartsName,
  uploadReadingName,
  uploadTitleName,
  uploadTookName,
  uploadWaitMs,
  type QueueWork,
  type UploadReading,
  type UploadTook,
} from '@genai/jobs';
import type { BlobStore } from '@genai/port-blob';

/**
 * `UPLOAD_CONVERT_CONCURRENCY` (2 when unset): files sent with a question this worker reads at
 * once (ADR 0077). It is a cap on the worker, not a reservation: Docling scales on connections and
 * a replica may be busy with ingestion, and a task the worker gave up can still run on its replica
 * for up to 100 seconds after the job's slot is free.
 */
export const uploadConvertConcurrencyOf = (env: NodeJS.ProcessEnv): number => {
  const raw = env.UPLOAD_CONVERT_CONCURRENCY;
  if (raw === undefined) return 2;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > 32)
    throw new SettingError('UPLOAD_CONVERT_CONCURRENCY', 'a whole number from 1 to 32', raw);
  return value;
};

export interface UploadConvertDeps {
  blobs: Pick<BlobStore, 'list' | 'get' | 'put' | 'head' | 'delete'>;
  /**
   * Docling for one job, when the worker has a server. `gaveUp` turns true once the worker reads
   * the file with the text layer instead, so the client stops asking for a replica. `busy` is told
   * of each busy wait as it happens, for the upload's `took.json`, a try given up too (#1316).
   */
  docling?: (gaveUp: () => boolean, busy: () => void) => DocumentConverter;
  /** The text layer for PDFs and mammoth for Word. */
  converter: DocumentConverter;
  pdfNeedsPassword(bytes: Uint8Array): Promise<boolean>;
  concurrency: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /** How long the question waits, from the upload's time: `uploadWaitMs`. */
  waitMs?: number;
  /** The end of the wait kept for the text layer when Docling is too slow: 20 seconds. */
  textLayerMs?: number;
  now?: () => number;
  /** A Docling-read PDF's `docling-parts` 3; other formats' parts come from `filePartsOf` (#1524). */
  parts?: (output: Uint8Array, bytes: Uint8Array) => Promise<ConversionUnit[] | undefined>;
  /** Set by tests only: the parts' size limits, `docxPartsMaxBytes` and `htmlPartsMaxBytes` when left out. */
  partsLimits?: FilePartsLimits;
  /**
   * A PDF's own Title from its metadata, kept beside the upload so the intake names the file by it
   * when it is a real one (#1377 Q4). Never logged: a title can name a person (ADR 0077).
   */
  pdfTitle?: (bytes: Uint8Array) => Promise<string | undefined>;
}

/** The parts' path in the upload's folder, beside its reading, so they go with the upload. */
export { uploadPartsName };

/**
 * The Docling client of dataset ingestion (ADR 0042, issue 477), beside the upload client so their
 * busy waits are seen side by side: ingestion keeps the client's 15 s (#1316).
 */
export const ingestionDoclingOptions = (o: {
  url: string;
  key: () => Promise<string>;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  countPages?: DoclingOptions['countPages'];
}): DoclingOptions => ({
  url: o.url,
  credential: { kind: 'api-key', key: o.key },
  // A task no replica knows any more, such as after a scale-in, is submitted again (issue 906).
  onTaskLost: ({ submits }) => o.log('docling task lost', { submits }),
  ...(o.countPages ? { countPages: o.countPages } : {}),
  // One line a task, with its file's sha256, pages and replica, so a kill names the files it held (issue 922).
  onTask: (task) => o.log('docling task', { ...task }),
});

/**
 * How long the upload client waits before it asks a busy Docling again: 3 seconds, since a person
 * waits on the file, where dataset ingestion keeps the client's 15 (#1316).
 */
export const uploadDoclingBusyWaitMs = 3_000;

/** How far the client's clock jumps once the worker gave the try up: past every deadline it keeps. */
const givenUpMs = 7 * 24 * 60 * 60 * 1000;

/**
 * The Docling client of one upload job. A question waits 2 minutes, so the server is asked to stop
 * a task by then and the client polls often (ADR 0077). `convert` takes no signal, so once the
 * worker gives the try up for the text layer, the client's clock jumps past every deadline it
 * keeps: it stops at its next poll or busy wait instead of asking for a replica for up to 50
 * minutes. Its task line then shows that jump in its times.
 */
export const uploadDoclingOptions = (o: {
  url: string;
  key: () => Promise<string>;
  gaveUp: () => boolean;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  busy: () => void;
  countPages?: DoclingOptions['countPages'];
}): DoclingOptions => ({
  url: o.url,
  credential: { kind: 'api-key', key: o.key },
  documentTimeoutSeconds: 100,
  pollIntervalMs: 3_000,
  busyWaitMs: uploadDoclingBusyWaitMs,
  now: () => new Date(Date.now() + (o.gaveUp() ? givenUpMs : 0)),
  ...(o.countPages ? { countPages: o.countPages } : {}),
  onTask: (task) => o.log('docling upload task', { ...task, gaveUp: o.gaveUp() }),
  onBusyWait: o.busy,
});

/**
 * Starts `start` and resolves to its result, or to undefined once `ms` have passed or `signal`
 * aborts, whichever is first. With no time left, nothing starts.
 */
const within = <T>(
  start: () => Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    if (signal.aborted || ms <= 0) return resolve(undefined);
    const work = start();
    // Work left behind still settles later; nothing waits for it.
    work.catch(() => undefined);
    const stop = () => end(undefined);
    const timer = setTimeout(stop, ms);
    signal.addEventListener('abort', stop, { once: true });
    const end = (value: T | undefined) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(value);
    };
    work.then(end, (error: unknown) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });

/** The pictures in a Word file: the entries under `word/media/` in its zip's central directory. */
export const docxPictures = (bytes: Uint8Array) => {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end of central directory record is in the last 22 bytes plus a comment of at most 64 KiB.
  let end = -1;
  for (let at = view.length - 22; at >= Math.max(0, view.length - 22 - 0xffff); at -= 1)
    if (view.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) return 0;
  const entries = view.readUInt16LE(end + 10);
  let at = view.readUInt32LE(end + 16);
  let pictures = 0;
  for (let i = 0; i < entries && at + 46 <= view.length; i += 1) {
    if (view.readUInt32LE(at) !== 0x02014b50) break;
    const nameLength = view.readUInt16LE(at + 28);
    const name = view.toString('utf8', at + 46, at + 46 + nameLength);
    if (name.startsWith('word/media/') && !name.endsWith('/')) pictures += 1;
    at += 46 + nameLength + view.readUInt16LE(at + 30) + view.readUInt16LE(at + 32);
  }
  return pictures;
};

const startsWith = (bytes: Uint8Array, prefix: number[]) =>
  prefix.every((byte, i) => bytes[i] === byte);

/** The media types read as an HTML page (#1527). */
const htmlTypes = new Set(['text/html', 'application/xhtml+xml']);
const bareType = (mediaType?: string) =>
  (mediaType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

const isPdf = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-', 0, 'latin1');

/** Pictures Docling found, from its output; the text layer finds none in a PDF. */
const picturesIn = (output: Uint8Array | undefined) => {
  if (!output) return 0;
  try {
    return readDoclingOutput(output).pictures?.length ?? 0;
  } catch {
    return 0;
  }
};

/**
 * Reads a PDF or Word file sent with a question to text by page, next to the upload in Blob, for
 * the question that waits on it (ADR 0077). It keeps no shared conversion: an upload is the user's.
 */
export const uploadConvertWork = (deps: UploadConvertDeps): QueueWork =>
  queueWork(
    uploadConvertQueue,
    async (job) => {
      const folder = uploadFolder(job.data);
      const tenant = job.data.tenant;
      const blobs = await deps.blobs.list(tenant, `${folder}/`);
      // A retry of a file already read, or one whose conversation was deleted meanwhile, ends here.
      if (blobs.some((b) => b.path === `${folder}/${uploadReadingName}`)) return;
      const upload = blobs.find((b) => !b.path.slice(folder.length + 1).includes('/'));
      if (!upload) return;
      // The question gave up on an upload older than its wait: reading it would only hold a slot.
      const deadline = Date.parse(upload.createdAt) + (deps.waitMs ?? uploadWaitMs);
      const now = deps.now ?? Date.now;
      if (now() >= deadline) {
        deps.log?.('upload too old to read', { tenant, upload: job.data.upload });
        return;
      }
      const stored = await deps.blobs.get({ tenant, path: upload.path });
      if (!stored) return;
      const readingKey = { tenant, path: `${folder}/${uploadReadingName}` };
      const tookKey = { tenant, path: `${folder}/${uploadTookName}` };
      const started = now();
      let output: Uint8Array | undefined;
      let how: Pick<UploadTook, 'by' | 'busyWaits'> | undefined;
      // The type the API kept it with: HTML is told from other text by it, not by its bytes (#1527).
      const mediaType = stored.info.contentType;
      const reading = await readUpload(
        deps,
        { bytes: stored.body, mediaType },
        deadline,
        job.signal,
        now,
        (o) => {
          output = o;
        },
        (h) => {
          how = h;
        },
      );
      if (!reading || job.signal.aborted) return;
      // Written before the reading, as the parts are: a question that finds the reading finds how it was read.
      let took: UploadTook | undefined;
      if (how) {
        took = {
          ...how,
          queuedMs: Math.max(0, Math.round(started - Date.parse(upload.createdAt))),
          readMs: Math.max(0, Math.round(now() - started)),
        };
        await deps.blobs.put(
          tookKey,
          new TextEncoder().encode(JSON.stringify(took)),
          'application/json',
        );
      }
      // Written before the reading, so a question that finds the reading finds the parts too.
      const parts =
        'refused' in reading
          ? undefined
          : await partsOfUpload(deps, { bytes: stored.body, mediaType, output }, (reason) =>
              deps.log?.('an upload is cut without its parts', { tenant, reason }),
            );
      if (parts)
        await deps.blobs.put(
          { tenant, path: `${folder}/${uploadPartsName}` },
          new TextEncoder().encode(
            JSON.stringify({
              derivation: parts.derivation.name,
              version: parts.derivation.version,
              units: parts.units,
            }),
          ),
          'application/json',
        );
      // Written before the reading too, and only for a PDF that gave text: its name is read with it.
      const titleKey = { tenant, path: `${folder}/${uploadTitleName}` };
      const title =
        !('refused' in reading) && deps.pdfTitle && isPdf(stored.body)
          ? await deps.pdfTitle(stored.body).catch(() => undefined)
          : undefined;
      if (title)
        await deps.blobs.put(
          titleKey,
          new TextEncoder().encode(JSON.stringify({ title })),
          'application/json',
        );
      await deps.blobs.put(
        readingKey,
        new TextEncoder().encode(JSON.stringify(reading)),
        'application/json',
      );
      // A conversation deleted while the file was read keeps none of its text, parts or title.
      if (!(await deps.blobs.head({ tenant, path: upload.path }))) {
        await deps.blobs.delete(readingKey);
        await deps.blobs.delete(tookKey);
        await deps.blobs.delete({ tenant, path: `${folder}/${uploadPartsName}` });
        await deps.blobs.delete(titleKey);
        return;
      }
      deps.log?.('upload read', {
        tenant,
        upload: job.data.upload,
        ...('refused' in reading
          ? { refused: reading.refused }
          : { pages: reading.pages.length, skipped: reading.skipped.pages.length }),
        // How it was read, so the phases can be read from the logs too (#1316).
        ...took,
      });
    },
    { concurrency: deps.concurrency },
  ) as QueueWork;

/** A file's parts as a dataset's file gets them, or none, a failure told by its reason only (#1524). */
export const partsOfUpload = async (
  deps: Pick<UploadConvertDeps, 'parts' | 'partsLimits'>,
  file: { bytes: Uint8Array; mediaType?: string; output?: Uint8Array | undefined },
  failed: (reason: string) => void,
): Promise<FileParts | undefined> => {
  const { output } = file;
  const pdf = deps.parts;
  try {
    return await filePartsOf(
      { bytes: file.bytes, ...(file.mediaType ? { mediaType: file.mediaType } : {}) },
      {
        ...deps.partsLimits,
        ...(output && pdf ? { pdf: () => pdf(output, file.bytes) } : {}),
      },
    );
  } catch (error) {
    failed(partsFailureOf(error));
    return undefined;
  }
};

/** The file's reading, or undefined when the attempt was stopped before it was read. Kept documents read through it too. */
export const readUpload = async (
  deps: UploadConvertDeps,
  /** The file, and the media type it was kept with, which tells an HTML page from other text. */
  upload: { bytes: Uint8Array; mediaType?: string },
  deadline: number,
  signal: AbortSignal,
  now: () => number,
  /** Given Docling's own output, when Docling read the file. */
  onDoclingOutput?: (output: Uint8Array) => void,
  /** Told who read a file that gave text, and Docling's busy waits on the way (#1316). */
  told?: (how: Pick<UploadTook, 'by' | 'busyWaits'>) => void,
): Promise<UploadReading | undefined> => {
  const { bytes } = upload;
  // An HTML page by the type it was kept with, before its bytes, as its parts are picked (#1527).
  const html = htmlTypes.has(bareType(upload.mediaType));
  const pdf = !html && isPdf(bytes);
  if (!pdf && !html && !startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]))
    return { refused: 'unsupported_document_type' };
  if (pdf && (await deps.pdfNeedsPassword(bytes))) return { refused: 'document_encrypted' };
  // Named by what its content is, since the converters go by the extension before the type.
  const file = pdf
    ? { name: 'upload.pdf', bytes, mimetype: 'application/pdf' }
    : html
      ? { name: 'upload.html', bytes, mimetype: 'text/html' }
      : {
          name: 'upload.docx',
          bytes,
          mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        };
  // Docling first when the worker has it, until the text layer's share of the wait; whatever it
  // cannot do in that time, the text layer reads.
  let gaveUp = false;
  let busyWaits = 0;
  const docling = pdf
    ? deps.docling?.(
        () => gaveUp,
        () => {
          busyWaits += 1;
        },
      )
    : undefined;
  const doclingMs = deadline - (deps.textLayerMs ?? 20_000) - now();
  const viaDocling = docling
    ? await within(() => docling.convert(file), doclingMs, signal).then(
        (conversion) => {
          if (!conversion && !signal.aborted)
            deps.log?.('upload falls back to the text layer', { reason: 'time' });
          return conversion;
        },
        (error: unknown) => {
          deps.log?.('upload falls back to the text layer', {
            reason: error instanceof ConversionRefused ? error.reason : 'error',
          });
          return undefined;
        },
      )
    : undefined;
  // Docling's try, if it still runs, is given up: its client stops asking for a replica.
  if (!viaDocling) gaveUp = true;
  if (viaDocling?.output) onDoclingOutput?.(viaDocling.output);
  if (signal.aborted) return undefined;
  const conversion =
    viaDocling ??
    (await within(() => deps.converter.convert(file), deadline - now(), signal).catch(() => null));
  // Stopped, or past the question's wait: nobody reads what this would write.
  if (conversion === undefined) return undefined;
  // A file neither can open, such as a broken PDF, is not read.
  if (!conversion) return { refused: 'unsupported_document_type' };
  const pages = conversion.pages.map((text, i) => ({
    ...(pdf ? { page: i + 1 } : {}),
    text: text.trim(),
  }));
  if (pages.every((p) => p.text === '')) return { refused: 'document_no_text' };
  told?.({
    by: viaDocling ? 'docling' : pdf ? 'text-layer' : html ? 'html' : 'mammoth',
    busyWaits,
  });
  return {
    pages: pages.filter((p) => p.text !== ''),
    skipped: {
      pages: pdf ? pages.flatMap((p) => (p.text === '' && p.page ? [p.page] : [])) : [],
      images: pdf ? picturesIn(conversion.output) : html ? 0 : docxPictures(bytes),
    },
  };
};
