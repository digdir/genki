"""How often a KUDOS file URL answers with a landing page instead of the PDF (issue 631).

Reads listing pages spread over the whole KUDOS listing, takes up to <count> file URLs from them
(main files and attachments), and asks each for its first bytes only: the connection is closed after
<head> bytes, and nothing is stored. Per file it records the host that answered, whether the request
was redirected, whether the bytes are a PDF or an HTML page (with or without `citation_pdf_url`), and
the `Content-Disposition` the server sent.

    python3 -I landing_pages.py 1000 7 > landing_pages.jsonl

prints the counts on stderr and every file's row as JSON on stdout. The seed picks the listing pages.
"""
import json
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter

API = "https://kudos.dfo.no/api/v0/documents"
PER_PAGE = 50
HEAD = 2048


def get_json(url):
    for wait in (0, 2, 10, 30):
        time.sleep(wait)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"accept": "application/json"}), timeout=60) as r:
                return json.loads(r.read())
        except Exception as e:  # noqa: BLE001
            err = e
            print(f"  retry {url}: {e}", file=sys.stderr)
    raise err


def first_bytes(url):
    """The answer's first HEAD bytes, its final URL and headers; the rest is never read."""
    request = urllib.request.Request(url, headers={"user-agent": "genki-ingestion-benchmark"})
    try:
        with urllib.request.urlopen(request, timeout=60) as r:
            return {
                "status": r.status,
                "final_url": r.geturl(),
                "content_type": r.headers.get("content-type"),
                "content_disposition": r.headers.get("content-disposition"),
                "head": r.read(HEAD),
            }
    except urllib.error.HTTPError as e:
        return {"status": e.code, "final_url": url, "content_type": None, "content_disposition": None, "head": b""}
    except Exception as e:  # noqa: BLE001
        return {"status": None, "error": type(e).__name__, "final_url": url, "content_type": None,
                "content_disposition": None, "head": b""}


def kind(head):
    if head.startswith(b"%PDF"):
        return "pdf"
    text = head.decode("utf-8", "replace").lower()
    if "<html" in text or "<!doctype html" in text:
        return "landing page with citation_pdf_url" if "citation_pdf_url" in text else "html without citation_pdf_url"
    return "other" if head else "no body"


def disposition(value):
    if not value:
        return "none"
    return value.split(";")[0].strip().lower() or "none"


def main():
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 1000
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 7
    rng = random.Random(seed)
    last = get_json(f"{API}?page=1&per_page={PER_PAGE}")["meta"]["last_page"]
    # Pages evenly spread over the listing, each moved by a random offset inside its stretch.
    pages_wanted = max(1, count // 25)
    stretch = last / pages_wanted
    pages = sorted({min(last, int(i * stretch) + 1 + rng.randrange(max(1, int(stretch)))) for i in range(pages_wanted)})
    files = []
    for n in pages:
        for doc in get_json(f"{API}?page={n}&per_page={PER_PAGE}")["data"]:
            for f in doc.get("files") or []:
                if f.get("url"):
                    files.append({"page": n, "url": f["url"], "primary": bool(f.get("is_primary")),
                                  "mimetype": f.get("mimetype")})
        time.sleep(0.3)
    rng.shuffle(files)
    files = files[:count]
    print(f"{len(pages)} listing pages of {last}, {len(files)} file URLs", file=sys.stderr)

    rows = []
    for i, f in enumerate(files, 1):
        answer = first_bytes(f["url"])
        row = {
            **f,
            "host": urllib.parse.urlsplit(f["url"]).hostname,
            "answered_by": urllib.parse.urlsplit(answer["final_url"]).hostname,
            "redirected": answer["final_url"] != f["url"],
            "status": answer["status"],
            "kind": kind(answer["head"]) if answer["status"] == 200 else f"http {answer['status'] or answer.get('error')}",
            "content_type": answer["content_type"],
            "disposition": disposition(answer["content_disposition"]),
        }
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False))
        if i % 100 == 0:
            print(f"  {i}/{len(files)}", file=sys.stderr)
        time.sleep(0.2)

    print("\nBy host that answered and kind:", file=sys.stderr)
    for (host, k), n in sorted(Counter((r["answered_by"], r["kind"]) for r in rows).items()):
        print(f"  {host}  {k}: {n}", file=sys.stderr)
    print("Redirected:", sum(r["redirected"] for r in rows), file=sys.stderr)
    print("By file mimetype and kind:", file=sys.stderr)
    for (m, k), n in sorted(Counter((r["mimetype"], r["kind"]) for r in rows).items()):
        print(f"  {m}  {k}: {n}", file=sys.stderr)
    print("Content-Disposition of the PDFs:", file=sys.stderr)
    for d, n in sorted(Counter(r["disposition"] for r in rows if r["kind"] == "pdf").items()):
        print(f"  {d}: {n}", file=sys.stderr)
    print("Main files / attachments:", sum(r["primary"] for r in rows), "/",
          sum(not r["primary"] for r in rows), file=sys.stderr)


if __name__ == "__main__":
    main()
