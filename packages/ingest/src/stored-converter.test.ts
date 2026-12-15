import { createHash } from 'node:crypto';
import {
  acceptedConverters,
  acceptedPartsConverters,
  doclingPagesDerivation,
  htmlConverter,
  htmlPartsDerivation,
  textLayerDerivation,
  type StoredConversion,
} from '@genai/port-knowledge';
import { describe, expect, it } from 'vitest';
import { ConversionPending } from './converter.js';
import { storedConverter, type HtmlPages } from './stored-converter.js';

const sha256 = 'a'.repeat(64);

const docling = (pages: string[]): StoredConversion => ({
  sha256,
  converter: 'docling',
  version: '2.123.1',
  settings: {},
  derivation: doclingPagesDerivation,
  pages,
});

const textLayer = (pages: string[]): StoredConversion => ({
  sha256,
  converter: 'text-layer',
  version: '1',
  settings: {},
  derivation: textLayerDerivation,
  pages,
});

/** Stored conversions as `find` answers: the first accepted converter with a conversion. */
const conversionsOf = (stored: StoredConversion[]) => ({
  find: async (sha: string, accepted: readonly { converter: string }[]) =>
    accepted
      .map((a) => stored.find((c) => c.sha256 === sha && c.converter === a.converter))
      .find((c) => c !== undefined),
});

const read = (stored: StoredConversion[]) =>
  storedConverter({ extensions: ['.pdf'] }, conversionsOf(stored), acceptedConverters).stored?.({
    name: 'rapport.pdf',
    sha256,
  });

describe('storedConverter', () => {
  it("a page after a short Docling conversion's cut takes the text layer's page", async () => {
    // The KUDOS export stopped Docling at 900 s: the pages after it were stored empty (issue 749).
    const conversion = await read([
      docling(['# Innledning', 'Drift', 'Tabell 3', '', '']),
      textLayer(['Innledning', 'Drift', 'Tabell 3', 'Annen rapportering', 'Vedlegg']),
    ]);

    expect(conversion?.pages).toEqual([
      '# Innledning',
      'Drift',
      'Tabell 3',
      'Annen rapportering',
      'Vedlegg',
    ]);
    expect(conversion?.converter.name).toBe('docling');
  });

  it('a page Docling left empty before its last page with text stays empty', async () => {
    // A page with only its page number or a picture: Docling leaves it empty on purpose.
    const conversion = await read([
      docling(['# Innledning', '', 'Tabell 3', '', '']),
      textLayer(['Innledning', '12', 'Tabell 3', 'Annen rapportering', 'Vedlegg']),
    ]);

    expect(conversion?.pages).toEqual([
      '# Innledning',
      '',
      'Tabell 3',
      'Annen rapportering',
      'Vedlegg',
    ]);
  });

  it('a Docling conversion whose empty end is 5 % of its pages or less is read as stored', async () => {
    // A blank back cover of a 20-page report.
    const pages = [...Array.from({ length: 19 }, (_, i) => `Side ${i + 1}`), ''];
    const conversion = await read([docling(pages), textLayer([...pages.slice(0, 19), 'Logo'])]);

    expect(conversion?.pages).toEqual(pages);
  });

  it('a page of only no-break spaces counts as empty', async () => {
    const conversion = await read([
      docling(['Innledning', 'Drift', '\u00a0', '\u00a0\ufeff']),
      textLayer(['Innledning', 'Drift', 'Annen rapportering', 'Vedlegg']),
    ]);

    expect(conversion?.pages).toEqual(['Innledning', 'Drift', 'Annen rapportering', 'Vedlegg']);
  });

  it("a file with no text-layer conversion keeps Docling's pages as stored", async () => {
    const conversion = await read([docling(['# Innledning', '', 'Tabell 3', ''])]);

    expect(conversion?.pages).toEqual(['# Innledning', '', 'Tabell 3', '']);
  });
});

describe('storedConverter for HTML parts (issue 1306)', () => {
  const first = 'f'.repeat(64);
  const now = 'b'.repeat(64);
  const htmlParts = (sha: string, failure?: string): StoredConversion => ({
    sha256: sha,
    ...htmlConverter,
    derivation: htmlPartsDerivation,
    pages: [],
    ...(failure
      ? { failure }
      : {
          id: '7',
          units: [
            {
              unit: 1,
              kind: 'section',
              label: null,
              width: null,
              height: null,
              textStart: 0,
              textEnd: 5,
              unitTo: 1,
              seqFrom: 0,
              seqTo: 0,
              parts: [],
            },
          ],
        }),
  });
  /** The record's first fetch had `first`; the kept pages, as `keep` was called. */
  const pagesOf = (firstFetch: string | undefined, maxBytes = 1000) => {
    const kept: string[] = [];
    const pages: HtmlPages = {
      maxBytes,
      first: async () => firstFetch,
      keep: async (sha) => {
        kept.push(sha);
      },
    };
    return { pages, kept };
  };
  const readHtml = (stored: StoredConversion[], pages: HtmlPages, bytes = 'x') =>
    storedConverter({}, conversionsOf(stored), acceptedPartsConverters, undefined, pages).html?.({
      name: 'side.html',
      bytes: new TextEncoder().encode(bytes),
      sha256: now,
    });

  it("a changing page whose first fetch's parts were refused is read as text, not kept again", async () => {
    const { pages, kept } = pagesOf(first);

    await expect(readHtml([htmlParts(first, 'too_large')], pages)).resolves.toBeUndefined();
    expect(kept).toEqual([]);
  });

  it("a changing page's parts name the first fetch's sha256, the bytes they came from", async () => {
    const { pages } = pagesOf(first);

    const parts = await readHtml([htmlParts(first)], pages);
    expect(parts).toMatchObject({ conversion: '7', sha256: first });
  });

  const keptBytes = (firstFetch: string | undefined, blob: Record<string, string>) =>
    storedConverter({}, conversionsOf([]), acceptedPartsConverters, undefined, {
      ...pagesOf(firstFetch).pages,
      read: async (sha) =>
        blob[sha] === undefined ? undefined : new TextEncoder().encode(blob[sha]),
    }).kept?.();
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  it('kept bytes that hash to the first fetch are read in place of a fetch', async () => {
    const page = '<html><body><p>Kept.</p></body></html>';
    const bytes = await keptBytes(sha(page), { [sha(page)]: page });
    expect(new TextDecoder().decode(bytes)).toBe(page);
  });

  it('kept bytes whose hash differs from the first fetch are not read, and the page is fetched', async () => {
    const page = '<html><body><p>Kept.</p></body></html>';
    await expect(keptBytes(sha(page), { [sha(page)]: `${page} changed` })).resolves.toBeUndefined();
  });

  it('a record with no kept bytes at its current change is fetched', async () => {
    const page = '<html><body><p>Kept.</p></body></html>';
    // No first fetch at the record's change, or one whose bytes Blob storage no longer has.
    await expect(keptBytes(undefined, { [sha(page)]: page })).resolves.toBeUndefined();
    await expect(keptBytes(sha(page), {})).resolves.toBeUndefined();
  });

  it('a page over the parts limit is read as text and never kept in Blob storage', async () => {
    const { pages, kept } = pagesOf(undefined, 10);

    await expect(readHtml([], pages, 'x'.repeat(11))).resolves.toBeUndefined();
    expect(kept).toEqual([]);
    // One at the limit is kept and waits on its parts.
    await expect(readHtml([], pages, 'x'.repeat(10))).rejects.toThrow(ConversionPending);
    expect(kept).toEqual([now]);
  });
});
