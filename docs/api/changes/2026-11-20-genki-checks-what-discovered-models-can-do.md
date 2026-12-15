### 2026-11-20: genki checks what discovered models can do

- `POST /operator/models/refresh` also checks the capabilities of discovered models that their discovery rule does not name, with at most 12 small synthetic model calls through the gate, and answers `learned` with `checked` (model, capability, `has`), `calls`, `deferred` (checks left over the cap) and the priced `usage`. The audit `result` carries the same.
- `GET /operator/models` answers `learned` per model: each capability genki checked, with `has`, `at` and `by` (`listing` or `call`). It is absent once an operator sets the capabilities, which then win.
- A definition whose model lacks what its strategy needs is refused as before; when genki checked a missing capability, the message ends `; checked <capabilities> on <YYYY-MM-DD>`.
