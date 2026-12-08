import type { EmbeddingPort } from '@genai/port-embedding';
import { describe, expect, it } from 'vitest';
import type { DocumentConverter } from './converter.js';
import { indexRecord, type DocumentRecords } from './document-records.js';
import { convertingStep, failedStep, markStep, type FailureStep } from './failure-step.js';
import type { SourceDocument } from './pipeline.js';

const record = {
  number: '8',
  dataset: 'digdir/docs',
  id: 'a',
  record: { path: '/docs/a.md' },
  state: null,
  change: 1,
  gone: 0,
};

const doc: SourceDocument = {
  key: 'a',
  docNum: 'a',
  texts: ['# Permisjon\n\nEn tekst som er lang nok til å bli en egen bit i indeksen.'],
  stored: () => ({ id: 'a', title: 'A' }),
  storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
};

class Planted extends Error {
  override readonly name = 'Planted';
}

/** Runs one index job whose step `failing` throws, and answers the error it threw. */
const failAt = async (failing: FailureStep | 'convert-in-load') => {
  const planted = new Planted('planted');
  const converter: DocumentConverter = convertingStep({
    convert: async () => {
      throw planted;
    },
  });
  const records = {
    find: async () => record,
    writable: async () => true,
    heldVectors: async () => new Map(),
    replace: async () => {
      if (failing === 'store') throw planted;
      return true;
    },
    fail: async () => undefined,
  } as unknown as DocumentRecords;
  const embedder = {
    embed: async () => {
      if (failing === 'embed') throw planted;
      return { vectors: [[0.1, 0.2]], model: 'm', dimensions: 2 };
    },
  } as unknown as EmbeddingPort;
  const error = await indexRecord({
    records,
    listing: {
      deletes: 'listed',
      load: async () => {
        if (failing === 'fetch') throw planted;
        if (failing === 'convert-in-load')
          await converter.convert({ name: 'a.pdf', bytes: new Uint8Array() });
        // A file with no stored parts, which a parts chunking without a fallback refuses.
        return failing === 'chunk'
          ? { ...doc, files: [{ name: 'a.docx', sha256: 'c'.repeat(64), pages: doc.texts }] }
          : doc;
      },
    },
    dataset: 'digdir/docs',
    run: 'run-1',
    record: '8',
    generation: 'g-1',
    chunking:
      failing === 'chunk'
        ? {
            strategy: { kind: 'parts-section', splitMaxLength: 4000 },
            minimumLength: 1,
            maximumLength: 4000,
            metadataStyle: 'pr',
          }
        : {
            strategy: { kind: 'header-based' },
            minimumLength: 1,
            maximumLength: 4000,
            metadataStyle: 'pr',
          },
    embedder,
  }).then(
    () => undefined,
    (e: unknown) => e,
  );
  return { error, planted };
};

describe('the step a knowledge job failed in', () => {
  it.each(['fetch', 'embed', 'store'] as const)(
    'an index job that fails in %s names that step on its error',
    async (step) => {
      const { error, planted } = await failAt(step);
      expect(error).toBe(planted);
      expect(failedStep(error)).toBe(step);
    },
  );

  it('an index job whose chunking fails names the step chunk on its error', async () => {
    const { error } = await failAt('chunk');
    expect(failedStep(error)).toBe('chunk');
  });

  it('the innermost step names a failure: a converter error inside the listing names convert, not fetch', async () => {
    const { error, planted } = await failAt('convert-in-load');
    expect(error).toBe(planted);
    expect(failedStep(error)).toBe('convert');
  });

  it("a step mark keeps the error's class and leaves its stored job output unchanged", () => {
    const error = new Planted('planted');
    const before = JSON.stringify({ ...error });
    const keys = Object.keys(error);

    expect(markStep(error, 'embed')).toBe(error);

    expect(error).toBeInstanceOf(Planted);
    expect(Object.keys(error)).toEqual(keys);
    expect(JSON.stringify({ ...error })).toBe(before);
    expect(failedStep(error)).toBe('embed');
  });

  it('an error with no step mark names no step', () => {
    expect(failedStep(new Error('x'))).toBeUndefined();
    expect(failedStep('a string')).toBeUndefined();
  });
});
