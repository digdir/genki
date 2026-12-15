### 2026-12-03: deleting a demo

- New: `DELETE /operator/demos/{id}` (demo editors, change reason, optional `if-match`) deletes a demo and removes its recordings and their files, audited as `platform.demo.delete`. It answers `204`, `404` for a demo that does not exist, and `409` `urn:genai:problem:recording-open` while a recording of the demo is queued or running. A deleted demo answers `404` on `GET /operator/demos/{id}`, is left out of `GET /operator/demos`, and its recordings answer `404` and are left out of `GET /recorder/recordings?status=queued`.
