/**
 * Checks `html-parts` 1 on saved public pages against reference outlines (issue 1306):
 *
 *   npx tsx scripts/html-parts-check.ts [--chrome <path>]
 *
 * For each fixture in `scripts/html-parts-check/fixtures` (its URL and fetch date in
 * `sources.json`), a pass is: every heading of its outline found as a body heading at its level, no
 * body word that `htmlToPage` gives today missing from the parts, no furniture text of its outline
 * in a body part, and every part's `CssSelector`, run with `document.querySelector` in headless
 * Chrome on the saved page (scripts off, no network), selecting an element whose text contains the
 * part's text. Any miss fails the check. A page with a Markdown copy also lists the copy's headings
 * the parts do not have, for reading, not for the verdict.
 *
 * It imports `@genai/ingest` and `@genai/port-knowledge` as built: run `npm run build -w packages/ingest`
 * first (it builds the packages ingest needs), or it stops with `ERR_MODULE_NOT_FOUND`.
 *
 * A dev script: it has no tests of its own.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseFragment } from 'parse5';
import { htmlParts, htmlToPage } from '@genai/ingest';
import { conversionText, type ConversionPart } from '@genai/port-knowledge';

interface Source {
  name: string;
  file: string;
  url: string;
  fetched: string;
  markdown?: string;
}

interface Outline {
  headings: [number, string][];
  furniture: string[];
}

const folder = join(import.meta.dirname, 'html-parts-check', 'fixtures');
const chromeAt = (() => {
  const at = process.argv.indexOf('--chrome');
  return at === -1
    ? (process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    : process.argv[at + 1];
})();

const words = (text: string) =>
  text
    .normalize('NFC')
    .replaceAll('<br>', ' ')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * `htmlToPage`'s text with every character reference decoded: it decodes only six named ones today,
 * so `&aring;` on regjeringen.no stays as the word `aring`, which is not a word on the page.
 */
const decoded = (text: string) => {
  const node = parseFragment(text.replace(/</g, '&lt;'));
  return node.childNodes.map((n) => ('value' in n ? (n.value as string) : '')).join('');
};

/** The letters and digits of a text with nothing between them, to find words `htmlToPage` glued together. */
const letters = (text: string) => words(text).join('');
const flat = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Words of `a` missing from `b`, counted: a word twice in `a` and once in `b` is missing once. */
const missingWords = (a: string[], b: string[]) => {
  const have = new Map<string, number>();
  for (const w of b) have.set(w, (have.get(w) ?? 0) + 1);
  const missing: string[] = [];
  for (const w of a) {
    const n = have.get(w) ?? 0;
    if (n === 0) missing.push(w);
    else have.set(w, n - 1);
  }
  return missing;
};

/** What runs in the page: each part's selector, and whether its element has the part's text. */
const inPage = `(all) => {
  const flatten = (t) => t.normalize('NFC').replace(/\\s+/g, '');
  const wordsOf = (t) => t.normalize('NFC').match(/[\\p{L}\\p{N}]+/gu) ?? [];
  // A line break in a part is a space; the page's textContent has nothing there.
  return all.map((c) => {
    let element = null;
    try {
      element = document.querySelector(c.selector);
    } catch {
      return { seq: c.seq, found: false, contains: false, error: true };
    }
    if (!element) return { seq: c.seq, found: false, contains: false, error: false };
    const text = element.textContent ?? '';
    // A table's text is a Markdown table: its words, in its cells, are what must be there.
    const have = c.table ? wordsOf(text) : [];
    const contains = c.table
      ? c.words.every((w) => have.includes(w))
      : flatten(text).includes(flatten(c.text));
    return { seq: c.seq, found: true, contains, error: false };
  });
}`;

const read = async (file: string) =>
  new TextDecoder().decode(gunzipSync(await readFile(join(folder, file))));

const main = async () => {
  const sources = JSON.parse(await readFile(join(folder, 'sources.json'), 'utf8')) as Source[];
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ headless: true, executablePath: chromeAt });
  const context = await browser.newContext({ javaScriptEnabled: false });
  // The saved page only: nothing it names is fetched.
  await context.route('**/*', (route) =>
    route.request().url().startsWith('file:') ? route.continue() : route.abort(),
  );
  const pages = await mkdtemp(join(tmpdir(), 'html-parts-check-'));
  let failed = 0;
  try {
    for (const source of sources) {
      const html = await read(source.file);
      const outline = JSON.parse(
        await readFile(join(folder, `${source.name}.outline.json`), 'utf8'),
      ) as Outline;
      const units = htmlParts(html);
      const parts = units.flatMap((u) => u.parts);
      const body = parts.filter((p) => p.layer === 'body');
      const misses: string[] = [];

      for (const [level, text] of outline.headings)
        if (
          !body.some(
            (p) => p.kind === 'section_header' && p.level === level && flat(p.text) === flat(text),
          )
        )
          misses.push(`heading h${level} "${text}" not found at its level`);

      const partsText = conversionText(parts);
      const joined = letters(partsText);
      // A word htmlToPage glued across two blocks, such as `anskaffelsenVær`, is there as two.
      const lost = missingWords(words(decoded(htmlToPage(html).markdown)), words(partsText)).filter(
        (w) => !joined.includes(w),
      );
      if (lost.length > 0)
        misses.push(
          `${lost.length} body word(s) htmlToPage has are lost: ${lost.slice(0, 10).join(' ')}`,
        );

      for (const text of outline.furniture)
        for (const part of body)
          if (flat(part.text).includes(flat(text)))
            misses.push(`furniture "${text}" in body part ${part.seq}`);

      const saved = join(pages, source.file.replace(/\.gz$/, ''));
      await writeFile(saved, html);
      const page = await context.newPage();
      await page.goto(pathToFileURL(saved).href, { waitUntil: 'domcontentloaded' });
      const checks = parts.map((p: ConversionPart) => ({
        seq: p.seq,
        selector: p.regions[0]?.locator?.value ?? '',
        words: words(p.text),
        text: flat(p.text),
        table: p.kind === 'table',
      }));
      // As text: the script runner would add helpers to a function that the page does not have.
      const results = (await page.evaluate(`(${inPage})(${JSON.stringify(checks)})`)) as {
        seq: number;
        found: boolean;
        contains: boolean;
        error: boolean;
      }[];
      await page.close();
      for (const r of results)
        if (!r.found || !r.contains)
          misses.push(
            `part ${r.seq}: ${checks[r.seq]?.selector} ${
              r.error
                ? 'is not a valid selector'
                : r.found
                  ? 'selects an element without its text'
                  : 'selects nothing'
            }`,
          );

      const copy = source.markdown ? await read(source.markdown) : undefined;
      const copyHeadings = copy
        ? [...copy.matchAll(/^(#{1,6})\s+(.+?)\s*#*$/gm)].map(
            (m) => [m[1]?.length, flat(m[2] ?? '')] as const,
          )
        : [];
      const notInParts = copyHeadings.filter(
        ([level, text]) =>
          !body.some(
            (p) => p.kind === 'section_header' && p.level === level && flat(p.text) === text,
          ),
      );

      if (misses.length > 0) failed += 1;
      console.log(
        `${misses.length === 0 ? 'pass' : 'FAIL'} ${source.name}: ${units.length} units, ${body.length} body parts, ${
          parts.length - body.length
        } furniture, ${outline.headings.length} reference headings (${source.url}, fetched ${source.fetched})`,
      );
      for (const miss of misses.slice(0, 20)) console.log(`  miss: ${miss}`);
      if (misses.length > 20) console.log(`  … ${misses.length - 20} more`);
      if (copy)
        console.log(
          `  markdown copy: ${copyHeadings.length} headings, ${notInParts.length} not among the parts${
            notInParts.length ? `: ${notInParts.map(([l, t]) => `h${l} "${t}"`).join(', ')}` : ''
          }`,
        );
    }
  } finally {
    await browser.close();
    await rm(pages, { recursive: true, force: true });
  }
  console.log(
    failed === 0 ? `all ${0 + (await sourcesCount())} fixtures pass` : `${failed} fixture(s) fail`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
};

const sourcesCount = async () =>
  (JSON.parse(await readFile(join(folder, 'sources.json'), 'utf8')) as Source[]).length;

await main();
