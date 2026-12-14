### 2026-12-11: a question can leave documents of its filter out

- `POST /v1/chat/completions` takes `genai_left_out`, at most 500 different ids of documents of the filter's selection that the person took out, beside `filters`. Each id is 1 to 200 characters once trimmed and not blank; ids are trimmed, and an id given twice counts once. The run leaves them out of every search of the dataset `tenant` and `dataset_config_key` name, or of every dataset of the service when the question names none. A list that is not that answers `400 invalid_left_out`.
- Facet counts the run reads narrow only where the dataset declares `doc_num` as a `multiselect` filter and its engine filters by one; the total of a document list stays the engine's count.
- A playground run (`POST /tenants/{tenant}/playground/runs` and `.../runs/stream`) and the batch run estimate take `leftOut` with the same limits, and answer `400` past them. A run that gets a list past the limits any other way, such as through MCP, REST tools or A2A, fails before it searches.
- `@genai/client` sends `leftOut` on an ask as `genai_left_out`.
