### 2026-12-16: the setup section a builder assistant turn is about

- `POST /tenants/{tenant}/services/{id}/assistant/turns` takes an optional `section`: `instructions`, `sources`, `tools`, `how`, `depth` or `model`. With it, the assistant is told which fields that section owns, and a `propose_change` that changes anything outside them is not proposed: it comes back in `rejected` with the code `OUTSIDE_SECTION`. Any other value is refused with `400`. Without `section`, nothing changes. The map from section to fields is `sectionFields` in `@genai/definitions`.
