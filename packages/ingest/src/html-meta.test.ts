import { describe, expect, it } from 'vitest';
import { InMemoryBlobStore } from '@genai/port-blob';
import { htmlMeta } from './html-meta.js';
import { pipelineSpec } from './pipeline-sources.js';
import { uploadSource, websiteSource } from './sources.js';
import type { IngestSource } from './pipeline.js';

const encoder = new TextEncoder();
const tenant = '991825827';
const prefix = 'datasets/eu-documents/uploads/';

const page = (head: string) =>
  encoder.encode(
    '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html>' +
      `<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head>${head}</head>` +
      '<body><h2 id="art_26">Article 26: Obligations of deployers</h2><p>Deployers shall act.</p></body></html>',
  );

const euHead =
  '<meta name="celex" content="32024R1689"/>' +
  '<meta name="document_type" content="act"/>' +
  '<meta name="consolidated_to" content="2026-07-27"/>' +
  '<meta name="generator" content="CELLAR"/>' +
  '<link rel="canonical" href="https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02024R1689-20260727"/>';

/** The first document's stored record, as the index writer gets it. */
const storedDoc = async (source: IngestSource) => {
  for await (const doc of source.documents()) return doc.stored([]) as Record<string, unknown>;
  throw new Error('no document');
};

const uploaded = async (bytes: Uint8Array, meta?: string[]) => {
  const blobs = new InMemoryBlobStore(() => new Date('2026-12-04T10:00:00Z'));
  await blobs.put(
    { tenant, path: `${prefix}AI-Act-32024R1689.xhtml` },
    bytes,
    'application/xhtml+xml',
  );
  return storedDoc(uploadSource({ blobs, tenant, prefix, ...(meta ? { meta } : {}) }));
};

describe('meta tags as document fields', () => {
  it('an HTML file keeps the meta tags its pipeline names as fields', async () => {
    const doc = await uploaded(page(euHead), ['celex', 'document_type', 'consolidated_to']);
    expect(doc).toMatchObject({
      title: 'AI Act 32024R1689',
      type: 'upload',
      celex: '32024R1689',
      document_type: 'act',
      consolidated_to: '2026-07-27',
    });
  });

  it('a meta tag the pipeline does not name is not kept', async () => {
    const doc = await uploaded(page(euHead), ['celex']);
    expect(doc.celex).toBe('32024R1689');
    expect(doc).not.toHaveProperty('generator');
    expect(doc).not.toHaveProperty('document_type');
  });

  it('a pipeline that names a built-in field in meta is refused', () => {
    for (const name of ['id', 'title', 'path', 'url', 'type', 'sha256', 'lastmod']) {
      for (const source of [
        { kind: 'upload', meta: ['celex', name] },
        { kind: 'website', sitemap: 'https://example.org/sitemap.xml', meta: [name] },
      ]) {
        const parsed = pipelineSpec.safeParse({ name: 'EU', source });
        expect(parsed.success, `${source.kind} with ${name}`).toBe(false);
      }
    }
    expect(
      pipelineSpec.safeParse({ name: 'EU', source: { kind: 'upload', meta: ['celex'] } }).success,
    ).toBe(true);
  });

  it('a pipeline that names a field search reads from a hit in meta is refused', () => {
    // Search merges a document's fields with each chunk's metadata and place (page, file, heading
    // path, file link), so a file's meta tag must never set one of those.
    for (const name of [
      'metadata',
      'fileUrl',
      'FILEURL',
      'file',
      'files',
      'page',
      'pageEnd',
      'headingPath',
      'ingested_at',
      'owner_orgnr',
    ]) {
      const parsed = pipelineSpec.safeParse({
        name: 'EU',
        source: { kind: 'upload', meta: [name] },
      });
      expect(parsed.success, name).toBe(false);
    }
  });

  it("a meta tag can never set a chunk's element id, the anchor a source's excerpt opens", () => {
    for (const name of ['element_id', 'Element_ID']) {
      const parsed = pipelineSpec.safeParse({
        name: 'EU',
        source: { kind: 'upload', meta: [name] },
      });
      expect(parsed.success, name).toBe(false);
    }
    expect(htmlMeta('<meta name="element_id" content="x">', ['element_id']).fields).toEqual({});
  });

  it("an HTML file's canonical link becomes its document's url when the source has none", async () => {
    const doc = await uploaded(page(euHead), ['celex']);
    expect(doc.url).toBe(
      'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02024R1689-20260727',
    );
    // Only a web address is a link: anything else is not kept.
    const script = await uploaded(page('<link rel="canonical" href="javascript:alert(1)"/>'), [
      'celex',
    ]);
    expect(script).not.toHaveProperty('url');
  });

  it('a website page keeps its sitemap url over its canonical link', async () => {
    const doc = await storedDoc(
      websiteSource({
        entries: [{ loc: 'https://www.regjeringen.no/no/sub/eos-notatbasen/notatene/2026/akt/' }],
        meta: ['celex', 'document_type'],
        fetchBody: async () => ({ bytes: page(euHead), contentType: 'text/html' }),
      }),
    );
    expect(doc).toMatchObject({
      url: 'https://www.regjeringen.no/no/sub/eos-notatbasen/notatene/2026/akt/',
      type: 'website',
      celex: '32024R1689',
      document_type: 'act',
    });
  });

  it("a pipeline source without meta keeps today's fields", async () => {
    const doc = await uploaded(page(euHead));
    expect(Object.keys(doc).sort()).toEqual(
      ['doc_num', 'id', 'lastmod', 'path', 'sha256', 'title', 'total_chunks', 'type'].sort(),
    );
  });

  it('a meta tag repeated in a file keeps its first value', () => {
    const html =
      '<head><meta name="celex" content="32024R1689"/><meta name="celex" content="32026R1744"/></head>';
    expect(htmlMeta(html, ['celex']).fields).toEqual({ celex: '32024R1689' });
  });

  it('a meta tag longer than 2,000 characters is not kept', () => {
    const at = (length: number) =>
      htmlMeta(`<head><meta name="note" content="${'a'.repeat(length)}"/></head>`, ['note']).fields;
    expect(at(2000)).toEqual({ note: 'a'.repeat(2000) });
    expect(at(2001)).toEqual({});
  });

  it("a meta tag is matched whatever its case, and kept under the pipeline's name", () => {
    const html =
      '<head><meta name="DC.Date" content="2024-06-13"/><meta name="CELEX" content="32024R1689"/></head>';
    expect(htmlMeta(html, ['dc.date', 'Celex']).fields).toEqual({
      'dc.date': '2024-06-13',
      Celex: '32024R1689',
    });
  });

  it('a meta tag named as an object property is kept like any other', () => {
    const html = '<head><meta name="constructor" content="Commission"/></head>';
    expect(htmlMeta(html, ['constructor']).fields).toEqual({ constructor: 'Commission' });
  });

  it("a file's meta tags never replace the fields an upload or website source sets itself", async () => {
    const head =
      '<meta name="id" content="other"/><meta name="type" content="act"/>' +
      '<meta name="title" content="Forged"/><meta name="url" content="https://evil.example/"/>';
    const names = ['id', 'type', 'title', 'url'];
    const upload = await uploaded(page(head), names);
    expect(upload).toMatchObject({ type: 'upload', title: 'AI Act 32024R1689' });
    expect(upload.id).not.toBe('other');
    expect(upload).not.toHaveProperty('url');
    const site = await storedDoc(
      websiteSource({
        entries: [{ loc: 'https://www.regjeringen.no/no/akt/' }],
        meta: names,
        fetchBody: async () => ({ bytes: page(head), contentType: 'text/html' }),
      }),
    );
    expect(site).toMatchObject({ type: 'website', url: 'https://www.regjeringen.no/no/akt/' });
    expect(site.id).not.toBe('other');
    expect(site.title).not.toBe('Forged');
  });
});
