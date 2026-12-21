import { describe, expect, it } from 'vitest';
import {
  crawlSitemap,
  guardedFetchBytes,
  websiteFetchPolicy,
  type SitemapEntry,
} from './website.js';

const policy = websiteFetchPolicy({ sitemapUrl: 'https://www.example.no/sitemap.xml' });
const resolve = async () => ['93.184.216.34'];
const megabyte = 1024 * 1024;

/** A urlset of `count` HTML pages, each URL padded so the file reaches about `bytes`. */
const urlset = (count: number, bytes = 0) => {
  const pad = Math.max(0, Math.ceil(bytes / count) - 80);
  const rows: string[] = [];
  for (let i = 0; i < count; i += 1)
    rows.push(
      `<url><loc>https://www.example.no/side/${i}/${'a'.repeat(pad)}</loc><lastmod>2026-11-12</lastmod></url>`,
    );
  return `<?xml version="1.0"?><urlset>${rows.join('')}</urlset>`;
};

const served = (body: string | Uint8Array<ArrayBuffer>) => ({
  resolve,
  fetch: (async () => new Response(body)) as typeof fetch,
});

describe('website fill sitemap limits', () => {
  it('a 9 MB sitemap is read', async () => {
    const xml = urlset(50_000, 9 * megabyte);
    expect(xml.length).toBeGreaterThan(9 * megabyte);

    const entries = await crawlSitemap('https://www.example.no/sitemap.xml', undefined, policy, {
      ...served(xml),
      includeHtml: true,
    });

    expect(entries).toHaveLength(50_000);
  });

  it('a sitemap over 50 MB is refused', async () => {
    const crawl = (bytes: number) =>
      crawlSitemap('https://www.example.no/sitemap.xml', undefined, policy, {
        ...served(new Uint8Array(bytes).fill(0x20)),
        includeHtml: true,
      });

    await expect(crawl(50 * megabyte + 1)).rejects.toThrow(
      'Sitemap https://www.example.no/sitemap.xml is larger than the limit of 52428800 bytes',
    );
    await expect(crawl(50 * megabyte)).resolves.toEqual([]);
  });

  it('the entry cap counts only the entries the include filter keeps', async () => {
    const keep = (entry: SitemapEntry) => /\/side\/[0-2]\//.test(entry.loc);
    const crawl = (maxSitemapEntries: number) =>
      crawlSitemap(
        'https://www.example.no/sitemap.xml',
        undefined,
        { ...policy, maxSitemapEntries },
        { ...served(urlset(10)), includeHtml: true, keep },
      );

    await expect(crawl(3)).resolves.toHaveLength(3);
    await expect(crawl(2)).rejects.toThrow('Sitemap has more than 2 entries');
    await expect(crawl(2)).rejects.toMatchObject({ code: 'too_many_entries' });
  });

  it('a sitemap index past the depth or count limit fails with a code', async () => {
    const index = `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://www.example.no/a.xml</loc></sitemap></sitemapindex>`;
    const crawl = (limits: { maxSitemapDepth?: number; maxSitemaps?: number }) =>
      crawlSitemap(
        'https://www.example.no/sitemap.xml',
        undefined,
        { ...policy, ...limits },
        {
          ...served(index),
          includeHtml: true,
        },
      );
    await expect(crawl({ maxSitemapDepth: 0 })).rejects.toMatchObject({
      name: 'WebsiteFetchFailed',
      code: 'sitemap_too_deep',
    });
    await expect(crawl({ maxSitemaps: 1 })).rejects.toMatchObject({ code: 'too_many_sitemaps' });
  });
});

describe('website request headers', () => {
  it('every website request names genki in its User-Agent, on sitemaps, pages and redirect hops', async () => {
    const seen: { url: string; agent: string | null }[] = [];
    const send = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), agent: new Headers(init?.headers).get('user-agent') });
      if (String(url).endsWith('/gammel'))
        return new Response(null, { status: 301, headers: { location: '/ny' } });
      if (String(url).endsWith('sitemap.xml'))
        return new Response(
          '<?xml version="1.0"?><urlset><url><loc>https://www.example.no/side</loc></url></urlset>',
        );
      return new Response('<p>side</p>');
    }) as typeof fetch;

    await crawlSitemap('https://www.example.no/sitemap.xml', undefined, policy, {
      resolve,
      fetch: send,
      includeHtml: true,
    });
    await guardedFetchBytes('https://www.example.no/gammel', policy, 1000, {
      resolve,
      fetch: send,
    });

    expect(seen.map((s) => s.url)).toEqual([
      'https://www.example.no/sitemap.xml',
      'https://www.example.no/gammel',
      'https://www.example.no/ny',
    ]);
    for (const { agent } of seen) expect(agent).toBe('genki (+https://github.com/digdir/genki)');
  });
});
