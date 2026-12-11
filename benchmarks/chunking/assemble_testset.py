"""Assembles testset-kudos-gen.json from the checked drafts (questions-drafts.json, written by gen.ts then natural.ts).

Splits per document, seeded (20261205): 40 % holdout, 40 % train, 20 % validation. Every document gets its natural
question where one passed the checks; half the documents (seed 20261206), and any without a natural one, also get the
specific question; both forms of a document share its split. Also writes testset-natural.json and testset-specific.json
into <out dir> for eval-gen.sh.

    python3 -I benchmarks/chunking/assemble_testset.py benchmarks/chunking/questions-drafts.json benchmarks/chunking/testset-kudos-gen.json <out dir>
"""
import json
import random
import sys
from pathlib import Path

drafts_file, out_file, out_dir = sys.argv[1:4]
drafts = json.loads(Path(drafts_file).read_text())["cases"]

by_uuid = sorted(drafts, key=lambda c: c["source"]["uuid"])
random.Random(20261205).shuffle(by_uuid)
n = len(by_uuid)
holdout, train = round(n * 0.4), round(n * 0.4)
split = {}
for i, c in enumerate(by_uuid):
    split[c["document"]] = "holdout" if i < holdout else ("train" if i < holdout + train else "validation")

docs = sorted({c["document"] for c in drafts})
keep_specific = set(random.Random(20261206).sample(docs, round(len(docs) / 2)))
cases = []
for c in sorted(drafts, key=lambda c: c["document"]):
    base = {
        "grounding": "sources-and-answer",
        "expected": {
            "sources": [{"document": c["document"], "page": p} for p in c["pages"]],
            "anyPages": len(c["pages"]) > 1,
            "referenceAnswer": c["answer"],
            "evidence": c["quote"],
        },
    }
    tags = [c["source"]["type"], c["source"]["stratum"].split(" | ")[1]] + (["table"] if c["table"] else [])
    forms = ([("natural", c["natural"])] if c.get("natural") else []) + (
        [("specific", c["question"])] if c["document"] in keep_specific or not c.get("natural") else []
    )
    for style, question in forms:
        cases.append({"id": f"kudos-gen-{len(cases) + 1:03d}", "split": split[c["document"]], "input": question, **base, "tags": tags + [style]})

testset = {
    "apiVersion": "genai/v1",
    "kind": "TestSet",
    "metadata": {"id": "kudos-gen-v2", "name": "Kudos, generated and checked, natural and specific (research)"},
    "spec": {
        "corpus": "digdir/kudos",
        "provenance": {
            "status": "draft",
            "drafted": "2026-12-01",
            "draftedBy": "gpt-5.5 from Kudos pages (docling-pages 1); checked by claude-sonnet-5-5 and gpt-5.4-mini; five automatic checks (benchmarks/chunking/gen.ts)",
            "sample": "150 documents drawn by type and era from the Kudos listing (draw.ts, seed 20261203)",
            "styles": "every document a natural question (natural.ts) where one passed the checks; half the documents (seed 20261206) also their specific question; both forms of a document in the same split",
        },
        "cases": cases,
    },
}
Path(out_file).write_text(json.dumps(testset, ensure_ascii=False, indent=1))
for style in ("natural", "specific"):
    part = {**testset, "spec": {**testset["spec"], "cases": [c for c in cases if c["tags"][-1] == style]}}
    (Path(out_dir) / f"testset-{style}.json").write_text(json.dumps(part, ensure_ascii=False))
print(f"{len(cases)} cases written")
