import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DocumentConverter } from '@genai/ingest';
import {
  InMemoryJobQueue,
  uploadConvertQueue,
  uploadFolder,
  uploadReading,
  uploadReadingName,
  uploadTook,
  uploadTookName,
  type UploadConvertJob,
} from '@genai/jobs';
import {
  docxBodyBytes,
  docxBytes,
  InMemoryBlobStore,
  storeZip,
  type BlobStore,
} from '@genai/port-blob';
import { documentPiecesOf } from '@genai/ingest';
import type { ConversionUnit } from '@genai/port-knowledge';
import { doclingBusyWaitMs } from '@genai/ingest';
import { createLocalConverter, pdfNeedsPassword } from '@genai/providers-documents';
import { encryptedPdf, pdfWithBrokenPages } from '@genai/providers-documents/testing';
import {
  ingestionDoclingOptions,
  uploadConvertConcurrencyOf,
  uploadConvertWork,
  uploadDoclingOptions,
  uploadPartsName,
  type UploadConvertDeps,
} from './upload-convert.js';
import { pdfTitle } from '@genai/providers-documents';
import { uploadTitleName } from '@genai/jobs';
import { deleteAfterEachStep } from '../../../test/job-delivery.js';

const tenant = '991825827';
const word = () => randomBytes(6).toString('hex');

const setup = (
  options: {
    docling?: DocumentConverter;
    /** Told whether the worker gave the Docling try up, as the worker's own client is. */
    onDocling?: (gaveUp: () => boolean) => void;
    /** Busy waits the Docling client tells as it waits for a replica, as the worker's own client does. */
    busyWaits?: number;
    concurrency?: number;
    now?: () => number;
    pdfNeedsPassword?: (bytes: Uint8Array) => Promise<boolean>;
    converter?: DocumentConverter;
    blobs?: BlobStore;
    waitMs?: number;
    textLayerMs?: number;
    signal?: AbortSignal;
    parts?: UploadConvertDeps['parts'];
    partsLimits?: UploadConvertDeps['partsLimits'];
    log?: UploadConvertDeps['log'];
    pdfTitle?: UploadConvertDeps['pdfTitle'];
  } = {},
) => {
  const blobs = options.blobs ?? new InMemoryBlobStore();
  const work = uploadConvertWork({
    blobs,
    converter: options.converter ?? createLocalConverter(),
    pdfNeedsPassword: options.pdfNeedsPassword ?? pdfNeedsPassword,
    concurrency: options.concurrency ?? 2,
    ...(options.now ? { now: options.now } : {}),
    ...(options.docling
      ? {
          docling: (gaveUp: () => boolean, busy?: () => void) => {
            options.onDocling?.(gaveUp);
            const docling = options.docling as DocumentConverter;
            return {
              ...docling,
              // Busy answers come before a replica takes the file, as the worker's own client tells them.
              convert: async (file) => {
                for (let i = 0; i < (options.busyWaits ?? 0); i += 1) busy?.();
                return docling.convert(file);
              },
            };
          },
        }
      : {}),
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    ...(options.textLayerMs === undefined ? {} : { textLayerMs: options.textLayerMs }),
    ...(options.parts ? { parts: options.parts } : {}),
    ...(options.partsLimits ? { partsLimits: options.partsLimits } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.pdfTitle ? { pdfTitle: options.pdfTitle } : {}),
  });
  const upload = async (
    name: string,
    bytes: Uint8Array,
    mediaType = 'application/octet-stream',
  ): Promise<UploadConvertJob> => {
    const job = {
      tenant,
      folder: '991825827.klarsprak.default',
      conversation: 'k1',
      upload: randomUUID(),
    };
    await blobs.put({ tenant, path: `${uploadFolder(job)}/${name}` }, bytes, mediaType);
    return job;
  };
  const deliver = (job: UploadConvertJob) =>
    work.handler({
      id: 'j1',
      queue: uploadConvertQueue.name,
      data: job,
      retryCount: 0,
      signal: options.signal ?? new AbortController().signal,
    });
  /** Puts the upload and runs the job on it; the reading is undefined when none was written. */
  const run = async (name: string, bytes: Uint8Array, mediaType?: string) => {
    const job = await upload(name, bytes, mediaType);
    const folder = uploadFolder(job);
    await deliver(job);
    const written = await blobs.get({ tenant, path: `${folder}/${uploadReadingName}` });
    return {
      reading: written
        ? uploadReading.parse(JSON.parse(new TextDecoder().decode(written.body)))
        : undefined,
      paths: (await blobs.list(tenant)).map((b) => b.path),
      folder,
    };
  };
  const convert = async (name: string, bytes: Uint8Array) => {
    const done = await run(name, bytes);
    if (!done.reading) throw new Error('no reading was written');
    return { ...done, reading: done.reading };
  };
  return { blobs, work, convert, run, upload, deliver };
};

/** The entries of a zip whose files are stored, not compressed, such as `docxBytes` makes. */
const zipEntries = (zip: Uint8Array) => {
  const view = Buffer.from(zip);
  const entries: { name: string; data: Uint8Array }[] = [];
  for (let at = 0; view.readUInt32LE(at) === 0x04034b50;) {
    const size = view.readUInt32LE(at + 18);
    const nameLength = view.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + view.readUInt16LE(at + 28);
    entries.push({
      name: view.toString('utf8', at + 30, at + 30 + nameLength),
      data: zip.slice(start, start + size),
    });
    at = start + size;
  }
  return entries;
};

const never: DocumentConverter = { convert: () => new Promise(() => {}) };

describe('upload.convert reads a file sent with a question', () => {
  it('an encrypted PDF is refused with document_encrypted', async () => {
    const { convert } = setup();
    const locked = await encryptedPdf(['Hemmelig'], {
      open: word(),
      owner: word(),
    });

    expect((await convert('brev.pdf', locked)).reading).toEqual({
      refused: 'document_encrypted',
    });
  });

  it('a PDF locked only against printing is read', async () => {
    const { convert } = setup();
    const printLocked = await encryptedPdf(['Fristen er 1. mars'], {
      owner: word(),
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

  it('a PDF with some scanned pages is answered and lists the skipped pages in skipped_documents', async () => {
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
    // Only the upload, its reading and how it was read, in the upload's own folder: nothing kept by the file's sha256.
    expect(paths.sort()).toEqual(
      [
        `${folder}/${uploadReadingName}`,
        `${folder}/${uploadTookName}`,
        `${folder}/brev.pdf`,
      ].sort(),
    );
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
  it("a job older than the question's wait is not read, so no question that gave up holds a slot", async () => {
    const asked: string[] = [];
    const docling: DocumentConverter = {
      convert: async () => {
        asked.push('docling');
        return { pages: ['x'], converter: { name: 'docling', version: '1', settings: {} } };
      },
    };
    const converter: DocumentConverter = {
      convert: async () => {
        asked.push('text layer');
        return { pages: ['x'], converter: { name: 'text-layer', version: '1', settings: {} } };
      },
    };
    const created = Date.parse('2026-12-01T10:00:00Z');
    const blobs = new InMemoryBlobStore(() => new Date(created));
    const { work } = setup({
      docling,
      converter,
      blobs,
      // The wait has passed by the worker's clock, whatever the real one says.
      now: () => created + 2 * 60 * 1000 + 1,
      pdfNeedsPassword: async () => {
        asked.push('password');
        return false;
      },
    });
    const job: UploadConvertJob = { tenant, folder: 's', upload: randomUUID() };
    await blobs.put(
      { tenant, path: `${uploadFolder(job)}/brev.pdf` },
      pdfWithBrokenPages(['x'], []),
      'application/pdf',
    );

    await work.handler({
      id: 'j1',
      queue: uploadConvertQueue.name,
      data: job,
      retryCount: 1,
      signal: new AbortController().signal,
    });

    expect(asked).toEqual([]);
    expect((await blobs.list(tenant)).map((b) => b.path)).toEqual([
      `${uploadFolder(job)}/brev.pdf`,
    ]);
  });

  it("gives Docling up and reads with the text layer when Docling would outlast the question's wait", async () => {
    let gaveUp = () => false;
    const { convert } = setup({
      docling: never,
      waitMs: 600,
      textLayerMs: 300,
      onDocling: (told) => (gaveUp = told),
    });
    const started = Date.now();

    const { reading } = await convert('brev.pdf', pdfWithBrokenPages(['Fristen'], []));

    // The Docling client is told, so it stops asking for a replica instead of submitting later.
    expect(gaveUp()).toBe(true);
    expect(reading).toEqual({
      pages: [{ page: 1, text: 'Fristen' }],
      skipped: { pages: [], images: 0 },
    });
    expect(Date.now() - started).toBeLessThan(600);
  });

  it('a job whose attempt is stopped writes no reading', async () => {
    const stop = new AbortController();
    const { run } = setup({ docling: never, signal: stop.signal });
    setTimeout(() => stop.abort(new Error('expired')), 50);

    expect((await run('brev.pdf', pdfWithBrokenPages(['Fristen'], []))).reading).toBeUndefined();
  });

  it('a conversation deleted while its upload is read keeps none of its text', async () => {
    const docling: DocumentConverter = {
      convert: async () => ({
        pages: ['Fristen'],
        converter: { name: 'docling', version: '1', settings: {} },
      }),
    };
    const pdf = pdfWithBrokenPages(['x'], []);

    const moments = await deleteAfterEachStep(async (watch) => {
      const blobs = new InMemoryBlobStore();
      const { upload, deliver } = setup({ docling: watch(docling), blobs: watch(blobs) });
      const job = await upload('brev.pdf', pdf);
      return {
        run: () => deliver(job),
        deleteTarget: async () => {
          for (const b of await blobs.list(tenant)) await blobs.delete(b);
        },
        check: async () => expect(await blobs.list(tenant)).toEqual([]),
      };
    });

    expect(moments).toContainEqual(expect.stringContaining('(convert)'));
  });

  it('a Word file is read, and its pictures are counted as skipped', async () => {
    const { convert } = setup();
    const plain = docxBytes(['Fristen er 1. mars.']);
    const withPictures = storeZip([
      ...zipEntries(plain),
      { name: 'word/media/image1.png', data: new Uint8Array([1]) },
      { name: 'word/media/image2.jpeg', data: new Uint8Array([2]) },
    ]);

    expect((await convert('brev.docx', plain)).reading).toEqual({
      pages: [{ text: 'Fristen er 1. mars.' }],
      skipped: { pages: [], images: 0 },
    });
    expect((await convert('brev.docx', withPictures)).reading).toEqual({
      pages: [{ text: 'Fristen er 1. mars.' }],
      skipped: { pages: [], images: 2 },
    });
  });
});

describe('the parts of a conversation file', () => {
  it("a conversation file's parts are kept beside it and deleted with the conversation", async () => {
    const output = new TextEncoder().encode('{"docling":"output"}');
    const docling: DocumentConverter = {
      extensions: ['.pdf'],
      convert: async () => ({
        pages: ['## Resultat', 'Driftsresultatet var 42 millioner.'],
        output,
        converter: { name: 'docling', version: '1', settings: {} },
      }),
    };
    const seen: Uint8Array[] = [];
    const units = [{ unit: 1, kind: 'page', parts: [] }];
    const { run, blobs } = setup({
      docling,
      parts: async (doclingOutput) => {
        seen.push(doclingOutput);
        return units as never;
      },
    });

    const { folder } = await run('arsrapport.pdf', pdfWithBrokenPages(['x'], []));

    expect(seen).toEqual([output]);
    const kept = await blobs.get({ tenant, path: `${folder}/${uploadPartsName}` });
    expect(JSON.parse(new TextDecoder().decode(kept?.body))).toEqual({
      derivation: 'docling-parts',
      version: 3,
      units,
    });
    // In the upload's folder, so the conversation's delete removes it with the file.
    expect(`${folder}/${uploadPartsName}`.startsWith(`${folder}/`)).toBe(true);
  });

  it('a conversation deleted while its upload is read keeps none of its parts', async () => {
    const blobs = new InMemoryBlobStore();
    const docling: DocumentConverter = {
      extensions: ['.pdf'],
      convert: async () => {
        for (const b of await blobs.list(tenant)) await blobs.delete(b);
        return {
          pages: ['Driftsresultatet var 42 millioner.'],
          output: new TextEncoder().encode('{"docling":"output"}'),
          converter: { name: 'docling', version: '1', settings: {} },
        };
      },
    };
    const { run } = setup({
      docling,
      blobs,
      parts: async () => [{ unit: 1, kind: 'page', parts: [] }] as never,
    });

    const { paths } = await run('arsrapport.pdf', pdfWithBrokenPages(['x'], []));

    expect(paths).toEqual([]);
  });

  it('a file read by the text layer keeps no parts', async () => {
    let asked = 0;
    const { run, blobs } = setup({
      parts: async () => {
        asked += 1;
        return [];
      },
    });
    const { folder } = await run('arsrapport.pdf', pdfWithBrokenPages(['Tekst'], []));

    expect(asked).toBe(0);
    expect(await blobs.get({ tenant, path: `${folder}/${uploadPartsName}` })).toBeUndefined();
  });
});

describe('how a file sent with a question was read (#1316)', () => {
  const doclingReads: DocumentConverter = {
    extensions: ['.pdf'],
    convert: async () => ({
      pages: ['Mål'],
      converter: { name: 'docling', version: '1', settings: {} },
    }),
  };
  const tookOf = async (blobs: BlobStore, folder: string) => {
    const found = await blobs.get({ tenant, path: `${folder}/${uploadTookName}` });
    return found ? uploadTook.parse(JSON.parse(new TextDecoder().decode(found.body))) : undefined;
  };

  it('the worker writes how a file was read to reading/took.json: by Docling or the text layer, its seconds and busy waits', async () => {
    const byDocling = setup({ docling: doclingReads, busyWaits: 2 });
    const { folder } = await byDocling.convert('rapport.pdf', pdfWithBrokenPages(['x'], []));
    const took = await tookOf(byDocling.blobs, folder);
    expect(took).toMatchObject({ by: 'docling', busyWaits: 2 });
    expect(took?.queuedMs).toBeGreaterThanOrEqual(0);
    expect(took?.readMs).toBeGreaterThanOrEqual(0);

    const failing: DocumentConverter = {
      convert: async () => {
        throw new Error('docling is down');
      },
    };
    const byText = setup({ docling: failing });
    const read = await byText.convert('brev.pdf', pdfWithBrokenPages(['Fristen'], []));
    expect(await tookOf(byText.blobs, read.folder)).toMatchObject({
      by: 'text-layer',
      busyWaits: 0,
    });

    const wordFile = setup();
    const docx = await wordFile.convert('notat.docx', docxBytes(['Avsnitt']));
    expect(await tookOf(wordFile.blobs, docx.folder)).toMatchObject({
      by: 'mammoth',
      busyWaits: 0,
    });
  });

  it('a Docling try given up for the text layer still records its busy waits', async () => {
    // No replica took the file before the text layer's turn, so Docling tells of no task.
    const { convert, blobs } = setup({
      docling: never,
      busyWaits: 3,
      waitMs: 600,
      textLayerMs: 300,
    });

    const { folder } = await convert('brev.pdf', pdfWithBrokenPages(['Fristen'], []));

    expect(await tookOf(blobs, folder)).toMatchObject({ by: 'text-layer', busyWaits: 3 });
  });

  it('the worker logs how a file was read with its upload read line, for the after-deploy check in Log Analytics', async () => {
    const lines: [string, Record<string, unknown> | undefined][] = [];
    const { convert } = setup({
      docling: doclingReads,
      busyWaits: 1,
      log: (msg, extra) => lines.push([msg, extra]),
    });

    await convert('rapport.pdf', pdfWithBrokenPages(['x'], []));

    const read = lines.find(([msg]) => msg === 'upload read')?.[1];
    expect(read).toMatchObject({ by: 'docling', busyWaits: 1 });
    expect(read?.queuedMs).toEqual(expect.any(Number));
    expect(read?.readMs).toEqual(expect.any(Number));
    expect(JSON.stringify(lines)).not.toContain('rapport.pdf');
  });

  it('the worker writes took.json before the reading, so the API finds both once the reading is there', async () => {
    const inner = new InMemoryBlobStore();
    const written: string[] = [];
    const blobs: BlobStore = {
      list: (...args) => inner.list(...args),
      get: (...args) => inner.get(...args),
      head: (...args) => inner.head(...args),
      delete: (...args) => inner.delete(...args),
      put: (...args) => {
        written.push(args[0].path.split('/').slice(-2).join('/'));
        return inner.put(...args);
      },
    } as BlobStore;
    const { convert } = setup({ docling: doclingReads, blobs });

    await convert('rapport.pdf', pdfWithBrokenPages(['x'], []));

    expect(written.indexOf(uploadTookName)).toBeGreaterThanOrEqual(0);
    expect(written.indexOf(uploadTookName)).toBeLessThan(written.indexOf(uploadReadingName));
  });

  it('a refused file writes no took.json', async () => {
    const { run, blobs } = setup();
    const { folder } = await run('notat.txt', new TextEncoder().encode('tekst'));
    expect(await tookOf(blobs, folder)).toBeUndefined();
  });

  it('the upload client asks a busy Docling again after 3 s', () => {
    const options = uploadDoclingOptions({
      url: 'http://docling.test:5001',
      key: async () => word(),
      gaveUp: () => false,
      log: () => undefined,
      busy: () => undefined,
    });
    expect(options.busyWaitMs).toBe(3_000);
    // The question's own limits stay: the server stops a task at 100 s, and the client polls every 3.
    expect(options.documentTimeoutSeconds).toBe(100);
    expect(options.pollIntervalMs).toBe(3_000);
  });

  it('the upload client tells each busy wait as it happens, before any task ends', () => {
    let busy = 0;
    const options = uploadDoclingOptions({
      url: 'http://docling.test:5001',
      key: async () => word(),
      gaveUp: () => false,
      log: () => undefined,
      busy: () => (busy += 1),
    });

    options.onBusyWait?.();
    options.onBusyWait?.();

    expect(busy).toBe(2);
  });

  it('dataset ingestion still waits 15 s on a busy Docling', () => {
    const options = ingestionDoclingOptions({
      url: 'http://docling.test:5001',
      key: async () => word(),
      log: () => undefined,
    });
    // The client's default, which the ingestion client keeps.
    expect(options.busyWaitMs ?? doclingBusyWaitMs).toBe(15_000);
  });
});

describe("an upload's own title (#1377)", () => {
  it("a PDF's own Title is kept beside its upload, for the intake to name the file by", async () => {
    const title = `Innspill ${word()}`;
    const { convert, blobs } = setup({ pdfTitle });

    const { folder } = await convert('svar.pdf', pdfWithBrokenPages(['x'], [], { title }));

    const kept = await blobs.get({ tenant, path: `${folder}/${uploadTitleName}` });
    expect(JSON.parse(new TextDecoder().decode(kept?.body))).toEqual({ title });
  });

  it('a PDF with no Title, or a Word file, keeps no title', async () => {
    const { convert } = setup({ pdfTitle });

    const { paths } = await convert('svar.pdf', pdfWithBrokenPages(['x'], []));
    // A reader that finds a title in any bytes: only the PDF check keeps it off a Word file.
    const anyTitle = setup({ pdfTitle: async () => 'Innspill' });
    const fromWord = await anyTitle.convert('svar.docx', docxBytes(['Fristen er 1. mars.']));

    expect(paths.some((p) => p.endsWith(uploadTitleName))).toBe(false);
    expect(fromWord.paths.some((p) => p.endsWith(uploadTitleName))).toBe(false);
  });

  it('a conversation deleted while its upload is read keeps no title', async () => {
    const blobs = new InMemoryBlobStore();
    const { run } = setup({
      blobs,
      pdfTitle: async () => {
        for (const b of await blobs.list(tenant)) await blobs.delete(b);
        return 'Innspill';
      },
    });

    const { paths } = await run('svar.pdf', pdfWithBrokenPages(['x'], [], { title: 'Innspill' }));

    expect(paths).toEqual([]);
  });

  it("a file's name and title are never logged", async () => {
    const lines: unknown[] = [];
    const name = `Kari_${word()}.pdf`;
    const title = `Klage fra ${word()}`;
    const { convert } = setup({ pdfTitle, log: (msg, extra) => lines.push([msg, extra]) });

    await convert(name, pdfWithBrokenPages(['x'], [], { title }));

    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify(lines)).not.toContain(name.slice(0, -4));
    expect(JSON.stringify(lines)).not.toContain(title);
  });
});

/** A Word file whose headings carry their outline level, as Word's heading styles give it. */
const wordWithHeadings = (blocks: ({ heading: number; text: string } | string)[]) =>
  docxBodyBytes(
    blocks
      .map((block) =>
        typeof block === 'string'
          ? `<w:p><w:r><w:t>${block}</w:t></w:r></w:p>`
          : `<w:p><w:pPr><w:outlineLvl w:val="${block.heading - 1}"/></w:pPr><w:r><w:t>${block.text}</w:t></w:r></w:p>`,
      )
      .join(''),
  );

const veileder = wordWithHeadings([
  { heading: 1, text: 'Ansvar' },
  'Den behandlingsansvarlige svarer for behandlingen.',
  { heading: 2, text: 'Behandling' },
  'Behandlingen skal ha et formål.',
  { heading: 1, text: 'Kontakt' },
  'Skriv til personvernombudet.',
]);

/** The parts `upload.convert` kept beside an upload, as the API reads them. */
const keptParts = async (blobs: BlobStore, folder: string) => {
  const kept = await blobs.get({ tenant, path: `${folder}/${uploadPartsName}` });
  return kept
    ? (JSON.parse(new TextDecoder().decode(kept.body)) as {
        derivation: string;
        version: number;
        units: ConversionUnit[];
      })
    : undefined;
};

describe('the parts of a Word file sent with a question (#1524)', () => {
  it('a Word file uploaded in a chat is cut by section from docx-parts', async () => {
    const { run, blobs } = setup();

    const { folder, reading } = await run('veileder.docx', veileder);

    const kept = await keptParts(blobs, folder);
    expect(kept?.derivation).toBe('docx-parts');
    // The cut the API gives a too-big conversation file from the kept parts.
    const pieces = documentPiecesOf(
      reading && 'pages' in reading ? reading.pages : [],
      kept ? { units: kept.units, label: 'veileder.docx' } : { label: 'veileder.docx' },
    );
    expect(pieces.map((p) => p.headingPath)).toEqual([
      ['Ansvar'],
      ['Ansvar', 'Behandling'],
      ['Kontakt'],
    ]);
    expect(pieces[1]?.text).toContain('Behandlingen skal ha et formål.');
    // A Word file's units are sections, not pages: no piece names a page.
    expect(pieces.map((p) => p.page)).toEqual([undefined, undefined, undefined]);
  });

  it("a chat file's kept parts name the derivation that made them", async () => {
    const { run, blobs } = setup();
    const { folder } = await run('veileder.docx', veileder);
    expect(await keptParts(blobs, folder)).toMatchObject({ derivation: 'docx-parts', version: 1 });
  });

  it('an upload whose parts fail is cut as before and logged by reason only', async () => {
    const logged: [string, Record<string, unknown> | undefined][] = [];
    const docling: DocumentConverter = {
      extensions: ['.pdf'],
      convert: async () => ({
        pages: ['Driftsresultatet var 42 millioner.'],
        output: new TextEncoder().encode('{"docling":"output"}'),
        converter: { name: 'docling', version: '1', settings: {} },
      }),
    };
    const { run, blobs } = setup({
      docling,
      parts: async () => {
        throw new SyntaxError('Unexpected token in "Kari Nordmann sitt budsjett"');
      },
      log: (msg, extra) => void logged.push([msg, extra]),
    });

    const { folder, reading } = await run('arsrapport.pdf', pdfWithBrokenPages(['x'], []));

    expect(reading).toMatchObject({
      pages: [{ page: 1, text: 'Driftsresultatet var 42 millioner.' }],
    });
    expect(await keptParts(blobs, folder)).toBeUndefined();
    expect(logged).toContainEqual([
      'an upload is cut without its parts',
      { tenant, reason: 'SyntaxError' },
    ]);
    expect(JSON.stringify(logged)).not.toContain('Kari Nordmann');
  });

  it('a Word upload past docxPartsMaxBytes is cut as before', async () => {
    const logged: [string, Record<string, unknown> | undefined][] = [];
    const { run, blobs } = setup({
      partsLimits: { docxMaxBytes: veileder.byteLength - 1 },
      log: (msg, extra) => void logged.push([msg, extra]),
    });

    const { folder, reading } = await run('veileder.docx', veileder);

    expect(reading && 'pages' in reading ? reading.pages.length : 0).toBe(1);
    expect(await keptParts(blobs, folder)).toBeUndefined();
    expect(logged).toContainEqual([
      'an upload is cut without its parts',
      { tenant, reason: 'too_large' },
    ]);
  });
});

/** A digdir.no page as www.digdir.no served it, with its form and verification tokens blanked (#1527). */
const rammeverk = new Uint8Array(
  readFileSync(
    new URL(
      '../../../packages/ingest/src/fixtures/digdir/rammeverk-digital-samhandling.html',
      import.meta.url,
    ),
  ),
);

describe('an HTML file sent with a question (#1527)', () => {
  const piecesOf = async (blobs: BlobStore, folder: string, reading: unknown) => {
    const kept = await keptParts(blobs, folder);
    const pages =
      reading && typeof reading === 'object' && 'pages' in reading
        ? (reading as { pages: { text: string }[] }).pages
        : [];
    return {
      kept,
      pieces: documentPiecesOf(
        pages,
        kept ? { units: kept.units, label: 'rammeverk.html' } : { label: 'rammeverk.html' },
      ),
    };
  };

  it('an HTML file uploaded in a chat is cut by section from html-parts', async () => {
    const { run, blobs } = setup();

    const { folder, reading } = await run('rammeverk.html', rammeverk, 'text/html');

    const { kept, pieces } = await piecesOf(blobs, folder, reading);
    expect(kept).toMatchObject({ derivation: 'html-parts', version: 1 });
    expect(pieces.map((p) => p.headingPath)).toContainEqual([
      'Rammeverk for digital samhandling',
      'Rammeverkets hoveddeler',
      'Kapabiltetskart for nasjonal arikitektur',
    ]);
    expect(pieces.map((p) => p.page)).not.toContain(1);
  });

  it("an HTML file's text leaves out its scripts, menus and cookie banner", async () => {
    const { run, blobs } = setup();

    const { folder, reading } = await run('rammeverk.html', rammeverk, 'text/html');

    const { pieces } = await piecesOf(blobs, folder, reading);
    const text = pieces.map((p) => p.text).join('\n');
    expect(text).toContain('Norge forpliktet seg til å implementere EIF');
    for (const left of [
      'Godta alle',
      'informasjonskapsler',
      'Temaoversikt',
      'Hopp til hovedinnhold',
      'function(',
    ])
      expect(text).not.toContain(left);
  });

  it('an HTML page past htmlPartsMaxBytes is cut as before', async () => {
    const logged: [string, Record<string, unknown> | undefined][] = [];
    const { run, blobs } = setup({
      partsLimits: { htmlMaxBytes: rammeverk.byteLength - 1 },
      log: (msg, extra) => void logged.push([msg, extra]),
    });

    const { folder, reading } = await run('rammeverk.html', rammeverk, 'text/html');

    expect(reading && 'pages' in reading ? reading.pages[0]?.text : '').toContain(
      'Rammeverkets hoveddeler',
    );
    expect(await keptParts(blobs, folder)).toBeUndefined();
    expect(logged).toContainEqual([
      'an upload is cut without its parts',
      { tenant, reason: 'too_large' },
    ]);
  });
});

describe('an HTML file is told by its type, not its bytes (#1527)', () => {
  const tookOf = async (blobs: BlobStore, folder: string) => {
    const found = await blobs.get({ tenant, path: `${folder}/${uploadTookName}` });
    return found ? uploadTook.parse(JSON.parse(new TextDecoder().decode(found.body))) : undefined;
  };

  it('a page kept as text/html is read as HTML even when %PDF- stands near its top', async () => {
    const { run } = setup();
    const page = new TextEncoder().encode(
      '<!DOCTYPE html><html><head><title>%PDF-1.7 forklart</title></head><body><h1>PDF</h1><p>Tekst om formatet.</p></body></html>',
    );

    const { reading } = await run('pdf.html', page, 'text/html');

    expect(reading && 'pages' in reading ? reading.pages[0]?.text : reading).toContain(
      'Tekst om formatet.',
    );
  });

  it('the run steps name the HTML reader, not the Word reader', async () => {
    const { run, blobs } = setup();

    const { folder, reading } = await run('rammeverk.html', rammeverk, 'text/html');

    expect(await tookOf(blobs, folder)).toMatchObject({ by: 'html', busyWaits: 0 });
    expect(reading && 'skipped' in reading ? reading.skipped : reading).toEqual({
      pages: [],
      images: 0,
    });
  });
});
