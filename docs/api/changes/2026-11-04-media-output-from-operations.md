### 2026-11-04: media output from operations

- A descriptor marks an output field as media (`{ media: <type/subtype> }`). The gate counts its bytes (`mediaBytes` in `kernel.gate.call`), refuses it whole over the cap for its type (`refusal: "media"`), and keeps it as a blob of the run; the run result, later steps and the timeline hold a reference, never the bytes. Which types are kept and their caps are deployment configuration (`GENAI_MEDIA_OUTPUT_TYPES`, `GENAI_MEDIA_OUTPUT_MAX_BYTES`), see [Operations](../operations.md).
- `POST /v1/chat/completions` answers with `attachments: [{ type, id, mediaType, bytes, sha256, step?, url }]` next to `citations` when steps of the run made media; a stream sends them in one frame before `finish_reason: "stop"`. The field is additive; OpenAI clients ignore it.
- `GET /v1/tasks/{task}/media/{id}` serves the bytes, with the media type as `content-type`, to a caller that may read the run (`404` otherwise, `401` without credentials). It is part of the `openai` channel.
- A step-flow step notice carries `media: [{ id, mediaType, bytes }]`, and the task timeline lists media under the step and the answer.
