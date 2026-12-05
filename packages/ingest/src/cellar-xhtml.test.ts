import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  adoptedActXhtml,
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

const version = { celex: '02024R1689-20260727', date: '2026-07-27' };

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
    const fixture = (name: string) =>
      gunzipSync(
        readFileSync(join(repo, 'scripts/html-parts-check/fixtures', `${name}.xhtml.gz`)),
      ).toString('utf8');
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
