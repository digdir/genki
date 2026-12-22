### 2026-12-22: an operator's read of one document is logged once a day, by name

- Changed: `GET /tenants/{tenant}/datasets/{id}/documents/{doc}` is logged as the document's parts and PDF are. An operator's first read of a document each day adds one line to the organisation's audit log, with the target `content:document:<dataset>:<document>`; before, every call added a line that did not name it. The content reason is asked for as before, and an unknown document adds no line.
