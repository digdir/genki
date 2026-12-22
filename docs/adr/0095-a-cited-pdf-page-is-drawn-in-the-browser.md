# 0095 A cited PDF page is drawn in the browser, with the cited part's box

Status: proposed, 2026-12-22 (built for datasets whose PDFs are converted with Docling; not deployed yet)

Left: boxes on a PDF a person uploaded, which has no address an excerpt can name (ADR 0066); boxes in a frontend that loads the assembly from the API, which serves no pdf.js files; boxes on a table or paragraph over 20,000 characters, more than a read of parts returns; one viewer of our own for the whole PDF.

## Context

Dokumentvisning shows a cited PDF in the browser's own viewer, at the cited page (ADR 0066). Nothing shows where on the page the cited passage is, and the browser's viewer cannot be drawn over. The conversion parts hold each part's place as a box on its page (ADR 0055).

## Decision

- **An excerpt carries its places.** `sources[].excerpts[].regions` on `/v1` is a list of `{ page, box, start, end }`, one per conversion part and page: the box as fractions of the page from its top left, and the part's span of the excerpt's text in code points. It is optional: an excerpt without it is shown as before.
- **The places are read when the answer is made,** in `placeExcerpts` (`packages/strategy-agent-loop/src/place-excerpts.ts`), which `agent-loop`, `rag-single-shot` and the step flows' `answer` block share. It reads the parts of each published excerpt that has a PDF page, cited or not, through the same knowledge port and rights as the answer. An excerpt read around a hit takes its places from the parts that read returned. The answer waits at most 3 seconds for them, and a read that fails leaves the excerpt without places.
- **They are stored with the turn,** so an answer shows the places it was made from after the dataset has changed. A rewritten answer keeps its excerpts' places. Older answers get none.
- **A box round the whole page is no place.** `text-layer-parts` stores one for every part, so its PDFs are shown as before. A run of a table's rows takes the whole table's box, on every page the table is on.
- **The browser draws the page with pdf.js** (`pdfjs-dist`), from the PDF genki already serves. Dokumentvisning draws only the pages with a box to show: the box round the part that holds the footnote's words, or every part of the excerpt when the footnote names no words. When an `agent-loop` answer cites an excerpt with words first and then without, both footnotes get one number, so both show the first one's box. One button opens the whole PDF in the browser's own viewer, and one goes back.
- **What cannot be drawn is shown as before,** in the browser's viewer with the words to search for: no places, cited words in a part without a place, a PDF pdf.js cannot open, a page it cannot draw, or a file that stands still for 15 seconds with its tab in view. A small screen keeps its link.
- **The same file draws a document's parts** for those who manage a dataset (issue 1777, `packages/ui-blocks/src/document-parts`): it is given the PDF's bytes, which the portal or the console fetches with its login, in place of an address. It draws only the page in view, and only once the bytes have the `sha256` genki read.
- **One file may import pdf.js in the browser:** `packages/ui-blocks/src/document-view/pdfjs.ts`. The lint rule `pdfjs-only-where-a-pdf-is-read-or-drawn` refuses it everywhere else outside `packages/providers-*`. The library is loaded when a PDF with places is opened, never with the first page.
- **The app serves pdf.js's own files** under `/assets/pdfjs-<version>/` (`scripts/vite-pdfjs.ts`): the worker, the decoders and the fonts. The Content-Security-Policy is not loosened: WebAssembly stays blocked, and pdf.js uses the decoders it ships for that.

## Why

- **The browser, not a page image from the server.** Measured on 22 December 2026 on a development Mac: pdf.js drew pages of five Kudos PDFs, two of them scans, in 25 to 380 ms with the file served locally. Drawing in Node took 34 to 496 ms for the first of three text pages and 61 to 103 ms more for the PNG, with 213 to 264 MB of memory in the API's process, and needs a native canvas package (28 MB) that ADR 0076 leaves out. A page image also needs a route with a rights check of its own, and a cache.
- **pdf.js earns its place** (ADR 0076). A PDF is untrusted input, and drawing one is far more than a sliver to write. genki already reads PDFs with the same package in `packages/providers-documents`. It costs the reader about 133 kB for the library and 380 kB for the worker, compressed, the first time a cited page is drawn.
- **Places on the excerpt, not a route that looks them up.** The stored turn then says what the answer was made from, and the browser asks nothing more.
- **Spans, not the parts' text.** The frontend finds the box from the words it already has, and the text is sent once.

## Consequences

- A new way of publishing excerpts must send its records through `placeExcerpts`, or its excerpts have no boxes.
- Every frontend app that shows Dokumentvisning or a document's parts needs `pdfjsAssets()` in its Vite config. Without it, Dokumentvisning shows the browser's viewer, and the parts stand on a blank page. `scripts/vite-pdfjs.test.ts` checks it for the assistant, the portal and every app that imports the parts view.
- `pdfjs-dist` has the same version range in `packages/ui-blocks` and `packages/providers-documents`; `scripts/vite-pdfjs.test.ts` checks it.
- `scripts/cited-boxes.ts` scores the boxes against the words pdf.js finds in them. On 22 December 2026, over 368 boxes on 37 pages of ten Kudos PDFs converted with Docling 2.146.0 without OCR, 99.4 % of the words in a box were its part's, and 99.5 % of the parts' words were in their box.
- The same script checks each part's own frame and lists every miss: over 3,091 parts of 27 Kudos PDFs (22 December 2026), 98.3 % hold the same words inside the frame as in the part's text, and 1.5 % with the page upside down. A list item's number is not counted, since Docling stores it apart from the text; with it counted, 92.6 % do. The script fails under 95 %.
- Not measured: scanned pages read with OCR, PDFs near 50 MB, and drawing in Safari and Firefox.

## Verified by

- An excerpt carries the page and box of each part: `packages/contracts/src/excerpt-regions.test.ts` "a cited excerpt of a PDF made from Docling parts carries the page and box of each part"
- A box round the whole page is none: `packages/contracts/src/excerpt-regions.test.ts` "a box as large as the whole page counts as no box"
- A read around a hit: `packages/strategy-agent-loop/src/place-excerpts.test.ts` "an excerpt read around a hit takes its boxes from the parts it read"
- An answer never waits long or fails for its boxes: `packages/strategy-agent-loop/src/place-excerpts.test.ts` "leaves the answer as it is when the parts cannot be read, or not in time"
- The answer and the stored turn: `packages/adapter-openai/src/frontend-contract.test.ts` "an excerpt of a PDF carries its boxes in the answer and in the stored turn"
- Only the cited part is boxed: `packages/ui-blocks/src/document-view/cited-pages.test.tsx` "only the paragraph with the cited words is boxed, and only its pages show"
- The fallback: `packages/ui-blocks/src/document-view/cited-pages.test.tsx` "a PDF or a page that cannot be drawn shows the browser’s viewer with the search words"
- A turned or cropped page: `scripts/cited-boxes.test.ts` "a box lands on its paragraph"
- A part's frame holds its own words: `scripts/cited-boxes.test.ts` "holds the part’s own words, and does not with the page upside down"
- A changed PDF is not drawn under the old boxes: `packages/ui-blocks/src/document-parts/document-parts.test.tsx` "a PDF whose bytes changed since conversion is not drawn under the old boxes"
- The files pdf.js asks for: `scripts/vite-pdfjs.test.ts` "is asked for at the addresses the app serves, and the browser and the worker share a version"
