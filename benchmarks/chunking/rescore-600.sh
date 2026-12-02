#!/bin/zsh
# Scores the first test set again after the RRF tie-break fix (hash order, as the platform's id order):
# hybrid with context, with and without Cohere, train and validation, the holdout, and large.
set -u
# These runs used the OR full-text half; production's hybrid search requires every word (findings.md).
export TEXT_OR=1
cd "$(dirname "$0")/../.."
D=benchmarks/chunking/.data600
L=$D/rescore.log
s() { mise exec -- npx tsx --conditions=source benchmarks/chunking/score.ts "$@" 2>&1 | grep -E "^(pages|parts|section|small)|Error" | tee -a $L; }
r() { mise exec -- npx tsx benchmarks/chunking/rerank_cohere.ts "$@" 2>&1 | tail -1 | tee -a $L; }
echo "== small, train+validation, hybrid with context" | tee -a $L
SUFFIX=-v2 DUMP=$D/candidates-v2.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-small train,validation pages parts-unit section-L2 section-L2+ctx section-L3+ctx small-1000+ctx 'small-1000+ctx>section-L2'
echo "== small, train+validation, hybrid without context in the text half" | tee -a $L
SUFFIX=-v2 HYBRID=1 s $D text-embedding-3-small train,validation pages section-L3+ctx small-1000+ctx
for R in Cohere-rerank-v4.0-fast Cohere-rerank-v4.0-pro; do
  r $D $D/candidates-v2.json $D/reranked-v2-$R.json $R pages section-L3+ctx small-1000+ctx
  echo "== small, train+validation, + $R" | tee -a $L
  SUFFIX=-v2-$R RERANKED=$D/reranked-v2-$R.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-small train,validation pages section-L3+ctx small-1000+ctx
done
echo "== small, holdout" | tee -a $L
SUFFIX=-v2 DUMP=$D/candidates-holdout-v2.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-small holdout pages section-L3+ctx
for R in Cohere-rerank-v4.0-fast Cohere-rerank-v4.0-pro; do
  r $D $D/candidates-holdout-v2.json $D/reranked-holdout-v2-$R.json $R pages section-L3+ctx
  echo "== small, holdout, + $R" | tee -a $L
  SUFFIX=-v2-$R RERANKED=$D/reranked-holdout-v2-$R.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-small holdout pages section-L3+ctx
done
echo "== large, train+validation" | tee -a $L
SUFFIX=-v2-large DUMP=$D/candidates-large-v2.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-large@1536 train,validation pages section-L3+ctx
r $D $D/candidates-large-v2.json $D/reranked-large-v2-Cohere-rerank-v4.0-pro.json Cohere-rerank-v4.0-pro pages section-L3+ctx
echo "== large, train+validation, + Cohere-rerank-v4.0-pro" | tee -a $L
SUFFIX=-v2-large-Cohere-rerank-v4.0-pro RERANKED=$D/reranked-large-v2-Cohere-rerank-v4.0-pro.json HYBRID=1 HYBRID_CTX=1 s $D text-embedding-3-large@1536 train,validation pages section-L3+ctx
echo "rescore done $(date)" | tee -a $L
