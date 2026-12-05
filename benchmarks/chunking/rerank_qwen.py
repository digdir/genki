"""Reranks each case's 50 candidates with a Qwen3-Reranker, as its model card does (yes/no logits, the
card's default instruction), on the Mac's GPU. The text is what was embedded: the context line and the chunk.

    .data/venv/bin/python -I rerank_qwen.py <model dir> <data dir> <candidates.json> <out.json> <entry>...
"""
import json, sys, time
from pathlib import Path

import torch
import yaml
from transformers import AutoModelForCausalLM, AutoTokenizer

model_dir, data_dir, cand_file, out_file, *entries = sys.argv[1:]
data = Path(data_dir)
cases = {c["id"]: c["input"] for c in yaml.safe_load(Path(__import__("os").environ.get("TESTSET", "../../packages/eval/testsets/ka-kudos-draft.yaml")).read_text())["spec"]["cases"]}
candidates = json.loads(Path(cand_file).read_text())

device = "mps" if torch.backends.mps.is_available() else "cpu"
tok = AutoTokenizer.from_pretrained(model_dir, padding_side="left")
model = AutoModelForCausalLM.from_pretrained(model_dir, dtype=torch.float16).to(device).eval()
yes, no = tok.convert_tokens_to_ids("yes"), tok.convert_tokens_to_ids("no")
max_length = 8192
prefix = "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct provided. Note that the answer can only be \"yes\" or \"no\".<|im_end|>\n<|im_start|>user\n"
suffix = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
pre, suf = tok.encode(prefix, add_special_tokens=False), tok.encode(suffix, add_special_tokens=False)
task = "Given a web search query, retrieve relevant passages that answer the query"


@torch.no_grad()
def score(query, docs, batch=1):
    out = []
    for i in range(0, len(docs), batch):
        pairs = [f"<Instruct>: {task}\n<Query>: {query}\n<Document>: {d}" for d in docs[i : i + batch]]
        enc = tok(pairs, padding=False, truncation="longest_first", return_attention_mask=False, max_length=max_length - len(pre) - len(suf))
        enc["input_ids"] = [pre + ids + suf for ids in enc["input_ids"]]
        enc = tok.pad(enc, padding=True, return_tensors="pt", max_length=max_length)
        enc = {k: v.to(device) for k, v in enc.items()}
        logits = model(**enc, logits_to_keep=1).logits[:, -1, :]
        pair = torch.stack([logits[:, no], logits[:, yes]], dim=1).float()
        out += torch.nn.functional.log_softmax(pair, dim=1)[:, 1].exp().tolist()
        del enc, logits, pair
        if device == "mps":
            torch.mps.empty_cache()
    return out


result = json.loads(Path(out_file).read_text()) if Path(out_file).exists() else {}
for entry in entries:
    lines = (data / "chunks" / f"{entry}.jsonl").read_text().splitlines()
    result.setdefault(entry, {})
    start = time.time()
    for case_id, cand in candidates[entry].items():
        if case_id in result[entry]:
            continue
        docs = []
        for k in cand:
            c = json.loads(lines[k])
            docs.append(c.get("embed") or c["text"])
        s = score(cases[case_id], docs)
        result[entry][case_id] = [k for _, k in sorted(zip(s, cand), key=lambda x: -x[0])]
        Path(out_file).write_text(json.dumps(result))
    print(f"{entry}: {len(candidates[entry])} cases in {time.time() - start:.0f} s", flush=True)
