import { SettingError } from '@genai/composition';
import { ConversionRefused, readDoclingOutput, type DocumentConverter } from '@genai/ingest';
import {
  queueWork,
  uploadConvertQueue,
  uploadFolder,
  uploadReadingName,
  type QueueWork,
  type UploadReading,
} from '@genai/jobs';
import type { BlobStore } from '@genai/port-blob';

/**
 * `UPLOAD_CONVERT_CONCURRENCY` (2 when unset): files sent with a question this worker reads at
 * once. The template keeps that many Docling replicas from ingestion for them (ADR 0077).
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
  blobs: Pick<BlobStore, 'list' | 'get' | 'put'>;
  /** Docling, when the worker has a server: it reads PDFs, and the text layer what it refuses. */
  docling?: DocumentConverter;
  /** The text layer for PDFs and mammoth for Word. */
  converter: DocumentConverter;
  pdfNeedsPassword(bytes: Uint8Array): Promise<boolean>;
  concurrency: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const startsWith = (bytes: Uint8Array, prefix: number[]) =>
  prefix.every((byte, i) => bytes[i] === byte);

const isPdf = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-', 0, 'latin1');

/** Pictures Docling found, from its output; the text layer finds none. */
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
      const stored = await deps.blobs.get({ tenant, path: upload.path });
      if (!stored) return;
      const write = (reading: UploadReading) =>
        deps.blobs.put(
          { tenant, path: `${folder}/${uploadReadingName}` },
          new TextEncoder().encode(JSON.stringify(reading)),
          'application/json',
        );
      const reading = await read(deps, stored.body);
      await write(reading);
      deps.log?.('upload read', {
        tenant,
        upload: job.data.upload,
        ...('refused' in reading
          ? { refused: reading.refused }
          : { pages: reading.pages.length, skipped: reading.skipped.pages.length }),
      });
    },
    { concurrency: deps.concurrency },
  ) as QueueWork;

const read = async (deps: UploadConvertDeps, bytes: Uint8Array): Promise<UploadReading> => {
  const pdf = isPdf(bytes);
  if (!pdf && !startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]))
    return { refused: 'unsupported_document_type' };
  if (pdf && (await deps.pdfNeedsPassword(bytes))) return { refused: 'document_encrypted' };
  // Named by what its content is, since the converters go by the extension before the type.
  const file = pdf
    ? { name: 'upload.pdf', bytes, mimetype: 'application/pdf' }
    : {
        name: 'upload.docx',
        bytes,
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
  // Docling first when the worker has it; whatever it cannot do, the text layer reads.
  const docling = pdf ? deps.docling : undefined;
  const viaDocling = docling
    ? await docling.convert(file).catch((error: unknown) => {
        deps.log?.('upload falls back to the text layer', {
          reason: error instanceof ConversionRefused ? error.reason : 'error',
        });
        return undefined;
      })
    : undefined;
  const conversion = viaDocling ?? (await deps.converter.convert(file).catch(() => undefined));
  // A file neither can open, such as a broken PDF, is not read.
  if (!conversion) return { refused: 'unsupported_document_type' };
  const pages = conversion.pages.map((text, i) => ({
    ...(pdf ? { page: i + 1 } : {}),
    text: text.trim(),
  }));
  if (pages.every((p) => p.text === '')) return { refused: 'document_no_text' };
  return {
    pages: pages.filter((p) => p.text !== ''),
    skipped: {
      pages: pdf ? pages.flatMap((p) => (p.text === '' && p.page ? [p.page] : [])) : [],
      images: picturesIn(conversion.output),
    },
  };
};
