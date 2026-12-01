import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DocumentConverter } from '@genai/ingest';
import {
  InMemoryJobQueue,
  uploadConvertQueue,
  uploadFolder,
  uploadReading,
  uploadReadingName,
  type UploadConvertJob,
} from '@genai/jobs';
import { InMemoryBlobStore } from '@genai/port-blob';
import { createLocalConverter, pdfNeedsPassword } from '@genai/providers-documents';
import { encryptedPdf, pdfWithBrokenPages } from '@genai/providers-documents/testing';
import { uploadConvertConcurrencyOf, uploadConvertWork } from './upload-convert.js';

const tenant = '991825827';
const word = () => randomBytes(6).toString('hex');

const setup = (options: { docling?: DocumentConverter; concurrency?: number } = {}) => {
  const blobs = new InMemoryBlobStore();
  const work = uploadConvertWork({
    blobs,
    converter: createLocalConverter(),
    pdfNeedsPassword,
    concurrency: options.concurrency ?? 2,
    ...(options.docling ? { docling: options.docling } : {}),
  });
  const convert = async (name: string, bytes: Uint8Array) => {
    const job: UploadConvertJob = {
      tenant,
      folder: '991825827.klarsprak.default',
      conversation: 'k1',
      upload: randomUUID(),
    };
    const folder = uploadFolder(job);
    await blobs.put({ tenant, path: `${folder}/${name}` }, bytes, 'application/octet-stream');
    await work.handler({
      id: 'j1',
      queue: uploadConvertQueue.name,
      data: job,
      retryCount: 0,
      signal: new AbortController().signal,
    });
    const written = await blobs.get({ tenant, path: `${folder}/${uploadReadingName}` });
    return {
      reading: uploadReading.parse(JSON.parse(new TextDecoder().decode(written?.body))),
      paths: (await blobs.list(tenant)).map((b) => b.path),
      folder,
    };
  };
  return { blobs, work, convert };
};

describe('upload.convert reads a file sent with a question', () => {
  it('an encrypted PDF is refused with document_encrypted', async () => {
    const { convert } = setup();
    const locked = await encryptedPdf(['Hemmelig'], {
      userPassword: word(),
      ownerPassword: word(),
    });

    expect((await convert('brev.pdf', locked)).reading).toEqual({
      refused: 'document_encrypted',
    });
  });

  it('a PDF locked only against printing is read', async () => {
    const { convert } = setup();
    const printLocked = await encryptedPdf(['Fristen er 1. mars'], {
      ownerPassword: word(),
      print: false,
    });

    expect((await convert('brev.pdf', printLocked)).reading).toEqual({
      pages: [{ page: 1, text: 'Fristen er 1. mars' }],
      skipped: { pages: [], images: 0 },
    });
  });

  it('a scanned PDF with no text is refused with document_no_text instead of answering', async () => {
    const { convert } = setup();

    expect((await convert('skannet.pdf', pdfWithBrokenPages(['', ''], []))).reading).toEqual({
      refused: 'document_no_text',
    });
  });

  it('a PDF with some scanned pages is answered and lists the skipped pages in _documents', async () => {
    const { convert } = setup();

    expect(
      (await convert('rapport.pdf', pdfWithBrokenPages(['Innledning', '', 'Formal'], []))).reading,
    ).toEqual({
      pages: [
        { page: 1, text: 'Innledning' },
        { page: 3, text: 'Formal' },
      ],
      skipped: { pages: [2], images: 0 },
    });
  });

  it("reads a PDF with Docling when the worker has it, and counts Docling's pictures as skipped", async () => {
    const output = new TextEncoder().encode(
      JSON.stringify({
        schema_name: 'DoclingDocument',
        body: { children: [] },
        texts: [],
        pictures: [{}, {}],
        pages: {},
      }),
    );
    const docling: DocumentConverter = {
      extensions: ['.pdf'],
      convert: async () => ({
        pages: ['## Innledning', 'Mål'],
        output,
        converter: { name: 'docling', version: '1', settings: {} },
      }),
    };
    const { convert } = setup({ docling });

    expect((await convert('rapport.pdf', pdfWithBrokenPages(['x'], []))).reading).toEqual({
      pages: [
        { page: 1, text: '## Innledning' },
        { page: 2, text: 'Mål' },
      ],
      skipped: { pages: [], images: 2 },
    });
  });

  it('reads a PDF with the text layer when Docling fails', async () => {
    const docling: DocumentConverter = {
      convert: async () => {
        throw new Error('docling is down');
      },
    };
    const { convert } = setup({ docling });

    expect((await convert('brev.pdf', pdfWithBrokenPages(['Fristen'], []))).reading).toEqual({
      pages: [{ page: 1, text: 'Fristen' }],
      skipped: { pages: [], images: 0 },
    });
  });

  it("an upload's conversion neither reads nor writes the shared conversion cache", async () => {
    const asked: string[] = [];
    const docling: DocumentConverter = {
      extensions: ['.pdf'],
      convert: async () => ({
        pages: ['Fristen'],
        converter: { name: 'docling', version: '1', settings: {} },
      }),
      stored: async (file) => {
        asked.push(file.sha256);
        return { pages: [], converter: { name: 'docling', version: '1', settings: {} } };
      },
    };
    const { convert } = setup({ docling });

    const { paths, folder } = await convert('brev.pdf', pdfWithBrokenPages(['x'], []));

    expect(asked).toEqual([]);
    // Only the upload and its reading, in the upload's own folder: nothing kept by the file's sha256.
    expect(paths.sort()).toEqual([`${folder}/${uploadReadingName}`, `${folder}/brev.pdf`].sort());
  });

  it('a file that is neither PDF nor Word is not read', async () => {
    const { convert } = setup();

    expect((await convert('brev.pdf', new TextEncoder().encode('ikke en pdf'))).reading).toEqual({
      refused: 'unsupported_document_type',
    });
  });

  it('upload.convert works at most UPLOAD_CONVERT_CONCURRENCY jobs at once', async () => {
    expect(uploadConvertConcurrencyOf({})).toBe(2);
    expect(uploadConvertConcurrencyOf({ UPLOAD_CONVERT_CONCURRENCY: '3' })).toBe(3);
    expect(() => uploadConvertConcurrencyOf({ UPLOAD_CONVERT_CONCURRENCY: '0' })).toThrow(
      /UPLOAD_CONVERT_CONCURRENCY/,
    );

    let running = 0;
    let most = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const docling: DocumentConverter = {
      convert: async () => {
        running += 1;
        most = Math.max(most, running);
        await gate;
        running -= 1;
        return { pages: ['x'], converter: { name: 'docling', version: '1', settings: {} } };
      },
    };
    const { blobs, work } = setup({ docling, concurrency: 2 });
    const jobs = new InMemoryJobQueue();
    await jobs.work(work.queue, (job) => work.handler(job), work.options);
    for (let i = 0; i < 4; i += 1) {
      const job: UploadConvertJob = { tenant, folder: 's', upload: randomUUID() };
      await blobs.put(
        { tenant, path: `${uploadFolder(job)}/a.pdf` },
        pdfWithBrokenPages(['x'], []),
        'application/pdf',
      );
      await jobs.send(uploadConvertQueue, job);
    }
    await expect.poll(() => running).toBe(2);
    expect(work.options?.concurrency).toBe(2);
    release();
    await expect
      .poll(async () =>
        (await blobs.list(tenant)).filter((b) => b.path.endsWith(uploadReadingName)),
      )
      .toHaveLength(4);
    expect(most).toBe(2);
    await jobs.stop();
  });
});
