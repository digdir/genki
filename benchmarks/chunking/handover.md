# How the chunking research was done (1 and 2 Dec 2026)

The product owner asked for **all the data to be used as evidence for what to do next**. The scripts, sample lists, test set and pages are in `benchmarks/chunking/`; the data and caches were kept in `benchmarks/chunking/.data*`, which git ignores.

## The answer, in one paragraph

Two changes, used together, are the strongest result:

1. **Section chunks with a context line (`section-L3+ctx`).**
   - A new chunk at every heading of level 1 to 3, at most 4,000 characters, cut at part boundaries.
   - The line "document title > heading path" goes before each chunk, in the embedded text **and** in the full-text search text.
2. **Cohere Rerank 4.0 over the hybrid top 50.**

**On the first test set** (53 draft questions, hybrid search with context, text-embedding-3-small):

- **Expected page first:** 24.5 % for pages, 37.7 % for sections, 73.6 % for sections + Cohere Pro (after the tie-break fix, see below).
- **The holdout (15 questions)** points the same way: 63.3 against 26.7 %.

**With text-embedding-3-large** (which Kudos uses, tested at 1,536 dimensions):

- Expected page first: 65.1 against 28.3 % for pages on large.
- Large was **not** better than small.

**On the new, generated test set** (128 train and validation questions from 150 documents drawn across Kudos; holdout of 91 unread):

- Natural questions, expected page first, without a reranker and with production's hybrid form (every word required): 36.8 % for pages, 46.0 % for section-L3+ctx (+9.2 [-1.1, 19.5]).
- With Cohere Pro on top, sections reached 74.7 % (78.2 % with large), but over a different top 50 than the service reranks (see below).
- Sections add about 10 to 15 points on top of the reranker.
- **Two differences from production** (top of `findings.md`): the research's full-text half joined words with OR, where production's hybrid search requires every word; and Cohere reranked the first 50 hits with their whole text, where the service reranks the first 40 with a title and at most 2,000 characters each. The research's "hybrid 10 % against vector only 35 %" finding came from the OR form and does not describe production.

## The evidence, page by page

All of these are in `benchmarks/chunking/`.

| File                     | What it holds                                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `findings.md`            | Every measured result, with intervals: round 1 (chunkings), round 2 (rerankers, large, section variants, section length, tables), labels, what is not known |
| `techniques.md`          | Techniques that raise recall, from primary sources with their own numbers                                                                                   |
| `rerankers.md`           | How rerankers work and differ (cross-encoders, Cohere and Voyage, language models, ColBERT), and fit for genki                                              |
| `chunk-example.md`       | What a page chunk, a section chunk and a small chunk look like for one question, and the page-range flaw in the research build                              |
| `way-forward.md`         | The steps from research to Kudos (reranker first), and the decisions                                                                                        |
| `testset-kudos-gen.json` | The new test set, 219 cases (see below)                                                                                                                     |

## What was decided along the way (by the product owner)

- **The sample** grew from 200 to 561 documents. The 200 were too easy: pages found the right document in the top 10 for 0.97 of questions. The added 361 are other years of the same series.
- **Rerankers to test:** Cohere Rerank 4.0, Qwen3-Reranker and gpt-5.4-mini.
- **The Cohere deployments in `genki-test-ai`** (EU data zone, Fast and Pro) stay; the product owner asked to keep them.
- **New test questions:** generated and checked by machines, because no one on the team can judge Kudos questions by their content.
  - Style: **half natural, half specific** (round 2 on the question page).
  - **The old draft set stays in the repo until a reviewed replacement exists.** It is used by tests, the parity app and the test environment.

## The generated test set (`testset-kudos-gen.json`)

**Source documents:**

- 150 documents, drawn from the whole Kudos listing (45,912 documents) in proportion to document type and era. Seed 20261203, `draw.ts`.
- None of them is from the earlier sample.
- By era: 65 from 2020 on, 57 from 2010 to 2019, 24 from 2000 to 2009, 4 from before 2000. The most common types are evaluations, allocation letters, studies and propositions.

**Drafting and checks:**

- **Drafted** by gpt-5.5 from the page text, `docling-pages` 1 (`gen.ts`). That is the same text the `pages` side indexes, and the expected answers are pages, so any bias favours pages, the baseline.
- **Five automatic checks:**
  - the quoted answer is on the page, word for word;
  - claude-sonnet-5-5, from the page alone, gives the same answer (gpt-5.4-mini judges);
  - no run of 6 or more words copied from the page, and the answer is not in the question;
  - the question names the report;
  - every page holding the quote is listed as expected.
- 149 of 150 documents passed. 24 drafts were rejected on the way.
- **Natural versions** (`natural.ts`): everyday words, no report title, no reference numbers, a year only when the fact depends on it. They passed the same checks: 144 of 149.

**The set:**

- **219 cases:** 144 natural, and 75 specific for half the documents (seed 20261206).
- Both forms of a document are in the same split.
- **Splits:** 87 train, 40 validation, **91 holdout, not yet read**.
- 22 answers are table rows. 5 questions have several right pages: a hit on any of them counts (`anyPages`).

**Not yet done:** the spot check of 20 questions (`spot-check.md`) was replaced by the style question. Nobody has read a sample of the final set.

**Known weakness:** a few natural questions became so general that other documents answer them too, for example "which article of the ECHR is about freedom of expression". They are scored by document and by page, so such a miss shows up as a document miss.

## Result on the generated test set (train and validation)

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

### The OR full-text half (not production)

Without a reranker, hybrid search with the OR full-text half scored far below vector search alone (natural questions, pages: right document first 23.0 % against 77.0 %). Production's hybrid search requires every word; rescored that way, hybrid is about level with vector search alone. The table and the reasons are in `findings.md`; the check on the active Kudos generation is issue https://github.com/digdir/genki/issues/1236.

### A correction to earlier hybrid numbers

My scorer broke equal RRF scores by chunk number, which favours documents early in the sample. The platform breaks them by chunk id, a hash. Fixed with a hash order and scored again (the old files are in `.data600/old-tiebreak/`).

On the first test set the fix changed little, expected page first, train and validation:

| Setup                       | Before |  After |
| --------------------------- | -----: | -----: |
| pages                       | 20.8 % | 24.5 % |
| section-L3+ctx              | 37.7 % | 37.7 % |
| section-L3+ctx + Cohere Pro | 73.6 % | 73.6 % |

The holdout result also stands: 63.3 against 36.7 % for pages + Cohere Pro. All the numbers above are after the fix.

## Decisions (see `way-forward.md`)

| Decision                                          | Status                                                                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Who checks the questions                          | **Decided:** machine checks, half natural and half specific                                                                                            |
| Order                                             | **Decided 2 Dec:** the reranker goes first, then the section chunker                                                                                   |
| Issues                                            | **Decided 2 Dec:** the steps become issues                                                                                                             |
| Reranker residency                                | The EU data zone Cohere deployments in `genki-test-ai` fit ADR 0045 (data stays in the EU/EEA)                                                         |
| Model: a small candidate only, or small and large | **Open:** small is about 544 kr for a full re-embed, large about 3,260 kr. Whether the active generation uses 1,536 or 3,072 dimensions is not checked |

## Caveats to carry forward

- **Data residency:** all embeddings, the gpt and Claude calls, and the Cohere runs went to the Foundry account in `.env.local`. Its deployments are **GlobalStandard**, so data may be processed outside the EU. The data was public Kudos reports and test questions.
- **Searches are a proxy:** the test questions were used directly as searches. In the service, the agent writes its own.
- **The full-text half** was copied from `read-functions.ts` into a local Postgres 17, but with the words joined by OR (the platform's text-only form). Production's hybrid search requires every word. The 5,000-match cap reads in a row order that differs from production.
- **The reranker list:** the research sent Cohere 50 hits with their whole text; the service sends 40, each with a title and at most 2,000 characters.
- **The research build's page-range flaw:** the pieces of a cut section carry the whole section's pages. The answer-pattern check shows it does not drive the results, but a real build must give each piece its own pages.
- **The first test set was used for about 16 choices,** and its holdout was read twice. Only the generated set's holdout (91 cases) is unread.

## Resources left running or created

- **Docker container `chunking-research-pg`** (Postgres 17, port 55499): the full-text half for hybrid scoring. Stop it with `docker rm -f chunking-research-pg` when the hybrid runs are no longer needed.
- **Azure:**
  - `Cohere-rerank-v4.0-fast` and `Cohere-rerank-v4.0-pro`, DataZoneStandard, in `genki-test-ai` (kept on purpose);
  - global Cohere deployments on the Foundry account in `.env.local`, made for the research.
- **Local files:**
  - the Qwen3-Reranker-0.6B model in `benchmarks/chunking/.data/models`;
  - a Python virtual environment with torch in `benchmarks/chunking/.data/venv`;
  - 711 PDFs in `benchmarks/chunking/.data/pdfs`.
- **Spent**, at `prices.yaml` rates, roughly 220 kr in all:

  | What                             | Cost          |
  | -------------------------------- | ------------- |
  | Embeddings, small (230M tokens)  | about 46 kr   |
  | Embeddings, large (54M tokens)   | about 65 kr   |
  | gpt-5.4-mini reranking           | about 20 kr   |
  | Question drafting and checks     | about 35 kr   |
  | Cohere, about 2,500 search units | about $5 to 6 |

## How to rerun anything

Every script has its usage in its header comment. The main ones:

| Step                             | Command                                                                                                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build the chunkings              | `npx tsx --conditions=source benchmarks/chunking/build.ts <sample.json> <docling export root> benchmarks/chunking/.data/pdfs <data dir>`                              |
| Embed (cached by text)           | `npx tsx --conditions=source benchmarks/chunking/embed.ts <data dir> <model[@dims]> <chunking>...`                                                                    |
| Score                            | `[TESTSET=...] [HYBRID=1 HYBRID_CTX=1] [DUMP=... or RERANKED=...] npx tsx --conditions=source benchmarks/chunking/score.ts <data dir> <model> <splits> <chunking>...` |
| Paired differences and intervals | `npx tsx benchmarks/chunking/compare.ts <scores.json> <baseline>`, combined across files with `combine.ts`                                                            |
| The generated-set evaluation     | `benchmarks/chunking/eval-gen.sh` (log in `.data711/eval.log`)                                                                                                        |
