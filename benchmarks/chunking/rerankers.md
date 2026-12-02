# Rerankers: how they work and how they differ

The facts come from vendor docs, model cards and papers, read on 1 Dec 2026; "not checked" means no source confirmed it. Prices are in US dollars, as the sources give them. **No source gives a reranker score for Norwegian alone**, so the choice has to be measured on our own Kudos questions.

## What a reranker does

- The search today returns the top 50 chunks in two halves: vector search and Postgres full-text search. Both compare the question with each chunk **separately**:
  - the question's vector against vectors made for the chunks in advance;
  - the question's words against the chunk's words.
- A reranker reads **the question and each chunk together** and gives a new order, best first, usually with a score per chunk. It costs one more step per search, but sees how the question's words relate to what the chunk says.
- **In Kudos:**
  - Our most common miss is the right report found, but another page in it ranked first (15 of 21 misses for pages in our first sample).
  - That is exactly the order inside the top 50 that a reranker changes.
  - It cannot find a chunk that is not among the 50.
- **In genki:**
  - A service names a reranker in its definition (`knowledge.reranker`).
  - The rerank port sends the question and the found texts and gets them back reordered (`packages/port-rerank/src/port.ts`).
  - A model plugs in through `compatible/rerank@1`, the rerank API shape that Cohere, Jina, vLLM and LiteLLM share (ADR 0049).
  - genki runs no reranker of its own, and none is configured today. A general language model as a reranker has no adapter yet.

## The four kinds

### 1. Cross-encoders: a small model trained only to score relevance

- **How it works:** our embeddings are made by a bi-encoder, which turns the question and the chunk into vectors separately. A cross-encoder reads the question and the chunk as one text and outputs one score, so every word of the question is weighed against every word of the chunk. That makes it more precise, but slower: it runs once per chunk, at search time.
- **Models** (from their model cards):

  | Model                              | Size                  | Languages    | Text read per chunk                | Licence        |
  | ---------------------------------- | --------------------- | ------------ | ---------------------------------- | -------------- |
  | Qwen3-Reranker 0.6B / 4B / 8B      | 0.6 to 8 B parameters | "100+"       | 32k tokens                         | Apache 2.0     |
  | bge-reranker-v2-m3                 | 0.6 B                 | multilingual | 512 tokens in the card's example   | Apache 2.0     |
  | mxbai-rerank-large-v2              | 2 B                   | "100+"       | not checked                        | Apache 2.0     |
  | jina-reranker-v2-base-multilingual | 278 M                 | multilingual | 1,024 tokens with a sliding window | non-commercial |
  | ms-marco-MiniLM-L6-v2              | 22.7 M                | English only |                                    |                |

- **Scores, as given in the Qwen3 card:**
  - Multilingual reranking (MMTEB-R): Qwen3 0.6B 66.36, 4B 72.74, 8B 72.94; bge-v2-m3 58.36; jina-v2 63.73.
  - Long documents (MLDR): Qwen3 0.6B 67.28, 8B 70.19; bge-v2-m3 59.51; jina-v2 39.66.
- **Where it runs:** on our own GPU, for example in Azure. A CPU is only realistic for the smallest models. The Azure hosting option was not checked, and neither was whether vLLM serves Qwen3-Reranker on the rerank API genki speaks.
- **Weak points:**
  - Models that read 512 or 1,024 tokens cut off our longer chunks (section chunks are up to 4,000 characters, about 1,000 to 1,500 tokens).
  - We run and pay for a GPU ourselves.
  - Jina's open weights are not for commercial use.

### 2. Hosted rerank services: a cross-encoder someone else runs

- **How it works:** the same as a cross-encoder. We send the question and the 50 texts to an API and get scores back.
- **Cohere Rerank on Azure Foundry:**
  - Rerank 4.0 Fast and Pro are sold by Azure, with the Data Zone Standard deployment in the EU, including Sweden Central, so data stays in the EU zone.
  - Price, from a Microsoft blog post (Dec 2025): $2.00 (Fast) and $2.50 (Pro) per 1,000 searches. A "search" is one question with up to 100 documents, and a document over 500 tokens counts as several. Our 50 chunks come to 1 to 2 searches, **about $0.002 to $0.005 per search**.
  - Reads up to 32k tokens per text (version 3.5: 4k).
  - Rerank 5 is in preview on Foundry, without a region listed.
  - **Azure's language list for Cohere rerank does not include Norwegian** (it lists English, French, Spanish, Italian, German, Portuguese, Japanese, Chinese, Arabic, Vietnamese, Hindi, Russian, Indonesian, Dutch). Cohere's own docs say "100+" languages.
- **Voyage rerank-2.5:**
  - 32k tokens per text; $0.05 per million tokens, about **$0.0013 per search**.
  - Whether Norwegian is among its 31 tested languages is not stated.
  - It is listed in the Foundry catalogue; EU data residency was not checked.
- **Jina's API** (version 3.5): reads up to 131k tokens. Price not checked with Jina itself.
- **Latency:** none of the three publishes numbers (not checked).
- **Weak points:**
  - Data leaves our deployment unless the service runs as an Azure EU deployment.
  - Norwegian quality is unproven.

### 3. A general language model as reranker

- **How it works**, in one of four ways:
  - **Pointwise:** the model grades each chunk, for example 0 to 3. This is simple, but grades drift between calls.
  - **Pairwise:** "which of these two answers the question better?". This is strong, but takes many calls ([arXiv 2306.17563](https://arxiv.org/abs/2306.17563)).
  - **Listwise:** the model sees 20 chunks and writes them out in order, moving through the list in steps of 10 ([RankGPT, arXiv 2304.09542](https://arxiv.org/abs/2304.09542)).
  - **Judge with reasons:** a grade and a short why. This can be explained, but writes the most output.
- **Known problems:**
  - RankGPT found duplicate passage ids (14 across 97 queries), refusals, and strong sensitivity to the order the chunks come in.
  - Two 2026 preprints confirm the position bias.
- **Cost with gpt-5-mini:** 50 chunks are about 25,000 tokens in and 1,000 to 3,000 out, **about $0.01 per search**. The agent searches up to 4 times per question, so about $0.04 per question. Latency is not measured, probably seconds per search.
- **Strengths:**
  - It reads Norwegian well.
  - It already runs in Foundry in the EU data zone.
  - It needs no new vendor.
- **Weak points:**
  - Output format errors.
  - The order the chunks come in matters.
  - Cost, and the delay multiplied by up to 4 searches per question.
  - genki has no adapter for it.

### 4. Late interaction (ColBERT)

- **How it works:** one small vector per token, for both the question and the chunk. For each question word, the best-matching word in the chunk is found, and those matches are added up. The chunk side can be computed when indexing, so ranking at search time is cheap.
- **Storage:** many vectors per chunk instead of one. Compression cuts this 6 to 10 times ([ColBERTv2, arXiv 2112.01488](https://arxiv.org/abs/2112.01488)), but it stays far above what we store today.
- **Model:** jina-colbert-v2 reads 8,192 tokens, but **Norwegian is not in its list of 94 languages**, and its licence is non-commercial.
- **Weak points:**
  - Storage.
  - Matching needs code of its own (support in pgvector not checked).
  - genki removed its first built-in ColBERT reranker (ADR 0048, issue 690).

## Norwegian and long chunks

- **No reranker score for Norwegian alone was found.**
- MKQA covers 26 languages, including Norwegian, but publishes only averages (recall@10):
  - Qwen3-4B 69.25;
  - jina-v3 67.92;
  - bge-v2-m3 67.88;
  - mxbai-large-v2 67.06;
  - Qwen3-0.6B 65.34.
- NorQuAD and the Scandinavian Embedding Benchmark exist, but have no reranker results.
- **Long chunks:** how much text a model reads differs by a factor of 60: 512 tokens for bge in its example, 1,024 for jina-v2, 4k for Cohere 3.5, 32k for Qwen3, Voyage and Cohere 4 and 5. On long documents (MLDR), the short-window models fall behind.

## Side by side

| Kind             | Example                      | Norwegian                            | Reads per chunk     | Where it runs                         | Cost per search of 50  | Latency            |
| ---------------- | ---------------------------- | ------------------------------------ | ------------------- | ------------------------------------- | ---------------------- | ------------------ |
| Cross-encoder    | Qwen3-Reranker 0.6B / 4B     | "100+ languages", no Norwegian score | 32k tokens          | our own GPU                           | GPU time               | not checked        |
| Cross-encoder    | bge-reranker-v2-m3           | multilingual, no score               | 512 in the example  | our own GPU                           | GPU time               | not checked        |
| Hosted service   | Cohere Rerank 4.0 Fast / Pro | **not in Azure's list**              | 32k                 | Foundry, EU data zone, Sweden Central | about $0.002 to $0.005 | not checked        |
| Hosted service   | Voyage rerank-2.5            | not stated                           | 32k                 | API, Foundry catalogue                | about $0.0013          | not checked        |
| Language model   | gpt-5-mini                   | good                                 | the model's context | Foundry, EU data zone                 | about $0.01            | seconds (estimate) |
| Late interaction | jina-colbert-v2              | not listed                           | 8,192               | our own GPU or API                    | storage and GPU        | not checked        |

## Three to test, on our Kudos questions

1. **Cohere Rerank 4.0 (Fast, then Pro) on Foundry in the EU data zone.**
   - The only dedicated reranker with a confirmed EU deployment.
   - Cheap, reads whole chunks, and fits genki's `compatible/rerank@1` as it is.
   - Risk: Norwegian is not in Azure's language list. That is exactly what the test would show.
2. **Qwen3-Reranker (0.6B, then 4B) on our own GPU.**
   - Apache licence, reads 32k tokens, and the best open scores on multilingual reranking and long documents.
   - Data stays with us.
   - It needs a GPU host.
3. **gpt-5-mini grading each chunk, as a reference for the other two.**
   - No new vendor, and it reads Norwegian.
   - Too slow and costly per search to be the first choice in production, but it shows how much reordering can gain on our questions.
