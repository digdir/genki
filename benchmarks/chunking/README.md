# Chunking from conversion parts, and reranking, for Kudos

**The question:** with PDFs converted to parts (ADR 0055), does Kudos need new chunking, and what else lifts retrieval? Research from 1 and 2 Dec 2026.

**Results** (`findings.md`):

- A reranker (Cohere Rerank 4.0) over the hybrid top 50 gives the largest gain.
- Section chunks with a "title > heading path" line add about 10 to 15 points on top of it.
- On the generated test set's natural questions (train and validation), the expected page comes first:
  - for 36.8 % with pages and production's hybrid search (every word required);
  - for 46.0 % with sections;
  - for 74.7 % with sections and Cohere Pro over the research's own top 50 (78.2 % with large).
- **Read the top of `findings.md` first:** the research's full-text half joined words with OR, and its reranker list differs from the service's.

**Decided on 2 Dec:** the reranker first, then sections (`way-forward.md`).

**This is research, not a benchmark in the shape `../README.md` describes.** It does not have:

- a decision rule and margin set before the runs;
- an A/A run;
- per-item verdicts committed in `results/`, or a report rebuilt from them;
- intervals that resample documents (they resample cases);
- a pinned `requirements.txt` (`rerank_qwen.py` needs torch, transformers and PyYAML).

The numbers in `findings.md` come from these scripts with the data in `.data*` (git-ignored), and can be produced again with the commands below. Model calls make the drafted questions and the reranker orders differ from run to run.

## Files

### Pages

| File               | What it is                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `findings.md`      | Every result, with paired differences and 95 % bootstrap intervals: rounds 1 to 3, tables, section length, labels, what is not known |
| `way-forward.md`   | The steps from research to Kudos, and the decisions                                                                                  |
| `handover.md`      | How the work was done, what was decided, caveats, what was spent, resources made                                                     |
| `techniques.md`    | Techniques that raise retrieval recall, from primary sources with their own numbers                                                  |
| `rerankers.md`     | How rerankers work and differ, and how they fit genki's rerank port                                                                  |
| `chunk-example.md` | What a page chunk, a section chunk and a small chunk look like for one question                                                      |
| `spot-check.md`    | A spot check of an earlier draft of the questions; not used (see its first line)                                                     |

### Samples and test sets

| File                     | What it is                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sample.json`            | The first 200 documents: test-set documents, same-series and random distractors (seed 20261201)                                                      |
| `sample-600.json`        | The 561-document sample: `sample.json` plus other years of the test documents' series (seed 20261202)                                                |
| `questions-sources.json` | 150 documents drawn from the whole Kudos listing in proportion to type and era (seed 20261203); the generated questions come from them               |
| `sample-711.json`        | `sample-600.json` plus the 150 question sources                                                                                                      |
| `questions-drafts.json`  | The checked question drafts (`gen.ts`, then `natural.ts`): question, natural version, answer, quote, pages, and every rejected draft with its reason |
| `testset-kudos-gen.json` | The generated test set: 219 cases, natural and specific, split train / validation / holdout. **Its 91 holdout cases have not been read**             |

### Scripts

| File                                                  | What it does                                                                                                                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sample.ts`, `extend.ts`                              | Build the first samples from the KUDOS API                                                                                                                                    |
| `draw.ts`                                             | Draws the question sources from a KUDOS listing                                                                                                                               |
| `fetch_pdfs.py`                                       | Downloads a sample's PDFs, checked against their sha256                                                                                                                       |
| `build.ts`                                            | Writes every chunking from the Docling export and the PDFs (`docling-pages` 1 for pages, `docling-parts` 3 for parts)                                                         |
| `embed.ts`, `embed-cache.ts`                          | Embed chunk texts and questions into a SQLite cache keyed by the text                                                                                                         |
| `score.ts`                                            | Scores chunkings with the platform's `retrievalRecall` evaluator. Options: vector-only or hybrid with a local copy of the platform's full-text half; candidates for rerankers |
| `compare.ts`, `combine.ts`                            | Paired differences, intervals, smallest detectable difference, and full-Kudos cost                                                                                            |
| `rerank_cohere.ts`, `rerank_llm.ts`, `rerank_qwen.py` | Rerank the saved candidates with Cohere, a chat model, or Qwen3-Reranker on a Mac                                                                                             |
| `gen.ts`, `natural.ts`                                | Draft test questions from pages and check them (five checks); write natural versions                                                                                          |
| `misses.ts`, `labels.ts`                              | Tag misses, and check labels with each case's answer pattern                                                                                                                  |
| `eval-gen.sh`, `rescore-600.sh`                       | The runs behind round 3 and the tie-break correction                                                                                                                          |

## Running it

**What it needs:**

- the local Docling export of Kudos (`<root>/docling/<pp>/<sha256>/docling.json`);
- `.env.local` with a Foundry endpoint and key (`FOUNDRY_OPENAI_*`, and `FOUNDRY_CLAUDE_*` for `gen.ts`);
- for `rerank_qwen.py`, a Python virtual environment and the model **outside the repository**: ESLint lints every `.js` file under it, including those inside a virtual environment;
- for hybrid scoring, a local Postgres 17, for example `docker run -d --name chunking-research-pg -e POSTGRES_PASSWORD=<password> -e POSTGRES_DB=research -p 127.0.0.1:55499:5432 postgres:17`, named in `CHUNKING_PG_URL` (`postgres://postgres:<password>@127.0.0.1:55499/research`).

From the repository root (every script's header has its usage):

```sh
python3 -I benchmarks/chunking/fetch_pdfs.py benchmarks/chunking/sample-711.json benchmarks/chunking/.data/pdfs
npx tsx --conditions=source benchmarks/chunking/build.ts benchmarks/chunking/sample-711.json <docling root> benchmarks/chunking/.data/pdfs benchmarks/chunking/.data711
TESTSET=benchmarks/chunking/testset-kudos-gen.json npx tsx --conditions=source benchmarks/chunking/embed.ts benchmarks/chunking/.data711 text-embedding-3-small pages section-L3+ctx
TESTSET=<test set> HYBRID=1 HYBRID_CTX=1 DUMP=<candidates.json> npx tsx --conditions=source benchmarks/chunking/score.ts benchmarks/chunking/.data711 text-embedding-3-small train,validation pages section-L3+ctx
npx tsx benchmarks/chunking/compare.ts <scores.json> pages
```

**Cost:** embedding calls and model calls cost money. The whole research spent about 220 kr (`handover.md`).

**Limits:**

- All model and embedding calls in the research went to GlobalStandard deployments.
- The test questions are used directly as searches, while the service's agent writes its own.
- The local full-text half reads its 5,000-match cap in a storage order that differs from production. Rounds 1 to 3 joined the words with OR, where production's hybrid search requires every word; `score.ts` now does the latter (`TEXT_OR=1` for the old form).
- The reranker runs sent 50 hits with their whole text; the service sends 40 with a title and at most 2,000 characters.
