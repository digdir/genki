import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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

  it('inline markup inside a label or value adds no space, and block elements and br keep one', () => {
    const html =
      '<table><tr><td>Celex<span>nr.</span></td><td>32024<span>R1689</span></td></tr>' +
      '<tr><td>Rettsakter</td><td><p>Første</p><p>Andre</p>tredje<br>fjerde</td></tr></table>' +
      '<p><strong>Departementer:</strong> <a href="/kld">KLD</a>, <a href="/nfd">NFD</a></p>';
    expect(
      labelFields(html, { celex: 'Celexnr.', acts: 'Rettsakter', ministries: 'Departementer' }),
    ).toEqual({ celex: '32024R1689', acts: 'Første Andre tredje fjerde', ministries: 'KLD, NFD' });
    expect(
      selectFields('<li class="selected">Foreløpig <em>posisjons</em>notat</li>', {
        stage: 'li.selected',
      }),
    ).toEqual({ stage: 'Foreløpig posisjonsnotat' });
  });

  it('a colon after a strong label is not part of its value', () => {
    expect(
      labelFields(
        '<p><strong>Celexnr.</strong>: 32024R1689</p><p><b>KOM-nr.</b> :COM(2021)206</p>',
        {
          celex: 'Celexnr.',
          com: 'KOM-nr.',
        },
      ),
    ).toEqual({ celex: '32024R1689', com: 'COM(2021)206' });
  });

  it('a label or selector field the source or search sets itself is never read, even when a caller names it', () => {
    const html =
      '<table><tr><td>Lenke</td><td>https://x.example/</td></tr></table><a class="u">https://y.example/</a>';
    expect(labelFields(html, { fileUrl: 'Lenke', celex: 'Lenke' })).toEqual({
      celex: 'https://x.example/',
    });
    expect(selectFields(html, { url: 'a.u', link: 'a.u' })).toEqual({ link: 'https://y.example/' });
  });

  it('a meta list may repeat a name, as before labels and select', () => {
    expect(accepts({ kind: 'upload', meta: ['celex', 'CELEX'] })).toBe(true);
    expect(accepts({ ...site, meta: ['celex', 'celex'] })).toBe(true);
    expect(accepts({ ...site, meta: ['celex', 'CELEX'], labels: { Celex: 'Celexnr.' } })).toBe(
      false,
    );
  });

  it('labels or select naming one field twice in different case is refused', () => {
    expect(accepts({ ...site, labels: { celex: 'Celexnr.', CELEX: 'CELEX' } })).toBe(false);
    expect(accepts({ kind: 'upload', select: { Stage: 'li', stage: 'p' } })).toBe(false);
  });

  it('the API schema states the field name rule for labels and select keys', () => {
    const keyRules: unknown[] = [];
    JSON.stringify(z.toJSONSchema(pipelineSpec, { io: 'input' }), (key, value: unknown) => {
      if ((key === 'labels' || key === 'select') && typeof value === 'object' && value !== null)
        keyRules.push((value as { propertyNames?: unknown }).propertyNames);
      return value;
    });
    expect(keyRules.length).toBeGreaterThanOrEqual(4);
    for (const rule of keyRules)
      expect(rule).toMatchObject({ pattern: '^[A-Za-z][A-Za-z0-9_.:-]{0,63}$' });
  });

  it('a label or selector field name outside the name rules is refused with the rule', () => {
    const result = pipelineSpec.safeParse({
      name: 'EØS-notater',
      source: { ...site, labels: { '1celex': 'Celexnr.' } },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toEqual([
      expect.stringContaining('a field name such as celex'),
    ]);
    const reserved = pipelineSpec.safeParse({
      name: 'EØS-notater',
      source: { kind: 'upload', select: { url: 'a' } },
    });
    expect(reserved.error?.issues.map((i) => i.message)).toEqual([
      expect.stringContaining('a field the source or search sets'),
    ]);
  });

  it('a b label counts as a strong label', () => {
    expect(
      labelFields('<p><b>Spesialutvalg</b> Kommunikasjoner</p>', { c: 'Spesialutvalg' }),
    ).toEqual({ c: 'Kommunikasjoner' });
  });

  it('the first row with a value wins', () => {
    const html =
      '<table><tr><td>Celexnr.</td><td> </td></tr><tr><td>Celexnr.</td><td>32024R1689</td></tr>' +
      '<tr><td>Celexnr.</td><td>32019R0001</td></tr></table>';
    expect(labelFields(html, { celex: 'Celexnr.' })).toEqual({ celex: '32024R1689' });
  });

  it('a value over 2,000 characters gives no field', () => {
    const long = 'x'.repeat(2001);
    const html = `<table><tr><td>Lang</td><td>${long}</td></tr><tr><td>Grense</td><td>${'y'.repeat(2000)}</td></tr></table><p class="l">${long}</p>`;
    expect(labelFields(html, { long: 'Lang', edge: 'Grense' })).toEqual({ edge: 'y'.repeat(2000) });
    expect(selectFields(html, { long: 'p.l' })).toEqual({});
  });

  it('whitespace inside a value is collapsed', () => {
    const html = '<dl><dt>Status</dt><dd>\n  Under   behandling\t i EU \n</dd></dl>';
    expect(labelFields(html, { status: 'Status' })).toEqual({ status: 'Under behandling i EU' });
    expect(selectFields(html, { status: 'dd' })).toEqual({ status: 'Under behandling i EU' });
  });

  it('text in a template, script or style is not read', () => {
    const html =
      '<template><table><tr><td>Celexnr.</td><td>32019R0001</td></tr></table></template>' +
      '<table><tr><td>Celexnr.</td><td>32024R1689<script>var x = 1;</script><style>td{}</style></td></tr></table>' +
      '<template><li class="s">Mal</li></template><li class="s">Ekte</li>';
    expect(labelFields(html, { celex: 'Celexnr.' })).toEqual({ celex: '32024R1689' });
    expect(selectFields(html, { stage: 'li.s' })).toEqual({ stage: 'Ekte' });
  });

  it('a selector takes the first matching element that has text', () => {
    expect(
      selectFields(
        '<li class="s"> </li><li class="s">Posisjonsnotat</li><li class="s">Annet</li>',
        {
          stage: 'li.s',
        },
      ),
    ).toEqual({ stage: 'Posisjonsnotat' });
  });

  it('labels and select each take 1 to 32 names', () => {
    const names = (n: number, value: string) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, value]));
    for (const key of ['labels', 'select'] as const) {
      expect(accepts({ ...site, [key]: {} }), `${key} 0`).toBe(false);
      expect(accepts({ ...site, [key]: names(1, 'li') }), `${key} 1`).toBe(true);
      expect(accepts({ kind: 'upload', [key]: names(32, 'li') }), `${key} 32`).toBe(true);
      expect(accepts({ kind: 'upload', [key]: names(33, 'li') }), `${key} 33`).toBe(false);
    }
  });

  it('a label or selector over 200 characters is refused', () => {
    expect(accepts({ ...site, labels: { a: 'x'.repeat(200) } })).toBe(true);
    expect(accepts({ ...site, labels: { a: 'x'.repeat(201) } })).toBe(false);
    expect(accepts({ ...site, labels: { a: '   ' } })).toBe(false);
    const selector = (n: number) => `li${'.c'.repeat((n - 2) / 2)}`;
    expect(selector(200)).toHaveLength(200);
    expect(accepts({ ...site, select: { a: selector(200) } })).toBe(true);
    expect(accepts({ ...site, select: { a: `${selector(200)}x` } })).toBe(false);
  });
});
