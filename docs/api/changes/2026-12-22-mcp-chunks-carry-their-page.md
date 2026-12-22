### 2026-12-22: MCP chunks carry their page

- MCP: a chunk in `structuredContent.chunks` carries `page`, and `page_end` when it ends on a later page, for a source whose page is known. `page_url` opens the document's PDF at that page (`#page=N`), only when the PDF has an http or https address. `url` is still the document's public link.
- The tool's output schema describes the three fields. They are added and optional, so existing clients are unaffected.
