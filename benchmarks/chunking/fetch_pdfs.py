"""Downloads the sample's PDFs from KUDOS into .data/pdfs/<sha256>.pdf, each checked against its sha256."""
import hashlib, json, sys, time, urllib.request
from pathlib import Path

sample, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
bad = []
for d in json.loads(sample.read_text())["documents"]:
    f = d["file"]
    target = out / f"{f['sha256']}.pdf"
    if target.exists():
        continue
    try:
        with urllib.request.urlopen(f["url"], timeout=300) as r:
            data = r.read()
    except Exception as e:  # noqa: BLE001
        bad.append((d["uuid"], str(e)))
        continue
    if hashlib.sha256(data).hexdigest() != f["sha256"]:
        bad.append((d["uuid"], "sha256 differs"))
        continue
    target.write_bytes(data)
    time.sleep(0.5)
print(f"pdfs: {len(list(out.glob('*.pdf')))} on disk, {len(bad)} failed: {bad}")
