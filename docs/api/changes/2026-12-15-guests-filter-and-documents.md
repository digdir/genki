### 2026-12-15: guests get the filter and the documents of their app's service

- A guest of a hosted app now reaches `/api/facets`, `/api/documents`, `GET /api/datasets`, `GET /api/datasets/{id}` and `GET /api/datasets/{id}/documents/{doc}/file` when the app has the `facets` channel, for the datasets the app's service uses and no other. Before, these answered a guest `401` as an unknown caller. Another dataset answers `403 dataset_not_authorized` or `404`, as for any confined login.
- A guest whose tenant is not the one its app confines it to, or that names no app, is refused every route but `GET /me` (`401`).
- Kept documents and a project's documents still answer a guest `403` with `urn:genai:problem:kept-documents-logins-only`; MCP, REST tools and tenant routes still answer it `401`.
