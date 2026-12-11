### 2026-12-09: HTML documents in a chat and in «Mine dokumenter»

- `GET /v1/models`: `_documents.accepts` of a service that takes conversation files now also lists `text/html` and `application/xhtml+xml` where a worker reads them, and `POST /v1/chat/completions` takes them ([#1527](https://github.com/digdir/genki/issues/1527)). A page must be valid UTF-8. A list only grows, so a frontend that reads `accepts` needs no change.
- `POST /api/kept-documents` and `POST /api/projects/{project}/documents` take `.html`, `.htm` (`text/html`) and `.xhtml` (`application/xhtml+xml`); a document's `mediaType` can be either.
- `GET /api/kept-documents/{id}/file` and `GET /api/projects/{project}/documents/{id}/file` send an HTML original with `content-disposition: attachment`, so it is downloaded and never drawn. Every other type stays `inline`, and every original keeps `x-content-type-options: nosniff` and `content-security-policy: sandbox; default-src 'none'`.
