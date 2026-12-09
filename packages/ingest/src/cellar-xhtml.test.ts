import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  adoptedActXhtml,
  CellarTextRefused,
  commissionXhtml,
  consolidatedActXhtml,
  euCredit,
  latestConsolidation,
  recitalsXhtml,
} from './cellar-xhtml.js';
import { htmlParts } from './html-parts.js';
import { partsSectionChunks } from './parts-section.js';

const repo = join(import.meta.dirname, '..', '..', '..');

const aiAct = {
  celex: '32024R1689',
  title: '32024R1689 Regulation (EU) 2024/1689 of the European Parliament and of the Council',
  date: '2024-06-13',
};

// The shape of an act in the Official Journal, as CELLAR serves it (trimmed from 32024R1689).
const ojAct = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Regulation</title></head><body>
<div class="eli-container">
  <div class="eli-main-title" id="tit_1">
    <p class="oj-doc-ti" id="d1e39-1-1">REGULATION (EU) 2024/1689 OF THE EUROPEAN PARLIAMENT AND OF THE COUNCIL</p>
  </div>
  <p class="oj-normal">Whereas:</p>
  <div class="eli-subdivision" id="rct_1"><table><col width="4%"/><tbody><tr>
    <td valign="top"><p class="oj-normal">(1)</p></td>
    <td valign="top"><p class="oj-normal">The purpose of this Regulation is to improve the functioning of the internal market.</p></td>
  </tr></tbody></table></div>
  <div class="eli-subdivision" id="rct_2"><table><tbody><tr>
    <td valign="top"><p class="oj-normal">(2)</p></td>
    <td valign="top"><p class="oj-normal">This Regulation should be applied in accordance with the values of the Union<span class="oj-super oj-note-tag">4</span>.</p></td>
  </tr></tbody></table></div>
  <div class="eli-subdivision" id="enc_1"><div id="cpt_I">
    <div class="eli-subdivision" id="art_1">
      <p class="oj-ti-art">Article 1</p>
      <div class="eli-title" id="art_1.tit_1"><p class="oj-sti-art">Subject matter</p></div>
      <div id="001.001"><p class="oj-normal">1.   The purpose of this Regulation is to improve the functioning of the internal market.</p></div>
    </div>
    <div class="eli-subdivision" id="art_26">
      <p class="oj-ti-art">Article 26</p>
      <div class="eli-title" id="art_26.tit_1"><p class="oj-sti-art">Obligations of deployers of high-risk AI systems</p></div>
      <div id="026.001"><p class="oj-normal">1.   Deployers of high-risk AI systems shall take appropriate technical and organisational measures.</p></div>
      <div id="026.002"><p class="oj-normal">2.   Deployers shall assign human oversight to natural persons &amp; bodies.</p></div>
    </div>
  </div></div>
  <div class="eli-container" id="anx_III">
    <p class="oj-doc-ti">ANNEX III</p>
    <p class="oj-doc-ti">High-risk AI systems referred to in Article 6(2)</p>
    <p class="oj-normal">High-risk AI systems pursuant to Article 6(2) are the AI systems listed in any of the following areas:</p>
  </div>
</div></body></html>`;

// The shape of a consolidated text (trimmed from 02024R1689-20260727): no recitals.
const consolidatedAct = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML//EN" "xhtml-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Consolidated TEXT: 32024R1689</title></head><body>
<p class="reference">02024R1689 — EN — 27.07.2026 — 001.001</p>
<p class="modref"><a href="http://publications.europa.eu/resource/celex/32026R1744" title="32026R1744: INSERTED">▼M1</a></p>
<div class="eli-subdivision" id="art_26">
  <p class="title-article-norm">Article 26</p>
  <div class="eli-title" id="art_26.tit_1"><p class="stitle-article-norm">Obligations of deployers of high-risk AI systems</p></div>
  <div class="norm"><span class="no-parag">1.  </span><div class="norm inline-element">Deployers of high-risk AI systems shall take measures, as amended in 2026.</div></div>
</div>
<div id="anx_III">
  <p class="title-annex-1">ANNEX III</p>
  <p class="title-annex-2">High-risk AI systems referred to in Article 6(2)</p>
  <p class="norm">The AI systems listed in any of the following areas, as amended.</p>
</div>
</body></html>`;

const h2s = (xhtml: string) =>
  [...xhtml.matchAll(/<h2(?: id="([^"]+)")?>([^<]*)<\/h2>/g)].map((m) => [m[1], m[2]]);

/** The text of the section under a heading, up to the next one. */
const sectionText = (xhtml: string, heading: string) =>
  xhtml.split(/<h2[^>]*>/).find((part) => part.startsWith(`${heading}</h2>`)) ?? '';

const fixture = (name: string) =>
  gunzipSync(
    readFileSync(join(repo, 'scripts/html-parts-check/fixtures', `${name}.xhtml.gz`)),
  ).toString('utf8');

const version = { celex: '02024R1689-20260727', date: '2026-07-27' };

const wine = {
  celex: '31977R0482',
  title: '31977R0482 Council Regulation (EEC) No 482/77 concluding an Agreement with Morocco',
  date: '1977-03-08',
};

// An act as CELLAR's 2015 converter wrote it, with no ids (trimmed from 31977R0482 and 31980D0391).
const oldAct = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>L_1977065EN.01000101.xml</title></head><body>
<table><col width="10%"/><tbody><tr>
  <td><p class="hd-date">11.3.1977</p></td><td><p class="hd-lg">EN</p></td>
  <td><p class="hd-ti">Official Journal of the European Communities</p></td><td><p class="hd-oj">L 65/1</p></td>
</tr></tbody></table>
<hr class="separator"/>
<p class="doc-ti" id="d1e39-1-1">COUNCIL REGULATION (EEC) No 482/77</p>
<p class="doc-ti">of 8 March 1977</p>
<p class="normal">THE COUNCIL OF THE EUROPEAN COMMUNITIES,</p>
<p class="normal">Whereas the Cooperation Agreement was signed on 27 April 1976<a id="ntc1-E0001" href="#ntr1-E0001"> (<span class="super">1</span>)</a>;</p>
<p class="normal">HAS ADOPTED THIS REGULATION:</p>
<p id="d1e89-1-1" class="ti-art">Article 1</p>
<p class="normal">The Agreement with the Kingdom of Morocco is hereby approved.</p>
<p id="d1e99-1-1" class="ti-art">Article 2</p>
<p class="normal">The President of the Council is authorized to designate the person empowered to sign.</p>
<p id="d1e111-1-1" class="ti-art">Article 3</p>
<p class="normal">This Regulation shall enter into force on the day following its publication.</p>
<div class="final">
  <p class="normal">This Regulation shall be binding in its entirety.</p>
  <div class="signatory"><p class="signatory">D. OWEN</p></div>
</div>
<hr class="doc-sep"/>
<p class="doc-ti" id="d1e32-28-1">ANNEX B. 3</p>
<p class="doc-ti">ANNEX CONCERNING REIMPORTATION IN THE SAME STATE</p>
<p class="normal">Goods exported may be reimported free of duties.</p>
<hr class="note"/>
<p class="note"><a id="ntr1-E0001" href="#ntc1-E0001">(<span class="super">1</span>)</a> OJ No L 141, 28. 5. 1976, p. 98.</p>
</body></html>`;

// A decision with one article, whose id is "art" alone and whose recitals have no ids (trimmed from 32007D0535).
const soleArticle = `<html xmlns="http://www.w3.org/1999/xhtml"><body>
<div class="eli-container">
  <div class="eli-main-title" id="tit_1"><p class="oj-doc-ti">COMMISSION DECISION of 10 July 2007</p></div>
  <div class="eli-subdivision" id="pbl_1">
    <p class="oj-normal">THE COMMISSION OF THE EUROPEAN COMMUNITIES,</p>
    <p class="oj-normal">Whereas:</p>
    <p class="oj-ti-grseq-1">A.   PROCEDURE</p>
    <p class="oj-normal">The complaint was withdrawn on 2 May 2007.</p>
  </div>
  <div class="eli-subdivision" id="enc_1">
    <div class="eli-subdivision" id="art">
      <p class="oj-ti-art">Sole Article</p>
      <p class="oj-normal">The anti-subsidy proceeding is hereby terminated.</p>
    </div>
  </div>
</div></body></html>`;

// A consolidated text as CELLAR's converter wrote it before article ids.
const oldConsolidated = `<html xmlns="http://www.w3.org/1999/xhtml"><body>
<p class="disclaimer">This text is meant purely as a documentation tool.</p>
<p class="title-doc-first">COUNCIL REGULATION (EEC) No 482/77</p>
<p class="title-article-norm">Article 1</p>
<p class="norm">The Agreement, as amended, is hereby approved.</p>
<p class="title-article-norm">Article 2</p>
<p class="norm">The amended rule applies.</p>
<p class="title-annex-1">ANNEX</p>
<p class="norm">The list of wines.</p>
</body></html>`;

describe('the XHTML a cellar source reads an act as', () => {
  it('an act is written with each recital block, article and annex as an h2 with its CELLAR id', () => {
    const xhtml = adoptedActXhtml(aiAct, ojAct);
    expect(h2s(xhtml)).toEqual([
      ['rct_1', 'Recitals 1 to 2'],
      ['art_1', 'Article 1: Subject matter'],
      ['art_26', 'Article 26: Obligations of deployers of high-risk AI systems'],
      ['anx_III', 'Annex III: High-risk AI systems referred to in Article 6(2)'],
    ]);
    expect(xhtml).toContain(
      '<p>1. Deployers of high-risk AI systems shall take appropriate technical and organisational measures.</p>',
    );
    expect(xhtml).toContain('natural persons &amp; bodies.');
    // A footnote marker is not part of the text.
    expect(xhtml).toContain('the values of the Union.');
    expect(xhtml).not.toMatch(/<h1\b/);
  });

  it("an act's text is read as HTML: named entities, a > inside an attribute and any character reference", () => {
    const tricky = ojAct
      .replace(
        'shall take appropriate technical',
        'shall take&mdash;as the act says&nbsp;&#x2014;appropriate technical',
      )
      .replace(
        '<p class="oj-ti-art">Article 26</p>',
        '<p class="oj-ti-art" title="a>b">Article 26</p>',
      )
      .replace('internal market.</p></div>', 'internal market &#1114112;.</p></div>');
    const xhtml = adoptedActXhtml(aiAct, tricky);
    expect(xhtml).toContain('shall take—as the act says —appropriate technical');
    expect(h2s(xhtml)).toContainEqual([
      'art_26',
      'Article 26: Obligations of deployers of high-risk AI systems',
    ]);
    expect(xhtml).toContain('internal market �.');
  });

  it('an amended act is its consolidated articles and annexes, dated, and its recitals as adopted', () => {
    const articles = consolidatedActXhtml({ ...aiAct, consolidated: version }, consolidatedAct);
    expect(h2s(articles).map(([id]) => id)).toEqual(['art_26', 'anx_III']);
    expect(articles).toContain('as amended in 2026');
    expect(articles).toContain('Consolidated text in force on 2026-07-27 (02024R1689-20260727)');
    expect(articles).not.toContain('not consolidated yet');

    const recitals = recitalsXhtml(aiAct, ojAct);
    expect(h2s(recitals).map(([id]) => id)).toEqual(['rct_1']);
    expect(recitals).not.toContain('Article 26');

    expect(latestConsolidation('32024R1689', ['02024R1689-20270101'], '2026-12-04')).toBe(
      undefined,
    );
    expect(
      latestConsolidation(
        '32024R1689',
        ['02024R1689-20250802', '02024R1689-20260727'],
        '2026-12-04',
      ),
    ).toEqual(version);
  });

  it('an act whose text has no CELLAR article ids is read by its own Article headings', () => {
    const xhtml = adoptedActXhtml(wine, oldAct);
    expect(h2s(xhtml)).toEqual([
      [undefined, 'Preamble'],
      [undefined, 'Article 1'],
      [undefined, 'Article 2'],
      [undefined, 'Article 3'],
      [undefined, 'ANNEX B. 3: ANNEX CONCERNING REIMPORTATION IN THE SAME STATE'],
    ]);
    expect(xhtml).toContain('<p>The Agreement with the Kingdom of Morocco is hereby approved.</p>');
    expect(xhtml).toContain(
      '<p>Whereas the Cooperation Agreement was signed on 27 April 1976;</p>',
    );
    expect(xhtml).toContain('<p>Goods exported may be reimported free of duties.</p>');
    // The page header, the closing formula, the signature and the footnotes are not part of an article.
    expect(xhtml).not.toMatch(/L 65\/1|binding in its entirety|D\. OWEN|OJ No L 141/);
  });

  it("a sole article with id art is read as the act's article", () => {
    const xhtml = adoptedActXhtml({ ...wine, celex: '32007D0535' }, soleArticle);
    expect(h2s(xhtml)).toEqual([
      [undefined, 'Preamble'],
      ['art', 'Sole Article'],
    ]);
    expect(xhtml).toContain('<p>The anti-subsidy proceeding is hereby terminated.</p>');
    expect(xhtml).toContain('<p>The complaint was withdrawn on 2 May 2007.</p>');
  });

  it('a consolidated text without CELLAR article ids is read by its own Article headings', () => {
    const xhtml = consolidatedActXhtml(
      { ...wine, consolidated: { celex: '01977R0482-19900101', date: '1990-01-01' } },
      oldConsolidated,
    );
    expect(h2s(xhtml)).toEqual([
      [undefined, 'Article 1'],
      [undefined, 'Article 2'],
      [undefined, 'ANNEX'],
    ]);
    expect(xhtml).toContain('<p>The amended rule applies.</p>');
    expect(xhtml).not.toContain('documentation tool');
  });

  it("an old amended act's recitals are read from the text before its first Article heading", () => {
    const xhtml = recitalsXhtml(wine, oldAct);
    expect(h2s(xhtml)).toEqual([[undefined, 'Preamble']]);
    expect(xhtml).toContain(
      '<p>Whereas the Cooperation Agreement was signed on 27 April 1976;</p>',
    );
    expect(xhtml).not.toContain('hereby approved');
  });

  it('a text with no Article heading is still refused as no_text', () => {
    const noArticles = `<html><body><p class="doc-ti">NOTICE</p><p class="normal">Only a notice.</p></body></html>`;
    expect(() => adoptedActXhtml(wine, noArticles)).toThrow(CellarTextRefused);
    expect(() =>
      consolidatedActXhtml(
        { ...wine, consolidated: { celex: '01977R0482-19900101', date: '1990-01-01' } },
        noArticles,
      ),
    ).toThrow(CellarTextRefused);
  });

  it("an agreement after an old act's articles is a section of its own, and its articles carry its title", () => {
    const withAgreement = oldAct.replace(
      '<hr class="doc-sep"/>',
      `<hr class="doc-sep"/>
<p class="doc-ti">COOPERATION AGREEMENT</p>
<p class="doc-ti">between the European Economic Community and the Kingdom of Morocco</p>
<p class="normal">HAVE AGREED AS FOLLOWS:</p>
<p class="ti-art">Article 1</p>
<p class="normal">The objective is trade.</p>
<hr class="doc-sep"/>`,
    );
    const xhtml = adoptedActXhtml(wine, withAgreement);
    const agreement =
      'COOPERATION AGREEMENT between the European Economic Community and the Kingdom of Morocco';
    expect(h2s(xhtml).map(([, text]) => text)).toEqual([
      'Preamble',
      'Article 1',
      'Article 2',
      'Article 3',
      agreement,
      `${agreement}: Article 1`,
      'ANNEX B. 3: ANNEX CONCERNING REIMPORTATION IN THE SAME STATE',
    ]);
    expect(sectionText(xhtml, agreement)).toContain('<p>HAVE AGREED AS FOLLOWS:</p>');
    expect(sectionText(xhtml, 'Article 1')).not.toContain('HAVE AGREED');
    expect(sectionText(xhtml, `${agreement}: Article 1`)).toContain(
      '<p>The objective is trade.</p>',
    );
  });

  it("an Article heading inside an old act's annex carries the annex's heading", () => {
    const withAnnexArticle = oldAct.replace(
      '<p class="normal">Goods exported may be reimported free of duties.</p>',
      `<p class="normal">Goods exported may be reimported free of duties.</p>
<p class="ti-art">Article 1</p>
<p class="normal">The annex applies to wine.</p>`,
    );
    const annex = 'ANNEX B. 3: ANNEX CONCERNING REIMPORTATION IN THE SAME STATE';
    const xhtml = adoptedActXhtml(wine, withAnnexArticle);
    expect(h2s(xhtml).map(([, text]) => text)).toEqual([
      'Preamble',
      'Article 1',
      'Article 2',
      'Article 3',
      annex,
      `${annex}: Article 1`,
    ]);
    expect(sectionText(xhtml, `${annex}: Article 1`)).toContain(
      '<p>The annex applies to wine.</p>',
    );
  });

  it('a quoted Article heading in an old amending act stays in the article that quotes it', () => {
    const amending = oldAct.replace(
      '<p class="normal">The Agreement with the Kingdom of Morocco is hereby approved.</p>',
      `<p class="normal">Regulation (EEC) No 100/76 is amended as follows:</p>
<p class="ti-art">‘Article 3</p>
<p class="normal">Wine shall be labelled.’</p>`,
    );
    const xhtml = adoptedActXhtml(wine, amending);
    expect(h2s(xhtml).map(([, text]) => text)).toEqual([
      'Preamble',
      'Article 1',
      'Article 2',
      'Article 3',
      'ANNEX B. 3: ANNEX CONCERNING REIMPORTATION IN THE SAME STATE',
    ]);
    expect(sectionText(xhtml, 'Article 1')).toContain('<p>‘Article 3</p>');
  });

  it("an old text's page header and title are left out of its preamble", () => {
    const preamble = sectionText(adoptedActXhtml(wine, oldAct), 'Preamble');
    expect(preamble).toContain('<p>THE COUNCIL OF THE EUROPEAN COMMUNITIES,</p>');
    for (const left of [
      '11.3.1977',
      '<p>EN</p>',
      'Official Journal of the European Communities',
      'L 65/1',
      'COUNCIL REGULATION (EEC) No 482/77',
      'of 8 March 1977',
    ])
      expect(preamble, left).not.toContain(left);
  });

  it("the Official Journal's L-series page header and its flag are left out of a preamble read by its own headings", () => {
    // The AI Act with its recital ids renamed, so its preamble is read by its own headings.
    const noRecitalIds = fixture('eu-32024R1689').replace(/id="rct_/g, 'id="x_');
    const xhtml = adoptedActXhtml(aiAct, noRecitalIds);
    const preamble = h2s(xhtml)
      .map(([, text]) => text as string)
      .filter((h) => h.startsWith('Preamble'))
      .map((h) => sectionText(xhtml, h))
      .join('');
    expect(preamble).toMatch(/^Preamble<\/h2>\n<p>THE EUROPEAN PARLIAMENT AND THE COUNCIL/);
    for (const left of ['[Image: European flag]', 'L series', '<p>2024/1689</p>', '12.7.2024'])
      expect(preamble, left).not.toContain(left);
  });

  it("the Official Journal's L-series header is left out of a preamble even when the text has no title", () => {
    const untitled = oldAct
      .replace(
        '<p class="hd-oj">L 65/1</p>',
        '<p class="hd-coll">L series</p><p class="hd-uniq">1977/482</p>',
      )
      .replace(/<p class="doc-ti"[^>]*>(?:COUNCIL REGULATION|of 8 March)[^<]*<\/p>/g, '');
    const preamble = sectionText(adoptedActXhtml(wine, untitled), 'Preamble');
    expect(preamble).toContain('<p>THE COUNCIL OF THE EUROPEAN COMMUNITIES,</p>');
    expect(preamble).not.toContain('L series');
    expect(preamble).not.toContain('1977/482');
  });

  it("a subtitle line right under an old act's ANNEX heading stays in the annex's text", () => {
    const annexed = oldAct.replace(
      '<p class="doc-ti">ANNEX CONCERNING REIMPORTATION IN THE SAME STATE</p>',
      '<p class="sti-art">Reimportation</p>',
    );
    const xhtml = adoptedActXhtml(wine, annexed);
    expect(h2s(xhtml).map(([, text]) => text)).toContain('ANNEX B. 3');
    expect(sectionText(xhtml, 'ANNEX B. 3')).toContain('<p>Reimportation</p>');
  });

  it('a footnote marker in an Official Journal text leaves no empty brackets behind', () => {
    const recitals = recitalsXhtml(aiAct, fixture('eu-32024R1689'));
    expect(recitals).toContain('The purpose of this Regulation is to improve');
    expect(recitals).not.toMatch(/\(\s*\)/);
  });

  it("an old article's subtitle with class sti-art joins its heading", () => {
    const subtitled = oldAct.replace(
      '<p id="d1e99-1-1" class="ti-art">Article 2</p>',
      '<p id="d1e99-1-1" class="ti-art">Article 2</p><p class="sti-art">Signature</p>',
    );
    expect(h2s(adoptedActXhtml(wine, subtitled)).map(([, text]) => text)).toContain(
      'Article 2: Signature',
    );
  });

  it('a preamble over 4,000 characters is split into Preamble, part 2 and on', () => {
    const whereas = Array.from(
      { length: 10 },
      (_, i) => `<p class="normal">Whereas reason ${i + 1} ${'is long '.repeat(120)};</p>`,
    ).join('\n');
    const long = oldAct.replace(
      '<p class="normal">HAS ADOPTED',
      `${whereas}\n<p class="normal">HAS ADOPTED`,
    );
    const headings = h2s(adoptedActXhtml(wine, long)).map(([, text]) => text);
    expect(headings.slice(0, 3)).toEqual(['Preamble', 'Preamble, part 2', 'Preamble, part 3']);
  });

  it("a Single Article heading is read as the act's article", () => {
    const single = oldAct
      .replace(
        '<p id="d1e89-1-1" class="ti-art">Article 1</p>',
        '<p class="ti-art">Single Article</p>',
      )
      .replace(/<p id="d1e99-1-1"[\s\S]*?(?=<div class="final">)/, '');
    expect(h2s(adoptedActXhtml(wine, single)).map(([, text]) => text)).toEqual([
      'Preamble',
      'Single Article',
      'ANNEX B. 3: ANNEX CONCERNING REIMPORTATION IN THE SAME STATE',
    ]);
  });

  it("a Commission file's title page and contents are left out when it has sections of its own", () => {
    const part = (sections: string[], opening: string[]) =>
      `<html><body>${opening.map((l) => `<p class="Normal">${l}</p>`).join('')}${sections
        .map(
          (h, i) =>
            `<p class="li Heading1"><span class="num">${i + 1}.</span><span>${h}</span></p><p class="li Heading2"><span>a.</span> <span>A sub-heading</span></p><p class="Normal">The communication.<span class="FootnoteReference">7</span></p>`,
        )
        .join('')}</body></html>`;
    const xhtml = commissionXhtml(
      { celex: '52025DC0290', title: '52025DC0290 State of the Digital Decade' },
      [
        part(['Introduction'], ['COMMUNICATION FROM THE COMMISSION', 'Contents']),
        part([], ['Germany continues to excel in semiconductors.']),
      ],
    );
    expect(xhtml).not.toContain('Contents');
    expect(xhtml).toContain('<h3>a. A sub-heading</h3>');
    expect(xhtml).not.toMatch(/communication\.7/);
    expect(xhtml).toContain(
      '<h2>File 2 of 2</h2>\n<p>Germany continues to excel in semiconductors.</p>',
    );
  });

  it('every file carries the licence and the EU credit, and nothing of the day it was read', () => {
    const files = [
      adoptedActXhtml(aiAct, ojAct),
      consolidatedActXhtml({ ...aiAct, consolidated: version }, consolidatedAct),
      recitalsXhtml(aiAct, ojAct),
      commissionXhtml({ celex: '52025DC0290', title: 'SDD' }, ['<p>Text.</p>']),
    ];
    expect(euCredit).toMatch(/^© European Union, https:\/\/eur-lex\.europa\.eu\//);
    expect(euCredit).toMatch(/Official Journal/);
    for (const file of files) {
      expect(file).toContain('© European Union, https://eur-lex.europa.eu/');
      expect(file).toContain('Licence: CC BY 4.0');
    }
    expect(adoptedActXhtml(aiAct, ojAct)).toBe(files[0]);
  });

  it('parts-section keeps every chunk of the AI Act within one article, with its heading path', () => {
    const files = [
      consolidatedActXhtml({ ...aiAct, consolidated: version }, fixture('eu-02024R1689-20260727')),
      recitalsXhtml(aiAct, fixture('eu-32024R1689')),
    ];
    const headings = h2s(files[0] as string).map(([, text]) => text as string);
    expect(headings.filter((h) => h.startsWith('Article ')).length).toBeGreaterThanOrEqual(113);
    expect(headings).toContain('Article 26: Obligations of deployers of high-risk AI systems');

    for (const file of files) {
      const own = h2s(file).map(([, text]) => text as string);
      const chunks = partsSectionChunks(htmlParts(file), { splitMaxLength: 4000 });
      const sectioned = chunks.filter((c) => c.headingPath.length > 0);
      // Only the file's opening lines, its title and credit, lie before the first heading.
      expect(chunks.length - sectioned.length).toBeLessThanOrEqual(1);
      for (const chunk of sectioned) {
        expect(chunk.headingPath).toHaveLength(1);
        const section = chunk.headingPath[0] as string;
        expect(own).toContain(section);
        for (const other of own)
          if (other !== section) expect(chunk.text, section).not.toContain(`${other}\n`);
      }
      expect(new Set(sectioned.map((c) => c.headingPath[0])).size).toBe(own.length);
    }
  });
});
