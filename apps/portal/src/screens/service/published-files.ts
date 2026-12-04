import type { InputLimits, QuestionFiles, ServiceInputs } from '../../api/blocks';
import type { PlainKey } from '../../i18n';
import { audioFormatOf, base64Of, mediaTypeOf } from '../shared/upload';

/** How a file goes to a published service, as the frontend contract says for each kind (#1311). */
export type FileKind = 'files' | 'media' | 'documents';

/** A question takes at most 5 files in all, of every kind together (the frontend contract). */
export const filesPerQuestion = 5;

/**
 * The API refuses a request body over 32 MiB (`request_too_large`). Files go as base64, which
 * adds a third; the rest leaves room for the question and the JSON around it.
 */
const requestBytes = 32 * 1024 * 1024 - 64 * 1024;

/** Whether the files fit in one request to the API, as base64. */
export const fitsOneRequest = (files: readonly Pick<File, 'size'>[]) =>
  files.reduce((sum, file) => sum + Math.ceil(file.size / 3) * 4, 0) <= requestBytes;

/** The API's file refusals, in words (#1311); any other failure shows the API's own message. */
export const refusalWords: Record<string, PlainKey> = {
  document_too_large: 'serviceTest.fileTooLarge',
  unsupported_document_type: 'serviceTest.fileWrongType',
  document_encrypted: 'serviceTest.fileEncrypted',
  document_no_text: 'serviceTest.fileNoText',
  document_too_long: 'serviceTest.fileTooLong',
  document_conversion_timeout: 'serviceTest.fileTimeout',
  invalid_documents: 'serviceTest.filesInvalid',
  documents_not_accepted: 'serviceTest.filesNotTaken',
  request_too_large: 'serviceTest.filesTooBig',
};

const limitsOf = (row: ServiceInputs, kind: FileKind): InputLimits | undefined =>
  kind === 'files' ? row._files : kind === 'media' ? row._media : row._documents;

const kinds: FileKind[] = ['files', 'media', 'documents'];

/** Every type the service takes, in the order the kinds are tried. */
export const acceptedTypes = (row: ServiceInputs | undefined) =>
  row ? [...new Set(kinds.flatMap((kind) => limitsOf(row, kind)?.accepts ?? []))] : [];

/**
 * The kind a file of this type goes as. A step flow's own type comes first, so a PDF the service
 * both reads and hands to its flow goes to the flow as a `file` part, as the API routes it.
 */
export const kindOf = (row: ServiceInputs, type: string) =>
  kinds.find((kind) => limitsOf(row, kind)?.accepts.includes(type));

export type Refusal = 'wrong-type' | 'too-large' | 'too-many' | 'too-many-of-kind';

/** Why a file cannot go with the question, given the files already taken; undefined when it can. */
export const refusalOf = (
  row: ServiceInputs,
  file: Pick<File, 'name' | 'type' | 'size'>,
  taken: readonly FileKind[],
): Refusal | undefined => {
  const kind = kindOf(row, mediaTypeOf(file));
  const limits = kind && limitsOf(row, kind);
  if (!kind || !limits) return 'wrong-type';
  if (file.size > limits.max_bytes) return 'too-large';
  if (taken.length >= filesPerQuestion) return 'too-many';
  if (taken.filter((k) => k === kind).length >= limits.max_count) return 'too-many-of-kind';
  return undefined;
};

/** The largest file the service takes, when every kind it takes says the same. */
export const sharedMaxBytes = (row: ServiceInputs | undefined) => {
  const sizes = new Set(
    kinds.flatMap((kind) => {
      const limits = row && limitsOf(row, kind);
      return limits ? [limits.max_bytes] : [];
    }),
  );
  return sizes.size === 1 ? [...sizes][0] : undefined;
};

/** Reads the files into the request's parts and documents. */
export const questionFiles = async (
  row: ServiceInputs,
  files: readonly File[],
): Promise<QuestionFiles> => {
  const out: QuestionFiles = { parts: [], documents: [] };
  for (const file of files) {
    const type = mediaTypeOf(file);
    const data = await base64Of(file);
    const url = `data:${type};base64,${data}`;
    const kind = kindOf(row, type);
    if (kind === 'files')
      out.parts.push({ type: 'file', file: { filename: file.name, file_data: url } });
    else if (kind === 'media' && type.startsWith('audio/'))
      out.parts.push({
        type: 'input_audio',
        input_audio: { data, format: audioFormatOf(type) },
      });
    else if (kind === 'media') out.parts.push({ type: 'image_url', image_url: { url } });
    else if (kind === 'documents') out.documents.push({ name: file.name, media_type: type, data });
  }
  return out;
};
