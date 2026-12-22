### 2026-12-22: the parts of a document, its PDF, and no folder paths

- New: `GET /tenants/{tenant}/datasets/{id}/documents/{doc}/parts?file=&unit=&from=` gives one page or section of the parts genki split a document into, with the chunks each part was cut into. `source` says what they are read from: the parts the active index was cut from, the newest stored parts of the same file, the file's plain text, or the chunks themselves.
- New: `GET /tenants/{tenant}/datasets/{id}/documents/{doc}/file?file=` gives a document file's PDF: the organisation's own upload, or one the document's record lists on an address in `GENAI_DOCUMENT_FILE_ORIGINS`. At most 50 MiB.
- Both take the rights a document read takes. An operator gives the day's content reason first, and the first read of a document each day adds one line to the organisation's audit log, with the target `content:document:<dataset>:<document>`.
- New for operators: `GET /operator/datasets/{id}/documents`, `.../{doc}`, `.../{doc}/parts` and `.../{doc}/file` read a platform dataset without a content reason. An organisation's dataset answers `404` there.
- An operator reads an organisation's parts and PDFs only through the organisation that owns the dataset; through another they answer `404`.
- Changed, for folder files only: the document list, one document and both dataset searches no longer give `path`, and `file` is the file's name without its folders. Documents from other sources keep every field. What is stored does not change, and a filter works as before.
- Changed: a file a folder run skipped is named without its folders in the list of runs (`report.skippedDocuments`), in a dataset's `skipped` and in the list of failed documents, where its `id` is now a hash and its name is `title`.
- While a deploy is under way, the API can run before the worker has updated the knowledge database: `.../parts` and `.../file` then answer `503` (`urn:genai:problem:dataset-parts-not-ready`).
