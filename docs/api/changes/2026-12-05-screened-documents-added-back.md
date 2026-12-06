### 2026-12-05: documents screened out, and adding one back

- `POST /v1/chat/completions` takes an optional `genai_keep`: the ids of documents the user added back, at most 60 non-empty strings of at most 200 characters. Anything else is 400 `invalid_keep`. The run gets them as `input.keep`; `screen@1` keeps those candidates without asking its model, and an id that is not among its candidates changes nothing (ADR 0089).
- A step flow that screens its documents sends a `genai_step` frame with `stage: "screen"`, `count` and `dropped`: at most 60, each with `id`, `title`, `reason` and `url` when it is http or https.
