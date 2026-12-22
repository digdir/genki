// ADR 0095's boxes against pdf.js's words: `node --conditions=source --import tsx scripts/cited-boxes.ts <json> <pdfs>`
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { excerptRegions, type ExcerptRegion } from '../packages/contracts/src/excerpt-regions.ts';
import type { ConversionPart } from '../packages/port-knowledge/src/parts.ts';

export interface PageWord {
  text: string;
  /** Its middle, as fractions of the page from its top left. */
  x: number;
  y: number;
}

const wordsOf = (text: string) => text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every page's words with their places, as pdf.js draws the page. */
export const pdfWords = async (bytes: Uint8Array, pages: number[]) => {
  const { getDocument, Util } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: bytes, verbosity: 0 });
  const pdf = await task.promise;
  const found = new Map<number, PageWord[]>();
  for (const number of pages) {
    const page = await pdf.getPage(number);
    const view = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    const words = items.flatMap((item) => {
      if (!('str' in item) || !item.str.trim()) return [];
      // A run is one line of text: each word's place in it by its share of the characters.
      const along = (share: number, up: number) => {
        const point = [item.width * share, item.height * up] as [number, number];
        const [a, b, c, d, e, f] = item.transform as number[];
        const size = Math.hypot(a ?? 0, b ?? 0) || 1;
        const tall = Math.hypot(c ?? 0, d ?? 0) || 1;
        const at = [
          (e ?? 0) + (point[0] * (a ?? 0)) / size + (point[1] * (c ?? 0)) / tall,
          (f ?? 0) + (point[0] * (b ?? 0)) / size + (point[1] * (d ?? 0)) / tall,
        ];
        Util.applyTransform(at, view.transform);
        return { x: (at[0] ?? 0) / view.width, y: (at[1] ?? 0) / view.height };
      };
      return [...item.str.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
        text: m[0].normalize('NFKC'),
        ...along((m.index + m[0].length / 2) / item.str.length, 0.3),
      }));
    });
    found.set(number, words);
  }
  await task.destroy();
  return found;
};

/** The words of `a` that are not in `b`, each counted as often as it stands there. */
const without = (a: string[], b: string[]) => {
  const left = new Map<string, number>();
  for (const word of b) left.set(word, (left.get(word) ?? 0) + 1);
  return a.filter((word) => {
    const n = left.get(word) ?? 0;
    left.set(word, n - 1);
    return n <= 0;
  });
};
const shared = (a: string[], b: string[]) => a.length - without(a, b).length;

/** For one box: its words that are the part's, and the part's words that are in it. */
export const boxScore = (region: ExcerptRegion, text: string, words: PageWord[]) => {
  const [x0, y0, x1, y1] = region.box;
  const inside = words
    .filter((w) => w.x >= x0 && w.x <= x1 && w.y >= y0 && w.y <= y1)
    .map((w) => w.text);
  const wanted = wordsOf([...text].slice(region.start, region.end).join(''));
  return {
    inside: inside.length,
    wanted: wanted.length,
    matched: shared(inside, wanted),
    found: shared(wanted, inside),
  };
};

/** The regions of every part, each taken as an excerpt of its own. */
export const partRegions = (parts: ConversionPart[]) =>
  parts
    .filter((p) => p.layer === 'body' && p.text && p.regions.some((r) => r.box))
    .map((part) => {
      const units = part.regions.map((r) => r.unit);
      return {
        text: part.text,
        kind: part.kind,
        regions: excerptRegions(
          part.text,
          { parts: [part], units: units.map((unit) => ({ unit, kind: 'page' })) },
          { page: Math.min(...units), pageEnd: Math.max(...units) },
        ),
      };
    });

type PlacedPart = ReturnType<typeof partRegions>[number];
/** What a list numbers its items with, which Docling stores apart from the item's text. */
const listNumber = /^(?:\d+|\p{L}|[ivx]+)$/iu;
const letters = (words: string[]) => [...words.join('')].sort().join('');

/** The least share of the parts that must hold the same words inside their frame as in their text. */
export const leastSame = 0.95;

/** Whether a part's frames hold its own words, and the words that differ; `flip` turns the page upside down. */
export const partInFrame = (
  { text, kind, regions }: PlacedPart,
  words: Map<number, PageWord[]>,
  flip = false,
) => {
  const boxes = regions.map(({ page, box: [x0, y0, x1, y1] }) => ({
    page,
    box: flip ? [x0, 1 - y1, x1, 1 - y0] : [x0, y0, x1, y1],
  }));
  // A word in two of the part's own frames is one word.
  const inside = [...new Set(boxes.map((b) => b.page))].flatMap((page) =>
    (words.get(page) ?? [])
      .filter(({ x, y }) =>
        boxes.some(
          ({ page: on, box: [x0 = 0, y0 = 0, x1 = 0, y1 = 0] }) =>
            on === page && x >= x0 && x <= x1 && y >= y0 && y <= y1,
        ),
      )
      .map((w) => w.text),
  );
  const wanted = wordsOf(text);
  const extra = without(inside, wanted);
  const lost = without(wanted, inside);
  const numbered =
    kind === 'list_item' &&
    lost.length === 0 &&
    extra.length <= 4 &&
    extra.every((word) => listNumber.test(word));
  // A word pdf.js gives in two runs is the same letters.
  return { same: numbered || letters(extra) === letters(lost), extra, lost };
};

const main = async ([converted, pdfs]: string[]) => {
  if (!converted || !pdfs) throw new Error('give the folder of conversions and the folder of PDFs');
  const { doclingParts } = await import('../packages/ingest/src/docling-parts.ts');
  const parts = { all: 0, same: 0, flipped: 0 };
  const total = { boxes: 0, inside: 0, wanted: 0, matched: 0, found: 0 };
  const percent = (n: number, of: number) => (of ? `${((100 * n) / of).toFixed(1)} %` : '-');
  for (const name of readdirSync(converted).filter((f) => f.endsWith('.json'))) {
    const pdf = join(pdfs, name.replace(/json$/, 'pdf'));
    if (!existsSync(pdf)) continue;
    const conversion = doclingParts(JSON.parse(readFileSync(join(converted, name), 'utf8')));
    const placed = partRegions(conversion.units.flatMap((u) => u.parts));
    const pages = [...new Set(placed.flatMap((p) => p.regions.map((r) => r.page)))];
    const words = await pdfWords(new Uint8Array(readFileSync(pdf)), pages);
    const sum = { boxes: 0, inside: 0, wanted: 0, matched: 0, found: 0 };
    for (const part of placed) {
      const { same, extra, lost } = partInFrame(part, words);
      parts.all += 1;
      if (same) parts.same += 1;
      else
        console.log(
          `  miss  page ${part.regions[0]?.page}  ${part.kind}  in the frame only: ${extra.slice(0, 8).join(' ') || '-'}  in the text only: ${lost.slice(0, 8).join(' ') || '-'}  | ${part.text.slice(0, 60).replace(/\s+/g, ' ')}`,
        );
      if (partInFrame(part, words, true).same) parts.flipped += 1;
    }
    for (const { text, regions } of placed)
      for (const region of regions) {
        const score = boxScore(region, text, words.get(region.page) ?? []);
        if (process.env.VERBOSE && score.matched < 0.95 * score.inside)
          console.log(`  page ${region.page}`, region.box, score, text.slice(0, 80));
        sum.boxes += 1;
        for (const key of ['inside', 'wanted', 'matched', 'found'] as const) sum[key] += score[key];
      }
    for (const key of ['boxes', 'inside', 'wanted', 'matched', 'found'] as const)
      total[key] += sum[key];
    console.log(
      `${name.slice(0, 8)}  ${pages.length} pages  ${sum.boxes} boxes  in the box and the text ${percent(sum.matched, sum.inside)}  of the text in the box ${percent(sum.found, sum.wanted)}`,
    );
  }
  console.log(
    `all  ${total.boxes} boxes  ${total.inside} words  in the box and the text ${percent(total.matched, total.inside)}  of the text in the box ${percent(total.found, total.wanted)}`,
  );
  console.log(
    `${parts.all} parts  the same words in the frame ${percent(parts.same, parts.all)}  with the page upside down ${percent(parts.flipped, parts.all)}`,
  );
  if (
    parts.all === 0 ||
    parts.same / parts.all < leastSame ||
    parts.flipped / parts.all >= leastSame
  )
    process.exitCode = 1;
};

if (import.meta.main) await main(process.argv.slice(2));
