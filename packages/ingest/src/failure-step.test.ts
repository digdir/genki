import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EmbeddingPort } from '@genai/port-embedding';
import { describe, expect, it } from 'vitest';
import type { DocumentConverter } from './converter.js';
import { indexRecord, type DocumentRecords } from './document-records.js';
import {
  convertingStep,
  failedStep,
  IndexFault,
  markStep,
  type FailureStep,
} from './failure-step.js';
import { knowledgeListingOf, pipelineSpec } from './pipeline-sources.js';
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

type Failing =
  | FailureStep
  | 'convert-in-load'
  | 'copied-embed'
  | 'prepare'
  | 'held-vectors'
  | 'no-vector'
  | 'other-dataset';

/** Runs one index job whose step `failing` throws, and answers the error it threw. */
const failAt = async (failing: Failing) => {
  const planted = new Planted('planted');
  const converter: DocumentConverter = convertingStep({
    convert: async () => {
      throw planted;
    },
  });
  const records = {
    find: async () =>
      failing === 'other-dataset' ? { ...record, dataset: 'digdir/other' } : record,
    writable: async () => true,
    heldVectors: async () => {
      if (failing === 'held-vectors') throw planted;
      return new Map();
    },
    replace: async () => {
      if (failing === 'store') throw planted;
      return true;
    },
    fail: async () => undefined,
  } as unknown as DocumentRecords;
  const embedder = {
    embed: async () => {
      if (failing === 'embed' || failing === 'copied-embed') throw planted;
      return { vectors: failing === 'no-vector' ? [] : [[0.1, 0.2]], model: 'm', dimensions: 2 };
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
        if (failing === 'copied-embed')
          return {
            copied: {
              id: 'a',
              fields: {},
              chunks: [{ id: 'c', position: 0, text: 'En kopiert bit.' }],
              phrases: [],
            },
          };
        if (failing === 'prepare')
          return {
            ...doc,
            prepare: async () => {
              throw planted;
            },
          };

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

  it('an index job whose copied document fails to embed names the step embed', async () => {
    const { error, planted } = await failAt('copied-embed');
    expect(error).toBe(planted);
    expect(failedStep(error)).toBe('embed');
  });

  it("an index job whose document's prepare fails names the step fetch", async () => {
    const { error, planted } = await failAt('prepare');
    expect(error).toBe(planted);
    expect(failedStep(error)).toBe('fetch');
  });

  it("an index job that cannot read the generation's held vectors names the step store", async () => {
    const { error, planted } = await failAt('held-vectors');
    expect(error).toBe(planted);
    expect(failedStep(error)).toBe('store');
  });

  it('an embedder that answers no vector for a text names the step embed and the reason no_vector', async () => {
    const { error } = await failAt('no-vector');
    expect(error).toBeInstanceOf(IndexFault);
    expect((error as IndexFault).reason).toBe('no_vector');
    expect(failedStep(error)).toBe('embed');
  });

  it('a parts chunking of a file with no stored parts names the reason no_stored_parts', async () => {
    const { error } = await failAt('chunk');
    expect((error as IndexFault).reason).toBe('no_stored_parts');
  });

  it('a record of another dataset names the reason record_not_in_dataset', async () => {
    const { error } = await failAt('other-dataset');
    expect((error as IndexFault).reason).toBe('record_not_in_dataset');
  });

  it("a folder listing's converter error names the step convert, and a path outside the folder names outside_folder", async () => {
    const root = await mkdtemp(join(tmpdir(), 'failure-step-'));
    await mkdir(join(root, 'docs'));
    // A page's parts: a convert error that becomes no skip, unlike a converted file's.
    await writeFile(join(root, 'docs', 'a.html'), '<h1>Permisjon</h1><p>Tekst.</p>');
    const planted = new Planted('planted');
    const listing = await knowledgeListingOf(
      pipelineSpec.parse({ name: 'Docs', source: { kind: 'folder', path: 'docs' } }),
      {
        folderRoot: root,
        converter: {
          convert: async () => {
            throw new Error('not called');
          },
          html: async () => {
            throw planted;
          },
        },
      },
      { tenant: '991825827', dataset: '991825827/docs', owner: '991825827' },
      new AbortController().signal,
    );
    const failing = async (path: string) => {
      try {
        const listed = await listing.load({ path, lastmod: '2026-12-08' });
        if ('prepare' in listed && listed.prepare) await listed.prepare();
        return undefined;
      } catch (error) {
        return error;
      }
    };

    const error = await failing(join(root, 'docs', 'a.html'));
    expect(error).toBe(planted);
    expect(failedStep(error)).toBe('convert');
    expect(((await failing('/etc/passwd')) as IndexFault).reason).toBe('outside_folder');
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
