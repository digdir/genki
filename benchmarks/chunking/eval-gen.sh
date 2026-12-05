#!/bin/zsh
# The evaluation on the generated test set (train and validation only): pages and section-L3+ctx, small
# and large, hybrid with context, with and without Cohere Rerank 4.0 Fast and Pro, natural and specific
# questions apart (testset-natural.json and testset-specific.json from assemble_testset.py). Logs to .data711/eval.log.
set -u
# These runs used the OR full-text half; production's hybrid search requires every word (findings.md).
export TEXT_OR=1
cd "$(dirname "$0")/../.."
D=benchmarks/chunking/.data711
log() { echo "$@" | tee -a $D/eval.log; }
until [ -f $D/chunks/section-L3+ctx.jsonl ] && ! pgrep -f "build.ts benchmarks/chunking/sample-711" >/dev/null; do sleep 20; done
log "build done $(date)"
for M in text-embedding-3-small text-embedding-3-large@1536; do
  for c in pages section-L3+ctx; do
    for i in 1 2 3; do
      out=$(TESTSET=benchmarks/chunking/testset-kudos-gen.json EMBED_CONCURRENCY=12 mise exec -- npx tsx --conditions=source benchmarks/chunking/embed.ts $D $M $c 2>&1 | grep -v "^    at ")
      echo "$out" | grep -E "texts,|^embedded" | sed "s/^/$M $c: /" | tee -a $D/eval.log
      echo "$out" | grep -q "^embedded" && break
    done
  done
done
for M in text-embedding-3-small text-embedding-3-large@1536; do
  tag=${M%%@*}; tag=${tag##*-}
  for style in natural specific; do
    T=$D/testset-$style.json
    log "== $tag $style, no reranker"
    TESTSET=$T SUFFIX=-$tag-$style DUMP=$D/candidates-$tag-$style.json HYBRID=1 HYBRID_CTX=1 mise exec -- npx tsx --conditions=source benchmarks/chunking/score.ts $D $M train,validation pages section-L3+ctx 2>&1 | grep -E "^(pages|section)|scored|Error" | tee -a $D/eval.log
    for R in Cohere-rerank-v4.0-fast Cohere-rerank-v4.0-pro; do
      TESTSET=$T mise exec -- npx tsx benchmarks/chunking/rerank_cohere.ts $D $D/candidates-$tag-$style.json $D/reranked-$tag-$style-$R.json $R pages section-L3+ctx 2>&1 | tail -1 | tee -a $D/eval.log
      log "== $tag $style + $R"
      TESTSET=$T SUFFIX=-$tag-$style-$R RERANKED=$D/reranked-$tag-$style-$R.json HYBRID=1 HYBRID_CTX=1 mise exec -- npx tsx --conditions=source benchmarks/chunking/score.ts $D $M train,validation pages section-L3+ctx 2>&1 | grep -E "^(pages|section)|Error" | tee -a $D/eval.log
    done
  done
done
log "eval done $(date)"
