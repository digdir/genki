### 2026-12-21: read a JSONL source's keys before saving it

- `POST /tenants/{tenant}/datasets/{dataset}/source-preview`, and the same route under `/operator`, now also takes `{ "source": { "kind": "jsonl", "url": "https://..." } }` or `"upload": { "name": "x.jsonl" }`, with the `mapping` left out or given to try. It reads the first 1000 lines through the same egress guard and byte caps as a run. `columns` are the keys of those lines with their JSON types, and `missing` names the mapped keys no line has.
- `SourcePreview` gets an optional `refused`: up to 20 lines a run would fail on, as `{ "line": 4, "reason": "not valid JSON" }`, never the line itself. Only a JSONL preview gives it.
- A field is added and a kind is accepted. No stored shape changes, so the release before this one runs beside it during a deploy.
