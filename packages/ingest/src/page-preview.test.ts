import { InMemoryBlobStore } from '@genai/port-blob';
import { describe, expect, it } from 'vitest';
import { hostPacer } from './host-pacer.js';
import {
  pipelineSpec,
  previewSource,
  sourcePreviewSpec,
  uploadPrefix,
} from './pipeline-sources.js';
import { SourceRefused } from './source-refused.js';

const scope = { tenant: '991825827', dataset: '991825827/eos-notater' };
const sitemapUrl = 'https://www.example.no/sitemap.xml';
const noteUrl = 'https://www.example.no/eos/ki-forordningen/';
const note = `<html><head><title>KI-forordningen</title><meta name="dc.date" content="2026-10-30"></head>
<body><main><h1>KI-forordningen</h1>
<ol class="eos-sakstrinn"><li>Forslag</li><li class="selected">Til vurdering i EFTA</li><li class="selected">Senere</li></ol>
<table><tr><td>Celexnr.</td><td>32024R1689</td></tr></table></main></body></html>`;
const rules = {
  meta: ['dc.date'],
  labels: { celex: 'Celexnr.', ministry: 'Departement' },
  select: { eea_stage: '.eos-sakstrinn li.selected' },
};

const site = (locs: string[], address = '93.184.216.34') => {
  const fetched: string[] = [];
  return {
    fetched,
    options: {
      hosts: hostPacer({ intervalMs: 0, readRobots: async () => undefined }),
      web: {
        resolve: async () => [address],
        fetch: (async (input: string | URL | Request) => {
          const url = String(input);
          fetched.push(url);
          if (url === sitemapUrl)
            return new Response(
              `<urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`,
            );
          if (url.endsWith('.txt'))
            return new Response('Celexnr. 1', { headers: { 'content-type': 'text/plain' } });
          return new Response(note, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }) as typeof fetch,
      },
    },
  };
};
const website = (more: Record<string, unknown> = {}) =>
  sourcePreviewSpec.parse({ kind: 'website', sitemap: sitemapUrl, ...rules, ...more });
const refusalOf = (promise: Promise<unknown>) => promise.then(undefined, (e: unknown) => e);

describe('trying page fields on a page before saving', () => {
  it('trying a selector on a page returns the text of its first match, read through the egress guard', async () => {
    const open = site([]);
    const preview = await previewSource(website({ page: noteUrl }), open.options, scope);
    expect(preview?.documents[0]).toMatchObject({
      url: noteUrl,
      title: 'KI-forordningen',
      fields: {
        'dc.date': '2026-10-30',
        celex: '32024R1689',
        eea_stage: 'Til vurdering i EFTA',
      },
    });
    expect(preview?.missing).toEqual(['ministry']);
    expect(open.fetched).toEqual([noteUrl]);

    const inside = site([], '10.0.0.5');
    const refused = await refusalOf(
      previewSource(website({ page: noteUrl }), inside.options, scope),
    );
    expect(refused).toMatchObject({ name: 'WebsiteFetchFailed', code: 'private_address' });
    expect(inside.fetched).toEqual([]);
  });

  it('without a page, the first page the source includes is read, and its first pages are listed', async () => {
    const locs = Array.from({ length: 30 }, (_, i) => `https://www.example.no/eos/note-${i}/`);
    const net = site(['https://www.example.no/sok/', 'https://www.example.no/eos/a.pdf', ...locs]);
    const preview = await previewSource(website({ include: ['/eos/**'] }), net.options, scope);
    expect(preview?.file).toBe(locs[0]);
    expect(preview?.pages).toEqual(locs.slice(0, 20));
    expect(net.fetched).toEqual([sitemapUrl, locs[0]]);
  });

  it('a page outside the source is refused before it is fetched', async () => {
    for (const page of ['https://www.example.no/sok/', 'https://evil.example.com/eos/a/']) {
      const net = site([]);
      const refused = await refusalOf(
        previewSource(website({ page, include: ['/eos/**'] }), net.options, scope),
      );
      expect((refused as Error).name).toMatch(/SourceRefused|WebsiteFetchFailed/);
      expect(net.fetched).toEqual([]);
    }
  });

  it('a page that is not HTML, and a sitemap without pages, say so', async () => {
    const text = await refusalOf(
      previewSource(website({ page: 'https://www.example.no/a.txt' }), site([]).options, scope),
    );
    expect(text).toBeInstanceOf(SourceRefused);
    expect((text as Error).message).toBe('the page is not HTML, so no fields are read from it');
    const empty = await refusalOf(previewSource(website(), site([]).options, scope));
    expect((empty as Error).message).toBe('the sitemap lists no page the source reads');
  });

  it('a site that cannot be reached is refused with a reason, not a server error', async () => {
    const net = site([]);
    const down = {
      ...net.options.web,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    };
    const refused = await refusalOf(
      previewSource(website({ page: noteUrl }), { ...net.options, web: down }, scope),
    );
    expect(refused).toBeInstanceOf(SourceRefused);
    expect((refused as Error).message).toBe('the site could not be reached');
  });

  it('an uploaded page is read only from its own dataset', async () => {
    const blobs = new InMemoryBlobStore();
    const put = (dataset: string, name: string) =>
      blobs.put(
        { tenant: scope.tenant, path: `${uploadPrefix(dataset, scope.tenant)}${name}` },
        new TextEncoder().encode(note),
        'text/html',
      );
    await put(scope.dataset, 'notat.html');
    await put('991825827/annet', 'annet.html');
    const upload = (page: string) => sourcePreviewSpec.parse({ kind: 'upload', ...rules, page });
    const preview = await previewSource(upload('notat.html'), { uploads: blobs }, scope);
    expect(preview?.documents[0]?.fields).toMatchObject({ celex: '32024R1689' });
    for (const page of ['annet.html', '../annet/annet.html']) {
      const refused = await refusalOf(previewSource(upload(page), { uploads: blobs }, scope));
      expect((refused as Error).message).toBe('the uploaded page is not in the dataset');
    }
    expect(await previewSource(upload('notat.html'), {}, scope)).toBeUndefined();
  });

  it('a refused field is named by its place in the source, for a preview and a pipeline alike', () => {
    const issues = (source: Record<string, unknown>) => {
      const body = { kind: 'website', sitemap: sitemapUrl, ...source };
      const found = (error: { issues: { path: PropertyKey[]; message: string }[] } | undefined) =>
        error?.issues.map((i) => [i.path.filter((p) => p !== 'source').join('.'), i.message]);
      const preview = found(sourcePreviewSpec.safeParse(body).error);
      expect(found(pipelineSpec.safeParse({ name: 'x', source: body }).error)).toEqual(preview);
      return preview;
    };
    expect(issues({ select: { eea_stage: 'li:nth-child(2)' } })).toEqual([
      ['select.eea_stage', 'only tag, .class, #id and descendant selectors are read'],
    ]);
    expect(issues({ labels: { url: 'Lenke' } })).toEqual([
      ['labels.url', 'url: is a field the source or search sets itself'],
    ]);
    expect(issues({ meta: ['celex'], select: { Celex: 'td' } })).toEqual([
      ['select.Celex', 'Celex: is named more than once across meta, labels and select'],
    ]);
  });
});
