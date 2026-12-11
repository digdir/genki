/** The embedding cache the chunking scripts share: one SQLite file per model, keyed by the input's sha256. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const openCache = (dir: string, model: string, readOnly = false) => {
  const db = new DatabaseSync(join(dir, `embeddings-${model}.sqlite`), {
    readOnly,
    timeout: 60_000,
  });
  if (!readOnly)
    db.exec(
      'create table if not exists v (h text primary key, tokens real not null, vec blob not null)',
    );
  return db;
};

export const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/** As `embeddingInput` in packages/ingest/src/index-writer.ts: at most 8,191 bytes, cut on a character. */
const maxBytes = 8191;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const inputOf = (text: string) => {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return decoder.decode(bytes.subarray(0, end));
};
