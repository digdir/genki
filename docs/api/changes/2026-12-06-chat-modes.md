### 2026-12-06: modes for one question

- `POST /v1/chat/completions` takes `genai_mode`, the id of a mode the service's owner listed on the chat block (`modes` in `spec.interface.layout`). It answers `400 invalid_mode` for a value that is not a well-formed mode id, `400 mode_off` when a well-formed id names no mode the service offers, and `429 mode_limit_reached` once the login has spent the mode's monthly cap. Additive.
- `genai_research: true` is now an alias for `genai_mode: "research"`, with its old refusal codes. Sending it with a `genai_mode` that names another mode answers `400 invalid_mode`.
- MCP tools take `genai_mode` in their arguments and A2A takes it in a message's `metadata`, with the same cap and refusals. Additive.
- The chat block in a service definition takes `modes: [{ id, label, technique, preset, monthlyKr, agentMaySuggest }]`; `research` keeps working and is read as the mode `research`. Additive.
