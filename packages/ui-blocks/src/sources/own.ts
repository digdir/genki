import type { SourceDocument } from './types.js';

/** The person's own file, by the source's own field, or by an `attached:` id from before it (#1377). */
export const isOwn = (source: SourceDocument) =>
  source.own !== undefined || (source.documentId?.startsWith('attached:') ?? false);
