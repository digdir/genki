# Techniques that raise chunk recall

What the primary sources report, with their own numbers. Read from each paper or vendor page on 1 Dec 2026; "not checked" means the source could not be opened or had no number. **None of these was measured on Norwegian reports, except where it says Norwegian.** Our own measurement on Kudos is the only evidence for our data.

**Our two main failures, for judging fit:**

- The right document is found, but the wrong page in it ranks first: 15 of 21 misses for pages on the 200-document sample.
- Another year of the same report series ranks first.

## Top 5 to test next

1. **Reranker over the fused top 50 to 150.**
   - What: a cross-encoder or language model rereads the hits and reorders them.
   - Why: largest measured gains, also outside English. On Mr.TyDi (10 languages) a multilingual cross-encoder took a lexical search from 38.10 to 60.28 nDCG@10.
   - Fit: aims straight at "wrong page first".
   - Cost: one rerank call per search.
2. **Document context with year and agency, in both halves of the search.**
   - What: a short line before each chunk naming the document, its year and its agency, in the embedded text and in the full-text text.
   - Why: aims at "another year ranks first". In our run, title and heading path in the full-text text already helped hybrid search.
   - Cost: none, if the line comes from Kudos metadata; one model call per document, if it is a written summary.
3. **Tables kept with their row values: whole Markdown tables, or row chunks with the headers repeated.**
   - What: never embed a table only as a summary.
   - Why: TARGET shows summary-only embeddings losing about 0.3 to 0.4 recall@10 against embeddings that include the rows.
4. **Weighted score fusion instead of RRF with k 60.**
   - What: combine the vector and full-text scores with a tuned weight.
   - Why: beat RRF in the source paper.
   - Cost: free; needs the labelled questions we already have.
5. **text-embedding-3-large, or test BGE-M3.**
   - What: a different embedding model.
   - Why: on the Scandinavian benchmark (SEB), large is 4.3 points above small on its Norwegian average.
   - Cost: a re-index. The two sources disagree on open models against OpenAI models, so this needs our own measurement.

## By family

### Tables

- **Element chunks** (a table never split, with its caption), [arXiv 2402.05131](https://arxiv.org/abs/2402.05131).
  - Corpus: FinanceBench, English, 80 reports.
  - Page accuracy: plain 256-token chunks 73.05; the best single element variant 67.38; a mix of chunk types 84.40 against 83.69, with 62,529 chunks against 112,155.
  - Fit: medium. A mix helped, not element chunks alone.
- **Row and table embeddings against summaries** (TARGET), [arXiv 2505.11545](https://arxiv.org/html/2505.11545v1). English. Recall@10, FeTaQA / TabFact:

  | Embedded text           | FeTaQA | TabFact |
  | ----------------------- | -----: | ------: |
  | Whole table as Markdown |  0.741 |   0.824 |
  | One row at a time       |  0.711 |   0.848 |
  | Model-written summary   |  0.436 |   0.469 |
  | Column names only       |  0.208 |   0.506 |

  Fit: high.

- **Row chunks as key and value with headers repeated**, [arXiv 2605.00318](https://arxiv.org/abs/2605.00318). English legal texts (MAUD).
  - Hybrid MRR 0.3576 to 0.5945; full-text search recall@1 0.366 to 0.754.
  - The baseline is not stated in the abstract (not checked), and the paper is a preprint without peer review.
  - Fit: high if it holds.
- **TableRAG**, [arXiv 2410.04739](https://arxiv.org/abs/2410.04739). Answers questions over one large table rather than finding passages, and its abstract gives no numbers. Fit: low.

### Writing more text per chunk

- **doc2query** (10 questions written per passage and added before indexing), [arXiv 1904.08375](https://arxiv.org/abs/1904.08375). English MS MARCO.
  - Lexical MRR@10: 18.4 to 21.5. Recall@1000: 85.3 to 89.3.
  - Cost: 10 generations per passage.
  - Fit: medium. It helps the full-text half.
  - docTTTTTquery: not checked.
- **Propositions** (Dense X Retrieval), [arXiv 2312.06648](https://arxiv.org/html/2312.06648v3). English Wikipedia.
  - Recall@5, Contriever 43.0 to 52.7; GTR 65.2 to 68.0.
  - Cost: about 6 times the index.
  - Fit: low to medium. Small gain with strong models, and it breaks up tables.
- **Written questions per chunk** (multi-vector): no primary source with numbers found (not checked).

### Changing the query

- **HyDE** (a model writes a made-up answer and that is searched for), [arXiv 2212.10496](https://arxiv.org/abs/2212.10496).
  - DL19 nDCG@10, Contriever: 44.5 to 61.3.
  - Mr.TyDi MRR@100: Korean 22.3 to 30.6, Japanese 19.5 to 30.7.
  - Fit: low to medium. The baseline is a weak model, and our agent already writes its own searches.
- **query2doc**, [arXiv 2303.07678](https://arxiv.org/abs/2303.07678).
  - Lexical DL19 nDCG@10: 51.2 to 66.2. With dense E5: only 74.3 to 74.9.
  - Cost: over 2 seconds per search.
  - Fit: medium, for the full-text half.
- **Several queries per question, or splitting a question**: not checked.

### Reranking

- **Contextual Retrieval**, [anthropic.com](https://www.anthropic.com/news/contextual-retrieval). Code, fiction and papers; language not stated. Share of searches missing a relevant chunk from the top 20:

  | Setup                     | Missing | Fewer misses than baseline |
  | ------------------------- | ------: | -------------------------: |
  | Baseline                  |   5.7 % |                            |
  | Context in the embeddings |   3.7 % |                       35 % |
  | Plus context in BM25      |   2.9 % |                       49 % |
  | Plus a reranker           |   1.9 % |                       67 % |

  Fit: high.

- **Rerankers compared** (RankGPT), [arXiv 2304.09542](https://arxiv.org/abs/2304.09542). DL19 nDCG@10:

  | Setup            | nDCG@10 |
  | ---------------- | ------: |
  | BM25 alone       |   50.58 |
  | monoT5 3B        |   71.83 |
  | Cohere Rerank v2 |   73.22 |
  | GPT-4            |   75.59 |

  On Mr.TyDi: BM25 38.10, multilingual cross-encoder 60.28, GPT-4 62.93. Fit: high.

### Summaries and document-level context

- **Summary-augmented chunks** (about 150 characters of a document summary before each chunk), [arXiv 2510.06999](https://arxiv.org/html/2510.06999v1). English contracts.
  - Wrong-document hits fell from over 95 % to about half that. Exact numbers are only in figures (not checked).
  - With 500-character chunks: recall 41.80 %.
  - Fit: high against "another year first", if the summary names the year and agency.
- **RAPTOR** (a tree of summaries), [arXiv 2401.18059](https://arxiv.org/abs/2401.18059). Only answer scores, no retrieval recall: QuALITY 54.9 to 56.6. Fit: low.
- **Filters on year and agency**: engineering, no source with numbers.

### Hybrid search and models

- **Weighted fusion against RRF**, [arXiv 2210.11934](https://arxiv.org/abs/2210.11934).
  - NDCG@1000, MS MARCO: 0.454 against 0.425 for RRF with k 60. FiQA: 0.496 against 0.464.
  - The weight was learned from under 5 % of the labelled data, and 0.6 to 0.8 toward vector search held across datasets.
  - Fit: high.
- **BGE-M3** (vector, learned sparse and multi-vector in one model), [arXiv 2402.03216](https://arxiv.org/abs/2402.03216).
  - MKQA **Norwegian** recall@100: BM25 52.1, text-embedding-3-large 73.3, M3 77.1.
  - Fit: medium to high.
- **Scandinavian Embedding Benchmark**, [arXiv 2406.02396](https://arxiv.org/abs/2406.02396). Norwegian average over 11 tasks:

  | Model                  | Norwegian average |
  | ---------------------- | ----------------: |
  | text-embedding-3-large |              69.0 |
  | text-embedding-3-small |              64.7 |
  | multilingual-e5-large  |              63.1 |

  This disagrees with BGE-M3's own Norwegian result above.

- **Late chunking**: +2.7 to +3.6 % relative on English test sets, and it needs an open model that gives one vector per token (not text-embedding-3).

## Not checked

- docTTTTTquery
- several queries or split questions
- questions written per chunk
- Norwegian stemming for full-text search
- NorBench
- recent open embedding models on Norwegian
