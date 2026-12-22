import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryBlobStore } from '@genai/port-blob';
import { afterEach, describe, expect, it } from 'vitest';
import { metadataHash, type ListedDocument, type Listing } from './document-records.js';
import { documentId } from './ids.js';
import { toIndexDocument } from './index-writer.js';
import {
  isJsonlUpload,
  isTableUpload,
  jsonlLineMaxBytes,
  jsonlRows,
  jsonlSample,
} from './jsonl.js';
import { missingColumns } from './parquet.js';
import { SourceRefused } from './source-refused.js';
import {
  knowledgeListingOf,
  knowledgeSourceRefusal,
  parquetListingMaxBytes,
  parquetRecordMaxBytes,
  pipelineSpec,
  sourceOf,
  sourceProblem,
  uploadPrefix,
} from './pipeline-sources.js';

const signal = new AbortController().signal;
const scope = { tenant: '991825827', dataset: '991825827/docs', owner: '991825827' };
const prefix = uploadPrefix(scope.dataset, scope.tenant);
const encode = (text: string) => new TextEncoder().encode(text);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const scratch = async () => {
  const root = await mkdtemp(join(tmpdir(), 'jsonl-test-'));
  roots.push(root);
  return root;
};

const collect = async <T>(rows: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const row of rows) out.push(row);
  return out;
};

const all = async (listing: Listing) => collect<ListedDocument>(listing.documents());

/** How many documents a listing gave before it failed, and its error. */
const givenBefore = async (listing: Listing) => {
  let count = 0;
  const documents = listing.documents()[Symbol.asyncIterator]();
  try {
    while (!(await documents.next()).done) count += 1;
  } catch (error) {
    return { count, error: error as Error };
  }
  return { count, error: undefined };
};

/** A body of many lines, made only as it is read, so a test never holds it whole. */
const streamed = (lines: (i: number) => string, count: number) => {
  let i = 0;
  return () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          if (i >= count) return controller.close();
          controller.enqueue(new TextEncoder().encode(lines(i)));
          i += 1;
        },
      }),
    );
};

const line = (row: Record<string, unknown>) => `${JSON.stringify(row)}\n`;

// Rows shaped as ki.norge.no's ki-tiltak.jsonl publishes them.
const tiltak = [
  {
    id: 't1',
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t1',
    navn: 'Chatbot for byggesøknader',
    virksomhet: ['Oslo kommune'],
    fagomrade: ['Plan, bygg og eiendom'],
    beskrivelse: 'Svarer på spørsmål om byggesøknader.',
    fase: 'I drift',
    kiType: ['Generativ KI'],
    opprettet: '2025-10-02',
  },
  {
    id: 't2',
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t2',
    navn: 'Sortering av post',
    virksomhet: ['Skatteetaten', 'NAV'],
    fagomrade: ['Skatt'],
    beskrivelse: 'Fordeler innkommende post.',
    fase: 'Pilot',
    kiType: ['Maskinlæring'],
    opprettet: '2024-03-14',
  },
];
const file = tiltak.map(line).join('');

const mapping = {
  fields: {
    id: 'id',
    title: 'navn',
    text: ['beskrivelse'],
    url: 'url',
    date: 'opprettet',
    year: 'opprettet',
    metadata: ['virksomhet', 'fagomrade', 'fase', { column: 'kiType', as: 'ki_type' }],
  },
};

const spec = (source: Record<string, unknown>) => pipelineSpec.parse({ name: 'KI-tiltak', source });

const uploaded = async (name: string, body: string | Uint8Array) => {
  const blobs = new InMemoryBlobStore();
  await blobs.put(
    { tenant: scope.tenant, path: `${prefix}${name}` },
    typeof body === 'string' ? encode(body) : body,
    'application/jsonl',
  );
  return blobs;
};

const uploadListing = async (body: string | Uint8Array, extra: Record<string, unknown> = {}) =>
  knowledgeListingOf(
    spec({ kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' }, mapping, ...extra }),
    { uploads: await uploaded('ki-tiltak.jsonl', body) },
    scope,
    signal,
  );

/** A fake network: every host resolves to a public address unless `resolve` says otherwise. */
const web = (
  body: string | (() => Response),
  resolve: () => Promise<string[]> = async () => ['93.184.216.34'],
) => {
  const fetched: string[] = [];
  return {
    fetched,
    web: {
      resolve,
      fetch: (async (url: string | URL | Request) => {
        fetched.push(String(url));
        return typeof body === 'function' ? body() : new Response(body);
      }) as typeof fetch,
    },
  };
};

const chunks = (...parts: (string | Uint8Array)[]) =>
  parts.map((p) => (typeof p === 'string' ? encode(p) : p));

describe('reading JSONL line by line', () => {
  it('reads one row per line, also when a line and a multi-byte letter are split across chunks', async () => {
    const bytes = encode(file);
    const cut = file.indexOf('ø') + 1;
    const rows = await collect(
      jsonlRows([bytes.slice(0, 10), bytes.slice(10, cut), bytes.slice(cut)]),
    );

    expect(rows).toEqual(tiltak);
  });

  it('skips blank lines, carriage returns, a byte order mark and a last line with no newline', async () => {
    const rows = await collect(jsonlRows(chunks('\uFEFF{"id":"a"}\r\n\n  \n{"id":"b"}')));

    expect(rows).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  it('refuses a malformed line by its number, without quoting the line', async () => {
    const rows = jsonlRows(chunks('{"id":"a"}\n{"id": "secret@example.no",\n{"id":"c"}\n'));

    const error = await collect(rows).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('JSONL line 2 is not valid JSON');
    expect(JSON.stringify(error)).not.toContain('secret');
  });

  it('refuses a line that is JSON but not an object, by its number', async () => {
    for (const value of ['[1,2]', '"text"', '42', 'null'])
      await expect(collect(jsonlRows(chunks(`{"id":"a"}\n${value}\n`)))).rejects.toThrow(
        'JSONL line 2 is not a JSON object',
      );
  });

  it('refuses a line that is not UTF-8, by its number', async () => {
    await expect(
      collect(jsonlRows(chunks('{"id":"a"}\n', new Uint8Array([0x7b, 0xff, 0x7d, 0x0a])))),
    ).rejects.toThrow('JSONL line 2 is not valid UTF-8');
  });

  it('refuses a line longer than the line cap before it holds the rest of it', async () => {
    let served = 0;
    const endless = (function* () {
      yield encode('{"id":"a"}\n{"text":"');
      for (;;) {
        served += 1;
        yield new Uint8Array(1024).fill(0x78);
      }
    })();

    await expect(collect(jsonlRows(endless, 64 * 1024))).rejects.toThrow(
      'JSONL line 2 is longer than 65536 bytes',
    );
    expect(served).toBeLessThan(70);
  });

  it('caps a line at 8 MiB by default', () => {
    expect(jsonlLineMaxBytes).toBe(8 * 1024 * 1024);
  });
});

describe('a JSONL source in a pipeline', () => {
  it('takes exactly one of url and upload, both or neither refused', () => {
    expect(
      spec({ kind: 'jsonl', url: 'https://ki.norge.no/data/ki-tiltak.jsonl', mapping }),
    ).toBeTruthy();
    expect(spec({ kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' }, mapping })).toBeTruthy();
    for (const source of [
      { kind: 'jsonl', mapping },
      {
        kind: 'jsonl',
        url: 'https://ki.norge.no/data/ki-tiltak.jsonl',
        upload: { name: 'ki-tiltak.jsonl' },
        mapping,
      },
    ])
      expect(pipelineSpec.safeParse({ name: 'x', source }).success).toBe(false);
  });

  it('refuses a plain http URL, a non-.jsonl upload name and an upload name with a folder', () => {
    for (const where of [
      { url: 'http://ki.norge.no/data/ki-tiltak.jsonl' },
      { upload: { name: 'ki-tiltak.parquet' } },
      { upload: { name: '../other/ki-tiltak.jsonl' } },
    ])
      expect(
        pipelineSpec.safeParse({ name: 'x', source: { kind: 'jsonl', ...where, mapping } }).success,
      ).toBe(false);
  });

  it('takes no lookups, which join Parquet files', () => {
    const parsed = pipelineSpec.safeParse({
      name: 'x',
      source: {
        kind: 'jsonl',
        upload: { name: 'ki-tiltak.jsonl' },
        mapping: {
          ...mapping,
          lookups: [{ url: 'https://example.no/l.parquet', key: 'k', on: 'id', fields: ['f'] }],
        },
      },
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message)).toContain('a JSONL source takes no lookups');
  });

  it('can fill a dataset on the knowledge database', () => {
    expect(knowledgeSourceRefusal('jsonl')).toBeUndefined();
  });

  it('cannot read an upload on a platform without uploads', () => {
    expect(
      sourceProblem(spec({ kind: 'jsonl', upload: { name: 'ki-tiltak.jsonl' }, mapping }), {}),
    ).toBe('uploads are turned off on this platform');
    expect(
      sourceProblem(
        spec({ kind: 'jsonl', url: 'https://ki.norge.no/data/ki-tiltak.jsonl', mapping }),
        {},
      ),
    ).toBeUndefined();
  });
});

describe('a JSONL listing on the knowledge database', () => {
  it('makes one document per line, with keys mapped to fields and metadata, stored as type jsonl', async () => {
    const listing = await uploadListing(file);
    const docs = await all(listing);

    expect(listing.deletes).toBe('listed');
    expect(listing.complete()).toBe(true);
    expect(docs.map((d) => d.id)).toEqual([
      documentId('upload://991825827/docs/ki-tiltak.jsonl#t1'),
      documentId('upload://991825827/docs/ki-tiltak.jsonl#t2'),
    ]);
    const loaded = await listing.load(docs[1]?.record ?? {});
    expect(loaded.url).toBe('https://ki.norge.no/ki-tiltak?tiltak=t2');
    expect(loaded.texts.join('')).toContain('Fordeler innkommende post.');
    const stored = loaded.stored([]);
    expect(stored).toMatchObject({
      title: 'Sortering av post',
      type: 'jsonl',
      source_id: 't2',
      virksomhet: ['Skatteetaten', 'NAV'],
      fagomrade: ['Skatt'],
      fase: 'Pilot',
      ki_type: ['Maskinlæring'],
      lastmod: '2024-03-14',
      year: 2024,
    });
    // A list stays a list, so a filter on one agency matches exactly.
    expect(toIndexDocument(loaded.docNum, stored, [], []).fields.virksomhet).toEqual([
      'Skatteetaten',
      'NAV',
    ]);
  });

  it('keeps only the lines its filter conditions match', async () => {
    const docs = await all(
      await uploadListing(file, {
        mapping: { ...mapping, filter: [{ column: 'fase', op: 'eq', value: 'Pilot' }] },
      }),
    );

    expect(docs.map((d) => d.record.sourceId)).toEqual(['t2']);
  });

  it('hashes the whole mapped line, so only a changed line is indexed again', async () => {
    const hashes = async (body: string) =>
      (await all(await uploadListing(body))).map((d) => metadataHash(d.metadata));
    const before = await hashes(file);
    const changed = await hashes(
      [tiltak[0], { ...tiltak[1], fase: 'I drift' }].map((r) => line(r ?? {})).join(''),
    );

    expect(changed[0]).toBe(before[0]);
    expect(changed[1]).not.toBe(before[1]);
  });

  it('fails the listing on a malformed line, so the run deletes nothing', async () => {
    const listing = await uploadListing(`${file}{"id":"t3",\n`);

    await expect(all(listing)).rejects.toThrow('JSONL line 3 is not valid JSON');
    expect(listing.complete()).toBe(false);
  });

  it('fails the listing when a mapped key is in no line of the file, naming the key', async () => {
    const listing = await uploadListing(file, {
      mapping: { ...mapping, fields: { ...mapping.fields, metadata: ['fase', 'sektor'] } },
    });

    await expect(all(listing)).rejects.toThrow('the JSONL file has no key sektor');
    expect(listing.complete()).toBe(false);
  });

  it('reads no more than maxRows lines', async () => {
    const docs = await all(await uploadListing(file, { mapping: { ...mapping, maxRows: 1 } }));

    expect(docs).toHaveLength(1);
  });

  it('keeps a line over the record limit without its text, skipped as too_large', async () => {
    const big = { ...tiltak[0], id: 'big', beskrivelse: 'x'.repeat(parquetRecordMaxBytes) };
    const listing = await uploadListing(`${file}${line(big)}`);
    const docs = await all(listing);

    expect(docs[2]?.record).toMatchObject({ skip: 'too_large', markdown: '' });
    expect((await listing.load(docs[2]?.record ?? {})).skip).toBe('too_large');
  });

  it('fails a listing whose records hold more than the listing limit', async () => {
    const body = 'x'.repeat(parquetRecordMaxBytes - 500);
    const count = Math.ceil(parquetListingMaxBytes / parquetRecordMaxBytes) + 1;
    const net = web(
      streamed(
        (i) => line({ id: `r${i}`, navn: `Rad ${i}`, beskrivelse: body, opprettet: '2025-01-01' }),
        count,
      ),
    );
    const listing = await knowledgeListingOf(
      spec({
        kind: 'jsonl',
        url: 'https://ki.norge.no/data/stor.jsonl',
        mapping: { fields: { id: 'id', title: 'navn', text: ['beskrivelse'] } },
      }),
      { web: net.web, jsonl: { workingDirectory: await scratch() } },
      scope,
      signal,
    );

    await expect(all(listing)).rejects.toThrow(
      `the JSONL listing holds more than ${parquetListingMaxBytes} bytes of records`,
    );
    expect(listing.complete()).toBe(false);
  });

  it('gives no document before a mapped key in no line fails the run, so none is written', async () => {
    const many = Array.from({ length: 60 }, (_, i) => line({ ...tiltak[0], id: `t${i}` })).join('');
    const listing = await uploadListing(many, {
      mapping: { ...mapping, fields: { ...mapping.fields, metadata: ['fase', 'sektor'] } },
    });

    const { count, error } = await givenBefore(listing);
    expect(error?.message).toBe('the JSONL file has no key sektor');
    expect(count).toBe(0);
  });

  it('gives no document before a bad line late in the file fails the run, so none is written', async () => {
    const many = Array.from({ length: 59 }, (_, i) => line({ ...tiltak[0], id: `t${i}` })).join('');
    const listing = await uploadListing(`${many}{"id":\n`);

    const { count, error } = await givenBefore(listing);
    expect(error?.message).toBe('JSONL line 60 is not valid JSON');
    expect(count).toBe(0);
  });

  it('fails a run on a bad line, a missing key or a missing or too large upload as a refusal', async () => {
    const bad = await givenBefore(await uploadListing(`${file}{"id":\n`));
    const missing = await givenBefore(
      await uploadListing(file, {
        mapping: { ...mapping, fields: { ...mapping.fields, metadata: ['sektor'] } },
      }),
    );
    const gone = await givenBefore(
      await knowledgeListingOf(
        spec({ kind: 'jsonl', upload: { name: 'borte.jsonl' }, mapping }),
        { uploads: new InMemoryBlobStore() },
        scope,
        signal,
      ),
    );

    const large = await givenBefore(
      await knowledgeListingOf(
        spec({ kind: 'jsonl', upload: { name: 'stor.jsonl' }, mapping, maxBytes: 1024 }),
        { uploads: await uploaded('stor.jsonl', file.repeat(20)) },
        scope,
        signal,
      ),
    );

    for (const { error } of [bad, missing, gone, large])
      expect(error).toBeInstanceOf(SourceRefused);
    // A refusal is shown and logged, so it names no file a person chose.
    expect(gone.error?.message).toBe('the uploaded JSONL file is not in the dataset');
    expect(large.error?.message).toBe('the uploaded JSONL file is larger than 1024 bytes');
  });

  it('gives no value for a mapped key named like an Object method that a line lacks', async () => {
    const body = line({ ...tiltak[0], constructor: 'Ja' }) + line({ ...tiltak[1] });
    const docs = await all(
      await uploadListing(body, {
        mapping: {
          ...mapping,
          fields: { ...mapping.fields, metadata: ['constructor'] },
          filter: [{ column: 'constructor', op: 'not_null' }],
        },
      }),
    );

    expect(docs.map((d) => d.record.sourceId)).toEqual(['t1']);
    const unfiltered = await all(
      await uploadListing(body, {
        mapping: { ...mapping, fields: { ...mapping.fields, metadata: ['constructor'] } },
      }),
    );
    const fields = unfiltered[1]?.record.fields as Record<string, unknown>;
    expect(Object.hasOwn(fields, 'constructor')).toBe(false);
  });
});

describe('a JSONL file uploaded to the dataset', () => {
  it("reads only the pipeline's own dataset's upload, never another dataset's", async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant: scope.tenant, path: `${uploadPrefix('991825827/other', scope.tenant)}a.jsonl` },
      encode(file),
      'application/jsonl',
    );
    const listing = await knowledgeListingOf(
      spec({ kind: 'jsonl', upload: { name: 'a.jsonl' }, mapping }),
      { uploads: blobs },
      scope,
      signal,
    );

    await expect(all(listing)).rejects.toThrow('the uploaded JSONL file is not in the dataset');
  });

  it('is a table for a jsonl pipeline, which an upload listing leaves out', async () => {
    const blobs = await uploaded('ki-tiltak.jsonl', file);
    await blobs.put(
      { tenant: scope.tenant, path: `${prefix}veileder.md` },
      encode('# Veileder\n\nInnhold.'),
      'text/markdown',
    );
    const listing = await knowledgeListingOf(
      spec({ kind: 'upload' }),
      { uploads: blobs },
      scope,
      signal,
    );

    expect((await all(listing)).map((d) => d.metadata.path)).toEqual(['veileder.md']);
    expect(isJsonlUpload('Tiltak.JSONL')).toBe(true);
    expect(isTableUpload('a.jsonl') && isTableUpload('a.parquet')).toBe(true);
    expect(isTableUpload('a.json')).toBe(false);
  });
});

describe('a JSONL file read from an https URL', () => {
  const url = 'https://ki.norge.no/data/ki-tiltak.jsonl';
  const urlSpec = (extra: Record<string, unknown> = {}) =>
    spec({ kind: 'jsonl', url, mapping, ...extra });

  it('downloads through the egress guard to a private scratch file it removes after the run', async () => {
    const root = await scratch();
    const net = web(file);
    const listing = await knowledgeListingOf(
      urlSpec(),
      { web: net.web, jsonl: { workingDirectory: root } },
      scope,
      signal,
    );
    const docs = await all(listing);

    expect(docs.map((d) => d.record.sourceId)).toEqual(['t1', 't2']);
    expect(docs[0]?.record.origin).toBe(url);
    expect(net.fetched).toEqual([url]);
    expect(await readdir(root)).toEqual([]);
  });

  it('removes its scratch file when a line fails too', async () => {
    const root = await scratch();
    const listing = await knowledgeListingOf(
      urlSpec(),
      { web: web(`${file}[]\n`).web, jsonl: { workingDirectory: root } },
      scope,
      signal,
    );

    await expect(all(listing)).rejects.toThrow('JSONL line 3 is not a JSON object');
    expect(await readdir(root)).toEqual([]);
  });

  it('removes its scratch file when the run is aborted', async () => {
    const root = await scratch();
    const run = new AbortController();
    const listing = await knowledgeListingOf(
      urlSpec(),
      { web: web(file).web, jsonl: { workingDirectory: root } },
      scope,
      run.signal,
    );
    const documents = listing.documents()[Symbol.asyncIterator]();
    await documents.next();
    run.abort();

    await expect(documents.next()).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  it('names no scratch path when its scratch file cannot be made', async () => {
    const root = await scratch();
    const notADirectory = join(root, 'fil');
    await writeFile(notADirectory, 'x');
    const listing = await knowledgeListingOf(
      urlSpec(),
      { web: web(file).web, jsonl: { workingDirectory: notADirectory } },
      scope,
      signal,
    );

    const { error } = await givenBefore(listing);
    expect(error?.message).toMatch(/^the JSONL scratch file could not be made \([A-Z]+\)$/);
    expect(error?.message).not.toContain(root);
  });

  it('refuses a host that resolves to a private address before any request, naming no URL', async () => {
    const net = web(file, async () => ['10.0.0.5']);
    const listing = await knowledgeListingOf(urlSpec(), { web: net.web }, scope, signal);

    const error = await all(listing).catch((e: unknown) => e as Error);
    expect(net.fetched).toEqual([]);
    expect((error as Error).message).toBe('the JSONL file could not be fetched (private_address)');
    expect((error as Error).message).not.toContain('ki.norge.no');
  });

  it('names the HTTP status of a refused download, but not its URL', async () => {
    const net = web(() => new Response('<!DOCTYPE html>', { status: 404 }));
    const listing = await knowledgeListingOf(urlSpec(), { web: net.web }, scope, signal);

    const { error } = await givenBefore(listing);
    expect(error?.message).toMatch(/^the JSONL file could not be fetched \(http_404\)$/);
    expect(error).toBeInstanceOf(SourceRefused);
  });

  it('fails a 5xx, 429 or 408 download as a plain failure, not a refusal, since it may pass', async () => {
    for (const status of [503, 429, 408]) {
      const net = web(() => new Response('busy', { status }));
      const listing = await knowledgeListingOf(urlSpec(), { web: net.web }, scope, signal);

      const { error } = await givenBefore(listing);
      expect(error?.message).toBe(`the JSONL file could not be fetched (http_${status})`);
      expect(error).not.toBeInstanceOf(SourceRefused);
    }
  });

  it('refuses a file over its byte cap, naming the cap but not the URL', async () => {
    const root = await scratch();
    const listing = await knowledgeListingOf(
      urlSpec({ maxBytes: 1024 }),
      { web: web(file.repeat(20)).web, jsonl: { workingDirectory: root } },
      scope,
      signal,
    );

    const { error } = await givenBefore(listing);
    expect(error?.message).toMatch(/^the JSONL file is larger than 1024 bytes$/);
    expect(error).toBeInstanceOf(SourceRefused);
    expect(await readdir(root)).toEqual([]);
  });

  it('caps the file at the platform ceiling, below a larger maxBytes in the pipeline', async () => {
    const listing = await knowledgeListingOf(
      urlSpec({ maxBytes: 1024 * 1024 }),
      {
        web: web(file.repeat(20)).web,
        jsonl: { maxBytes: 2048, workingDirectory: await scratch() },
      },
      scope,
      signal,
    );

    await expect(all(listing)).rejects.toThrow('the JSONL file is larger than 2048 bytes');
  });

  it('runs through the legacy source as well', async () => {
    const source = await sourceOf(urlSpec(), { web: web(file).web }, scope, signal);

    expect(source.kind).toBe('jsonl');
    expect((await collect(source.documents())).map((d) => d.name)).toEqual([
      `${url}#t1`,
      `${url}#t2`,
    ]);
  });
});

describe('inspecting a JSONL file before the mapping is saved', () => {
  it('gives the keys and first rows of the first valid objects, with the refused lines by number', async () => {
    const body = `{"id":"a","navn":"A"}\nnot json\n[1]\n{"id":"b","fase":"Pilot"}\n{"id":"c"}\n`;
    const sample = await jsonlSample(
      { upload: { name: 'a.jsonl' }, maxBytes: 1024 * 1024 },
      { uploads: { ...scope, prefix, blobs: await uploaded('a.jsonl', body) } },
      2,
    );

    expect(sample.keys).toEqual(['id', 'navn', 'fase']);
    expect(sample.rows).toEqual([
      { id: 'a', navn: 'A' },
      { id: 'b', fase: 'Pilot' },
    ]);
    expect(sample.refused).toEqual([
      { line: 2, reason: 'not valid JSON' },
      { line: 3, reason: 'not a JSON object' },
    ]);
  });

  it('gives every key of the lines it reads, also one only a later line has', async () => {
    const body = `${Array.from({ length: 5 }, (_, i) => line({ id: `t${i}` })).join('')}${line({ id: 't5', url: 'https://ki.norge.no' })}`;
    const sample = await jsonlSample(
      { upload: { name: 'a.jsonl' }, maxBytes: 1024 * 1024 },
      { uploads: { ...scope, prefix, blobs: await uploaded('a.jsonl', body) } },
    );

    expect(sample.rows).toHaveLength(5);
    expect(sample.keys).toEqual(['id', 'url']);
  });

  it('reads the URL through the egress guard', async () => {
    const net = web(file, async () => ['127.0.0.1']);

    await expect(
      jsonlSample(
        { url: 'https://ki.norge.no/data/ki-tiltak.jsonl', maxBytes: 1024 },
        { web: net.web },
      ),
    ).rejects.toThrow('the JSONL file could not be fetched (private_address)');
    expect(net.fetched).toEqual([]);
  });

  it('stops reading after its first 1000 lines, so a large file is not read to the end', async () => {
    let pulls = 0;
    const net = web(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulls += 1;
              controller.enqueue(encode(file));
              if (pulls > 10_000) controller.close();
            },
          }),
        ),
    );
    const sample = await jsonlSample(
      { url: 'https://ki.norge.no/data/ki-tiltak.jsonl', maxBytes: 1024 * 1024 * 1024 },
      { web: net.web },
      3,
    );

    expect(sample.rows).toHaveLength(3);
    // Each pull gives two lines; line 1001 shows that the file goes on.
    expect(pulls).toBeLessThanOrEqual(502);
    expect(sample.sampled).toBe(true);
  });

  it('says a file of exactly 1000 lines was read whole, and one line more was not', async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => line({ id: `t${i}` })).join('');
    const read = async (body: string) =>
      jsonlSample(
        { upload: { name: 'a.jsonl' }, maxBytes: 1024 * 1024 },
        { uploads: { ...scope, prefix, blobs: await uploaded('a.jsonl', body) } },
      );

    expect((await read(rows(1000))).sampled).toBe(false);
    const longer = await read(`${rows(1000)}${line({ id: 'late', sen: 'ja' })}`);
    expect(longer.sampled).toBe(true);
    expect(longer.keys).toEqual(['id']);
  });

  it('refuses a download that fails on the network as a read that failed, naming no URL', async () => {
    const net = web(() => {
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND ki.norge.no');
    });

    const error = await jsonlSample(
      { url: 'https://ki.norge.no/data/ki-tiltak.jsonl', maxBytes: 1024 },
      { web: net.web },
    ).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(SourceRefused);
    expect((error as Error).message).toBe('the JSONL file could not be fetched (network)');
  });

  it('gives the keys a mapping can be checked against, naming a key the file lacks', async () => {
    const sample = await jsonlSample(
      { upload: { name: 'a.jsonl' }, maxBytes: 1024 * 1024 },
      { uploads: { ...scope, prefix, blobs: await uploaded('a.jsonl', file) } },
    );

    const source = spec({
      kind: 'jsonl',
      upload: { name: 'a.jsonl' },
      mapping: { fields: { id: 'id', title: 'navn', text: ['tekst'] } },
    }).source;
    if (source.kind !== 'jsonl') throw new Error('expected a JSONL source');

    expect(missingColumns(source.mapping, sample.keys)).toEqual(['tekst']);
  });
});
