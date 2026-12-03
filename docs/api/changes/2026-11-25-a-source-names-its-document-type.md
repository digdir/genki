### 2026-11-25: a source names its document type

- A source on `/v1/chat/completions` (and on a stored conversation's messages) adds `document_type`, such as «Årsrapport», when the document's `document_type` field names one. Kudos documents get it from the type Kudos gives, at ingest and through the `kudos-document-types` fill (`POST /operator/datasets/{dataset}/fields`). A step flow's answer sources (`documentType`) and `sources` on `/api/tools/call/{tool}` add it too. The field is optional, so the shape is otherwise unchanged. Messages stored before this have none.
