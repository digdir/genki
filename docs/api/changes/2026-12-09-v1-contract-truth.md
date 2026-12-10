### 2026-12-09: /v1 answers and streams say what the frontend contract promises

- `no_answer` also comes for a decline in the service's own words; `notice` is then those words.
- A marker whose source is not listed is taken out of the answer text.
- When the service cites excerpts, each excerpt has one number, 1, 2, 3 in the order the excerpts are first cited. A marker's `quote` is the first place's words; the new `quotes` lists every place's when there are two or more.
- A source's excerpts come in marker order. `source.url` is empty instead of `chunk:<id>`, and an untitled source is «Kilde uten tittel», or «Untitled source» with `Accept-Language: en`.
- New `clarification: { question, options }` on a clarifying question, top level or in a frame of its own.
- A stream's stop frame carries `genai_model`. A failed stream sends no error text as content, and always `failure_code`.
- `tool-calls` in a step frame are `{ tool, ok?, duration-ms?, count? }`, with `args: { chunk_ids }` kept on `read_chunks`; other arguments and results are no longer sent. The agent loop's `verifier` stage has a `label`.
- `GET /v1/tasks/{task}/stream` keeps the ask's chunk id (`chatcmpl-<task>`), `model` and AI headers, and ends with `failure_code: "still_running"` instead of `deadline_exceeded` when the run outlasts the 330 seconds it follows.
- `POST /v1/chat/completions` documents every error code it answers and its `500` shape (`V1RunError`).
