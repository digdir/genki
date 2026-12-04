/**
 * Checks `docx-parts` 1 on Word files against Word's own XML (issue 1277):
 *
 *   npx tsx benchmarks/ingestion/blocks/parts/word/compare.ts <folder of .docx files> [--json <file>]
 *
 * The reference is read here from each file's XML, apart from the derivation: `styles.xml` (the
 * `basedOn` chain and outline levels), `footnotes.xml` and `endnotes.xml`, the `header*.xml` and
 * `footer*.xml` parts, and tracked changes (`w:ins` kept, `w:del`, `w:moveFrom` and `mc:Fallback`
 * dropped). It is the reference of the 3 December comparison of mammoth and Docling, ported from its
 * Python script. Word counts are multisets of lowercase `\w+` tokens.
 *
 * A pass, on the 19 files of that comparison (`sources.tsv`, `make_synthetic.py`): at least 783 of
 * 791 headings found at their level, at least 437 of 439 captions, every footnote and endnote a part
 * at its anchor (right after the paragraph or table its reference sits in), every header and footer text in the furniture layer and none in the body, and no
 * more body words lost than mammoth (0.31 %). Paragraphs in a table-of-contents style are furniture
 * by decision (issue 1277), so their words are left out of the body reference and counted apart.
 *
 * It imports `@genai/ingest` as built: run `npm run build -w packages/ingest` first.
 *
 * A dev script: it has no tests of its own.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { docxParts } from '@genai/ingest';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

const captionStyle = /caption|bildetekst|tabell-?tit|figur-?tit|figurtekst|tabelltekst|^kilde$/i;
const tocStyle = /^toc [1-9]$/i;

type Words = Map<string, number>;
const words = (text: string): Words => {
  const found: Words = new Map();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    found.set(word, (found.get(word) ?? 0) + 1);
  return found;
};
const add = (a: Words, b: Words) => {
  for (const [w, n] of b) a.set(w, (a.get(w) ?? 0) + n);
  return a;
};
const size = (a: Words) => [...a.values()].reduce((s, n) => s + n, 0);
/** What `ref` has that `got` lacks, as a count. */
const lost = (ref: Words, got: Words) =>
  [...ref].reduce((s, [w, n]) => s + Math.max(0, n - (got.get(w) ?? 0)), 0);
const norm = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).join(' ');

const elements = (node: Node): Element[] => {
  const found: Element[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling)
    if (c.nodeType === 1) found.push(c as Element);
  return found;
};
const descendants = function* (node: Node): Generator<Element> {
  for (const child of elements(node)) {
    yield child;
    yield* descendants(child);
  }
};
const isW = (e: Element, name: string) => e.namespaceURI === W && e.localName === name;
const attr = (e: Element | undefined, name: string) =>
  e && e.hasAttributeNS(W, name) ? e.getAttributeNS(W, name) : null;
const child = (e: Element | undefined, name: string) =>
  e ? elements(e).find((c) => isW(c, name)) : undefined;

const parse = (xml: string) =>
  new DOMParser({
    errorHandler: { warning: () => undefined, error: () => undefined },
  }).parseFromString(xml, 'application/xml').documentElement as Element;

/** A paragraph's text as Word shows it: `w:t` and tabs, never field codes or deleted text. */
const textOf = (p: Element) => {
  let text = '';
  for (const e of descendants(p)) {
    if (isW(e, 't')) text += e.textContent ?? '';
    else if (isW(e, 'tab')) text += ' ';
  }
  return text;
};

/** Removes tracked deletions, moves' old places and `mc:Fallback` copies, as Word shows the file. */
const shown = (root: Element) => {
  for (const e of [...descendants(root)])
    if (
      isW(e, 'del') ||
      isW(e, 'moveFrom') ||
      (e.namespaceURI === MC && e.localName === 'Fallback')
    )
      e.parentNode?.removeChild(e);
  return root;
};

interface Reference {
  heads: { text: string; level: number }[];
  captions: string[];
  notes: number;
  /** Each note's text, by its `native` (`footnote2`), and the text of the paragraph its reference sits in. */
  anchors: Map<string, string>;
  furniture: string[];
  body: Words;
  toc: Words;
}

const reference = async (zip: JSZip): Promise<Reference> => {
  const read = async (name: string) => {
    const file = zip.file(name);
    return file ? parse(await file.async('string')) : undefined;
  };
  const styles = new Map<string, { name: string; based: string | null; ol: number | null }>();
  for (const s of elements((await read('word/styles.xml')) ?? ({} as Node))) {
    if (!isW(s, 'style')) continue;
    const id = attr(s, 'styleId');
    const ol = attr(child(child(s, 'pPr'), 'outlineLvl'), 'val');
    if (id)
      styles.set(id, {
        name: (attr(child(s, 'name'), 'val') ?? id).toLowerCase(),
        based: attr(child(s, 'basedOn'), 'val'),
        ol: ol === null ? null : Number(ol),
      });
  }
  const chain = (id: string | null) => {
    const out: { name: string; ol: number | null }[] = [];
    for (let at = id, depth = 0; at && depth <= 20; depth++) {
      const s = styles.get(at);
      if (!s) break;
      out.push(s);
      at = s.based;
    }
    return out;
  };
  const document = shown((await read('word/document.xml')) as Element);
  const body = child(document, 'body') as Element;
  const inTable = new Set<Element>();
  for (const tbl of descendants(body))
    if (isW(tbl, 'tbl')) for (const p of descendants(tbl)) if (isW(p, 'p')) inTable.add(p);
  const ref: Reference = {
    heads: [],
    captions: [],
    notes: 0,
    anchors: new Map(),
    furniture: [],
    body: new Map(),
    toc: new Map(),
  };
  const noteTexts = new Map<string, string>();
  for (const kind of ['footnote', 'endnote'] as const) {
    const root = await read(`word/${kind}s.xml`);
    for (const n of root ? elements(root) : []) {
      if (
        !isW(n, kind) ||
        ['separator', 'continuationSeparator', 'continuationNotice'].includes(attr(n, 'type') ?? '')
      )
        continue;
      noteTexts.set(
        `${kind}:${attr(n, 'id')}`,
        [...descendants(n)]
          .filter((p) => isW(p, 'p'))
          .map(textOf)
          .join(' '),
      );
    }
  }
  for (const p of descendants(body)) {
    if (isW(p, 'footnoteReference') || isW(p, 'endnoteReference')) {
      const kind = isW(p, 'footnoteReference') ? 'footnote' : 'endnote';
      if ((noteTexts.get(`${kind}:${attr(p, 'id')}`) ?? '').trim()) {
        ref.notes += 1;
        let at: Node | null = p.parentNode;
        while (at && !(at.nodeType === 1 && isW(at as Element, 'p'))) at = at.parentNode;
        ref.anchors.set(`${kind}${attr(p, 'id')}`, at ? norm(textOf(at as Element)) : '');
      }
    }
    if (!isW(p, 'p')) continue;
    const t = textOf(p);
    const pPr = child(p, 'pPr');
    const sid = attr(child(pPr, 'pStyle'), 'val');
    const styleChain = chain(sid);
    const names = styleChain.map((s) => s.name);
    if (names.some((n) => tocStyle.test(n))) {
      add(ref.toc, words(t));
      continue;
    }
    add(ref.body, words(t));
    const own = attr(child(pPr, 'outlineLvl'), 'val');
    const ol = own !== null ? Number(own) : (styleChain.find((s) => s.ol !== null)?.ol ?? null);
    const hn = names.find((n) => /^heading [1-9]$/.test(n) || n === 'title');
    let level: number | null = null;
    if (hn === 'title' && ol === null) level = 0;
    else if (ol !== null) level = ol < 9 ? ol + 1 : null;
    else if (hn) level = Number(hn.slice(-1));
    if (level !== null && t.trim() && !inTable.has(p)) ref.heads.push({ text: t.trim(), level });
    else if (t.trim() && !inTable.has(p) && names.some((n) => captionStyle.test(n)))
      ref.captions.push(t.trim());
  }
  for (const name of Object.keys(zip.files).sort())
    if (/^word\/(header|footer)\d*\.xml$/.test(name)) {
      const root = await read(name);
      const text = root
        ? [...descendants(root)]
            .filter((p) => isW(p, 'p'))
            .map(textOf)
            .join(' ')
        : '';
      if (text.trim()) ref.furniture.push(text);
    }
  return ref;
};

const folder = process.argv[2];
if (!folder) {
  console.error('usage: compare.ts <folder of .docx files> [--json <file>]');
  process.exit(2);
}
const jsonAt = process.argv.indexOf('--json');
const rows: Record<string, unknown>[] = [];
const total = {
  heads: 0,
  same: 0,
  captions: 0,
  captionsFound: 0,
  notes: 0,
  notesAnchored: 0,
  furniture: 0,
  furnitureKept: 0,
  furnitureInBody: 0,
  bodyWords: 0,
  bodyLost: 0,
  withTocLost: 0,
  tocWords: 0,
  ms: 0,
};
for (const name of (await readdir(folder)).filter((f) => f.endsWith('.docx')).sort()) {
  const bytes = await readFile(join(folder, name));
  const ref = await reference(await JSZip.loadAsync(bytes));
  const t0 = performance.now();
  let units: Awaited<ReturnType<typeof docxParts>> = [];
  try {
    units = await docxParts(bytes);
  } catch (error) {
    console.log(JSON.stringify({ file: name, refused: (error as { reason?: string }).reason }));
  }
  const ms = performance.now() - t0;
  const parts = units.flatMap((u) => u.parts);
  const body = parts.filter((p) => p.layer === 'body');
  const furniture = parts.filter((p) => p.layer === 'furniture');
  // Headings: each reference heading by its text, in order, found as a heading at its level.
  const pool = new Map<string, number[]>();
  for (const p of body)
    if (p.kind === 'section_header' || p.kind === 'title')
      pool.set(norm(p.text), [
        ...(pool.get(norm(p.text)) ?? []),
        p.kind === 'title' ? 0 : (p.level ?? 0),
      ]);
  let same = 0;
  const off: string[] = [];
  for (const h of ref.heads) {
    const levels = pool.get(norm(h.text));
    const level = levels?.shift();
    if (level === h.level) same += 1;
    else off.push(`${h.level}->${level ?? 'none'}: ${h.text.slice(0, 50)}`);
  }
  const captionPool = body.filter((p) => p.kind === 'caption').map((p) => norm(p.text));
  let captionsFound = 0;
  for (const c of ref.captions) {
    const at = captionPool.indexOf(norm(c));
    if (at >= 0) {
      captionsFound += 1;
      captionPool.splice(at, 1);
    }
  }
  // A note is anchored when it is a footnote part in the body right after the part its reference
  // sits in (a paragraph, or the table that holds it), with only other notes between them.
  let notesAnchored = 0;
  for (const [i, p] of body.entries()) {
    const anchor = p.kind === 'footnote' ? ref.anchors.get(p.native ?? '') : undefined;
    if (anchor === undefined) continue;
    let j = i - 1;
    while (j >= 0 && body[j]?.kind === 'footnote') j -= 1;
    // Without spaces: the reference reads a no-break hyphen as nothing, the parts as a hyphen.
    const flat = (text: string) => text.replace(/ /g, '');
    if (flat(norm(body[j]?.text ?? '')).includes(flat(anchor))) notesAnchored += 1;
  }
  const furnitureWords = words(furniture.map((p) => p.text).join(' '));
  const bodyWords = words(body.map((p) => p.text).join(' '));
  const furnitureKept = ref.furniture.filter((f) => lost(words(f), furnitureWords) === 0).length;
  const furnitureInBody = furniture.filter(
    (p) =>
      (p.kind === 'page_header' || p.kind === 'page_footer') &&
      p.text.length > 12 &&
      body.some((b) => b.text === p.text),
  ).length;
  const bodyLost = lost(ref.body, bodyWords);
  // As the 3 December comparison counted mammoth: the table of contents in the reference, and in
  // the parts read, here from the furniture.
  const withToc = lost(add(new Map(ref.body), ref.toc), add(new Map(bodyWords), furnitureWords));
  const row = {
    file: name,
    headings: `${same}/${ref.heads.length}`,
    captions: `${captionsFound}/${ref.captions.length}`,
    notes: `${notesAnchored}/${ref.notes}`,
    furniture: `${furnitureKept}/${ref.furniture.length}`,
    bodyLost: `${bodyLost}/${size(ref.body)}`,
    tocWords: size(ref.toc),
    ms: Math.round(ms),
    headingsOff: off.slice(0, 8),
    lostWords: [...ref.body]
      .map(([w, n]) => [w, n - (bodyWords.get(w) ?? 0)] as const)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([w, n]) => `${w}:${n}`),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
  total.heads += ref.heads.length;
  total.same += same;
  total.captions += ref.captions.length;
  total.captionsFound += captionsFound;
  total.notes += ref.notes;
  total.notesAnchored += notesAnchored;
  total.furniture += ref.furniture.length;
  total.furnitureKept += furnitureKept;
  total.furnitureInBody += furnitureInBody;
  total.bodyWords += size(ref.body);
  total.bodyLost += bodyLost;
  total.withTocLost += withToc;
  total.tocWords += size(ref.toc);
  total.ms += ms;
}
const percent = (n: number, of: number) => `${((100 * n) / Math.max(1, of)).toFixed(2)} %`;
console.log(
  [
    `headings at their level  ${total.same} of ${total.heads}`,
    `captions                 ${total.captionsFound} of ${total.captions}`,
    `notes anchored           ${total.notesAnchored} of ${total.notes}`,
    `header and footer texts  ${total.furnitureKept} of ${total.furniture} in furniture, ${total.furnitureInBody} in the body`,
    `body words lost          ${total.bodyLost} of ${total.bodyWords} (${percent(total.bodyLost, total.bodyWords)})`,
    `table-of-contents words  ${total.tocWords}, furniture by decision`,
    `lost, contents included  ${total.withTocLost} of ${total.bodyWords + total.tocWords} (${percent(total.withTocLost, total.bodyWords + total.tocWords)})`,
    `time                     ${Math.round(total.ms)} ms`,
  ].join('\n'),
);
if (jsonAt > 0 && process.argv[jsonAt + 1])
  await writeFile(
    process.argv[jsonAt + 1] as string,
    `${JSON.stringify({ total, rows }, null, 1)}\n`,
  );
