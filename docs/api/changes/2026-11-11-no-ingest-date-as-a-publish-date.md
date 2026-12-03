### 2026-11-11: no ingest date as a publish date

- A source without a known publish date has no `published_at` (`publishedAt` in the native and table shapes) on `/v1/chat/completions` and its table cells, in MCP `structuredContent` and in a step flow's document list. It used to carry the date the document was indexed. The field was already optional, so the shape is unchanged.
