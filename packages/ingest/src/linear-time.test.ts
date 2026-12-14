import { describe, expect, it } from 'vitest';
import { citationPdfUrl } from './kudos.js';
import { headingLevels } from './heading-levels.js';
import { extractMainContent, htmlToMarkdown } from './html.js';
import { htmlParts } from './html-parts.js';
import { markdownParts } from './markdown-parts.js';
import { ingestDocuments, type DocumentLoopOptions } from './pipeline.js';
import { parseFrontmatter, parseSitemapXml } from './website.js';

const bestOf3 = async (run: () => unknown) => {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    await run();
    best = Math.min(best, performance.now() - started);
  }
  return best;
};

const MAX_RATIO = 8;
const FLOOR_MS = 20;

const expectLinear = async <T>(build: (n: number) => T, run: (input: T) => unknown, n: number) => {
  const small = build(n / 4);
  const large = build(n);
  const smallMs = await bestOf3(() => run(small));
  const largeMs = await bestOf3(() => run(large));
  expect(largeMs / Math.max(smallMs, FLOOR_MS)).toBeLessThan(MAX_RATIO);
};

describe('ingestion parsers on adversarial input', () => {
  it('matches headings to an outline in linear time on long numbers, spaces and titles', async () => {
    const build = (n: number) => {
      const texts = [
        `${' '.repeat(n / 2)}1`,
        `${'1.'.repeat(n / 2)}x`,
        `${'#'.repeat(n / 2)}i`,
        'å'.repeat(n),
      ];
      const headings = texts.map((text) => ({
        text,
        page: 1,
        box: [0, 0, 1, 0.1] as [number, number, number, number],
        pageHeight: 800,
      }));
      const outline = texts.map((title) => ({ title: `${title}ø`, level: 1, page: 1 }));
      return { headings, outline };
    };
    await expectLinear(
      build,
      ({ headings, outline }) => headingLevels(headings, { outline, runs: [] }),
      100_000,
    );
  });

  it("markdown-parts' heading patterns run in linear time", async () => {
    const lines = (n: number, line: string) => Array<string>(n).fill(line).join('\n');
    // Long runs of markers that almost make a heading, fence or break, and one long line of each.
    await expectLinear((n) => `${'#'.repeat(n)} x${' #'.repeat(n)}`, markdownParts, 200_000);
    await expectLinear((n) => `${'- '.repeat(n)}x`, markdownParts, 200_000);
    await expectLinear((n) => `x\n${'='.repeat(n)}y`, markdownParts, 200_000);
    await expectLinear((n) => `${'`'.repeat(n)}${'`'.repeat(n)}`, markdownParts, 200_000);
    await expectLinear((n) => lines(n / 4, '## a ## b'), markdownParts, 100_000);
    await expectLinear((n) => `\`\`\`\n${lines(n / 4, '``')}`, markdownParts, 100_000);
  });

  it('removes comments and scripts in linear time and drops an unclosed script', async () => {
    await expectLinear((n) => '<!--'.repeat(n), extractMainContent, 50_000);
    await expectLinear((n) => '<script'.repeat(n), extractMainContent, 50_000);
    expect(extractMainContent('<p>Hei</p><script>alert(1)')).not.toContain('alert');
  });

  it('strips tags in linear time and leaves no tag rebuilt from the pieces', async () => {
    await expectLinear((n) => `<p>${'<'.repeat(n)}</p>`, htmlToMarkdown, 100_000);
    expect(htmlToMarkdown('<p><<b>script>alert(1)</p>')).not.toContain('<script>');
  });

  it('reads tags in linear time when a tag name runs on or quotes never close', async () => {
    await expectLinear((n) => `<A${'-'.repeat(n)}`, extractMainContent, 100_000);
    await expectLinear((n) => `<A"${'"<A"'.repeat(n)}`, extractMainContent, 30_000);
    await expectLinear((n) => `<A'${"'<A'".repeat(n)}`, extractMainContent, 30_000);
    await expectLinear((n) => '<a '.repeat(n), extractMainContent, 50_000);
    expect(htmlToMarkdown('<p>Før<br/>etter <a href="/x" title=\'«a»\'>lenke</a></p>')).toContain(
      'lenke',
    );
  });

  it('closes self-closed XHTML elements in linear time when tags, quotes or slashes never close', async () => {
    const xhtml = '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>';
    const tails = [
      (n: number) => `<a${' x'.repeat(n)}`,
      (n: number) => `<a${'/'.repeat(n)}`,
      (n: number) => `<a"${'"<a"'.repeat(n)}`,
      (n: number) => '<a/'.repeat(n),
      (n: number) => `<a${'-'.repeat(n)}`,
      (n: number) => `<a:${'b'.repeat(n)}`,
      (n: number) => `<a x="${'/>'.repeat(n)}`,
    ];
    for (const tail of tails) await expectLinear((n) => `${xhtml}${tail(n)}`, htmlParts, 40_000);
  });

  it('derives the parts of a page with many paragraphs, siblings or furniture in linear time', async () => {
    await expectLinear((n) => `<main>${'<p>Et avsnitt.</p>'.repeat(n)}</main>`, htmlParts, 40_000);
    await expectLinear((n) => `<main>${'<nav>Meny</nav>'.repeat(n)}</main>`, htmlParts, 120_000);
  });

  it('writes tables in linear time when their spans or widths are hostile', async () => {
    const spans = (n: number) =>
      `<table>${'<tr><td colspan="1000" rowspan="1000">a</td></tr>'.repeat(n)}</table>`;
    const columns = (n: number) =>
      `<table>${`<tr>${'<td colspan="1000">a</td>'.repeat(100)}</tr>`.repeat(n)}</table>`;
    const ragged = (n: number) =>
      `<table><tr>${'<td>k</td>'.repeat(n)}</tr>${'<tr><td>r</td></tr>'.repeat(n)}</table>`;
    await expectLinear(spans, htmlToMarkdown, 1000);
    await expectLinear(columns, htmlToMarkdown, 1000);
    await expectLinear(ragged, htmlToMarkdown, 5000);
    for (const html of [spans(1000), columns(1000), ragged(5000)]) {
      expect(htmlToMarkdown(html).length).toBeLessThan(html.length);
    }
  });

  it('finds the citation PDF link in linear time', async () => {
    await expectLinear((n) => 'citation_pdf_url"'.repeat(n), citationPdfUrl, 20_000);
    expect(
      citationPdfUrl('<meta name="citation_pdf_url" content="https://example.no/a.pdf">'),
    ).toBe('https://example.no/a.pdf');
  });

  it('reads front matter in linear time', async () => {
    await expectLinear((n) => `---\n${'\n\t'.repeat(n)}`, parseFrontmatter, 100_000);
    expect(parseFrontmatter('---\ntitle: Hei\n---\nTekst')).toEqual({ title: 'Hei' });
  });

  it('reads sitemap blocks in linear time when they are never closed', async () => {
    await expectLinear((n) => `<urlset>${'<url><loc>a'.repeat(n)}`, parseSitemapXml, 50_000);
    await expectLinear((n) => `<urlset>${'<url'.repeat(n)}`, parseSitemapXml, 100_000);
    await expectLinear(
      (n) => `<sitemapindex>${'<sitemap><loc>a'.repeat(n)}`,
      parseSitemapXml,
      50_000,
    );
    expect(
      parseSitemapXml('<urlset><url><loc>https://x.no/a.md</loc></url><url><loc>b</url></urlset>'),
    ).toEqual({ kind: 'urlset', entries: [{ loc: 'https://x.no/a.md' }] });
  });

  it('collects skipped documents in linear time', async () => {
    const build = (n: number) =>
      ({
        source: {
          kind: 'website',
          phraseRows: 'pipeline',
          documents: async function* () {},
          skipped: Array.from({ length: n }, (_, i) => ({
            document: `d${i}`,
            reason: 'unsupported_type' as const,
          })),
        },
        chunking: {},
      }) as unknown as DocumentLoopOptions;
    await expectLinear(build, (options) => ingestDocuments(options, async () => {}), 100_000);
    const result = await ingestDocuments(build(100_000), async () => {});
    expect(result.skippedDocuments).toHaveLength(100_000);
  });
});
