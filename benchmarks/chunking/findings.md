# Chunking from conversion parts: what to build for Kudos

Research on the frozen Kudos sample, 1 and 2 Dec 2026. Every number comes from this research. Rounds 1 and 2 were scored before the tie-break fix; round 3 and its correction section are after it.

**Decided on 2 Dec:** the reranker goes first, then the section chunker (`way-forward.md`).

## Read this first: two ways the research differs from production

1. **The full-text half joined the question's words with OR; production requires every word.**
   - With a vector half, the platform's hybrid search uses `websearch_to_tsquery` (`packages/providers-pgvector/src/read-functions.ts:236-237`).
   - The OR form (`plainto_tsquery` with `&` replaced by `|`) applies only to a text-only search (line 241).
   - Every hybrid number in rounds 1 to 3 used OR.
   - Rescored with AND (no reranker, small), so production's form gives these results, expected page first:

     | Test set                             |  pages | section-L3+ctx | Difference [95 % interval] |
     | ------------------------------------ | -----: | -------------: | -------------------------: |
     | First set, train and validation (53) | 21.7 % |         39.6 % |          +17.9 [6.6, 30.2] |
     | Generated set, natural (87)          | 36.8 % |         46.0 % |          +9.2 [-1.1, 19.5] |
     | Generated set, specific (41)         | 22.0 % |         41.5 % |          +19.5 [4.9, 34.1] |

   - Right document first on the natural questions: 77.0 % for pages, 81.6 % for sections.
   - **With AND, hybrid is about level with vector search alone,** or slightly better (generated natural, pages: 36.8 against 34.5 %).
   - **So the round 3 finding "hybrid 10 % against vector only 35 %" does not describe production.** It came from the OR form.
2. **The reranker saw a different list than the service's.**
   - The research sent Cohere the first **50** hits of the OR hybrid search, each with its whole embedded text (context line and chunk).
   - The service reranks the first **40** hits, each sent as "Title: …", the metadata headers and at most **2,000** characters, head and tail (`packages/retrieval/src/config.ts:96-98`, `packages/retrieval/src/pipeline.ts:185-197`).
   - So the reranker figures, such as "pages + Cohere about 60 %" and "sections + Cohere about 75 %", show the size of the gain, not what the service will measure. Issue https://github.com/digdir/genki/issues/1235 measures it in the service.

The sections below keep their original numbers, with these two differences.

## Round 3: the generated test set confirms it (with the OR full-text half)

Test set `testset-kudos-gen.json` (see `handover.md` for how it was made).

**Setup:**

- 711 documents: the 561 sample plus the 150 question sources.
- Train and validation only: 87 natural and 41 specific questions. **The 91 holdout cases were not read.**
- Hybrid search with the context line in the full-text half, scored as before.
- **Baseline:** pages, hybrid with the OR full-text half, no reranker. **Not today's setup:** production's hybrid requires every word, and with that pages score 36.8 % expected page first on the natural questions, not 10.3 % (top of `findings.md`).
- Differences are paired, with 95 % bootstrap intervals.

**Expected page first (recall@1)**, natural questions (87):

| Setup                           |      Small | Difference to pages (small) |      Large | Difference to pages (large) |
| ------------------------------- | ---------: | --------------------------: | ---------: | --------------------------: |
| pages, hybrid (OR)              |     10.3 % |                             |      8.0 % |                             |
| section-L3+ctx, hybrid          |     11.5 % |            +1.1 [-5.7, 8.0] |     14.9 % |           +6.9 [-2.3, 16.1] |
| pages + Cohere Pro              |     59.8 % |          +49.4 [39.1, 59.8] |     67.8 % |          +59.8 [48.3, 70.1] |
| section-L3+ctx + Cohere Fast    |     71.3 % |          +60.9 [50.6, 71.3] |     78.2 % |          +70.1 [59.8, 79.3] |
| **section-L3+ctx + Cohere Pro** | **74.7 %** |      **+64.4 [54.0, 74.7]** | **78.2 %** |      **+70.1 [59.8, 80.5]** |

**Specific questions (41)**, expected page first:

| Setup                       |  Small |  Large |
| --------------------------- | -----: | -----: |
| pages, hybrid               |  4.9 % |  7.3 % |
| section-L3+ctx, hybrid      |  7.3 % | 22.0 % |
| pages + Cohere Pro          | 58.5 % | 63.4 % |
| section-L3+ctx + Cohere Pro | 68.3 % | 75.6 % |

Section-L3+ctx + Cohere Pro against pages, small: +63.4 [48.8, 78.0].

**Right document first, natural questions:**

| Setup                       |  Small |  Large |
| --------------------------- | -----: | -----: |
| pages, hybrid               | 23.0 % | 23.0 % |
| section-L3+ctx + Cohere Pro | 94.3 % | 95.4 % |

**Sections when Cohere is used anyway** (section-L3+ctx + Cohere Pro against pages + Cohere Pro), expected page first:

- natural, small: +14.9 [5.7, 24.1];
- natural, large: +10.3 [2.3, 19.5];
- specific: +9.8 [-7.3, 26.8] (small) and +12.2 [-2.4, 26.8] (large), within noise with 41 cases.

So sections add about 10 to 15 points on top of the reranker.

**Large against small,** section-L3+ctx + Cohere Pro, expected page first:

- natural: +3.4 [-1.1, 9.2];
- specific: +7.3 [0.0, 17.1].

Large is slightly ahead here, at the edge of the noise. On the first test set it was slightly behind. **No clear difference between the two models.**

### The full-text half with OR terms hurts on these questions (not production: production requires every word, see the top)

Without a reranker, hybrid search is far below vector search alone. Natural questions, small:

| Search                                                    | pages: expected page first | pages: right document first | section-L3+ctx: expected page first | section-L3+ctx: right document first |
| --------------------------------------------------------- | -------------------------: | --------------------------: | ----------------------------------: | -----------------------------------: |
| vector only                                               |                     34.5 % |                      77.0 % |                              40.2 % |                               78.2 % |
| hybrid, full-text half reads all matches                  |                     19.5 % |                      56.3 % |                              23.0 % |                               62.1 % |
| hybrid, at most 5,000 matches read (as the platform does) |                     10.3 % |                      23.0 % |                              11.5 % |                               26.4 % |

- **What the scorer did:** it joined the question's words with OR (`plainto_tsquery`, `&` replaced by `|`), ranked with `ts_rank_cd`, and read at most 5,000 matches in storage order. That is the platform's **text-only** search, not its hybrid search.
- **Why it hurt here:** a natural question's everyday words match thousands of chunks even in 711 documents, so the 5,000 read are close to arbitrary.
- **Production's hybrid search requires every word** (`websearch_to_tsquery`), which matches far fewer chunks. Rescored that way, hybrid is about level with vector search alone (top of this page). **This table does not describe production.**
- **Still worth a check on the active Kudos generation:** vector-only against hybrid, the cap, and weighted fusion. Issue https://github.com/digdir/genki/issues/1236.

### A correction to earlier hybrid numbers

My scorer broke equal RRF scores by chunk number, which favours documents early in the sample. The platform breaks them by chunk id, a hash. Fixed with a hash order and scored again (the old files are in `.data600/old-tiebreak/`).

On the first test set the fix changed little, expected page first, train and validation:

| Setup                       | Before |  After |
| --------------------------- | -----: | -----: |
| pages                       | 20.8 % | 24.5 % |
| section-L3+ctx              | 37.7 % | 37.7 % |
| section-L3+ctx + Cohere Pro | 73.6 % | 73.6 % |

The holdout result also stands: 63.3 against 36.7 % for pages + Cohere Pro. All the numbers above are after the fix.

## Round 2: a reranker matters most

Scored before the tie-break fix. The fix moved pages (hybrid, no reranker) from 20.8 to 24.5 % expected page first, and left sections and sections + Cohere as they were (round 3, "A correction to earlier hybrid numbers").

Round 2 added three rerankers and four more section variants.

### Rerankers

**A reranker over the hybrid top 50 gives the largest gain measured, and it works best on top of section chunks with the context line.**

Cohere Rerank 4.0 over the hybrid top 50 for each question (train and validation, 53 cases):

|                              | Expected page first | Difference to pages, no reranker [95 % interval] | Difference to the same chunking, no reranker |
| ---------------------------- | ------------------: | -----------------------------------------------: | -------------------------------------------: |
| pages, no reranker           |              20.8 % |                                                  |                                              |
| section-L3+ctx, no reranker  |              37.7 % |                                +17.0 [5.7, 30.2] |                                              |
| section-L3+ctx + Cohere Fast |              67.0 % |                               +46.2 [31.1, 61.3] |                           +29.2 [16.0, 43.4] |
| section-L3+ctx + Cohere Pro  |              73.6 % |                               +52.8 [39.6, 66.0] |                           +35.8 [21.7, 50.0] |

Expected page within the first 10 pages: 91.5 % (Fast) and 87.7 % (Pro), against 56.6 % for pages.

**On the holdout (15 cases, its second use)** the expected page is first in 60.0 % (Fast) and 63.3 % (Pro), against 26.7 % for pages: +33.3 [13.3, 60.0] and +36.7 [13.3, 60.0]. The rerankers were chosen before the test, not picked on the train cases.

**Pages with a reranker improve less.** On train and validation:

|                              | Expected page first |       Difference to pages, no reranker |
| ---------------------------- | ------------------: | -------------------------------------: |
| pages + Cohere Fast          |              44.3 % |                     +23.6 [13.2, 34.9] |
| section-L3+ctx + Cohere Fast |              67.0 % | +22.7 points more than pages with Fast |

On the holdout, pages with Cohere was no better than pages without: 26.7 % for Fast, 36.7 % for Pro. Sections and the reranker add up.

**gpt-5.4-mini grading each passage 0 to 3** helps less than Cohere:

- section-L3+ctx: expected page first 53.8 %, +16.0 [0.9, 31.1] over the same chunking without a reranker;
- pages: 35.8 %.

**Qwen3-Reranker-0.6B, run on a Mac with its model card's prompt:**

- On section-L3+ctx, the expected page is first in 53.8 % (+33.0 [18.9, 47.2] over pages without a reranker), about the same as gpt-5.4-mini and below Cohere.
- On small-1000+ctx it is also 53.8 %.
- On pages it is 25.5 % (+4.7 [-3.8, 14.2]).
- It ran on the Mac's GPU and kept running out of memory shared with other programs, so it is no measure of its speed. The larger Qwen3 models (4B, 8B) were not tried.

**Cost and time per search of 50 chunks**, measured here, from a Mac to Azure:

| Reranker     | Cost                                                                                                      | Time         |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------ |
| Cohere Fast  | 2 billed search units, about $0.004 at $2 per 1,000                                                       | 0.8 to 1.1 s |
| Cohere Pro   | 2 search units, about $0.005                                                                              | 1.2 to 2.1 s |
| gpt-5.4-mini | about 24,000 tokens in and 550 out, about 0.21 kr (counted on the 22 section questions of the second run) | not measured |

- The agent searches up to 4 times per question, so Cohere Fast adds about $0.016 and up to 4 seconds per question.
- **Where it ran:** both the Cohere deployments used and gpt-5.4-mini are **GlobalStandard** on the Foundry account in `.env.local`, so data may be processed outside the EU. The documents are public Kudos reports. Cohere Rerank 4.0 can also be deployed in the EU data zone. Azure's language list for it does not include Norwegian, yet it did best here.
- **In genki:** Cohere's API fits the rerank port's `compatible/rerank@1` as it is (`packages/port-rerank`). A service turns it on with `knowledge.reranker`. None is configured today.

### With text-embedding-3-large (Kudos uses large)

**Setup:**

- pages and section-L3+ctx embedded again with `text-embedding-3-large` at 1,536 dimensions, the size `models.yaml` gives for the Kudos pilot. Whether the active generation uses 1,536 or 3,072 dimensions is not checked.
- Hybrid with context, train and validation (53 cases).
- The baseline is **pages on large**, the closest to Kudos today.

| Setup on large                  | Expected page first | Difference to pages on large | Expected page in first 10 pages | Right document first |
| ------------------------------- | ------------------: | ---------------------------: | ------------------------------: | -------------------: |
| pages                           |              28.3 % |                              |                          52.8 % |               73.6 % |
| pages + Cohere Pro              |              37.7 % |            +9.4 [-1.9, 20.8] |                          68.9 % |               77.4 % |
| section-L3+ctx                  |              39.6 % |            +11.3 [0.0, 22.6] |                          62.3 % |               79.2 % |
| section-L3+ctx + Cohere Fast    |              58.5 % |           +30.2 [14.2, 46.2] |                          77.4 % |               86.8 % |
| **section-L3+ctx + Cohere Pro** |          **65.1 %** |       **+36.8 [21.7, 50.9]** |                          73.6 % |               90.6 % |

**Large against small, same setup:**

- **Not better on this data.**
- section-L3+ctx on its own: 39.6 % against 37.7 % (+1.9 [-5.7, 9.4]).
- With Cohere Pro: 65.1 % against 73.6 % (-8.5 [-18.9, 0.9]).
- With vector search alone, large was lower for section chunks: expected page in the first 10 pages 52.8 % against 67.0 %.
- On SEB, the Scandinavian benchmark, large scores above small for Norwegian. Our questions do not show that.

**Cost:**

- A full Kudos re-embed with large is priced at 1.2 kr per million tokens in `prices.yaml`: about 2,940 kr for pages and about 3,260 kr for section-L3+ctx.
- Same scaling as above, × 95.9. The token counts are the same as small's (same tokenizer).

### How long a section chunk may be

**What was tested:** whether section chunks need a size limit, or whether every section can be embedded whole.

- **genki's limit on embedding input:** 8,191 **bytes** (`maxEmbeddingBytes` in `packages/ingest/src/index-writer.ts`), not 8,191 tokens. That is about 7,500 to 8,000 Norwegian characters. A longer text is embedded from its start only.
- **What longer sections look like in the sample:**
  - With no limit, 1,760 sections (5 %) are over 8,000 characters.
  - The longest is 201,315 characters: dozens of pages under one heading.

| Hybrid with context, train and validation | Chunks |           Expected page first |          Right document first | + Cohere Pro: expected page first | Cohere billing and time per search |
| ----------------------------------------- | -----: | ----------------------------: | ----------------------------: | --------------------------------: | ---------------------------------- |
| at most 2,000 characters                  | 64,895 |                        34.0 % |                        73.6 % |                           not run |                                    |
| **at most 4,000 characters**              | 43,817 |                    **37.7 %** |                    **84.9 %** |                        **73.6 %** | 2 units, 1.4 s                     |
| at most 7,000 characters                  | 36,857 |    28.3 % (-9.4 [-20.8, 1.9]) |   77.4 % (-7.5 [-15.1, -1.9]) |         71.7 % (-1.9 [-5.7, 0.0]) | 2 units, 2.4 s                     |
| whole sections, no limit                  | 32,313 | 11.3 % (-26.4 [-39.6, -15.1]) | 47.2 % (-37.7 [-50.9, -24.5]) |      62.3 % (-11.3 [-20.8, -3.8]) | 12 units, 6.7 s                    |

Differences are to 4,000 characters, with the same reranker.

**What this shows:**

- **4,000 characters is the best of the four.**
- Without a reranker, longer chunks rank worse. One vector for a long section blurs what it is about, and whole sections over 8,000 characters are embedded from their start only.
- With Cohere, 7,000 is as good as 4,000.
- Whole sections stay worse, and cost about 6 times as many Cohere search units: Cohere bills each 500 tokens as a document. They are also about 5 times slower.
- **The agent reads chunks within a budget** (`readChars: 24000` per question in the Kunnskapsassistenten definition). A whole section of 20,000 characters or more would use most of it on one hit.

### Tables

**What we have:** tables are 13.4 % of the body text in the sample (12,193 table parts in 561 documents). 13 of the 53 train and validation questions have a table on the expected page, but only 4 have the answer inside the table itself (021, 035, 036, 063). In the other 9 the answer is in the text around it, or not on the page (003, 050, likely label errors).

**How each setup does on the 13 table questions:**

| Hybrid with context          | Expected page first: table questions (13) | Expected page first: the other 40 | Expected page in first 10 pages: table questions |
| ---------------------------- | ----------------------------------------: | --------------------------------: | -----------------------------------------------: |
| pages                        |                                      31 % |                              18 % |                                             62 % |
| section-L3+ctx               |                                      31 % |                              40 % |                                             46 % |
| small-1000+ctx               |                                       8 % |                              38 % |                                             50 % |
| pages + Cohere Pro           |                                      38 % |                              46 % |                                             54 % |
| section-L3+ctx + Cohere Fast |                                      50 % |                              73 % |                                             88 % |
| section-L3+ctx + Cohere Pro  |                                      54 % |                              80 % |                                             73 % |

**What this shows:**

- Without a reranker, sections do no better than pages on table questions. All the gain from sections is on the other 40.
- Small chunks are worst: a table cut into 1,000-character pieces loses its header and its context.
- With Cohere on top, sections do best on table questions too, but table questions stay well below the rest: 54 % against 80 % first.
- Of the 4 questions answered inside a table, section + Cohere Pro put the right chunk first for 3.
- **Question 035, the fourth, is not a real miss.** It asks for the annual report deadline. The expected page is the calendar table on page 16, but the chunk ranked first is page 19, "Årsrapporten ... skal oversendes departementet innen 15. mars", which also answers it. The test set names one page where two pages hold the answer.
- **Tables written out as rows** (each cell with its column header) did not help: no gain in vector search, and worse in hybrid search (see round 1).

**How a table chunk looks** (section-L3+ctx, ranked first for question 036, "Når er vårens etatsstyringsmøte for Fiskeridirektoratet i 2025?"). The table is kept whole as a Markdown table under its heading, with the context line first:

```
Tildelingsbrev Fiskeridirektoratet 2025 (NFD) > Vedlegg 1: Kalender for styringsdialogen

Vedlegg 1: Kalender for styringsdialogen

| Måned | Dato | Aktivitet |
| --- | --- | --- |
| Jan. | Medio jan. - medio feb. | Avslutning statsregnskap 2024 (jf. eget brev fra NFD med frister) |
| Mars | 1. mars 15. mars 15. mars | Innspill til revidert budsjett 2025, ... Årsrapport 2024, jf. krav i R-115 Budsjettforslag 2026 |
| Mai | 13. mai | Etatsstyringsmøte vår |
| ... | | |
```

**Not known:**

- 13 questions, and 4 answered inside a table, are too few to say how big the table gap is.
- Tables over 4,000 characters are cut across rows, and the pieces after the first lose the header row. No test question hit such a table.

### Four more section variants

Hybrid with context, train and validation:

| Chunking                                                  | Expected page first | Expected page in first 10 pages | Right document first |
| --------------------------------------------------------- | ------------------: | ------------------------------: | -------------------: |
| section-L3+ctx (round 1)                                  |              37.7 % |                          64.2 % |               84.9 % |
| section-L3+meta (type, agency and year added to the line) |              39.6 % |                          66.0 % |               83.0 % |
| section-L4+ctx (headings to level 4)                      |              37.7 % |                          68.9 % |               73.6 % |
| section-all+ctx (every heading)                           |              37.7 % |                          70.8 % |               75.5 % |
| section-L3+ctx-2000 (at most 2,000 characters)            |              34.0 % |                          70.8 % |               73.6 % |

All are within a few points of each other, far inside the noise (MDE about 18 points).

**Selection on few cases:** about 16 variants have now been compared on the same 53 questions, so the best of them looks better than it is. The holdout has been used twice. **Before a candidate is built, the test set needs new questions that no round has seen.**

## Round 1: the answer in short (before rounds 2 and 3)

- **Recommended for a candidate: section chunks with a context line (`section-L3+ctx`).**
  - What it is: a new chunk starts at every heading of level 1 to 3, with at most 4,000 characters per chunk. The line "document title > heading path" goes before each chunk, both in what is embedded and in the full-text search text.
  - Result in hybrid search (the way Kudos is searched today), train and validation:
    - the expected page ranks first in **37.7 %** of cases, against **20.8 %** for pages (+17.0 points, 95 % interval [5.7, 30.2]);
    - the right document ranks first in **84.9 %**, against **66.0 %** (+18.9 [5.7, 34.0]).
  - The holdout points the same way, with wide intervals: 43.3 against 26.7 % (+16.7 [-10.0, 43.3]) and 93.3 against 80.0 % (+13.3 [0.0, 33.3]).
  - Within the top 10 pages it is not clearly better than pages: 64.2 against 56.6 % (+7.5 [-4.7, 19.8]). These 53 cases cannot show a difference smaller than about 18 points.
- **The context line is what matters, not the sections alone.**
  - The same sections at levels 1 to 2 without it score below pages in hybrid search: top-10 pages 45.3 against 56.6 % (-11.3 [-24.5, 1.9]).
  - The line has to go into the full-text text as well as the embedding. In vector-only search the line alone already lifts results.
- **Small chunks (about 1,000 characters) with the context line** were best with vector search alone, but did not hold up on the holdout. They also give 3 times as many chunks.
- **These did not help:**
  - **Returning a small chunk's whole section (small-to-big):** no gain once the extra pages it covers are counted.
  - **Tables written out row by row** (each cell named by its column header): no gain, and in hybrid search they did worse.
  - **parts-unit**, the page chunker from parts that exists today: within 2 points of pages on every measure.
- **Cost of a full Kudos re-embed with text-embedding-3-small:** 544 kr for section-L3+ctx against 490 kr for pages, about 11 % more tokens.

## What we measured, in plain words

- **recall@1, recall@3:** the share of questions whose expected page is the first hit, or in the first three. This is the main measure here: the agent reads the top hits first.
- **recall@10pages:** the expected page is among the first 10 pages the hits cover, in rank order. A hit spanning 3 pages uses 3 of the 10. This keeps long chunks from winning only because they cover more pages.
- **recall@10±1:** the same as recall@10, but a hit on the page before or after the expected page also counts. This allows for the draft labels that are off by one page (see "Labels").
- **document-hit@1:** the expected document is the first document in the hits.
- **document-recall@10:** the expected document is among the first 10 different documents. At 92 to 100 % for every chunking it is at the ceiling, so it is shown but not used to choose.
- **Difference [interval]:** for each question, the technique's score minus pages' score, averaged. The interval is a 95 % bootstrap interval (10,000 resamples of the questions, fixed seed). If the interval contains 0, the data cannot tell the two apart.
- **MDE (minimum detectable effect):** the smallest real difference that this many questions would show 80 % of the time, given the spread observed. "No difference" means "smaller than about the MDE", not "no gain".
- **Hybrid search:** the vector search and Postgres full-text search, each giving 50 candidates, combined by rank (RRF, k 60). Postgres runs with the `norwegian` setting, the question's words joined with OR, ranked by `ts_rank_cd`, at most 5,000 matches read. This copies `packages/providers-pgvector/src/read-functions.ts`. Kudos is searched hybrid by default (`engine.ts:102`).
- **Hybrid with context:** the full-text half also sees the context line.

## The setup

- **Sample:** `benchmarks/chunking/sample-600.json`. Both layers use a fixed seed.
  - The first 200 documents (`sample.json`, seed 20261201) are 59 test documents, 42 other documents from the same owner and document type, and 99 random documents.
  - We added 361 other years of the test documents' own series (`extend.ts`, seed 20261202, at most 25 per series), because the first 200 were too easy: pages found the right document in the top 10 for 97.2 % of questions.
  - In all: **561 documents and 32,455 pages.** With the added series, the right document ranked first for pages fell from 81.1 % to 54.7 % (vector search).
- **Conversions:**
  - Docling 2.123.1 output from the local export of all Kudos, matched to Kudos files by the PDF's sha256.
  - Every PDF was fetched from Kudos and checked against its sha256.
  - Pages are `docling-pages` 1. Parts are **`docling-parts` 3** (heading levels and running headers from the PDF) for 560 documents. The remaining one is `docling-parts` 1, because pdf.js could not read its layout.
- **Questions:** `packages/eval/testsets/ka-kudos-draft.yaml` (v2, draft, every case marked "needs review").
  - We chose on **53 train and validation cases** and ran the **15 holdout cases** once, at the end, for the four finalists (ADR 0042).
  - 16 cases are left out: their document has no Docling output or an old id (6 train and validation, 2 holdout), or they expect no source at all (8 "not-covered").
- **Embedding:**
  - `text-embedding-3-small` at 1,536 dimensions, with input cut at 8,191 bytes as `index-writer.ts` does.
  - Which model the active Kudos generation uses could not be settled from the repository: `digdir/kudos` has no embedding line in the config. A comment in `models.yaml` says the Kudos pilot chose `text-embedding-3-large` at 1,536 dimensions. If that is what runs, these numbers may differ.
- **Matching hits to expected pages:**
  - The platform's own `retrievalRecall` evaluator and `sameSource`: a hit counts when its page range contains the expected page.
  - Chunks that cover more pages get more chances. The "Pages per hit" column shows how many, and recall@10pages corrects for it.

## Results: train and validation (53 cases)

### Hybrid with context (closest to how Kudos is searched)

| Chunking                 | recall@1 |  Diff [95 % interval] | recall@3 |              Diff | recall@10pages |               Diff | document-hit@1 |                  Diff |
| ------------------------ | -------: | --------------------: | -------: | ----------------: | -------------: | -----------------: | -------------: | --------------------: |
| pages                    |     20.8 |                       |     36.8 |                   |           56.6 |                    |           66.0 |                       |
| parts-unit               |     21.7 |      +0.9 [-4.7, 6.6] |     41.5 |  +4.7 [0.0, 11.3] |           54.7 |   -1.9 [-5.7, 0.0] |           64.2 |      -1.9 [-5.7, 0.0] |
| section-L2               |     19.8 |    -0.9 [-13.2, 11.3] |     44.3 | +7.5 [-1.9, 17.9] |           45.3 | -11.3 [-24.5, 1.9] |           64.2 |    -1.9 [-15.1, 11.3] |
| section-L2+ctx           |     29.2 |     +8.5 [-3.8, 21.7] |     48.1 | +11.3 [0.9, 22.6] |           57.5 | +0.9 [-10.4, 13.2] |           75.5 |     +9.4 [-5.7, 22.6] |
| **section-L3+ctx**       | **37.7** | **+17.0 [5.7, 30.2]** |     52.8 | +16.0 [3.8, 28.3] |           64.2 |  +7.5 [-4.7, 19.8] |       **84.9** | **+18.9 [5.7, 34.0]** |
| section-L3+ctx+rows      |     30.2 |     +9.4 [-3.8, 22.6] |     47.2 | +10.4 [0.0, 21.7] |           57.5 | +0.9 [-11.3, 13.2] |           67.9 |    +1.9 [-11.3, 15.1] |
| small-1000+ctx           |     30.2 |     +9.4 [-1.9, 20.8] |     55.7 | +18.9 [6.6, 32.1] |           67.9 | +11.3 [-1.9, 24.5] |           73.6 |     +7.5 [-3.8, 18.9] |
| small-1000+ctx+rows      |     24.5 |     +3.8 [-7.5, 15.1] |     39.6 | +2.8 [-8.5, 14.2] |           55.7 | -0.9 [-15.1, 13.2] |           64.2 |    -1.9 [-15.1, 11.3] |
| small-1000+ctx → section |     34.0 |     +13.2 [1.9, 24.5] |     59.4 | +22.6 [9.4, 35.8] |           64.2 |  +7.5 [-4.7, 19.8] |           73.6 |     +7.5 [-3.8, 18.9] |

MDE for the techniques: about 16 to 20 points on each of these measures; about 5 to 8 for parts-unit, which differs from pages on few cases.

### Hybrid without context in the full-text half

| Chunking       | recall@1 |              Diff | recall@10pages |               Diff | document-hit@1 |              Diff |
| -------------- | -------: | ----------------: | -------------: | -----------------: | -------------: | ----------------: |
| pages          |     20.8 |                   |           56.6 |                    |           66.0 |                   |
| section-L2+ctx |     27.4 | +6.6 [-4.7, 17.9] |           54.7 | -1.9 [-14.2, 10.4] |           67.9 | +1.9 [-9.4, 13.2] |
| section-L3+ctx |     26.4 | +5.7 [-5.7, 17.0] |           55.7 | -0.9 [-13.2, 12.3] |           71.7 | +5.7 [-5.7, 17.0] |
| small-1000+ctx |     30.2 | +9.4 [-1.9, 20.8] |           64.2 |  +7.5 [-5.7, 20.8] |           73.6 |  +7.5 [0.0, 17.0] |

The context line only in the embedding gives back most of the gain.

### Vector search only

| Chunking                 | recall@1 |              Diff | recall@10pages |               Diff | document-hit@1 |               Diff |
| ------------------------ | -------: | ----------------: | -------------: | -----------------: | -------------: | -----------------: |
| pages                    |     17.9 |                   |           49.1 |                    |           54.7 |                    |
| parts-unit               |     15.1 |  -2.8 [-9.4, 1.9] |           50.9 |   +1.9 [-5.7, 9.4] |           50.9 |  -3.8 [-11.3, 3.8] |
| section-L2               |     18.9 | +0.9 [-9.4, 11.3] |           50.0 | +0.9 [-14.2, 16.0] |           49.1 |  -5.7 [-20.8, 9.4] |
| section-L2+ctx           |     25.5 | +7.5 [-2.8, 18.9] |           55.7 |  +6.6 [-6.6, 19.8] |           60.4 |  +5.7 [-7.5, 18.9] |
| section-L3+ctx           |     28.3 | +10.4 [0.9, 20.8] |           67.0 |  +17.9 [3.8, 32.1] |           58.5 |  +3.8 [-9.4, 17.0] |
| section-L3+ctx+rows      |     28.3 | +10.4 [0.9, 20.8] |           70.8 |  +21.7 [6.6, 35.8] |           56.6 | +1.9 [-11.3, 15.1] |
| small-1000+ctx           |     28.3 | +10.4 [0.0, 20.8] |           73.6 | +24.5 [11.3, 37.7] |           67.9 |  +13.2 [0.0, 26.4] |
| small-1000+ctx+rows      |     28.3 | +10.4 [0.9, 20.8] |           71.7 |  +22.6 [8.5, 36.8] |           67.9 |  +13.2 [0.0, 26.4] |
| small-1000+ctx → section |     30.2 | +12.3 [1.9, 22.6] |           61.3 |  +12.3 [0.0, 24.5] |           67.9 |  +13.2 [0.0, 26.4] |

Without the page budget, small-to-big looked best: recall@10 80.2 against 49.1. That gain came from its hits covering 2 pages each.

### Holdout (15 cases, run once, four finalists)

| Chunking       | Search       | recall@1 |                Diff | recall@3 |               Diff | recall@10pages |                Diff | document-hit@1 |               Diff |
| -------------- | ------------ | -------: | ------------------: | -------: | -----------------: | -------------: | ------------------: | -------------: | -----------------: |
| pages          | hybrid + ctx |     26.7 |                     |     43.3 |                    |           63.3 |                     |           80.0 |                    |
| parts-unit     | hybrid + ctx |     26.7 |  +0.0 [-20.0, 20.0] |     43.3 |               +0.0 |           56.7 |   -6.7 [-20.0, 0.0] |           80.0 |               +0.0 |
| section-L3+ctx | hybrid + ctx |     43.3 | +16.7 [-10.0, 43.3] |     63.3 |  +20.0 [0.0, 40.0] |           63.3 |  +0.0 [-20.0, 20.0] |           93.3 |  +13.3 [0.0, 33.3] |
| small-1000+ctx | hybrid + ctx |     26.7 |  +0.0 [-20.0, 20.0] |     43.3 | +0.0 [-33.3, 33.3] |           53.3 | -10.0 [-36.7, 16.7] |           73.3 | -6.7 [-26.7, 13.3] |
| pages          | vector       |     16.7 |                     |     36.7 |                    |           50.0 |                     |           40.0 |                    |
| section-L3+ctx | vector       |     30.0 | +13.3 [-13.3, 40.0] |     43.3 |   +6.7 [0.0, 20.0] |           56.7 |    +6.7 [0.0, 20.0] |           60.0 | +20.0 [-6.7, 46.7] |
| small-1000+ctx | vector       |     16.7 |  +0.0 [-26.7, 26.7] |     33.3 | -3.3 [-20.0, 10.0] |           46.7 |  -3.3 [-26.7, 20.0] |           60.0 | +20.0 [-6.7, 46.7] |

With 15 cases the MDE is 19 to 47 points: the holdout can only confirm the direction, not the size.

## Size and cost

Full Kudos estimate:

- Tokens on the sample × (3,500,000 page chunks in test today ÷ 36,478 page chunks on the sample) = × 95.9.
- Priced at 0.2 kr per million tokens (`text-embedding-3-small` in `apps/api/config/local/prices.yaml`, kroner).
- A changed chunk text reuses no cached vector, so this assumes everything is embedded again.
- Tokens per chunk are the API's count for each request, shared over its texts by length.

| Chunking            |  Chunks | Median chars | Pages per hit (top 10, hybrid + ctx) | Tokens on sample |   Full Kudos re-embed |
| ------------------- | ------: | -----------: | -----------------------------------: | ---------------: | --------------------: |
| pages               |  36,478 |        2,206 |                                 1.00 |           25.5 M | 2.45 B tokens, 490 kr |
| parts-unit          |  35,882 |        2,206 |                                 1.15 |           25.2 M |        2.42 B, 484 kr |
| section-L2+ctx      |  33,669 |        2,656 |                                 2.08 |           27.8 M |        2.67 B, 533 kr |
| **section-L3+ctx**  |  43,817 |        1,386 |                                 1.85 |           28.4 M |    **2.72 B, 544 kr** |
| small-1000+ctx      | 109,980 |          681 |                                 1.14 |           32.3 M |        3.10 B, 621 kr |
| small-1000+ctx+rows | 111,692 |          683 |                                 1.08 |           35.0 M |        3.36 B, 672 kr |

- section-L3+ctx would hold about 4.2 million chunks in all of Kudos, against 3.5 million today: about 20 % more vectors for the index.
- small-1000+ctx would hold about 10.5 million chunks.

## Why these techniques

**Our own failures came first.** With pages on the first 200 documents, 21 of 53 questions missed the expected page in the top 10:

- In 15, the right document was first, but another page in it ranked higher.
- In 4, another year of the same series ranked first.
- In 2, another document ranked first.
- 6 of the 21 expected pages hold a table. Long pages (4,000 to 6,000 characters) come up often.

**So we tried techniques that make a page's passage easier to tell apart inside a long report:** smaller units, section boundaries, and the document and heading named in each chunk.

**Primary sources read** (none measured Norwegian):

- Anthropic's Contextual Retrieval: model-written context per chunk cut retrieval failures by 35 %, and 49 % with BM25 too.
- dsRAG's contextual chunk headers: a README with 50 English questions.
- Late chunking: [arXiv 2409.04701](https://arxiv.org/abs/2409.04701). It needs an open model that gives one vector per token, so it cannot be tested with text-embedding-3.
- Semantic chunking: [arXiv 2410.13070](https://arxiv.org/abs/2410.13070) and Chroma's report. It wins only on artificial documents.
- Element chunking of financial reports: [arXiv 2402.05131](https://arxiv.org/abs/2402.05131). Small margins.
- Dense X Retrieval and small-to-big.

The full list, with numbers, is in `techniques.md`.

**Model-written context per chunk was left out on purpose.** It costs one model call per chunk: about 4.2 million calls for all of Kudos with section-L3 chunks. The context line here costs nothing, since it comes from Kudos metadata and the heading path in the parts.

## Labels

The test set's expected pages were carried over from an older index: each old chunk was given the page holding most of its words. We checked each case's `answerPattern` against the expected page (`labels.ts`, pages on 200 documents).

- In 18 of the 21 misses, the pattern matches the expected page.
- In 3 (ka-kudos-003, -028, -050), it matches the neighbouring page and not the expected one: likely labels off by one page.

So up to about 6 points of page recall are label error, the same for every chunking. recall@10±1 is reported for that reason.

## What was not known after round 1 (rounds 2 and 3 answer some: the reranker, large, section length)

- **Which embedding model the active Kudos generation uses.** It is not in the repository. These numbers are for text-embedding-3-small.
- **Real agent searches.** In the service, the agent writes its own searches. Here the test questions are the searches, so the ranking of techniques could shift with keyword-like queries.
- **The 5,000-match cap in full-text search.** It is copied, but which 5,000 matches are read depends on the row order in the table, and that differs from production.
- **A flaw in the research build.** The pieces of a section over 4,000 characters all carry the whole section's page range, so a piece counts for pages it does not hold. In 37 of 38 rank-1 hits (section-L3+ctx + Cohere Pro), the answer pattern is in that exact chunk, so it does not drive the results. A real build should give each piece its own pages (`chunk-example.md`).
- **Bias in the test set.** It is a draft, drafted from text that page search returned, which may favour pages.
- **Few cases.** 53 train and validation cases and 15 holdout cases. Differences under about 16 to 20 points cannot be told apart from noise on train and validation, and under 20 to 45 points on the holdout.
- **The remaining choices for sections were not tuned:**
  - heading levels beyond 3;
  - a size limit other than 4,000;
  - merging very short sections;
  - adding year and agency to the context line.
- **The search side was not tried:** a reranker, weighted fusion instead of RRF, or text-embedding-3-large. `techniques.md` ranks these as the next things to test.

## Recommendation after round 1 (superseded: the reranker goes first, see `way-forward.md`)

1. **Build `section-L3+ctx` as a candidate recipe** on parts (`docling-parts` 3):
   - a chunk at every heading of level 1 to 3, at most 4,000 characters, cut at part boundaries;
   - the line "title > heading path" before the chunk, in the embedded text **and** in the text that full-text search indexes.

   Then compare it with pages as a full candidate beside the active generation (ADR 0042), and check it once on the holdout before activating it.

2. **Keep pages and parts-unit as the baseline. Do not build** small-to-big, table rows or small-1000 chunks on this evidence.
3. **Next round:**
   - year and agency in the context line, against the "another year first" misses;
   - a reranker over the hybrid top 50, against the "wrong page first" misses;
   - more test cases;
   - fixing the 3 off-by-one labels.

## How to run it again

Scripts in `benchmarks/chunking/`:

| Script                   | What it does                        |
| ------------------------ | ----------------------------------- |
| `sample.ts`, `extend.ts` | Build the sample                    |
| `fetch_pdfs.py`          | Fetches the PDFs                    |
| `build.ts`               | Writes the chunkings                |
| `embed.ts`               | Embeds into a cache                 |
| `score.ts`               | Scores; `HYBRID=1`, `HYBRID_CTX=1`  |
| `compare.ts`             | Paired differences, intervals, cost |
| `misses.ts`, `labels.ts` | Miss tags and the label check       |

Data and caches are in `.data`, `.data600` (ignored by git). Hybrid runs need a local Postgres 17 on port 55499.
