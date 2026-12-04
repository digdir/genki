# 0087 Extracted figures show the source of every cell

Status: proposed, 2026-12-04 (built: the `deep-research` technique, `cell-check@1`, `research-figure@1`, `citations@1` over extracted figures, the figure's cell footnotes and «Ikke funnet», and the `cell-support` evaluator)

Left: a slot for the cell check's verifier, the plan's columns from a plan turn (ADR 0089) and a no-decrease publishing gate on `cell-support`, all for the integration lane, and figures in A2A, MCP and REST, as ADR 0085 leaves them.

## Context

A question such as «Lag en tabell over hva årsrapportene 2023 for Skatteetaten, Nav og Lånekassen sier om KI: tiltak, mål og resultater» asks for one row per document. `extract@1` already cites the excerpts each value came from, and `table@1` keeps them per cell, but nothing checked a cell against its excerpts, and the answer showed the table only as JSON beside the text. ADR 0085 draws a tool's data as a figure under the answer with the line «Laget av dataene fra kilden, ikke skrevet av kunstig intelligens». A table a model filled is not that, so the line would be false.

## Decision

- A figure has an `origin`: `data` (the default, a tool's own data, ADR 0085) or `extracted` (a model read it from the sources). An extracted figure carries `table.cites`: chunk ids by row index and column key (contract in `packages/contracts/src/figures.ts`).
- The `deep-research` technique (`apps/api/config/local/techniques/deep-research.yaml`, purpose `documents`) searches, ranks, takes up to `maxDocuments` documents from the ranked hits (`documents@1` with `chunks`), proposes the columns from the question, each named in bokmål and English, unless the owner set `columns` (with English names in `columnsEn`, in the same order), reads each document (`read-document@1`, top 8 excerpts by the question), extracts one row with a cited value per column (`extract@1`), checks the row (`cell-check@1`), builds the table (`table@1` with `labels` and `context`), writes a short cited summary over the checked excerpts (`synthesize@1`), and turns the table into a figure (`research-figure@1`) before `answer@1`. Presets: `standard` (20 documents) and `bred` (50).
- `cell-check@1` makes one verifier call per row, with each filled cell as a segment carrying the markers of its own excerpts and the verifier prompt of the agent loop. A cell is kept only when the verifier names one of its own excerpts as support, the rule of `verification: final`. Otherwise its value is emptied. It uses the `verifier` model role, else the primary model, so until the verifier slot is set the extractor's model checks its own cells. Only cites among the document's read excerpts are judged, and only excerpts the verifier was actually sent count as support. Labels are cut to 80 characters and the columns to 8; a value without a column label is emptied unchecked.
- `research-figure@1` gives a cell a value only with at least one cited excerpt, except the first column, which names the row's document. It names the documents it could not read in the figure's source line. The cells' excerpts join the answer's citations and sources, after the summary's own, so `/v1`, the stored message and the playground carry them like any cited excerpt.
- `citations@1` in `withGuarantees` also judges extracted figures, whatever the technique's purpose: a cell beyond the first column whose cites name no chunk in the run's sources is emptied and counted (`cells`), and a figure with no supported cell is dropped (`figures`). A figure with origin `data` passes through untouched.
- The figure draws a cell's excerpts as the answer's footnote marks. A mark opens the excerpt in «Kilder» through the answer's `onOpenCitation`; the citation index is the excerpt's footnote in the text when it has one, otherwise its place among the cell excerpts «Kilder» lists after the text's own. «Kilder» counts a cell's excerpts as cited, after the text's own (`withFigureCitations`). An emptied cell reads «Ikke funnet». The source line says «Hentet ut av KI fra kildene. Hver celle viser kilden.»
- `cell-support` is an opt-in evaluator for a test set: the share of an extracted table's filled cells that the claim-support judge finds supported by their own excerpts.

## Why

- A cell is a claim. Checking each against its own excerpts, and saying «Ikke funnet» rather than guessing, keeps the table to what the documents say (Elicit's extraction tables open each cell's quotes the same way).
- One verifier call per row, not per cell: 20 documents cost 20 calls, and the verifier sees the row's excerpts together.
- The check on the server, in `citations@1`, holds whatever a technique's steps do, as for the answer's text.

## Consequences

- A run of `deep-research` costs about one extraction and one check per document plus a summary: about 2.7 kr for 20 documents with a mini model for extraction and checking, about 5.5 kr with the service's larger model for all of it.
- `table@1` takes `labels` for columns known only at run time, each a string or a `{ nb, en }` map, with `labelsEn` for English names of string labels; a column `label` in its params may be a map too and `context: true` to give the checked excerpts as `chunks` and `contextDocs`; `documents@1` takes `chunks` to list the documents of ranked hits. Flows that use neither are unchanged.
- The figure's numbering of a cell's mark follows the answer's footnotes where the excerpt has one, and continues after the highest otherwise.
