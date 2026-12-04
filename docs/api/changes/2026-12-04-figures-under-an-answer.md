### 2026-12-04: figures under an answer

- `POST /v1/chat/completions`: an answer whose tools gave data to show carries `figures`, at most 5, each with a `title`, a `table` (`columns` with a `key`, a `label` and `numeric`, and `rows` by column key), an optional `tree` (`root` and `items`), an optional `chart` (`bars` of `label` and `value`, and a `note`) and a `source` (`cite`, `credit`, `url`). Every text is given in bokmål and English as `{ "nb", "en" }`. A streamed answer sends them in a chunk of their own before the one with `finish_reason: stop`. The answer refers to figure N as «(figur N)» (ADR 0085).
- `GET /api/conversations/{id}`: an assistant message keeps the `figures` its answer had. Messages stored before this release have none.
- `state-organisation@1`'s `under` with a unit, and `state-accounts@1`'s `sum` with `group_by`, give a figure.
