import type { Part, Principal, QuestionReading } from '@genai/contracts';

export const documentsField = 'genai_documents';

/** One limit for every file sent with a question, documents, audio, images and step files (ADR 0077). */
export const uploadLimits = { maxBytes: 10 * 1024 * 1024, maxCount: 5 };
export const documentLimits = uploadLimits;
export const mediaLimits = uploadLimits;

export const pdfType = 'application/pdf';
export const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const htmlType = 'text/html';
export const xhtmlType = 'application/xhtml+xml';
/** Types the worker reads to text before the question runs (ADR 0077): PDF, Word and HTML (#1527). */
export const convertedTypes: readonly string[] = [pdfType, docxType, htmlType, xhtmlType];

export interface RuntimeDocument {
  name: string;
  mediaType: string;
  body: Uint8Array;
  asFile?: boolean;
}

/** A file the worker skipped parts of: pages with no text, such as scanned ones, and pictures. */
export interface SkippedDocument {
  name: string;
  pages: number[];
  images: number;
}

/** A conversation file too big for the prompt: searched, or still being read when the run answered (#1170). */
export interface SearchedDocument {
  name: string;
  state: 'searched' | 'reading';
}

export interface StoredDocuments {
  /** The names of the files the worker is reading; the question waits for them. */
  reading: string[];
  /**
   * The parts the question gets, once every file is read, or why it cannot be asked. `searched`
   * names the conversation's files too big for the prompt, which the run searches (#1170). `read`
   * lists the files this question waited on the worker for, and how each was read (#1316).
   */
  parts: Promise<
    | {
        parts: Part[];
        skipped: SkippedDocument[];
        searched?: string[];
        read?: QuestionReading['files'];
      }
    | DocumentProblem
  >;
  /** The conversation's searched files as the run left them, once it answered. */
  searchedDocuments?(): Promise<SearchedDocument[]>;
  /** Deletes every file this question kept and their readings, for a caller that keeps none. */
  discard(): Promise<void>;
  /** Marks this question's files as asked, once its turn is stored, so later turns read them (#1170). */
  asked?(): Promise<void>;
}

export interface RuntimeDocumentStore {
  store(
    principal: Principal,
    documents: RuntimeDocument[],
    capability: string,
    conversation?: string,
  ): Promise<StoredDocuments>;
}

export type DocumentProblem = {
  code:
    | 'invalid_documents'
    | 'documents_not_accepted'
    | 'document_too_large'
    | 'unsupported_document_type'
    | 'document_encrypted'
    | 'document_no_text'
    | 'document_too_long'
    | 'document_conversion_timeout';
  message: string;
  status: 400 | 413 | 415 | 422 | 504;
};

const base64 = /^[A-Za-z0-9+/]*={0,2}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

const bareType = (mediaType: string) => mediaType.split(';')[0]?.trim().toLowerCase() ?? '';

const latin1 = (body: Uint8Array, end?: number) =>
  Buffer.from(body.buffer, body.byteOffset, Math.min(end ?? body.byteLength, body.byteLength));
const startsWith = (body: Uint8Array, bytes: number[], at = 0) =>
  bytes.every((byte, i) => body[at + i] === byte);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** What a file's first bytes must be for each type the platform knows by its content. */
const signatures: Record<string, (body: Uint8Array) => boolean> = {
  [pdfType]: (body) => latin1(body, 1024).includes('%PDF-', 0, 'latin1'),
  [docxType]: (body) =>
    startsWith(body, [0x50, 0x4b, 0x03, 0x04]) && latin1(body).includes('word/document.xml'),
  'image/png': (body) => startsWith(body, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (body) => startsWith(body, [0xff, 0xd8, 0xff]),
  'image/gif': (body) => startsWith(body, ascii('GIF8')),
  'image/webp': (body) => startsWith(body, ascii('RIFF')) && startsWith(body, ascii('WEBP'), 8),
  'audio/wav': (body) => startsWith(body, ascii('RIFF')) && startsWith(body, ascii('WAVE'), 8),
  'audio/mpeg': (body) =>
    startsWith(body, ascii('ID3')) || (body[0] === 0xff && ((body[1] ?? 0) & 0xe0) === 0xe0),
};

/** An Office file saved with a password: a compound file holding an `EncryptedPackage` stream. */
const encryptedOffice = (body: Uint8Array) =>
  startsWith(body, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) &&
  latin1(body).includes(Buffer.from('EncryptedPackage', 'utf16le'));

const readableText = (body: Uint8Array) => {
  try {
    utf8.decode(body);
  } catch {
    return false;
  }
  return !body.includes(0);
};

/**
 * Checks a file by its content, not only the type the client names (ADR 0077): text must be text,
 * and a PDF, Word file, image or audio must start as its type does. A Word file saved with a
 * password is refused here; a PDF that needs one is found by the worker, which opens it.
 */
export const checkContent = (
  name: string,
  type: string,
  body: Uint8Array,
): DocumentProblem | undefined => {
  if (type === docxType && encryptedOffice(body))
    return {
      code: 'document_encrypted',
      message: `${name} is protected by a password. Remove the password and send it again.`,
      status: 422,
    };
  const text = type.startsWith('text/') || type === 'application/json' || type === xhtmlType;
  const known = signatures[type];
  if (text ? readableText(body) : !known || known(body)) return undefined;
  return {
    code: 'unsupported_document_type',
    message: text ? `${name} is not readable text.` : `The content of ${name} is not ${type}.`,
    status: 415,
  };
};

export const readDocuments = (
  raw: unknown,
  accepts: string[] | undefined,
): RuntimeDocument[] | DocumentProblem => {
  const invalid = (message: string): DocumentProblem => ({
    code: 'invalid_documents',
    message,
    status: 400,
  });
  if (!Array.isArray(raw)) return invalid('`genai_documents` must be a list.');
  if (raw.length === 0) return [];
  if (!accepts?.length)
    return {
      code: 'documents_not_accepted',
      message: 'This service does not take documents.',
      status: 400,
    };
  if (raw.length > uploadLimits.maxCount)
    return invalid(`Send at most ${uploadLimits.maxCount} documents.`);
  const out: RuntimeDocument[] = [];
  for (const [i, item] of raw.entries()) {
    const { name, media_type: mediaType, data } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || typeof mediaType !== 'string')
      return invalid(`genai_documents[${i}] needs a name and a media_type.`);
    if (typeof data !== 'string' || !base64.test(data))
      return invalid(`genai_documents[${i}].data must be base64.`);
    const type = bareType(mediaType);
    if (!accepts.includes(type))
      return {
        code: 'unsupported_document_type',
        message: `This service takes ${accepts.join(', ')}, not ${type}.`,
        status: 415,
      };
    const body = new Uint8Array(Buffer.from(data, 'base64'));
    if (body.byteLength > uploadLimits.maxBytes)
      return {
        code: 'document_too_large',
        message: `Each document can be at most ${uploadLimits.maxBytes} bytes.`,
        status: 413,
      };
    const wrong = checkContent(`genai_documents[${i}]`, type, body);
    if (wrong) return wrong;
    out.push({ name: name.trim().slice(0, 200), mediaType: type, body });
  }
  return out;
};

const audioTypes: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav' };

const dataUrl = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/;

/**
 * Reads `input_audio`, data-URL `image_url` and `file` content parts of a message into files the
 * caller sends. A `file` part of a step flow's type goes to the flow as it is; one of a document
 * type the service reads, such as a PDF, is read like `genai_documents` (ADR 0077).
 */
export const readMedia = (
  content: unknown,
  accepts: string[] | undefined,
  fileAccepts: string[] | undefined = undefined,
  documentAccepts: string[] | undefined = undefined,
): RuntimeDocument[] | DocumentProblem => {
  if (!Array.isArray(content)) return [];
  const invalid = (message: string): DocumentProblem => ({
    code: 'invalid_documents',
    message,
    status: 400,
  });
  const found: { name: string; mediaType: string; data: string; file: boolean }[] = [];
  for (const part of content) {
    const p = (part ?? {}) as Record<string, unknown>;
    if (p.type === 'input_audio') {
      const { data, format } = (p.input_audio ?? {}) as Record<string, unknown>;
      if (typeof data !== 'string' || typeof format !== 'string')
        return invalid('`input_audio` needs `data` and `format`.');
      const type = audioTypes[format.toLowerCase()] ?? `audio/${format.toLowerCase()}`;
      found.push({ name: `audio.${format.toLowerCase()}`, mediaType: type, data, file: false });
    } else if (p.type === 'image_url') {
      const url = ((p.image_url ?? {}) as Record<string, unknown>).url;
      const match = typeof url === 'string' ? dataUrl.exec(url) : null;
      if (!match) return invalid('`image_url.url` must be a base64 data URL.');
      const type = (match[1] ?? '').toLowerCase();
      found.push({
        name: `image.${type.split('/')[1] ?? 'bin'}`,
        mediaType: type,
        data: match[2] ?? '',
        file: false,
      });
    } else if (p.type === 'file') {
      const { file_data: data, filename } = (p.file ?? {}) as Record<string, unknown>;
      const match = typeof data === 'string' ? dataUrl.exec(data) : null;
      if (!match)
        return invalid('`file.file_data` must be a base64 data URL; `file_id` is not supported.');
      const type = bareType(match[1] ?? '');
      found.push({
        name:
          typeof filename === 'string' && filename.trim()
            ? filename.trim().slice(0, 200)
            : `file.${type.split('/')[1] ?? 'bin'}`,
        mediaType: type,
        data: match[2] ?? '',
        file: true,
      });
    }
  }
  if (found.length === 0) return [];
  if (found.some((f) => !f.file) && !accepts?.length)
    return {
      code: 'documents_not_accepted',
      message: 'This service does not take audio or images.',
      status: 400,
    };
  if (found.some((f) => f.file) && !fileAccepts?.length && !documentAccepts?.length)
    return {
      code: 'documents_not_accepted',
      message: 'This service does not take files.',
      status: 400,
    };
  if (found.length > uploadLimits.maxCount)
    return invalid(`Send at most ${uploadLimits.maxCount} audio, image or file parts.`);
  const out: RuntimeDocument[] = [];
  for (const item of found) {
    const toFlow = item.file && (fileAccepts ?? []).includes(item.mediaType);
    const taken = item.file
      ? [...new Set([...(fileAccepts ?? []), ...(documentAccepts ?? [])])]
      : (accepts ?? []);
    if (!taken.includes(item.mediaType))
      return {
        code: 'unsupported_document_type',
        message: `This service takes ${taken.join(', ')}, not ${item.mediaType}.`,
        status: 415,
      };
    if (!base64.test(item.data)) return invalid(`${item.name} is not base64.`);
    const body = new Uint8Array(Buffer.from(item.data, 'base64'));
    if (body.byteLength > uploadLimits.maxBytes)
      return {
        code: 'document_too_large',
        message: `Each audio, image or file part can be at most ${uploadLimits.maxBytes} bytes.`,
        status: 413,
      };
    const wrong = checkContent(item.name, item.mediaType, body);
    if (wrong) return wrong;
    out.push({
      name: item.name,
      mediaType: item.mediaType,
      body,
      ...(toFlow ? { asFile: true } : {}),
    });
  }
  return out;
};
