import { z } from 'zod';

/**
 * A conversation file too big for the prompt (ADR 0077, #1170): the API cuts it into pieces when the
 * question comes, the run embeds them through the model gate on its own account, and the worker
 * writes them into the conversation's scope of the private space. Both files sit in the upload's
 * reading folder, so they go with the upload.
 */

/** The pieces the API cut the file into, not yet embedded. */
export const conversationPiecesName = 'reading/pieces.json';
/** The pieces with their vectors, which the worker writes into the private space. */
export const conversationChunksName = 'reading/chunks.json';
/**
 * The upload's conversion parts, which `upload.convert` keeps beside its reading when Docling read
 * it, so a file too big for the prompt is cut by section from them (#1170 Q20).
 */
export const uploadPartsName = 'reading/parts.json';
/**
 * Written beside an upload once its question's turn is stored, so later turns read back only the
 * files of questions that were asked, never one a refused question left behind (#1170).
 */
export const uploadAskedName = 'reading/asked.json';
/**
 * The PDF's own Title, as `upload.convert` read it from the file's metadata, kept beside the upload
 * so the intake names the file by it when it is a real one (#1377 Q4). Never in `reading/text.json`,
 * whose shape an older API reads strictly.
 */
export const uploadTitleName = 'reading/title.json';
export const uploadTitle = z.strictObject({ title: z.string() });
export type UploadTitle = z.infer<typeof uploadTitle>;

const piece = z.strictObject({
  text: z.string(),
  page: z.number().int().positive().optional(),
  /** The headings the piece sits under, which its card is titled by (#1377). */
  headingPath: z.array(z.string()).optional(),
});

export const conversationPieces = z.strictObject({ pieces: z.array(piece) });
export type ConversationPieces = z.infer<typeof conversationPieces>;

export const conversationChunks = z.strictObject({
  /** The embedding model, when the pieces were embedded; without it they are found by text only. */
  model: z.string().optional(),
  chunks: z.array(piece.extend({ vector: z.array(z.number()).optional() })),
});
export type ConversationChunks = z.infer<typeof conversationChunks>;

/**
 * The share of a model's window that whole files may take, at 4 characters a token, and what a
 * model without a known window gets (#1170 Q5). Neither is measured yet (ADR 0077).
 */
export const wholeFileShare = 0.5;
export const charsPerToken = 4;
export const wholeFileFallback = 100_000;

/** How many characters of whole files a question's prompt may take on a model with this window. */
export const wholeFileBudget = (contextWindow?: number) =>
  contextWindow && contextWindow > 0
    ? Math.floor(contextWindow * wholeFileShare * charsPerToken)
    : wholeFileFallback;
