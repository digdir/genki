import { createHash, randomBytes } from 'node:crypto';
import {
  doclingParts,
  fetchKudosFile,
  readDoclingOutput,
  type KudosFile,
  type PdfLayout,
} from '@genai/ingest';
import {
  knowledgeRederiveQueue,
  knowledgeServerQueues,
  sendRederive,
  type Job,
  type QueueWork,
} from '@genai/jobs';
import { InMemoryNativeOutputContainer, nativeOutputStore } from '@genai/port-blob';
import {
  doclingPagesDerivation,
  doclingPartsDerivation,
  doclingPartsHeadersDerivation,
  doclingPartsLevelledDerivation,
  textLayerDerivation,
  textLayerPartsDerivation,
  type Derivation,
  type StoredConversions,
} from '@genai/port-knowledge';
import {
  datasetFilesUnder,
  knowledgeConversionsOf,
  migrateKnowledgeServer,
  openKnowledgePools,
  rederiveReport,
  setUpKnowledgeServer,
} from '@genai/providers-pgvector';
import { installJobQueue, PgBossJobQueue } from '@genai/providers-pgboss';
import { createPool } from '@genai/providers-postgres';
import { stopPostgres } from '@genai/providers-postgres/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rederiveWork, type RederiveDeps } from './conversion-rederive.js';

const encoder = new TextEncoder();
const window = '01:00-06:00';
// 03:00 and 13:00 in Oslo; the window ends at 05:00 UTC.
const inside = new Date('2026-12-02T02:00:00Z');
const outside = new Date('2026-12-02T12:00:00Z');
const nextStart = new Date('2026-12-03T00:00:00Z');

/** The seeded Docling conversion's own version and settings, which no worker runs. */
const seeded = { converter: 'docling', version: '2.123.1', settings: { ocr: false, seeded: true } };

let container: StartedPostgreSqlContainer;
let admin: ReturnType<typeof createPool>;
let pools: ReturnType<typeof openKnowledgePools>;
let conversions: StoredConversions;
let queue: PgBossJobQueue;

const owner = () => pools.pools.owner as ReturnType<typeof createPool>;
const writer = () => pools.pools.writer as ReturnType<typeof createPool>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:0.8.2-pg17').start();
  admin = createPool({ connectionString: container.getConnectionUri() });
  for (const login of ['knowledge_api', 'knowledge_worker'])
    await admin.query(`create role ${login} login password 'login-pw'`);
  await setUpKnowledgeServer(admin, {
    apiLogin: 'knowledge_api',
    workerLogin: 'knowledge_worker',
    platformId: '7f3c0d4e-1b2a-4c5d-8e9f-0a1b2c3d4e5f',
  });
  pools = openKnowledgePools(
    {
      host: container.getHost(),
      port: container.getPort(),
      database: container.getDatabase(),
      user: 'knowledge_worker',
      password: 'login-pw',
    },
    'worker',
  );
  await migrateKnowledgeServer(owner());
  await installJobQueue(owner(), knowledgeServerQueues(60_000), {
    worker: 'genai_knowledge_writer',
  });
  queue = await PgBossJobQueue.start(writer(), { works: false });
  conversions = knowledgeConversionsOf(writer());
}, 240_000);

afterAll(async () => {
  await queue?.stop();
  await pools?.close();
  await admin?.end();
  await stopPostgres(container);
});

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** PDF bytes, unique per call, whose sha256 starts with `prefix` when given. */
const pdfStarting = (prefix = '') => {
  for (;;) {
    const bytes = encoder.encode(`%PDF-1.4\n% ${randomBytes(12).toString('hex')}\n%%EOF\n`);
    if (sha(bytes).startsWith(prefix)) return bytes;
  }
};

const doclingJson = (texts: string[], labels: string[] = []) => ({
  schema_name: 'DoclingDocument',
  version: '1.10.0',
  body: { self_ref: '#/body', children: texts.map((_, i) => ({ $ref: `#/texts/${i}` })) },
  texts: texts.map((text, i) => ({
    self_ref: `#/texts/${i}`,
    parent: { $ref: '#/body' },
    children: [],
    content_layer: 'body',
    label: labels[i] ?? 'text',
    prov: [
      {
        page_no: i + 1,
        bbox: { l: 50, t: 500, r: 300, b: 488, coord_origin: 'BOTTOMLEFT' },
        charspan: [0, text.length],
      },
    ],
    orig: text,
    text,
  })),
  groups: [],
  tables: [],
  pictures: [],
  key_value_items: [],
  form_items: [],
  pages: Object.fromEntries(
    texts.map((_, i) => [String(i + 1), { page_no: i + 1, size: { width: 600, height: 800 } }]),
  ),
});

let datasets = 0;

interface KudosEntry {
  bytes: Uint8Array;
  sha256: string;
  file: KudosFile;
}

/** A Kudos-like dataset on the knowledge server, its files in Blob and on a fake KUDOS. */
const scenario = (
  options: {
    now?: () => Date;
    layout?: RederiveDeps['pdfLayout'];
    queue?: RederiveDeps['queue'];
  } = {},
) => {
  datasets += 1;
  const dataset = `digdir/kudos-${datasets}`;
  const blob = nativeOutputStore(new InMemoryNativeOutputContainer());
  const served = new Map<string, Uint8Array>();
  const fetched: string[] = [];
  const laid: Uint8Array[] = [];
  const logs: { msg: string; fields: Record<string, unknown> }[] = [];
  const resent: { startAfter: Date; priority?: number; key?: string }[] = [];
  let documents = 0;

  /** A document listing one file; its bytes served at its url, unless `served` says otherwise. */
  const file = async (
    bytes: Uint8Array,
    extra: Partial<KudosFile> & { served?: Uint8Array | null; noMimetype?: boolean } = {},
  ): Promise<KudosEntry> => {
    documents += 1;
    const sha256 = sha(bytes);
    const { served: serve, noMimetype, ...rest } = extra;
    const url =
      rest.url ??
      `https://kudos.example/files/${documents}.pdf?token=${randomBytes(6).toString('hex')}`;
    const entry: KudosFile = {
      uuid: `uuid-${documents}`,
      sha256,
      size: bytes.length,
      mimetype: 'application/pdf',
      ...rest,
      url,
    };
    if (noMimetype) delete entry.mimetype;
    if (serve !== null) served.set(url, serve ?? bytes);
    const id = `doc-${documents}`;
    await owner().query(
      `insert into src_documents (dataset, id, owners, record, metadata_hash, change)
       values ($1, $2, '{kudos}', $3, 'h', 1)`,
      [dataset, id, JSON.stringify({ id, title: 'Rapport', files: [entry] })],
    );
    await owner().query(
      `insert into src_files (dataset, document, file, sha256, change) values ($1, $2, $3, $4, 1)`,
      [dataset, id, entry.uuid, sha256],
    );
    return { bytes, sha256, file: entry };
  };

  /** Docling's seeded pages with output in Blob, and its parts version 1 from that output. */
  const seededDocling = async (entry: KudosEntry, texts = ['Tildeling', 'Innholdet.']) => {
    const output = encoder.encode(
      JSON.stringify(doclingJson(texts, ['section_header', ...texts.slice(1).map(() => 'text')])),
    );
    const { path } = await blob.put({ sha256: entry.sha256, ...seeded }, output, texts.length);
    await conversions.store(
      {
        sha256: entry.sha256,
        ...seeded,
        derivation: doclingPagesDerivation,
        pages: texts,
        outputPath: path,
      },
      async () => null,
    );
    await conversions.store(
      {
        sha256: entry.sha256,
        ...seeded,
        derivation: doclingPartsDerivation,
        pages: [],
        units: doclingParts(readDoclingOutput(output)).units,
        outputPath: path,
      },
      async () => null,
    );
  };

  /** Docling's refusal of the file, and the text layer's pages of it. */
  const refusedByDocling = async (entry: KudosEntry, pages = ['Side en.', 'Side to.']) => {
    await conversions.store(
      {
        sha256: entry.sha256,
        ...seeded,
        derivation: doclingPagesDerivation,
        pages: [],
        failure: 'conversion_failed',
      },
      async () => null,
    );
    await conversions.store(
      {
        sha256: entry.sha256,
        converter: 'text-layer',
        version: '1',
        settings: {},
        derivation: textLayerDerivation,
        pages,
      },
      async () => null,
    );
  };

  const deps: RederiveDeps = {
    conversions,
    outputs: blob,
    files: (d, prefix) => datasetFilesUnder(writer(), d, prefix),
    fetch: async (entry, signal) =>
      (
        await fetchKudosFile(entry, async (url) => {
          signal.throwIfAborted();
          fetched.push(url);
          const bytes = served.get(url);
          if (!bytes) throw Object.assign(new Error('not found'), { status: 404 });
          return bytes;
        })
      ).bytes,
    pdfLayout:
      options.layout ??
      (async (bytes) => {
        laid.push(bytes);
        return { outline: [], runs: [] } satisfies PdfLayout;
      }),
    sendIndex: async () => null,
    queue: options.queue ?? {
      sendAgain: async (_queue, _job, opts) => {
        resent.push(opts);
      },
    },
    heavy: { window: () => window, now: options.now ?? (() => inside) },
    log: (msg, fields) => logs.push({ msg, fields }),
  };
  const work = rederiveWork(deps) as QueueWork;

  const run = (prefix: string, signal = new AbortController().signal) =>
    work.handler({
      id: crypto.randomUUID(),
      queue: knowledgeRederiveQueue.name,
      data: { tenant: 'platform', dataset, prefix },
      retryCount: 0,
      signal,
    } as Job);

  return {
    dataset,
    blob,
    file,
    seededDocling,
    refusedByDocling,
    work,
    run,
    fetched,
    laid,
    logs,
    resent,
  };
};

const find = (sha256: string, converter: string, derivation: Derivation) =>
  conversions.find(sha256, [{ converter, derivation, kept: true }]);

const rows = async (sha256: string) =>
  (
    await owner().query<{
      id: string;
      converter: string;
      version: string;
      settings: Record<string, unknown>;
      derivation: string;
      derivation_version: number;
      failure: string | null;
    }>(
      `select id, converter, version, settings, derivation, derivation_version, failure
         from src_conversions where sha256 = $1 order by derivation, derivation_version`,
      [sha256],
    )
  ).rows;

const batchEnd = (logs: { msg: string; fields: Record<string, unknown> }[]) =>
  logs.find((l) => l.msg === 'a re-derive batch ended')?.fields;

describe('re-deriving Kudos files (issue 1184)', () => {
  it("a re-derive job stores docling-parts 3 from Docling's output in Blob and the fetched PDF without calling Docling", async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    // The deps hold no Docling: the parts come from Blob and the layout of the fetched bytes.
    expect(s.fetched).toEqual([entry.file.url]);
    expect(s.laid.map((b) => sha(b))).toEqual([entry.sha256]);
    const parts = await find(entry.sha256, 'docling', doclingPartsHeadersDerivation);
    expect(parts?.units?.flatMap((u) => u.parts.map((p) => p.text))).toEqual([
      'Tildeling',
      'Innholdet.',
    ]);
  }, 60_000);

  it('a re-derive job stores only docling-parts 3, not version 2 beside it', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    const parts = (await rows(entry.sha256)).filter((r) => r.derivation === 'docling-parts');
    expect(parts.map((r) => r.derivation_version)).toEqual([1, 3]);
    expect(await find(entry.sha256, 'docling', doclingPartsLevelledDerivation)).toBeUndefined();
  }, 60_000);

  it("a re-derive job stores version 3 under the seeded conversion's version and settings, not the worker's", async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    const v3 = (await rows(entry.sha256)).find(
      (r) => r.derivation === 'docling-parts' && r.derivation_version === 3,
    );
    expect(v3).toMatchObject({
      converter: 'docling',
      version: seeded.version,
      settings: seeded.settings,
    });
  }, 60_000);

  it('a fetched PDF whose sha256 does not match is refused and the file keeps the parts it has', async () => {
    const s = scenario();
    const bytes = pdfStarting();
    const entry = await s.file(bytes, { served: pdfStarting() });
    await s.seededDocling(entry);
    // The size is the same, so only the sha256 tells them apart.

    await s.run(entry.sha256.slice(0, 2));

    expect(s.laid).toEqual([]);
    expect(await find(entry.sha256, 'docling', doclingPartsHeadersDerivation)).toBeUndefined();
    expect(await find(entry.sha256, 'docling', doclingPartsDerivation)).toBeDefined();
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:sha256': 1 });
  }, 60_000);

  it('a file that already has docling-parts 3 is skipped with no fetch', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);
    await s.run(entry.sha256.slice(0, 2));
    s.fetched.length = 0;

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(batchEnd(s.logs.slice(1))).toMatchObject({ already: 1 });
  }, 60_000);

  it('a re-derive run stopped halfway and started again does only the files that are left', async () => {
    const prefix = 'ab';
    const s = scenario();
    const entries = [await s.file(pdfStarting(prefix)), await s.file(pdfStarting(prefix))].sort(
      (a, b) => a.sha256.localeCompare(b.sha256),
    );
    for (const entry of entries) await s.seededDocling(entry);
    const stop = new AbortController();
    const layout = s.laid;
    // The first file's layout is read, then the job is stopped.
    const pushed = layout.push.bind(layout);
    layout.push = (...items) => {
      stop.abort();
      return pushed(...items);
    };

    await expect(s.run(prefix, stop.signal)).rejects.toThrow();
    layout.push = pushed;
    const first = entries[0] as KudosEntry;
    const second = entries[1] as KudosEntry;
    expect(await find(first.sha256, 'docling', doclingPartsHeadersDerivation)).toBeDefined();
    expect(await find(second.sha256, 'docling', doclingPartsHeadersDerivation)).toBeUndefined();
    s.fetched.length = 0;

    await s.run(prefix);

    expect(s.fetched).toEqual([second.file.url]);
    expect(await find(second.sha256, 'docling', doclingPartsHeadersDerivation)).toBeDefined();
  }, 60_000);

  it('a re-derive job taken outside the night window is sent again for the next one', async () => {
    const s = scenario({ now: () => outside, queue });
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);
    const prefix = entry.sha256.slice(0, 2);
    const key = `${s.dataset}:${prefix}`;
    expect(await sendRederive(queue, s.dataset, new Date(), [prefix])).toBe(1);

    // Taken from the real queue, so the job is sent again as pg-boss holds it: active, by its key.
    let done: () => void = () => undefined;
    const worked = new Promise<void>((resolve) => (done = resolve));
    const off = await queue.work(knowledgeRederiveQueue, async (job) => {
      await s.work.handler(job);
      done();
    });
    await worked;
    await off();

    expect(s.fetched).toEqual([]);
    const { rows: jobs } = await owner().query<{
      state: string;
      start_after: Date;
      priority: number;
    }>(
      `select state, start_after, priority from pgboss.job
        where name = 'knowledge.rederive' and singleton_key = $1 order by created_on`,
      [key],
    );
    expect(jobs).toEqual([
      { state: 'completed', start_after: expect.any(Date) as Date, priority: 0 },
      { state: 'created', start_after: nextStart, priority: 0 },
    ]);
  }, 60_000);

  it("a re-derive batch that reaches the window's end stops after its file and is sent again for the next window", async () => {
    const prefix = 'cd';
    let now = inside;
    const s = scenario({
      now: () => now,
      layout: async () => {
        // The window ends while the first file is worked.
        now = new Date('2026-12-02T05:00:00Z');
        return { outline: [], runs: [] };
      },
    });
    const entries = [await s.file(pdfStarting(prefix)), await s.file(pdfStarting(prefix))].sort(
      (a, b) => a.sha256.localeCompare(b.sha256),
    );
    for (const entry of entries) await s.seededDocling(entry);

    await s.run(prefix);

    expect(s.fetched).toEqual([(entries[0] as KudosEntry).file.url]);
    expect(
      await find((entries[0] as KudosEntry).sha256, 'docling', doclingPartsHeadersDerivation),
    ).toBeDefined();
    expect(s.resent.map((r) => r.startAfter)).toEqual([nextStart]);
  }, 60_000);

  it('a file Docling refused gets text-layer-parts 1 from its stored text layer pages without a fetch', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await conversions.store(
      {
        sha256: entry.sha256,
        ...seeded,
        derivation: doclingPagesDerivation,
        pages: [],
        failure: 'conversion_failed',
      },
      async () => null,
    );
    await conversions.store(
      {
        sha256: entry.sha256,
        converter: 'text-layer',
        version: '1',
        settings: {},
        derivation: textLayerDerivation,
        pages: ['Side en.', 'Side to.'],
      },
      async () => null,
    );

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    const parts = await find(entry.sha256, 'text-layer', textLayerPartsDerivation);
    expect(parts?.units?.map((u) => u.parts.map((p) => p.text))).toEqual([
      ['Side en.'],
      ['Side to.'],
    ]);
  }, 60_000);

  it('a file Docling has not read gets no text-layer parts and is counted apart, left for Docling', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await conversions.store(
      {
        sha256: entry.sha256,
        converter: 'text-layer',
        version: '1',
        settings: {},
        derivation: textLayerDerivation,
        pages: ['Side en.'],
      },
      async () => null,
    );

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(await find(entry.sha256, 'text-layer', textLayerPartsDerivation)).toBeUndefined();
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:no-docling': 1 });
  }, 60_000);

  it('a file whose KUDOS record names a mimetype other than PDF gets no parts, is counted and is not fetched', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting(), {
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(await find(entry.sha256, 'docling', doclingPartsHeadersDerivation)).toBeUndefined();
    expect(batchEnd(s.logs)).toMatchObject({ notPdf: 1 });
  }, 60_000);

  it('a PDF whose layout cannot be read keeps its parts and is counted', async () => {
    const s = scenario({
      layout: async () => {
        throw new TypeError('broken outline');
      },
    });
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(await find(entry.sha256, 'docling', doclingPartsHeadersDerivation)).toBeUndefined();
    expect(await find(entry.sha256, 'docling', doclingPartsDerivation)).toBeDefined();
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:layout': 1 });
  }, 60_000);

  it('a failed file is never stored as a docling-parts 3 row', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);
    // Docling's output in Blob is not a DoclingDocument, as a damaged export would be.
    await s.blob.put(
      { sha256: entry.sha256, ...seeded },
      encoder.encode(JSON.stringify({ schema_name: 'Other' })),
      2,
    );

    await s.run(entry.sha256.slice(0, 2));

    expect(
      (await rows(entry.sha256)).filter(
        (r) => r.derivation === 'docling-parts' && r.derivation_version === 3,
      ),
    ).toEqual([]);
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:derive': 1 });
  }, 60_000);

  it("a re-derive batch logs its counts by reason, by sha256 only, never the url's query", async () => {
    const prefix = 'ef';
    const s = scenario();
    const done = await s.file(pdfStarting(prefix));
    const gone = await s.file(pdfStarting(prefix), { served: null });
    for (const entry of [done, gone]) await s.seededDocling(entry);

    await s.run(prefix);

    expect(batchEnd(s.logs)).toMatchObject({ doclingParts3: 1, 'failed:unreachable': 1 });
    expect(s.logs.find((l) => l.msg === 'a re-derive kept a file as it was')?.fields).toEqual({
      prefix,
      sha256: gone.sha256,
      reason: 'unreachable',
    });
    const written = JSON.stringify(s.logs);
    for (const entry of [done, gone]) {
      expect(written).not.toContain(new URL(entry.file.url as string).search.slice(1));
      expect(written).not.toContain('kudos.example');
    }
  }, 60_000);

  it('storing docling-parts 3 leaves version 1 and the chunks that name it unchanged', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);
    // Chunks name a conversion by its number: version 1's must stay, with the same units.
    const before = await find(entry.sha256, 'docling', doclingPartsDerivation);

    await s.run(entry.sha256.slice(0, 2));

    const after = await find(entry.sha256, 'docling', doclingPartsDerivation);
    expect(after?.id).toBe(before?.id);
    expect(after?.units).toEqual(before?.units);
    const v3 = await find(entry.sha256, 'docling', doclingPartsHeadersDerivation);
    expect(v3?.id).not.toBe(before?.id);
  }, 60_000);

  it('the layout is read on a worker without Docling configured', async () => {
    // The job's deps have no Docling converter at all: only the layout reader.
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(s.laid).toHaveLength(1);
    expect(await find(entry.sha256, 'docling', doclingPartsHeadersDerivation)).toBeDefined();
  }, 60_000);

  it('a re-derive batch whose job is still queued or running is not sent again', async () => {
    const dataset = `digdir/kudos-send-${randomBytes(4).toString('hex')}`;
    const now = new Date();

    expect(await sendRederive(queue, dataset, now, ['00'])).toBe(1);
    // The batch is taken and still running when the command is run again.
    let taken: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (taken = resolve));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const off = await queue.work(knowledgeRederiveQueue, async (job) => {
      if (job.data.dataset !== dataset) return;
      taken();
      await held;
    });
    await running;
    const { rows } = await owner().query<{ state: string }>(
      `select state from pgboss.job where name = 'knowledge.rederive' and singleton_key = $1`,
      [`${dataset}:00`],
    );
    expect(rows.map((r) => r.state)).toEqual(['active']);
    const later = new Date(now.getTime() + 3_600_000);
    expect(await sendRederive(queue, dataset, later, ['01'])).toBe(1);

    // The running batch and the queued one are not sent again; only the new prefix is.
    expect(await sendRederive(queue, dataset, later, ['00', '01', '02'])).toBe(1);
    release();
    await off();
  }, 60_000);

  it('a file Docling refused that already has text-layer parts is not fetched again, also when its record names no media type', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting(), {
      noMimetype: true,
      url: `https://kudos.example/files/${randomBytes(4).toString('hex')}`,
    });
    await s.refusedByDocling(entry);
    await s.run(entry.sha256.slice(0, 2));
    s.fetched.length = 0;

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(batchEnd(s.logs.slice(1))).toMatchObject({ textLayerParts: 1 });
  }, 60_000);

  it('a file Docling refused whose record says neither a media type nor a .pdf path is fetched to tell, and one that is not a PDF is counted unreachable with no parts', async () => {
    const s = scenario();
    const word = encoder.encode(
      `PK\u0003\u0004word/document.xml ${randomBytes(8).toString('hex')}`,
    );
    const entry = await s.file(word, {
      noMimetype: true,
      url: `https://kudos.example/files/${randomBytes(4).toString('hex')}`,
    });
    await s.refusedByDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([entry.file.url]);
    expect(await find(entry.sha256, 'text-layer', textLayerPartsDerivation)).toBeUndefined();
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:unreachable': 1 });
  }, 60_000);

  it('a file Docling refused whose record names no media type but a .pdf path gets text-layer-parts 1 without a fetch', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting(), { noMimetype: true });
    await s.refusedByDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(await find(entry.sha256, 'text-layer', textLayerPartsDerivation)).toBeDefined();
  }, 60_000);

  it('a PDF whose record names a media type that says nothing, such as application/octet-stream, is fetched and gets docling-parts 3', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting(), { mimetype: 'application/octet-stream' });
    await s.seededDocling(entry);

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([entry.file.url]);
    expect(await find(entry.sha256, 'docling', doclingPartsHeadersDerivation)).toBeDefined();
    expect(batchEnd(s.logs)).toMatchObject({ doclingParts3: 1 });
  }, 60_000);

  it('a file whose docling-parts 3 is a refusal is counted as failed, as the report counts it, with no fetch', async () => {
    const s = scenario();
    const entry = await s.file(pdfStarting());
    await s.seededDocling(entry);
    await conversions.store(
      {
        sha256: entry.sha256,
        ...seeded,
        derivation: doclingPartsHeadersDerivation,
        pages: [],
        failure: 'conversion_failed',
      },
      async () => null,
    );

    await s.run(entry.sha256.slice(0, 2));

    expect(s.fetched).toEqual([]);
    expect(batchEnd(s.logs)).toMatchObject({ 'failed:derive': 1 });
    expect(await rederiveReport(writer(), s.dataset)).toMatchObject({ doclingParts3: 0, left: 1 });
  }, 60_000);

  it('the re-derive report counts docling-parts 3, text-layer parts, not PDF and left against every file the records name', async () => {
    const s = scenario();
    const withV3 = await s.file(pdfStarting());
    await s.seededDocling(withV3);
    await s.run(withV3.sha256.slice(0, 2));
    await s.file(pdfStarting(), { mimetype: 'application/msword' });
    const refused = await s.file(pdfStarting());
    await conversions.store(
      {
        sha256: refused.sha256,
        converter: 'text-layer',
        version: '1',
        settings: {},
        derivation: textLayerPartsDerivation,
        pages: [],
        units: [],
      },
      async () => null,
    );
    const onlyV1 = await s.file(pdfStarting());
    await s.seededDocling(onlyV1);
    // A media type that says nothing is no sign the file is not a PDF, as the job reads it.
    await s.file(pdfStarting(), { mimetype: 'application/octet-stream' });

    expect(await rederiveReport(writer(), s.dataset)).toEqual({
      files: 5,
      doclingParts3: 1,
      textLayerParts: 1,
      notPdf: 1,
      left: 2,
      doclingParts2: 0,
      doclingParts1: 1,
      doclingOutputOnly: 0,
      doclingRefused: 0,
      textLayerOnly: 0,
      nothing: 3,
    });
  }, 60_000);
});
