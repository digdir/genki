# Way forward: from research to Kudos

What the research found (`findings.md`):

- **Cohere Rerank** over the hybrid top 50 gives by far the largest gain.
- **Section chunks with a context line** add about 10 to 15 points on top of the reranker.
- **The generated test set** (natural questions, train and validation), expected page first: 36.8 % for pages with production's hybrid search (every word required), 46.0 % for sections. With Cohere Pro over the research's own top 50, sections reached 74.7 %.
- **Two differences from production** (top of `findings.md`): the research's full-text half joined words with OR, and Cohere reranked a different list (50 hits with their whole text) than the service does (40 hits, title and at most 2,000 characters). So the reranker figures show the size of the gain, not what the service will measure.

**Decided on 2 Dec 2026: the reranker goes first, then the section chunker.** The issues:

| Step                                       | Issue                                       |
| ------------------------------------------ | ------------------------------------------- |
| 1. Reranker                                | https://github.com/digdir/genki/issues/1235 |
| 2. Full-text half of hybrid search         | https://github.com/digdir/genki/issues/1236 |
| 3. Section chunker                         | https://github.com/digdir/genki/issues/636  |
| 4 and 5. Candidate, comparison, activation | https://github.com/digdir/genki/issues/1237 |

## Steps, in order

### 1. Turn on a reranker for Kudos (first, https://github.com/digdir/genki/issues/1235)

**Why first:**

- It works on the generation Kudos has today, with no re-embedding.
- In the research, pages + Cohere Pro reached 59.8 % expected page first on the generated set's natural questions (67.8 % with large). Production's hybrid search alone gives pages 36.8 %. The research's reranker list differed from the service's, so the service's own gain is measured in the issue.

**What:**

- Cohere Rerank 4.0 as a model with `apis: { rerank: compatible/rerank@1 }`, and `knowledge.reranker` set in the Kunnskapsassistenten definition.
- The port and the adapter shape already exist (`packages/port-rerank`).

**Residency:**

- The **EU data zone** deployments of Cohere Rerank 4.0 Fast and Pro in `genki-test-ai` keep processing in the EU/EEA, as ADR 0045 asks.
- The research itself ran on global deployments (`handover.md`, "Caveats").

**To check:**

- **The text the rerank port sends:** today the chunk. Once sections come, the chunk with its context line, which did best.
- **What happens when Cohere fails:** `onFailure: degrade` keeps the hybrid order.
- **Cost and time:** about $0.004 and 1 to 2 seconds per search. The agent searches up to 4 times per question.
- **Fast or Pro:** Pro was slightly better on the first test set (73.6 against 67.0 % with sections) and equal on the generated set with large. Fast is faster and cheaper.

**Done when:**

- a search in the playground returns reranked hits, with the rerank step visible in the run's timeline;
- the generated set's train and validation cases, run through the service, show the gain.

### 2. Check the full-text half of hybrid search (https://github.com/digdir/genki/issues/1236)

**Why:** with OR terms, the research's full-text half pulled results far below vector search alone. Production requires every word, and with that form hybrid was about level with vector search alone in the research. How the half does on the active Kudos generation, with its 5,000-match cap read in storage order, is not checked.

**What:** on the active generation, compare:

- vector-only search;
- hybrid as today;
- hybrid without the cap, or with weighted fusion.

### 3. Build the section chunker in genki (https://github.com/digdir/genki/issues/636)

**What:** a new parts chunking strategy beside `parts-unit` (for example `parts-section`):

- a new chunk at every heading of level 1 to 3;
- at most 4,000 characters, cut at part boundaries;
- **each piece carries its own pages**, which fixes the research build's flaw (`chunk-example.md`);
- a table cut across pieces **repeats its header row** in each piece.

**The context line** "document title > heading path" goes in **both** the embedded text and the full-text search text. The reader is shown the chunk without it.

- Today the full-text index is built from the chunk text only (`tsv` on `text` in `packages/providers-pgvector/src/partitions.ts`).
- Either the line is stored with the text, or the index is built from title, heading path and text together.
- The second changes the knowledge database: expand-then-contract, and an ADR 0055 amendment.

**Done when:** the chunker has tests for each rule above, the component page and the atlas are updated, and `npm run verify` passes.

### 4. Build a candidate generation beside the active one (ADR 0042, https://github.com/digdir/genki/issues/1237)

**What:** Kudos with `parts-section` on `docling-parts` 3.

**Model:** on our questions, large and small were within noise of each other with sections + Cohere Pro: large +3.4 [-1.1, 9.2] on natural questions, +7.3 [0.0, 17.1] on specific ones.

- **Re-embed cost:** small is about 544 kr for all of Kudos, large about 3,260 kr.
- **Not checked:** whether the active generation uses 1,536 or 3,072 dimensions.

### 5. Compare with the service as it runs, then activate

**What:** run the generated set through Kunnskapsassistenten itself, where the agent writes its own searches. Compare:

- the active generation with the reranker;
- the candidate with the reranker.

Use the platform's evaluators (`packages/eval`). Check its 91 holdout cases once, then activate.

## The test set

**What it is:** `testset-kudos-gen.json`, 219 cases from 150 documents drawn across Kudos.

- Machine-checked, half natural and half specific (decided; `handover.md` explains how it was made).
- It stays here, in `benchmarks/chunking/`.

**Before it replaces `packages/eval/testsets/ka-kudos-draft.yaml`:**

- a person reads a random sample of it;
- the old draft set stays until then, because tests, the parity app and the test environment use it.

## Later, not needed for the first steps

- **Year and agency in the context line:** within noise here.
- **An open model:** BGE-M3, or a Qwen3 reranker on our own GPU, if data must stay with us.

**Tried and not worth it:**

- tables as rows;
- small-to-big;
- small chunks;
- whole sections with no limit.

## Decisions

| Decision                                          | Status                                                                                                                                                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who checks the questions                          | **Decided:** machine checks, half natural and half specific                                                                                                                                                      |
| Order                                             | **Decided 2 Dec:** reranker first, then sections                                                                                                                                                                 |
| Reranker residency                                | The EU data zone deployments in `genki-test-ai` fit ADR 0045                                                                                                                                                     |
| Model: a small candidate only, or small and large | Open, for step 4                                                                                                                                                                                                 |
| Issues                                            | **Decided 2 Dec:** filed as https://github.com/digdir/genki/issues/1235, https://github.com/digdir/genki/issues/1236, https://github.com/digdir/genki/issues/636 and https://github.com/digdir/genki/issues/1237 |
