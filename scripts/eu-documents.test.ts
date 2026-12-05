import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { htmlMeta, htmlParts, partsSectionChunks, pipelineSpec } from '@genai/ingest';
import { knowledgeCatalog } from '@genai/port-knowledge';
import { datasetFields } from '../apps/api/src/config-routes.ts';
import { InMemoryConfigEntryStore } from '../apps/api/src/config-store.ts';
import {
  InMemoryExecutionStore,
  InMemoryIngestionBackend,
  IngestionService,
  type JobRunStore,
} from '../apps/api/src/ingestion.ts';
import {
  actFiles,
  commissionFiles,
  documentFiles,
  euCredit,
  fileNameOf,
  latestConsolidation,
  readEuList,
  type EuFile,
  type EuListLine,
  type Fetcher,
} from './eu-documents.ts';

const repo = join(import.meta.dirname, '..');

const aiAct: EuListLine = {
  celex: '32024R1689',
  name: 'AI Act',
  type: 'act',
  licence: 'CC BY 4.0',
  why: 'The AI Act: rules for public bodies that use high-risk AI.',
};
const aiActMeta = {
  eli: 'http://data.europa.eu/eli/reg/2024/1689/oj',
  date: '2024-06-13',
  title: 'Regulation (EU) 2024/1689 of the European Parliament and of the Council',
};

// The shape of an act in the Official Journal, as CELLAR serves it (trimmed from 32024R1689).
const ojAct = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Regulation</title></head><body>
<div class="eli-container">
  <div class="eli-main-title" id="tit_1">
    <p class="oj-doc-ti" id="d1e39-1-1">REGULATION (EU) 2024/1689 OF THE EUROPEAN PARLIAMENT AND OF THE COUNCIL</p>
    <p class="oj-doc-ti">of 13 June 2024</p>
    <p class="oj-doc-ti">laying down harmonised rules on artificial intelligence (Artificial Intelligence Act)</p>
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
    <p class="oj-ti-section-1">CHAPTER I</p>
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
<p class="title-doc-first">REGULATION (EU) 2024/1689 OF THE EUROPEAN PARLIAMENT AND OF THE COUNCIL</p>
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

const fakeCellar =
  (
    pages: Record<string, { status?: number; body: string; location?: string }>,
    sparql: unknown,
  ): Fetcher =>
  async (url, init) => {
    const headers = (location?: string) => ({
      get: (name: string) => (name.toLowerCase() === 'location' ? (location ?? null) : null),
    });
    if (url.startsWith('https://publications.europa.eu/webapi/rdf/sparql'))
      return { status: 200, headers: headers(), text: async () => JSON.stringify(sparql) };
    const page = pages[url];
    if (!page || !(init?.headers?.Accept ?? '').includes('application/xhtml+xml'))
      return { status: 404, headers: headers(), text: async () => 'not found' };
    return {
      status: page.status ?? 200,
      headers: headers(page.location),
      text: async () => page.body,
    };
  };

const binding = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { type: 'literal', value: v }]));

const sparqlFor = (
  consolidations: string[],
  amendedBy: string[] = [],
  inForce: Record<string, string | string[]> = {},
) => ({
  head: { vars: [] },
  results: {
    // One row per combination, as SPARQL answers: an act with several dates is on several rows.
    bindings: (consolidations.length ? consolidations : ['']).flatMap((cons) =>
      (amendedBy.length ? amendedBy : ['']).flatMap((amending) =>
        [inForce[amending] ?? ''].flat().map((date) =>
          binding({
            ...aiActMeta,
            ...(cons ? { cons } : {}),
            ...(amending ? { amended_by: amending } : {}),
            ...(date ? { amended_in_force: date } : {}),
          }),
        ),
      ),
    ),
  },
});

const celexUrl = (celex: string) => `https://publications.europa.eu/resource/celex/${celex}`;

const amendedCellar = () =>
  fakeCellar(
    {
      [celexUrl('32024R1689')]: { body: ojAct },
      [celexUrl('02024R1689-20260727')]: { body: consolidatedAct },
    },
    sparqlFor(
      ['02024R1689-20240712', '02024R1689-20260727', '02024R1689-20270101'],
      ['32026R1744'],
    ),
  );

const h2s = (xhtml: string) =>
  [...xhtml.matchAll(/<h2(?: id="([^"]+)")?>([^<]*)<\/h2>/g)].map((m) => [m[1], m[2]]);

const fileNamed = (files: EuFile[], name: string) => {
  const file = files.find((f) => f.name === name);
  if (!file) throw new Error(`no file ${name} in ${files.map((f) => f.name).join(', ')}`);
  return file;
};

const sdd: EuListLine = {
  celex: '52025DC0290',
  name: 'State of the Digital Decade 2025',
  type: 'communication',
  licence: 'CC BY 4.0',
  why: 'State of the Digital Decade 2025, on digital public services.',
};

const commissionPart = (
  sections: { heading: string; paragraphs: string[] }[],
  opening = ['COMMUNICATION FROM THE COMMISSION', 'Contents', '1. Introduction'],
) =>
  `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body><div class="contentWrapper">
  ${opening.map((line) => `<p class="Normal">${line}</p>`).join('\n')}
  ${sections
    .map(
      (s, i) =>
        `<p id="_Toc${i}" class="li Heading1"><span class="num">${i + 1}.</span><span>${s.heading}</span></p>
         <p class="li Heading2"><span>a.</span> <span>A sub-heading</span></p>
         ${s.paragraphs.map((p) => `<p class="Normal">${p}<span class="FootnoteReference">7</span></p>`).join('\n')}`,
    )
    .join('\n')}
</div></body></html>`;

const choices = (count: number) => `<html><body><ul><li title="manifestation">m<ul>
  ${Array.from(
    { length: count },
    (_, i) =>
      `<li title="item"><a href="http://publications.europa.eu/resource/cellar/abc.0001.03/DOC_${count - i}">x</a><ul><li title="stream_order" id="streamOrder">${count - i}</li></ul></li>`,
  ).join('\n')}
</ul></li></ul></body></html>`;

const severalFiles = (count: number) =>
  fakeCellar(
    {
      [celexUrl('52025DC0290')]: { status: 300, body: choices(count) },
      ...Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `https://publications.europa.eu/resource/cellar/abc.0001.03/DOC_${i + 1}`,
          { body: commissionPart([{ heading: `Part ${i + 1}`, paragraphs: [`File ${i + 1}.`] }]) },
        ]),
      ),
    },
    { head: { vars: [] }, results: { bindings: [binding({ date: '2025-06-16' })] } },
  );

const options = { today: '2026-12-04', pauseMs: 0 };

describe('the EU documents list', () => {
  it('a list line without CELEX, name, type, licence or why is refused, and so is a CELEX listed twice', () => {
    const line = {
      celex: '32024R1689',
      name: 'AI Act',
      type: 'act',
      licence: 'CC BY 4.0',
      why: 'The AI Act.',
    };
    const listOf = (lines: unknown[]) => JSON.stringify(lines);
    expect(readEuList(listOf([line]))).toHaveLength(1);
    for (const field of ['celex', 'name', 'type', 'licence', 'why']) {
      const without = Object.fromEntries(Object.entries(line).filter(([k]) => k !== field));
      expect(() => readEuList(listOf([without])), field).toThrow(/line 1 is refused/);
    }
    expect(() => readEuList(listOf([line, { ...line, why: 'Again.' }]))).toThrow(
      /names 32024R1689 twice/,
    );
    expect(() => readEuList(listOf([{ ...line, files: ['Austria', 'Austria'] }]))).toThrow(
      /refused/,
    );
  });

  it('the reviewed list in the repo starts with the five lines of the starter list', () => {
    const list = readEuList(readFileSync(join(repo, 'scripts/eu-documents/list.yaml'), 'utf8'));
    expect(list.map((l) => l.celex)).toEqual([
      '32024R1689',
      '32023R2854',
      '52025DC0290',
      '52025SC0290',
      '52025SC0294',
    ]);
    expect(list.find((l) => l.celex === '52025DC0290')?.files).toHaveLength(29);
    expect(list.find((l) => l.celex === '52025SC0294')?.files).toHaveLength(27);
  });
});

describe('EU acts', () => {
  it('an act is written with each recital block, article and annex as an h2 with its CELLAR id', () => {
    const [file, ...rest] = actFiles({ line: aiAct, meta: aiActMeta, original: ojAct });
    expect(rest).toEqual([]);
    expect(h2s(file?.xhtml ?? '')).toEqual([
      ['rct_1', 'Recitals 1 to 2'],
      ['art_1', 'Article 1: Subject matter'],
      ['art_26', 'Article 26: Obligations of deployers of high-risk AI systems'],
      ['anx_III', 'Annex III: High-risk AI systems referred to in Article 6(2)'],
    ]);
    expect(file?.xhtml).toContain(
      '<p>1. Deployers of high-risk AI systems shall take appropriate technical and organisational measures.</p>',
    );
    expect(file?.xhtml).toContain('natural persons &amp; bodies.');
    // A footnote marker is not part of the text.
    expect(file?.xhtml).toContain('the values of the Union.');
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
    const [file] = actFiles({ line: aiAct, meta: aiActMeta, original: tricky });
    // A no-break space is a space like any other in the text.
    expect(file?.xhtml).toContain('shall take—as the act says —appropriate technical');
    expect(h2s(file?.xhtml ?? '')).toContainEqual([
      'art_26',
      'Article 26: Obligations of deployers of high-risk AI systems',
    ]);
    expect(file?.xhtml).toContain('internal market \ufffd.');
  });

  it('a file is named by its short name and CELEX, with no h1', () => {
    expect(fileNameOf(aiAct)).toBe('AI-Act-32024R1689.xhtml');
    expect(fileNameOf(aiAct, 'recitals')).toBe('AI-Act-recitals-32024R1689.xhtml');
    expect(fileNameOf(sdd, 'short country report for Austria')).toBe(
      'State-of-the-Digital-Decade-2025-short-country-report-for-Austria-52025DC0290.xhtml',
    );
    const [file] = actFiles({ line: aiAct, meta: aiActMeta, original: ojAct });
    expect(file?.name).toBe('AI-Act-32024R1689.xhtml');
    expect(file?.xhtml).not.toMatch(/<h1\b/);
    expect(file?.xhtml).toContain(
      'Regulation (EU) 2024/1689 of the European Parliament and of the Council',
    );
  });

  it('an amended act is read in its latest consolidated version, labelled with the date it is consolidated to', async () => {
    const files = await documentFiles(aiAct, { fetch: amendedCellar(), ...options });
    const articles = fileNamed(files, 'AI-Act-32024R1689.xhtml').xhtml;
    expect(articles).toContain('as amended in 2026');
    expect(articles).not.toContain('appropriate technical and organisational measures');
    expect(articles).toContain('Consolidated text in force on 2026-07-27 (02024R1689-20260727)');
    expect(htmlMeta(articles, ['consolidated_to']).fields).toEqual({
      consolidated_to: '2026-07-27',
    });
    expect(latestConsolidation('32024R1689', ['02024R1689-20270101'], '2026-12-04')).toBe(
      undefined,
    );
  });

  it('an amended act is written as two files: articles and annexes linked to the consolidated text, recitals linked to the act as adopted', async () => {
    const files = await documentFiles(aiAct, { fetch: amendedCellar(), ...options });
    expect(files.map((f) => f.name)).toEqual([
      'AI-Act-32024R1689.xhtml',
      'AI-Act-recitals-32024R1689.xhtml',
    ]);
    const [articles, recitals] = files.map((f) => f.xhtml) as [string, string];
    expect(h2s(articles).map(([id]) => id)).toEqual(['art_26', 'anx_III']);
    expect(h2s(recitals).map(([id]) => id)).toEqual(['rct_1']);
    expect(htmlMeta(articles, []).canonical).toBe(
      'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02024R1689-20260727',
    );
    expect(htmlMeta(recitals, []).canonical).toBe('https://eur-lex.europa.eu/eli/reg/2024/1689/oj');
    expect(recitals).not.toContain('consolidated_to');
  });

  it('an amended act whose consolidated text is missing is refused, not read as adopted', async () => {
    const missing = fakeCellar(
      { [celexUrl('32024R1689')]: { body: ojAct } },
      sparqlFor(['02024R1689-20260727'], ['32026R1744']),
    );
    await expect(documentFiles(aiAct, { fetch: missing, ...options })).rejects.toThrow(
      /02024R1689-20260727 could not be read/,
    );
    const none = fakeCellar(
      { [celexUrl('32024R1689')]: { body: ojAct } },
      sparqlFor([], ['32026R1744']),
    );
    await expect(documentFiles(aiAct, { fetch: none, ...options })).rejects.toThrow(
      /no consolidated version in force/,
    );
    const unreadable = fakeCellar(
      {
        [celexUrl('32024R1689')]: { body: ojAct },
        [celexUrl('02024R1689-20260727')]: { body: '<html><body><p>Nothing.</p></body></html>' },
      },
      sparqlFor(['02024R1689-20260727'], ['32026R1744']),
    );
    await expect(documentFiles(aiAct, { fetch: unreadable, ...options })).rejects.toThrow(
      /has no articles/,
    );
  });
});

describe('acts CELLAR serves in parts or late', () => {
  it('an act CELLAR serves as several files is refused, not cut to its first file', async () => {
    const twoFiles = (celex: string, body: string) => ({
      [celexUrl(celex)]: { status: 300, body: choices(2) },
      'https://publications.europa.eu/resource/cellar/abc.0001.03/DOC_1': { body },
      'https://publications.europa.eu/resource/cellar/abc.0001.03/DOC_2': { body },
    });
    const adopted = fakeCellar(twoFiles('32024R1689', ojAct), sparqlFor([]));
    await expect(documentFiles(aiAct, { fetch: adopted, ...options })).rejects.toThrow(
      /CELLAR serves 2 files for 32024R1689/,
    );
    const consolidated = fakeCellar(
      {
        [celexUrl('32024R1689')]: { body: ojAct },
        ...twoFiles('02024R1689-20260727', consolidatedAct),
      },
      sparqlFor(['02024R1689-20260727'], ['32026R1744']),
    );
    await expect(documentFiles(aiAct, { fetch: consolidated, ...options })).rejects.toThrow(
      /CELLAR serves 2 files for 02024R1689-20260727/,
    );
  });

  it('an amended act whose latest consolidated text is older than an amending act in force is refused', async () => {
    const cellar = (inForce: Record<string, string | string[]>) =>
      fakeCellar(
        {
          [celexUrl('32024R1689')]: { body: ojAct },
          [celexUrl('02024R1689-20260727')]: { body: consolidatedAct },
        },
        sparqlFor(['02024R1689-20240712', '02024R1689-20260727'], Object.keys(inForce), inForce),
      );
    // The amending act in force on the day the consolidated text is dated to: read.
    await expect(
      documentFiles(aiAct, { fetch: cellar({ '32026R1744': '2026-07-27' }), ...options }),
    ).resolves.toHaveLength(2);
    // An amending act not yet in force on the day of the run does not stop it.
    await expect(
      documentFiles(aiAct, {
        fetch: cellar({ '32026R1744': '2026-07-27', '32027R0001': '2027-03-01' }),
        ...options,
      }),
    ).resolves.toHaveLength(2);
    // An amending act whose later part applies from a date that has passed: refused too.
    await expect(
      documentFiles(aiAct, {
        fetch: cellar({ '32026R1744': ['2026-07-27', '2026-10-01', '2027-08-02'] }),
        ...options,
      }),
    ).rejects.toThrow(/32026R1744 has amended 32024R1689 since 2026-10-01/);
    // An amending act in force after the latest consolidated text: refused, not read as current.
    await expect(
      documentFiles(aiAct, {
        fetch: cellar({ '32026R1744': '2026-07-27', '32026R2001': '2026-09-01' }),
        ...options,
      }),
    ).rejects.toThrow(
      /32026R2001 has amended 32024R1689 since 2026-09-01, but its latest consolidated version 02024R1689-20260727 is dated 2026-07-27/,
    );
  });
});

describe('fetching from CELLAR', () => {
  it('CELLAR is read over https only, even where it links or redirects to http', async () => {
    const fetched: string[] = [];
    const cellar = fakeCellar(
      {
        // CELLAR answers its https address with a redirect to the http address of the file.
        [celexUrl('32024R1689')]: {
          status: 303,
          body: '',
          location: 'http://publications.europa.eu/resource/cellar/abc.0006.03/DOC_1',
        },
        'https://publications.europa.eu/resource/cellar/abc.0006.03/DOC_1': { body: ojAct },
      },
      sparqlFor([]),
    );
    const files = await documentFiles(aiAct, {
      fetch: (url, init) => {
        fetched.push(url);
        return cellar(url, init);
      },
      ...options,
    });
    expect(files).toHaveLength(1);
    expect(fetched).toHaveLength(3);
    for (const url of fetched) expect(url).toMatch(/^https:\/\/publications\.europa\.eu\//);
    const elsewhere = fakeCellar(
      { [celexUrl('32024R1689')]: { status: 303, body: '', location: 'https://example.org/act' } },
      sparqlFor([]),
    );
    await expect(documentFiles(aiAct, { fetch: elsewhere, ...options })).rejects.toThrow(
      /redirects 32024R1689 to https:\/\/example\.org\/act/,
    );
  });
});

describe('Commission documents', () => {
  it('a document CELLAR serves as several files is written file by file, and refused when the count differs from the list', async () => {
    const named = { ...sdd, files: [null, 'annex', 'short country report for Austria'] };
    const files = await documentFiles(named, { fetch: severalFiles(3), ...options });
    expect(files.map((f) => f.name)).toEqual([
      'State-of-the-Digital-Decade-2025-52025DC0290.xhtml',
      'State-of-the-Digital-Decade-2025-annex-52025DC0290.xhtml',
      'State-of-the-Digital-Decade-2025-short-country-report-for-Austria-52025DC0290.xhtml',
    ]);
    expect(files.map((f) => h2s(f.xhtml)[0]?.[1])).toEqual(['1. Part 1', '1. Part 2', '1. Part 3']);
    expect(files[2]?.xhtml).toContain(
      'State of the Digital Decade 2025, short country report for Austria',
    );
    await expect(documentFiles(named, { fetch: severalFiles(4), ...options })).rejects.toThrow(
      /names 3 files for 52025DC0290, but CELLAR serves 4/,
    );
  });

  it("a Commission file's title page and contents are left out when it has sections of its own", () => {
    const [withSections, without] = commissionFiles({
      line: { ...sdd, files: [null, 'Germany'] },
      meta: {},
      parts: [
        commissionPart([{ heading: 'Introduction', paragraphs: ['The communication.'] }]),
        commissionPart([], ['Germany continues to excel in semiconductors.']),
      ],
    });
    expect(withSections?.xhtml).not.toContain('Contents');
    expect(withSections?.xhtml).toContain('<h3>a. A sub-heading</h3>');
    expect(withSections?.xhtml).not.toMatch(/communication\.7/);
    expect(without?.xhtml).toContain('Germany continues to excel in semiconductors.');
  });
});

describe('every EU file', () => {
  const all = async () => [
    ...(await documentFiles(aiAct, { fetch: amendedCellar(), ...options })),
    ...(await documentFiles(
      { ...sdd, files: [null, 'annex'] },
      { fetch: severalFiles(2), ...options },
    )),
  ];

  it('every file carries the licence and the EU credit', async () => {
    const files = await all();
    expect(files).toHaveLength(4);
    expect(euCredit).toMatch(/^© European Union, https:\/\/eur-lex\.europa\.eu\//);
    expect(euCredit).toMatch(/converted for search/i);
    expect(euCredit).toMatch(/Official Journal/);
    for (const file of files) {
      expect(file.xhtml, file.name).toContain('© European Union, https://eur-lex.europa.eu/');
      expect(file.xhtml, file.name).toContain('Licence: CC BY 4.0');
    }
  });

  it('every file carries its celex, eli, document_type, consolidated_to and licence as meta tags and its EUR-Lex page as canonical link', async () => {
    const names = ['celex', 'eli', 'document_type', 'consolidated_to', 'licence'];
    const metas = (await all()).map((f) => htmlMeta(f.xhtml, names));
    expect(metas).toEqual([
      {
        fields: {
          celex: '32024R1689',
          eli: aiActMeta.eli,
          document_type: 'act',
          consolidated_to: '2026-07-27',
          licence: 'CC BY 4.0',
        },
        canonical: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02024R1689-20260727',
      },
      {
        fields: {
          celex: '32024R1689',
          eli: aiActMeta.eli,
          document_type: 'act',
          licence: 'CC BY 4.0',
        },
        canonical: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
      },
      ...[1, 2].map(() => ({
        fields: { celex: '52025DC0290', document_type: 'communication', licence: 'CC BY 4.0' },
        canonical: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:52025DC0290',
      })),
    ]);
  });

  it('a re-run with nothing changed writes the same bytes', async () => {
    const first = await all();
    const later = await documentFiles(aiAct, {
      fetch: amendedCellar(),
      today: '2026-12-31',
      pauseMs: 0,
    });
    expect(later).toEqual(first.slice(0, 2));
    expect((await all()).map((f) => f.xhtml)).toEqual(first.map((f) => f.xhtml));
    for (const file of first) expect(file.xhtml).not.toContain('2026-12-04');
  });
});

describe('the AI Act through parts-section', () => {
  const fixture = (name: string) =>
    gunzipSync(
      readFileSync(join(repo, 'scripts/html-parts-check/fixtures', `${name}.xhtml.gz`)),
    ).toString('utf8');

  it('parts-section keeps every chunk of the AI Act within one article, with its heading path', () => {
    const files = actFiles({
      line: aiAct,
      meta: aiActMeta,
      original: fixture('eu-32024R1689'),
      consolidated: {
        celex: '02024R1689-20260727',
        date: '2026-07-27',
        xhtml: fixture('eu-02024R1689-20260727'),
      },
    });
    const articles = fileNamed(files, 'AI-Act-32024R1689.xhtml').xhtml;
    const headings = h2s(articles).map(([, text]) => text as string);
    expect(headings.filter((h) => h.startsWith('Article ')).length).toBeGreaterThanOrEqual(113);
    expect(headings).toContain('Article 26: Obligations of deployers of high-risk AI systems');

    for (const file of files) {
      const own = h2s(file.xhtml).map(([, text]) => text as string);
      const chunks = partsSectionChunks(htmlParts(file.xhtml), { splitMaxLength: 4000 });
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

describe("the dataset in Digdir's organisation", () => {
  const request = (name: string) =>
    JSON.parse(readFileSync(join(repo, 'scripts/eu-documents', name), 'utf8')) as Record<
      string,
      unknown
    >;
  const datasetFilters = knowledgeCatalog.shape.datasets.element.shape.filters;

  /** The pipeline saved as the API saves it, into a dataset on the knowledge database. */
  const savePipeline = (spec: Record<string, unknown>) =>
    new IngestionService({
      store: new InMemoryConfigEntryStore(),
      executions: new InMemoryExecutionStore(),
      backend: new InMemoryIngestionBackend(),
      jobs: {
        runsAsJobs: () => true,
        runs: { start: async () => ({ ok: false }) } as unknown as JobRunStore,
      },
    }).save({
      scope: '991825827',
      dataset: '991825827/eu-documents',
      id: 'eu-documents',
      spec,
      by: 'kari',
      reason: 'Oppretter EU-dokumentene',
    });

  it('the dataset and pipeline request files are accepted as the API reads them', async () => {
    const dataset = datasetFields.parse(request('dataset.json'));
    expect(dataset).toMatchObject({
      id: 'eu-documents',
      searchScope: 'all',
      filters: { celex: 'multiselect', document_type: 'multiselect' },
    });
    expect(datasetFilters.parse(dataset.filters)).toEqual(dataset.filters);
    expect(dataset.description).toContain('© European Union, https://eur-lex.europa.eu/');
    const { id, ...spec } = request('pipeline.json');
    expect(id).toBe('eu-documents');
    expect(pipelineSpec.parse(spec)).toMatchObject({
      source: {
        kind: 'upload',
        meta: ['celex', 'eli', 'document_type', 'consolidated_to', 'licence'],
      },
      chunking: { strategy: { kind: 'parts-section' } },
    });
    const saved = await savePipeline(spec);
    expect(saved.ok ? [] : saved.errors).toEqual([]);
  });

  it('a request file the API would refuse fails this test too', async () => {
    const spec = request('pipeline.json');
    delete spec.id;
    expect(datasetFilters.safeParse({ celex: 'multi-select' }).success).toBe(false);
    // Search phrases are refused on the knowledge database by the save, not by the schema.
    const phrases = { ...spec, phrases: { model: 'gpt-4.1-mini' } };
    expect(pipelineSpec.safeParse(phrases).success).toBe(true);
    expect((await savePipeline(phrases)).ok).toBe(false);
  });
});
