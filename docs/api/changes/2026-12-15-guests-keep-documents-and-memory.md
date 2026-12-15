### 2026-12-15: a guest of a hosted app keeps documents and memory

- `/api/kept-documents` and `/api/projects/{project}/documents` now answer a guest of a hosted app (ADR 0086) as they answer an employee, for its own documents in that one app. Before, they answered `403 urn:genai:problem:kept-documents-logins-only`.
- An upload by a guest over its cap answers `409` with type `urn:genai:problem:kept-documents-cap` and code `kept_cap_reached`. The cap counts the guest's own and project documents.
- Client `spec.login.guestLimit` gains two optional fields: `keptDocuments` (1 to 500, 50 when left out) and `keptMegabytes` (1 to 2000, 200 when left out). `GET` and `PUT /tenants/{tenant}/clients/{id}/login` and `.../guests` carry them.
- `/api/memory` answers a guest where the service has `spec.memory`, instead of `404 memory_off`.
- `POST /tenants/{tenant}/kept-documents/erase` also takes `{ client, guest }`, a guest id from the app's guest list, beside `{ issuer, subject }`. An unknown guest answers `404`.
- Erasing a guest (removed, past its end date, its app leaving the guest modes or removed) now also deletes its kept and project documents and its memory.
