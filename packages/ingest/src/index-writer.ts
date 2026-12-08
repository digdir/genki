import type { EmbeddingPort } from '@genai/port-embedding';
import {
  KnowledgeError,
  embeddedText,
  type DatasetConfig,
  type IndexChunk,
  type IndexDocument,
  type IndexPhrase,
  type IndexWriter,
} from '@genai/port-knowledge';
import { IndexFault } from './failure-step.js';
import type { PhraseRow } from './phrases.js';
import { ingestDocuments, type DocumentLoopOptions, type IngestResult } from './pipeline.js';

export interface IndexTarget {
  engine?: string;
  needs: { vectors: boolean };
  dataset: DatasetConfig;
  writer: IndexWriter;
  generation: string;
  embedder?: EmbeddingPort;
  embedBatchSize?: number;
}

export interface IndexIngestOptions extends DocumentLoopOptions {
  target: IndexTarget;
}

export interface IndexIngestResult extends IngestResult {
  generation: string;
  promoted: boolean;
  previous?: string;
}

const docKeys = new Set(['id', 'doc_num', 'title', 'url']);
const chunkKeys = new Set([
  'id',
  'chunk_id',
  'doc_num',
  'chunk_index',
  'content_markdown',
  'content_length',
]);

const nonEmpty = (value: unknown) =>
  typeof value === 'string' && value !== '' ? value : undefined;

const without = (record: Record<string, unknown>, keys: Set<string>) =>
  Object.fromEntries(
    Object.entries(record).filter(([k, v]) => !keys.has(k) && v !== undefined && v !== null),
  );

export const toIndexDocument = (
  docNum: string,
  doc: Record<string, unknown>,
  chunks: Record<string, unknown>[],
  phrases: PhraseRow[],
): IndexDocument => {
  const title = nonEmpty(doc.title);
  const url = nonEmpty(doc.url);
  return {
    id: docNum,
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    fields: without(doc, docKeys),
    chunks: chunks.map((chunk, index): IndexChunk => {
      const metadata = without(chunk, chunkKeys);
      return {
        id: String(chunk.chunk_id ?? chunk.id),
        position: typeof chunk.chunk_index === 'number' ? chunk.chunk_index : index,
        text: String(chunk.content_markdown ?? ''),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      };
    }),
    phrases: phrases.map((p) => ({ id: p.id, chunkId: p.chunk_id, text: p.search_phrase })),
  };
};

/**
 * The most an embedding input may hold, in UTF-8 bytes. text-embedding-3 reads at most 8,192 tokens
 * and its byte-level tokens are at least one byte each, so no input this long can be refused.
 */
export const maxEmbeddingBytes = 8191;

/**
 * The most one embedding request may hold, in UTF-8 bytes. Azure refuses a text-embedding-3 request
 * over 300,000 tokens, and every token is at least one byte, so this many bytes never pass it.
 * Figures and tables can come to under 2 bytes a token, so 64 inputs can (issue 581).
 */
export const maxEmbeddingRequestBytes = 300_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

/** A text's start of at most `maxEmbeddingBytes` bytes, cut back to a whole character. */
const embeddingInput = (text: string) => {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxEmbeddingBytes) return text;
  let end = maxEmbeddingBytes;
  // Step back over continuation bytes (10xxxxxx), so no character is cut in half.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return decoder.decode(bytes.subarray(0, end));
};

/**
 * Embeds a document's chunks and phrases. A text longer than the model takes, such as a long table
 * copied from another engine (#366), is embedded by its start and stored whole. A chunk is embedded
 * with its context line when it has one (`embeddedText`, issue 636). An input with a vector in
 * `held`, the generation's own for the document keyed by what was embedded, keeps it and is not
 * embedded again (issue 749), so a chunk whose context line changed is embedded again.
 */
export const embedIndexDocument = async (
  doc: IndexDocument,
  embedder: EmbeddingPort,
  batchSize = 64,
  held: ReadonlyMap<string, number[]> = new Map(),
): Promise<IndexDocument> => {
  const vectors = new Map<string, number[]>();
  const inputOf = (item: IndexChunk | IndexPhrase) =>
    'chunkId' in item ? item.text : embeddedText(item);
  const items = [...doc.chunks, ...doc.phrases];
  for (const item of items) {
    const kept = held.get(inputOf(item));
    if (kept) vectors.set(inputOf(item), kept);
  }
  const texts = [...new Set(items.map(inputOf).filter((t) => !vectors.has(t)))];
  // A request ends at `batchSize` inputs or before its bytes pass the budget; each input is under it.
  for (let at = 0; at < texts.length;) {
    const batch: string[] = [];
    const inputs: string[] = [];
    let size = 0;
    for (const text of texts.slice(at, at + batchSize)) {
      const input = embeddingInput(text);
      const bytes = encoder.encode(input).length;
      if (inputs.length > 0 && size + bytes > maxEmbeddingRequestBytes) break;
      batch.push(text);
      inputs.push(input);
      size += bytes;
    }
    const result = await embedder.embed(inputs);
    batch.forEach((text, i) => {
      const vector = result.vectors[i];
      if (!vector)
        throw new IndexFault('no_vector', `the embedder returned no vector for text ${at + i}`);
      vectors.set(text, vector);
    });
    at += batch.length;
  }
  return {
    ...doc,
    chunks: doc.chunks.map((c) => ({ ...c, vector: vectors.get(inputOf(c)) as number[] })),
    phrases: doc.phrases.map((p) => ({ ...p, vector: vectors.get(inputOf(p)) as number[] })),
  };
};

export const checkIndexTarget = (target: IndexTarget) => {
  if (!target.needs.vectors) return;
  const name = `${target.engine ?? 'the'} index for dataset ${target.dataset.id}`;
  if (!target.embedder)
    throw new KnowledgeError(
      'bad_request',
      `${name} needs vectors, but no embedding model is configured`,
    );
  const expected = target.dataset.embedding?.dimensions;
  const actual = target.embedder.info().dimensions;
  if (expected !== undefined && expected !== actual)
    throw new KnowledgeError(
      'bad_request',
      `${name} expects ${expected} dimensions, but embedder ${target.embedder.info().id} returns ${actual}`,
    );
};

export const runIndexIngest = async (options: IndexIngestOptions): Promise<IndexIngestResult> => {
  const { target } = options;
  checkIndexTarget(target);
  const embedder = target.needs.vectors ? target.embedder : undefined;
  await target.writer.prepare(target.dataset, target.generation);
  const result = await ingestDocuments(options, async (document, prepared) => {
    const indexed = toIndexDocument(
      document.docNum,
      prepared.doc,
      prepared.chunks,
      prepared.phrases,
    );
    const doc = indexed.url || !document.url ? indexed : { ...indexed, url: document.url };
    await target.writer.store(
      target.dataset,
      target.generation,
      embedder ? await embedIndexDocument(doc, embedder, target.embedBatchSize) : doc,
    );
  });
  if (result.stored + result.skipped === 0)
    return { ...result, generation: target.generation, promoted: false };
  options.signal?.throwIfAborted();
  const previous = await target.writer.promote(target.dataset, target.generation);
  return {
    ...result,
    generation: target.generation,
    promoted: true,
    ...(previous === undefined ? {} : { previous }),
  };
};
