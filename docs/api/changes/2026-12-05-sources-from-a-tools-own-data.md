### 2026-12-05: sources from a tool's own data

- `POST /v1/chat/completions`: a source in `sources[]` can now be `kind: "lookup"`, from a tool's own data rather than a document: a sum in the state accounts (`state-accounts@1`) or a lookup in Enhetsregisteret (`state-organisation@1`). Its one excerpt is Markdown in the answer's language (a line, a table or a list) that ends with the data's cite line and credit. It carries `credit`: `{ "text", "licence"?, "url"? }`.
- A lookup has no `index`: the answer does not cite it with `[N]`, and points at the tool's figures with «(figur N)» instead (`figures`). It is listed after the answer's other sources, whether or not the answer cites anything, but not in an answer the verifier finds not covered.
- A stored conversation turn keeps `kind` and `credit` on its sources.
- MCP: a chunk from a lookup carries `kind` and `credit` too, and its `content_markdown` ends with the cite line and credit.
