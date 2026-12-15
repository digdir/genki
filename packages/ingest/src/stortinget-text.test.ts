import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { htmlParts } from './html-parts.js';
import { partsSectionChunks } from './parts-section.js';
import {
  innstillingHtml,
  innstillingXmlHtml,
  questionHtml,
  stortingetCredit,
  StortingetTextRefused,
  type QuestionText,
} from './stortinget-text.js';

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, 'fixtures', 'stortinget', name), 'utf8');

const inns81 = {
  id: 'inns-202526-081s',
  session: '2025-2026',
  url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
};

/** Every heading of a written file, as [level, text]. */
const headings = (html: string) =>
  [...html.matchAll(/<h([1-6])>([^<]*)<\/h\1>/g)].map((m) => [Number(m[1]), m[2]] as const);

const titled = (cls: string, title: string, inner = '') =>
  `<div class='krnl_chapter ${cls}'><div class='strtngt_tittel'>${title}</div>${inner}</div>`;

/** A budget innstilling's nesting, four levels below its chapter, in Stortinget's HTML. */
const nestedHtml = `<!DOCTYPE html><html class='krnl strtngt'><head><title>Innst. 2 S (2024-2025)</title></head><body>
<div class='krnl_chapter strtngt_startseksjon'><span class='strtngt_navn'>Innst. 2 S</span><span class='strtngt_aar'>(2024–2025)</span>
<p class='strtngt_ingress'>Innstilling fra finanskomiteen om nasjonalbudsjettet 2025</p></div>
<div class='krnl_chapter strtngt_hovedseksjon'>
<div class='strtngt_kapittel num_ja'><div class='strtngt_tittel'>Rammeområde 1</div>
${titled('strtngt_seksjon2', 'Kap. 1', titled('strtngt_seksjon3', 'Post 01', titled('strtngt_seksjon4', 'Driftsutgifter', titled('strtngt_subsek5', 'Merknader', "<p class='strtngt_a'>Komiteen viser til forslaget.</p>"))))}
</div></div>
<div class='krnl_chapter strtngt_sluttseksjon'><div class='strtngt_komtilrading num_ja'><div class='strtngt_tittel'>Komiteens tilråding</div><p class='strtngt_a'>Komiteen rår Stortinget til å gjøre slikt vedtak.</p></div></div>
</body></html>`;

/** An innstilling from 2011-2012 in Stortinget's lowercase XML. */
const oldXml = `<?xml version="1.0" encoding="utf-8"?>
<innstilling id="Nr.12.2012">
  <front><titgrp><innst>Innst. 12 S</innst><aar>(2011–2012)</aar>
    <doktit>Innstilling til Stortinget fra kontroll- og konstitusjonskomiteen</doktit>
    <tit>Innstilling fra kontroll- og konstitusjonskomiteen om Riksrevisjonens årlige revisjon</tit></titgrp></front>
  <til>
    <a type="innrykk">Til Stortinget</a>
    <kapittel><tit>Sammendrag</tit><a type="innrykk">Riksrevisjonen har revidert <uth type="kursiv">regnskapene</uth> for 2010.</a></kapittel>
    <kapittel><tit>Komiteens merknader</tit><a type="innrykk">Komiteen slutter seg til vurderingen.</a>
      <liste type="strek"><pkt><a>Første punkt</a></pkt><pkt><a>Andre punkt</a></pkt></liste></kapittel>
    <komtilr><tit>Komiteens tilråding</tit><uttalelse><a>Komiteen rår Stortinget til å gjøre slikt vedtak:</a></uttalelse></komtilr>
  </til>
</innstilling>`;

describe("Stortinget's texts as HTML with headings", () => {
  it("an innstilling's HTML gets its title as h1 and h2 to h5 from its chapter and section nesting", () => {
    expect(headings(innstillingHtml(inns81, fixture('inns-202526-081s.html')))).toEqual([
      [1, 'Innst. 81 S (2025–2026)'],
      [2, 'Innledning'],
      [3, 'Bakgrunn'],
      [3, 'Konklusjonar'],
      [3, 'Overordna vurdering: Ikkje tilfredsstillande'],
      [3, 'Tilrådingar'],
      [2, 'Komiteens merknader'],
      [2, 'Komiteens tilråding'],
    ]);

    const nested = innstillingHtml(
      { id: 'inns-202425-002s', session: '2024-2025', url: inns81.url },
      nestedHtml,
    );
    expect(headings(nested)).toEqual([
      [1, 'Innst. 2 S (2024–2025)'],
      [2, 'Rammeområde 1'],
      [3, 'Kap. 1'],
      [4, 'Post 01'],
      [5, 'Driftsutgifter'],
      // Deeper than h5 stays h5.
      [5, 'Merknader'],
      [2, 'Komiteens tilråding'],
    ]);
    expect(nested).toContain('<p>Komiteen viser til forslaget.</p>');
    expect(nested).toContain('Innstilling fra finanskomiteen om nasjonalbudsjettet 2025');
  });

  it("an innstilling's XML from 2011-2016 gets the same headings from kapittel and tit", () => {
    const old = innstillingXmlHtml(
      { id: 'inns-201112-012', session: '2011-2012', url: inns81.url },
      oldXml,
    );
    expect(headings(old)).toEqual([
      [1, 'Innst. 12 S (2011–2012)'],
      [2, 'Sammendrag'],
      [2, 'Komiteens merknader'],
      [2, 'Komiteens tilråding'],
    ]);
    expect(old).toContain('<p>Riksrevisjonen har revidert regnskapene for 2010.</p>');
    expect(old).toContain('<ul><li>Første punkt</li><li>Andre punkt</li></ul>');
    expect(old).toContain('Innstilling fra kontroll- og konstitusjonskomiteen om Riksrevisjonens');

    // Stortinget's newer XML, in CamelCase, gives the outline its HTML gives.
    expect(headings(innstillingXmlHtml(inns81, fixture('inns-202526-081s.xml')))).toEqual(
      headings(innstillingHtml(inns81, fixture('inns-202526-081s.html'))),
    );
  });

  it("a CALS table in an innstilling's XML becomes one HTML table with its merged cells", () => {
    const xml = oldXml.replace(
      '</kapittel>',
      `<table frame="none"><tgroup cols="3"><colspec colnum="1" colname="c1"/><colspec colnum="2" colname="c2"/><colspec colnum="3" colname="c3"/>
<thead><row><entry>Kap.</entry><entry>Post</entry><entry>Kroner</entry></row></thead>
<tbody><row><entry namest="c1" nameend="c2"><a><uth type="fet">Rammeområde 7</uth></a></entry><entry>I</entry></row>
<row><entry morerows="1">600</entry><entry>01</entry><entry>1 000</entry></row>
<row><entry>21</entry><entry>2 000</entry></row></tbody></tgroup></table></kapittel>`,
    );

    const html = innstillingXmlHtml(
      { id: 'inns-201112-012', session: '2011-2012', url: inns81.url },
      xml,
    );

    expect(html.match(/<table>/g)).toHaveLength(1);
    expect(html).toContain('<thead><tr><th>Kap.</th><th>Post</th><th>Kroner</th></tr></thead>');
    expect(html).toContain('<tr><td colspan="2">Rammeområde 7</td><td>I</td></tr>');
    expect(html).toContain('<tr><td rowspan="2">600</td><td>01</td><td>1 000</td></tr>');
    expect(html).toContain('<tr><td>21</td><td>2 000</td></tr>');
  });

  it('the committee\'s proposed decision stays in its recommendation\'s section, its "vedtak:" as text', () => {
    for (const file of [
      innstillingHtml(inns81, fixture('inns-202526-081s.html')),
      innstillingXmlHtml(inns81, fixture('inns-202526-081s.xml')),
    ]) {
      expect(headings(file).map(([, t]) => t)).not.toContain('vedtak:');
      const chunks = partsSectionChunks(htmlParts(file), { splitMaxLength: 4000 });
      const recommendation = chunks.filter((c) => c.headingPath.at(-1) === 'Komiteens tilråding');
      expect(recommendation).toHaveLength(1);
      expect(recommendation[0]?.text).toContain('til å gjøre følgende');
      expect(recommendation[0]?.text).toContain('vedtak:');
      expect(recommendation[0]?.text).toContain('vedlegges protokollen');
    }
  });

  it("the lowercase XML's proposed decision stays in its recommendation's section too", () => {
    const xml = oldXml.replace(
      '</uttalelse></komtilr>',
      '</uttalelse><forslag-til-vedtak><tit>vedtak:</tit><vedtak><vedtakstekst><a>Dokumentet vedlegges protokollen.</a></vedtakstekst></vedtak></forslag-til-vedtak></komtilr>',
    );
    const file = innstillingXmlHtml(
      { id: 'inns-201112-012', session: '2011-2012', url: inns81.url },
      xml,
    );

    expect(headings(file).map(([, t]) => t)).not.toContain('vedtak:');
    const chunks = partsSectionChunks(htmlParts(file), { splitMaxLength: 4000 });
    const recommendation = chunks.filter((c) => c.headingPath.at(-1) === 'Komiteens tilråding');
    expect(recommendation).toHaveLength(1);
    expect(recommendation[0]?.text).toContain('vedtak:');
    expect(recommendation[0]?.text).toContain('vedlegges protokollen');
  });

  it('inline markup leaves no space before punctuation in headings, list items and table cells', () => {
    const xml = oldXml
      .replace('<tit>Sammendrag</tit>', '<tit>Om <uth>saken</uth>.</tit>')
      .replace('<pkt><a>Første punkt</a></pkt>', '<pkt><a>Første <uth>punkt</uth>.</a></pkt>')
      .replace(
        '</kapittel>',
        '<table><tgroup cols="1"><colspec colnum="1" colname="c1"/><tbody><row><entry><a>Sum <uth>alt</uth>.</a></entry></row></tbody></tgroup></table></kapittel>',
      );
    const file = innstillingXmlHtml(
      { id: 'inns-201112-012', session: '2011-2012', url: inns81.url },
      xml,
    );

    expect(file).toContain('<h2>Om saken.</h2>');
    expect(file).toContain('<li>Første punkt.</li>');
    expect(file).toContain('<td>Sum alt.</td>');
  });

  it('inline markup leaves no space before the punctuation after it', () => {
    for (const file of [
      innstillingHtml(inns81, fixture('inns-202526-081s.html')),
      innstillingXmlHtml(inns81, fixture('inns-202526-081s.xml')),
    ]) {
      expect(file).toContain('Jonas Andersen Sayed, viser til');
      expect(file).not.toMatch(/\w \./);
    }
  });

  it("a CALS table's spanspec merge becomes a colspan too", () => {
    const xml = oldXml.replace(
      '</kapittel>',
      `<table><tgroup cols="3"><colspec colnum="1" colname="c1"/><colspec colnum="2" colname="c2"/><colspec colnum="3" colname="c3"/>
<spanspec spanname="alle" namest="c1" nameend="c3"/>
<tbody><row><entry spanname="alle">Sum</entry></row><row><entry>a</entry><entry>b</entry><entry>c</entry></row></tbody></tgroup></table></kapittel>`,
    );

    const html = innstillingXmlHtml(
      { id: 'inns-201112-012', session: '2011-2012', url: inns81.url },
      xml,
    );

    expect(html).toContain('<tr><td colspan="3">Sum</td></tr>');
  });

  const q1779: QuestionText = {
    id: 104211,
    number: 1779,
    session: '2024-2025',
    title: 'Hvor stor andel av offentlige tjenester er digitale?',
    question: 'Hvor stor andel av statlige tjenester er heldigitale?',
    reasons: 'Regjeringen har mål om digitalisering.\nDet er uklart hvor langt man har kommet.',
    answer: 'Om lag 80 prosent av tjenestene er digitale.',
    askedBy: { name: 'Kari Nordmann', party: 'H' },
    to: { title: 'digitaliserings- og forvaltningsministeren' },
    answeredBy: { title: 'digitaliserings- og forvaltningsministeren' },
    onBehalfOf: null,
    dated: '2025-04-22T10:00:00.000Z',
    answered: '2025-04-30T10:00:00.000Z',
    url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=104211',
  };

  it("a written question's file is written from the tool's stored copy, with question, reasons and answer as sections", () => {
    const html = questionHtml(q1779);

    expect(headings(html)).toEqual([
      [
        1,
        'Skriftlig spørsmål nr. 1779 (2024-2025): Hvor stor andel av offentlige tjenester er digitale?',
      ],
      [2, 'Spørsmål'],
      [2, 'Begrunnelse'],
      [2, 'Svar'],
    ]);
    expect(html).toContain('<p>Regjeringen har mål om digitalisering.</p>');
    expect(html).toContain('<p>Det er uklart hvor langt man har kommet.</p>');
    expect(html).toContain('<p>Om lag 80 prosent av tjenestene er digitale.</p>');
    expect(html).toContain('Kari Nordmann (H)');
    expect(html).toContain('til digitaliserings- og forvaltningsministeren');
    // A question without reasons has no empty section.
    expect(headings(questionHtml({ ...q1779, reasons: null })).map(([, t]) => t)).not.toContain(
      'Begrunnelse',
    );
  });

  it('every file carries Stortinget as source and its NLOD 2.0 credit', () => {
    expect(stortingetCredit).toMatch(/Stortinget/);
    expect(stortingetCredit).toMatch(/NLOD\) 2\.0/);
    for (const file of [
      innstillingHtml(inns81, fixture('inns-202526-081s.html')),
      innstillingXmlHtml(inns81, fixture('inns-202526-081s.xml')),
      innstillingXmlHtml({ ...inns81, id: 'inns-201112-012' }, oldXml),
      questionHtml(q1779),
    ])
      expect(file).toContain(stortingetCredit);
  });

  it('parts-section keeps every chunk of Innst. 81 S within one section, with its heading path', () => {
    const file = innstillingHtml(inns81, fixture('inns-202526-081s.html'));
    const sections = headings(file).map(([, text]) => text as string);

    const chunks = partsSectionChunks(htmlParts(file), { splitMaxLength: 4000 });

    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.headingPath[0]).toBe('Innst. 81 S (2025–2026)');
      const own = chunk.headingPath.at(-1) as string;
      for (const other of sections)
        if (!chunk.headingPath.includes(other)) expect(chunk.text, own).not.toContain(`${other}\n`);
    }
    const remarks = chunks.find((c) => c.headingPath.at(-1) === 'Komiteens merknader');
    expect(remarks?.headingPath).toEqual(['Innst. 81 S (2025–2026)', 'Komiteens merknader']);
    expect(remarks?.text).toContain('Komiteen slutter seg til Riksrevisjonens vurdering');
  });

  it('an innstilling whose XML has an unclosed tag is refused, never read in part', () => {
    const torn = fixture('inns-202526-081s.xml').replace(/<\/[^>]+>\s*$/, '');
    expect(() => innstillingXmlHtml(inns81, torn)).toThrow(StortingetTextRefused);
    expect(() => innstillingXmlHtml(inns81, torn)).toThrow(/inns-202526-081s cannot be read/);
  });
});
