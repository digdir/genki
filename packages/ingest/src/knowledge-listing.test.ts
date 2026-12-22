import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryBlobStore } from '@genai/port-blob';
import { describe, expect, it } from 'vitest';
import { onePage } from './converter.js';
import { documentId } from './ids.js';
import { toIndexDocument } from './index-writer.js';
import { metadataHash, PageGone, type ListedDocument, type Listing } from './document-records.js';
import { parquetSource } from './parquet.js';
import { HostBlocked, hostBlockRefusals, hostPacer, type HostTurnOptions } from './host-pacer.js';
import {
  knowledgeListingOf,
  knowledgeSourceRefusal,
  parquetListingMaxBytes,
  parquetRecordMaxBytes,
  pipelineSpec,
  sourceOf,
  unansweredPagesInARow,
  type IngestSourceOptions,
  type PipelineSpec,
  uploadPrefix,
} from './pipeline-sources.js';

const signal = new AbortController().signal;
const unpaced = () => hostPacer({ intervalMs: 0, readRobots: async () => undefined });
const scope = { tenant: '991825827', dataset: '991825827/docs', owner: '991825827' };

const spec = (source: Record<string, unknown>) => pipelineSpec.parse({ name: 'Docs', source });

const first = (docs: (ListedDocument | undefined)[]) => {
  const [doc] = docs;
  if (!doc) throw new Error('nothing was listed');
  return doc;
};

const all = async (listing: Listing) => {
  const out: ListedDocument[] = [];
  for await (const doc of listing.documents()) out.push(doc);
  return out;
};

const site = (pages: Record<string, string>, fetched: string[]) => ({
  resolve: async () => ['93.184.216.34'],
  fetch: (async (url: string | URL | Request) => {
    fetched.push(String(url));
    const body = pages[String(url)];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  }) as typeof fetch,
});

const sitemap = (entries: { loc: string; lastmod?: string }[]) =>
  `<urlset>${entries
    .map(
      (e) => `<url><loc>${e.loc}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`,
    )
    .join('')}</urlset>`;

describe('knowledge listings', () => {
  it('a website page whose lastmod has not moved is not fetched', async () => {
    const fetched: string[] = [];
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/a.md', lastmod: '2026-10-30' },
        { loc: 'https://www.example.no/b.md' },
      ]),
      'https://www.example.no/a.md': '# A\n\nSide a.',
      'https://www.example.no/b.md': '# B\n\nSide b.',
    };
    const listing = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      { hosts: unpaced(), web: site(pages, fetched) },
      scope,
      signal,
    );
    const docs = await all(listing);
    expect(listing.deletes).toBe('crawled');
    expect(listing.complete()).toBe(true);
    expect(fetched).toEqual(['https://www.example.no/sitemap.xml', 'https://www.example.no/b.md']);
    expect(docs.map((d) => d.files)).toEqual([
      [],
      [{ name: 'https://www.example.no/b.md', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }],
    ]);
    expect(docs[0]?.metadata).toEqual({
      loc: 'https://www.example.no/a.md',
      lastmod: '2026-10-30',
    });
    const loaded = await listing.load(first(docs).record);
    expect(loaded.texts.join('')).toContain('Side a.');
  });

  it('a Markdown page on the knowledge database keeps its frontmatter title, product and language', async () => {
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/docs/kom_i_gang.md', lastmod: '2026-10-30' },
      ]),
      'https://www.example.no/docs/kom_i_gang.md':
        '---\ntitle: Kom i gang\nproduct: Maskinporten\nlang: nb\n---\n\nTekst.\n',
    };
    const listing = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      { hosts: unpaced(), web: site(pages, []) },
      scope,
      signal,
    );
    const loaded = await listing.load(first(await all(listing)).record);

    const indexed = toIndexDocument(loaded.docNum, loaded.stored([]), [], []);

    expect(indexed.title).toBe('Kom i gang');
    expect(indexed.fields).toMatchObject({ product: 'Maskinporten', language: 'nb' });
  });

  it('a page that answers 404 when its index job loads it is gone', async () => {
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/borte.md', lastmod: '2026-10-30' },
      ]),
    };
    const listing = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      { hosts: unpaced(), web: site(pages, []) },
      scope,
      signal,
    );
    const [doc] = await all(listing);
    await expect(listing.load(first([doc]).record)).rejects.toBeInstanceOf(PageGone);
  });

  it("the worker's fetches go through the fetch guard, and a source that needs a tenant secret is refused", async () => {
    const fetched: string[] = [];
    const internal = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://intern.example.no/sitemap.xml' }),
      { hosts: unpaced(), web: { ...site({}, fetched), resolve: async () => ['10.0.0.5'] } },
      scope,
      signal,
    );
    await expect(all(internal)).rejects.toThrow();
    expect(internal.complete()).toBe(false);
    expect(fetched).toEqual([]);
    await expect(
      knowledgeListingOf(
        { ...spec({ kind: 'upload' }), source: { kind: 'database' } } as unknown as PipelineSpec,
        {},
        scope,
        signal,
      ),
    ).rejects.toThrow(
      'a source of kind database cannot fill a dataset on the knowledge database yet',
    );
  });

  it('a Kudos listing that starts after its first page is incomplete', async () => {
    const pages: string[] = [];
    const kudos = {
      sleep: async () => undefined,
      fetch: (async (url: string | URL | Request) => {
        const page = Number(new URL(String(url)).searchParams.get('page') ?? '1');
        pages.push(String(page));
        return new Response(
          JSON.stringify({
            data: [{ id: page, uuid: `u-${page}`, type: 'Årsrapport', title: `Rapport ${page}` }],
            meta: { current_page: page, last_page: 4, total: 4 },
          }),
        );
      }) as typeof fetch,
    };
    const converter = { convert: async () => onePage('tekst') };
    const fromThree = await knowledgeListingOf(
      spec({ kind: 'kudos', types: ['Årsrapport'], startingPage: 3 }),
      { kudos, converter },
      scope,
      signal,
    );
    expect(await all(fromThree)).toHaveLength(2);
    expect(fromThree.complete()).toBe(false);
    const whole = await knowledgeListingOf(
      spec({ kind: 'kudos', types: ['Årsrapport'] }),
      { kudos, converter },
      scope,
      signal,
    );
    expect(await all(whole)).toHaveLength(4);
    expect(whole.complete()).toBe(true);
  });

  it('an upload listing leaves an uploaded Parquet file out', async () => {
    const blobs = new InMemoryBlobStore();
    const prefix = uploadPrefix(scope.dataset, scope.tenant);
    await blobs.put(
      { tenant: scope.tenant, path: `${prefix}veileder.md` },
      new TextEncoder().encode('# Veileder\n\nInnhold.'),
      'text/markdown',
    );
    await blobs.put(
      { tenant: scope.tenant, path: `${prefix}innspill.parquet` },
      new TextEncoder().encode('PAR1'),
      'application/vnd.apache.parquet',
    );
    const listing = await knowledgeListingOf(
      spec({ kind: 'upload' }),
      { uploads: blobs },
      scope,
      signal,
    );
    expect((await all(listing)).map((d) => d.metadata.path)).toEqual(['veileder.md']);
  });

  it('refuses to load an upload outside its dataset, with the reason outside_dataset', async () => {
    const listing = await knowledgeListingOf(
      spec({ kind: 'upload' }),
      { uploads: new InMemoryBlobStore() },
      scope,
      signal,
    );
    // The load throws before it awaits anything, as an index job's fetch step catches it.
    await expect(
      (async () => listing.load({ tenant: 'another', path: 'uploads/other/veileder.md' }))(),
    ).rejects.toMatchObject({ reason: 'outside_dataset' });
  });

  it('a folder listing hashes each file and loads one document from its record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'listing-'));
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs', 'a.md'), '# A\n\nInnhold a.');
    const listing = await knowledgeListingOf(
      spec({ kind: 'folder', path: 'docs' }),
      { folderRoot: root },
      scope,
      signal,
    );
    const docs = await all(listing);
    expect(listing.deletes).toBe('listed');
    expect(listing.complete()).toBe(true);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.files).toEqual([
      { name: 'a.md', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect((await listing.load(first(docs).record)).texts.join('')).toContain('Innhold a.');
  });

  it("a folder document's id is folder: with its owner and a hash of its path from the folder root", async () => {
    const root = await mkdtemp(join(tmpdir(), 'listing-'));
    await mkdir(join(root, 'docs', 'adr'), { recursive: true });
    await writeFile(join(root, 'docs', 'adr', '0042.md'), '# ADR\n\nInnhold.');
    const platform = await knowledgeListingOf(
      spec({ kind: 'folder', path: '.' }),
      { folderRoot: root },
      { tenant: '991825827', dataset: 'digdir/genki-docs', owner: 'platform' },
      signal,
    );
    const [doc] = await all(platform);
    expect(doc?.id).toBe(`folder:platform/${documentId('docs/adr/0042.md')}`);
    const loaded = await platform.load(first([doc]).record);
    expect(loaded.key).toBe(doc?.id);
    expect(loaded.docNum).toBe(doc?.id);

    const tenant = await knowledgeListingOf(
      spec({ kind: 'folder', path: 'docs' }),
      { folderRoot: root },
      scope,
      signal,
    );
    expect((await all(tenant)).map((d) => d.id)).toEqual([
      `folder:991825827/${documentId('docs/adr/0042.md')}`,
    ]);
  });

  it("a folder document's id names no path", async () => {
    const root = await mkdtemp(join(tmpdir(), 'listing-'));
    await mkdir(join(root, 'handbok'));
    await writeFile(join(root, 'handbok', 'permisjon-ola-nordmann.md'), '# Permisjon\n\nInnhold.');
    const [doc] = await all(
      await knowledgeListingOf(
        spec({ kind: 'folder', path: 'handbok' }),
        { folderRoot: root },
        scope,
        signal,
      ),
    );
    expect(doc?.id).toMatch(/^folder:991825827\/[0-9a-f]+$/);
    expect(doc?.id).not.toContain('ola');
  });

  it('two folder pipelines over one file give it the same id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'listing-'));
    await mkdir(join(root, 'docs', 'adr'), { recursive: true });
    await writeFile(join(root, 'docs', 'adr', '0042.md'), '# ADR\n\nInnhold.');
    const idsOf = async (path: string) =>
      (
        await all(
          await knowledgeListingOf(
            spec({ kind: 'folder', path }),
            { folderRoot: root },
            scope,
            signal,
          ),
        )
      ).map((d) => d.id);
    expect(await idsOf('.')).toEqual(await idsOf('docs/adr'));
  });

  it('a folder document keeps its id when the folder root moves', async () => {
    const ids = async () => {
      const root = await mkdtemp(join(tmpdir(), 'listing-'));
      await mkdir(join(root, 'docs'));
      await writeFile(join(root, 'docs', 'a.md'), '# A\n\nInnhold a.');
      const listing = await knowledgeListingOf(
        spec({ kind: 'folder', path: 'docs' }),
        { folderRoot: root },
        scope,
        signal,
      );
      const doc = first(await all(listing));
      const loaded = await listing.load(doc.record);
      const { id, doc_num, path } = loaded.stored?.([]) ?? {};
      return { id: doc.id, docNum: loaded.docNum, stored: { id, doc_num, path } };
    };
    const [laptop, test] = [await ids(), await ids()];
    expect(laptop.id).toBe(test.id);
    expect(laptop.docNum).toBe(test.docNum);
    expect(laptop.stored).toEqual(test.stored);
  });

  it('an upload listing gives the blob store hash without reading the file', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant: scope.tenant, path: 'datasets/docs/uploads/notat.md' },
      new TextEncoder().encode('# Notat\n\nOpplastet.'),
      'text/markdown',
    );
    const reads: string[] = [];
    const uploads: IngestSourceOptions['uploads'] = {
      list: (tenant, prefix) => blobs.list(tenant, prefix),
      get: async (info) => {
        reads.push(info.path);
        return blobs.get(info);
      },
    };
    const listing = await knowledgeListingOf(spec({ kind: 'upload' }), { uploads }, scope, signal);
    const docs = await all(listing);
    expect(listing.deletes).toBe('explicit');
    expect(reads).toEqual([]);
    expect(docs[0]?.files).toEqual([{ name: 'notat.md', sha256: expect.any(String) }]);
    expect((await listing.load(first(docs).record)).texts.join('')).toContain('Opplastet.');
  });

  it("a change to a source's meta list reads its unchanged files again, and a source without meta lists as before", async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant: scope.tenant, path: 'datasets/docs/uploads/AI-Act-32024R1689.xhtml' },
      new TextEncoder().encode('<html><head><meta name="eli" content="x"/></head></html>'),
      'application/xhtml+xml',
    );
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/a.html', lastmod: '2026-10-30' },
      ]),
    };
    const hashes = async (source: Record<string, unknown>) => {
      const listing = await knowledgeListingOf(
        spec(source),
        { uploads: blobs, hosts: unpaced(), web: site(pages, []) },
        scope,
        signal,
      );
      return (await all(listing)).map((d) => metadataHash(d.metadata));
    };
    for (const kind of [
      { kind: 'upload' },
      { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
    ]) {
      const none = await hashes(kind);
      const celex = await hashes({ ...kind, meta: ['celex'] });
      const both = await hashes({ ...kind, meta: ['celex', 'eli'] });
      expect(celex, kind.kind).not.toEqual(none);
      expect(both, kind.kind).not.toEqual(celex);
      expect(await hashes({ ...kind, meta: ['celex'] }), kind.kind).toEqual(celex);
    }
    // A source without meta keeps the metadata it listed before meta existed, so nothing is read again.
    const upload = await knowledgeListingOf(
      spec({ kind: 'upload' }),
      { uploads: blobs },
      scope,
      signal,
    );
    expect(first(await all(upload)).metadata).toEqual({
      path: 'AI-Act-32024R1689.xhtml',
      contentType: 'application/xhtml+xml',
    });
  });

  it('a new labels or select list reads every page again', async () => {
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/a.html', lastmod: '2026-10-30' },
      ]),
    };
    const hashes = async (source: Record<string, unknown>) => {
      const listing = await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml', ...source }),
        { hosts: unpaced(), web: site(pages, []) },
        scope,
        signal,
      );
      return (await all(listing)).map((d) => metadataHash(d.metadata));
    };
    const none = await hashes({});
    const labels = await hashes({ labels: { celex: 'Celexnr.' } });
    const moreLabels = await hashes({ labels: { celex: 'Celexnr.', ministry: 'Departement' } });
    const select = await hashes({ select: { eea_stage: 'li.selected' } });
    const otherSelect = await hashes({ select: { eea_stage: '.eos-sakstrinn li.selected' } });
    expect(new Set([none, labels, moreLabels, select, otherSelect].map(String)).size).toBe(5);
    expect(await hashes({ labels: { celex: 'Celexnr.' } })).toEqual(labels);
  });

  it('a new labels or select list reads every upload again', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant: scope.tenant, path: 'datasets/docs/uploads/notat.html' },
      new TextEncoder().encode('<table><tr><td>Celexnr.</td><td>32024R1689</td></tr></table>'),
      'text/html',
    );
    const hashes = async (source: Record<string, unknown>) => {
      const listing = await knowledgeListingOf(
        spec({ kind: 'upload', ...source }),
        { uploads: blobs },
        scope,
        signal,
      );
      return (await all(listing)).map((d) => metadataHash(d.metadata));
    };
    const none = await hashes({});
    const labels = await hashes({ labels: { celex: 'Celexnr.' } });
    const moreLabels = await hashes({ labels: { celex: 'Celexnr.', ministry: 'Departement' } });
    const select = await hashes({ select: { eea_stage: 'li.selected' } });
    const otherSelect = await hashes({ select: { eea_stage: '.eos-sakstrinn li.selected' } });
    expect(new Set([none, labels, moreLabels, select, otherSelect].map(String)).size).toBe(5);
    expect(await hashes({ labels: { celex: 'Celexnr.' } })).toEqual(labels);
  });

  it("the API's index writer and the worker's listing both keep the labelled and selected fields", async () => {
    const html =
      '<html><body><ol class="eos-sakstrinn"><li>Faktanotat</li><li class="selected">Posisjonsnotat</li></ol>' +
      '<table><tr><td>Celexnr.:</td><td>32024R1689</td></tr></table><p>Teksten.</p></body></html>';
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        { loc: 'https://www.example.no/notatene/ki/', lastmod: '2026-10-30' },
      ]),
      'https://www.example.no/notatene/ki/': html,
    };
    const pipeline = spec({
      kind: 'website',
      sitemap: 'https://www.example.no/sitemap.xml',
      labels: { celex: 'Celexnr.' },
      select: { eea_stage: 'ol.eos-sakstrinn li.selected' },
    });
    const web = {
      resolve: async () => ['93.184.216.34'],
      fetch: (async (url: string | URL | Request) =>
        new Response(pages[String(url) as keyof typeof pages], {
          headers: {
            'content-type': String(url).endsWith('.xml') ? 'application/xml' : 'text/html',
          },
        })) as typeof fetch,
    };
    const listing = await knowledgeListingOf(pipeline, { hosts: unpaced(), web }, scope, signal);
    const loaded = await listing.load(first(await all(listing)).record);
    const written = await sourceOf(pipeline, { hosts: unpaced(), web }, scope, signal);
    const fromWriter: unknown[] = [];
    for await (const doc of written.documents()) fromWriter.push(doc.stored([]));

    const expected = { celex: '32024R1689', eea_stage: 'Posisjonsnotat' };
    expect(loaded.stored([])).toMatchObject(expected);
    expect(fromWriter).toEqual([expect.objectContaining(expected)]);
  });

  it("both website callers count the entry cap after the dataset's include filter", async () => {
    const excluded = Array.from({ length: 100_001 }, (_, i) => ({
      loc: `https://www.example.no/aktuelt/${i}/`,
    }));
    const pages = {
      'https://www.example.no/sitemap.xml': sitemap([
        ...excluded,
        { loc: 'https://www.example.no/notatene/ki/', lastmod: '2026-10-30' },
      ]),
      'https://www.example.no/notatene/ki/': '<html><body><p>Teksten.</p></body></html>',
    };
    const pipeline = spec({
      kind: 'website',
      sitemap: 'https://www.example.no/sitemap.xml',
      include: ['**/notatene/**'],
    });
    const web = site(pages, []);
    const listing = await knowledgeListingOf(pipeline, { hosts: unpaced(), web }, scope, signal);
    expect((await all(listing)).map((d) => d.metadata.loc)).toEqual([
      'https://www.example.no/notatene/ki/',
    ]);
    const written = await sourceOf(pipeline, { hosts: unpaced(), web }, scope, signal);
    const names: (string | undefined)[] = [];
    for await (const doc of written.documents()) names.push(doc.name);
    expect(names).toEqual(['https://www.example.no/notatene/ki/']);
  });
});

describe('a page without lastmod that does not answer while it is listed', () => {
  type Answer = () => Response;
  const page = (name: string) => `https://www.example.no/${name}.md`;
  const answers: Answer = () => new Response('# Side\n\nInnhold.');
  const timesOut: Answer = () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  };
  const connectTimesOut: Answer = () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
  };
  const status =
    (code: number): Answer =>
    () =>
      new Response('', { status: code });
  const refused: Answer = () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    });
  };
  const listingWith = (
    pages: Record<string, Answer>,
    stop: AbortSignal = signal,
    dated: string[] = [],
  ) =>
    knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      {
        hosts: unpaced(),
        web: {
          resolve: async () => ['93.184.216.34'],
          fetch: (async (url: string | URL | Request) => {
            const name = /([^/]+)\.md$/.exec(String(url))?.[1];
            if (name === undefined)
              return new Response(
                sitemap(
                  Object.keys(pages).map((n) => ({
                    loc: page(n),
                    ...(dated.includes(n) ? { lastmod: '2026-10-30' } : {}),
                  })),
                ),
              );
            return (pages[name] ?? status(404))();
          }) as typeof fetch,
        },
      },
      scope,
      stop,
    );

  it.each([
    ['times out', timesOut],
    ['cannot be connected to in time', connectTimesOut],
    ['answers 500', status(500)],
  ])('a page that %s is listed without a hash and the listing goes on', async (_, fails) => {
    const listing = await listingWith({ a: answers, treg: fails, b: answers });
    const docs = await all(listing);
    expect(docs.map((d) => d.files)).toEqual([
      [{ name: page('a'), sha256: expect.any(String) }],
      [{ name: page('treg') }],
      [{ name: page('b'), sha256: expect.any(String) }],
    ]);
    expect(listing.complete()).toBe(true);
    await expect(listing.load(first([docs[1]]).record)).rejects.toThrow();
  });

  it('pages that fail in a row up to the limit fail the listing, so an outage stops the run', async () => {
    const down = Object.fromEntries(
      Array.from({ length: unansweredPagesInARow }, (_, i) => [`nede${i}`, timesOut]),
    );
    const listing = await listingWith({ a: answers, ...down, b: answers });
    await expect(all(listing)).rejects.toThrow('The operation timed out.');
    expect(listing.complete()).toBe(false);
  });

  it.each([
    ['an answer', answers],
    ['a 404', status(404)],
  ])('%s between failed pages starts the count again', async (_, between) => {
    const down = (prefix: string) =>
      Object.fromEntries(
        Array.from({ length: unansweredPagesInARow - 1 }, (_, i) => [`${prefix}${i}`, timesOut]),
      );
    const pages = { ...down('x'), mellom: between, ...down('y') };
    expect(await all(await listingWith(pages))).toHaveLength(Object.keys(pages).length);
  });

  it('a small site where every page fails also fails the listing', async () => {
    await expect(all(await listingWith({ a: timesOut, b: timesOut }))).rejects.toThrow(
      'The operation timed out.',
    );
  });

  it('a small site that also lists pages with lastmod goes on when every downloaded page fails', async () => {
    const pages = { a: answers, x: timesOut, y: timesOut };
    const docs = await all(await listingWith(pages, signal, ['a']));
    expect(docs.map((d) => d.files)).toEqual([[], [{ name: page('x') }], [{ name: page('y') }]]);
  });

  it.each([
    ['a 403', status(403)],
    ['a refused connection', refused],
  ])('any other error, such as %s, still fails the listing', async (_, fails) => {
    const listing = await listingWith({ a: answers, b: fails, c: answers });
    await expect(all(listing)).rejects.toThrow();
    expect(listing.complete()).toBe(false);
  });

  it('a job stopped while a page is fetched ends the listing', async () => {
    const job = new AbortController();
    const stops: Answer = () => {
      job.abort(new DOMException('The job ran out of time.', 'TimeoutError'));
      throw job.signal.reason;
    };
    await expect(
      all(await listingWith({ a: answers, b: stops, c: answers }, job.signal)),
    ).rejects.toThrow('The job ran out of time.');
  });
});

describe('a Parquet listing on the knowledge database', () => {
  const rows = (extra: Record<string, unknown>[] = []) => [
    { id: 'a', title: 'Innspill A', body: 'Tekst A.', themes: ['data', 'helse'], sector: 'stat' },
    { id: 'b', title: 'Innspill B', body: 'Tekst B.', themes: ['skole'], sector: 'kommune' },
    ...extra,
  ];
  const parquetSpec = spec({
    kind: 'parquet',
    upload: { name: 'innspill.parquet' },
    mapping: {
      fields: { id: 'id', title: 'title', text: ['body'], metadata: ['themes', 'sector'] },
    },
  });
  /** A Parquet hook over rows in memory, counting how often the table is read. */
  const table = (source: () => Iterable<Record<string, unknown>>) => {
    const reads = { count: 0 };
    const options: IngestSourceOptions = {
      uploads: new InMemoryBlobStore(),
      parquet: {
        source: (s) =>
          parquetSource({
            rows: (function* () {
              reads.count += 1;
              yield* source();
            })(),
            mapping: s.mapping,
            origin: 'upload://991825827/docs/innspill.parquet',
          }),
      },
    };
    return { options, reads };
  };
  const listingFor = (source: () => Iterable<Record<string, unknown>>) => {
    const t = table(source);
    return {
      reads: t.reads,
      listing: () => knowledgeListingOf(parquetSpec, t.options, scope, signal),
    };
  };

  it('lists each row by its document id and loads the document from its record without reading the file again', async () => {
    const { reads, listing } = listingFor(() => rows());
    const listed = await listing();
    const docs = await all(listed);

    expect(listed.deletes).toBe('listed');
    expect(listed.complete()).toBe(true);
    expect(docs.map((d) => d.id)).toEqual([
      documentId('upload://991825827/docs/innspill.parquet#a'),
      documentId('upload://991825827/docs/innspill.parquet#b'),
    ]);
    expect(docs.every((d) => d.files.length === 0)).toBe(true);
    expect(reads.count).toBe(1);

    const loaded = await listed.load(first(docs).record);
    expect(reads.count).toBe(1);
    expect(loaded.texts.join('')).toContain('Tekst A.');
    expect(loaded.stored([])).toMatchObject({
      id: first(docs).id,
      title: 'Innspill A',
      themes: ['data', 'helse'],
      sector: 'stat',
      type: 'parquet',
      source_id: 'a',
    });
  });

  it('keeps lists as lists in the fields an index job stores, so a multiselect filter reads each value', async () => {
    const { listing } = listingFor(() => rows());
    const listed = await listing();
    const loaded = await listed.load(first(await all(listed)).record);

    const indexed = toIndexDocument(loaded.docNum, loaded.stored([]), [], []);
    expect(indexed.fields.themes).toEqual(['data', 'helse']);
  });

  it('hashes the whole mapped row, so an unchanged row compares equal and a changed text or field does not', async () => {
    const hashes = async (source: () => Iterable<Record<string, unknown>>) =>
      (await all(await listingFor(source).listing())).map((d) => metadataHash(d.metadata));
    const before = await hashes(() => rows());

    expect(await hashes(() => rows())).toEqual(before);
    const changedText = await hashes(() =>
      rows().map((r) => (r.id === 'a' ? { ...r, body: 'Ny tekst A.' } : r)),
    );
    expect(changedText[0]).not.toBe(before[0]);
    expect(changedText[1]).toBe(before[1]);
    const changedField = await hashes(() =>
      rows().map((r) => (r.id === 'b' ? { ...r, themes: ['skole', 'data'] } : r)),
    );
    expect(changedField[0]).toBe(before[0]);
    expect(changedField[1]).not.toBe(before[1]);
  });

  it('keeps a row over the record limit without its text, and its index job skips it as too_large', async () => {
    const big = 'x'.repeat(parquetRecordMaxBytes);
    const { listing } = listingFor(() =>
      rows([
        { id: 'c', title: 'Stor', body: big, themes: [] },
        { id: big, title: 'Lang id', body: 'Kort.', themes: [] },
      ]),
    );
    const docs = await all(await listing());
    const large = docs[2];

    expect(JSON.stringify(large?.record).length).toBeLessThan(1000);
    expect(JSON.stringify(docs[3]?.record).length).toBeLessThan(4000);
    expect(docs[3]?.record).toMatchObject({ skip: 'too_large' });
    const loaded = await (await listing()).load(first([large]).record);
    expect(loaded.skip).toBe('too_large');
  });

  it('fails a listing whose records hold more than the listing limit, so it deletes nothing', async () => {
    const body = 'x'.repeat(parquetRecordMaxBytes - 500);
    const count = Math.ceil(parquetListingMaxBytes / parquetRecordMaxBytes) + 1;
    const { listing } = listingFor(function* () {
      for (let i = 0; i < count; i++) yield { id: `r${i}`, title: `Rad ${i}`, body };
    });
    const listed = await listing();

    await expect(all(listed)).rejects.toThrow(
      `the Parquet listing holds more than ${parquetListingMaxBytes} bytes of records`,
    );
    expect(listed.complete()).toBe(false);
  });

  it('a table that cannot be read leaves the listing incomplete, so it deletes nothing', async () => {
    const { listing } = listingFor(function* () {
      yield* rows();
      throw new Error('the uploaded Parquet file innspill.parquet is not in the dataset');
    });
    const listed = await listing();

    await expect(all(listed)).rejects.toThrow('is not in the dataset');
    expect(listed.complete()).toBe(false);
  });

  it('refuses to load a record that is not a Parquet row', async () => {
    const listed = await listingFor(() => rows()).listing();

    await expect(listed.load({ id: 'x', path: 'a.md' })).rejects.toThrow(
      'the record is not a Parquet row',
    );
    await expect(listed.load({ id: 'x', path: 'a.md' })).rejects.toMatchObject({
      reason: 'not_parquet_row',
    });
  });

  it('takes a parquet source on the knowledge database, and still refuses database and episerver', () => {
    expect(knowledgeSourceRefusal('parquet')).toBeUndefined();
    expect(knowledgeSourceRefusal('database')).toBe(
      'a source of kind database cannot fill a dataset on the knowledge database yet',
    );
    expect(knowledgeSourceRefusal('episerver')).toBeDefined();
  });
});

describe('a website fill keeps its host pace', () => {
  const clockedSite = (
    pages: Record<string, string | Response | (() => Response)>,
    robots?: string,
  ) => {
    let clock = 0;
    const sent: { url: string; at: number }[] = [];
    const hosts = hostPacer({
      now: () => clock,
      sleep: async (ms) => {
        // A real sleep lets the request that took the last turn go out first.
        await new Promise((resolve) => setImmediate(resolve));
        clock += ms;
      },
      random: () => 1,
      readRobots: async () => robots,
    });
    const web = {
      resolve: async () => ['93.184.216.34'],
      fetch: (async (url: string | URL | Request) => {
        sent.push({ url: String(url), at: clock });
        const page = pages[String(url)];
        if (page === undefined) return new Response('', { status: 404 });
        if (typeof page === 'function') return page();
        return typeof page === 'string' ? new Response(page) : page;
      }) as typeof fetch,
    };
    return { options: { hosts, web }, sent };
  };
  const gapsOf = (sent: { at: number }[]) => sent.slice(1).map((s, i) => s.at - (sent[i]?.at ?? 0));
  const pagesOf = (n: number) =>
    Object.fromEntries([
      [
        'https://www.example.no/sitemap.xml',
        sitemap(Array.from({ length: n }, (_, i) => ({ loc: `https://www.example.no/${i}.md` }))),
      ],
      ...Array.from({ length: n }, (_, i) => [`https://www.example.no/${i}.md`, `# ${i}\n\nSide.`]),
    ]);

  it('the sitemap and every page of a fill wait their host’s turn', async () => {
    const { options, sent } = clockedSite(pagesOf(3));
    const listing = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      options,
      scope,
      signal,
    );
    const docs = await all(listing);
    await Promise.all(docs.map((d) => listing.load(d.record)));
    expect(sent).toHaveLength(7);
    for (const gap of gapsOf(sent)) expect(gap).toBeGreaterThanOrEqual(1000);
  });

  it('a website source without pace keeps one request a second', async () => {
    const { options, sent } = clockedSite(pagesOf(2));
    await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
        options,
        scope,
        signal,
      ),
    );
    // The first slot went to robots.txt.
    expect(sent.map((s) => s.at)).toEqual([1000, 2000, 3000]);
  });

  it("a website source's pace slows its requests to the site", async () => {
    const { options, sent } = clockedSite(pagesOf(2));
    await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml', pace: 5 }),
        options,
        scope,
        signal,
      ),
    );
    expect(gapsOf(sent)).toEqual([5000, 5000]);
  });

  it('two pipelines with a pace on one site keep their own lanes', async () => {
    const lanes: (string | undefined)[] = [];
    const hosts = {
      take: async (_url: string, turn?: HostTurnOptions) => {
        lanes.push(turn?.pipeline);
      },
      refused: () => 0,
      served: () => undefined,
    };
    const { options } = clockedSite(pagesOf(1));
    for (const name of ['Docs', 'News'])
      await all(
        await knowledgeListingOf(
          pipelineSpec.parse({
            name,
            source: { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml', pace: 5 },
          }),
          { ...options, hosts },
          scope,
          signal,
        ),
      );
    expect(new Set(lanes).size).toBe(2);
    expect(lanes.every((lane) => typeof lane === 'string')).toBe(true);
  });

  it('a redirect hop waits its turn', async () => {
    const { options, sent } = clockedSite({
      'https://www.example.no/sitemap.xml': sitemap([{ loc: 'https://www.example.no/old.md' }]),
      'https://www.example.no/old.md': () =>
        new Response(null, { status: 301, headers: { location: 'https://www.example.no/new.md' } }),
      'https://www.example.no/new.md': '# New\n\nSide.',
    });
    const docs = await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
        options,
        scope,
        signal,
      ),
    );
    expect(docs).toHaveLength(1);
    expect(sent.map((s) => s.url)).toEqual([
      'https://www.example.no/sitemap.xml',
      'https://www.example.no/old.md',
      'https://www.example.no/new.md',
    ]);
    expect(gapsOf(sent)).toEqual([1000, 1000]);
  });

  it('a refused page is fetched again once its host’s hold is over', async () => {
    let refusals = 1;
    const { options, sent } = clockedSite({
      'https://www.example.no/sitemap.xml': sitemap([{ loc: 'https://www.example.no/a.md' }]),
      'https://www.example.no/a.md': () =>
        refusals-- > 0
          ? new Response('', { status: 429, headers: { 'retry-after': '30' } })
          : new Response('# A\n\nSide.'),
    });
    const docs = await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
        options,
        scope,
        signal,
      ),
    );
    expect(docs).toHaveLength(1);
    const [, refused, again] = sent;
    expect(again?.url).toBe('https://www.example.no/a.md');
    expect((again?.at ?? 0) - (refused?.at ?? 0)).toBeGreaterThanOrEqual(30_000);
  });

  it('a 403 counts as its host’s refusal with its cf-mitigated header, and the page is not fetched again', async () => {
    const { options, sent } = clockedSite({
      'https://www.example.no/sitemap.xml': sitemap([{ loc: 'https://www.example.no/a.md' }]),
      'https://www.example.no/a.md': () =>
        new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
    });
    const refusal = await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
        options,
        scope,
        signal,
      ),
    ).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 403, mitigated: 'challenge' });
    expect(sent.filter((s) => s.url.endsWith('/a.md'))).toHaveLength(1);
    expect(options.hosts.tally?.()).toEqual([expect.objectContaining({ refused: 1 })]);
  });

  it('a cf-mitigated header that is not one short word is logged as other', async () => {
    const { options } = clockedSite({
      'https://www.example.no/sitemap.xml': sitemap([{ loc: 'https://www.example.no/a.md' }]),
      'https://www.example.no/a.md': () =>
        new Response('', { status: 403, headers: { 'cf-mitigated': 'a/b?secret=1' } }),
    });
    const refusal = await all(
      await knowledgeListingOf(
        spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
        options,
        scope,
        signal,
      ),
    ).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 403, mitigated: 'other' });
  });

  it('a page the host answers with 404 ends a run of refusals, so isolated refusals never block it', async () => {
    const refused = (prefix: string) =>
      Array.from({ length: hostBlockRefusals - 1 }, (_, i) => `${prefix}${i}`);
    const pages = [...refused('a'), 'gone', ...refused('b')];
    const { options } = clockedSite({
      'https://www.example.no/sitemap.xml': sitemap([]),
      ...Object.fromEntries(
        pages
          .filter((p) => p !== 'gone')
          .map((p) => [`https://www.example.no/${p}.md`, () => new Response('', { status: 403 })]),
      ),
    });
    const listing = await knowledgeListingOf(
      spec({ kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' }),
      options,
      scope,
      signal,
    );
    const errors: unknown[] = [];
    for (const page of pages)
      await listing
        .load({ loc: `https://www.example.no/${page}.md` } as never)
        .catch((error: unknown) => errors.push(error));
    expect(errors).toHaveLength(pages.length);
    expect(errors.filter((e) => e instanceof HostBlocked)).toEqual([]);
  });

  it('a pace under 1 or over 60 seconds is refused', () => {
    const website = (pace: unknown) =>
      pipelineSpec.safeParse({
        name: 'Docs',
        source: { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml', pace },
      }).success;
    expect(website(0.5)).toBe(false);
    expect(website(61)).toBe(false);
    expect(website('5')).toBe(false);
    expect(website(1)).toBe(true);
    expect(website(2.5)).toBe(true);
    expect(website(60)).toBe(true);
  });
});
