### 2026-12-05: pick up a dropped answer stream

- `GET /v1/tasks/{task}/stream` is new: the frames of a streamed `POST /v1/chat/completions` again, for the caller that started the run in a conversation, leaving out those up to `Last-Event-ID` (or `?after=`). Anyone else, and every run without a conversation, gets 404 `task_not_found`.
- Every frame of a streamed `POST /v1/chat/completions` after the opening one now has an SSE `id`, its number in the answer from 1 up.
- `GET /v1/tasks/{task}/media/{id}` now answers 404 to another `X-User-Id` on the same key: for a run in a conversation it needs the `X-User-Id` that owns it, and for a run without one it needs a request that names no `X-User-Id`. It also answers 404 for a run not started through `/v1`.
- `GET /api/conversations/{id}` messages can carry `failure: { code }`: an assistant message for a streamed run that failed, with empty `text`.
