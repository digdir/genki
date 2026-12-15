### 2026-11-04: new operation kinds from a descriptor, and the last checks on call-operation

- A catalogue model's `operations` may list `chat`, `decide` or any kind a registered descriptor defines; any other kind is refused in the catalogue and in `PATCH /operator/models/{id}` (`422`, `errors[0].path: "operations"`). `GET /models` lists every kind a model offers.
- A service may name a model used only for an operation kind: `spec.model.operations: { <kind>: <model> }`. The model must offer the kind and lie within the service's residency; a `call-operation@1` step without `params.model` uses it for its descriptor's kind before the main model.
- Publishing a service with a `call-operation` step answers `422` unless it has the `pii-before-model` guardrail, and when the descriptor's kind is `decide` (served only through `purpose-check`).
- A draft (builder, playground, skill test, assistant) cannot run a `call-operation` step; the step fails as refused.
- Image, audio and file input to a descriptor call is always refused. The processor record no longer has `acceptsUnmaskedInput` or `unmaskedInputReason`; a `PUT` with either answers `400`.
- `GET /operator/operation-kinds` lists `chat`, `decide`, `embed` and `rerank` always, with `builtIn: true` and `typed: "production"`, and says `governs: "descriptor-calls"`: maturity governs descriptor calls only.
