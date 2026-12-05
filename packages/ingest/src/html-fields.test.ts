import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { isSupportedSelector, labelFields, selectFields } from './html-fields.js';
import { pipelineSpec } from './pipeline-sources.js';
import { InMemoryBlobStore } from '@genai/port-blob';
import { uploadSource, websiteSource } from './sources.js';

/** A saved EØS note page from scripts/html-parts-check (issue 1306). */
const note = (name: string) =>
  gunzipSync(
    readFileSync(
      new URL(`../../../scripts/html-parts-check/fixtures/${name}.html.gz`, import.meta.url),
    ),
  );

const noteUrl = 'https://www.regjeringen.no/no/sub/eos-notatbasen/notatene/2022/sep/clp-nye-noter/';

const storedNote = async (
  name: string,
  rules: { labels?: Record<string, string>; select?: Record<string, string> },
) => {
  const bytes = note(name);
  const source = websiteSource({
    entries: [{ loc: noteUrl }],
    ...rules,
    fetchBody: async () => ({ bytes, contentType: 'text/html' }),
  });
  for await (const doc of source.documents()) return doc.stored([]) as Record<string, unknown>;
  throw new Error('no document');
};

const accepts = (source: Record<string, unknown>) =>
  pipelineSpec.safeParse({ name: 'EØS-notater', source }).success;

const site = { kind: 'website', sitemap: 'https://www.regjeringen.no/sitemap.xml' };

describe('labels and selectors as document fields', () => {
  it('a note keeps the CELEX number of its act', async () => {
    const doc = await storedNote('eos-clp-nye-noter', { labels: { celex: 'Celexnr.' } });
    expect(doc).toMatchObject({ url: noteUrl, type: 'website', celex: '32023R1434' });
  });

  it('a note keeps its ministry from its strong paragraph', async () => {
    const doc = await storedNote('eos-clp-nye-noter', {
      labels: { ministry: 'Hovedansvarlig(e) departement(er)' },
    });
    expect(doc.ministry).toBe('Klima- og miljødepartementet');
  });

  it('a labelled row gives its value as the field the pipeline names, from a table row, a dt/dd pair and a strong paragraph', () => {
    const html =
      '<table><tr><th>Celexnr.:</th><td> 32024R1689 </td></tr></table>' +
      '<dl><dt>Type  rettsakt</dt><dd>Forordning</dd></dl>' +
      '<p><strong>Spesialutvalg:</strong> Kommunikasjoner</p>';
    expect(
      labelFields(html, {
        celex: 'celexnr.',
        act_type: 'Type rettsakt:',
        committee: 'Spesialutvalg',
      }),
    ).toEqual({ celex: '32024R1689', act_type: 'Forordning', committee: 'Kommunikasjoner' });
  });

  it('a label with an empty value gives no field', async () => {
    const html =
      '<table><tr><td>KOM-nr.:</td><td>  </td></tr></table>' +
      '<p><strong>Dato sist behandlet i spesialutvalg:</strong> </p>';
    expect(
      labelFields(html, { com: 'KOM-nr.', handled: 'Dato sist behandlet i spesialutvalg' }),
    ).toEqual({});
    // A proposal's note has no Celexnr. row at all.
    const doc = await storedNote('eos-csam', { labels: { celex: 'Celexnr.' } });
    expect(doc).not.toHaveProperty('celex');
  });

  it('a CSS selector gives the text of its first matching element as a field', async () => {
    const doc = await storedNote('eos-csam', {
      select: { eea_stage: '.eos-sakstrinn li.selected' },
    });
    expect(doc.eea_stage).toBe('Foreløpig posisjonsnotat');
    expect(
      selectFields(
        '<div id="a"><span class="x y">første</span></div><span class="x">andre</span><p class="x">p</p>',
        { first: 'span.x', inside: '#a .y', tag: 'p', none: 'div.y' },
      ),
    ).toEqual({ first: 'første', inside: 'første', tag: 'p' });
  });

  it('a selector outside tag, class, id and descendant is refused when the pipeline is saved', () => {
    for (const selector of [
      'li.selected',
      '.eos-sakstrinn li.selected',
      '#main  ol > li',
      'ol>li',
    ]) {
      expect(isSupportedSelector(selector), selector).toBe(!selector.includes('>'));
    }
    for (const selector of [
      'a[href]',
      'li:first-child',
      'ul + p',
      'ul ~ p',
      '*',
      'a, b',
      '',
      ' ',
    ]) {
      expect(isSupportedSelector(selector), selector).toBe(false);
      expect(accepts({ ...site, select: { stage: selector } }), selector).toBe(false);
    }
    expect(accepts({ ...site, select: { eea_stage: '.eos-sakstrinn li.selected' } })).toBe(true);
    expect(accepts({ kind: 'upload', select: { eea_stage: 'li.selected' } })).toBe(true);
  });

  it('a label or selector name the source or search sets itself is refused', () => {
    for (const name of ['id', 'url', 'type', 'title', 'lastmod', 'fileUrl', 'headingPath']) {
      expect(accepts({ ...site, labels: { [name]: 'Celexnr.' } }), `labels ${name}`).toBe(false);
      expect(accepts({ kind: 'upload', select: { [name]: 'li' } }), `select ${name}`).toBe(false);
    }
    expect(accepts({ ...site, labels: { celex: 'Celexnr.' } })).toBe(true);
  });

  it('a field named twice across meta, labels and select is refused', () => {
    expect(accepts({ ...site, meta: ['celex'], labels: { celex: 'Celexnr.' } })).toBe(false);
    expect(accepts({ ...site, labels: { Stage: 'Status' }, select: { stage: 'li' } })).toBe(false);
    expect(accepts({ kind: 'upload', meta: ['stage'], select: { stage: 'li' } })).toBe(false);
    expect(
      accepts({
        ...site,
        meta: ['dc.date'],
        labels: { celex: 'Celexnr.' },
        select: { stage: 'li' },
      }),
    ).toBe(true);
  });
  it('an upload whose source lists labels but no meta keeps no canonical link as its url', async () => {
    const tenant = '991825827';
    const prefix = 'datasets/eos/uploads/';
    const blobs = new InMemoryBlobStore(() => new Date('2026-12-05T10:00:00Z'));
    await blobs.put(
      { tenant, path: `${prefix}notat.html` },
      new TextEncoder().encode(
        '<html><head><link rel="canonical" href="https://www.regjeringen.no/no/notat/"/></head>' +
          '<body><table><tr><td>Celexnr.:</td><td>32024R1689</td></tr></table></body></html>',
      ),
      'text/html',
    );
    const source = uploadSource({ blobs, tenant, prefix, labels: { celex: 'Celexnr.' } });
    for await (const doc of source.documents()) {
      const stored = doc.stored([]) as Record<string, unknown>;
      expect(stored.celex).toBe('32024R1689');
      expect(stored).not.toHaveProperty('url');
      return;
    }
    throw new Error('no document');
  });
});
